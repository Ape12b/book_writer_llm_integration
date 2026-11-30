// Writing Hall outline drag and keyboard reorder (NF-08, refinement task 9): the PURE part.
//
// This file holds no ordering logic. The one order is `orderManuscript` (packages/domain/src/acts.ts) and the one place that changes it is
// the storage commands `act:reorder` and `document:move` (see docs/DATA_CONTRACTS.md "Acts and the one manuscript-level order"). Here a
// drop target (a row and before/after/into) is turned into ONE of those two commands with the arguments they already define, or is refused
// with a sentence the user can read. A command's `index` is always the final position among the new siblings WITHOUT the moved item, so the
// mapping only has to remove the moved item from a list and find the neighbour.
import { orderManuscript, type ActRecord, type OutlineItem } from '@nocturne/domain';

export type NodeKind = 'act' | 'chapter' | 'scene';
export type Place = 'before' | 'after' | 'into';

export interface OutlineNode {
  kind: NodeKind;
  title: string;
  /** Chapters: the live act they are in. Scenes and acts: null. */
  actId: string | null;
  /** Scenes: their chapter. */
  parentId: string | null;
  /** Acts only: the revision a command must quote. */
  revision: number;
}

export interface OutlineModel {
  /** The one top-level sequence: acts and chapters in no act. */
  top: { type: 'act' | 'chapter'; id: string }[];
  actChapters: Map<string, string[]>;
  chapterScenes: Map<string, string[]>;
  nodes: Map<string, OutlineNode>;
}

/** Where a drop lands: a position in one list. `index` is the position among that list's items without the moved item. */
export type Slot =
  | { kind: 'top'; index: number }
  | { kind: 'act'; actId: string; index: number }
  | { kind: 'chapter'; chapterId: string; index: number };

/** What the pointer (or the keyboard) points at. `after` on an act means after the act and all its chapters. */
export interface DropTarget { id: string; place: Place }

export type Resolved = { ok: true; slot: Slot } | { ok: false; reason: string };

export type DropPlan =
  | { ok: true; noop: boolean; command: 'act:reorder'; args: { id: string; expectedRevision: number; index: number }; slot: Slot }
  | { ok: true; noop: boolean; command: 'document:move'; args: { id: string; parentId: string | null; index: number; actId?: string | null }; slot: Slot }
  | { ok: false; reason: string };

export function buildModel(outline: readonly OutlineItem[], acts: readonly ActRecord[]): OutlineModel {
  const m: OutlineModel = { top: [], actChapters: new Map(), chapterScenes: new Map(), nodes: new Map() };
  for (const e of orderManuscript(outline, acts)) {
    if (e.type === 'act') {
      m.top.push({ type: 'act', id: e.act.id });
      m.actChapters.set(e.act.id, []);
      m.nodes.set(e.act.id, { kind: 'act', title: e.act.title, actId: null, parentId: null, revision: e.act.revision });
    } else if (e.doc.kind === 'chapter') {
      if (e.act === null) m.top.push({ type: 'chapter', id: e.doc.id });
      else m.actChapters.get(e.act.id)?.push(e.doc.id);
      m.chapterScenes.set(e.doc.id, []);
      m.nodes.set(e.doc.id, { kind: 'chapter', title: e.doc.title, actId: e.act?.id ?? null, parentId: null, revision: e.doc.revision });
    } else {
      m.chapterScenes.get(e.doc.parentId ?? '')?.push(e.doc.id);
      m.nodes.set(e.doc.id, { kind: 'scene', title: e.doc.title, actId: null, parentId: e.doc.parentId, revision: e.doc.revision });
    }
  }
  return m;
}

const without = (ids: readonly string[], id: string): string[] => ids.filter((x) => x !== id);
const topIds = (m: OutlineModel): string[] => m.top.map((t) => t.id);

/** The slot an item occupies now. Dropping there changes nothing. */
export function currentSlot(m: OutlineModel, id: string): Slot | null {
  const n = m.nodes.get(id);
  if (!n) return null;
  if (n.kind === 'act' || (n.kind === 'chapter' && n.actId === null)) return { kind: 'top', index: topIds(m).indexOf(id) };
  if (n.kind === 'chapter') return { kind: 'act', actId: n.actId!, index: (m.actChapters.get(n.actId!) ?? []).indexOf(id) };
  return { kind: 'chapter', chapterId: n.parentId!, index: (m.chapterScenes.get(n.parentId!) ?? []).indexOf(id) };
}

export const sameSlot = (a: Slot | null, b: Slot | null): boolean =>
  !!a && !!b && a.kind === b.kind && a.index === b.index
  && (a.kind === 'top' || (a.kind === 'act' && b.kind === 'act' && a.actId === b.actId) || (a.kind === 'chapter' && b.kind === 'chapter' && a.chapterId === b.chapterId));

const refuse = (reason: string): Resolved => ({ ok: false, reason });
const near = (list: string[], at: string, place: Place): number => list.indexOf(at) + (place === 'before' ? 0 : 1);

/** Turns a drop target into a slot, or says why the drop is not allowed. */
export function resolveTarget(m: OutlineModel, dragId: string, t: DropTarget): Resolved {
  const d = m.nodes.get(dragId);
  const tn = m.nodes.get(t.id);
  if (!d || !tn) return refuse('That item is no longer in the outline. The outline will reload.');
  if (t.id === dragId) return { ok: true, slot: currentSlot(m, dragId)! };
  // Dropping an item into its own subtree.
  if (d.kind === 'act' && ((tn.kind === 'chapter' && tn.actId === dragId) || (tn.kind === 'scene' && m.nodes.get(tn.parentId!)?.actId === dragId))) {
    return refuse('An act cannot be dropped inside itself.');
  }
  if (d.kind === 'chapter' && tn.kind === 'scene' && tn.parentId === dragId) return refuse('A chapter cannot be dropped inside its own scene.');

  if (d.kind === 'scene') {
    if (tn.kind === 'act') return refuse('A scene cannot be placed at the top level or in an act. Drop it on a chapter.');
    if (tn.kind === 'chapter') {
      if (t.place !== 'into') return refuse('A scene must stay inside a chapter. Drop it on the middle of a chapter, or between its scenes.');
      return { ok: true, slot: { kind: 'chapter', chapterId: t.id, index: without(m.chapterScenes.get(t.id) ?? [], dragId).length } };
    }
    const list = without(m.chapterScenes.get(tn.parentId!) ?? [], dragId);
    return { ok: true, slot: { kind: 'chapter', chapterId: tn.parentId!, index: near(list, t.id, t.place === 'before' ? 'before' : 'after') } };
  }

  // The moved item is an act or a chapter.
  const what = d.kind === 'act' ? 'An act' : 'A chapter';
  if (tn.kind === 'scene') return refuse(`${what} cannot go among scenes. Drop it before or after a chapter${d.kind === 'act' ? ' or act' : ''}.`);
  if (tn.kind === 'act') {
    if (t.place === 'into') {
      if (d.kind === 'act') return refuse('An act cannot go inside another act. Drop it before or after an act or a chapter outside acts.');
      return { ok: true, slot: { kind: 'act', actId: t.id, index: without(m.actChapters.get(t.id) ?? [], dragId).length } };
    }
    return { ok: true, slot: { kind: 'top', index: near(without(topIds(m), dragId), t.id, t.place) } };
  }
  // The target is a chapter.
  if (t.place === 'into') return refuse(`${what} cannot go inside a chapter. Drop it before or after the chapter.`);
  if (tn.actId === null) return { ok: true, slot: { kind: 'top', index: near(without(topIds(m), dragId), t.id, t.place) } };
  if (d.kind === 'act') return refuse('An act cannot go inside another act. Drop it before or after an act or a chapter outside acts.');
  return { ok: true, slot: { kind: 'act', actId: tn.actId, index: near(without(m.actChapters.get(tn.actId) ?? [], dragId), t.id, t.place) } };
}

/** The one existing command a slot maps to. Dropping into the item's own slot is a no-op that sends nothing. */
export function planSlot(m: OutlineModel, dragId: string, slot: Slot): DropPlan {
  const d = m.nodes.get(dragId);
  if (!d) return { ok: false, reason: 'That item is no longer in the outline. The outline will reload.' };
  const noop = sameSlot(slot, currentSlot(m, dragId));
  if (d.kind === 'act') {
    if (slot.kind !== 'top') return { ok: false, reason: 'An act can only go among acts and chapters outside acts.' };
    return { ok: true, noop, command: 'act:reorder', args: { id: dragId, expectedRevision: d.revision, index: slot.index }, slot };
  }
  if (d.kind === 'chapter') {
    if (slot.kind === 'chapter') return { ok: false, reason: 'A chapter cannot go inside a chapter.' };
    // A top slot takes the chapter out of its act (actId null); an act slot names the act. `index` is the slot among the new siblings without the chapter.
    return { ok: true, noop, command: 'document:move', args: { id: dragId, parentId: null, index: slot.index, actId: slot.kind === 'top' ? null : slot.actId }, slot };
  }
  if (slot.kind !== 'chapter') return { ok: false, reason: 'A scene must stay inside a chapter.' };
  return { ok: true, noop, command: 'document:move', args: { id: dragId, parentId: slot.chapterId, index: slot.index }, slot };
}

export function planDrop(m: OutlineModel, dragId: string, t: DropTarget): DropPlan {
  const r = resolveTarget(m, dragId, t);
  return r.ok ? planSlot(m, dragId, r.slot) : r;
}

/** Every slot the keyboard can reach, in the order they appear on screen. The first match of `currentSlot` is where the item is now. */
export function slotsFor(m: OutlineModel, dragId: string): Slot[] {
  const d = m.nodes.get(dragId);
  if (!d) return [];
  const out: Slot[] = [];
  if (d.kind === 'scene') {
    for (const t of m.top) {
      const chapters = t.type === 'act' ? m.actChapters.get(t.id) ?? [] : [t.id];
      for (const c of chapters) for (let i = 0; i <= without(m.chapterScenes.get(c) ?? [], dragId).length; i++) out.push({ kind: 'chapter', chapterId: c, index: i });
    }
    return out;
  }
  const L = without(topIds(m), dragId);
  for (let i = 0; i <= L.length; i++) {
    out.push({ kind: 'top', index: i });
    const next = L[i] !== undefined ? m.nodes.get(L[i]!) : undefined;
    if (d.kind === 'chapter' && next?.kind === 'act') {
      for (let k = 0; k <= without(m.actChapters.get(L[i]!) ?? [], dragId).length; k++) out.push({ kind: 'act', actId: L[i]!, index: k });
    }
  }
  return out;
}

/** Where to draw the drop indicator for a slot (the same targets the pointer produces). */
export function slotAnchor(m: OutlineModel, dragId: string, slot: Slot): DropTarget {
  const list = slot.kind === 'top' ? without(topIds(m), dragId)
    : slot.kind === 'act' ? without(m.actChapters.get(slot.actId) ?? [], dragId)
      : without(m.chapterScenes.get(slot.chapterId) ?? [], dragId);
  if (slot.index < list.length) return { id: list[slot.index]!, place: 'before' };
  if (list.length > 0) return { id: list[list.length - 1]!, place: 'after' };
  return { id: slot.kind === 'act' ? slot.actId : slot.kind === 'chapter' ? slot.chapterId : dragId, place: slot.kind === 'top' ? 'before' : 'into' };
}

/** A sentence for the live region: the item, where it would be, and its place in the list. Example: "Interlude, after Act I, slot 3 of 5". */
export function describeSlot(m: OutlineModel, dragId: string, slot: Slot): string {
  const title = m.nodes.get(dragId)?.title ?? 'Item';
  const titleOf = (id: string | undefined) => (id ? m.nodes.get(id)?.title ?? '' : '');
  if (slot.kind === 'top') {
    const L = without(topIds(m), dragId);
    return `${title}, ${slot.index === 0 ? 'at the start of the book' : `after ${titleOf(L[slot.index - 1])}`}, slot ${slot.index + 1} of ${L.length + 1}`;
  }
  if (slot.kind === 'act') {
    const C = without(m.actChapters.get(slot.actId) ?? [], dragId);
    return `${title}, in ${titleOf(slot.actId)}, ${slot.index === 0 ? 'at the start of the act' : `after ${titleOf(C[slot.index - 1])}`}, chapter ${slot.index + 1} of ${C.length + 1}`;
  }
  const S = without(m.chapterScenes.get(slot.chapterId) ?? [], dragId);
  return `${title}, in ${titleOf(slot.chapterId)}, ${slot.index === 0 ? 'at the start of the chapter' : `after ${titleOf(S[slot.index - 1])}`}, scene ${slot.index + 1} of ${S.length + 1}`;
}

/** The same sentence for where an item is now (used after a move, from the reloaded outline). */
export function describeNow(m: OutlineModel, id: string): string {
  const s = currentSlot(m, id);
  return s ? describeSlot(m, id, s) : '';
}
