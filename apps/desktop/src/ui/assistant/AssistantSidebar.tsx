import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANSWER_STATUS_LABELS, CHAT_LIMITS, CHAT_MODES, CHAT_MODE_LABELS, DEFAULT_ASSISTANT_ID, DESTINATION_LABELS, GRANT_PART_LABELS, RUN_PHASE_LABELS, formatRoute, isTerminalPhase,
  type AnswerCitation, type AssistantView, type ChatAttachment, type ChatMessageView, type ChatMode, type ChatPlace, type ChatRunView, type ChatStatus, type CitationResolution, type ConnectionView,
  type SentContext
} from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { DestinationBadge, hostOf } from '../grove/shared';
import { setJump, restartReader } from '../knowledge/jump';
import { openInTab } from '../lore/LoreView';
import { SafeText } from './SafeText';
import { sessionFor } from './session';
import { canResetSubmittedDraft, consumeActionNonce, conversationOptions, conversationPlaceId, selectionGrantRequest } from './conversationSetup';
import './assistant-conversation.css';
import type { ReadingSelection } from '../capture/captureLogic';
import { openCapture } from '../capture/captureStore';
import { BansheeOrb, BansheeSoundControl } from './BansheeOrb';
import { playBansheeChime, registerInlineBanshee, setBansheePhase, useBansheeState } from './bansheeStore';

/** What the host page has selected right now. Text from a book, or a range inside one manuscript block. */
export type HostSelection =
  | { kind: 'book'; text: string; /** Where in the book it is, when the reader could tell (NF-10). */ reading?: ReadingSelection }
  | { kind: 'manuscript'; documentId: string; blockId: string; start: number; end: number; text: string };

export interface SidebarProps {
  surface?: 'global' | 'inline';
  referenceNoteId?: string;
  /** A user-requested draft only: never sends a question or grants a source automatically. */
  draftRequest?: { text: string; nonce: number; mode?: ChatMode; selection?: HostSelection; autoSend?: boolean };
  place: ChatPlace;
  placeTitle: string;
  host: 'reader' | 'writer';
  go(path: string): void;
  onClose(): void;
  selection: HostSelection | null;
  onClearSelection(): void;
  /** Writer: the scene that is open (for "summarize this scene" and the way back after a citation). */
  scene?: { documentId: string; title: string } | null;
  /** Writer: saves pending edits and returns the saved revision, or says why that is not possible. */
  prepare?(documentId: string): Promise<{ ok: true; revision: number } | { ok: false; reason: string }>;
  /** A suggestion was stored: the suggestions list refreshes. */
  onProposals?(): void;
  /** The route of the page the sidebar is on, used for "Back" after a citation was opened. */
  returnPath: string;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const placeId = conversationPlaceId;
// "Passage found" means the cited passage still exists at its stored location. It says nothing about whether the passage supports the
// sentence it is attached to; the note under the list says so (Task 14).
const RES_LABEL: Record<CitationResolution, string> = { resolved: 'Passage found', stale: 'Source changed', missing: 'Source missing' };

/** Whether this assistant may be sent text from this place (the main process enforces it again; this only explains it). */
function selectionScope(view: AssistantView | null, place: ChatPlace): { allowed: boolean; why: string } {
  if (place.kind === 'workspace') return { allowed: false, why: 'Open a book or manuscript to attach selected text.' };
  if (!view) return { allowed: false, why: 'Opening Banshee…' };
  if (!view.connection) return { allowed: false, why: 'This assistant has no model connection.' };
  const match = (g: { kind: string; targetId: string; parts: string[] }): boolean =>
    place.kind === 'book' ? g.kind === 'libraryItem' && g.targetId === place.itemId : g.kind === 'project' && g.targetId === place.projectId && g.parts.includes('manuscript');
  if (view.scope.effective.some(match)) return { allowed: true, why: '' };
  if (view.scope.needsConfirmation.some(match)) return { allowed: false, why: 'The connection’s destination changed. Confirm it before sending this text.' };
  return { allowed: false, why: place.kind === 'book' ? 'This assistant is not approved to use this book, so selected text is not sent.' : 'This assistant is not approved to use this manuscript, so selected text is not sent.' };
}

export function AssistantSidebar(p: SidebarProps) {
  return <BansheeConversation key={`${p.host}:${placeId(p.place)}`} {...p}/>;
}

function BansheeConversation(p: SidebarProps) {
  const app = useApp();
  const spirit = useBansheeState();
  const key = `${p.host}:${placeId(p.place)}`;
  const session = sessionFor(key);
  const wsKey = `assistant:${placeId(p.place)}`;
  const [assistants, setAssistants] = useState<AssistantView[] | null>(null);
  const [profileId, setProfileId] = useState<string>(DEFAULT_ASSISTANT_ID);
  const [presetId, setPresetId] = useState('');
  const [connections, setConnections] = useState<ConnectionView[]>([]);
  const [setupPending, setSetupPending] = useState(false);
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [draft, setDraftState] = useState(session.draft);
  const [mode, setModeState] = useState<ChatMode>(session.mode);
  const composer = useRef({ draft: session.draft, mode: session.mode, revision: 0 });
  function setDraft(next: string) {
    if (composer.current.draft !== next) { composer.current.draft = next; composer.current.revision++; }
    setDraftState(next);
  }
  function setMode(next: ChatMode) {
    if (composer.current.mode !== next) { composer.current.mode = next; composer.current.revision++; }
    setModeState(next);
  }
  const [useSources, setUseSources] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [includeSelection, setIncludeSelection] = useState(false);
  const [pinnedSelection, setPinnedSelection] = useState<HostSelection | null>(null);
  const selection = pinnedSelection ?? p.selection;
  const [actionNonce, setActionNonce] = useState<number | null>(null);
  const pendingAction = useRef<{ nonce: number; mode: ChatMode; restoreDraft: string } | null>(null);
  const autoSent = useRef<number | null>(null);
  const [approving, setApproving] = useState(false);
  const [sending, setSending] = useState(false);
  const sendPending = useRef(false);
  const [runId, setRunId] = useState<string | null>(session.runId);
  const [run, setRun] = useState<ChatRunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [openNote, setOpenNote] = useState<Record<string, string>>({});
  const [live, setLive] = useState<Record<string, { resolution: CitationResolution; reason: string | null }>>({});
  const [restored, setRestored] = useState(false);
  const [backTo, setBackTo] = useState(session.backTo);
  const [referenceId,setReferenceId]=useState<string|null>(p.referenceNoteId??null);
  const [reference,setReference]=useState<{title:string;source:string;textReady:boolean}|null>(null);
  const [referenceError,setReferenceError]=useState('');
  useEffect(()=>p.surface==='global'?undefined:registerInlineBanshee(),[p.surface]);
  useEffect(()=>{setReferenceId(p.referenceNoteId??null);if(p.referenceNoteId){setMode('ask');setIncludeSelection(false);}},[p.referenceNoteId]);
  useEffect(()=>{
    let alive=true;setReference(null);setReferenceError('');
    if(!referenceId)return;
    void Promise.all([call('note:get',{id:referenceId}),call('capture:provenance',{noteId:referenceId})]).then(([note,source])=>{
      if(alive)setReference({title:note.title,source:source?.reading?.bookTitle??source?.manuscript?.documentTitle??'Original reference',textReady:!!(source?.reading?.quote||source?.manuscript?.quote)});
    }).catch(e=>{if(alive)setReferenceError(errText(e));});
    return()=>{alive=false;};
  },[referenceId]);
  // Reader only (Task 14): the reader pane is short (about 440 px at 1440x900), so once a conversation exists the destination and
  // source details fold into one summary line that still names the destination; the user can reopen them at any time.
  const [factsOpen, setFactsOpen] = useState(false);
  const foldedOnce = useRef(false);
  useEffect(() => {
    if (p.host !== 'reader' || foldedOnce.current || messages.length === 0) return;
    foldedOnce.current = true;
    setFactsOpen(false);
  }, [p.host, messages.length]);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const incoming = p.draftRequest ?? (spirit.request.action && spirit.request.place && JSON.stringify(spirit.request.place) === JSON.stringify(p.place)
    ? { text: spirit.request.draftText ?? '', nonce: spirit.nonce, mode: spirit.request.action, selection: spirit.request.selection, autoSend: true } : undefined);
  useEffect(() => {
    if (!incoming) return;
    const request = incoming.text;
    if (incoming.mode) {
      if (!consumeActionNonce(session, incoming.nonce)) return;
      pendingAction.current = { nonce: incoming.nonce, mode: incoming.mode, restoreDraft: pendingAction.current?.restoreDraft ?? draft };
      setPinnedSelection(incoming.selection ?? null); setReferenceId(null);
      setDraft(request); setMode(incoming.mode); setIncludeSelection(!!incoming.selection); setUseSources(false);
      setActionNonce(incoming.autoSend ? incoming.nonce : null);
    } else {
      const next = !draft.trim() ? request : draft.includes(request) ? draft : `${draft}\n\n${request}`;
      setDraft(next); setMode('ask'); session.draft = next; session.mode = 'ask';
    }
    const ticket = requestAnimationFrame(() => textRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(ticket);
  }, [incoming?.nonce]);
  useEffect(() => () => { if (pendingAction.current) { session.draft = pendingAction.current.restoreDraft; session.mode = 'ask'; } }, [session]);
  const modes = useMemo(() => CHAT_MODES.filter((m) => p.place.kind === 'workspace' ? m === 'ask' : p.host === 'writer' ? true : m !== 'rewrite'), [p.host, p.place.kind]);
  const view = assistants?.find((a) => a.profile.id === profileId) ?? null;
  const sel = selectionScope(view, p.place);
  const sourcesAvailable = (status?.approvedSources ?? 0) > 0;

  // ---- loading --------------------------------------------------------------------------------------------------------------
  const loadAssistants = useCallback(async () => {
    const [base, saved, links] = await Promise.all([call('assistant:ensureDefault'), call('assistant:list'), call('connection:list')]);
    const list = [base, ...saved.filter(item => item.profile.id !== base.profile.id)];
    setAssistants(list); setConnections(links);
    return list;
  }, []);
  const loadThread = useCallback(async (pid: string) => {
    if (!pid) { setMessages([]); return; }
    const t = await call('chat:thread', { profileId: pid, place: p.place });
    setMessages(t.messages);
  }, [p.place]);
  const loadStatus = useCallback(async (pid: string) => {
    if (!pid) { setStatus(null); return; }
    setStatus(await call('chat:status', { profileId: pid }));
  }, []);

  useEffect(() => {
    let live2 = true;
    void (async () => {
      try {
        const [list, ws] = await Promise.all([loadAssistants(), call('workspace:get', { workspace: wsKey })]);
        if (!live2) return;
        setProfileId(DEFAULT_ASSISTANT_ID);
        const options = conversationOptions(ws, list);
        setPresetId(options.presetId); setUseSources(!pendingAction.current && options.useSources); setIncludeHistory(options.includeHistory);
        setRestored(true);
      } catch (e) { if (live2) setLoadError(errText(e)); }
    })();
    return () => { live2 = false; };
  }, [loadAssistants, wsKey]);

  useEffect(() => {
    if (!restored) return;
    void call('workspace:set', { workspace: wsKey, state: { schemaVersion: 2, profileId, presetId, useSources, includeHistory } }).catch(() => undefined);
  }, [restored, profileId, presetId, useSources, includeHistory, wsKey]);

  useEffect(() => {
    if (!restored) return;
    setError(null);
    void loadThread(profileId).catch((e) => setLoadError(errText(e)));
    void loadStatus(profileId).catch((e) => setLoadError(errText(e)));
  }, [restored, profileId, loadThread, loadStatus]);

  useEffect(() => { session.draft = draft; }, [draft, session]);
  useEffect(() => { session.mode = mode; }, [mode, session]);

  // ---- following a request ------------------------------------------------------------------------------------------------------
  useEffect(() => {
    session.runId = runId;
    if (!runId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastPhase = '';
    const tick = async (): Promise<void> => {
      try {
        const v = await call('chat:poll', { runId });
        if (stop) return;
        setRun(v);
        // Screen readers hear a change of phase, not every word.
        if (v.phase !== lastPhase) { lastPhase = v.phase; setAnnounce(RUN_PHASE_LABELS[v.phase]); }
        if (isTerminalPhase(v.phase)) {
          setBansheePhase(v.phase === 'done' ? 'ready' : 'attention');
          if(v.phase === 'done')void playBansheeChime();
          // Stored messages are read first, so the finished answer replaces the live one without a gap or a duplicate.
          await Promise.all([loadThread(profileId), loadStatus(profileId)]).catch(() => undefined);
          if (stop) return;
          setRunId(null);
          setRun(null);
          if (v.message?.proposalId) p.onProposals?.();
          return;
        }
      } catch {
        // The request is no longer tracked (for example after a restart): what was stored is shown instead.
        if (!stop) { setRunId(null); setRun(null); void loadThread(profileId).catch(() => undefined); }
        return;
      }
      if (!stop) timer = setTimeout(() => void tick(), 150);
    };
    void tick();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, profileId, loadThread, loadStatus, session]);

  // Keep the newest text in view while an answer streams, unless the user scrolled up to read.
  // Task 14 fix: when a stored conversation is first shown, start at its newest message (it used to open at the oldest one, because
  // the "near the bottom" test above is false for a long log scrolled to the top).
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const first = messages.length > 0 && shownFor.current !== profileId;
    if (first) shownFor.current = profileId;
    if (first || el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [messages, run?.seq, profileId]);

  const running = runId !== null;
  useEffect(()=>{if(running)setBansheePhase('working');},[running]);
  useEffect(()=>()=>setBansheePhase('idle'),[]);

  // ---- sending ----------------------------------------------------------------------------------------------------------------
  const wantsSelection = mode === 'explain' || mode === 'rewrite' || (mode === 'summarize' && selection !== null) || (mode === 'ask' && includeSelection);
  const tooLong = selection !== null && selection.text.length > CHAT_LIMITS.maxSelectionChars;
  const needsSelection = mode === 'explain' || mode === 'rewrite' || (mode === 'summarize' && p.host === 'reader');
  const blockedReason: string | null =
    !restored || !status || setupPending ? 'Opening the model connection…'
    : status && status.state !== 'ready' ? status.message
    : referenceId && referenceError ? referenceError
    : referenceId && !reference ? 'Opening the selected reference…'
    : referenceId && reference && !reference.textReady ? 'This reference has no reviewed text. Extract its text first, or remove it to ask a general question.'
    : needsSelection && selection === null ? (p.host === 'reader' ? 'Select some text in the book first.' : 'Select some text in the manuscript first.')
    : wantsSelection && selection !== null && !sel.allowed ? sel.why
    : wantsSelection && tooLong ? `Select at most ${CHAT_LIMITS.maxSelectionChars.toLocaleString()} characters (you selected ${selection!.text.length.toLocaleString()}).`
    : mode === 'summarize' && p.host === 'writer' && selection === null && !(p.scene && sel.allowed) ? (sel.allowed ? 'Open a scene or select text to summarize.' : sel.why)
    : mode === 'ask' && draft.trim() === '' ? 'Type a question.'
    : null;

  async function send(): Promise<void> {
    if (running || blockedReason || sendPending.current) return;
    const submittedAction = pendingAction.current;
    const submittedComposer = { revision: composer.current.revision, actionNonce: submittedAction?.nonce ?? null };
    sendPending.current = true; setSending(true);
    void playBansheeChime(true);
    setError(null);
    try {
      let attachment: ChatAttachment = { kind: 'none' };
      if(referenceId) attachment={kind:'capturedReference',noteId:referenceId};
      else if (selection && (wantsSelection)) {
        if (selection.kind === 'book' && p.place.kind === 'book') attachment = { kind: 'bookSelection', itemId: p.place.itemId, text: selection.text };
        else if (selection.kind === 'manuscript' && p.place.kind === 'project') {
          const prep = await p.prepare?.(selection.documentId);
          if (!prep || !prep.ok) throw new Error(prep && !prep.ok ? prep.reason : 'The editor could not be prepared.');
          attachment = { kind: 'manuscriptRange', projectId: p.place.projectId, documentId: selection.documentId, documentRevision: prep.revision, blockId: selection.blockId, start: selection.start, end: selection.end, text: selection.text };
        }
      } else if (mode === 'summarize' && p.host === 'writer' && p.scene && p.place.kind === 'project') {
        const prep = await p.prepare?.(p.scene.documentId);
        if (!prep || !prep.ok) throw new Error(prep && !prep.ok ? prep.reason : 'The editor could not be prepared.');
        attachment = { kind: 'scene', projectId: p.place.projectId, documentId: p.scene.documentId };
      }
      const question = draft.trim();
      const v = await call('chat:send', { profileId, ...(presetId ? { presetId } : {}), includeHistory, place: p.place, mode, question, useSources: useSources && sourcesAvailable, attachment });
      session.lastQuestion = question;
      // NF-10: remember which place in the book this answer is about, so "Save idea to brainstorm" can record it. Memory only (lost on restart).
      if (attachment.kind === 'bookSelection' && selection?.kind === 'book' && selection.reading) session.answerReading[v.assistantMessageId] = selection.reading;
      setRun(v);
      setRunId(v.runId);
      setAnnounce(RUN_PHASE_LABELS[v.phase]);
      const sameAction = pendingAction.current === submittedAction;
      const untouched = canResetSubmittedDraft(submittedComposer, { revision: composer.current.revision, actionNonce: pendingAction.current?.nonce ?? null });
      if (sameAction && submittedAction) { pendingAction.current = null; setActionNonce(null); }
      if (sameAction && untouched) {
        const previousDraft = submittedAction?.restoreDraft ?? '';
        setPinnedSelection(null); setDraft(previousDraft); setMode('ask'); session.draft = previousDraft; session.mode = 'ask';
      }
      await loadThread(profileId).catch(() => undefined);
    } catch (e) {
      setError(errText(e)); // the question stays in the box
    } finally { sendPending.current = false; setSending(false); }
  }

  useEffect(() => {
    if (actionNonce === null || autoSent.current === actionNonce || !pendingAction.current || mode !== pendingAction.current.mode || running || sending || sendPending.current || blockedReason) return;
    autoSent.current = actionNonce;
    void send();
  }, [actionNonce, mode, running, sending, blockedReason, draft, profileId, status]);

  const grantRequest = selectionGrantRequest(view, p.place);
  const approvalParts = grantRequest?.parts ?? [];
  async function approveSelection(): Promise<void> {
    if (!grantRequest || approving || running) return;
    setApproving(true); setError(null);
    try {
      const approved = await call('assistant:grant', grantRequest);
      setAssistants(current => current?.map(item => item.profile.id === approved.profile.id ? approved : item) ?? [approved]);
      await loadStatus(profileId);
    } catch (e) { setError(errText(e)); }
    finally { setApproving(false); }
  }

  function cancelAction() {
    const restoredDraft = pendingAction.current?.restoreDraft ?? draft;
    setDraft(restoredDraft); session.draft = restoredDraft; session.mode = 'ask'; pendingAction.current = null;
    setActionNonce(null); setPinnedSelection(null); setIncludeSelection(false); setMode('ask');
  }

  async function chooseConnection(id: string) {
    if (running || setupPending) return;
    setSetupPending(true); setError(null);
    try { await app.setSetting('ai.defaultConnectionId', id || null); await loadAssistants(); await loadStatus(profileId); }
    catch (e) { setError(errText(e)); }
    finally { setSetupPending(false); }
  }

  async function stop(): Promise<void> {
    if (!runId) return;
    try { setRun(await call('chat:cancel', { runId })); } catch (e) { setError(errText(e)); }
  }

  async function clearThread(): Promise<void> {
    try {
      const t = await call('chat:thread', { profileId, place: p.place });
      if (t.threadId) await call('chat:deleteThread', { threadId: t.threadId });
      setMessages([]); setConfirmClear(false); setAnnounce('Conversation deleted.');
    } catch (e) { setError(errText(e)); }
  }

  // ---- citations ------------------------------------------------------------------------------------------------------------------
  async function openCitation(c: AnswerCitation): Promise<void> {
    setOpenNote((n) => ({ ...n, [c.chunkId]: '' }));
    try {
      const t = await call('knowledge:openCitation', { chunkId: c.chunkId });
      setLive((l) => ({ ...l, [c.chunkId]: { resolution: t.citation.resolution, reason: t.citation.reason } }));
      if (t.open.to === 'none') { setOpenNote((n) => ({ ...n, [c.chunkId]: `Cannot open: ${t.open.to === 'none' ? t.open.why : ''}` })); return; }
      if (t.open.to === 'reader') {
        const sameBook = p.place.kind === 'book' && p.place.itemId === t.open.itemId;
        if (sameBook) {
          // The way back: where the reader was before the jump.
          const state = await call('reader:getState', { itemId: t.open.itemId }).catch(() => null);
          session.backTo = state?.locator ? { label: 'where you were reading', kind: 'reader', itemId: t.open.itemId, locator: state.locator } : null;
          setBackTo(session.backTo);
          setJump({ itemId: t.open.itemId, locator: t.open.locator, label: 'the assistant', returnTo: p.returnPath });
          restartReader();
        } else {
          setJump({ itemId: t.open.itemId, locator: t.open.locator, label: 'the assistant', returnTo: p.returnPath });
          p.go(formatRoute({ name: 'reader', itemId: t.open.itemId }));
        }
        return;
      }
      const w = t.open;
      setJump({ recordId: w.recordId, blockId: w.blockId, quote: w.quote, label: 'the assistant', returnTo: p.returnPath });
      app.selectProject(w.projectId);
      if (p.host === 'writer' && p.place.kind === 'project' && p.place.projectId === w.projectId && w.tab === 'manuscript') {
        // Same page: the open scene changes, so the way back is remembered here.
        if (p.scene && p.scene.documentId !== w.recordId) { session.backTo = { label: `“${p.scene.title}”`, kind: 'document', documentId: p.scene.documentId }; setBackTo(session.backTo); }
        await openInTab(w.projectId, 'manuscript', w.recordId, p.go);
        app.bumpData();
      } else {
        await openInTab(w.projectId, w.tab, w.recordId, p.go);
      }
    } catch (e) { setOpenNote((n) => ({ ...n, [c.chunkId]: errText(e) })); }
  }

  async function goBack(): Promise<void> {
    const b = session.backTo;
    if (!b) return;
    session.backTo = null; setBackTo(null);
    try {
      if (b.kind === 'document' && p.place.kind === 'project') { await openInTab(p.place.projectId, 'manuscript', b.documentId, p.go); app.bumpData(); }
      else if (b.kind === 'reader') { setJump({ itemId: b.itemId, locator: b.locator as never, label: 'the assistant', returnTo: p.returnPath }); restartReader(); }
    } catch (e) { setError(errText(e)); }
  }

  // ---- display -------------------------------------------------------------------------------------------------------------------
  const shown = messages.filter((m) => !(run && m.id === run.assistantMessageId) && !(running && m.status === 'running'));
  const retry = (m: ChatMessageView): void => {
    const idx = messages.findIndex((x) => x.id === m.id);
    const q = messages.slice(0, idx).reverse().find((x) => x.role === 'user');
    if (q) { setDraft(q.text); if (m.mode) setMode(m.mode); textRef.current?.focus(); }
  };

  /** NF-10: opens the confirm dialog for this answer. It sends nothing; it only reads what is already on screen. */
  const captureAnswer = (m: ChatMessageView, opener: HTMLElement): void => {
    openCapture({
      kind: 'assistant', messageId: m.id, answerText: m.text, citedChunkIds: m.citations.map((c) => c.chunkId), assistantName: view?.profile.name ?? '', modelId: m.modelId,
      placeTitle: p.placeTitle, selection: session.answerReading[m.id] ?? null, preferredProjectId: p.place.kind === 'project' ? p.place.projectId : null
    }, opener);
  };

  const factsBody = () => view && (
    <div className="assistant-facts" data-testid="assistant-facts">
      {view.connection
        ? <p><DestinationBadge destination={view.connection.destination} host={hostOf(view.connection.endpoint)} /> <span className="muted small">model {view.effectiveModelId || 'not set'}</span></p>
        : <p className="warn small">No model connection. <button type="button" className="linkish" onClick={() => p.go(formatRoute({ name: 'grove', tab: 'assistants' }))}>Open the Main Deck</button></p>}
      <p className="muted small" data-testid="assistant-scope">
        {view.scope.effective.length === 0 ? 'Approved sources: none.' : `Approved sources: ${view.scope.effective.map((g) => g.targetTitle ?? 'unavailable').join(', ')}.`}
        {view.scope.needsConfirmation.length > 0 && ` ${view.scope.needsConfirmation.length} waiting for your confirmation of this destination.`}
      </p>
    </div>
  );

  if (loadError && !assistants) return <aside className="assistant" aria-label="Banshee" data-testid="assistant"><p role="alert" className="error">Banshee could not be loaded: {loadError}. Reading and writing are not affected.</p></aside>;

  return (
    <aside className="assistant" aria-label="Banshee" data-testid="assistant" data-host={p.host}>
      {p.surface!=='global'&&<div className="assistant-head">
        <div className="banshee-identity"><BansheeOrb small phase={running?'working':error?'attention':spirit.phase}/><div><h2 id={`asst-h-${key}`}>Banshee</h2><small>{p.placeTitle}</small></div></div>
        <button type="button" className="secondary" data-action="assistant-close" onClick={p.onClose}>Close</button>
      </div>}
      <p className="sr-only" role="status" aria-live="polite" data-testid="assistant-live">{announce}</p>
      {p.surface!=='global'&&<BansheeSoundControl/>}

      {assistants && assistants.length === 0 ? (
        <div className="empty" data-testid="assistant-none" role="status">
          <p><strong>No model configuration is set up yet.</strong> Connect a model for generated answers and approve the sources it may use. Local reading, writing and library search remain available.</p>
          <button type="button" data-action="goto-assistants" onClick={() => p.go(formatRoute({ name: 'grove', tab: 'assistants' }))}>Configure Banshee on the Main Deck</button>
          <p className="muted small">{p.host === 'reader' ? 'Reading' : 'Writing'} works fully without one.</p>
        </div>
      ) : (
        <>
          {view?.connection && <div className="assistant-connection small"><DestinationBadge destination={view.connection.destination} host={hostOf(view.connection.endpoint)} /> <span>{view.effectiveModelId || 'Choose a model'}</span></div>}
          <details className="assistant-profile assistant-advanced" open={factsOpen} onToggle={event => setFactsOpen(event.currentTarget.open)}>
            <summary>Model, instructions &amp; sources</summary>
            <label htmlFor={`asst-connection-${key}`}>Model connection</label>
            <select id={`asst-connection-${key}`} data-testid="assistant-connection" value={app.settings['ai.defaultConnectionId'] ?? ''} disabled={running || setupPending} onChange={event => void chooseConnection(event.target.value)}>
              <option value="">Automatic · saved connection</option>
              {connections.map(item => <option key={item.connection.id} value={item.connection.id}>{item.connection.name} · {item.connection.modelId || 'model not set'}</option>)}
            </select>
            <label htmlFor={`asst-select-${key}`}>Instruction preset <span className="muted small">(optional)</span></label>
            <select id={`asst-select-${key}`} data-testid="assistant-preset" value={presetId} disabled={running} onChange={(e) => { setPresetId(e.target.value); }}>
              <option value="">None · Banshee default</option>
              {(assistants ?? []).filter(item => item.profile.id !== DEFAULT_ASSISTANT_ID).map((a) => (
                <option key={a.profile.id} value={a.profile.id}>{a.profile.name}</option>
              ))}
            </select>
            <p className="muted small">Presets add reusable instructions. They do not change the model connection or source permissions.</p>
            {view && factsBody()}
            <button type="button" className="linkish" onClick={() => p.go(formatRoute({ name: 'grove', tab: 'connections' }))}>Model connection settings</button>
            <label className="check small"><input type="checkbox" data-testid="include-history" checked={includeHistory} disabled={running} onChange={event => setIncludeHistory(event.target.checked)} /> Include this conversation’s history</label>
            <label className="check small"><input type="checkbox" data-testid="use-sources" checked={useSources && sourcesAvailable} disabled={running || !sourcesAvailable} onChange={event => setUseSources(event.target.checked)} /> Search approved sources and cite them</label>
            {!sourcesAvailable && <p className="muted small">General chat and approved selections work without a source index.</p>}
          </details>
            {status && status.state !== 'ready' && (
              <p role="status" className="warn-box small" data-testid="assistant-state" data-state={status.state}>
                {status.message}{' '}
                <button type="button" data-action="goto-grove" onClick={() => p.go(formatRoute({ name: 'grove', tab: 'connections' }))}>Set up the model connection</button>
              </p>
            )}
            {status && status.state === 'ready' && <p className="muted small" data-testid="assistant-state" data-state="ready">{status.message}</p>}

          {backTo && (
            <p className="assistant-back"><button type="button" data-action="assistant-back" onClick={() => void goBack()}>← Back to {backTo.label}</button></p>
          )}

          <div className="assistant-log" ref={logRef} role="log" aria-live="off" aria-label="Conversation" data-testid="assistant-log" tabIndex={0}>
            {shown.length === 0 && !run && <p className="muted small">Ask Banshee a question{p.place.kind === 'workspace' ? ', or open a book or project for contextual help.' : ` about ${p.placeTitle}.`} Conversations are saved on this computer.</p>}
            {shown.map((m) => (
              <MessageView key={m.id} m={m} live={live} openNote={openNote} onOpen={(c) => void openCitation(c)} onRetry={() => retry(m)} onReview={() => p.onProposals?.()} onCapture={(opener) => captureAnswer(m, opener)} />
            ))}
            {run && (
              <article className="msg msg-assistant msg-live" data-testid="assistant-live-message" data-phase={run.phase} aria-busy={!isTerminalPhase(run.phase)}>
                <header><strong>Banshee</strong> <span className="status-pill" data-run-phase={run.phase}>{RUN_PHASE_LABELS[run.phase]}</span></header>
                {run.text !== '' ? <SafeText text={run.text} citations={new Set<number>()} /> : <p className="muted small">{run.reasoningChars > 0 ? `The model is reasoning (${run.reasoningChars.toLocaleString()} characters hidden). Reasoning is not shown as an answer.` : RUN_PHASE_LABELS[run.phase]}</p>}
                <p className="muted small">Citations are checked when the answer is complete.</p>
              </article>
            )}
          </div>

          {error && <p role="alert" className="error small" data-testid="assistant-error">{error}</p>}

          <div className="assistant-compose">
            {referenceId && <div className="banshee-reference" role="note"><strong>{reference?.title??'Selected reference'}</strong><p>{reference?.source}</p><p>The preserved passage is attached. Its original source approval is checked before sending.</p><button type="button" disabled={running} onClick={()=>setReferenceId(null)}>Remove reference from this question</button></div>}
            {(selection || p.scene || mode !== 'ask') && <div role="group" aria-label="What to do with this text" className="view-toggle assistant-modes">
              {modes.filter(m => m === 'ask' ? mode !== 'ask' : m === 'summarize' ? !!selection || !!p.scene : !!selection).map((m) => (
                <button key={m} type="button" data-mode={m} aria-pressed={mode === m} disabled={running || (!!referenceId && m!=='ask')}
                  onClick={() => { if (m === 'ask') cancelAction(); else { setMode(m); setUseSources(false); } }}>{m === 'ask' ? 'Chat' : CHAT_MODE_LABELS[m]}</button>
              ))}
            </div>}

            {selection ? (
              <div className="assistant-selection" data-testid="assistant-selection">
                <p className="small">
                  <strong>Selected text</strong> ({selection.text.length.toLocaleString()} characters): <q>{selection.text.slice(0, 90)}{selection.text.length > 90 ? '…' : ''}</q>{' '}
                  <button type="button" className="secondary" data-action="clear-selection" onClick={() => { cancelAction(); p.onClearSelection(); }}>Forget selection</button>
                </p>
                {mode === 'ask' && (
                  <label className="check small"><input type="checkbox" checked={includeSelection} disabled={running} onChange={(e) => setIncludeSelection(e.target.checked)} /> Send the selected text with my question</label>
                )}
                {wantsSelection && (sel.allowed
                  ? <p className="muted small" data-testid="selection-scope">This text will be sent to {view?.connection ? <DestinationBadge destination={view.connection.destination} host={hostOf(view.connection.endpoint)} /> : 'the assistant'}.</p>
                  : <div className="assistant-consent small" data-testid="selection-scope"><p>{sel.why}</p>{view?.connection && <><p>Allow {p.place.kind === 'book' ? `“${p.placeTitle}”` : `“${p.placeTitle}” (${approvalParts.map(part => GRANT_PART_LABELS[part]).join(', ')})`} to be sent to <DestinationBadge destination={view.connection.destination} host={hostOf(view.connection.endpoint)} />. {actionNonce !== null ? 'Then Banshee will carry out your selected action.' : 'Nothing is sent until you send your question.'}</p><button type="button" data-action="approve-selection" disabled={approving || running} onClick={() => void approveSelection()}>{approving ? 'Approving…' : actionNonce !== null ? 'Allow and continue' : 'Allow this source'}</button></>}</div>)}
              </div>
            ) : (
              <p className="muted small">{p.host === 'reader' ? 'Select text in the book to ask about it.' : mode === 'summarize' ? (p.scene ? `Without a selection, the whole scene “${p.scene.title}” is summarized.` : 'Open a scene to summarize it.') : 'Select text in the manuscript to ask about it or to get a suggested rewrite.'}</p>
            )}

            <label htmlFor={`asst-q-${key}`} className="sr-only">Your question</label>
            <textarea id={`asst-q-${key}`} ref={textRef} rows={p.host === 'reader' ? 2 : 3} value={draft} maxLength={CHAT_LIMITS.maxQuestionChars} data-testid="assistant-input"
              placeholder={mode === 'ask' ? 'Ask a question…' : 'Optional: tell the assistant what you want (Ctrl+Enter sends).'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); } }} />
            <div className="dialog-actions">
              <button type="button" data-action="assistant-send" disabled={running || sending || blockedReason !== null} onClick={() => void send()}>{sending ? 'Sending…' : mode === 'rewrite' ? 'Get a suggestion' : 'Send'}</button>
              {running && <button type="button" data-action="assistant-stop" onClick={() => void stop()}>Stop</button>}
              {blockedReason && !running && <span className="muted small" data-testid="assistant-blocked">{blockedReason}</span>}
            </div>
          </div>
          <details className="assistant-notes"><summary>Conversation details</summary>
            <p className="muted small" data-testid="history-note">{includeHistory ? 'Recent turns from this conversation are included. Turn history off in model and source settings for a standalone question.' : 'History is off. Each question is sent on its own.'}</p>
            <p className="muted small">The assistant can only write text here. It cannot change your books, your manuscript or any setting{p.host === 'writer' ? '; a rewrite becomes a suggestion that you review and accept' : ''}. Answers can be wrong; check citations.</p>
          </details>

          {profileId && messages.length > 0 && (
            <div className="assistant-foot">
              {confirmClear ? (
                <>
                  <span className="small">Delete this conversation ({messages.length} messages) from this computer?</span>
                  <button type="button" data-action="clear-confirm" onClick={() => void clearThread()}>Delete</button>
                  <button type="button" className="secondary" onClick={() => setConfirmClear(false)}>Keep</button>
                </>
              ) : (
                <button type="button" className="secondary" data-action="clear-thread" disabled={running} onClick={() => setConfirmClear(true)}>Delete this conversation…</button>
              )}
            </div>
          )}
        </>
      )}
    </aside>
  );
}

function MessageView({ m, live, openNote, onOpen, onRetry, onReview, onCapture }: {
  m: ChatMessageView;
  live: Record<string, { resolution: CitationResolution; reason: string | null }>;
  openNote: Record<string, string>;
  onOpen(c: AnswerCitation): void;
  onRetry(): void;
  onReview(): void;
  onCapture(opener: HTMLElement): void;
}) {
  const [sent, setSent] = useState<SentContext | null | 'loading' | 'error'>(null);
  const cites = new Set(m.citations.map((c) => c.n));
  if (m.role === 'user') {
    return (
      <article className="msg msg-user" data-role="user">
        <header><strong>You</strong></header>
        <p className="msg-text">{m.text}</p>
        {m.note && <p className="muted small">With {m.note}.</p>}
      </article>
    );
  }
  const label = m.status === 'cancelled' ? 'Stopped (incomplete)' : ANSWER_STATUS_LABELS[m.status];
  const loadSent = (open: boolean): void => {
    if (!open || sent !== null) return;
    setSent('loading');
    void call('chat:sent', { messageId: m.id }).then((s) => setSent(s)).catch(() => setSent('error'));
  };
  return (
    <article className="msg msg-assistant" data-role="assistant" data-status={m.status} data-message-id={m.id}>
      <header>
        <strong>Banshee</strong> <span className="status-pill" data-answer-status={m.status}>{label}</span>
        {m.modelId && <span className="muted small"> {m.modelId}{m.destination ? ` · ${DESTINATION_LABELS[m.destination]}` : ''}</span>}
      </header>
      {m.text !== '' && <SafeText text={m.text} citations={cites} onCite={(n) => { const c = m.citations.find((x) => x.n === n); if (c) onOpen(c); }} />}
      {m.status === 'no_sources' && (
        <div className="warn-box small" role="status" data-testid="no-sources">
          <p><strong>No supporting sources found.</strong> {m.note}</p>
          <p className="muted">Nothing was sent to the chat model. You can ask again with “Search approved sources” turned off to get an answer that is clearly <em>not</em> from your sources.</p>
        </div>
      )}
      {m.status !== 'no_sources' && m.note && <p className={m.status === 'complete' ? 'muted small' : 'warn small'} data-testid="assistant-note">{m.note}</p>}
      {m.error && <p role="alert" className="error small" data-testid="assistant-msg-error">{m.error.message}</p>}
      {m.unverifiedMarkers.length > 0 && <p className="warn small" data-testid="unverified">Citation markers {m.unverifiedMarkers.map((n) => `[${n}]`).join(', ')} named no passage that was sent; they were replaced and are not citations.</p>}
      {m.citations.length > 0 && (
        <ol className="citation-list assistant-cites" aria-label="Sources used in this answer" data-testid="answer-citations">
          {m.citations.map((c) => {
            const l = live[c.chunkId] ?? { resolution: c.resolution, reason: c.reason };
            return (
              <li key={c.chunkId} value={c.n} data-resolution={l.resolution} data-citation={c.chunkId}>
                <p><strong>[{c.n}] {c.sourceTitle}</strong> · {c.locationLabel} <span className="status-pill" data-resolution={l.resolution}>{RES_LABEL[l.resolution]}</span></p>
                <p className="excerpt small">{c.excerpt}</p>
                {l.reason && <p className="warn small">{l.reason}</p>}
                <button type="button" data-action="open-passage" disabled={l.resolution === 'missing'} onClick={() => onOpen(c)}>{l.resolution === 'stale' ? 'Open (it changed)' : 'Open passage'}</button>
                {openNote[c.chunkId] && <p role="status" className="warn small">{openNote[c.chunkId]}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {m.citations.length > 0 && <p className="muted small" data-testid="citation-caveat">&ldquo;Passage found&rdquo; means the numbered source points at a real passage that was sent with the question. Prose &amp; Plunder does not check that the passage actually supports the sentence it is attached to: read the excerpt. Only numbered markers are checked; a title or quotation in the answer text is not a verified citation.</p>}
      {(m.status === 'complete' || m.status === 'incomplete' || m.status === 'cancelled') && m.text.trim() !== '' && (
        <p className="small"><button type="button" className="secondary" data-action="capture-answer" title="Choose any writing project and keep this answer in its journal." onClick={(e) => onCapture(e.currentTarget)}>Save to journal</button></p>
      )}
      {m.proposalId && <p className="small"><button type="button" data-action="review-suggestion" onClick={onReview}>Review the suggestion</button> <span className="muted">Nothing in your manuscript has changed.</span></p>}
      {(m.status === 'failed' || m.status === 'cancelled' || m.status === 'incomplete' || m.status === 'no_sources' || m.status === 'discarded') && <button type="button" className="secondary" data-action="assistant-retry" onClick={onRetry}>Ask again…</button>}
      {m.hasSentContext && (
        <details className="sent-details" data-testid="sent-details" onToggle={(e) => loadSent((e.target as HTMLDetailsElement).open)}>
          <summary>What was sent</summary>
          {sent === 'loading' && <p className="muted small">Loading…</p>}
          {sent === 'error' && <p className="warn small">The record could not be read.</p>}
          {sent && sent !== 'loading' && sent !== 'error' && <SentView s={sent} />}
        </details>
      )}
    </article>
  );
}

function SentView({ s }: { s: SentContext }) {
  return (
    <div className="sent-view small" data-testid="sent-view">
      <dl>
        <dt>Destination</dt><dd><DestinationBadge destination={s.destination} host={s.host} /> via “{s.connectionName}”</dd>
        <dt>Model</dt><dd>{s.modelId}</dd>
        <dt>Assistant</dt><dd>{s.profileName}: its role and instructions were sent as the system message</dd>
        {s.presetName && <><dt>Instruction preset</dt><dd>{s.presetName}</dd></>}
        <dt>Conversation history</dt><dd>{s.history ? `${s.history.messages.length} earlier messages included (${s.history.omittedPairs} earlier pairs omitted).` : 'No earlier messages were sent.'}</dd>
        <dt>Sent at</dt><dd>{new Date(s.sentAt).toLocaleString()}</dd>
        <dt>Your question</dt><dd>{s.question || '(none)'}</dd>
        <dt>Sources searched</dt><dd>{s.usedSources ? (s.retrieval ? `yes; best match ${s.retrieval.bestScore?.toFixed(3) ?? 'none'}, threshold ${s.retrieval.minTopScore}` : 'yes') : 'no'}</dd>
      </dl>
      {s.history && s.history.messages.length > 0 && <details className="sent-history"><summary>Earlier messages sent with this question</summary>{s.history.messages.map(message => <div key={message.messageId}><strong>{message.role === 'user' ? 'You' : 'Banshee'}</strong>{message.removed ? <p className="muted">Removed because source permission was withdrawn.</p> : <pre className="sent-text">{message.text}</pre>}</div>)}</details>}
      {s.attachment && (
        <div data-testid="sent-attachment"><strong>Your text, sent from {s.attachment.label}:</strong>
          {s.attachment.removed ? <p className="muted">Removed because the approval for this source was withdrawn.</p> : <pre className="sent-text">{s.attachment.text}</pre>}
        </div>
      )}
      {s.passages.length === 0 ? <p className="muted">No source passages were sent.</p> : (
        <ol className="sent-passages">
          {s.passages.map((p) => (
            <li key={p.chunkId} value={p.n} data-sent-passage>
              <strong>[{p.n}] {p.sourceTitle}</strong> · {p.locationLabel} <span className="muted">(score {p.score.toFixed(3)})</span>
              {p.removed ? <p className="muted">Removed because the approval for this source was withdrawn.</p> : <pre className="sent-text">{p.text}</pre>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
