import type { LoreMentionItem, LoreMentionList } from '@nocturne/domain';

/** Page the existing index completely; a partial or changing index must never become a finished heatmap. */
export async function readIndexedMentions(loadPage: (offset: number) => Promise<LoreMentionList>, current: () => boolean): Promise<{ mentions: LoreMentionItem[]; stale: boolean } | null> {
  const mentions: LoreMentionItem[] = [], ids = new Set<string>();
  let offset = 0, expected: number | null = null, stale = false;
  do {
    const page = await loadPage(offset);
    if (!current()) return null;
    if (expected !== null && page.total !== expected) throw new Error('The mention index changed while the Atlas was loading. Refresh the counts and load it again.');
    expected = page.total;
    stale ||= page.state !== 'fresh';
    for (const mention of page.mentions) {
      if (ids.has(mention.id)) throw new Error('The mention index changed while the Atlas was loading. Refresh the counts and load it again.');
      ids.add(mention.id); mentions.push(mention); stale ||= !mention.fresh;
    }
    if (offset < expected && page.mentions.length === 0) throw new Error('The full mention list could not be loaded. Try refreshing the counts.');
    offset += page.mentions.length;
  } while (offset < (expected ?? 0));
  if (mentions.length !== expected) throw new Error('The complete mention list is unavailable. Refresh the counts and try again.');
  return { mentions, stale };
}
