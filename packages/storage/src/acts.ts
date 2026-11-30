// Acts (NF-08). An act is one item of the manuscript's top-level sequence: `position` is its 1-based slot among ALL top-level items, i.e. the live
// acts and the chapters that are in no act (see toplevel.ts). Every change is one transaction. Like document rename/move, act changes are
// structural: they never touch document bodies or document revisions, so an open editor keeps saving. An act has its own `revision` (title,
// slot, deleted state) and every command that changes one checks it.
import { randomUUID } from 'node:crypto';
import { AppError, type ActDeleteResult, type ActRecord, type ActRestoreResult, type DeletedAct } from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { resyncManuscriptOrdinals } from './knowledge-order';
import { type TopItem, topLevel, writeTop } from './toplevel';

const TITLE_MAX = 300;
const MAX_ACTS = 500;
const key = (n: number): string => String(n).padStart(8, '0');

export function rowToAct(r: Row): ActRecord {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    position: Number(r.position),
    revision: Number(r.revision),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    deletedAt: (r.deleted_at as string | null) ?? null
  };
}

function cleanTitle(title: unknown): string {
  const t = typeof title === 'string' ? title.trim() : '';
  if (t.length < 1 || t.length > TITLE_MAX) throw new AppError('VALIDATION', `Act title must be 1 to ${TITLE_MAX} characters`);
  return t;
}

function removedIds(r: Row): string[] {
  try {
    const v = JSON.parse(r.removed_chapters_json as string) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class ActRepository {
  constructor(private readonly db: Db) {}

  private row(id: string, live = true): Row {
    const r = get(this.db, `SELECT * FROM acts WHERE id = ? AND deleted_at IS ${live ? '' : 'NOT '}NULL`, id);
    if (!r) throw new AppError('NOT_FOUND', live ? 'Act not found' : 'Nothing to restore');
    return r;
  }

  private checkRevision(r: Row, expected: number): void {
    if (!Number.isInteger(expected) || expected < 1) throw new AppError('VALIDATION', 'Invalid revision');
    const cur = Number(r.revision);
    if (cur !== expected) {
      throw new AppError('CONFLICT', 'This act changed since it was loaded', { actId: r.id as string, expectedRevision: expected, currentRevision: cur });
    }
  }

  private touch(projectId: string, ts: string): void {
    run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, projectId);
  }

  private liveIds(projectId: string): string[] {
    return all(this.db, 'SELECT id FROM acts WHERE project_id = ? AND deleted_at IS NULL', projectId).map((r) => r.id as string);
  }
  /** Live acts of a project, in act order. */
  list(projectId: string): ActRecord[] {
    return all(this.db, 'SELECT * FROM acts WHERE project_id = ? AND deleted_at IS NULL ORDER BY position, created_at, id', projectId).map(rowToAct);
  }

  get(id: string): ActRecord {
    return rowToAct(this.row(id));
  }

  listDeleted(projectId: string): DeletedAct[] {
    return all(this.db, 'SELECT * FROM acts WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, position', projectId)
      .map((r) => ({ ...rowToAct(r), restorableChapters: this.restorable(r).length }));
  }

  /** Chapters that were in the act at deletion and can be put back: still live, still in no act. */
  private restorable(r: Row): string[] {
    const ids = removedIds(r);
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(',');
    const free = new Set(all(this.db,
      `SELECT id FROM documents WHERE id IN (${marks}) AND project_id = ? AND kind = 'chapter' AND parent_id IS NULL AND act_id IS NULL AND deleted_at IS NULL`,
      ...ids, r.project_id as string).map((x) => x.id as string));
    return ids.filter((i) => free.has(i));
  }

  /** Creates an act at the end of the top-level sequence. */
  create(projectId: string, title: string): ActRecord {
    const t = cleanTitle(title);
    return transaction(this.db, () => {
      if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) throw new AppError('NOT_FOUND', 'Project not found');
      if (this.liveIds(projectId).length >= MAX_ACTS) throw new AppError('VALIDATION', `A project can have at most ${MAX_ACTS} acts`);
      const id = randomUUID();
      const ts = now();
      run(this.db, `INSERT INTO acts (id,project_id,title,position,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,1)`,
        id, projectId, t, topLevel(this.db, projectId).length + 1, ts, ts);
      this.touch(projectId, ts);
      return rowToAct(this.row(id));
    });
  }

  rename(id: string, expectedRevision: number, title: string): ActRecord {
    const t = cleanTitle(title);
    return transaction(this.db, () => {
      const r = this.row(id);
      this.checkRevision(r, expectedRevision);
      const ts = now();
      run(this.db, 'UPDATE acts SET title=?, updated_at=?, revision=revision+1 WHERE id=?', t, ts, id);
      this.touch(r.project_id as string, ts);
      return rowToAct(this.row(id));
    });
  }

  /**
   * Moves an act (with its chapters and their scenes) to `index` (0-based, clamped) in the top-level sequence, which also holds the
   * chapters that are in no act. Every other top-level item keeps its relative order. Returns all live acts.
   */
  reorder(id: string, expectedRevision: number, index: number): ActRecord[] {
    if (!Number.isInteger(index) || index < 0) throw new AppError('VALIDATION', 'Invalid position');
    return transaction(this.db, () => {
      const r = this.row(id);
      this.checkRevision(r, expectedRevision);
      const projectId = r.project_id as string;
      const items = topLevel(this.db, projectId, id);
      items.splice(Math.min(index, items.length), 0, { type: 'act', id, slot: 0 });
      const ts = now();
      writeTop(this.db, projectId, items, ts, true);
      this.touch(projectId, ts);
      resyncManuscriptOrdinals(this.db, projectId);
      return this.list(projectId);
    });
  }

  /**
   * Recoverable delete. The act's chapters are NOT deleted: they leave the act and take its place in the top-level sequence, in their own
   * order, with their scenes and ids untouched. Every other top-level item keeps its relative order (slot numbers after the act may change).
   * The act keeps the slot it had (its `position` is not renumbered while it is deleted) and its chapter ids, in order, in
   * removed_chapters_json; restoring uses both. Chapters of the act that are themselves in "Recently deleted" keep pointing at it and
   * rejoin if the act is restored first.
   */
  delete(id: string, expectedRevision: number): ActDeleteResult {
    return transaction(this.db, () => {
      const r = this.row(id);
      this.checkRevision(r, expectedRevision);
      const projectId = r.project_id as string;
      const moved = all(this.db,
        `SELECT id FROM documents WHERE project_id = ? AND act_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY order_key, created_at, id`,
        projectId, id).map((x) => x.id as string);
      const items = topLevel(this.db, projectId);
      const at = items.findIndex((t) => t.type === 'act' && t.id === id);
      items.splice(at, 1, ...moved.map((cid): TopItem => ({ type: 'chapter', id: cid, slot: 0 })));
      const ts = now();
      run(this.db, 'UPDATE acts SET deleted_at=?, updated_at=?, revision=revision+1, removed_chapters_json=? WHERE id=?', ts, ts, JSON.stringify(moved), id);
      writeTop(this.db, projectId, items.filter((t) => !(t.type === 'act' && t.id === id)), ts, true);
      this.touch(projectId, ts);
      resyncManuscriptOrdinals(this.db, projectId);
      const act = this.row(id, false);
      return { act: { ...rowToAct(act), restorableChapters: moved.length }, movedChapterIds: moved };
    });
  }

  /**
   * Puts the act back. Its former chapters that are still live chapters in no act return to it in their RECORDED original order, wherever
   * they are now in the top-level sequence, and the act takes the place immediately before the first of them. With none left it returns at
   * its recorded slot, clamped to the end. Every other top-level item keeps its relative order. Former chapters that were deleted since or
   * are in another act are never moved: they are counted as skipped.
   */
  restore(id: string, expectedRevision: number): ActRestoreResult {
    return transaction(this.db, () => {
      const r = this.row(id, false);
      this.checkRevision(r, expectedRevision);
      const projectId = r.project_id as string;
      if (this.liveIds(projectId).length >= MAX_ACTS) throw new AppError('VALIDATION', `A project can have at most ${MAX_ACTS} acts`);
      const back = this.restorable(r);
      const wanted = removedIds(r).length;
      const ts = now();
      const rest = topLevel(this.db, projectId).filter((t) => !(t.type === 'chapter' && back.includes(t.id)));
      let at: number;
      if (back.length > 0) {
        // Items before the first recorded chapter, not counting the other returning chapters (they leave the top level).
        const all0 = topLevel(this.db, projectId);
        const first = all0.findIndex((t) => t.type === 'chapter' && t.id === back[0]);
        at = all0.slice(0, first).filter((t) => !(t.type === 'chapter' && back.includes(t.id))).length;
      } else at = Math.min(Math.max(Number(r.position) - 1, 0), rest.length);
      run(this.db, `UPDATE acts SET deleted_at=NULL, removed_chapters_json='[]', updated_at=?, revision=revision+1 WHERE id=?`, ts, id);
      const base = Number(get(this.db, 'SELECT count(*) AS n FROM documents WHERE project_id = ? AND act_id = ? AND parent_id IS NULL AND deleted_at IS NULL', projectId, id)!.n);
      back.forEach((cid, i) => {
        run(this.db, 'UPDATE documents SET act_id=?, order_key=? WHERE id=?', id, key(base + i + 1), cid);
      });
      rest.splice(at, 0, { type: 'act', id, slot: 0 });
      writeTop(this.db, projectId, rest, ts, true);
      this.touch(projectId, ts);
      resyncManuscriptOrdinals(this.db, projectId);
      return { act: rowToAct(this.row(id)), reassigned: back.length, skipped: wanted - back.length };
    });
  }
}
