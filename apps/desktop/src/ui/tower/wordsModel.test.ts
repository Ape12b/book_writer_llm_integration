// Words view model (NF-03, refinement task 19): filters, sorting, totals, freshness mapping and chart data against the real counting module.
import { describe, expect, it } from 'vitest';
import { checkCountInvariants } from '@nocturne/domain';
import { chartText, limitBars, MAX_CHART_BARS } from './chart';
import { FIX, FIXTURE_DOCS, wordCountsFixture } from './testFixtures';
import { DEFAULT_WORDS_FILTERS, buildWordsView, freshnessLabel, rowFreshness, sanitizeWordsFilters, sanitizeWordsSort, wordsStaleWhy } from './wordsModel';

const titles = (v: ReturnType<typeof buildWordsView>): string[] => v.rows.map((r) => r.title);

describe('fixture sanity', () => {
  it('is a consistent manuscript with the project total 112', () => {
    const v = wordCountsFixture();
    expect(checkCountInvariants(v.counts)).toEqual([]);
    expect(v.counts.projectWords).toBe(112);
  });
});

describe('rows in manuscript order with totals and no double counting', () => {
  const m = buildWordsView(wordCountsFixture(), DEFAULT_WORDS_FILTERS, 'order');
  it('lists act > chapter > scene in order, a chapter\'s own text on the chapter row', () => {
    expect(titles(m)).toEqual(['Prologue', 'Cold open', 'Act One', 'Arrival', 'Dusk', 'Gate', 'Act Two', 'Return', 'Dawn']);
    expect(m.rows.map((r) => r.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const by = (t: string) => m.rows.find((r) => r.title === t)!;
    expect([by('Arrival').ownWords, by('Arrival').totalWords]).toEqual([5, 55]);
    expect([by('Act One').ownWords, by('Act One').totalWords]).toEqual([null, 55]);
    expect([by('Dusk').ownWords, by('Dusk').totalWords]).toEqual([30, null]);
    expect([by('Return').ownWords, by('Return').totalWords]).toEqual([0, 40]);
    expect([by('Prologue').ownWords, by('Prologue').totalWords]).toEqual([10, 17]);
  });
  it('the project total is every chapter and scene once, and equals the sum of own words shown when nothing is filtered', () => {
    expect(m.totals.projectWords).toBe(112);
    expect(m.totals.shownOwnWords).toBe(112);
    expect(m.totals.shownOwnWords).toBe(m.rows.reduce((n, r) => n + (r.ownWords ?? 0), 0));
    const topLevel = m.rows.filter((r) => r.depth === 0).reduce((n, r) => n + (r.totalWords ?? 0), 0);
    expect(topLevel).toBe(112);
  });
  it('indents by depth and names where a row sits', () => {
    const by = (t: string) => m.rows.find((r) => r.title === t)!;
    expect([by('Act One').depth, by('Arrival').depth, by('Dusk').depth, by('Prologue').depth, by('Cold open').depth]).toEqual([0, 1, 2, 0, 1]);
    expect(by('Dusk').where).toBe('Act One › Arrival');
    expect(by('Cold open').where).toBe('Prologue');
    expect(by('Arrival').where).toBe('Act One');
    expect(by('Prologue').where).toBe('');
  });
  it('an empty project and a project with no words are told apart', () => {
    expect(buildWordsView(wordCountsFixture({ docs: [] }), DEFAULT_WORDS_FILTERS, 'order').empty).toBe(true);
    const zero = buildWordsView(wordCountsFixture({ docs: FIXTURE_DOCS.map((d) => ({ ...d, own: 0 })) }), DEFAULT_WORDS_FILTERS, 'order');
    expect(zero.empty).toBe(false);
    expect(zero.noWordsYet).toBe(true);
    expect(m.noWordsYet).toBe(false);
  });
});

describe('filters', () => {
  const view = wordCountsFixture();
  const run = (f: Partial<typeof DEFAULT_WORDS_FILTERS>, sort: 'order' | 'wordsDesc' | 'wordsAsc' = 'order') => buildWordsView(view, { ...DEFAULT_WORDS_FILTERS, ...f }, sort);
  it('by act keeps that act, its chapters and its scenes', () => {
    expect(titles(run({ act: FIX.act1 }))).toEqual(['Act One', 'Arrival', 'Dusk', 'Gate']);
  });
  it('"no act" keeps chapters outside any act and their scenes, and no act row', () => {
    expect(titles(run({ act: 'none' }))).toEqual(['Prologue', 'Cold open']);
  });
  it('by kind drops the act rows and the other kind', () => {
    expect(titles(run({ kind: 'chapter' }))).toEqual(['Prologue', 'Arrival', 'Return']);
    expect(titles(run({ kind: 'scene' }))).toEqual(['Cold open', 'Dusk', 'Gate', 'Dawn']);
  });
  it('minimum words compares own words of a chapter or scene, and the total of an act', () => {
    expect(titles(run({ minWords: 25 }))).toEqual(['Act One', 'Dusk', 'Act Two', 'Dawn']);
    expect(titles(run({ minWords: 41 }))).toEqual(['Act One']);
    expect(titles(run({ minWords: 1000 }))).toEqual([]);
  });
  it('title search is a case-insensitive part of the title and also finds acts', () => {
    expect(titles(run({ search: 'DU' }))).toEqual(['Dusk']);
    expect(titles(run({ search: 'act t' }))).toEqual(['Act Two']);
    expect(titles(run({ search: '  ' }))).toHaveLength(9);
  });
  it('filters combine, and the shown own-words total is only the rows shown while the project total stays whole', () => {
    const m = run({ kind: 'scene', minWords: 20 });
    expect(titles(m)).toEqual(['Dusk', 'Gate', 'Dawn']);
    expect(m.filtered).toBe(true);
    expect(m.totals.shownOwnWords).toBe(90);
    expect(m.totals.projectWords).toBe(112);
    expect(m.totals.rowsShown).toBe(3);
    expect(m.totals.rowsTotal).toBe(9);
  });
  it('the defaults are not "filtered"', () => { expect(run({}).filtered).toBe(false); });
});

describe('sorting', () => {
  const view = wordCountsFixture();
  it('by words drops act rows (they are totals, not text) and says so; ties keep manuscript order', () => {
    const m = buildWordsView(view, DEFAULT_WORDS_FILTERS, 'wordsDesc');
    expect(titles(m)).toEqual(['Dawn', 'Dusk', 'Gate', 'Prologue', 'Cold open', 'Arrival', 'Return']);
    expect(m.actsHidden).toBe(true);
    const asc = buildWordsView(view, DEFAULT_WORDS_FILTERS, 'wordsAsc');
    expect(titles(asc)).toEqual(['Return', 'Arrival', 'Cold open', 'Prologue', 'Gate', 'Dusk', 'Dawn']);
  });
  it('manuscript order is the default and shows acts', () => {
    const m = buildWordsView(view, DEFAULT_WORDS_FILTERS, 'order');
    expect(m.actsHidden).toBe(false);
    expect(m.rows.filter((r) => r.kind === 'act')).toHaveLength(2);
  });
  it('a project without acts never says acts are hidden', () => {
    expect(buildWordsView(wordCountsFixture({ noActs: true }), DEFAULT_WORDS_FILTERS, 'wordsDesc').actsHidden).toBe(false);
  });
});

describe('freshness mapping: stale numbers are never shown as fresh', () => {
  it('every row is fresh when everything is', () => {
    const m = buildWordsView(wordCountsFixture(), DEFAULT_WORDS_FILTERS, 'order');
    expect(m.rows.every((r) => r.freshness.state === 'fresh')).toBe(true);
    expect(m.totals.staleRows).toBe(0);
  });
  it('a stale scene is stale itself and makes its chapter and act "something inside is out of date"; others stay fresh', () => {
    const f = rowFreshness(wordCountsFixture({ stale: { [FIX.dusk]: 'revision' } }));
    expect(f.get(FIX.dusk)).toMatchObject({ state: 'stale', reason: 'revision' });
    expect(f.get(FIX.arrival)).toMatchObject({ state: 'stale', reason: 'below' });
    expect(f.get(FIX.act1)).toMatchObject({ state: 'stale', reason: 'below' });
    expect(f.get(FIX.gate)).toMatchObject({ state: 'fresh' });
    expect(f.get(FIX.act2)).toMatchObject({ state: 'fresh' });
    expect(f.get(FIX.prologue)).toMatchObject({ state: 'fresh' });
  });
  it('a stale chapter text does not make its scenes stale, but does make its act stale', () => {
    const f = rowFreshness(wordCountsFixture({ stale: { [FIX.arrival]: 'missing' } }));
    expect(f.get(FIX.arrival)).toMatchObject({ state: 'stale', reason: 'missing' });
    expect(f.get(FIX.dusk)).toMatchObject({ state: 'fresh' });
    expect(f.get(FIX.act1)).toMatchObject({ state: 'stale', reason: 'below' });
  });
  it('a document with no freshness entry is not trusted', () => {
    const v = wordCountsFixture();
    v.documents = v.documents.filter((d) => d.id !== FIX.gate);
    expect(rowFreshness(v).get(FIX.gate)).toMatchObject({ state: 'stale', reason: 'missing' });
  });
  it('while a recount runs the stale rows say so and keep their old numbers', () => {
    const v = wordCountsFixture({ stale: { [FIX.dusk]: 'revision' }, state: 'rebuilding' });
    const m = buildWordsView(v, DEFAULT_WORDS_FILTERS, 'order');
    const dusk = m.rows.find((r) => r.id === FIX.dusk)!;
    expect(dusk.ownWords).toBe(30);
    expect(dusk.freshness).toMatchObject({ state: 'stale', recounting: true });
    expect(freshnessLabel(dusk.freshness)).toBe('Changed since it was counted (recounting)');
    expect(m.rows.find((r) => r.id === FIX.gate)!.freshness.recounting).toBe(false);
  });
  it('labels every reason in plain words and counts the stale rows', () => {
    const m = buildWordsView(wordCountsFixture({ stale: { [FIX.gate]: 'rules', [FIX.dawn]: 'missing' } }), DEFAULT_WORDS_FILTERS, 'order');
    expect(freshnessLabel(m.rows.find((r) => r.id === FIX.gate)!.freshness)).toBe('Counted under older rules');
    expect(freshnessLabel(m.rows.find((r) => r.id === FIX.dawn)!.freshness)).toBe('Not counted yet');
    expect(freshnessLabel({ state: 'fresh', reason: null, recounting: false })).toBe('Up to date');
    // gate, dawn, and above them arrival + act one + return + act two
    expect(m.totals.staleRows).toBe(6);
  });
  it('names the most common reason', () => {
    expect(wordsStaleWhy(wordCountsFixture())).toBeNull();
    expect(wordsStaleWhy(wordCountsFixture({ stale: { [FIX.gate]: 'revision', [FIX.dusk]: 'revision', [FIX.dawn]: 'rules' } }))).toBe('a document changed after it was counted');
  });
});

describe('chart data equals the table data', () => {
  const view = wordCountsFixture({ stale: { [FIX.gate]: 'revision' } });
  for (const sort of ['order', 'wordsDesc', 'wordsAsc'] as const) {
    it(`one bar per chapter and scene row, same order and numbers (sort ${sort})`, () => {
      const m = buildWordsView(view, { ...DEFAULT_WORDS_FILTERS, minWords: 6 }, sort);
      const textRows = m.rows.filter((r) => r.kind !== 'act');
      expect(m.chart.bars.map((b) => b.id)).toEqual(textRows.map((r) => r.id));
      expect(m.chart.bars.map((b) => b.total)).toEqual(textRows.map((r) => r.ownWords));
      expect(m.chart.bars.map((b) => b.label)).toEqual(textRows.map((r) => r.title));
      expect(m.chart.bars.map((b) => b.stale)).toEqual(textRows.map((r) => r.freshness.state === 'stale'));
      for (const b of m.chart.bars) expect(b.segments.reduce((n, s) => n + s.value, 0)).toBe(b.total);
    });
  }
  it('the bars add up to the shown own words (so the chart cannot double count)', () => {
    const m = buildWordsView(view, DEFAULT_WORDS_FILTERS, 'order');
    expect(m.chart.bars.reduce((n, b) => n + b.total, 0)).toBe(m.totals.shownOwnWords);
  });
  it('a long list is cut at the bar limit and says so; the table keeps every row', () => {
    const docs = Array.from({ length: 70 }, (_, i) => ({ id: `d0000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`, kind: 'chapter' as const, parentId: null, orderKey: String(i), title: `Chapter ${i}`, own: i }));
    const m = buildWordsView(wordCountsFixture({ docs, noActs: true }), DEFAULT_WORDS_FILTERS, 'order');
    expect(m.rows).toHaveLength(70);
    expect(m.chart.bars).toHaveLength(MAX_CHART_BARS);
    expect(m.chart.truncated).toBe(true);
    expect(m.chart.totalRows).toBe(70);
    expect(chartText('Own words', 'words', m.chart, false)).toMatch(/first 40 of 70 rows; the table lists all of them/);
  });
  it('the text alternative names every bar, its number and what is out of date', () => {
    const m = buildWordsView(view, DEFAULT_WORDS_FILTERS, 'order');
    const text = chartText('Own words per chapter and scene', 'words', m.chart, true);
    expect(text).toContain('Dusk: 30 words');
    expect(text).toContain('Gate: 20 words, out of date');
    expect(text).toContain('Return: 0 words');
    expect(text).toContain('some numbers out of date');
    expect(text).toContain('The same numbers are in the table.');
    expect(chartText('x', 'words', limitBars([]), false)).toBe('x: no bars to draw.');
  });
});

describe('saved filters are untrusted', () => {
  it('fall back to the defaults for anything unusable', () => {
    expect(sanitizeWordsFilters(null)).toEqual(DEFAULT_WORDS_FILTERS);
    expect(sanitizeWordsFilters({ act: 5, kind: 'nonsense', minWords: -3, search: 9 })).toEqual(DEFAULT_WORDS_FILTERS);
    expect(sanitizeWordsFilters({ act: FIX.act1, kind: 'scene', minWords: 12.9, search: 'x' })).toEqual({ act: FIX.act1, kind: 'scene', minWords: 12, search: 'x' });
    expect(sanitizeWordsSort('wordsDesc')).toBe('wordsDesc');
    expect(sanitizeWordsSort('drop table')).toBe('order');
  });
});
