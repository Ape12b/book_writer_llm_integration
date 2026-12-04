import type { LoreMentionEntry, LoreMentionItem } from '@nocturne/domain';

export const STAR_LIMIT = 40;
export const STAR_LABEL_Y = 39;
export interface LoreStar { entry: LoreMentionEntry; x: number; y: number; radius: number; label: boolean }
/** A bounded reading grid keeps star labels apart. Position encodes no relationship or quantity. */
export function buildStars(entries: readonly LoreMentionEntry[], limit = STAR_LIMIT): LoreStar[] {
  const visible = entries.slice(0, Math.max(0, limit));
  const max = Math.max(1, ...visible.map(entry => entry.total));
  const prominent = new Set([...visible].sort((a, b) => b.total - a.total || a.title.localeCompare(b.title)).slice(0, 8).map(entry => entry.loreId));
  const columns = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(visible.length * 1.6))));
  const span = Math.min(1036, (columns - 1) * 148);
  return visible.map((entry, index) => ({
    entry, x: (1200 - span) / 2 + (index % columns) * (span / Math.max(1, columns - 1)),
    y: 26 + Math.floor(index / columns) * 62,
    radius: entry.total === 0 ? 4 : 5 + 11 * Math.sqrt(entry.total / max),
    label: prominent.has(entry.loreId)
  }));
}

/** Each stored mention contributes once to its chapter, including mentions in scene text. */
export function chapterMentionCounts(mentions: readonly Pick<LoreMentionItem, 'id' | 'chapterId'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const mention of mentions) {
    if (seen.has(mention.id)) continue;
    seen.add(mention.id);
    counts.set(mention.chapterId, (counts.get(mention.chapterId) ?? 0) + 1);
  }
  return counts;
}

export function shortStarLabel(title: string): string { return title.length > 19 ? `${title.slice(0, 18)}…` : title; }
