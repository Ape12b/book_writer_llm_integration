// Lore, brainstorming notes, links, scene notes and promotions (W04, W05).
import type { AnchorStatus, MentionAnchor } from './mentions';

export const LORE_TYPES = ['character', 'place', 'organization', 'object', 'event', 'concept', 'custom'] as const;
export type LoreType = (typeof LORE_TYPES)[number];

export const LORE_TYPE_LABELS: Record<LoreType, string> = {
  character: 'Character', place: 'Place', organization: 'Organization', object: 'Object',
  event: 'Event', concept: 'Concept', custom: 'Custom'
};

export interface LoreEntry {
  id: string;
  projectId: string;
  /** Reserved for the graph entity that shares this entry's identity (Task 10). Always null before then. */
  entityId: string | null;
  type: LoreType;
  /** Display label when type is 'custom'; empty otherwise. */
  customType: string;
  title: string;
  aliases: string[];
  body: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
}

export interface BrainstormNote {
  id: string;
  projectId: string;
  title: string;
  body: string;
  /** Personal intended use, separate from the original reference and interpretation. Older notes default to empty. */
  adaptation?: string;
  /** References keep external material distinct from the author's ideas; neither is canon without explicit promotion. */
  purpose?: 'idea'|'reference';
  tags: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
}

/** The editable part of a lore entry (what the editor sends back). */
export interface LoreDraft {
  type: LoreType;
  customType: string;
  title: string;
  aliases: string[];
  body: string;
  tags: string[];
}
export interface NoteDraft { title: string; body: string; tags: string[]; adaptation?: string; purpose?:'idea'|'reference' }

/** Intended manuscript destinations, distinct from general reference links. */
export interface NotePlacementTarget { kind:'act'|'document'|'section'; id:string; blockId?:string }
export interface NotePlacement {
  id:string; noteId:string; projectId:string; target:NotePlacementTarget; targetTitle:string;
  state:'ok'|'deleted'|'missing'; createdAt:string;
}

export interface LoreFilter { query?: string; type?: LoreType; tag?: string }
export interface NoteFilter { query?: string; tag?: string }

export const LINK_ENDPOINT_TYPES = ['document', 'lore', 'note'] as const;
export type LinkEndpointType = (typeof LINK_ENDPOINT_TYPES)[number];

/**
 * A link as seen from one endpoint. Links are stored once and are the same record from both sides, so
 * a backlink is just the same row listed from the other endpoint (they cannot disagree).
 */
export interface LinkView {
  id: string;
  otherType: LinkEndpointType;
  otherId: string;
  otherTitle: string;
  /** Chapter or scene for documents, the lore type label for lore, 'Note' for notes. */
  otherKind: string;
  /** True when the other endpoint is in Recently deleted; the link and its title are kept. */
  otherDeleted: boolean;
  label: string;
  /** A lore entry linked to a manuscript chapter or scene. */
  evidence: boolean;
  createdAt: string;
}

export interface SceneNote {
  documentId: string;
  body: string;
  /** 0 when no note has been written yet. */
  revision: number;
  updatedAt: string | null;
}

export type PromotionTargetKind = 'lore' | 'scene';

/** What a note was promoted into. The note itself is never changed or removed by promotion. */
export interface PromotionView {
  id: string;
  noteId: string;
  noteTitle: string;
  /** Revision of the note's saved content at the moment it was promoted. */
  noteRevision: number;
  noteDeleted: boolean;
  targetKind: PromotionTargetKind;
  targetId: string;
  targetTitle: string;
  targetDeleted: boolean;
  createdAt: string;
}

export interface PromotionResult {
  /** False when this note had already been promoted to this kind of destination; nothing new was created. */
  created: boolean;
  promotion: PromotionView;
}

export type PromotionRequest =
  | { kind: 'lore'; type: LoreType; customType?: string; title?: string }
  | { kind: 'scene'; chapterId: string; title?: string };

// ---------------------------------------------------------------------------------------------------- selection actions (NF-09, task 12)

/** A quote the author selected in one block of a manuscript document, as the editor reports it. The server re-checks every part (see `buildAnchor`). */
export interface SelectionSource {
  documentId: string;
  /** Revision of the SAVED document the selection was made on (the editor saves first; the action is refused when it cannot). */
  expectedRevision: number;
  blockId: string;
  start: number;
  end: number;
  quote: string;
}

/** The longest quote a selection action accepts (anchors and lore bodies stay small). */
export const MAX_SELECTION_QUOTE = 5_000;

/** The editable fields of "Create lore from selection". */
export interface SelectionLoreDraft { type: LoreType; customType?: string; title: string; aliases?: string[]; body?: string }

export interface CreateLoreFromSelection {
  /** Idempotency key: one per opened dialog. Sending the same key again returns the first result and creates nothing. */
  requestId: string;
  projectId: string;
  draft: SelectionLoreDraft;
  source: SelectionSource;
}

export interface AppendLoreFromSelection {
  requestId: string;
  loreId: string;
  /** Revision of the lore entry the author saw; a different current revision is a CONFLICT and nothing is appended. */
  expectedRevision: number;
  /** The text to append, exactly as the author confirmed it (see `appendToLoreBody`). */
  text: string;
  source: SelectionSource;
}

/** The record that ties a lore entry to the exact quote it was made from or extended with. Stored once per confirmed action. */
export interface LoreEvidence {
  id: string;
  loreId: string;
  action: 'create' | 'append';
  /** The text added to the body (append) or the body the entry was created with (create). */
  text: string;
  anchor: MentionAnchor;
  /** Lore revision after the action. */
  loreRevision: number;
  createdAt: string;
}

export interface SelectionLoreResult {
  /** False when the request id had already been used: this is the earlier result and nothing new was written. */
  created: boolean;
  entry: LoreEntry;
  evidence: LoreEvidence;
}

/** Evidence as shown on a lore entry: the stored anchor plus where the quote is NOW (resolveAnchor against the current document). */
export interface LoreEvidenceView extends LoreEvidence {
  documentTitle: string;
  documentDeleted: boolean;
  /** `ok` and `moved` open the passage; `stale` (changed or ambiguous) and `missing` are shown with the stored quote only. */
  state: AnchorStatus;
  staleReason?: 'ambiguous' | 'changed';
  /** Where the quote is now (ok and moved). */
  location?: { blockId: string; start: number; end: number };
}

/**
 * What "Append to lore" writes: the old body, a blank line, then the confirmed text (just the text when the body is empty). The dialog's
 * preview and the command both call this, so the preview is exactly what is stored. Returns null when `text` is blank.
 */
export function appendToLoreBody(body: string, text: string): string | null {
  const add = text.replace(/\r\n?/g, '\n').trim();
  if (add === '') return null;
  const base = body.replace(/\s+$/, '');
  return base === '' ? add : `${base}\n\n${add}`;
}

// Durable drafts of lore entries, notes and scene notes (recovery-file journal; see docs/DATA_CONTRACTS.md).

export const RECORD_DRAFT_KINDS = ['lore', 'note', 'sceneNote'] as const;
export type RecordDraftKind = (typeof RECORD_DRAFT_KINDS)[number];
export function isRecordDraftKind(v: unknown): v is RecordDraftKind {
  return typeof v === 'string' && (RECORD_DRAFT_KINDS as readonly string[]).includes(v);
}

/**
 * How a kept draft relates to the stored record:
 * - pending: the record is live and still at the revision the draft was based on (safe to apply).
 * - conflict: the record is live but changed since (applying would overwrite those changes).
 * - deleted: the record is in Recently deleted (or its document is).
 * - missing: the record no longer exists at all.
 */
export type RecordDraftState = 'pending' | 'conflict' | 'deleted' | 'missing';

export interface RecordRecoveryItem {
  kind: RecordDraftKind;
  /** Lore entry id, note id, or the document id for a scene note. */
  recordId: string;
  projectId: string;
  /** Whether the project is still live, i.e. whether "save as a new record" is possible. */
  projectLive: boolean;
  /** What the author was editing: lore/note title, or the title of the document a scene note belongs to. */
  title: string;
  /** e.g. "Lore entry (Character)", "Brainstorming note", "Scene note". */
  label: string;
  savedAt: string;
  baseRevision: number;
  /** Revision of the stored record now; null when it no longer exists. */
  currentRevision: number | null;
  state: RecordDraftState;
  /** First part of the draft text, and of the stored text when it differs (for the conflict choice). */
  preview: string;
  storedPreview: string | null;
  wordCount: number;
}

export interface CorruptRecordDraft {
  /** File name inside the recovery folder; kept on disk until the user removes it. */
  file: string;
  reason: string;
  bytes: number;
}

export interface RecordRecoveryList { items: RecordRecoveryItem[]; corrupt: CorruptRecordDraft[] }

export interface RecordRecoveryResult {
  /** The record that now holds the text (for "save as new" this is the new lore entry or note). */
  kind: RecordDraftKind;
  recordId: string;
  projectId: string;
  revision: number;
  title: string;
}

export const MAX_TITLE = 300;
export const MAX_BODY = 200_000;
const MAX_LIST_ITEMS = 50;
const MAX_ITEM_LENGTH = 80;

/** Trims, drops blanks and case-insensitive duplicates (first spelling wins) and caps count and length. */
export function normalizeList(values: unknown, maxItems = MAX_LIST_ITEMS, maxLen = MAX_ITEM_LENGTH): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const t = v.trim().replace(/\s+/g, ' ').slice(0, maxLen);
    const k = t.toLocaleLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Splits a comma or semicolon separated text field into a normalized list. */
export function parseListField(text: string): string[] {
  return normalizeList(text.split(/[,;\n]/));
}

export function isLoreType(v: unknown): v is LoreType {
  return typeof v === 'string' && (LORE_TYPES as readonly string[]).includes(v);
}
export function isLinkEndpointType(v: unknown): v is LinkEndpointType {
  return typeof v === 'string' && (LINK_ENDPOINT_TYPES as readonly string[]).includes(v);
}

/**
 * Canonical endpoint order for a link: by type name, then id. A link between two endpoints is stored
 * in exactly this order, so (a,b) and (b,a) are the same link.
 */
export function orderEndpoints(
  x: { type: LinkEndpointType; id: string }, y: { type: LinkEndpointType; id: string }
): [{ type: LinkEndpointType; id: string }, { type: LinkEndpointType; id: string }] {
  const first = x.type < y.type || (x.type === y.type && x.id < y.id);
  return first ? [x, y] : [y, x];
}

/** Case-insensitive whole-record match for search: every word of the query must occur somewhere. */
export function matchesQuery(query: string | undefined, ...fields: string[]): boolean {
  const words = (query ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fields.join('\n').toLocaleLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Paragraphs of a plain-text note body (blank lines separate paragraphs; single newlines are kept as separate paragraphs). */
export function bodyToParagraphs(body: string): string[] {
  return body.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}
