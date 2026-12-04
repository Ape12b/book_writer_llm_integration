// ChatService: one assistant request from permission checks to a stored answer (Task 13a; W06, G07, G08, G09).
//
// ORDER OF EVERY REQUEST (each step re-reads stored state; nothing the renderer or an earlier step said is trusted):
//   1. start():  profile has a connection and a model; the attachment (selection/scene) is authorized with authorize() and checked against the
//                stored document; user message and a "running" answer are stored.
//   2. retrieval (only when the user asked to use sources): effectiveScope() must list at least one source, then KnowledgeService.retrieve()
//                (which runs authorize/authorizeSend itself and sends only the question to the EMBEDDING service). The relevance policy decides
//                whether anything counts as support. Nothing relevant: the state is "no supporting sources found" and NO model request is made.
//   3. gate:     gateContext() and the attachment check run again IMMEDIATELY before the request leaves; whatever fails is withheld.
//   4. stream:   one real HTTP request. While it runs a guard re-checks (per chunk and every 250 ms) that the assistant, its connection (address,
//                type, key), the model, the destination and every approval used are unchanged. If not: the request is aborted and the partial
//                output is DISCARDED (not stored, not shown).
//   5. result:   output is cleaned (reasoning removed), [n] citations are validated against the passages that were sent, the answer is stored,
//                and a "rewrite" answer becomes a stored PROPOSAL. Nothing in the model output can change a setting, an approval or manuscript text.
import { createHash,randomUUID } from 'node:crypto';
import {
  AppError, CHAT_LIMITS, DEFAULT_ASSISTANT_ID, DEFAULT_RELEVANCE, RUN_PHASE_LABELS, applyRelevancePolicy, effectiveQuestion, extractText, findTextBlock, isTerminalPhase, safeDetail, validateChatSend,
  type AnswerCitation, type AnswerStatus, type AssistantView, type ChatMessageView, type ChatPlace, type ChatRunView, type ChatSendRequest, type ChatStatus,
  type CitationResolution, type EditProposal, type RetrievedPassage, type RunPhase, type SentContext, type SentPassage,type ChatHistoryBinding,type ChatHistorySource,type SentChatHistory
} from '@nocturne/domain';
import type { SourceRequest, Store } from '@nocturne/storage';
import type { AdapterConfig } from '../adapters';
import { hostOf } from '../http';
import type { KnowledgeService } from '../knowledge/service';
import type { ConnectionTester } from '../tester';
import { ThinkFilter, checkAnswerCitations, cleanReplacement } from './answer';
import { buildChatPrompt } from './prompt';
import { streamChat, type StreamEvent, type StreamOptions } from './stream';
import type { FetchLike } from '../http';


export interface ChatDeps {
  store: Store;
  knowledge: KnowledgeService;
  fetch?: FetchLike;
  /** Replaces the streaming function (tests only). Production uses `streamChat`. */
  stream?: typeof streamChat;
  timeouts?: Pick<StreamOptions, 'firstByteTimeoutMs' | 'idleTimeoutMs' | 'totalTimeoutMs' | 'maxLineChars'>;
  /** How often the guard re-checks while a request runs. Tests use a small value. */
  guardIntervalMs?: number;
  /** Characters of answer kept. */
  maxAnswerChars?: number;
}

interface Run {
  id: string;
  req: ChatSendRequest;
  profileId: string;
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  controller: AbortController;
  phase: RunPhase;
  seq: number;
  text: string;
  reasoning: number;
  notice: string | null;
  error: { code: string; message: string } | null;
  message: ChatMessageView | null;
  userCancelled: boolean;
  invalid: AppError | null;
  done: Promise<void>;
}

/** Everything the request depends on, captured when it started. */
interface Snapshot { profileRevision: number; connectionId: string; connectionRevision: number; adapterType: string; endpoint: string; modelId: string; destination: string;preset:{id:string;revision:number}|null }

const FORGET_AFTER = 40;

export class ChatService {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly deps: ChatDeps) {}

  private get store(): Store { return this.deps.store; }

  /** Startup: answers that were running when the app stopped keep their partial text and become "incomplete". */
  recover(): number { return this.store.chat.recoverInterrupted(); }

  dispose(): void { for (const r of this.runs.values()) r.controller.abort(); }
  hasActiveRuns():boolean{return [...this.runs.values()].some(run=>!isTerminalPhase(run.phase));}

  // ---- status -------------------------------------------------------------------------------------------------------------------

  /** What an assistant can do now, from stored state. Makes no network request. */
  status(profileId: string, tester?: Pick<ConnectionTester, 'status'>): ChatStatus {
    const v = this.store.assistants.viewById(profileId);
    const relevance = this.store.settings.get('ai.relevance');
    const base = {
      profileId, destination: v.connection?.destination ?? null, host: v.connection ? hostOf(v.connection.endpoint) : null, connectionName: v.connection?.name ?? null, modelId: v.effectiveModelId,
      approvedSources: v.scope.effective.length, sourcesNeedingConfirmation: v.scope.needsConfirmation.length,
      embeddingConfigured: this.store.knowledge.embeddingConfig().connectionId !== null, relevance
    };
    let generation: ChatStatus['generation'] = null;
    if (v.connection && tester) { try { generation = tester.status(this.store.connections.get(v.connection.id)).capabilities.generation; } catch { generation = null; } }
    if (!v.connection) return { ...base, state: 'no_connection', message: 'This assistant has no model connection yet. Choose one in the Grove. Reading and writing work without it.', generation };
    if (v.effectiveModelId === '') return { ...base, state: 'no_model', message: 'The connection has no model name. Set a model on the connection or the assistant in the Grove.', generation };
    return { ...base, state: 'ready', message: generation?.state === 'verified' ? 'Ready. Text generation was verified in this session.' : 'Ready to try. Text generation has not been verified in this session; the first answer is the real test.', generation };
  }

  // ---- starting a request -------------------------------------------------------------------------------------------------------

  /** Validates, authorizes and stores the question, then answers in the background. Returns at once with the run. */
  async start(raw: unknown): Promise<ChatRunView> {
    const req = validateChatSend((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>);
    if(req.presetId&&req.profileId!==DEFAULT_ASSISTANT_ID)throw new AppError('VALIDATION','Reusable instructions use the app assistant connection.',{field:'profileId'});
    const preset=req.presetId?this.store.assistants.get(req.presetId):null;
    const view = this.store.assistants.viewById(req.profileId);
    if (!view.connection) throw new AppError('VALIDATION', 'This assistant has no model connection. Choose one in the Grove first.', { kind: 'no_connection' });
    if (view.effectiveModelId === '') throw new AppError('VALIDATION', 'Choose a model for this assistant or its connection in the Grove first.', { kind: 'model_required' });
    const conn = this.store.connections.get(view.connection.id);
    if (conn.credential === 'missing') throw new AppError('AUTH', 'The API key of this assistant\'s connection is missing. Open the connection in the Grove and enter it again.', { kind: 'credential_missing' });
    const att = this.verifyAttachment(req); // authorize() + stored-document checks; throws before anything is stored
    const snapshot: Snapshot = {
      profileRevision: view.profile.revision, connectionId: conn.id, connectionRevision: conn.revision, adapterType: conn.adapterType, endpoint: conn.endpoint, modelId: view.effectiveModelId, destination: view.connection.destination,preset:preset?{id:preset.id,revision:preset.revision}:null
    };
    const title = req.place.kind==='workspace'?'Chat with Banshee':req.place.kind === 'book' ? this.store.library.getEntry(req.place.itemId).title : this.store.projects.get(req.place.projectId).title;
    const threadId = this.store.chat.ensureThread(req.profileId, req.place, title);
    const question = effectiveQuestion(req.mode, req.question);
    const userMessageId = this.store.chat.addMessage(threadId, { role: 'user', text: question, status: 'complete', note: att ? att.label : null, meta: { mode: req.mode } });
    const assistantMessageId = this.store.chat.addMessage(threadId, { role: 'assistant', text: '', status: 'running', meta: { mode: req.mode, modelId: view.effectiveModelId, destination: view.connection.destination } });
    const run: Run = {
      id: randomUUID(), req, profileId: req.profileId, threadId, userMessageId, assistantMessageId, controller: new AbortController(), phase: 'checking', seq: 1, text: '', reasoning: 0,
      notice: null, error: null, message: null, userCancelled: false, invalid: null, done: Promise.resolve()
    };
    this.runs.set(run.id, run);
    while (this.runs.size > FORGET_AFTER) { const k = this.runs.keys().next().value as string; if (!isTerminalPhase(this.runs.get(k)!.phase)) break; this.runs.delete(k); }
    run.done = this.execute(run, snapshot, question).catch((e) => { this.fail(run, e); });
    return this.view(run);
  }

  /**
   * Authorizes and verifies what the user attached. A selection is sent only when the assistant is approved for its source (and the
   * right part of a project) with its CURRENT connection. A manuscript range must be exactly what the stored document holds.
   */
  private verifyAttachment(req: ChatSendRequest): { label: string; text: string; sourceKind: 'project' | 'libraryItem'; sourceTargetId: string; request: SourceRequest; recheck(): string } | null {
    const a = req.attachment;
    if (a.kind === 'none') return null;
    if(a.kind==='capturedReference'){
      const note=this.store.notes.get(a.noteId);
      if(req.place.kind!=='project'||req.place.projectId!==note.projectId)throw new AppError('VALIDATION','This reference is not in the journal project');
      const provenance=this.store.capture.provenance(a.noteId);
      if(!provenance)throw new AppError('VALIDATION','This entry has no saved source reference');
      let text:string,label:string,request:SourceRequest;
      if(provenance.manuscript){
        text=provenance.manuscript.quote;label=`saved reference from “${provenance.manuscript.documentTitle}”`;
        request={kind:'project',targetId:provenance.manuscript.projectId,part:'manuscript'};
      }else if(provenance.reading){
        text=provenance.reading.quote;label=`saved reference from “${provenance.reading.bookTitle}” (${provenance.reading.locator.kind})`;
        request={kind:'libraryItem',targetId:provenance.reading.bookId};
      }else throw new AppError('VALIDATION','This reference has no original reading or manuscript passage');
      if(!text.trim())throw new AppError('UNSUPPORTED_FORMAT','This reference is image-only. Extract and review its text before asking the text assistant.');
      if(text.length>CHAT_LIMITS.maxSelectionChars)throw new AppError('CONTEXT_LIMIT','This reference is too long to attach');
      this.store.assistants.authorize(req.profileId,request);
      return {label,text,sourceKind:request.kind,sourceTargetId:request.targetId,request,recheck:()=>{
        this.store.notes.get(a.noteId);this.store.assistants.authorize(req.profileId,request);
        const current=this.store.capture.provenance(a.noteId),quote=current?.manuscript?.quote??current?.reading?.quote;
        if(quote!==text)throw new AppError('CONFLICT','The saved reference changed. Select it again.');return text;
      }};
    }
    if (a.kind === 'bookSelection') {
      if (req.place.kind !== 'book' || req.place.itemId !== a.itemId) throw new AppError('VALIDATION', 'The selection is not from this book.');
      const entry = this.store.library.getEntry(a.itemId);
      if (entry.kind !== 'imported') throw new AppError('VALIDATION', 'Only imported books can be used here.');
      const request: SourceRequest = { kind: 'libraryItem', targetId: a.itemId };
      this.store.assistants.authorize(req.profileId, request);
      return { label: `selected text from “${entry.title}”`, text: a.text, sourceKind: 'libraryItem', sourceTargetId: a.itemId, request, recheck: () => a.text };
    }
    if (req.place.kind !== 'project' || req.place.projectId !== a.projectId) throw new AppError('VALIDATION', 'The selection is not from this project.');
    const request: SourceRequest = { kind: 'project', targetId: a.projectId, part: 'manuscript' };
    this.store.assistants.authorize(req.profileId, request);
    const readDoc = () => {
      const doc = this.store.documents.get(a.documentId);
      if (doc.projectId !== a.projectId) throw new AppError('VALIDATION', 'The document is not in this project.');
      return doc;
    };
    if (a.kind === 'scene') {
      const text = extractText(readDoc().editorJson);
      if (text.trim() === '') throw new AppError('VALIDATION', 'This scene has no text yet.');
      if (text.length > CHAT_LIMITS.maxSceneChars) throw new AppError('CONTEXT_LIMIT', `This scene is longer than ${CHAT_LIMITS.maxSceneChars.toLocaleString()} characters. Select a part of it instead.`, { kind: 'context_limit' });
      return { label: `the scene “${readDoc().title}”`, text, sourceKind: 'project', sourceTargetId: a.projectId, request, recheck: () => { const t = extractText(readDoc().editorJson); if (t !== text) throw new AppError('CONFLICT', 'The scene changed while the request was prepared. Ask again.', { kind: 'stale_attachment' }); return t; } };
    }
    const check = (): string => {
      const doc = readDoc();
      if (doc.revision !== a.documentRevision) throw new AppError('CONFLICT', 'The editor is not in step with the saved document (unsaved or newer changes). Wait until it shows "Saved", select the text again and retry.', { kind: 'editor_out_of_sync', currentRevision: doc.revision });
      const f = findTextBlock(doc.editorJson, a.blockId);
      if (!f || f.text.slice(a.start, a.end) !== a.text) throw new AppError('CONFLICT', 'The selected text is not in the saved document as selected. Select it again.', { kind: 'stale_attachment' });
      return a.text;
    };
    check();
    return { label: `selected text from “${readDoc().title}”`, text: a.text, sourceKind: 'project', sourceTargetId: a.projectId, request, recheck: check };
  }

  // ---- the run --------------------------------------------------------------------------------------------------------------------

  private binding(snap:Snapshot):ChatHistoryBinding {
    return {connectionId:snap.connectionId,connectionRevision:snap.connectionRevision,adapterType:snap.adapterType,endpointHash:createHash('sha256').update(snap.endpoint).digest('hex'),modelId:snap.modelId};
  }

  /** Only the three most recent completed pairs in this SAME thread are candidates.
   * No legacy or changed-destination context, incomplete answers, or unauthorized
   * source-derived turns are replayed. Whole pairs must fit the character cap.
   */
  private history(run:Run,snap:Snapshot,nonce:string):{view:SentChatHistory;sources:SourceRequest[]} {
    const binding=this.binding(snap),before=this.store.chat.message(run.userMessageId).seq;
    const messages=this.store.chat.messages(run.threadId).filter(m=>m.seq<before);
    const pairs:{user:ChatMessageView;answer:ChatMessageView}[]=[];
    for(let index=messages.length-1;index>0&&pairs.length<CHAT_LIMITS.maxHistoryPairs;index--){
      const answer=messages[index]!,user=messages[index-1]!;
      if(answer.role==='assistant'&&answer.status==='complete'&&user.role==='user'&&user.status==='complete'&&answer.seq===user.seq+1){pairs.unshift({user,answer});index--;}
    }
    const included:SentChatHistory['messages']=[],sources:SourceRequest[]=[];
    let chars=0,includedPairs=0;
    for(const pair of [...pairs].reverse()){
      const sent=this.store.chat.sent(pair.answer.id),old=sent?.binding;
      if(!sent||!old||old.connectionId!==binding.connectionId||old.connectionRevision!==binding.connectionRevision||old.adapterType!==binding.adapterType||old.endpointHash!==binding.endpointHash||old.modelId!==binding.modelId)continue;
      if(sent.attachment?.removed||sent.passages.some(p=>p.removed)||sent.history?.messages.some(m=>m.removed)||sent.sourceRefs?.some(s=>s.removed))continue;
      const refs:ChatHistorySource[]=[...(sent.sourceRefs??[]),...(sent.history?.messages.flatMap(m=>m.sourceRefs)??[])];
      if(sent.attachment)refs.push({kind:sent.attachment.sourceKind,targetId:sent.attachment.sourceTargetId,...(sent.attachment.sourcePart?{part:sent.attachment.sourcePart}:{})});
      for(const passage of sent.passages)refs.push({kind:passage.sourceKind,targetId:passage.sourceTargetId,...(passage.sourcePart?{part:passage.sourcePart}:{})});
      const unique=[...new Map(refs.map(ref=>[`${ref.kind}:${ref.targetId}:${ref.part??''}`,ref])).values()];
      let allowed=true;
      for(const ref of unique){
        if(ref.removed||(ref.kind==='project'&&!['manuscript','lore','notes'].includes(ref.part??''))){allowed=false;break;}
        try{this.store.assistants.authorize(run.profileId,ref);}catch{allowed=false;break;}
      }
      if(!allowed)continue;
      // Rebuild quotations with this request's marker. Never replay an old system
      // message or promote a source quotation into trusted instructions.
      const prior=buildChatPrompt({instructions:'',role:'',mode:'ask',question:sent.question,nonce,
        passages:sent.passages.map(p=>({n:p.n,chunkId:p.chunkId,sourceTitle:p.sourceTitle,locationLabel:p.locationLabel,text:p.text})),
        attachment:sent.attachment?{label:sent.attachment.label,text:sent.attachment.text}:null});
      const userText=prior.messages[1]!.content,answerText=pair.answer.text;
      const size=userText.length+answerText.length;
      if(!answerText.trim()||chars+size>CHAT_LIMITS.maxHistoryChars)continue;
      included.unshift({messageId:pair.user.id,role:'user',text:userText,sourceRefs:unique},{messageId:pair.answer.id,role:'assistant',text:answerText,sourceRefs:unique});
      sources.push(...unique.map(({kind,targetId,part})=>({kind,targetId,...(part?{part}:{})})));
      chars+=size;includedPairs++;
    }
    return {view:{messages:included,includedPairs,omittedPairs:pairs.length-includedPairs},sources};
  }

  private set(run: Run, phase: RunPhase): void { run.phase = phase; run.seq++; }

  /** Throws CONFLICT (request_invalidated) when anything this request depends on changed. Reads stored state every time. */
  private checkUnchanged(run: Run, snap: Snapshot, sources: readonly SourceRequest[]): void {
    const gone = (reason: string, msg: string): never => { throw new AppError('CONFLICT', msg, { kind: 'request_invalidated', reason }); };
    let v: AssistantView;
    try { v = this.store.assistants.viewById(run.profileId); } catch { return gone('assistant_deleted', 'The assistant was deleted, so the request was stopped and its answer discarded.'); }
    if(snap.preset){
      let preset;
      try{preset=this.store.assistants.get(snap.preset.id);}catch{return gone('preset_deleted','The instruction preset was deleted, so this answer was stopped and discarded.');}
      if(preset.revision!==snap.preset.revision)gone('preset_changed','The instruction preset changed, so this answer was stopped and discarded. Ask again with the current instructions.');
    }
    // Approvals first: changing an approval also bumps the profile revision, and the user should be told the precise reason.
    for (const s of sources) {
      try { this.store.assistants.authorize(run.profileId, s); } catch { gone('approval_revoked', 'An approval this request used was withdrawn or changed, so the request was stopped and its answer discarded. Nothing more was sent.'); }
    }
    if (v.profile.revision !== snap.profileRevision) gone('profile_changed', 'The assistant was changed (instructions, connection, model or settings), so the request was stopped and its answer discarded. Ask again.');
    const now = v.connection;
    if (!now || now.id !== snap.connectionId) gone('connection_changed', 'The assistant\'s connection was changed or removed, so the request was stopped and its answer discarded.');
    let c;
    try { c = this.store.connections.get(snap.connectionId); } catch { return gone('connection_changed', 'The connection was deleted, so the request was stopped and its answer discarded.'); }
    if (c.revision !== snap.connectionRevision || c.endpoint !== snap.endpoint || c.adapterType !== snap.adapterType) gone('endpoint_changed', 'The connection\'s address, server type or key was changed, so the request was stopped and its answer discarded. Nothing more was sent.');
    if (v.effectiveModelId !== snap.modelId) gone('model_changed', 'The model was changed, so the request was stopped and its answer discarded.');
    if (now!.destination !== snap.destination) gone('destination_changed', 'The destination of the connection changed, so the request was stopped and its answer discarded.');
  }

  private async execute(run: Run, snap: Snapshot, question: string): Promise<void> {
    const store = this.store;
    const req = run.req;
    const ctrl = run.controller;
    const sources: SourceRequest[] = [];
    const att = this.verifyAttachment(req);
    if (att) sources.push(att.request);
    const guard = (): void => {
      if (run.invalid) throw run.invalid;
      try { this.checkUnchanged(run, snap, sources); } catch (e) { run.invalid = e as AppError; ctrl.abort(); throw e; }
    };
    const profile = store.assistants.get(req.profileId);
    const instructions=req.presetId?store.assistants.get(req.presetId):profile;
    const policy = store.settings.get('ai.relevance') ?? DEFAULT_RELEVANCE;
    let passages: RetrievedPassage[] = [];
    let retrieval: SentContext['retrieval'] = null;

    guard();
    if (req.useSources) {
      this.set(run, 'searching');
      const scope = store.assistants.effectiveScope(req.profileId);
      if (scope.effective.length === 0) {
        const wait = scope.needsConfirmation.length > 0;
        return this.noSources(run, wait ? 'Approved sources exist, but the assistant\'s connection is further away than you confirmed. Confirm the destination in the Grove (Assistants) first. Nothing was sent.' : 'This assistant has no approved sources. Approve a project or book in the Grove (Assistants) first. Nothing was sent.');
      }
      let result;
      try {
        result = await this.deps.knowledge.retrieve(req.profileId, question, { topK: 8, signal: ctrl.signal });
      } catch (e) {
        if (run.invalid) throw run.invalid;
        if (e instanceof AppError && e.code === 'PERMISSION') return this.noSources(run, `${e.message} No source text was sent to a chat model.`);
        throw e;
      }
      if (run.invalid) throw run.invalid;
      const outcome = applyRelevancePolicy(result.passages, policy);
      retrieval = { bestScore: outcome.bestScore, minTopScore: policy.minTopScore, band: policy.band, considered: result.passages.length, kept: outcome.kept.length };
      if (outcome.verdict === 'none') {
        const why = result.passages.length === 0
          ? result.summary
          : `The closest passage scored ${outcome.bestScore!.toFixed(3)}, below the threshold of ${policy.minTopScore.toFixed(2)} (a provisional setting, see Grove > Chat), so nothing counts as support for this question. ${result.passages.length} weak match${result.passages.length === 1 ? ' was' : 'es were'} not shown as sources.`;
        return this.noSources(run, why);
      }
      passages = outcome.kept;
    }

    // The key is read first; everything after this line up to the request is synchronous, so nothing can change in between.
    let apiKey: string | null = null;
    try { apiKey = await store.connections.apiKey(snap.connectionId); } catch (e) { throw e instanceof AppError ? e : new AppError('AUTH', 'The API key could not be read. Enter it again in the Grove.', { kind: 'credential_missing' }); }
    guard();

    // ---- IMMEDIATELY before transmission: permissions, freshness and the selection are checked again --------------------------------
    this.set(run, 'checking');
    const gate = this.deps.knowledge.gateContext(req.profileId, passages);
    if (passages.length > 0 && gate.allowed.length === 0) {
      return this.noSources(run, `The passages found were withheld at the last check (${gate.withheld.map((w) => w.reason).slice(0, 2).join(' ')}). Nothing was sent.`);
    }
    if (att) att.recheck();
    const numbered = gate.allowed.map((p, i) => ({ n: i + 1, id: p.citation.id, p, text: p.text }));
    const prompt = buildChatPrompt({
      instructions: instructions.instructions, role: instructions.role, mode: req.mode, question,
      passages: numbered.map((x) => ({ n: x.n, chunkId: x.id, sourceTitle: x.p.citation.sourceTitle, locationLabel: x.p.citation.locationLabel, text: x.text })),
      attachment: att ? { label: att.label, text: att.text } : null
    });
    const history=req.includeHistory?this.history(run,snap,prompt.nonce):null;
    if(history){prompt.messages.splice(1,0,...history.view.messages.map(message=>({role:message.role,content:message.text})));sources.push(...history.sources);}
    for (const p of gate.allowed) sources.push({ kind: p.citation.source.kind, targetId: p.citation.source.targetId, ...(p.citation.source.part ? { part: p.citation.source.part } : {}) });
    const sentPassages: SentPassage[] = prompt.included.map((p) => {
      const src = numbered.find((x) => x.n === p.n)!.p;
      return { n: p.n, sourceKind: src.citation.source.kind, sourceTargetId: src.citation.source.targetId,...(src.citation.source.part?{sourcePart:src.citation.source.part}:{}), chunkId: p.chunkId, sourceTitle: p.sourceTitle, locationLabel: p.locationLabel, score: src.score, text: p.text };
    });
    const sent: SentContext = {
      binding:this.binding(snap),...(history?{history:history.view}:{}),sourceRefs:[...new Map([
        ...(att?[att.request]:[]),...(history?.sources??[]),
        ...sentPassages.map(p=>({kind:p.sourceKind,targetId:p.sourceTargetId,...(p.sourcePart?{part:p.sourcePart}:{})}))
      ].map(ref=>[`${ref.kind}:${ref.targetId}:${ref.part??''}`,ref])).values()],
      destination: snap.destination as SentContext['destination'], host: hostOf(snap.endpoint), adapterType: snap.adapterType, connectionName: store.connections.get(snap.connectionId).name,
      modelId: snap.modelId, mode: req.mode, question, profileName: profile.name,...(req.presetId?{presetId:instructions.id,presetName:instructions.name}:{}), usedSources: req.useSources, passages: sentPassages,
      attachment: att ? { label: att.label, text: att.text, sourceKind: att.sourceKind, sourceTargetId: att.sourceTargetId,...(att.request.part?{sourcePart:att.request.part}:{}) } : null, retrieval, sentAt: new Date().toISOString()
    };
    guard(); // the very last look; the request is started in the same tick below
    store.chat.updateMessage(run.assistantMessageId, { sent });
    this.set(run, 'waiting');

    const cfg: AdapterConfig = { endpoint: snap.endpoint, modelId: snap.modelId, apiKey };
    const stream = this.deps.stream ?? streamChat;
    const filter = new ThinkFilter();
    const maxChars = this.deps.maxAnswerChars ?? CHAT_LIMITS.maxAnswerChars;
    let finish: { reason: string; clean: boolean } | null = null;
    let cut = false;
    let toolIgnored = false;
    let lastPersist = 0;
    let lastCheck = 0;
    const timer = setInterval(() => { try { guard(); } catch { /* guard() already aborted the request */ } }, this.deps.guardIntervalMs ?? 250);
    const add = (visible: string, hidden: number): void => {
      run.reasoning += hidden;
      if (visible === '') { if (hidden > 0) run.seq++; return; }
      if (run.text.length + visible.length > maxChars) { run.text += visible.slice(0, maxChars - run.text.length); cut = true; } else run.text += visible;
      if (run.phase !== 'streaming') this.set(run, 'streaming'); else run.seq++;
    };
    let streamError: unknown = null;
    try {
      for await (const ev of stream(snap.adapterType as 'ollama' | 'openai-compatible', cfg, prompt.messages, {
        signal: ctrl.signal, fetch: this.deps.fetch, ...this.deps.timeouts, temperature: profile.temperature, maxTokens: profile.maxOutputTokens
      }) as AsyncIterable<StreamEvent>) {
        if (run.invalid) break;
        const t = Date.now();
        if (t - lastCheck > 100) { lastCheck = t; guard(); }
        if (ev.kind === 'content') { const r = filter.push(ev.text); add(r.visible, r.hidden); }
        else if (ev.kind === 'reasoning') { run.reasoning += ev.chars; run.seq++; }
        else if (ev.kind === 'tool_ignored') toolIgnored = true;
        else if (ev.kind === 'finish') finish = { reason: ev.reason, clean: ev.clean };
        if (cut) break;
        if (t - lastPersist > 1000 && run.text !== '') { lastPersist = t; store.chat.updateMessage(run.assistantMessageId, { text: run.text }); }
      }
      const tail = filter.end();
      add(tail.visible, tail.hidden);
    } catch (e) { streamError = e; } finally { clearInterval(timer); }

    // ---- outcome ---------------------------------------------------------------------------------------------------------------------
    if (run.invalid) {
      // Scope, profile, connection, endpoint or model changed (or approval was revoked) mid-request: the partial output is discarded.
      const inv = run.invalid;
      run.text = '';
      this.finish(run, 'discarded', { text: '', status: 'discarded', note: `${inv.message}`, error: null, citations: [], unverified: [] });
      return;
    }
    const note: string[] = [];
    if (toolIgnored) note.push('The model asked to use a tool. Nocturne offers no tools, so the request was ignored.');
    const noteText = (): string | null => (note.length ? note.join(' ') : null);
    if (streamError) {
      const err = streamError instanceof AppError ? streamError : new AppError('PROVIDER_UNAVAILABLE', 'The answer failed for an unexpected reason.', { kind: 'unexpected' });
      if (err.code === 'CANCELLED' || run.userCancelled) {
        const partial = this.sanitize(run, prompt.included.map((p) => p.n));
        this.finish(run, 'cancelled', { text: partial.text, status: 'cancelled', note: run.text === '' ? 'You stopped the request before any text arrived.' : 'You stopped the answer. The text shown is only what had arrived, so it is incomplete.', error: null, citations: this.citationsOf(partial.valid, sentPassages), unverified: partial.unverified });
        return;
      }
      const partial = this.sanitize(run, prompt.included.map((p) => p.n));
      const status: AnswerStatus = run.text === '' ? 'failed' : 'incomplete';
      this.finish(run, 'failed', { text: partial.text, status, note: run.text === '' ? null : 'The request failed part-way. The text shown is only what had arrived, so it is incomplete.', error: { code: err.code, message: safeDetail(err.message, apiKey ? [apiKey] : [], 400) }, citations: this.citationsOf(partial.valid, sentPassages), unverified: partial.unverified });
      return;
    }
    const sane = this.sanitize(run, prompt.included.map((p) => p.n));
    const citations = this.citationsOf(sane.valid, sentPassages);
    if (run.text.trim() === '') {
      const reasoningOnly = run.reasoning > 0;
      const error = reasoningOnly
        ? { code: 'PROVIDER_UNAVAILABLE', message: `The model produced only hidden reasoning (${run.reasoning.toLocaleString()} characters) and no answer. Reasoning text is not shown as an answer. Try a larger output limit, a shorter request or another model.` }
        : { code: 'PROVIDER_UNAVAILABLE', message: 'The model returned an empty answer. Nothing was invented in its place.' };
      this.finish(run, 'failed', { text: '', status: 'failed', note: noteText(), error, citations: [], unverified: [] });
      return;
    }
    const incomplete = cut || finish === null || !finish.clean || finish.reason === 'length';
    if (incomplete) {
      note.push(cut ? `The answer was cut at ${maxChars.toLocaleString()} characters.` : finish && finish.reason === 'length' ? 'The model stopped at its output limit, so the answer is cut off.' : 'The connection ended before the server said the answer was finished.');
    }
    if (sane.unverified.length > 0) note.push(`The model wrote ${sane.unverified.length} citation marker${sane.unverified.length === 1 ? '' : 's'} that match no passage that was sent (${sane.unverified.map((n) => `[${n}]`).join(', ')}). They were replaced and are not citations.`);
    if (req.useSources && sentPassages.length > 0 && sane.valid.length === 0 && req.mode === 'ask') note.push('The answer cites none of the passages that were sent.');
    let proposalId: string | null = null;
    if (!incomplete && req.mode === 'rewrite' && req.attachment.kind === 'manuscriptRange') {
      const replacement = cleanReplacement(run.text);
      const a = req.attachment;
      if (replacement === '') note.push('The model returned no replacement text, so no suggestion was stored.');
      else if (replacement.length > CHAT_LIMITS.maxProposalChars) note.push(`The suggested text is longer than ${CHAT_LIMITS.maxProposalChars.toLocaleString()} characters, so no suggestion was stored.`);
      else if (replacement === a.text) note.push('The model returned the same text, so there is nothing to review.');
      else {
        try {
          const p: EditProposal = store.proposals.create({
            projectId: a.projectId, documentId: a.documentId, blockId: a.blockId, baseRevision: a.documentRevision, start: a.start, end: a.end, originalText: a.text, proposedText: replacement,
            provenance: {
              profileId: run.profileId, profileName: profile.name, modelId: snap.modelId, connectionName: sent.connectionName, destination: sent.destination, host: sent.host,
              cited: sentPassages.map((s) => ({ chunkId: s.chunkId, sourceTitle: s.sourceTitle, locationLabel: s.locationLabel })), instruction: question
            }
          });
          proposalId = p.id;
          note.push('This is a suggestion only. Nothing in your manuscript has changed. Review the difference and accept or reject it.');
        } catch (e) {
          note.push(e instanceof AppError ? `No suggestion was stored: ${e.message}` : 'No suggestion was stored.');
        }
      }
    }
    this.finish(run, 'done', { text: sane.text, status: incomplete ? 'incomplete' : 'complete', note: note.length ? note.join(' ') : null, error: null, citations, unverified: sane.unverified, proposalId });
  }

  private sanitize(run: Run, suppliedNumbers: readonly number[]): { text: string; valid: number[]; unverified: number[] } {
    const c = checkAnswerCitations(run.text, suppliedNumbers);
    return { text: c.text, valid: c.valid, unverified: c.unverified };
  }

  private citationsOf(valid: readonly number[], sent: readonly SentPassage[]): AnswerCitation[] {
    return valid.map((n) => {
      const p = sent.find((x) => x.n === n)!;
      const live = this.resolveLive(p.chunkId);
      return { n, chunkId: p.chunkId, sourceTitle: p.sourceTitle, locationLabel: p.locationLabel, excerpt: p.text.replace(/\s+/g, ' ').slice(0, 240), resolution: live.resolution, reason: live.reason };
    });
  }

  private resolveLive(chunkId: string): { resolution: CitationResolution; reason: string | null } {
    try {
      const t = this.deps.knowledge.openCitation(chunkId);
      return { resolution: t.citation.resolution, reason: t.citation.reason };
    } catch {
      return { resolution: 'missing', reason: 'This passage is no longer in the index (the source was re-indexed, changed or removed).' };
    }
  }

  private noSources(run: Run, why: string): void {
    this.finish(run, 'no_sources', { text: '', status: 'no_sources', note: why, error: null, citations: [], unverified: [] });
  }

  private fail(run: Run, e: unknown): void {
    if (isTerminalPhase(run.phase)) return;
    const err = e instanceof AppError ? e : new AppError('STORAGE', 'The request failed for an unexpected reason.');
    if (err.code === 'CANCELLED') { this.finish(run, 'cancelled', { text: run.text, status: 'cancelled', note: 'The request was stopped before it was sent.', error: null, citations: [], unverified: [] }); return; }
    if (err.details.kind === 'request_invalidated') { this.finish(run, 'discarded', { text: '', status: 'discarded', note: err.message, error: null, citations: [], unverified: [] }); return; }
    this.finish(run, 'failed', { text: run.text, status: run.text === '' ? 'failed' : 'incomplete', note: null, error: { code: err.code, message: err.message }, citations: [], unverified: [] });
  }

  private finish(run: Run, phase: RunPhase, r: { text: string; status: AnswerStatus; note: string | null; error: { code: string; message: string } | null; citations: AnswerCitation[]; unverified: number[]; proposalId?: string | null }): void {
    run.text = r.text;
    run.error = r.error;
    run.notice = r.note;
    try {
      this.store.chat.updateMessage(run.assistantMessageId, { text: r.text, status: r.status, note: r.note, error: r.error, citations: r.citations, unverified: r.unverified, proposalId: r.proposalId ?? null });
      run.message = this.store.chat.message(run.assistantMessageId);
    } catch (e) {
      // The assistant (and with it this conversation) was deleted while the request ran: there is nothing to store, and that is not an error.
      if (!(e instanceof AppError && e.code === 'NOT_FOUND')) run.error = run.error ?? { code: 'STORAGE', message: 'The answer could not be stored: ' + (e instanceof Error ? safeDetail(e.message, [], 200) : 'unknown') };
    }
    this.set(run, phase);
  }

  // ---- reading and control ---------------------------------------------------------------------------------------------------------

  private view(run: Run): ChatRunView {
    return {
      runId: run.id, threadId: run.threadId, userMessageId: run.userMessageId, assistantMessageId: run.assistantMessageId, phase: run.phase, seq: run.seq, text: run.text,
      message: run.message, reasoningChars: run.reasoning, notice: run.notice ?? (run.phase === 'streaming' || run.phase === 'waiting' || run.phase === 'searching' || run.phase === 'checking' ? RUN_PHASE_LABELS[run.phase] : null), error: run.error
    };
  }

  private run(id: string): Run {
    const r = this.runs.get(id);
    if (!r) throw new AppError('NOT_FOUND', 'This request is no longer tracked. Reload the conversation to see what was stored.');
    return r;
  }

  poll(runId: string): ChatRunView { return this.view(this.run(runId)); }

  /** Stops the request. The HTTP request is aborted for real; what had arrived is kept and labelled as stopped. */
  cancel(runId: string): ChatRunView {
    const r = this.run(runId);
    if (!isTerminalPhase(r.phase)) { r.userCancelled = true; r.controller.abort(); }
    return this.view(r);
  }

  /** Waits for a request to finish (tests). */
  async whenDone(runId: string): Promise<ChatRunView> { const r = this.run(runId); await r.done; return this.view(r); }

  /** The stored conversation with each citation re-checked against the live source. */
  thread(profileId: string, place: ChatPlace): { threadId: string | null; messages: ChatMessageView[] } {
    const id = this.store.chat.threadId(profileId, place);
    if (!id) return { threadId: null, messages: [] };
    const messages = this.store.chat.messages(id).map((m) => (m.citations.length === 0 ? m : { ...m, citations: m.citations.map((c) => ({ ...c, ...this.resolveLive(c.chunkId) })) }));
    return { threadId: id, messages };
  }
}
