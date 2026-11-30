// Tower analytics counting (NF-01, refinement task 15). PURE: no storage, UI, ai, graph or Electron imports; no clock, no randomness.
//
// Two things live here:
//  1. `countDocumentWords`: the words of ONE document body. It is `countWords(extractText(doc))`, the same two functions the editor uses for its
//     live count and storage uses for `word_count`, so the editor, the stored count and analytics cannot disagree (tested on fixtures).
//  2. `countManuscript`: aggregation over `orderManuscript` (the one ordering function) into per scene / chapter / act / project counts in which
//     every word is counted exactly once.
//
// Rules (full text and rationale in docs/DATA_CONTRACTS.md "Counting contract"). Bump COUNT_RULES_VERSION when ANY of them changes, including
// `countWords`, `extractText` or the exclusions below: persisted counts (task 16) are then rebuilt.
import { orderManuscript, type OrderableAct, type OrderableDoc } from './acts';
import { AppError } from './errors';
import { countWords, extractText, type EditorDoc } from './records';

/**
 * 1: first version. Tokenizer = `countWords` (letter/digit start, then letters, digits, ' ’ and -); hard breaks and block ends separate words; a
 * mention counts its surface text; only the editor body of a live scene or chapter counts (not titles, scene notes, lore, brainstorm, trash).
 */
export const COUNT_RULES_VERSION = 1;

export type CountItemKind = 'act' | 'chapter' | 'scene';

/** What counting needs to know about a chapter or scene. `deletedAt` is the document's own deletion (Recently deleted). */
export interface CountableDocument extends OrderableDoc {
  title: string;
  revision: number;
  editorJson: EditorDoc;
  deletedAt?: string | null;
}

export interface CountableAct extends OrderableAct {
  title: string;
  revision: number;
  deletedAt?: string | null;
}

export interface CountItem {
  /** The act, chapter or scene id (stable UUID). */
  id: string;
  kind: CountItemKind;
  title: string;
  /** 1-based place in manuscript order (acts, chapters and scenes together, as the outline lists them). */
  order: number;
  /** The act of a chapter in an act, the chapter of a scene, null for acts and chapters in no act (the top level). */
  parentId: string | null;
  /** The act this item is in (a chapter in an act and its scenes); null otherwise. */
  actId: string | null;
  /** Words in this item's own body. Always 0 for an act (acts have no text). */
  ownWords: number;
  /** ownWords plus everything below: act = its chapters' totals, chapter = own + its scenes, scene = own. */
  totalWords: number;
  /** Revision of the document (or act) these numbers were derived from. */
  sourceRevision: number;
}

export type CountExclusionReason = 'deleted' | 'parent-unavailable' | 'invalid-structure';
export interface CountExclusion { id: string; kind: CountItemKind | 'document'; reason: CountExclusionReason }

export interface ManuscriptCounts {
  rulesVersion: number;
  /** Acts, chapters and scenes in manuscript order. */
  items: CountItem[];
  /** Sum of the top level (acts and chapters in no act) == sum of every item's ownWords. */
  projectWords: number;
  /** Items that were not counted and why (never silently dropped). Acts are listed too. */
  excluded: CountExclusion[];
}

/** Words in one document body. Same functions as the live editor count; titles and scene notes are not part of `doc`. */
export function countDocumentWords(doc: EditorDoc): number {
  return countWords(extractText(doc));
}

/**
 * Counts a project's manuscript. Input: every document row of the project (live and deleted) and every act row; deleted ones are excluded here,
 * so a caller may pass raw rows. A chapter whose act is deleted or unknown counts as being in no act (the same rule as `orderManuscript`).
 * A scene is counted only while its chapter is live. Throws VALIDATION on a repeated id, which would count a document twice.
 */
export function countManuscript(documents: readonly CountableDocument[], acts: readonly CountableAct[]): ManuscriptCounts {
  return aggregateManuscript(documents.map((d) => ({
    id: d.id, kind: d.kind, parentId: d.parentId, orderKey: d.orderKey, actId: d.actId, title: d.title, revision: d.revision, deletedAt: d.deletedAt,
    ownWords: d.deletedAt ? 0 : countDocumentWords(d.editorJson)
  })), acts);
}

/** A chapter or scene whose own word count is already known (counted now, or read from the persisted derived table). */
export interface CountedDocument extends OrderableDoc {
  title: string;
  revision: number;
  /** Words in this document's own body. Ignored for a deleted document. */
  ownWords: number;
  deletedAt?: string | null;
}

/**
 * The aggregation half of `countManuscript`, over own-word counts that were computed elsewhere. Persisted counts (task 16) store one own count per
 * document and aggregate here on read, so the stored and the live path share every rule about order, exclusions and roll-up. Same input rules and
 * output as `countManuscript` (which is this function after counting each live document's body).
 */
export function aggregateManuscript(documents: readonly CountedDocument[], acts: readonly CountableAct[]): ManuscriptCounts {
  const seen = new Set<string>();
  for (const x of [...documents, ...acts]) {
    if (seen.has(x.id)) throw new AppError('VALIDATION', 'The same id appears twice in the counting input', { kind: 'duplicate_id' });
    seen.add(x.id);
  }
  const excluded: CountExclusion[] = [];
  const liveActs: CountableAct[] = [];
  for (const a of acts) { if (a.deletedAt) excluded.push({ id: a.id, kind: 'act', reason: 'deleted' }); else liveActs.push(a); }
  const candidates: CountedDocument[] = [];
  for (const d of documents) {
    if (d.deletedAt) excluded.push({ id: d.id, kind: d.kind, reason: 'deleted' });
    else if ((d.kind === 'scene') !== (d.parentId !== null)) excluded.push({ id: d.id, kind: d.kind, reason: 'invalid-structure' });
    else candidates.push(d);
  }

  const entries = orderManuscript(candidates, liveActs);
  const items: CountItem[] = [];
  const index = new Map<string, CountItem>();
  const add = (item: CountItem): void => { items.push(item); index.set(item.id, item); };
  for (const e of entries) {
    const order = items.length + 1;
    if (e.type === 'act') {
      add({ id: e.act.id, kind: 'act', title: e.act.title, order, parentId: null, actId: null, ownWords: 0, totalWords: 0, sourceRevision: e.act.revision });
      continue;
    }
    const d = e.doc;
    const own = d.ownWords;
    add({
      id: d.id, kind: d.kind, title: d.title, order, ownWords: own, totalWords: own, sourceRevision: d.revision,
      parentId: d.kind === 'scene' ? d.parentId : (e.act ? e.act.id : null), actId: e.act ? e.act.id : null
    });
  }
  // Roll up: scenes into chapters, then chapters into acts. A parent is added to only by its direct children's final totals.
  for (const it of items) if (it.kind === 'scene') index.get(it.parentId!)!.totalWords += it.totalWords;
  for (const it of items) if (it.kind === 'chapter' && it.parentId) index.get(it.parentId)!.totalWords += it.totalWords;
  let projectWords = 0;
  for (const it of items) if (it.parentId === null) projectWords += it.totalWords;

  const kept = new Set(items.map((i) => i.id));
  for (const d of candidates) if (!kept.has(d.id)) excluded.push({ id: d.id, kind: d.kind, reason: 'parent-unavailable' });
  excluded.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // input row order must not change the result
  return { rulesVersion: COUNT_RULES_VERSION, items, projectWords, excluded };
}

/** Self-check used by tests and by the persisted-count rebuild (task 16): returns the problems found, empty when the counts are consistent. */
export function checkCountInvariants(c: ManuscriptCounts): string[] {
  const problems: string[] = [];
  const byId = new Map(c.items.map((i) => [i.id, i]));
  const own = c.items.reduce((a, i) => a + i.ownWords, 0);
  if (own !== c.projectWords) problems.push(`project total ${c.projectWords} != sum of own words ${own}`);
  for (const i of c.items) {
    const below = c.items.filter((k) => k.parentId === i.id).reduce((a, k) => a + k.totalWords, 0);
    if (i.totalWords !== i.ownWords + below) problems.push(`${i.kind} ${i.id}: total ${i.totalWords} != own ${i.ownWords} + below ${below}`);
    if (i.kind === 'act' && i.ownWords !== 0) problems.push(`act ${i.id} has own words`);
    if (i.parentId !== null && !byId.has(i.parentId)) problems.push(`${i.id}: parent missing`);
  }
  if (new Set(c.items.map((i) => i.id)).size !== c.items.length) problems.push('an id is listed twice');
  return problems;
}

// ---- Persisted counts: freshness (NF-01, refinement task 16). Pure; the table and the commands live in storage and the main process. ----

/** Why a persisted count cannot be trusted: no row yet, the document changed since (revision differs), or the counting rules changed. */
export type CountStaleReason = 'missing' | 'revision' | 'rules';

export interface PersistedCountRow { ownWords: number; sourceRevision: number; rulesVersion: number; computedAt: string }

export interface DocumentCountFreshness {
  id: string;
  state: 'fresh' | 'stale';
  reason: CountStaleReason | null;
  /** The document revision the stored count was made from; null when nothing is stored. */
  countedRevision: number | null;
  currentRevision: number;
  computedAt: string | null;
}

/**
 * A stored count is fresh only when it was made from exactly the document's current revision under the current rules. Anything else is stale
 * (never silently trusted). A document with no row is stale, not zero.
 */
export function classifyCount(row: PersistedCountRow | null, currentRevision: number, rulesVersion: number = COUNT_RULES_VERSION): { state: 'fresh' | 'stale'; reason: CountStaleReason | null } {
  if (!row) return { state: 'stale', reason: 'missing' };
  if (row.rulesVersion !== rulesVersion) return { state: 'stale', reason: 'rules' };
  if (row.sourceRevision !== currentRevision) return { state: 'stale', reason: 'revision' };
  return { state: 'fresh', reason: null };
}

/**
 * fresh = every counted document is fresh; partiallyStale = some are stale; neverComputed = there are documents to count and none has any stored
 * count; rebuilding = a rebuild of this project is running (takes precedence: the numbers are about to change).
 */
export type CountsState = 'fresh' | 'partiallyStale' | 'rebuilding' | 'neverComputed';

export function overallCountsState(freshness: readonly Pick<DocumentCountFreshness, 'state' | 'reason'>[], rebuilding: boolean): CountsState {
  if (rebuilding) return 'rebuilding';
  if (freshness.length > 0 && freshness.every((f) => f.reason === 'missing')) return 'neverComputed';
  return freshness.some((f) => f.state === 'stale') ? 'partiallyStale' : 'fresh';
}

/** Result of `analytics:wordCounts`: the aggregated counts (from the stored rows) plus how far each of them can be trusted. */
export interface WordCountsView {
  projectId: string;
  /** The rules version this build counts with. Stored rows with another version are stale. */
  rulesVersion: number;
  state: CountsState;
  /** Aggregated from stored own counts. A stale document contributes its stored number (0 when missing); see `documents`. */
  counts: ManuscriptCounts;
  /** One entry per counted chapter and scene, in manuscript order. */
  documents: DocumentCountFreshness[];
  staleCount: number;
  /** Newest computed_at among the stored rows of counted documents, or null. */
  computedAt: string | null;
  /** Message of the last rebuild of this project that failed in this session (not persisted), else null. Never swallowed silently. */
  lastRebuildError: string | null;
  /** Progress of a running rebuild of this project, else null. */
  rebuild: { done: number; total: number } | null;
}

export interface RebuildCountsResult {
  projectId: string;
  /** 'started' = a rebuild now runs in the background; 'running' = one already was (the request joined it). */
  status: 'started' | 'running';
}
