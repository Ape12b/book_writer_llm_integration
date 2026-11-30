// Lore usage view model (NF-03, refinement task 19): every entry listed (zeros included), filters, sorting, separate unresolved targets, freshness and
// chart data that equals the table.
import { describe, expect, it } from 'vitest';
import { chartText } from './chart';
import { DEFAULT_LORE_FILTERS, buildLoreView, loreFreshness, sanitizeLoreFilters, sanitizeLoreSort, staleReasonSummary } from './loreModel';
import { LORE, loreMentionsFixture } from './testFixtures';

const names = (v: ReturnType<typeof buildLoreView>): string[] => v.rows.map((r) => r.title);

describe('rows', () => {
  const m = buildLoreView(loreMentionsFixture(), DEFAULT_LORE_FILTERS, 'name');
  it('lists every live entry, including the one that is never mentioned, sorted by name', () => {
    expect(names(m)).toEqual(['Harbor Light', 'Mira Vale', 'Sparrow the Keeper', 'Unused Relic']);
    const unused = m.rows.find((r) => r.loreId === LORE.unused)!;
    expect([unused.explicit, unused.alias, unused.name, unused.total, unused.scenes, unused.chapters, unused.ambiguous]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(m.empty).toBe(false);
  });
  it('keeps explicit, alias and title matches apart, with distinct scenes and chapters', () => {
    const mira = m.rows.find((r) => r.loreId === LORE.mira)!;
    expect([mira.explicit, mira.alias, mira.name, mira.derived, mira.total]).toEqual([2, 3, 1, 4, 6]);
    expect([mira.scenes, mira.chapters]).toEqual([2, 2]);
  });
  it('the ambiguous span is its own column and is part of no total', () => {
    const mira = m.rows.find((r) => r.loreId === LORE.mira)!;
    expect(mira.ambiguous).toBe(1);
    expect(mira.total).toBe(6);
    expect(m.rows.find((r) => r.loreId === LORE.sparrow)!.ambiguous).toBe(1);
    expect(m.totals.ambiguousSpans).toBe(1);
    expect(m.totals.explicit + m.totals.derived).toBe(m.rows.reduce((n, r) => n + r.total, 0));
  });
  it('lists the mentions of a deleted entry and of an unknown entry apart, never as entries', () => {
    expect(m.unresolved).toHaveLength(2);
    const byId = new Map(m.unresolved.map((u) => [u.loreId, u]));
    expect(byId.get(LORE.deleted)).toMatchObject({ state: 'deleted', title: 'Old Warden', mentions: 2 });
    expect(byId.get(LORE.missing)).toMatchObject({ state: 'missing', title: null, mentions: 1 });
    expect(names(m)).not.toContain('Old Warden');
    expect(m.totals.unresolvedMentions).toBe(3);
  });
  it('counts the entries without a mention', () => { expect(m.totals.entriesWithoutMentions).toBe(1); });
  it('no live entry at all is the empty state', () => {
    const v = loreMentionsFixture();
    v.entries = []; v.unresolved = [];
    expect(buildLoreView(v, DEFAULT_LORE_FILTERS, 'name').empty).toBe(true);
  });
});

describe('filters', () => {
  const view = loreMentionsFixture();
  const run = (f: Partial<typeof DEFAULT_LORE_FILTERS>, sort: 'name' | 'totalDesc' | 'explicitDesc' | 'scenesDesc' = 'name') => buildLoreView(view, { ...DEFAULT_LORE_FILTERS, ...f }, sort);
  it('by lore type', () => {
    expect(names(run({ type: 'character' }))).toEqual(['Mira Vale', 'Sparrow the Keeper']);
    expect(names(run({ type: 'place' }))).toEqual(['Harbor Light']);
  });
  it('only never-mentioned entries', () => { expect(names(run({ zeroOnly: true }))).toEqual(['Unused Relic']); });
  it('minimum mentions uses the total (explicit + alias + title)', () => {
    expect(names(run({ minMentions: 4 }))).toEqual(['Harbor Light', 'Mira Vale']);
    expect(names(run({ minMentions: 5 }))).toEqual(['Mira Vale']);
  });
  it('search is a case-insensitive part of the name', () => {
    expect(names(run({ search: 'KEEP' }))).toEqual(['Sparrow the Keeper']);
    expect(names(run({ search: 'zzz' }))).toEqual([]);
  });
  it('by kind of match keeps entries with at least one mention of that kind', () => {
    expect(names(run({ match: 'explicit' }))).toEqual(['Mira Vale', 'Sparrow the Keeper']);
    expect(names(run({ match: 'alias' }))).toEqual(['Mira Vale']);
    expect(names(run({ match: 'name' }))).toEqual(['Harbor Light', 'Mira Vale']);
  });
  it('filters combine; the totals of the whole project stay whole', () => {
    const m = run({ type: 'character', match: 'explicit', minMentions: 2 });
    expect(names(m)).toEqual(['Mira Vale']);
    expect(m.filtered).toBe(true);
    expect(m.totals.entriesShown).toBe(1);
    expect(m.totals.entriesTotal).toBe(4);
    expect(m.totals.shownMentions).toBe(6);
    expect(m.totals.explicit).toBe(3);
  });
  it('searching also narrows the unresolved list by title', () => {
    expect(run({ search: 'warden' }).unresolved.map((u) => u.loreId)).toEqual([LORE.deleted]);
  });
  it('defaults are not filtered', () => { expect(run({}).filtered).toBe(false); });
});

describe('sorting', () => {
  const view = loreMentionsFixture();
  it('by total, explicit and scenes; ties fall back to the name', () => {
    expect(names(buildLoreView(view, DEFAULT_LORE_FILTERS, 'totalDesc'))).toEqual(['Mira Vale', 'Harbor Light', 'Sparrow the Keeper', 'Unused Relic']);
    expect(names(buildLoreView(view, DEFAULT_LORE_FILTERS, 'explicitDesc'))).toEqual(['Mira Vale', 'Sparrow the Keeper', 'Harbor Light', 'Unused Relic']);
    expect(names(buildLoreView(view, DEFAULT_LORE_FILTERS, 'scenesDesc'))).toEqual(['Mira Vale', 'Harbor Light', 'Sparrow the Keeper', 'Unused Relic']);
  });
});

describe('freshness: a stale index is never shown as current', () => {
  it('fresh', () => {
    const m = buildLoreView(loreMentionsFixture(), DEFAULT_LORE_FILTERS, 'name');
    expect(m.freshness).toBe('fresh');
    expect(m.rows.every((r) => r.freshness === 'fresh')).toBe(true);
    expect(staleReasonSummary(loreMentionsFixture())).toBeNull();
  });
  it('partially stale marks every row and every unresolved row, and names the reason', () => {
    const v = loreMentionsFixture({ state: 'partiallyStale', staleReason: 'lore' });
    const m = buildLoreView(v, DEFAULT_LORE_FILTERS, 'name');
    expect(m.freshness).toBe('stale');
    expect(m.rows.every((r) => r.freshness === 'stale')).toBe(true);
    expect(m.unresolved.every((r) => r.freshness === 'stale')).toBe(true);
    expect(staleReasonSummary(v)).toBe('the lore changed after the manuscript was indexed');
    expect(staleReasonSummary(loreMentionsFixture({ state: 'partiallyStale', staleReason: 'revision' }))).toBe('a document changed after it was indexed');
  });
  it('while reindexing, the old numbers stay and are marked recounting', () => {
    const m = buildLoreView(loreMentionsFixture({ state: 'rebuilding' }), DEFAULT_LORE_FILTERS, 'name');
    expect(m.freshness).toBe('recounting');
    expect(m.rows.find((r) => r.loreId === LORE.mira)!.total).toBe(6);
    expect(m.chart.bars.every((b) => b.stale)).toBe(true);
  });
  it('neverComputed is stale too', () => { expect(loreFreshness('neverComputed')).toBe('stale'); });
});

describe('chart data equals the table data', () => {
  it('one bar per row, same order, same numbers, segments add up to the total', () => {
    const m = buildLoreView(loreMentionsFixture(), { ...DEFAULT_LORE_FILTERS, minMentions: 1 }, 'totalDesc');
    expect(m.chart.bars.map((b) => b.id)).toEqual(m.rows.map((r) => r.loreId));
    expect(m.chart.bars.map((b) => b.total)).toEqual(m.rows.map((r) => r.total));
    expect(m.chart.bars.map((b) => b.label)).toEqual(m.rows.map((r) => r.title));
    for (const [i, b] of m.chart.bars.entries()) {
      const r = m.rows[i]!;
      expect(b.segments.map((s) => [s.key, s.value])).toEqual([['explicit', r.explicit], ['alias', r.alias], ['name', r.name]]);
      expect(b.segments.reduce((n, s) => n + s.value, 0)).toBe(b.total);
    }
  });
  it('the text alternative gives each bar with its parts', () => {
    const m = buildLoreView(loreMentionsFixture(), DEFAULT_LORE_FILTERS, 'name');
    const text = chartText('Mentions per lore entry', 'mentions', m.chart, false);
    expect(text).toContain('Mira Vale: 6 mentions (2 explicit, 3 alias, 1 title)');
    expect(text).toContain('Unused Relic: 0 mentions');
  });
});

describe('saved filters are untrusted', () => {
  it('fall back to defaults', () => {
    expect(sanitizeLoreFilters(undefined)).toEqual(DEFAULT_LORE_FILTERS);
    expect(sanitizeLoreFilters({ type: 'dragon', zeroOnly: 'yes', minMentions: 'x', search: 4, match: 'z' })).toEqual(DEFAULT_LORE_FILTERS);
    expect(sanitizeLoreFilters({ type: 'place', zeroOnly: true, minMentions: 2.7, search: 'a', match: 'alias' })).toEqual({ type: 'place', zeroOnly: true, minMentions: 2, search: 'a', match: 'alias' });
    expect(sanitizeLoreSort('totalDesc')).toBe('totalDesc');
    expect(sanitizeLoreSort(1)).toBe('name');
  });
});
