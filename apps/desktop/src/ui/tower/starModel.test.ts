import { describe, expect, it } from 'vitest';
import type { LoreMentionEntry, LoreMentionItem, LoreMentionList } from '@nocturne/domain';
import { buildStars, chapterMentionCounts, STAR_LIMIT } from './starModel';
import { readIndexedMentions } from './atlasModel';

const entry = (id: string, total: number): LoreMentionEntry => ({ loreId: id, title: `Entity ${id}`, type: 'character', customType: '', explicit: total, alias: 0, name: 0, derived: 0, total, scenes: 1, chapters: 1, acts: 1, ambiguous: 0 });
const mention = (id: string, chapterId = 'chapter-a', fresh = true): LoreMentionItem => ({ id, chapterId, fresh } as LoreMentionItem);
const page = (mentions: LoreMentionItem[], total: number, offset = 0): LoreMentionList => ({ projectId: 'project', loreId: 'entity', targetState: 'live', title: 'Entity', state: 'fresh', total, offset, mentions, ambiguities: [], truncated: offset + mentions.length < total });

describe('frequency star layout', () => {
  it('limits the initial view without changing the original entries or their order', () => {
    const entries = Array.from({ length: 100 }, (_, i) => entry(String(i), i));
    const stars = buildStars(entries);
    expect(stars).toHaveLength(STAR_LIMIT);
    expect(stars.map(star => star.entry.loreId)).toEqual(entries.slice(0, STAR_LIMIT).map(e => e.loreId));
    expect(entries).toHaveLength(100);
  });
  it('keeps points in separate reading cells and distinguishes zero frequency', () => {
    const stars = buildStars(Array.from({ length: 40 }, (_, i) => entry(String(i), i)));
    expect(stars[0]!.radius).toBe(4);
    expect(stars[39]!.radius).toBe(16);
    for (const a of stars) for (const b of stars) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.radius + b.radius);
    expect(stars.filter(star => star.label)).toHaveLength(8);
  });
  it('has a true empty state', () => { expect(buildStars([])).toEqual([]); });
  it('fits eighteen entities in a short chart while leaving labels clear of the next row', () => {
    const stars = buildStars(Array.from({ length: 18 }, (_, i) => entry(String(i), 18 - i)));
    expect(Math.max(...stars.map(star => star.y + 48))).toBeLessThanOrEqual(200);
    for (const star of stars) {
      const below = stars.find(other => other.x === star.x && other.y > star.y);
      if (below) expect(star.y + 43).toBeLessThan(below.y - below.radius);
    }
  });
});

describe('chapter mention aggregation', () => {
  it('counts scene and chapter mentions once in their shared chapter and avoids duplicate IDs', () => {
    const counts = chapterMentionCounts([mention('chapter-text'), mention('scene-text'), mention('scene-text'), mention('other', 'chapter-b')]);
    expect([...counts]).toEqual([['chapter-a', 2], ['chapter-b', 1]]);
  });
  it('loads every page before reporting a completed result', async () => {
    const offsets: number[] = [];
    const result = await readIndexedMentions(async offset => { offsets.push(offset); return offset === 0 ? page([mention('a'), mention('b')], 3) : page([mention('c')], 3, offset); }, () => true);
    expect(offsets).toEqual([0, 2]); expect(result?.mentions.map(m => m.id)).toEqual(['a', 'b', 'c']);
  });
  it('retains stale status instead of presenting old counts as current', async () => {
    const result = await readIndexedMentions(async () => page([mention('a', 'chapter-a', false)], 1), () => true);
    expect(result?.stale).toBe(true);
  });
  it('rejects a missing page, a changing total or duplicate IDs', async () => {
    await expect(readIndexedMentions(async () => page([], 3), () => true)).rejects.toThrow('full mention list');
    await expect(readIndexedMentions(async offset => offset === 0 ? page([mention('a')], 2) : page([mention('b')], 3, offset), () => true)).rejects.toThrow('index changed');
    await expect(readIndexedMentions(async offset => page([mention('a')], 2, offset), () => true)).rejects.toThrow('index changed');
  });
  it('cancels without returning a partial completed result', async () => {
    expect(await readIndexedMentions(async () => page([mention('a')], 2), () => false)).toBeNull();
  });
});
