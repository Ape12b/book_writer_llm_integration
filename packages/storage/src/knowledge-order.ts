// Knowledge index and manuscript order (NF-08 ordering amendment, retrieval verification).
//
// What an index of a project's manuscript stores (see packages/ai/src/knowledge/extract.ts `manuscript` and chunker.ts): passage text, a
// section title made of chapter/scene titles (never act names), a locator made of project id, DOCUMENT id, document revision, block id and
// quote, a text hash, and the unit fingerprint (document ids and revisions sorted by id). None of these contain an act name, an act or
// chapter position, or any heading path above the chapter, so reordering, renaming an act, or deleting and restoring an act changes no
// passage, no citation and no fingerprint, and the index is correctly NOT stale.
//
// The one stored value that follows manuscript order is `index_chunks.ordinal` (the order passages were extracted in). It decides only the
// order the search scans passages in (tie-breaking between exactly equal scores). It is refreshed here, in the same transaction as the
// structural change, without touching text, vectors, hashes, locators or the fingerprint, so no embedding call is needed.
import { orderedDocuments } from '@nocturne/domain';
import { type Db, all, get, run } from './db';

const OFFSET = 1_000_000_000;

/** Renumbers the active chunks of a project's manuscript index into the current manuscript order. Returns how many chunks changed number. */
export function resyncManuscriptOrdinals(db: Db, projectId: string): number {
  const unit = get(db,
    `SELECT id, active_generation AS g FROM index_units WHERE kind = 'project' AND target_id = ? AND part = 'manuscript' AND active_generation IS NOT NULL`, projectId);
  if (!unit) return 0;
  const chunks = all(db, 'SELECT id, ordinal, ref_id FROM index_chunks WHERE unit_id = ? AND generation = ? ORDER BY ordinal', unit.id as string, Number(unit.g));
  if (chunks.length < 2) return 0;
  const acts = all(db, 'SELECT id, position FROM acts WHERE project_id = ? AND deleted_at IS NULL', projectId).map((r) => ({ id: r.id as string, position: Number(r.position) }));
  const docs = all(db, 'SELECT id, kind, parent_id, act_id, order_key FROM documents WHERE project_id = ? AND deleted_at IS NULL', projectId).map((r) => ({
    id: r.id as string, kind: r.kind as 'chapter' | 'scene', parentId: (r.parent_id as string | null) ?? null, actId: (r.act_id as string | null) ?? null, orderKey: r.order_key as string
  }));
  const rank = new Map(orderedDocuments(docs, acts).map((d, i) => [d.id, i]));
  // Chunks of one document keep their relative order; chunks of documents no longer live stay after the rest, in their old order.
  const sorted = chunks.map((c, i) => ({ c, i })).sort((a, b) => (rank.get(a.c.ref_id as string) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.c.ref_id as string) ?? Number.MAX_SAFE_INTEGER) || a.i - b.i);
  const changed = sorted.filter((s, n) => Number(s.c.ordinal) !== n);
  if (changed.length === 0) return 0;
  run(db, 'UPDATE index_chunks SET ordinal = ordinal + ? WHERE unit_id = ? AND generation = ?', OFFSET, unit.id as string, Number(unit.g));
  sorted.forEach((s, n) => run(db, 'UPDATE index_chunks SET ordinal = ? WHERE id = ?', n, s.c.id as string));
  return changed.length;
}
