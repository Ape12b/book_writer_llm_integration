// The classification rules of import staging (NF-07). Everything here is a pure function of the file's path and, for
// Markdown, its front matter. There is no content guessing and no model: the same input always gives the same proposal, and
// every proposal carries the rule that produced it. Anything these rules do not recognise becomes a brainstorming note with
// `confidence: 'low'` for the user to review; nothing is dropped. The rules are documented in docs/DATA_CONTRACTS.md.
import type { LoreType, StagingConfidence, StagingReason } from '@nocturne/domain';

/** What a rule decided before the structure pass chooses chapter or scene. `manuscript` becomes chapter/scene later. */
export interface Classification {
  kind: 'manuscript' | 'lore' | 'note';
  loreType: LoreType | null;
  confidence: StagingConfidence;
  reason: StagingReason;
}

/** Lower case, separators to spaces, leading ordering number removed ("02_Magic-System" -> "magic system"). */
export function normalizeName(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[_\-.]+/g, ' ').replace(/^\s*\d+\s*/, '').replace(/\s+/g, ' ').trim();
}

type FolderKind = { kind: 'manuscript' } | { kind: 'note' } | { kind: 'lore'; loreType: LoreType | null };

const keywordTable: [FolderKind, readonly string[]][] = [
  [{ kind: 'lore', loreType: 'character' }, ['characters', 'character', 'cast', 'people', 'personae']],
  [{ kind: 'lore', loreType: 'place' }, ['places', 'place', 'locations', 'location', 'settings', 'geography']],
  [{ kind: 'lore', loreType: 'organization' }, ['organizations', 'organisations', 'organization', 'organisation', 'factions', 'faction', 'guilds', 'orders']],
  [{ kind: 'lore', loreType: 'object' }, ['items', 'objects', 'artifacts', 'artefacts', 'props']],
  [{ kind: 'lore', loreType: 'event' }, ['events', 'timeline', 'history']],
  [{ kind: 'lore', loreType: 'concept' }, ['concepts', 'magic', 'magic system', 'rules', 'religion']],
  [{ kind: 'lore', loreType: null }, ['lore', 'worldbuilding', 'world building', 'world', 'codex', 'wiki', 'glossary', 'bible', 'story bible', 'encyclopedia', 'encyclopaedia']],
  [{ kind: 'note' }, ['notes', 'ideas', 'brainstorm', 'brainstorming', 'research', 'scratch', 'inbox', 'misc', 'todo']],
  [{ kind: 'manuscript' }, ['manuscript', 'chapters', 'scenes', 'draft', 'first draft', 'novel']]
];
const FOLDER_KEYWORDS = new Map<string, FolderKind>();
for (const [k, words] of keywordTable) for (const w of words) FOLDER_KEYWORDS.set(w, k);

/** Folder names that group chapters but are never a chapter themselves ("Manuscript", "Act 1", "Part Two"). */
const CONTAINER_PATTERN = /^(act|part|book|volume|section)\b/;
export function isContainerFolderName(name: string): boolean {
  const n = normalizeName(name);
  return FOLDER_KEYWORDS.get(n)?.kind === 'manuscript' || CONTAINER_PATTERN.test(n);
}

const MANUSCRIPT_FILE = /^(chapter|ch|scene|prologue|epilogue)\b/;
const NOTE_FILE = /^(notes?|ideas?|brainstorm\w*|todo|scratch|research|outline)\b/;

/** The values a Markdown front matter `type`, `kind` or `category` key may have. */
const FRONT_MATTER_VALUES = new Map<string, FolderKind>([
  ['chapter', { kind: 'manuscript' }], ['scene', { kind: 'manuscript' }], ['manuscript', { kind: 'manuscript' }],
  ['note', { kind: 'note' }], ['notes', { kind: 'note' }], ['idea', { kind: 'note' }], ['brainstorm', { kind: 'note' }],
  ['lore', { kind: 'lore', loreType: null }],
  ['character', { kind: 'lore', loreType: 'character' }],
  ['place', { kind: 'lore', loreType: 'place' }], ['location', { kind: 'lore', loreType: 'place' }],
  ['organization', { kind: 'lore', loreType: 'organization' }], ['organisation', { kind: 'lore', loreType: 'organization' }], ['faction', { kind: 'lore', loreType: 'organization' }],
  ['object', { kind: 'lore', loreType: 'object' }], ['item', { kind: 'lore', loreType: 'object' }],
  ['event', { kind: 'lore', loreType: 'event' }],
  ['concept', { kind: 'lore', loreType: 'concept' }]
]);

/** Recognised front matter value, or null. */
export function frontMatterKind(value: string): FolderKind | null {
  return FRONT_MATTER_VALUES.get(normalizeName(value)) ?? null;
}

export const FRONT_MATTER_KEYS = ['type', 'kind', 'category'] as const;

export interface ClassifyInput {
  /** Folder names from the chosen root down to the file's own folder (the root itself is not included). */
  folders: readonly string[];
  /** File name without extension. */
  stem: string;
  /** Value of a front matter type/kind/category key, when there is one. */
  frontMatterValue?: string | null;
}

const fromKind = (k: FolderKind, confidence: StagingConfidence, reason: StagingReason): Classification =>
  ({ kind: k.kind, loreType: k.kind === 'lore' ? k.loreType : null, confidence, reason });

const loreLabel = (t: LoreType | null): string => (t ? `${t} entry` : 'lore entry');
const kindLabel = (k: FolderKind): string => (k.kind === 'manuscript' ? 'manuscript text' : k.kind === 'note' ? 'a brainstorming note' : `a ${loreLabel(k.loreType)}`);

/**
 * Rules, in this order; the first that applies decides:
 * 1. front matter (Markdown only): a recognised `type`, `kind` or `category` value. Explicit author metadata, high confidence.
 * 2. folder keyword: the nearest enclosing folder (searching outward) whose name is in the keyword table. High confidence.
 * 3. file name pattern: starts with chapter/ch/scene/prologue/epilogue (manuscript) or notes/idea/brainstorm/todo/scratch/
 *    research/outline (note). Medium confidence.
 * 4. otherwise: a brainstorming note, low confidence ("no signal found"), listed for the user to review.
 */
export function classifyFile(input: ClassifyInput): Classification {
  if (input.frontMatterValue) {
    const k = frontMatterKind(input.frontMatterValue);
    if (k) return fromKind(k, 'high', { rule: 'classify.front_matter', text: `The file's front matter says type "${input.frontMatterValue.slice(0, 40)}", so it is proposed as ${kindLabel(k)}.` });
  }
  for (let i = input.folders.length - 1; i >= 0; i--) {
    const name = input.folders[i]!;
    const k = FOLDER_KEYWORDS.get(normalizeName(name));
    if (k) return fromKind(k, 'high', { rule: 'classify.folder_keyword', text: `It is inside a folder named "${name.slice(0, 60)}", which is proposed as ${kindLabel(k)}.` });
  }
  const stem = normalizeName(input.stem);
  if (MANUSCRIPT_FILE.test(stem)) {
    return { kind: 'manuscript', loreType: null, confidence: 'medium', reason: { rule: 'classify.filename_pattern', text: `The file name "${input.stem.slice(0, 60)}" starts like a chapter or scene, so it is proposed as manuscript text.` } };
  }
  if (NOTE_FILE.test(stem)) {
    return { kind: 'note', loreType: null, confidence: 'medium', reason: { rule: 'classify.filename_pattern', text: `The file name "${input.stem.slice(0, 60)}" starts like a note or idea, so it is proposed as a brainstorming note.` } };
  }
  return { kind: 'note', loreType: null, confidence: 'low', reason: { rule: 'classify.fallback_note', text: 'No front matter, folder name or file name pointed to manuscript or lore, so it is kept as a brainstorming note for you to review.' } };
}

export const SINGLE_DOCX_CLASSIFICATION: Classification = {
  kind: 'manuscript', loreType: null, confidence: 'medium',
  reason: { rule: 'classify.single_docx', text: 'You chose one Word document, so it is proposed as manuscript text split at its top-level headings.' }
};

/** "03_The Storm" -> "The Storm": display title from a file or folder name (leading ordering number and underscores dropped). */
export function titleFromName(name: string): string {
  const spaced = name.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const noNumber = spaced.replace(/^\d{1,4}[\s.\-]+(?=\S)/, '').trim();
  return noNumber || spaced || 'Untitled';
}
