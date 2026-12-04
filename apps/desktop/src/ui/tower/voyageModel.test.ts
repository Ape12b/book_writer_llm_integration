import { describe, expect, it } from 'vitest';
import { FIX, wordCountsFixture } from './testFixtures';
import { buildVoyageModel, voyageAxis } from './voyageModel';

describe('chapter voyage presentation', () => {
  it('uses one stored total per chapter, including its scenes exactly once', () => {
    const model = buildVoyageModel(wordCountsFixture());
    expect(model.chapters.map(chapter => [chapter.id, chapter.words, chapter.sceneWords, chapter.sceneCount])).toEqual([
      [FIX.prologue, 17, 7, 1], [FIX.arrival, 55, 50, 2], [FIX.ret, 40, 40, 1]
    ]);
    expect(model.chapters.reduce((sum, chapter) => sum + chapter.words, 0)).toBe(model.projectWords);
    expect(model.chapters.reduce((sum, chapter) => sum + chapter.projectPercent, 0)).toBeCloseTo(100);
    expect(model.groups.map(group => [group.actId, group.start, group.end])).toEqual([[null, 0, 0], [FIX.act1, 1, 1], [FIX.act2, 2, 2]]);
  });
  it('keeps the manuscript order even when the received rows are shuffled', () => {
    const data = wordCountsFixture();
    data.counts.items.reverse();
    expect(buildVoyageModel(data).chapters.map(chapter => chapter.id)).toEqual([FIX.prologue, FIX.arrival, FIX.ret]);
  });
  it('marks a chapter stale when an included scene is stale', () => {
    const model = buildVoyageModel(wordCountsFixture({ stale: { [FIX.dusk]: 'revision' } }));
    expect(model.chapters.find(chapter => chapter.id === FIX.arrival)?.freshness).toMatchObject({ state: 'stale', reason: 'below' });
    expect(model.chapters.find(chapter => chapter.id === FIX.prologue)?.freshness.state).toBe('fresh');
  });
  it('handles an empty or unwritten manuscript without percentages or axis divisions by zero', () => {
    const empty = buildVoyageModel(wordCountsFixture({ docs: [], noActs: true }));
    expect(empty.chapters).toEqual([]);
    const data = wordCountsFixture({ noActs: true, docs: [{ id: FIX.prologue, kind: 'chapter', parentId: null, orderKey: '0', title: 'Start', own: 0 }] });
    expect(buildVoyageModel(data).chapters[0]?.projectPercent).toBe(0);
    expect(voyageAxis(0)).toEqual({ max: 1, ticks: [0, 1] });
  });
  it('uses bounded whole-word ticks that always contain the largest chapter', () => {
    for (const words of [1, 3, 17, 55, 999, 10_200, 1_000_000]) {
      const axis = voyageAxis(words);
      expect(axis.max).toBeGreaterThanOrEqual(words);
      expect(axis.ticks.length).toBeLessThanOrEqual(6);
      expect(axis.ticks.every(Number.isInteger)).toBe(true);
      expect(axis.ticks.at(-1)).toBe(axis.max);
    }
  });
});
