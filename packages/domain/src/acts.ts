// Acts (NF-08): an optional grouping of chapters. Acts, chapters and scenes form one manuscript order. THIS FILE HOLDS THE ONE FUNCTION
// that derives that order (`orderManuscript`). The outline, the Library read preview, DOCX/EPUB export and knowledge extraction all call it,
// so they cannot disagree, and later analytics can reuse it.
//
// Rule (approved 2026-11-25, replaces the task 8 rule): the manuscript has ONE dense top-level sequence of slots 1..n holding acts and chapters
// that are in no act, in any interleaving (Prologue, Act I, Interlude, Act II, Epilogue). An act keeps its slot in `position`, an unassigned
// chapter in `orderKey`. Chapters inside an act keep their own order (`orderKey` within the act). Every chapter is followed by its scenes.
// A project without acts is therefore ordered exactly as before.
import type { DocumentKind } from './records';

export const ACT_TITLE_MAX = 300;

/** A stored act. `position` is its 1-based slot in the dense top-level sequence of acts AND chapters that are in no act. `revision` changes with the title and position. */
export interface ActRecord {
  id: string;
  projectId: string;
  title: string;
  position: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** An act in "Recently deleted". `restorableChapters` is how many chapters that were in it are put back when it is restored. */
export interface DeletedAct extends ActRecord {
  restorableChapters: number;
}

export interface ActRestoreResult {
  act: ActRecord;
  /** Chapters put back into the act. */
  reassigned: number;
  /** Chapters that were in the act when it was deleted but could not be put back (deleted since, or already placed in another act). */
  skipped: number;
}

export interface ActDeleteResult {
  act: DeletedAct;
  /** The chapters that left the act, in their order. They are now in no act and are never deleted. */
  movedChapterIds: string[];
}

/** What the ordering function needs to know about a chapter or scene. */
export interface OrderableDoc {
  id: string;
  kind: DocumentKind;
  parentId: string | null;
  orderKey: string;
  /** Set on chapters that are in an act; null or absent otherwise (scenes never carry it). */
  actId?: string | null;
}

export interface OrderableAct {
  id: string;
  position: number;
}

export type ManuscriptEntry<D extends OrderableDoc, A extends OrderableAct> =
  | { type: 'act'; act: A; /** Live chapters in this act. */ chapterCount: number }
  | { type: 'doc'; doc: D; /** The act a chapter is in (and its scenes inherit); null for chapters in no act. */ act: A | null };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The top-level slot of a chapter in no act (its order key as a number). Non-numeric keys sort last. */
const slotOf = (d: { orderKey: string }): number => { const n = parseInt(d.orderKey, 10); return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER; };

/**
 * The flat manuscript order: top-level items by slot (acts and chapters in no act interleaved), each act followed by its chapters, each
 * chapter followed by its scenes. A chapter whose act is not in `acts` (deleted, other project) counts as being in no act. Scenes whose
 * chapter is missing are left out, exactly as before acts existed. Ties on the slot fall back to acts before chapters and then the id, so
 * the result never depends on input order.
 */
export function orderManuscript<D extends OrderableDoc, A extends OrderableAct>(docs: readonly D[], acts: readonly A[]): ManuscriptEntry<D, A>[] {
  const actById = new Map(acts.map((a) => [a.id, a]));
  const byDoc = (a: D, b: D): number => cmp(a.orderKey, b.orderKey) || cmp(a.id, b.id);
  const scenes = new Map<string, D[]>();
  const loose: D[] = [];
  const inAct = new Map<string, D[]>();
  for (const d of docs) {
    if (d.parentId) {
      const l = scenes.get(d.parentId) ?? [];
      l.push(d);
      scenes.set(d.parentId, l);
    } else if (d.actId && actById.has(d.actId)) {
      const l = inAct.get(d.actId) ?? [];
      l.push(d);
      inAct.set(d.actId, l);
    } else loose.push(d);
  }
  const out: ManuscriptEntry<D, A>[] = [];
  const chapter = (c: D, act: A | null): void => {
    out.push({ type: 'doc', doc: c, act });
    for (const s of (scenes.get(c.id) ?? []).sort(byDoc)) out.push({ type: 'doc', doc: s, act });
  };
  type Top = { slot: number; rank: number; id: string; act?: A; doc?: D };
  const top: Top[] = [
    ...acts.map((a): Top => ({ slot: a.position, rank: 0, id: a.id, act: a })),
    ...loose.map((d): Top => ({ slot: slotOf(d), rank: 1, id: d.id, doc: d }))
  ].sort((x, y) => x.slot - y.slot || x.rank - y.rank || cmp(x.id, y.id));
  for (const t of top) {
    if (t.doc) { chapter(t.doc, null); continue; }
    const a = t.act!;
    const chapters = (inAct.get(a.id) ?? []).sort(byDoc);
    out.push({ type: 'act', act: a, chapterCount: chapters.length });
    for (const c of chapters) chapter(c, a);
  }
  return out;
}
/** The documents only (acts left out) in manuscript order. This is what the outline lists. */
export function orderedDocuments<D extends OrderableDoc, A extends OrderableAct>(docs: readonly D[], acts: readonly A[]): D[] {
  const out: D[] = [];
  for (const e of orderManuscript(docs, acts)) if (e.type === 'doc') out.push(e.doc);
  return out;
}
