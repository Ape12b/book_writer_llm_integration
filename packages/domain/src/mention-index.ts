// Lore mention analytics (NF-02, refinement task 17): pure freshness rules and the roll-up of stored mention rows into per-entry counts.
// It CONSUMES the NF-13 contract (`mentions.ts`: identities, anchors, matching rules, MENTION_CONTRACT_VERSION) and redefines none of it.
// No storage, UI, ai or graph imports. Persistence is `packages/storage/src/mention-index.ts`; docs/DATA_CONTRACTS.md "Persisted mention index".

import { AppError } from './errors';
import type { LoreEntry, LoreType } from './lore';
import type { CountsState, ManuscriptCounts } from './counting';
import type { MentionAnchor, MentionKind, TargetState } from './mentions';

/** Why a stored mention index of one document cannot be trusted. */
export type MentionStaleReason = 'missing' | 'contract' | 'revision' | 'lore';

/** What the derived `document_mention_state` row says about one document. */
export interface PersistedMentionState {
  sourceRevision: number;
  contractVersion: number;
  /** Fingerprint of the project's live lore titles and aliases the derived matches were computed with. */
  loreFingerprint: string;
  computedAt: string;
}

export interface DocumentMentionFreshness {
  id: string;
  state: 'fresh' | 'stale';
  reason: MentionStaleReason | null;
  /** Revision the stored mentions were extracted from; null when nothing is stored. */
  indexedRevision: number | null;
  currentRevision: number;
  computedAt: string | null;
}

/**
 * A document index is fresh only when it exists, was made from the document's current revision, by the current contract version, and with the
 * current lore set (derived matches depend on every title and alias of the project). A missing row is stale, never "no mentions".
 * Order of reasons: missing, contract, revision, lore.
 */
export function classifyMentionIndex(
  row: PersistedMentionState | null, currentRevision: number, contractVersion: number, loreFingerprint: string
): { state: 'fresh' | 'stale'; reason: MentionStaleReason | null } {
  if (!row) return { state: 'stale', reason: 'missing' };
  if (row.contractVersion !== contractVersion) return { state: 'stale', reason: 'contract' };
  if (row.sourceRevision !== currentRevision) return { state: 'stale', reason: 'revision' };
  if (row.loreFingerprint !== loreFingerprint) return { state: 'stale', reason: 'lore' };
  return { state: 'fresh', reason: null };
}

/** Same overall rule as word counts: rebuilding > neverComputed (every document missing) > partiallyStale > fresh. */
export function overallMentionsState(freshness: readonly Pick<DocumentMentionFreshness, 'state' | 'reason'>[], rebuilding: boolean): CountsState {
  if (rebuilding) return 'rebuilding';
  if (freshness.length > 0 && freshness.every((f) => f.reason === 'missing')) return 'neverComputed';
  return freshness.some((f) => f.state === 'stale') ? 'partiallyStale' : 'fresh';
}

// ---------------------------------------------------------------------------------------------------- roll-up

export type LoreSummary = Pick<LoreEntry, 'id' | 'title' | 'type' | 'customType' | 'deletedAt'>;

/** Stored mentions of one (document, target, kind), counted. Derived (alias/name) groups of a target that is not live are ignored. */
export interface MentionGroup { documentId: string; loreId: string; kind: MentionKind; count: number }
/** Stored ambiguous spans of one document with one candidate set, counted. Never counted for any candidate's total. */
export interface AmbiguityGroup { documentId: string; candidateIds: readonly string[]; count: number }

export interface LoreMentionEntry {
  loreId: string;
  title: string;
  type: LoreType;
  customType: string;
  /** Explicit @ mentions (the author bound the span to this entry). */
  explicit: number;
  /** Derived matches of an alias / of the title. `derived` = alias + name. Never include explicit spans (an explicit node is not scanned). */
  alias: number;
  name: number;
  derived: number;
  /** explicit + derived. Ambiguous spans are NOT in here. */
  total: number;
  /** Distinct live scenes / chapters / acts with at least one of the `total` mentions. A mention in a chapter's own text counts for that chapter; a scene mention counts for the scene and its chapter. */
  scenes: number;
  chapters: number;
  acts: number;
  /** Ambiguous spans for which this entry is one of several candidates. Listed separately, never added to any total. */
  ambiguous: number;
}

/** Explicit mentions whose entry is in Recently deleted (`deleted`) or does not exist in the project (`missing`). Listed apart from the entries. */
export interface UnresolvedMentionTarget {
  loreId: string;
  state: 'deleted' | 'missing';
  /** Last title when the entry is in Recently deleted; null when missing. */
  title: string | null;
  mentions: number;
  scenes: number;
  chapters: number;
  acts: number;
}

export interface LoreMentionTotals {
  explicit: number;
  derived: number;
  /** Ambiguous spans in live documents (each counted once, whatever the number of candidates). */
  ambiguousSpans: number;
  unresolvedMentions: number;
  entriesWithoutMentions: number;
}

export interface LoreMentionRollup { entries: LoreMentionEntry[]; unresolved: UnresolvedMentionTarget[]; totals: LoreMentionTotals }

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Stable, locale independent order: lower-cased title, then exact title, then id. */
export const byLoreTitle = (a: { title: string; loreId: string }, b: { title: string; loreId: string }): number =>
  cmp(a.title.toLowerCase(), b.title.toLowerCase()) || cmp(a.title, b.title) || cmp(a.loreId, b.loreId);

interface Where { scenes: Set<string>; chapters: Set<string>; acts: Set<string> }
const where = (): Where => ({ scenes: new Set(), chapters: new Set(), acts: new Set() });

/**
 * Rolls stored mention groups up per lore entry. `counts` is the manuscript as `aggregateManuscript` ordered it: only chapters and scenes in it
 * (live, with a live chapter) are counted, so deleted documents never contribute whatever rows are stored. EVERY live entry appears, with zeros
 * when it has no mention. `lore` holds the live and the deleted entries of the project; an id in no list is `missing`.
 */
export function aggregateLoreMentions(
  counts: Pick<ManuscriptCounts, 'items'>, lore: readonly LoreSummary[], groups: readonly MentionGroup[], ambiguities: readonly AmbiguityGroup[]
): LoreMentionRollup {
  const docs = new Map<string, { kind: 'chapter' | 'scene'; chapterId: string; actId: string | null }>();
  for (const it of counts.items) {
    if (it.kind === 'chapter') docs.set(it.id, { kind: 'chapter', chapterId: it.id, actId: it.actId });
    else if (it.kind === 'scene') docs.set(it.id, { kind: 'scene', chapterId: it.parentId!, actId: it.actId });
  }
  const byId = new Map<string, LoreSummary>();
  for (const e of lore) if (!byId.has(e.id)) byId.set(e.id, e);
  const live = [...byId.values()].filter((e) => e.deletedAt === null);

  const acc = new Map<string, { explicit: number; alias: number; name: number; ambiguous: number; at: Where }>();
  const accOf = (id: string) => acc.get(id) ?? acc.set(id, { explicit: 0, alias: 0, name: 0, ambiguous: 0, at: where() }).get(id)!;
  const place = (w: Where, documentId: string): boolean => {
    const d = docs.get(documentId);
    if (!d) return false;
    if (d.kind === 'scene') w.scenes.add(documentId);
    w.chapters.add(d.chapterId);
    if (d.actId) w.acts.add(d.actId);
    return true;
  };
  for (const g of groups) {
    if (!Number.isInteger(g.count) || g.count < 1) throw new AppError('VALIDATION', 'A mention group needs a positive count');
    const e = byId.get(g.loreId);
    if (g.kind !== 'explicit' && (!e || e.deletedAt !== null)) continue; // a derived row of an entry that is no longer live is stale; never counted
    if (!docs.has(g.documentId)) continue;
    const a = accOf(g.loreId);
    a[g.kind] += g.count;
    place(a.at, g.documentId);
  }
  let ambiguousSpans = 0;
  for (const g of ambiguities) {
    if (!docs.has(g.documentId)) continue;
    ambiguousSpans += g.count;
    for (const id of new Set(g.candidateIds)) {
      const e = byId.get(id);
      if (e && e.deletedAt === null) accOf(id).ambiguous += g.count;
    }
  }

  const entries: LoreMentionEntry[] = live.map((e) => {
    const a = acc.get(e.id);
    const explicit = a?.explicit ?? 0, alias = a?.alias ?? 0, name = a?.name ?? 0;
    return {
      loreId: e.id, title: e.title, type: e.type, customType: e.customType, explicit, alias, name, derived: alias + name, total: explicit + alias + name,
      scenes: a?.at.scenes.size ?? 0, chapters: a?.at.chapters.size ?? 0, acts: a?.at.acts.size ?? 0, ambiguous: a?.ambiguous ?? 0
    };
  }).sort(byLoreTitle);

  const liveIds = new Set(live.map((e) => e.id));
  const unresolved: UnresolvedMentionTarget[] = [];
  for (const [id, a] of acc) {
    if (liveIds.has(id) || a.explicit === 0) continue;
    const e = byId.get(id);
    unresolved.push({ loreId: id, state: e ? 'deleted' : 'missing', title: e ? e.title : null, mentions: a.explicit, scenes: a.at.scenes.size, chapters: a.at.chapters.size, acts: a.at.acts.size });
  }
  unresolved.sort((a, b) => cmp((a.title ?? '').toLowerCase(), (b.title ?? '').toLowerCase()) || cmp(a.loreId, b.loreId));
  return {
    entries, unresolved,
    totals: {
      explicit: entries.reduce((n, e) => n + e.explicit, 0), derived: entries.reduce((n, e) => n + e.derived, 0), ambiguousSpans,
      unresolvedMentions: unresolved.reduce((n, u) => n + u.mentions, 0), entriesWithoutMentions: entries.filter((e) => e.total === 0).length
    }
  };
}

// ---------------------------------------------------------------------------------------------------- IPC shapes

/** Result of `analytics:loreMentions`. */
export interface LoreMentionsView extends LoreMentionRollup {
  projectId: string;
  /** The NF-13 contract version this build extracts with. Stored indexes with another version are stale. */
  contractVersion: number;
  /** Fingerprint of the project's live lore titles and aliases right now. */
  loreFingerprint: string;
  state: CountsState;
  /** Chapters and scenes that are counted (live), and the ones among them whose stored index is not fresh. */
  countedDocuments: number;
  staleCount: number;
  staleDocuments: DocumentMentionFreshness[];
  computedAt: string | null;
  rebuild: { done: number; total: number } | null;
  lastRebuildError: string | null;
}

export type MentionListKind = 'all' | 'explicit' | 'derived';

export interface LoreMentionListRequest { projectId: string; loreId: string; kind?: MentionListKind; offset?: number; limit?: number }

/** One stored mention, in manuscript order, with everything task 18 needs to resolve it (`resolveAnchor`); navigation is not resolved here. */
export interface LoreMentionItem {
  /** NF-13 mention id (deterministic per document revision). */
  id: string;
  kind: MentionKind;
  anchor: MentionAnchor;
  matchedText: string;
  /** Recomputed now from the lore table, not the state at extraction. */
  targetState: TargetState;
  documentId: string;
  documentTitle: string;
  documentKind: 'chapter' | 'scene';
  chapterId: string;
  actId: string | null;
  /** 1-based place of the document in manuscript order. */
  documentOrder: number;
  /** Freshness of the document this row came from. A stale row can still be resolved against the current text (anchors are revision-aware). */
  fresh: boolean;
}

export interface LoreAmbiguityItem {
  id: string;
  anchor: MentionAnchor;
  matchedText: string;
  candidates: { loreId: string; kind: 'alias' | 'name' }[];
  documentId: string;
  documentTitle: string;
  documentOrder: number;
  fresh: boolean;
}

/** Result of `analytics:loreMentionList`. */
export interface LoreMentionList {
  projectId: string;
  loreId: string;
  targetState: TargetState;
  title: string | null;
  state: CountsState;
  /** Number of mentions of the requested kind in live documents (before offset/limit). */
  total: number;
  offset: number;
  mentions: LoreMentionItem[];
  /** Ambiguous spans this entry is a candidate of (never part of `total`). Capped like `mentions`. */
  ambiguities: LoreAmbiguityItem[];
  truncated: boolean;
}

export interface RebuildMentionsResult { projectId: string; status: 'started' | 'running' }

export const MAX_MENTION_LIST = 2000;
export const DEFAULT_MENTION_LIST = 500;
