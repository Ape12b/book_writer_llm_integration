// Contextual assistance (Task 13a): chat requests, answers, what was sent, relevance policy, citation checks, safe rendering of model
// output, word diffs and reviewed edit proposals. Pure types and rules: no network, no storage, no secrets. Used by the main process
// (services) and by the renderer (display), so nothing here may touch node:* modules.
import { AppError } from './errors';
import type { CapabilityResult, Destination, GrantPart } from './grove';
import type { CitationResolution } from './knowledge';
import { MENTION_NODE_TYPE, readMentionNode } from './mentions';
import type { EditorDoc, EditorNode } from './records';
// Not imported from settings.ts: settings.ts imports this file (the relevance setting), and a cycle would break module start-up.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

// ---------------------------------------------------------------------------------------------------------------------
// Limits

export const CHAT_LIMITS = {
  maxQuestionChars: 4000,
  /** Selected text (reader or manuscript) that may be attached to one request. */
  maxSelectionChars: 8000,
  /** Whole-scene context for "summarize this scene". Longer scenes are refused, not silently cut. */
  maxSceneChars: 24_000,
  /** Model output kept in memory and stored. A longer answer is cut and labelled incomplete. */
  maxAnswerChars: 60_000,
  /** One streamed line (SSE or NDJSON). A longer line is a protocol error. */
  maxStreamLineChars: 256 * 1024,
  /** Wait for the first byte of an answer (a local model may need time to load). */
  firstByteTimeoutMs: 120_000,
  /** Silence between two chunks of a running answer. */
  idleTimeoutMs: 60_000,
  /** One whole answer. */
  totalTimeoutMs: 600_000,
  /** A proposed replacement is at most this long. */
  maxProposalChars: 12_000,
  /** Threads kept per assistant and place; messages per thread. */
  maxMessagesPerThread: 400,
  maxHistoryPairs:3,
  maxHistoryChars:12_000
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Requests

export const CHAT_MODES = ['ask', 'explain', 'summarize', 'rewrite'] as const;
export type ChatMode = (typeof CHAT_MODES)[number];
export const isChatMode = (v: unknown): v is ChatMode => (CHAT_MODES as readonly unknown[]).includes(v);
export const CHAT_MODE_LABELS: Record<ChatMode, string> = { ask: 'Ask', explain: 'Explain selection', summarize: 'Summarize', rewrite: 'Suggest a rewrite' };

/** App-wide conversation, an imported book, or a writing project. Workspace chat adds no implicit document context. */
export type ChatPlace = { kind:'workspace' } | { kind: 'book'; itemId: string } | { kind: 'project'; projectId: string };
export const placeKey = (p: ChatPlace): string => p.kind==='workspace'?'workspace':(p.kind === 'book' ? `book:${p.itemId}` : `project:${p.projectId}`);

/** What the user attached to a request. The renderer names it; the main process verifies it against stored data where it can. */
export type ChatAttachment =
  | { kind: 'none' }
  /** A saved immutable reference. Main resolves the quote and checks its ORIGINAL source approval. */
  | { kind:'capturedReference';noteId:string }
  /** Text the user selected in a book. Needs the assistant to be approved for that book. */
  | { kind: 'bookSelection'; itemId: string; text: string }
  /** A range inside one manuscript block. The main process checks it against the stored document. */
  | { kind: 'manuscriptRange'; projectId: string; documentId: string; documentRevision: number; blockId: string; start: number; end: number; text: string }
  /** The whole current scene; the main process reads it from storage (the renderer does not send the text). */
  | { kind: 'scene'; projectId: string; documentId: string };

export interface ChatSendRequest {
  profileId: string;
  /** Optional reusable role/instructions only. Model, conversation and source permissions stay with profileId. */
  presetId?:string;
  /** Explicitly opts into bounded history for this request; omitted means no replay. */
  includeHistory?:boolean;
  place: ChatPlace;
  mode: ChatMode;
  question: string;
  /** Search approved indexed sources and cite them. Off: question/attachment and any separately opted-in eligible history only. */
  useSources: boolean;
  attachment: ChatAttachment;
}

/** Validates the place of a conversation (an imported book or a project). */
export function parseChatPlace(raw: unknown): ChatPlace {
  const pl = raw as Record<string, unknown> | null | undefined;
  if(pl&&pl.kind==='workspace')return {kind:'workspace'};
  if (pl && pl.kind === 'book' && isUuid(pl.itemId)) return { kind: 'book', itemId: pl.itemId };
  if (pl && pl.kind === 'project' && isUuid(pl.projectId)) return { kind: 'project', projectId: pl.projectId };
  throw new AppError('VALIDATION', 'The conversation has no valid place.', { field: 'place' });
}

const hasControl = (s: string): boolean => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s); // eslint-disable-line no-control-regex

/** Validates an untrusted request. Returns a clean copy; throws VALIDATION naming what is wrong. */
export function validateChatSend(raw: Record<string, unknown>): ChatSendRequest {
  const bad = (m: string, field?: string): AppError => new AppError('VALIDATION', m, field ? { field } : {});
  if (!isUuid(raw.profileId)) throw bad('Choose an assistant first.', 'profileId');
  if(raw.presetId!==undefined&&raw.presetId!==null&&!isUuid(raw.presetId))throw bad('Choose a saved instruction preset.','presetId');
  if(raw.includeHistory!==undefined&&typeof raw.includeHistory!=='boolean')throw bad('Conversation history must be on or off.','includeHistory');
  if (!isChatMode(raw.mode)) throw bad('Choose what to ask.', 'mode');
  const place = parseChatPlace(raw.place);
  const q = typeof raw.question === 'string' ? raw.question.replace(/\r\n?/g, '\n').trim() : '';
  if (q.length > CHAT_LIMITS.maxQuestionChars) throw bad(`The question can have at most ${CHAT_LIMITS.maxQuestionChars} characters.`, 'question');
  if (hasControl(q)) throw bad('The question contains characters that cannot be sent.', 'question');
  if (typeof raw.useSources !== 'boolean') throw bad('Say whether to use approved sources.', 'useSources');
  const a = (raw.attachment ?? { kind: 'none' }) as Record<string, unknown>;
  const sel = (t: unknown): string => {
    if (typeof t !== 'string' || t.trim() === '') throw bad('The selected text is empty.', 'attachment');
    if (t.length > CHAT_LIMITS.maxSelectionChars) throw bad(`The selection can have at most ${CHAT_LIMITS.maxSelectionChars} characters. Select a shorter passage.`, 'attachment');
    return t;
  };
  let attachment: ChatAttachment;
  if (a.kind === 'none') attachment = { kind: 'none' };
  else if(a.kind==='capturedReference') {
    if(!isUuid(a.noteId))throw bad('Choose a saved reference.','attachment');
    attachment={kind:'capturedReference',noteId:a.noteId};
  }
  else if (a.kind === 'bookSelection') {
    if (!isUuid(a.itemId)) throw bad('Invalid book.', 'attachment');
    attachment = { kind: 'bookSelection', itemId: a.itemId, text: sel(a.text) };
  } else if (a.kind === 'manuscriptRange') {
    const n = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000_000 ? v : -1);
    if (!isUuid(a.projectId) || !isUuid(a.documentId) || typeof a.blockId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(a.blockId)) throw bad('Invalid selection.', 'attachment');
    const start = n(a.start), end = n(a.end), rev = n(a.documentRevision);
    if (start < 0 || end <= start || rev < 1) throw bad('Invalid selection.', 'attachment');
    attachment = { kind: 'manuscriptRange', projectId: a.projectId, documentId: a.documentId, documentRevision: rev, blockId: a.blockId, start, end, text: sel(a.text) };
  } else if (a.kind === 'scene') {
    if (!isUuid(a.projectId) || !isUuid(a.documentId)) throw bad('Invalid scene.', 'attachment');
    attachment = { kind: 'scene', projectId: a.projectId, documentId: a.documentId };
  } else throw bad('Unknown attachment.', 'attachment');
  const mode = raw.mode;
  if ((mode === 'explain' || mode === 'rewrite') && attachment.kind !== 'bookSelection' && attachment.kind !== 'manuscriptRange' && !(mode==='explain'&&attachment.kind==='capturedReference')) {
    throw bad(mode === 'rewrite' ? 'Select the passage to rewrite first.' : 'Select the passage to explain first.', 'attachment');
  }
  if (mode === 'rewrite' && attachment.kind !== 'manuscriptRange') throw bad('Rewrites are suggested only for your own manuscript, never for imported books.', 'mode');
  if (mode === 'summarize' && attachment.kind === 'none') throw bad('Select a passage (or open a scene) to summarize first.', 'attachment');
  if (mode === 'ask' && q === '') throw bad('Type a question first.', 'question');
  if (attachment.kind === 'bookSelection' && place.kind !== 'book') throw bad('A book selection belongs in the reader.', 'attachment');
  if ((attachment.kind === 'manuscriptRange' || attachment.kind === 'scene') && place.kind !== 'project') throw bad('A manuscript selection belongs in the Writing Hall.', 'attachment');
  return { profileId: raw.profileId,...(isUuid(raw.presetId)?{presetId:raw.presetId}:{}),...(raw.includeHistory===undefined?{}:{includeHistory:raw.includeHistory as boolean}), place, mode, question: q, useSources: raw.useSources, attachment };
}

/** The question text actually used when the user left it empty (explain, summarize, rewrite have a default). */
export function effectiveQuestion(mode: ChatMode, question: string): string {
  if (question !== '') return question;
  switch (mode) {
    case 'explain': return 'Explain the selected passage in plain words.';
    case 'summarize': return 'Summarize the selected text briefly.';
    case 'rewrite': return 'Suggest a clearer rewrite of the selected passage that keeps its meaning and voice.';
    case 'ask': return '';
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What was sent, answers, runs

/** One source passage that was put into a request, exactly as sent (after the send-time gate). */
export interface SentPassage {
  n: number;
  /** The approved source this passage came from (so revoking it can remove the stored text). */
  sourceKind: 'project' | 'libraryItem';
  sourceTargetId: string;
  sourcePart?:GrantPart;
  chunkId: string;
  sourceTitle: string;
  locationLabel: string;
  score: number;
  /** The passage text that was sent. Emptied when the user revokes the source (see ChatRepository.purgeSourceText). */
  text: string;
  removed?: boolean;
}

/** Everything that left the computer for one answer, for the "What was sent" view. */
export interface ChatHistoryBinding {connectionId:string;connectionRevision:number;adapterType:string;endpointHash:string;modelId:string}
export interface ChatHistorySource {kind:'project'|'libraryItem';targetId:string;part?:GrantPart;removed?:boolean}
export interface SentHistoryMessage {messageId:string;role:'user'|'assistant';text:string;sourceRefs:ChatHistorySource[];removed?:boolean}
export interface SentChatHistory {messages:SentHistoryMessage[];includedPairs:number;omittedPairs:number}

export interface SentContext {
  /** Saved endpoint fingerprint, not an endpoint/key. Legacy unbound turns cannot be replayed. */
  binding?:ChatHistoryBinding;
  /** Exact earlier messages sent with this request, after current permission checks. */
  history?:SentChatHistory;
  /** Cumulative source provenance, including answers derived from approved history. */
  sourceRefs?:ChatHistorySource[];
  destination: Destination;
  /** Host and port only, never a path or a key. */
  host: string;
  adapterType: string;
  connectionName: string;
  modelId: string;
  mode: ChatMode;
  /** The question text sent. */
  question: string;
  /** The profile's role and instructions were sent as the system message. */
  profileName: string;
  /** Optional instructions used for this answer; never changes the model or source permissions. */
  presetId?:string;
  presetName?:string;
  usedSources: boolean;
  passages: SentPassage[];
  /** The user's selection or scene text that was sent, or null. */
  attachment: { label: string; text: string; sourceKind: 'project' | 'libraryItem'; sourceTargetId: string;sourcePart?:GrantPart; removed?: boolean } | null;
  /** Retrieval details: the policy and scores that decided what counted as support. */
  retrieval: { bestScore: number | null; minTopScore: number; band: number; considered: number; kept: number } | null;
  sentAt: string;
}

export type AnswerStatus = 'complete' | 'incomplete' | 'failed' | 'cancelled' | 'no_sources' | 'discarded' | 'running';
export const ANSWER_STATUS_LABELS: Record<AnswerStatus, string> = {
  complete: 'Complete', incomplete: 'Incomplete', failed: 'Failed', cancelled: 'Stopped', no_sources: 'No supporting sources', discarded: 'Discarded', running: 'Running'
};

/** A citation marker that appears in an answer, and what it maps to. Only passages that were really sent can be cited. */
export interface AnswerCitation {
  n: number;
  chunkId: string;
  sourceTitle: string;
  locationLabel: string;
  excerpt: string;
  /** Live state when the answer was shown; re-checked on opening. */
  resolution: CitationResolution;
  reason: string | null;
}

export interface ChatMessageView {
  id: string;
  threadId: string;
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  status: AnswerStatus;
  /** Why it is not complete, in plain words. */
  note: string | null;
  error: { code: string; message: string } | null;
  citations: AnswerCitation[];
  /** [n] markers in the model output that do not match any passage that was sent. They were replaced in `text`. */
  unverifiedMarkers: number[];
  hasSentContext: boolean;
  proposalId: string | null;
  mode: ChatMode | null;
  modelId: string | null;
  destination: Destination | null;
  createdAt: string;
}

export interface ChatThreadSummary {
  id: string;
  profileId: string;
  profileName: string | null;
  placeKind: ChatPlace['kind'];
  placeId: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

export const RUN_PHASES = ['checking', 'searching', 'waiting', 'streaming', 'done', 'no_sources', 'failed', 'cancelled', 'discarded'] as const;
export type RunPhase = (typeof RUN_PHASES)[number];
export const RUN_PHASE_LABELS: Record<RunPhase, string> = {
  checking: 'Checking permissions…', searching: 'Searching approved sources…', waiting: 'Waiting for the model…', streaming: 'Answering…',
  done: 'Answer complete', no_sources: 'No supporting sources found', failed: 'The request failed', cancelled: 'Stopped', discarded: 'Stopped and discarded'
};
export const isTerminalPhase = (p: RunPhase): boolean => p === 'done' || p === 'no_sources' || p === 'failed' || p === 'cancelled' || p === 'discarded';

/** The state of one request, polled by the renderer while it runs. `text` is the partial answer so far. */
export interface ChatRunView {
  runId: string;
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  phase: RunPhase;
  /** Increases with every change, so the renderer can tell a new poll from an old one. */
  seq: number;
  text: string;
  /** The final or partial message once it exists (phase is terminal). */
  message: ChatMessageView | null;
  /** Count of characters of hidden reasoning the model produced. It is not shown as an answer. */
  reasoningChars: number;
  notice: string | null;
  error: { code: string; message: string } | null;
}

export interface ChatStatus {
  profileId: string;
  /** 'ready': a connection and model exist. The other values explain what is missing, in the order the user can fix it. */
  state: 'no_connection' | 'no_model' | 'ready';
  message: string;
  destination: Destination | null;
  host: string | null;
  connectionName: string | null;
  modelId: string;
  generation: CapabilityResult | null;
  approvedSources: number;
  /** Approved sources that need the user's confirmation for the connection's destination first. */
  sourcesNeedingConfirmation: number;
  embeddingConfigured: boolean;
  relevance: RelevancePolicy;
}

// ---------------------------------------------------------------------------------------------------------------------
// Relevance policy (what counts as "supporting sources")

export interface RelevancePolicy {
  /** The best passage must score at least this (cosine of normalized vectors), else NOTHING counts as support. */
  minTopScore: number;
  /** Other passages must be within this distance of the best one. */
  band: number;
}
/**
 * CALIBRATION (honest limits): chosen from ONE live run with the embedding model text-embedding-nomic-embed-text-v1.5 on a corpus of
 * 11 passages and 12 questions (tests/live/corpus.ts, docs/VALIDATION_LOG.md "Task 12 live validation"). Best scores of the 11
 * answerable questions: 0.617 to 0.769. Best score of the one unanswerable question: 0.532. The default sits in the middle of that gap
 * (0.575, rounded to 0.58). This is NOT a general property of cosine scores: another embedding model, a language other than English,
 * or a large library with many similar passages will have a different scale. The numbers are configurable (Grove, Chat tab) and the
 * "no supporting sources" state always shows the best score next to the threshold, so a wrong default is visible.
 */
export const DEFAULT_RELEVANCE: RelevancePolicy = { minTopScore: 0.58, band: 0.12 };

export function isRelevancePolicy(v: unknown): v is RelevancePolicy {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.minTopScore === 'number' && Number.isFinite(o.minTopScore) && o.minTopScore >= 0 && o.minTopScore <= 1
    && typeof o.band === 'number' && Number.isFinite(o.band) && o.band >= 0 && o.band <= 1;
}

export interface RelevanceOutcome<T> {
  kept: T[];
  /** Passages that were found but do not count as support. */
  rejected: T[];
  bestScore: number | null;
  /** 'none': nothing found or the best passage is below the threshold. */
  verdict: 'supported' | 'none';
}

/** Applies the policy. Input need not be sorted. Never keeps anything when the best passage is below `minTopScore`. */
export function applyRelevancePolicy<T extends { score: number }>(passages: readonly T[], policy: RelevancePolicy = DEFAULT_RELEVANCE): RelevanceOutcome<T> {
  const sorted = [...passages].sort((a, b) => b.score - a.score);
  const best = sorted[0]?.score ?? null;
  if (best === null || best < policy.minTopScore) return { kept: [], rejected: sorted, bestScore: best, verdict: 'none' };
  const kept = sorted.filter((p) => p.score >= best - policy.band);
  return { kept, rejected: sorted.filter((p) => !kept.includes(p)), bestScore: best, verdict: 'supported' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Safe rendering of model output. Output is data: it is shown as text, never as HTML, and nothing in it is loaded or opened.

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'b'; text: string }
  | { t: 'i'; text: string }
  | { t: 'code'; text: string }
  /** A citation marker that maps to a passage that was sent. */
  | { t: 'cite'; n: number }
  /** A link written by the model. Shown as text with its address; never a clickable link and never fetched. */
  | { t: 'link'; text: string; url: string }
  /** An image written by the model. Never loaded: this only says what was left out. */
  | { t: 'image'; alt: string; url: string };

export type SafeBlock =
  | { t: 'p'; inline: Inline[] }
  | { t: 'h'; inline: Inline[] }
  | { t: 'ul' | 'ol'; items: Inline[][] }
  | { t: 'code'; text: string };

const SAFE_URL_SHOWN = 300;
const cleanUrl = (u: string): string => u.replace(/[\u0000-\u001f\u007f\s]+/g, '').slice(0, SAFE_URL_SHOWN); // eslint-disable-line no-control-regex

/** Parses inline markdown-lite. `valid` is the set of citation numbers that really exist; other markers stay plain text (the service already replaced them). */
export function parseInline(src: string, valid: ReadonlySet<number> = new Set()): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  let text = '';
  const flush = (): void => { if (text) { out.push({ t: 'text', text }); text = ''; } };
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^!\[([^\]\n]{0,200})\]\(([^)\n]{0,2000})\)/.exec(rest))) { flush(); out.push({ t: 'image', alt: m[1]!, url: cleanUrl(m[2]!) }); i += m[0].length; continue; }
    if ((m = /^\[([^\]\n]{1,300})\]\(([^)\n]{0,2000})\)/.exec(rest)) && !/^\d{1,3}$/.test(m[1]!)) { flush(); out.push({ t: 'link', text: m[1]!, url: cleanUrl(m[2]!) }); i += m[0].length; continue; }
    if ((m = /^\[(\d{1,3})\]/.exec(rest)) && valid.has(Number(m[1]))) { flush(); out.push({ t: 'cite', n: Number(m[1]) }); i += m[0].length; continue; }
    if ((m = /^`([^`\n]{1,500})`/.exec(rest))) { flush(); out.push({ t: 'code', text: m[1]! }); i += m[0].length; continue; }
    if ((m = /^\*\*([^*\n]{1,500})\*\*/.exec(rest))) { flush(); out.push({ t: 'b', text: m[1]! }); i += m[0].length; continue; }
    if ((m = /^\*([^*\s][^*\n]{0,498})\*/.exec(rest))) { flush(); out.push({ t: 'i', text: m[1]! }); i += m[0].length; continue; }
    text += src[i];
    i++;
  }
  flush();
  return out;
}

/** Turns model output into a small tree of safe blocks. Raw HTML stays literal text (React escapes it); there is no way to produce an element, attribute, link target or image source. */
export function toSafeBlocks(answer: string, valid: ReadonlySet<number> = new Set()): SafeBlock[] {
  const blocks: SafeBlock[] = [];
  const lines = answer.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let list: { t: 'ul' | 'ol'; items: string[] } | null = null;
  const flushPara = (): void => { if (para.length) { blocks.push({ t: 'p', inline: parseInline(para.join(' '), valid) }); para = []; } };
  const flushList = (): void => { if (list) { blocks.push({ t: list.t, items: list.items.map((s) => parseInline(s, valid)) }); list = null; } };
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]!;
    if (/^\s*```/.test(line)) {
      flushPara(); flushList();
      const code: string[] = [];
      k++;
      while (k < lines.length && !/^\s*```/.test(lines[k]!)) { code.push(lines[k]!); k++; }
      blocks.push({ t: 'code', text: code.join('\n') });
      continue;
    }
    if (line.trim() === '') { flushPara(); flushList(); continue; }
    let m: RegExpExecArray | null;
    if ((m = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line))) { flushPara(); flushList(); blocks.push({ t: 'h', inline: parseInline(m[1]!, valid) }); continue; }
    if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) { flushPara(); if (!list || list.t !== 'ul') { flushList(); list = { t: 'ul', items: [] }; } list.items.push(m[1]!); continue; }
    if ((m = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line))) { flushPara(); if (!list || list.t !== 'ol') { flushList(); list = { t: 'ol', items: [] }; } list.items.push(m[1]!); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  return blocks;
}

// ---------------------------------------------------------------------------------------------------------------------
// Word diff (old vs new) for the proposal review

export interface DiffPart { op: 'same' | 'del' | 'add'; text: string }

const tokenize = (s: string): string[] => s.match(/\s+|[^\s]+/g) ?? [];

/** A word-level diff by longest common subsequence. Inputs above 4000 tokens fall back to "all old removed, all new added". */
export function wordDiff(oldText: string, newText: string): DiffPart[] {
  const a = tokenize(oldText), b = tokenize(newText);
  if (a.length > 4000 || b.length > 4000) {
    return [...(oldText ? [{ op: 'del' as const, text: oldText }] : []), ...(newText ? [{ op: 'add' as const, text: newText }] : [])];
  }
  const n = a.length, m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffPart[] = [];
  const push = (op: DiffPart['op'], text: string): void => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text; else out.push({ op, text });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push('same', a[i]!); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { push('del', a[i]!); i++; }
    else { push('add', b[j]!); j++; }
  }
  while (i < n) push('del', a[i++]!);
  while (j < m) push('add', b[j++]!);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocks of a manuscript document: text offsets and replacing a range. The editor schema allows only text, hard breaks and lore
// mention nodes inside a text block; anything else makes the block "not editable by proposals" (never guessed). A mention counts as
// its surface text (the author's written wording, never the lore title), exactly as in `extractText` and mentions.ts block text.

const TEXTBLOCKS = new Set(['paragraph', 'heading']);

/** Plain text of one text block: text nodes as they are, a hard break as "\n", a lore mention as its surface text. Null for a block with other inline content (or a malformed mention). */
export function blockPlainText(block: EditorNode): string | null {
  let s = '';
  for (const c of block.content ?? []) {
    if (c.type === 'text' && typeof c.text === 'string') s += c.text;
    else if (c.type === 'hardBreak') s += '\n';
    else if (c.type === MENTION_NODE_TYPE) {
      const m = readMentionNode(c);
      if (!m) return null;
      s += m.text;
    } else return null;
  }
  return s;
}

export interface FoundBlock { node: EditorNode; text: string }

/** Finds a text block (paragraph or heading, at any depth) by its stable id. Null when absent or not a plain text block. */
export function findTextBlock(doc: EditorDoc, blockId: string): FoundBlock | null {
  let found: FoundBlock | null = null;
  const walk = (n: EditorNode): void => {
    if (found) return;
    if (TEXTBLOCKS.has(n.type) && n.attrs?.id === blockId) {
      const text = blockPlainText(n);
      if (text !== null) found = { node: n, text };
      return;
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return found;
}

const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const lengthOf = (c: EditorNode): number => (c.type === 'text' ? (c.text ?? '').length : c.type === MENTION_NODE_TYPE ? String(c.attrs?.text ?? '').length : 1);

/**
 * Returns a copy of `doc` in which characters [start, end) of the block are replaced by `replacement`. Fails with CONFLICT when the
 * block is gone or its text at that range is not exactly `expectedOld` (the text changed after the proposal was made), so a stale
 * proposal can never overwrite newer text. Formatting: the replacement takes the marks of the first replaced character.
 *
 * Lore mentions (NF-09, refinement task 11). A mention node is never dropped, split or rewritten by a proposal:
 * - When the range contains mention nodes, only the CHANGED middle of the replacement is applied: the common prefix and common suffix of
 *   the old and new text stay exactly as they are, and so do the mention nodes inside them (their binding to the lore entry is kept).
 * - When the changed middle touches a mention (the new wording would replace, cut through or split the written mention text), the whole
 *   proposal is refused with a CONFLICT of kind `mention_in_range`. Nothing is converted to plain text silently; the author edits that
 *   passage by hand. A proposal whose range merely contains an unchanged mention is applied.
 * - A range that does not touch any mention behaves exactly as before.
 */
export function replaceInBlock(doc: EditorDoc, blockId: string, start: number, end: number, expectedOld: string, replacement: string): EditorDoc {
  const copy = JSON.parse(JSON.stringify(doc)) as EditorDoc;
  const f = findTextBlock(copy, blockId);
  const stale = (why: string): AppError => new AppError('CONFLICT', why, { kind: 'stale_proposal' });
  if (!f) throw stale('The paragraph this suggestion was made for no longer exists or has changed shape.');
  if (start < 0 || end <= start || end > f.text.length || f.text.slice(start, end) !== expectedOld) throw stale('The text changed after this suggestion was made, so it was not applied.');
  const kids = f.node.content ?? [];
  const spans: { a: number; b: number; text: string }[] = [];
  {
    let at = 0;
    for (const c of kids) {
      const len = lengthOf(c);
      if (c.type === MENTION_NODE_TYPE) spans.push({ a: at, b: at + len, text: String(c.attrs?.text ?? '') });
      at += len;
    }
  }
  let from = start, to = end;
  let text = replacement.replace(/\r\n?/g, '\n');
  if (spans.some((s) => s.a < end && s.b > start)) {
    let p = 0;
    while (p < expectedOld.length && p < text.length && expectedOld[p] === text[p]) p++;
    if (p > 0 && isHighSurrogate(expectedOld.charCodeAt(p - 1))) p--;
    let q = 0;
    while (q < expectedOld.length - p && q < text.length - p && expectedOld[expectedOld.length - 1 - q] === text[text.length - 1 - q]) q++;
    if (q > 0 && isLowSurrogate(expectedOld.charCodeAt(expectedOld.length - q))) q--;
    from = start + p;
    to = end - q;
    if (p + q >= expectedOld.length && p + q >= text.length) return copy; // nothing actually changes
    const touched = spans.find((s) => (to > from ? s.a < to && s.b > from : s.a < from && s.b > from));
    if (touched) {
      throw new AppError('CONFLICT', `This suggestion would change the lore mention “${touched.text}” in the paragraph, so it was not applied and the mention was kept. Edit that passage by hand, or ask for a suggestion that leaves the mention as it is.`, { kind: 'mention_in_range' });
    }
    text = text.slice(p, text.length - q);
  }
  const next: EditorNode[] = [];
  let pos = 0;
  let marks: EditorNode['marks'];
  let placed = false;
  const placeReplacement = (): void => {
    if (placed) return;
    placed = true;
    const parts = text.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) next.push({ type: 'hardBreak' });
      if (part !== '') next.push({ type: 'text', text: part, ...(marks && marks.length ? { marks: JSON.parse(JSON.stringify(marks)) } : {}) });
    });
  };
  const keep = (c: EditorNode, t: string): void => { if (t !== '') next.push({ ...c, text: t }); };
  if (to === from) {
    // Pure insertion: takes the marks of the text just before the point (else just after it).
    let before: EditorNode | undefined, after: EditorNode | undefined;
    let at = 0;
    for (const c of kids) {
      const len = lengthOf(c);
      if (c.type === 'text' && at < from && from <= at + len) before = c;
      if (c.type === 'text' && at <= from && from < at + len) after = c;
      at += len;
    }
    marks = (before ?? after)?.marks ?? [];
    for (const c of kids) {
      const len = lengthOf(c);
      const a = pos, b = pos + len;
      pos = b;
      if (b <= from) next.push(c);
      else if (a >= from) { placeReplacement(); next.push(c); }
      else { keep(c, (c.text ?? '').slice(0, from - a)); placeReplacement(); keep(c, (c.text ?? '').slice(from - a)); }
    }
    placeReplacement();
  } else {
    for (const c of kids) {
      const len = lengthOf(c);
      const a = pos, b = pos + len;
      pos = b;
      if (b <= from) { next.push(c); continue; }
      if (a >= to) { placeReplacement(); next.push(c); continue; }
      if (c.type === 'text') {
        const t = c.text ?? '';
        if (a < from) keep(c, t.slice(0, from - a));
        if (from >= a && marks === undefined) marks = c.marks ?? [];
        placeReplacement();
        if (b > to) keep(c, t.slice(to - a));
      } else {
        if (marks === undefined) marks = [];
        placeReplacement();
      }
    }
    placeReplacement();
  }
  if (next.length === 0) delete f.node.content; else f.node.content = next;
  return copy;
}
// ---------------------------------------------------------------------------------------------------------------------
// Reviewed edit proposals

export const PROPOSAL_STATES = ['pending', 'accepted', 'rejected', 'stale', 'undone'] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];
export const PROPOSAL_STATE_LABELS: Record<ProposalState, string> = {
  pending: 'Waiting for your decision', accepted: 'Accepted', rejected: 'Rejected', stale: 'Out of date: the text changed', undone: 'Accepted, then undone'
};

export interface ProposalProvenance {
  profileId: string | null;
  profileName: string;
  modelId: string;
  connectionName: string;
  destination: Destination;
  host: string;
  /** Passages the suggestion was grounded on (those really sent). Empty when no sources were used. */
  cited: { chunkId: string; sourceTitle: string; locationLabel: string }[];
  instruction: string;
}

export interface EditProposal {
  id: string;
  projectId: string;
  documentId: string;
  documentTitle: string;
  blockId: string;
  /** The document revision the suggestion was made against. */
  baseRevision: number;
  start: number;
  end: number;
  originalText: string;
  proposedText: string;
  /** What the user changed before accepting, if anything. This is what was applied. */
  finalText: string | null;
  state: ProposalState;
  provenance: ProposalProvenance;
  createdAt: string;
  decidedAt: string | null;
  /** The document revision that holds the accepted text, and the one before it. */
  acceptedRevision: number | null;
  preAcceptRevision: number | null;
  /** Why it cannot be applied right now (derived live), or null. */
  blockedReason: string | null;
  /** Whether the document changed elsewhere after the suggestion (informational). */
  documentChangedSince: boolean;
}

export const MAX_PROPOSALS_PER_DOCUMENT = 200;
