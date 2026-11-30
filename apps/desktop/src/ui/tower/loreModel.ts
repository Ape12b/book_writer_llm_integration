// View model of the Lore usage table and chart (NF-03, refinement task 19). Pure: it turns the typed result of `analytics:loreMentions` into rows,
// totals and chart bars. Nothing is recounted here, and nothing is hidden: an entry with zero mentions is a row, ambiguous spans are a column of
// their own (never added to a total), and explicit mentions of deleted or missing entries are listed apart.
//
// Freshness: the index is per document and the numbers are per entry, so a stale document can affect any entry. The whole table is therefore marked
// stale (or recounting) whenever the project's index is not fresh; a row is never shown as current while the index is not.
import { LORE_TYPES, type CountsState, type LoreMentionEntry, type LoreMentionsView, type LoreType, type MentionStaleReason, type UnresolvedMentionTarget } from '@nocturne/domain';
import { limitBars, type ChartBar, type ChartData } from './chart';

export type LoreSort = 'name' | 'totalDesc' | 'explicitDesc' | 'scenesDesc';
export const LORE_SORTS: readonly LoreSort[] = ['name', 'totalDesc', 'explicitDesc', 'scenesDesc'];
export type LoreMatchFilter = 'any' | 'explicit' | 'alias' | 'name';
export const LORE_MATCHES: readonly LoreMatchFilter[] = ['any', 'explicit', 'alias', 'name'];

export interface LoreFilters {
  /** 'all' or one lore type. */
  type: 'all' | LoreType;
  /** Only entries with no mention at all. */
  zeroOnly: boolean;
  /** Entries with fewer mentions (explicit + alias + name) are hidden. */
  minMentions: number;
  /** Case-insensitive part of a title. */
  search: string;
  /** Only entries with at least one mention of this kind. */
  match: LoreMatchFilter;
}
export const DEFAULT_LORE_FILTERS: LoreFilters = { type: 'all', zeroOnly: false, minMentions: 0, search: '', match: 'any' };
export const isLoreFiltered = (f: LoreFilters): boolean => f.type !== 'all' || f.zeroOnly || f.minMentions > 0 || f.search.trim() !== '' || f.match !== 'any';

export type LoreFreshness = 'fresh' | 'stale' | 'recounting';

export interface LoreRow extends LoreMentionEntry { freshness: LoreFreshness }
export interface UnresolvedRow extends UnresolvedMentionTarget { freshness: LoreFreshness }

export interface LoreTotals {
  entriesShown: number;
  entriesTotal: number;
  /** Over ALL live entries (not only the rows shown): explicit, derived, ambiguous spans, mentions of deleted or missing entries, entries with none. */
  explicit: number;
  derived: number;
  ambiguousSpans: number;
  unresolvedMentions: number;
  entriesWithoutMentions: number;
  /** Mentions of the rows shown. */
  shownMentions: number;
}

export interface LoreViewModel {
  state: CountsState;
  freshness: LoreFreshness;
  rows: LoreRow[];
  unresolved: UnresolvedRow[];
  totals: LoreTotals;
  filtered: boolean;
  chart: ChartData;
  /** No live lore entry at all. */
  empty: boolean;
  /** Types that occur among the entries (for the filter). */
  types: LoreType[];
}

export const INDEX_REASON: Record<MentionStaleReason, string> = {
  missing: 'not indexed yet',
  contract: 'indexed under older rules',
  revision: 'a document changed after it was indexed',
  lore: 'the lore changed after the manuscript was indexed'
};

/** One sentence naming why the index is out of date (the most common reason among the stale documents), or null when it is fresh. */
export function staleReasonSummary(view: Pick<LoreMentionsView, 'staleDocuments' | 'state'>): string | null {
  if (view.state === 'fresh') return null;
  const n = new Map<MentionStaleReason, number>();
  for (const d of view.staleDocuments) if (d.reason) n.set(d.reason, (n.get(d.reason) ?? 0) + 1);
  const top = [...n.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
  return top ? INDEX_REASON[top[0]] : null;
}

export const loreFreshness = (state: CountsState): LoreFreshness => (state === 'fresh' ? 'fresh' : state === 'rebuilding' ? 'recounting' : 'stale');

const lower = (s: string): string => s.toLocaleLowerCase();

export function buildLoreView(view: LoreMentionsView, filters: LoreFilters, sort: LoreSort): LoreViewModel {
  const freshness = loreFreshness(view.state);
  const needle = lower(filters.search.trim());
  const all = view.entries;
  let rows: LoreRow[] = all.filter((e) => {
    if (filters.type !== 'all' && e.type !== filters.type) return false;
    if (filters.zeroOnly && e.total !== 0) return false;
    if (e.total < filters.minMentions) return false;
    if (needle && !lower(e.title).includes(needle)) return false;
    if (filters.match === 'explicit' && e.explicit === 0) return false;
    if (filters.match === 'alias' && e.alias === 0) return false;
    if (filters.match === 'name' && e.name === 0) return false;
    return true;
  }).map((e) => ({ ...e, freshness }));
  const title = (e: LoreRow): string => lower(e.title);
  const byName = (a: LoreRow, b: LoreRow): number => (title(a) < title(b) ? -1 : title(a) > title(b) ? 1 : a.loreId < b.loreId ? -1 : a.loreId > b.loreId ? 1 : 0);
  if (sort === 'totalDesc') rows = [...rows].sort((a, b) => b.total - a.total || byName(a, b));
  else if (sort === 'explicitDesc') rows = [...rows].sort((a, b) => b.explicit - a.explicit || byName(a, b));
  else if (sort === 'scenesDesc') rows = [...rows].sort((a, b) => b.scenes - a.scenes || byName(a, b));
  else rows = [...rows].sort(byName);

  const unresolved: UnresolvedRow[] = view.unresolved
    .filter((u) => !needle || lower(u.title ?? '').includes(needle))
    .map((u) => ({ ...u, freshness }));

  const bars: ChartBar[] = rows.map((r) => ({
    id: r.loreId, label: r.title, total: r.total, stale: freshness !== 'fresh',
    segments: [
      { key: 'explicit', label: 'Explicit', value: r.explicit },
      { key: 'alias', label: 'Alias', value: r.alias },
      { key: 'name', label: 'Title', value: r.name }
    ]
  }));
  return {
    state: view.state,
    freshness,
    rows,
    unresolved,
    totals: {
      entriesShown: rows.length,
      entriesTotal: all.length,
      explicit: view.totals.explicit,
      derived: view.totals.derived,
      ambiguousSpans: view.totals.ambiguousSpans,
      unresolvedMentions: view.totals.unresolvedMentions,
      entriesWithoutMentions: view.totals.entriesWithoutMentions,
      shownMentions: rows.reduce((n, r) => n + r.total, 0)
    },
    filtered: isLoreFiltered(filters),
    chart: limitBars(bars),
    empty: all.length === 0,
    types: LORE_TYPES.filter((t) => all.some((e) => e.type === t))
  };
}

export function sanitizeLoreFilters(raw: unknown): LoreFilters {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const min = typeof r.minMentions === 'number' && Number.isFinite(r.minMentions) ? Math.max(0, Math.min(1_000_000, Math.floor(r.minMentions))) : 0;
  return {
    type: (LORE_TYPES as readonly unknown[]).includes(r.type) ? (r.type as LoreType) : 'all',
    zeroOnly: r.zeroOnly === true,
    minMentions: min,
    search: typeof r.search === 'string' ? r.search.slice(0, 200) : '',
    match: (LORE_MATCHES as readonly unknown[]).includes(r.match) ? (r.match as LoreMatchFilter) : 'any'
  };
}
export const sanitizeLoreSort = (raw: unknown): LoreSort => ((LORE_SORTS as readonly unknown[]).includes(raw) ? (raw as LoreSort) : 'name');
