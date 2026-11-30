// Pure rules of the inline @ lore mention (NF-09, refinement task 11): the trigger, which suggestions are offered and in which order, and
// what a mention says about its target. No DOM, no editor, no IPC, so it is unit-tested. The mention contract itself (node shape, surface
// text, target description) lives in packages/domain/src/mentions.ts and is not redefined here.
import { LORE_TYPE_LABELS, MAX_MENTION_TEXT, describeMentionTarget, foldSurface, type LoreEntry, type LoreLookup, type MentionNodeAttrs, type MentionTargetDescription } from '@nocturne/domain';

/** Longest text after the @ that still counts as a query (a long title with spaces fits). */
export const MAX_QUERY_LENGTH = 40;
/** Suggestions shown at once. */
export const MAX_SUGGESTIONS = 8;
/** Stands for any inline atom (mention, hard break) when text before the cursor is scanned; keeps text offsets equal to ProseMirror offsets. */
export const ATOM_CHAR = '\uFFFC';

// "@" must start the block or follow a space or an opening bracket/quote/dash (so "a@b.com" never triggers). The query starts with a
// non-space character and may contain spaces ("@Keeper of").
const TRIGGER = /(?:^|[\s([{"'\u201C\u2018\u2014\u2013-])@([^\s@\uFFFC][^@\n\uFFFC]{0,39})?$/u;

export interface Trigger { /** Offset of the "@" in the text that was scanned. */ at: number; query: string }

/** Finds an open @ trigger at the end of `textBefore` (the text of the block before the cursor), or null. */
export function findTrigger(textBefore: string): Trigger | null {
  const m = TRIGGER.exec(textBefore);
  if (!m) return null;
  const query = m[1] ?? '';
  return { at: m.index + m[0].length - 1 - query.length, query };
}

export type SuggestableLore = Pick<LoreEntry, 'id' | 'title' | 'aliases' | 'type' | 'customType' | 'deletedAt'>;

export interface SuggestItem {
  /** Unique within one list (entry id plus the surface form). */
  key: string;
  loreId: string;
  /** The text that becomes the mention: the title or the alias exactly as stored on the entry. */
  surface: string;
  kind: 'title' | 'alias';
  title: string;
  typeLabel: string;
  /** Spoken and shown description of the row. */
  description: string;
}

const usable = (s: string): boolean => s.trim() !== '' && s.length <= MAX_MENTION_TEXT;

/**
 * Suggestions for `query`: live entries only, one row per title and per alias (an alias that is the same word as its own title is
 * shown once). Ranked: exact, starts with, a word starts with, contains; then titles before aliases, then alphabetical. An empty query
 * lists titles and then aliases alphabetically. Matching uses the contract folding (case, Unicode form, typographic apostrophes).
 */
export function suggestionItems(entries: readonly SuggestableLore[], query: string, limit = MAX_SUGGESTIONS): SuggestItem[] {
  const q = foldSurface(query);
  const rows: { item: SuggestItem; rank: number }[] = [];
  for (const e of entries) {
    if (e.deletedAt !== null) continue;
    const typeLabel = e.type === 'custom' && e.customType ? e.customType : LORE_TYPE_LABELS[e.type];
    const seen = new Set<string>();
    const forms: ['title' | 'alias', string][] = [['title', e.title], ...e.aliases.map((a): ['alias', string] => ['alias', a])];
    for (const [kind, surface] of forms) {
      if (!usable(surface)) continue;
      const f = foldSurface(surface);
      if (seen.has(f)) continue;
      seen.add(f);
      let rank = 0;
      if (q !== '') {
        if (f === q) rank = 0;
        else if (f.startsWith(q)) rank = 1;
        else if (f.includes(` ${q}`)) rank = 2;
        else if (f.includes(q)) rank = 3;
        else continue;
      }
      rows.push({
        rank,
        item: {
          key: `${e.id}:${kind}:${f}`, loreId: e.id, surface, kind, title: e.title, typeLabel,
          description: kind === 'title' ? `${surface}, ${typeLabel}` : `${surface}, alias of ${e.title}, ${typeLabel}`
        }
      });
    }
  }
  rows.sort((x, y) => x.rank - y.rank || (x.item.kind === y.item.kind ? 0 : x.item.kind === 'title' ? -1 : 1)
    || x.item.surface.localeCompare(y.item.surface, undefined, { sensitivity: 'base' }) || (x.item.key < y.item.key ? -1 : 1));
  return rows.slice(0, limit).map((r) => r.item);
}

/** How a mention presents itself. `unknown`: the project's lore has not been read (yet), so nothing is claimed about the target. */
export interface MentionPresentation {
  state: 'live' | 'deleted' | 'missing' | 'unknown';
  /** Short text for the tooltip (title attribute) and the accessible description. Never part of the manuscript. */
  tooltip: string;
  /** The current title when the entry exists (live or deleted). */
  canonicalTitle?: string;
  /** True when the entry exists and is live, so it can be opened. */
  openable: boolean;
  /** True when the entry exists and the written text differs from its current title. */
  writtenAsDiffers: boolean;
}

/** `lookup` is null while the lore of the project has not been read. Uses describeMentionTarget for everything it says about the target. */
export function presentMention(mention: MentionNodeAttrs, lookup: LoreLookup | null): MentionPresentation {
  if (!lookup) return { state: 'unknown', tooltip: 'Lore mention. Checking the lore entry…', openable: false, writtenAsDiffers: false };
  const d: MentionTargetDescription = describeMentionTarget(mention, lookup);
  const written = `written as “${mention.text}”`;
  if (d.state === 'missing') return { state: 'missing', tooltip: `Lore entry not found. The written text “${mention.text}” is kept.`, openable: false, writtenAsDiffers: false };
  const differs = !d.surfaceMatchesCanonical;
  if (d.state === 'deleted') {
    return { state: 'deleted', tooltip: `Lore entry deleted (in Recently deleted): ${d.canonicalTitle}${differs ? `, ${written}` : ''}. The written text is kept.`, canonicalTitle: d.canonicalTitle, openable: false, writtenAsDiffers: differs };
  }
  return { state: 'live', tooltip: `Lore entry: ${d.canonicalTitle}${differs ? ` (${written})` : ''}`, canonicalTitle: d.canonicalTitle, openable: true, writtenAsDiffers: differs };
}
