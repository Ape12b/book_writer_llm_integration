// Replace-all across the manuscript with preview and one Undo (NF-09, refinement task 12). The planner, the applier and the undo planner are
// pure and live in packages/domain/src/replace.ts; this file runs them against the database.
//
// Apply: everything happens in ONE transaction. The documents of the chosen items are re-read, their revisions are compared with the
// revisions the preview was made on (any difference raises CONFLICT and nothing is written), the plan is recomputed (the chosen ids must all
// still be in it), the edits are applied, and every document is saved through DocumentRepository.save (new revision, revision snapshot,
// derived text, word count), so word counts, search, exports and the knowledge fingerprint (document ids and revisions) follow the normal
// save path. The journal rows (replace_batches, replace_batch_items) commit with the documents. The lore entry is only read.
//
// Undo: the earlier content of a document is the snapshot of the revision the replace-all started from (document_revisions keeps every
// revision). A document is put back only when it is still at the revision the replace-all produced (planUndo); other documents are refused
// individually and left alone. One transaction, one call, every restorable document.
import { randomUUID } from 'node:crypto';
import {
  AppError, applyReplacementsToDoc, editsFor, isEditorDoc, isReplaceMode, isUuid, planReplacement, planUndo,
  type EditorDoc, type LoreRef, type ReplaceApplyRequest, type ReplaceApplyResult, type ReplaceBatchStatus, type ReplaceBatchView, type ReplaceDocInput,
  type ReplacePreviewRequest, type ReplaceUndoResult, type ReplacementPreview, type UndoItemState, MAX_REPLACE_ITEMS
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import type { DocumentRepository } from './documents';
import type { LoreRepository } from './lore';

export class ReplaceRepository {
  constructor(private readonly db: Db, private readonly documents: DocumentRepository, private readonly lore: LoreRepository) {}

  private docs(projectId: string): ReplaceDocInput[] {
    return this.documents.inOrder(projectId).map((d) => ({ documentId: d.id, title: d.title, revision: d.revision, editorJson: d.editorJson }));
  }

  private loreRefs(projectId: string): LoreRef[] {
    return [...this.lore.list(projectId), ...this.lore.listDeleted(projectId)];
  }

  private checkRequest(req: { projectId: string; loreId: string; mode: unknown }): void {
    if (!req || !isUuid(req.projectId) || !isUuid(req.loreId) || !isReplaceMode(req.mode)) throw new AppError('VALIDATION', 'Invalid request');
    const e = this.lore.get(req.loreId);
    if (e.projectId !== req.projectId) throw new AppError('VALIDATION', 'This lore entry belongs to another project.');
  }

  /** What would change, as data. Writes nothing. */
  preview(req: ReplacePreviewRequest): ReplacementPreview {
    this.checkRequest(req);
    const entry = this.lore.get(req.loreId);
    const plan = planReplacement({ mode: req.mode, loreId: req.loreId, ...(req.to !== undefined ? { to: req.to } : {}), docs: this.docs(req.projectId), lore: this.loreRefs(req.projectId) });
    const counts = new Map<string, { title: string; revision: number; items: number }>();
    for (const i of plan.items) {
      const c = counts.get(i.documentId) ?? { title: i.documentTitle, revision: i.documentRevision, items: 0 };
      c.items++;
      counts.set(i.documentId, c);
    }
    return { plan, loreRevision: entry.revision, documents: [...counts].map(([documentId, c]) => ({ documentId, ...c })) };
  }

  apply(req: ReplaceApplyRequest): ReplaceApplyResult {
    this.checkRequest(req);
    if (!isUuid(req.requestId) || typeof req.to !== 'string' || !Array.isArray(req.itemIds) || !Array.isArray(req.documents)
      || req.itemIds.length > MAX_REPLACE_ITEMS || req.itemIds.some((x) => typeof x !== 'string' || x.length > 400)
      || req.documents.some((d) => !d || !isUuid(d.documentId) || !Number.isInteger(d.expectedRevision))) throw new AppError('VALIDATION', 'Invalid request');
    return transaction(this.db, () => {
      const earlier = get(this.db, 'SELECT id FROM replace_batches WHERE request_id = ?', req.requestId);
      if (earlier) return { created: false, batch: this.view(earlier.id as string) };
      const chosen = new Set(req.itemIds);
      if (chosen.size === 0) throw new AppError('VALIDATION', 'Nothing is selected to replace.');
      const docs = this.docs(req.projectId);
      const byId = new Map(docs.map((d) => [d.documentId, d]));
      // 1. Revision checks: every document the preview was made on must still be at that revision. One difference stops everything.
      for (const e of req.documents) {
        const d = byId.get(e.documentId);
        if (!d) throw new AppError('CONFLICT', 'A document of the preview no longer exists. Nothing was replaced; run the preview again.', { kind: 'replace_stale', documentId: e.documentId });
        if (d.revision !== e.expectedRevision) {
          throw new AppError('CONFLICT', `“${d.title}” changed after the preview was made. Nothing was replaced; run the preview again.`, { kind: 'replace_stale', documentId: e.documentId, currentRevision: d.revision });
        }
      }
      const entry = this.lore.get(req.loreId);
      const plan = planReplacement({ mode: req.mode, loreId: req.loreId, to: req.to, docs, lore: this.loreRefs(req.projectId) });
      if (req.mode === 'canonical' && plan.to !== req.to) throw new AppError('CONFLICT', 'The entry\'s name changed after the preview was made. Nothing was replaced; run the preview again.', { kind: 'replace_stale' });
      const items = plan.items.filter((i) => chosen.has(i.id));
      if (items.length !== chosen.size) throw new AppError('CONFLICT', 'The text no longer matches the preview. Nothing was replaced; run the preview again.', { kind: 'replace_stale' });
      const expected = new Map(req.documents.map((d) => [d.documentId, d.expectedRevision]));
      const touched = [...new Set(items.map((i) => i.documentId))];
      if (touched.some((id) => !expected.has(id))) throw new AppError('VALIDATION', 'The revisions of the changed documents are missing.');
      // 2. Apply and save every touched document, in manuscript order. An error anywhere rolls the whole transaction back.
      const batchId = randomUUID();
      const ts = now();
      run(this.db, 'INSERT INTO replace_batches (id,request_id,project_id,lore_id,lore_title,mode,to_text,changes,applied_at) VALUES (?,?,?,?,?,?,?,?,?)',
        batchId, req.requestId, req.projectId, req.loreId, entry.title, req.mode, plan.to, items.length, ts);
      for (const d of docs) {
        if (!touched.includes(d.documentId)) continue;
        const edits = editsFor(items, d.documentId, req.loreId);
        const next: EditorDoc = applyReplacementsToDoc(d.editorJson, edits);
        const saved = this.documents.save({ id: d.documentId, expectedRevision: d.revision, editorJson: next, cause: 'manual' });
        run(this.db, 'INSERT INTO replace_batch_items (batch_id,document_id,title,base_revision,applied_revision,changes) VALUES (?,?,?,?,?,?)',
          batchId, d.documentId, d.title, d.revision, saved.revision, edits.length);
      }
      return { created: true, batch: this.view(batchId) };
    });
  }

  undo(batchId: string): ReplaceUndoResult {
    if (!isUuid(batchId)) throw new AppError('VALIDATION', 'Invalid request');
    return transaction(this.db, () => {
      if (!get(this.db, 'SELECT id FROM replace_batches WHERE id = ?', batchId)) throw new AppError('NOT_FOUND', 'This replace-all is not in the journal.');
      const rows = all(this.db, `SELECT * FROM replace_batch_items WHERE batch_id = ? AND state = 'applied' ORDER BY rowid`, batchId);
      const states: UndoItemState[] = rows.map((r) => {
        const doc = get(this.db, 'SELECT revision, deleted_at FROM documents WHERE id = ?', r.document_id as string);
        const snap = get(this.db, 'SELECT 1 AS ok FROM document_revisions WHERE document_id = ? AND revision = ?', r.document_id as string, Number(r.base_revision));
        return {
          documentId: r.document_id as string, title: r.title as string, appliedRevision: Number(r.applied_revision),
          currentRevision: doc ? Number(doc.revision) : null, deleted: !!doc && doc.deleted_at !== null, snapshotAvailable: !!snap
        };
      });
      const refused: ReplaceUndoResult['refused'] = [];
      let restored = 0;
      for (const [i, decision] of planUndo(states).entries()) {
        const row = rows[i]!;
        if (decision.action === 'refuse') {
          run(this.db, `UPDATE replace_batch_items SET state='refused', reason=? WHERE batch_id=? AND document_id=?`, decision.reason, batchId, decision.documentId);
          refused.push({ documentId: decision.documentId, title: decision.title, reason: decision.reason });
          continue;
        }
        const snap = get(this.db, 'SELECT snapshot_json FROM document_revisions WHERE document_id = ? AND revision = ?', decision.documentId, Number(row.base_revision))!;
        const before = JSON.parse(snap.snapshot_json as string) as unknown;
        if (!isEditorDoc(before)) throw new AppError('STORAGE', 'The earlier version of a document could not be read. Nothing was restored.');
        this.documents.save({ id: decision.documentId, expectedRevision: Number(row.applied_revision), editorJson: before, cause: 'manual' });
        run(this.db, `UPDATE replace_batch_items SET state='undone' WHERE batch_id=? AND document_id=?`, batchId, decision.documentId);
        restored++;
      }
      run(this.db, 'UPDATE replace_batches SET undone_at = ? WHERE id = ?', now(), batchId);
      return { batch: this.view(batchId), restored, refused };
    });
  }

  /** The newest replace-all of the project that still has documents to put back. */
  latest(projectId: string): ReplaceBatchView | null {
    if (!isUuid(projectId)) throw new AppError('VALIDATION', 'Invalid request');
    const r = get(this.db,
      `SELECT b.id FROM replace_batches b WHERE b.project_id = ? AND EXISTS (SELECT 1 FROM replace_batch_items i WHERE i.batch_id = b.id AND i.state = 'applied')
       ORDER BY b.applied_at DESC, b.rowid DESC LIMIT 1`, projectId);
    return r ? this.view(r.id as string) : null;
  }

  private view(batchId: string): ReplaceBatchView {
    const b = get(this.db, 'SELECT * FROM replace_batches WHERE id = ?', batchId) as Row;
    const items = all(this.db, 'SELECT * FROM replace_batch_items WHERE batch_id = ? ORDER BY rowid', batchId);
    const undone = items.filter((i) => i.state === 'undone').length;
    const status: ReplaceBatchStatus = items.length > 0 && undone === items.length ? 'undone' : items.every((i) => i.state === 'applied') ? 'applied' : 'partly_undone';
    return {
      id: batchId, projectId: b.project_id as string, loreId: b.lore_id as string, loreTitle: b.lore_title as string, mode: b.mode as 'canonical' | 'text',
      to: b.to_text as string, changes: Number(b.changes), status, appliedAt: b.applied_at as string, undoneAt: (b.undone_at as string | null) ?? null,
      documents: items.map((i) => ({ documentId: i.document_id as string, title: i.title as string, changes: Number(i.changes), state: i.state as 'applied' | 'undone' | 'refused', ...(i.reason ? { reason: i.reason as string } : {}) }))
    };
  }
}
