// Evidence resolver contract (NF-02, refinement task 18): from a stored mention (a number in the Tower) to the passage it counts.
//
// Separate from counting (counting.ts), indexing (mention-index.ts + storage) and presentation (task 19). It CONSUMES the NF-13 contract
// (`mentions.ts`: ids, anchors, `resolveAnchor`, `mentionTextBlocks`) and redefines none of it. Pure functions and types only: no storage, UI,
// ai or graph imports. The implementation that reads the index and the current documents is `packages/storage/src/mention-evidence.ts`
// (it owns the database); the renderer lands on the passage with `apps/desktop/src/ui/tower/evidenceNav.ts`. docs/DATA_CONTRACTS.md "Evidence resolver".
//
// Rules in one place:
//  * The passage is re-found in the document as it is NOW (`resolveAnchor`): ok / moved / stale (changed or ambiguous) / missing. Nothing is
//    guessed: a stale or ambiguous anchor yields a document target with a notice, never a highlight.
//  * The excerpt is current text for ok and moved. For stale and missing it is the text as it was INDEXED (stored quote and its short context)
//    and is labelled so; it is never presented as what the document says now.
//  * The index row's own freshness is reported next to the resolution (an edit that was not re-indexed yet reads stale, it is not hidden).

import { AppError } from './errors';
import { isUuid } from './settings';
import type { MentionStaleReason } from './mention-index';
import type { CountsState } from './counting';
import { ANCHOR_CONTEXT_LENGTH, mentionTextBlocks, resolveAnchor, type AnchorDocument, type AnchorStaleReason, type MentionAnchor, type MentionKind, type TargetState } from './mentions';
import { formatRoute } from './routes';

/** UTF-16 code units of block text shown before and after the mention in an excerpt. */
export const EVIDENCE_CONTEXT = 80;
/** The matched words are cut at this length in an excerpt (a mention is at most MAX_MENTION_TEXT long, so this only guards stored garbage). */
export const EVIDENCE_MAX_MATCH = 300;
export const DEFAULT_EVIDENCE_PAGE = 50;
export const MAX_EVIDENCE_PAGE = 200;
/** Most mention ids one request may ask for. */
export const MAX_EVIDENCE_IDS = 100;

const LORE_ID = /^[A-Za-z0-9_.-]{1,100}$/;
const MENTION_ID = /^[A-Za-z0-9_.:-]{1,500}$/;

// ---------------------------------------------------------------------------------------------------- request

/** Which stored mentions of an entry: one kind, or all of them (`derived` = alias + name). */
export type EvidenceKind = 'all' | 'explicit' | 'alias' | 'name' | 'derived';
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['all', 'explicit', 'alias', 'name', 'derived'];

/**
 * One count bucket of the Tower: `document` = exactly that chapter or scene body, `chapter` = the chapter's own text and all its scenes (what the
 * chapter count counts), `act` = every chapter of the act and their scenes.
 */
export interface EvidenceScope { kind: 'document' | 'chapter' | 'act'; id: string }

/** Evidence for specific mention ids (as listed by `analytics:loreMentionList`). */
export interface EvidenceByIds { projectId: string; mentionIds: string[] }
/** Evidence behind one lore entry's count, optionally narrowed to one kind and one bucket. Manuscript order, paged. */
export interface EvidenceByLore { projectId: string; loreId: string; kind?: EvidenceKind; scope?: EvidenceScope; offset?: number; limit?: number }
export type MentionEvidenceRequest = EvidenceByIds | EvidenceByLore;

export const isEvidenceByIds = (r: MentionEvidenceRequest): r is EvidenceByIds => 'mentionIds' in r;

/** Validates an untrusted request (IPC boundary and storage both call it). Unknown properties are dropped. */
export function parseEvidenceRequest(raw: unknown): MentionEvidenceRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('VALIDATION', 'Invalid request');
  const p = raw as Record<string, unknown>;
  if (!isUuid(p.projectId)) throw new AppError('VALIDATION', 'Invalid projectId');
  const projectId = p.projectId;
  if (p.mentionIds !== undefined) {
    if (p.loreId !== undefined || p.kind !== undefined || p.scope !== undefined || p.offset !== undefined || p.limit !== undefined) throw new AppError('VALIDATION', 'Ask either for mention ids or for an entry, not both');
    const ids = p.mentionIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_EVIDENCE_IDS || ids.some((x) => typeof x !== 'string' || !MENTION_ID.test(x))) throw new AppError('VALIDATION', `Invalid mentionIds (1 to ${MAX_EVIDENCE_IDS} ids)`);
    return { projectId, mentionIds: [...new Set(ids as string[])] };
  }
  if (typeof p.loreId !== 'string' || !LORE_ID.test(p.loreId)) throw new AppError('VALIDATION', 'Invalid loreId');
  const out: EvidenceByLore = { projectId, loreId: p.loreId };
  if (p.kind !== undefined) {
    if (typeof p.kind !== 'string' || !(EVIDENCE_KINDS as readonly string[]).includes(p.kind)) throw new AppError('VALIDATION', 'Invalid kind');
    out.kind = p.kind as EvidenceKind;
  }
  if (p.scope !== undefined) {
    const s = p.scope as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || (s.kind !== 'document' && s.kind !== 'chapter' && s.kind !== 'act') || !isUuid(s.id)) throw new AppError('VALIDATION', 'Invalid scope');
    out.scope = { kind: s.kind, id: s.id };
  }
  if (p.offset !== undefined) {
    if (typeof p.offset !== 'number' || !Number.isInteger(p.offset) || p.offset < 0) throw new AppError('VALIDATION', 'Invalid offset');
    out.offset = p.offset;
  }
  if (p.limit !== undefined) {
    if (typeof p.limit !== 'number' || !Number.isInteger(p.limit) || p.limit < 1 || p.limit > MAX_EVIDENCE_PAGE) throw new AppError('VALIDATION', `Invalid limit (1 to ${MAX_EVIDENCE_PAGE})`);
    out.limit = p.limit;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- result

export type EvidenceState = 'ok' | 'moved' | 'stale' | 'missing';

export interface EvidenceResolution {
  state: EvidenceState;
  /** Stale only: `ambiguous` = the passage with its context occurs several times, `changed` = it occurs nowhere. */
  reason?: AnchorStaleReason;
  /** Stale and ambiguous: how many places match. */
  candidates?: number;
  /** Where the passage is NOW (ok and moved): offsets in the block text defined by `mentionTextBlocks`. */
  blockId?: string;
  start?: number;
  end?: number;
  /** One plain sentence for the user. */
  note: string;
}

export interface EvidenceExcerpt {
  before: string;
  /** The mention's own words (cut at EVIDENCE_MAX_MATCH). */
  match: string;
  after: string;
  moreBefore: boolean;
  moreAfter: boolean;
  /** `current`: read from the document now (ok, moved). `indexed`: the text as it was when the index was made (stale, missing). */
  source: 'current' | 'indexed';
}

export interface EvidencePlace { id: string; title: string; /** 1-based among live chapters (chapter) or among the scenes of its chapter (scene). */ number: number }
export interface EvidenceLocation {
  act: { id: string; title: string } | null;
  chapter: EvidencePlace | null;
  scene: EvidencePlace | null;
  /** 1-based place of the document in manuscript order (acts, chapters and scenes together); null when it is not in the live manuscript. */
  order: number | null;
  /** For example `First Act › Arrival › Dusk`. A mention in a chapter's own text ends with `(chapter text)`. */
  label: string;
}

export interface EvidenceIndexInfo {
  /** False when the stored index of this document does not match its current revision, contract version or the project's lore. The row is still shown. */
  fresh: boolean;
  reason: MentionStaleReason | null;
  indexedRevision: number | null;
  currentRevision: number | null;
}

/** Where to go back to: the Tower count the evidence was opened from. The Tower (task 19) restores this selection. */
export interface EvidenceBack {
  route: string;
  /** For the return bar, for example `the Tower count for “Mira Vale”`. */
  label: string;
  loreId: string | null;
  kind: EvidenceKind;
  scope: EvidenceScope | null;
}

/**
 * `passage`: open the document and highlight blockId/start/end (ok and moved only). `document`: open the document, highlight nothing, show `notice`.
 * `none`: nothing to open (the document is deleted or gone); `notice` says why.
 */
export interface EvidenceTarget {
  kind: 'passage' | 'document' | 'none';
  projectId: string;
  documentId: string | null;
  blockId?: string;
  start?: number;
  end?: number;
  /** The words at the target, read from the current document (passage only). */
  quote?: string;
  notice: string | null;
  /** Route that shows the document in the Writing Hall. */
  route: string | null;
  back: EvidenceBack;
}

export interface MentionEvidenceItem {
  mentionId: string;
  mentionKind: MentionKind;
  loreId: string | null;
  /** Recomputed now, not as at extraction. Null when the mention is no longer indexed (its document is deleted) and nothing is known. */
  targetState: TargetState | null;
  matchedText: string;
  document: { id: string; title: string; kind: 'chapter' | 'scene'; deleted: boolean } | null;
  location: EvidenceLocation;
  resolution: EvidenceResolution;
  excerpt: EvidenceExcerpt | null;
  index: EvidenceIndexInfo;
  target: EvidenceTarget;
}

export interface MentionEvidencePage {
  projectId: string;
  /** Set for a lore request. */
  loreId: string | null;
  title: string | null;
  targetState: TargetState | null;
  /** Overall state of the project's mention index (fresh, partiallyStale, rebuilding, neverComputed). */
  state: CountsState;
  /** Matching stored mentions before paging (for a request by ids: the number of ids found). */
  total: number;
  offset: number;
  items: MentionEvidenceItem[];
  /** Requested ids that are not in this project's index and whose document is not a deleted document of this project. Nothing about them is revealed. */
  unknownIds: string[];
  truncated: boolean;
}

/** The interface the application depends on. The storage implementation reads the index and the CURRENT documents; this module only maps. */
export interface EvidenceResolver {
  resolve(request: MentionEvidenceRequest): MentionEvidencePage;
}

// ---------------------------------------------------------------------------------------------------- ids

export interface ParsedMentionId { contractVersion: number; kind: 'explicit' | 'alias' | 'name' | 'ambiguous'; documentId: string; blockId: string; start: number; end: number; loreId: string | null }

/**
 * Reads the parts of an NF-13 mention id (`m<version>:<e|a|n|x>:<documentId>:<blockId>:<start>-<end>[:<loreId>]`). Used only to say what became
 * of a mention whose id is no longer indexed (its document was deleted). Returns null for anything else.
 */
export function parseMentionId(id: string): ParsedMentionId | null {
  const parts = id.split(':');
  if (parts.length < 5 || parts.length > 6) return null;
  const v = /^m(\d{1,6})$/.exec(parts[0]!);
  const k = { e: 'explicit', a: 'alias', n: 'name', x: 'ambiguous' }[parts[1]!] as ParsedMentionId['kind'] | undefined;
  const range = /^(\d{1,9})-(\d{1,9})$/.exec(parts[4]!);
  if (!v || !k || !isUuid(parts[2]) || !parts[3] || !range) return null;
  return { contractVersion: Number(v[1]), kind: k, documentId: parts[2]!, blockId: parts[3]!, start: Number(range[1]), end: Number(range[2]), loreId: parts[5] ?? null };
}

// ---------------------------------------------------------------------------------------------------- excerpt

const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const SPACE = /\s/;
const SNAP = 12;

/**
 * Bounded excerpt of `text` around [start, end): at most `context` code units on each side (cut at a word edge when one is within a few
 * characters, never inside a surrogate pair) and at most EVIDENCE_MAX_MATCH code units of the match. Offsets are clamped to the text.
 */
export function buildExcerpt(text: string, start: number, end: number, source: EvidenceExcerpt['source'], context: number = EVIDENCE_CONTEXT): EvidenceExcerpt {
  const len = text.length;
  const s = Math.min(Math.max(0, Math.trunc(start)), len);
  let e = Math.min(Math.max(s, Math.trunc(end)), len);
  if (e - s > EVIDENCE_MAX_MATCH) { e = s + EVIDENCE_MAX_MATCH; if (e < len && isHigh(text.charCodeAt(e - 1))) e--; }
  let from = Math.max(0, s - context);
  if (from > 0 && isLow(text.charCodeAt(from))) from++;
  if (from > 0 && !SPACE.test(text[from - 1]!) && !SPACE.test(text[from]!)) {
    for (let i = from; i < Math.min(s, from + SNAP); i++) if (SPACE.test(text[i]!)) { from = i + 1; break; }
  }
  let to = Math.min(len, e + context);
  if (to < len && isHigh(text.charCodeAt(to - 1))) to--;
  if (to < len && !SPACE.test(text[to - 1]!) && !SPACE.test(text[to]!)) {
    for (let i = to; i > Math.max(e, to - SNAP); i--) if (SPACE.test(text[i - 1]!)) { to = i - 1; break; }
  }
  return { before: text.slice(from, s), match: text.slice(s, e), after: text.slice(e, to), moreBefore: from > 0, moreAfter: to < len, source };
}

/** The text as indexed: stored prefix, quote and suffix (a few dozen characters of context at most). */
export function indexedExcerpt(anchor: MentionAnchor): EvidenceExcerpt {
  const text = anchor.prefix + anchor.quote + anchor.suffix;
  const x = buildExcerpt(text, anchor.prefix.length, anchor.prefix.length + anchor.quote.length, 'indexed');
  return { ...x, moreBefore: x.moreBefore || anchor.prefix.length >= ANCHOR_CONTEXT_LENGTH, moreAfter: x.moreAfter || anchor.suffix.length >= ANCHOR_CONTEXT_LENGTH };
}

// ---------------------------------------------------------------------------------------------------- location

export function locationLabel(l: Pick<EvidenceLocation, 'act' | 'chapter' | 'scene'>): string {
  const parts: string[] = [];
  if (l.act) parts.push(l.act.title);
  if (l.chapter) parts.push(l.chapter.title);
  if (l.scene) parts.push(l.scene.title);
  const text = parts.join(' › ');
  return l.chapter && !l.scene ? `${text} (chapter text)` : text;
}

export const NO_LOCATION: EvidenceLocation = { act: null, chapter: null, scene: null, order: null, label: '' };

// ---------------------------------------------------------------------------------------------------- resolution

const KIND_WORD: Record<EvidenceKind, string> = { all: 'all mentions', explicit: 'explicit mentions', alias: 'alias matches', name: 'name matches', derived: 'alias and name matches' };

/** Where "back" goes from an evidence target: the Tower of the project, with the count (entry, kind, bucket) the user came from. */
export function evidenceBack(projectId: string, title: string | null, loreId: string | null, kind: EvidenceKind = 'all', scope: EvidenceScope | null = null): EvidenceBack {
  const what = title ? `“${title}”` : 'this entry';
  return {
    route: formatRoute({ name: 'tower', projectId }),
    label: `the Tower count for ${what} (${KIND_WORD[kind]})`,
    loreId, kind, scope
  };
}

/** A stored mention row plus what the reader of the index knows about its document. */
export interface StoredEvidence {
  mentionId: string;
  mentionKind: MentionKind;
  loreId: string;
  targetState: TargetState;
  matchedText: string;
  anchor: MentionAnchor;
  document: { id: string; title: string; kind: 'chapter' | 'scene' };
  location: EvidenceLocation;
  index: EvidenceIndexInfo;
}

const NOTE = {
  ok: 'The passage is where the index says it is.',
  moved: 'The passage moved since it was indexed. It was found again with the words around it.',
  changed: 'The text changed since it was indexed, so the passage cannot be located. The document is open at its start.',
  ambiguous: (n: number): string => `The same words with the same surroundings occur ${n} times in this document now, so no place is highlighted rather than the wrong one. The document is open at its start.`,
  missing: 'The document is deleted (Recently deleted) or no longer exists, so there is no passage to open.'
};

/**
 * Maps one stored mention and the document as it is NOW to its evidence: resolution, excerpt and navigation target.
 * `current` is null when the document row does not exist; a document in Recently deleted is passed with `deletedAt` set.
 */
export function resolveEvidence(stored: StoredEvidence, current: AnchorDocument | null, projectId: string, back: EvidenceBack): MentionEvidenceItem {
  const a = stored.anchor;
  const res = resolveAnchor(a, current);
  const base = { mentionId: stored.mentionId, mentionKind: stored.mentionKind, loreId: stored.loreId, targetState: stored.targetState, matchedText: stored.matchedText, location: stored.location, index: stored.index };
  const route = formatRoute({ name: 'writing', projectId, tab: 'manuscript' });
  const document = { ...stored.document, deleted: res.status === 'missing' };

  if ((res.status === 'ok' || res.status === 'moved') && current && res.blockId !== undefined && res.start !== undefined && res.end !== undefined) {
    const block = mentionTextBlocks(current.editorJson).find((b) => b.blockId === res.blockId);
    if (block && block.text.slice(res.start, res.end) === a.quote) {
      const moved = res.status === 'moved';
      return {
        ...base, document,
        resolution: { state: res.status, blockId: res.blockId, start: res.start, end: res.end, note: moved ? NOTE.moved : NOTE.ok },
        excerpt: buildExcerpt(block.text, res.start, res.end, 'current'),
        target: { kind: 'passage', projectId, documentId: a.documentId, blockId: res.blockId, start: res.start, end: res.end, quote: a.quote, notice: moved ? NOTE.moved : null, route, back }
      };
    }
  }
  if (res.status === 'missing') {
    return {
      ...base, document, resolution: { state: 'missing', note: NOTE.missing }, excerpt: indexedExcerpt(a),
      target: { kind: 'none', projectId, documentId: null, notice: NOTE.missing, route: null, back }
    };
  }
  const ambiguous = res.reason === 'ambiguous';
  const notice = ambiguous ? NOTE.ambiguous(res.candidates ?? 2) : NOTE.changed;
  return {
    ...base, document,
    resolution: { state: 'stale', reason: ambiguous ? 'ambiguous' : 'changed', ...(ambiguous ? { candidates: res.candidates ?? 2 } : {}), note: notice },
    excerpt: indexedExcerpt(a),
    target: { kind: 'document', projectId, documentId: a.documentId, notice, route, back }
  };
}

/** What can be said about a mention id that is no longer indexed: its document is a deleted one (missing), or nothing is known (unknown). */
export function missingEvidence(
  parsed: ParsedMentionId & { kind: MentionKind }, doc: { id: string; title: string; kind: 'chapter' | 'scene' }, projectId: string, back: EvidenceBack, mentionId: string
): MentionEvidenceItem {
  return {
    mentionId, mentionKind: parsed.kind, loreId: parsed.loreId, targetState: null, matchedText: '',
    document: { ...doc, deleted: true },
    location: { act: null, chapter: null, scene: null, order: null, label: `${doc.title} (deleted)` },
    resolution: { state: 'missing', note: NOTE.missing },
    excerpt: null,
    index: { fresh: false, reason: 'missing', indexedRevision: null, currentRevision: null },
    target: { kind: 'none', projectId, documentId: null, notice: NOTE.missing, route: null, back }
  };
}
