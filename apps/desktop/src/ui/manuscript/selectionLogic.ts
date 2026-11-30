// Pure rules of the manuscript selection actions and the replace-all preview (NF-09, refinement task 12). No DOM, no editor, no IPC.
import { matchesQuery, MAX_SELECTION_QUOTE, MAX_MENTION_TEXT, type LoreEntry, type ReplaceItem } from '@nocturne/domain';

export const SELECTION_HINT = 'Select text inside one paragraph first.';

/** A suggested title for "Create lore from selection": the selected words on one line, cut at a word boundary. The author edits it in the dialog. */
export function titleFromQuote(quote: string, max = 80): string {
  const one = quote.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-–—]+$/, '');
}

/** Why a selection cannot start a selection action, or null when it can. */
export function selectionProblem(sel: unknown): string | null {
  if (sel === 'multi') return 'The selection spans several paragraphs. Select inside one paragraph.';
  if (!sel || typeof sel !== 'object') return SELECTION_HINT;
  const s = sel as { text?: unknown };
  if (typeof s.text !== 'string' || s.text.trim() === '') return SELECTION_HINT;
  if (s.text.length > MAX_SELECTION_QUOTE) return `The selection is longer than ${MAX_SELECTION_QUOTE.toLocaleString()} characters. Select less text.`;
  return null;
}

/** Whether the selected words may also become a mention: short enough, and nothing but plain text (no hard break or other inline element) inside. */
export function mentionableQuote(quote: string, onlyPlainText: boolean): { ok: boolean; why: string } {
  if (!onlyPlainText) return { ok: false, why: 'The selection contains a lore mention or a line break, so it cannot become one mention.' };
  if (quote.length > MAX_MENTION_TEXT) return { ok: false, why: `A mention holds at most ${MAX_MENTION_TEXT} characters.` };
  return { ok: true, why: '' };
}

/** Live lore entries matching what the author typed (title, aliases, type, tags and description), best title match first. At most `limit`. */
export function findLoreToAppend(entries: readonly LoreEntry[], query: string, limit = 50): LoreEntry[] {
  const q = query.trim().toLocaleLowerCase();
  const hits = entries.filter((e) => e.deletedAt === null && matchesQuery(q, e.title, e.aliases.join('\n'), e.tags.join('\n'), e.type, e.customType));
  const rank = (e: LoreEntry): number => (q === '' ? 0 : e.title.toLocaleLowerCase() === q ? 0 : e.title.toLocaleLowerCase().startsWith(q) ? 1 : 2);
  return hits.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })).slice(0, limit);
}

export interface ReplaceGroup { documentId: string; title: string; items: ReplaceItem[] }

/** The items of a plan grouped by document, in the order the plan lists them (manuscript order). */
export function groupByDocument(items: readonly ReplaceItem[]): ReplaceGroup[] {
  const out: ReplaceGroup[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (last && last.documentId === i.documentId) last.items.push(i);
    else out.push({ documentId: i.documentId, title: i.documentTitle, items: [i] });
  }
  return out;
}

/** The revisions the apply command must check: every document that still has an included item. */
export function documentsToCheck(items: readonly ReplaceItem[], included: ReadonlySet<string>): { documentId: string; expectedRevision: number }[] {
  const seen = new Map<string, number>();
  for (const i of items) if (included.has(i.id)) seen.set(i.documentId, i.documentRevision);
  return [...seen].map(([documentId, expectedRevision]) => ({ documentId, expectedRevision }));
}

/** "3 changes in 2 documents". */
export function countsLabel(changes: number, documents: number): string {
  return `${changes} ${changes === 1 ? 'change' : 'changes'} in ${documents} ${documents === 1 ? 'document' : 'documents'}`;
}
