// The manuscript's top-level sequence (NF-08 ordering amendment, approved 2026-11-25): live acts and live chapters that are in no act share
// ONE dense sequence of slots 1..n. An act's slot is `acts.position`; an unassigned chapter's slot is its `order_key` as a number. The
// domain function `orderManuscript` reads the same two columns, so this file only has to keep them dense and unique. Callers run inside a
// transaction.
import { type Db, all, run } from './db';

export interface TopItem {
  type: 'act' | 'chapter';
  id: string;
  slot: number;
}

const key = (n: number): string => String(n).padStart(8, '0');

/** Live top-level items in manuscript order (same tie rules as the domain ordering function: slot, acts before chapters, then id). */
export function topLevel(db: Db, projectId: string, without: string | null = null): TopItem[] {
  const acts = all(db, 'SELECT id, position FROM acts WHERE project_id = ? AND deleted_at IS NULL', projectId)
    .map((r): TopItem => ({ type: 'act', id: r.id as string, slot: Number(r.position) }));
  const chapters = all(db,
    `SELECT id, order_key FROM documents WHERE project_id = ? AND kind = 'chapter' AND parent_id IS NULL AND act_id IS NULL AND deleted_at IS NULL`, projectId)
    .map((r): TopItem => {
      const n = parseInt(r.order_key as string, 10);
      return { type: 'chapter', id: r.id as string, slot: Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER };
    });
  return [...acts, ...chapters]
    .filter((t) => t.id !== without)
    .sort((a, b) => a.slot - b.slot || (a.type === b.type ? 0 : a.type === 'act' ? -1 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The slot a new top-level item takes: the end of the sequence. */
export function nextTopSlot(db: Db, projectId: string): number {
  return topLevel(db, projectId).length + 1;
}

/**
 * Writes slots 1..n for `items` in the given order. Chapters are also taken out of any act (a top-level chapter is by definition in none).
 * `bumpActs`: an act whose slot changes gets a new revision when an ACT command caused the change (its position is part of what that
 * command's revision check protects). A chapter command that merely shifts the acts' slots leaves their revisions alone, so an act
 * revision seen before a chapter move never makes an unrelated rename or delete fail.
 */
export function writeTop(db: Db, projectId: string, items: readonly { type: 'act' | 'chapter'; id: string }[], ts: string, bumpActs = false): void {
  items.forEach((t, i) => {
    const slot = i + 1;
    if (t.type === 'act') {
      run(db, `UPDATE acts SET position=?, updated_at=?${bumpActs ? ', revision=revision+1' : ''} WHERE id=? AND project_id=? AND position<>?`, slot, ts, t.id, projectId, slot);
    } else {
      run(db, 'UPDATE documents SET act_id=NULL, order_key=? WHERE id=? AND (act_id IS NOT NULL OR order_key<>?)', key(slot), t.id, key(slot));
    }
  });
}
