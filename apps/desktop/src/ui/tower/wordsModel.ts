// View model of the Words table and chart (NF-03, refinement task 19). Pure: it turns the typed result of `analytics:wordCounts` into rows, totals,
// freshness badges and chart bars. No React, no storage, no IPC. Every number shown comes from the query result; nothing is recounted here.
//
// Rules:
//  * Manuscript order is the order of `counts.items` (act > chapter > scene, a chapter's own text on the chapter row). Sorting by words drops the act
//    rows (an act has no text of its own; its total would be compared with single scenes) and says so.
//  * "Own text" is the words in that document's own body; "With everything below" is on acts and chapters only. The project total is shown once and is
//    never the sum of a column that mixes the two, so nothing is counted twice.
//  * Freshness: a row is fresh only when its own stored count and every count below it are fresh. Anything else is stale and says why.
import type { CountItem, CountStaleReason, CountsState, DocumentCountFreshness, WordCountsView } from '@nocturne/domain';
import { limitBars, type ChartBar, type ChartData } from './chart';

export type WordsSort = 'order' | 'wordsDesc' | 'wordsAsc';
export const WORDS_SORTS: readonly WordsSort[] = ['order', 'wordsDesc', 'wordsAsc'];
export type WordsKindFilter = 'all' | 'chapter' | 'scene';
export const WORDS_KINDS: readonly WordsKindFilter[] = ['all', 'chapter', 'scene'];

export interface WordsFilters {
  /** 'all', 'none' (chapters in no act) or an act id. */
  act: string;
  kind: WordsKindFilter;
  /** Rows with fewer words are hidden (own words; an act is compared by its total). */
  minWords: number;
  /** Case-insensitive part of a title. */
  search: string;
}
export const DEFAULT_WORDS_FILTERS: WordsFilters = { act: 'all', kind: 'all', minWords: 0, search: '' };
export const isWordsFiltered = (f: WordsFilters): boolean => f.act !== 'all' || f.kind !== 'all' || f.minWords > 0 || f.search.trim() !== '';

export type RowStaleReason = CountStaleReason | 'below';
export interface RowFreshness {
  state: 'fresh' | 'stale';
  reason: RowStaleReason | null;
  /** A recount of the project is running: this row is about to change. */
  recounting: boolean;
}

export const FRESHNESS_LABEL: Record<RowStaleReason, string> = {
  missing: 'Not counted yet',
  revision: 'Changed since it was counted',
  rules: 'Counted under older rules',
  below: 'Something inside is out of date'
};
export function freshnessLabel(f: RowFreshness): string {
  if (f.state === 'fresh') return 'Up to date';
  const why = f.reason ? FRESHNESS_LABEL[f.reason] : 'Out of date';
  return f.recounting ? `${why} (recounting)` : why;
}

export interface WordsRow {
  id: string;
  kind: CountItem['kind'];
  title: string;
  order: number;
  /** 0 = act or a chapter outside any act, 1 = a chapter in an act, 2 = a scene in a chapter in an act, ... (display indent only). */
  depth: number;
  /** `Act › Chapter` of the row (empty for a top-level row). */
  where: string;
  /** Null for an act (acts have no text of their own). */
  ownWords: number | null;
  /** Null for a scene. */
  totalWords: number | null;
  freshness: RowFreshness;
}

export interface WordsTotals {
  /** The project total as counted: every live chapter and scene once. */
  projectWords: number;
  /** Own words of the rows shown (chapters and scenes; acts add nothing). Equals `projectWords` when nothing is filtered. */
  shownOwnWords: number;
  rowsShown: number;
  rowsTotal: number;
  staleRows: number;
}

export interface WordsViewModel {
  state: CountsState;
  rows: WordsRow[];
  totals: WordsTotals;
  /** Act choices for the filter: `[id, title]` in manuscript order. */
  acts: { id: string; title: string }[];
  hasActs: boolean;
  filtered: boolean;
  /** Act rows were left out because the table is sorted by words. */
  actsHidden: boolean;
  /** One bar per chapter and scene row of the table, same order, same numbers. */
  chart: ChartData;
  /** No chapter or scene in the project at all. */
  empty: boolean;
  /** Chapters and scenes exist but every one has zero words. */
  noWordsYet: boolean;
}

/** Marks the stale rows of a result: own count per document, and a roll-up of the stale ones below each chapter and act. */
export function rowFreshness(view: Pick<WordCountsView, 'counts' | 'documents' | 'state'>): Map<string, RowFreshness> {
  const own = new Map<string, DocumentCountFreshness>(view.documents.map((d) => [d.id, d]));
  const recounting = view.state === 'rebuilding';
  const staleBelow = new Set<string>();
  for (const it of view.counts.items) {
    if (it.kind === 'act') continue;
    const d = own.get(it.id);
    if (!d || d.state === 'fresh') continue;
    if (it.parentId) staleBelow.add(it.parentId);
    if (it.actId) staleBelow.add(it.actId);
  }
  const out = new Map<string, RowFreshness>();
  for (const it of view.counts.items) {
    const d = it.kind === 'act' ? null : own.get(it.id);
    // A document with no freshness entry is not trusted either: it cannot be shown as current.
    if (it.kind !== 'act' && !d) out.set(it.id, { state: 'stale', reason: 'missing', recounting });
    else if (d && d.state === 'stale') out.set(it.id, { state: 'stale', reason: d.reason ?? 'missing', recounting });
    else if (staleBelow.has(it.id)) out.set(it.id, { state: 'stale', reason: 'below', recounting });
    else out.set(it.id, { state: 'fresh', reason: null, recounting: false });
  }
  return out;
}

/** One phrase for why counts are out of date: the most common reason among the stale documents, or null. */
export function wordsStaleWhy(view: Pick<WordCountsView, 'documents'>): string | null {
  const n = new Map<CountStaleReason, number>();
  for (const d of view.documents) if (d.state === 'stale' && d.reason) n.set(d.reason, (n.get(d.reason) ?? 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  if (!top) return null;
  return top[0] === 'rules' ? 'counted under older rules' : top[0] === 'revision' ? 'a document changed after it was counted' : 'not counted yet';
}

const lower = (s: string): string => s.toLocaleLowerCase();

export function buildWordsView(view: WordCountsView, filters: WordsFilters, sort: WordsSort): WordsViewModel {
  const items = view.counts.items;
  const byId = new Map(items.map((i) => [i.id, i]));
  const fresh = rowFreshness(view);
  const acts = items.filter((i) => i.kind === 'act').map((i) => ({ id: i.id, title: i.title }));
  const depthOf = (i: CountItem): number => (i.kind === 'act' ? 0 : i.kind === 'chapter' ? (i.parentId ? 1 : 0) : (byId.get(i.parentId ?? '')?.parentId ? 2 : 1));
  const whereOf = (i: CountItem): string => {
    if (i.kind === 'act') return '';
    const chapter = i.kind === 'scene' ? byId.get(i.parentId ?? '') : null;
    const act = byId.get((i.kind === 'scene' ? chapter?.parentId : i.parentId) ?? '');
    return [act && act.kind === 'act' ? act.title : '', chapter ? chapter.title : ''].filter(Boolean).join(' › ');
  };
  const all: WordsRow[] = items.map((i) => ({
    id: i.id, kind: i.kind, title: i.title, order: i.order, depth: depthOf(i), where: whereOf(i),
    ownWords: i.kind === 'act' ? null : i.ownWords,
    totalWords: i.kind === 'scene' ? null : i.totalWords,
    freshness: fresh.get(i.id)!
  }));

  const needle = lower(filters.search.trim());
  const sortedByWords = sort !== 'order';
  const keep = (r: WordsRow, i: CountItem): boolean => {
    if (r.kind === 'act') {
      if (sortedByWords || filters.kind !== 'all') return false;
      if (filters.act !== 'all' && filters.act !== i.id) return false;
      if (needle && !lower(r.title).includes(needle)) return false;
      return (r.totalWords ?? 0) >= filters.minWords;
    }
    if (filters.kind !== 'all' && r.kind !== filters.kind) return false;
    if (filters.act === 'none') { if (i.actId !== null) return false; }
    else if (filters.act !== 'all' && i.actId !== filters.act) return false;
    if (needle && !lower(r.title).includes(needle)) return false;
    return (r.ownWords ?? 0) >= filters.minWords;
  };
  let rows = all.filter((r) => keep(r, byId.get(r.id)!));
  if (sort === 'wordsDesc') rows = [...rows].sort((a, b) => (b.ownWords ?? 0) - (a.ownWords ?? 0) || a.order - b.order);
  else if (sort === 'wordsAsc') rows = [...rows].sort((a, b) => (a.ownWords ?? 0) - (b.ownWords ?? 0) || a.order - b.order);

  const textRows = rows.filter((r) => r.kind !== 'act');
  const bars: ChartBar[] = textRows.map((r) => ({
    id: r.id, label: r.title || 'Untitled', total: r.ownWords ?? 0, stale: r.freshness.state === 'stale',
    segments: [{ key: 'words', label: 'Words', value: r.ownWords ?? 0 }]
  }));
  const leafCount = items.filter((i) => i.kind !== 'act').length;
  return {
    state: view.state,
    rows,
    totals: {
      projectWords: view.counts.projectWords,
      shownOwnWords: textRows.reduce((n, r) => n + (r.ownWords ?? 0), 0),
      rowsShown: rows.length,
      rowsTotal: items.length,
      staleRows: [...fresh.values()].filter((f) => f.state === 'stale').length
    },
    acts,
    hasActs: acts.length > 0,
    filtered: isWordsFiltered(filters),
    actsHidden: sortedByWords && acts.length > 0,
    chart: limitBars(bars),
    empty: leafCount === 0,
    noWordsYet: leafCount > 0 && view.counts.projectWords === 0
  };
}

/** Validates a stored or restored filter object; anything unusable falls back to the default (a bad saved value never breaks the page). */
export function sanitizeWordsFilters(raw: unknown): WordsFilters {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const min = typeof r.minWords === 'number' && Number.isFinite(r.minWords) ? Math.max(0, Math.min(10_000_000, Math.floor(r.minWords))) : 0;
  return {
    act: typeof r.act === 'string' && r.act.length > 0 && r.act.length <= 64 ? r.act : 'all',
    kind: (WORDS_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as WordsKindFilter) : 'all',
    minWords: min,
    search: typeof r.search === 'string' ? r.search.slice(0, 200) : ''
  };
}
export const sanitizeWordsSort = (raw: unknown): WordsSort => ((WORDS_SORTS as readonly unknown[]).includes(raw) ? (raw as WordsSort) : 'order');
