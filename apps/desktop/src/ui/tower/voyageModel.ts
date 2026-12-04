import type { WordCountsView } from '@nocturne/domain';
import { rowFreshness, type RowFreshness } from './wordsModel';

export interface VoyageChapter {
  id: string; title: string; number: number; order: number;
  actId: string | null; actTitle: string;
  words: number; ownWords: number; sceneWords: number; sceneCount: number;
  projectPercent: number; freshness: RowFreshness;
}
export interface VoyageGroup { key: string; actId: string | null; title: string; start: number; end: number }
export interface VoyageModel {
  chapters: VoyageChapter[]; groups: VoyageGroup[]; projectWords: number;
  maxWords: number; totalScenes: number; hasActs: boolean;
}

/** Presentation of stored chapter totals. Scenes are already included; never add them a second time. */
export function buildVoyageModel(view: WordCountsView): VoyageModel {
  const items = [...view.counts.items].sort((a, b) => a.order - b.order);
  const acts = new Map(items.filter(item => item.kind === 'act').map(item => [item.id, item.title]));
  const freshness = rowFreshness(view);
  const sceneCounts = new Map<string, number>();
  for (const item of items) if (item.kind === 'scene' && item.parentId) sceneCounts.set(item.parentId, (sceneCounts.get(item.parentId) ?? 0) + 1);
  const projectWords = view.counts.projectWords;
  const chapters = items.filter(item => item.kind === 'chapter').map((item, index): VoyageChapter => ({
    id: item.id, title: item.title || 'Untitled chapter', number: index + 1, order: item.order,
    actId: item.actId, actTitle: item.actId ? acts.get(item.actId) || 'Untitled act' : 'Outside an act',
    words: item.totalWords, ownWords: item.ownWords, sceneWords: item.totalWords - item.ownWords,
    sceneCount: sceneCounts.get(item.id) ?? 0,
    projectPercent: projectWords > 0 ? item.totalWords / projectWords * 100 : 0,
    freshness: freshness.get(item.id) ?? { state: 'stale', reason: 'missing', recounting: false }
  }));
  const groups: VoyageGroup[] = [];
  for (const [index, chapter] of chapters.entries()) {
    const last = groups.at(-1);
    // Keep contiguous runs. Merging separated unassigned chapters would change manuscript order.
    if (last && last.actId === chapter.actId) last.end = index;
    else groups.push({ key: `${chapter.actId ?? 'unassigned'}:${chapter.id}`, actId: chapter.actId, title: chapter.actTitle, start: index, end: index });
  }
  return { chapters, groups, projectWords, maxWords: Math.max(0, ...chapters.map(chapter => chapter.words)), totalScenes: items.filter(item => item.kind === 'scene').length, hasActs: acts.size > 0 };
}

/** Whole-word ticks, bounded to a handful of legible grid lines even for long manuscripts. */
export function voyageAxis(maxWords: number): { max: number; ticks: number[] } {
  if (maxWords <= 0) return { max: 1, ticks: [0, 1] };
  const rough = maxWords / 4;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, rough)));
  const fraction = rough / magnitude;
  const step = Math.max(1, (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude);
  const max = Math.max(step, Math.ceil(maxWords / step) * step);
  return { max, ticks: Array.from({ length: Math.round(max / step) + 1 }, (_, index) => index * step) };
}
