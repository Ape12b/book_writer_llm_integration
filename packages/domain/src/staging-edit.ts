// Pure helpers for correcting a staging plan (NF-07, refinement task 7): reclassify, re-nest, rename, exclude/include and the
// duplicate decisions. The preview UI uses them on its working copy; the main process uses `mergeStagingEdits` to apply the
// renderer's changes to the plan it holds. Ids never change, and nothing here can change a path, hash or format.
import { AppError } from './errors';
import { LORE_TYPES, type LoreType } from './lore';
import {
  STAGING_TARGETS, type StagingDuplicateResolution, type StagingEdit, type StagingItem, type StagingSceneResolution, type StagingTarget
} from './staging';

const MAX_EDIT_TITLE = 2000;

const byPosition = (a: StagingItem, b: StagingItem): number => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface StagingTreeRow {
  item: StagingItem;
  /** 1 for top-level items (the value of aria-level). */
  level: number;
  hasChildren: boolean;
}

/** Depth-first order: a parent, then its children by position. Items in a cycle (an invalid plan) are listed last at level 1. */
export function stagingTree(items: readonly StagingItem[]): StagingTreeRow[] {
  const ids = new Set(items.map((i) => i.id));
  const kids = new Map<string | null, StagingItem[]>();
  for (const i of items) {
    const key = i.parentId !== null && ids.has(i.parentId) && i.parentId !== i.id ? i.parentId : null;
    const list = kids.get(key) ?? [];
    list.push(i);
    kids.set(key, list);
  }
  for (const list of kids.values()) list.sort(byPosition);
  const out: StagingTreeRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, level: number): void => {
    for (const item of kids.get(parent) ?? []) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ item, level, hasChildren: (kids.get(item.id) ?? []).length > 0 });
      walk(item.id, level + 1);
    }
  };
  walk(null, 1);
  for (const i of items) if (!seen.has(i.id)) { seen.add(i.id); out.push({ item: i, level: 1, hasChildren: false }); }
  return out;
}

/** The items in the order apply creates them: parents before children, siblings by position. */
export const orderedStagingItems = (items: readonly StagingItem[]): StagingItem[] => stagingTree(items).map((r) => r.item);

export function descendantIds(items: readonly StagingItem[], id: string): Set<string> {
  const kids = new Map<string, string[]>();
  for (const i of items) if (i.parentId !== null) (kids.get(i.parentId) ?? kids.set(i.parentId, []).get(i.parentId)!).push(i.id);
  const out = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    for (const k of kids.get(stack.pop()!) ?? []) if (k !== id && !out.has(k)) { out.add(k); stack.push(k); }
  }
  return out;
}
// ---- The wire form of a correction -----------------------------------------------------------------------------------------

export const toStagingEdit = (i: StagingItem): StagingEdit => ({
  id: i.id, target: i.target, parentId: i.parentId, position: i.position, title: i.title, loreType: i.loreType,
  duplicateResolution: i.duplicateResolution, sceneResolution: i.sceneResolution
});

const same = (a: StagingEdit, b: StagingEdit): boolean =>
  a.target === b.target && a.parentId === b.parentId && a.position === b.position && a.title === b.title && a.loreType === b.loreType
  && a.duplicateResolution === b.duplicateResolution && a.sceneResolution === b.sceneResolution;

/** The items of `current` that differ from `original` in a field the user may change. Empty when nothing was corrected. */
export function diffStagingEdits(original: readonly StagingItem[], current: readonly StagingItem[]): StagingEdit[] {
  const before = new Map(original.map((i) => [i.id, toStagingEdit(i)]));
  const out: StagingEdit[] = [];
  for (const c of current) {
    const e = toStagingEdit(c);
    const o = before.get(c.id);
    if (!o || !same(o, e)) out.push(e);
  }
  return out;
}

const isRes = (v: unknown): v is StagingDuplicateResolution => v === 'skip' || v === 'keep';

/**
 * Applies untrusted edits from the renderer to the plan's own items and returns new items. Only the editable fields are taken;
 * an unknown id, a repeated id or a wrongly typed field is refused. Whether the result is a sensible plan is decided by
 * `validateStagingPlan`, which the caller runs next.
 */
export function mergeStagingEdits(original: readonly StagingItem[], edits: unknown): StagingItem[] {
  if (!Array.isArray(edits) || edits.length > original.length) throw new AppError('VALIDATION', 'The corrections are not valid. Build the preview again.');
  const byId = new Map(original.map((i) => [i.id, i]));
  const patch = new Map<string, StagingEdit>();
  for (const raw of edits as unknown[]) {
    const e = raw as Partial<Record<keyof StagingEdit, unknown>> | null;
    const bad = (why: string): AppError => new AppError('VALIDATION', `A correction was refused (${why}). Build the preview again.`);
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !byId.has(e.id)) throw bad('unknown item');
    if (patch.has(e.id)) throw bad('repeated item');
    if (typeof e.target !== 'string' || !(STAGING_TARGETS as readonly string[]).includes(e.target)) throw bad('unknown target');
    if (e.parentId !== null && typeof e.parentId !== 'string') throw bad('parent');
    if (typeof e.position !== 'number' || !Number.isInteger(e.position) || e.position < 0 || e.position > 1_000_000) throw bad('position');
    if (typeof e.title !== 'string' || e.title.length > MAX_EDIT_TITLE) throw bad('title');
    if (e.loreType !== null && !(typeof e.loreType === 'string' && (LORE_TYPES as readonly string[]).includes(e.loreType))) throw bad('lore type');
    if (e.duplicateResolution !== null && !isRes(e.duplicateResolution)) throw bad('duplicate choice');
    if (e.sceneResolution !== null && e.sceneResolution !== 'skip' && e.sceneResolution !== 'reattach') throw bad('scene choice');
    patch.set(e.id, e as StagingEdit);
  }
  return original.map((i) => {
    const e = patch.get(i.id);
    return e ? { ...i, target: e.target, parentId: e.parentId, position: e.position, title: e.title, loreType: e.loreType, duplicateResolution: e.duplicateResolution, sceneResolution: e.sceneResolution } : { ...i };
  });
}

// ---- Corrections on the working copy ----------------------------------------------------------------------------------------

const patchItem = (items: readonly StagingItem[], id: string, p: Partial<StagingItem>): StagingItem[] => items.map((i) => (i.id === id ? { ...i, ...p } : i));

/** What an item may become. A file the builder had to exclude can only stay excluded. */
export function allowedTargets(item: StagingItem, items: readonly StagingItem[]): StagingTarget[] {
  if (item.exclusion) return ['excluded'];
  if (item.kind === 'folder') return ['group', 'chapter', 'excluded'];
  if (items.some((i) => i.parentId === item.id && i.kind === 'section')) return ['group', 'excluded'];
  return ['chapter', 'scene', 'lore', 'note', 'excluded'];
}

export function reclassifyItem(items: readonly StagingItem[], id: string, target: StagingTarget, loreType?: LoreType | null): StagingItem[] {
  const item = items.find((i) => i.id === id);
  if (!item || !allowedTargets(item, items).includes(target)) throw new AppError('VALIDATION', 'That item cannot be imported as that.');
  return patchItem(items, id, { target, loreType: loreType === undefined ? item.loreType : loreType });
}

export const renameItem = (items: readonly StagingItem[], id: string, title: string): StagingItem[] => patchItem(items, id, { title });
export const setDuplicateResolution = (items: readonly StagingItem[], id: string, r: StagingDuplicateResolution | null): StagingItem[] => patchItem(items, id, { duplicateResolution: r });
export const setSceneResolution = (items: readonly StagingItem[], id: string, r: StagingSceneResolution | null): StagingItem[] => patchItem(items, id, { sceneResolution: r });

/** Sets one choice on every included item that has duplicates and no decision yet. A choice already made is kept. */
export function decideUndecidedDuplicates(items: readonly StagingItem[], r: StagingDuplicateResolution): StagingItem[] {
  return items.map((i) => (i.duplicateOf.length > 0 && i.duplicateResolution === null && i.target !== 'excluded' && i.target !== 'group' ? { ...i, duplicateResolution: r } : i));
}

/** Where an item may be moved: top level (null) is always possible; chapters and groups are listed in tree order. */
export function allowedParents(items: readonly StagingItem[], item: StagingItem): StagingTreeRow[] {
  const below = descendantIds(items, item.id);
  const insideChapter = new Set<string>();
  for (const x of items) if (x.target === 'chapter') for (const d of descendantIds(items, x.id)) insideChapter.add(d);
  const inChapter = (c: StagingItem): boolean => c.target === 'chapter' || insideChapter.has(c.id);
  return stagingTree(items).filter(({ item: c }) => {
    if (c.id === item.id || below.has(c.id) || c.exclusion) return false;
    if (c.target === 'group') return item.target !== 'chapter' || !inChapter(c);
    return c.target === 'chapter' && item.target !== 'chapter';
  });
}

function normalizePositions(items: StagingItem[]): StagingItem[] {
  const groups = new Map<string | null, StagingItem[]>();
  for (const i of items) {
    const list = groups.get(i.parentId) ?? [];
    list.push(i);
    groups.set(i.parentId, list);
  }
  const pos = new Map<string, number>();
  for (const list of groups.values()) list.sort(byPosition).forEach((i, n) => pos.set(i.id, n));
  return items.map((i) => (pos.get(i.id) === i.position ? i : { ...i, position: pos.get(i.id)! }));
}

/** Moves an item under another one (or to the top level with null), as its last child. Refuses a move into itself. */
export function moveItem(items: readonly StagingItem[], id: string, parentId: string | null): StagingItem[] {
  const item = items.find((i) => i.id === id);
  if (!item) throw new AppError('VALIDATION', 'That item no longer exists.');
  if (parentId === id || (parentId !== null && descendantIds(items, id).has(parentId))) throw new AppError('VALIDATION', 'An item cannot be moved inside itself.');
  if (parentId !== null && !items.some((i) => i.id === parentId)) throw new AppError('VALIDATION', 'The place to move to no longer exists.');
  if (item.parentId === parentId) return [...items];
  const last = items.filter((i) => i.parentId === parentId && i.id !== id).reduce((m, i) => Math.max(m, i.position), -1);
  return normalizePositions(patchItem(items, id, { parentId, position: last + 1 }));
}

/** Excludes an item and everything inside it (a chapter's scenes cannot stay without their chapter). `count` is how many items changed. */
export function excludeItem(items: readonly StagingItem[], id: string): { items: StagingItem[]; count: number } {
  const ids = descendantIds(items, id);
  ids.add(id);
  let count = 0;
  const next = items.map((i) => {
    if (!ids.has(i.id) || i.target === 'excluded') return i;
    count++;
    return { ...i, target: 'excluded' as const };
  });
  return { items: next, count };
}

/** Undoes an exclusion: the item and what is inside it go back to what the builder proposed. Items that cannot be imported stay out. */
export function includeItem(items: readonly StagingItem[], original: readonly StagingItem[], id: string): { items: StagingItem[]; count: number } {
  const ids = descendantIds(items, id);
  ids.add(id);
  const orig = new Map(original.map((i) => [i.id, i]));
  let count = 0;
  const next = items.map((i) => {
    const o = orig.get(i.id);
    if (!ids.has(i.id) || i.target !== 'excluded' || !o || o.exclusion || o.target === 'excluded') return i;
    count++;
    return { ...i, target: o.target, loreType: o.loreType };
  });
  return { items: next, count };
}
