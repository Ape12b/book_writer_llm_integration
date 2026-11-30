// Reviewed edit proposals (Task 13a, W06, G09). A proposal is a stored SUGGESTION for text inside one manuscript block. Creating it changes
// nothing. Only `accept` changes the manuscript, and only through DocumentRepository.save (revision check, revision snapshot with the
// cause 'aiAccept', one transaction together with the proposal's own state). A suggestion made for text that has changed since is
// stale and is refused, never applied. Proposals survive restarts.
import { randomUUID } from 'node:crypto';
import {
  AppError, CHAT_LIMITS, MAX_PROPOSALS_PER_DOCUMENT, PROPOSAL_STATES, findTextBlock, isUuid, replaceInBlock,
  type DocumentRecord, type EditProposal, type ProposalProvenance, type ProposalState, type SaveReceipt
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import type { DocumentRepository } from './documents';

export interface NewProposal {
  projectId: string;
  documentId: string;
  blockId: string;
  /** The document revision the selection was read from. */
  baseRevision: number;
  start: number;
  end: number;
  originalText: string;
  proposedText: string;
  provenance: ProposalProvenance;
}

const receiptOf = (d: DocumentRecord): SaveReceipt => ({ id: d.id, revision: d.revision, wordCount: d.wordCount, updatedAt: d.updatedAt, title: d.title });
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class ProposalRepository {
  constructor(private readonly db: Db, private readonly documents: DocumentRepository) {}

  /** Why this proposal cannot be applied to `doc` right now, or null. */
  private blockedReason(row: Row, doc: DocumentRecord | null): string | null {
    if (doc === null) return 'The document was deleted.';
    const f = findTextBlock(doc.editorJson, row.block_id as string);
    if (!f) return 'The paragraph this suggestion was made for no longer exists.';
    if (f.text !== (row.block_text as string)) return 'The paragraph changed after this suggestion was made, so applying it could overwrite newer text.';
    const s = Number(row.range_start), e = Number(row.range_end);
    if (f.text.slice(s, e) !== (row.original_text as string)) return 'The selected text is no longer where it was.';
    return null;
  }

  private doc(id: string): DocumentRecord | null {
    try { return this.documents.get(id); } catch { return null; }
  }

  private toView(r: Row, doc: DocumentRecord | null): EditProposal {
    let state = r.state as ProposalState;
    if (!(PROPOSAL_STATES as readonly unknown[]).includes(state)) state = 'stale';
    const live = state === 'pending' || state === 'stale' ? this.blockedReason(r, doc) : null;
    const blocked = state === 'stale' ? (live ?? 'The text changed after this suggestion was made.') : live;
    const title = doc?.title ?? ((get(this.db, 'SELECT title FROM documents WHERE id = ?', r.document_id as string)?.title as string | undefined) ?? 'Deleted document');
    return {
      id: r.id as string, projectId: r.project_id as string, documentId: r.document_id as string, documentTitle: title, blockId: r.block_id as string,
      baseRevision: Number(r.base_revision), start: Number(r.range_start), end: Number(r.range_end), originalText: r.original_text as string,
      proposedText: r.proposed_text as string, finalText: (r.final_text as string | null) ?? null, state: blocked ? 'stale' : state,
      provenance: JSON.parse(r.provenance_json as string) as ProposalProvenance, createdAt: r.created_at as string, decidedAt: (r.decided_at as string | null) ?? null,
      acceptedRevision: r.accepted_revision === null ? null : Number(r.accepted_revision), preAcceptRevision: r.pre_accept_revision === null ? null : Number(r.pre_accept_revision),
      blockedReason: blocked, documentChangedSince: doc !== null && doc.revision !== Number(r.base_revision)
    };
  }

  private row(id: string): Row {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid suggestion id');
    const r = get(this.db, 'SELECT * FROM edit_proposals WHERE id = ?', id);
    if (!r) throw new AppError('NOT_FOUND', 'Suggestion not found');
    return r;
  }

  get(id: string): EditProposal {
    const r = this.row(id);
    return this.toView(r, this.doc(r.document_id as string));
  }

  /** Records a suggestion. Verifies that the selected text is exactly what the document holds at `baseRevision`. Changes no manuscript text. */
  create(n: NewProposal): EditProposal {
    if (n.proposedText.length > CHAT_LIMITS.maxProposalChars) throw new AppError('VALIDATION', 'The suggested text is too long to review here.');
    if (CONTROL.test(n.proposedText)) throw new AppError('VALIDATION', 'The suggested text contains characters that cannot be stored.');
    return transaction(this.db, () => {
      const doc = this.documents.get(n.documentId);
      if (doc.projectId !== n.projectId) throw new AppError('VALIDATION', 'The document is not in this project.');
      if (doc.revision !== n.baseRevision) throw new AppError('CONFLICT', 'The document changed while the request was prepared. Select the text again.', { kind: 'stale_proposal' });
      const f = findTextBlock(doc.editorJson, n.blockId);
      if (!f || f.text.slice(n.start, n.end) !== n.originalText || n.originalText === '') throw new AppError('CONFLICT', 'The selected text is not in the document as sent.', { kind: 'stale_proposal' });
      const count = Number(get(this.db, 'SELECT COUNT(*) AS n FROM edit_proposals WHERE document_id = ?', n.documentId)?.n ?? 0);
      if (count >= MAX_PROPOSALS_PER_DOCUMENT) throw new AppError('VALIDATION', 'This document has too many stored suggestions. Reject or clear some first.');
      const id = randomUUID();
      run(this.db,
        `INSERT INTO edit_proposals (id, project_id, document_id, block_id, base_revision, range_start, range_end, block_text, original_text, proposed_text, state, provenance_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?)`,
        id, n.projectId, n.documentId, n.blockId, n.baseRevision, n.start, n.end, f.text, n.originalText, n.proposedText, JSON.stringify(n.provenance), now());
      return this.get(id);
    });
  }

  /** Suggestions of a project (or one document), newest first. A pending one that can no longer be applied is stored as stale. */
  list(projectId: string, documentId?: string): EditProposal[] {
    if (!isUuid(projectId)) throw new AppError('VALIDATION', 'Invalid project id');
    const rows = documentId === undefined
      ? all(this.db, 'SELECT * FROM edit_proposals WHERE project_id = ? ORDER BY created_at DESC', projectId)
      : all(this.db, 'SELECT * FROM edit_proposals WHERE project_id = ? AND document_id = ? ORDER BY created_at DESC', projectId, documentId);
    const docs = new Map<string, DocumentRecord | null>();
    return rows.map((r) => {
      const did = r.document_id as string;
      if (!docs.has(did)) docs.set(did, this.doc(did));
      const v = this.toView(r, docs.get(did)!);
      if (r.state === 'pending' && v.state === 'stale') run(this.db, "UPDATE edit_proposals SET state = 'stale' WHERE id = ? AND state = 'pending'", v.id);
      return v;
    });
  }

  private markStale(id: string): void {
    run(this.db, "UPDATE edit_proposals SET state = 'stale' WHERE id = ? AND state = 'pending'", id);
  }

  reject(id: string): EditProposal {
    const r = this.row(id);
    const st = r.state as ProposalState;
    if (st !== 'pending' && st !== 'stale') throw new AppError('CONFLICT', `This suggestion was already ${st === 'accepted' ? 'accepted' : st === 'undone' ? 'accepted and undone' : 'rejected'}.`);
    run(this.db, "UPDATE edit_proposals SET state = 'rejected', decided_at = ? WHERE id = ?", now(), id);
    return this.get(id);
  }

  /**
   * Applies the suggestion (or the user's edited version of it). `expectedDocumentRevision` is the revision the editor believes it has:
   * a different one means the editor holds unsaved or newer text, and nothing is applied.
   */
  accept(id: string, o: { expectedDocumentRevision: number; editedText?: string }): { proposal: EditProposal; receipt: SaveReceipt } {
    const r = this.row(id);
    const st = r.state as ProposalState;
    if (st === 'stale') throw new AppError('CONFLICT', 'This suggestion is out of date: the text changed after it was made. It was not applied.', { kind: 'stale_proposal' });
    if (st !== 'pending') throw new AppError('CONFLICT', `This suggestion was already ${st === 'accepted' ? 'accepted' : st === 'undone' ? 'accepted and undone' : 'rejected'}.`);
    const finalText = o.editedText ?? (r.proposed_text as string);
    if (finalText.length > CHAT_LIMITS.maxProposalChars) throw new AppError('VALIDATION', 'The replacement text is too long.');
    if (CONTROL.test(finalText)) throw new AppError('VALIDATION', 'The replacement text contains characters that cannot be stored.');
    const docId = r.document_id as string;
    const doc = this.doc(docId);
    const why = this.blockedReason(r, doc);
    if (why) {
      this.markStale(id);
      throw new AppError('CONFLICT', `${why} It was not applied.`, { kind: 'stale_proposal' });
    }
    if (doc!.revision !== o.expectedDocumentRevision) {
      throw new AppError('CONFLICT', 'The editor is not in step with the saved document (it may have unsaved changes). Wait until it shows "Saved", then try again.', { kind: 'editor_out_of_sync', currentRevision: doc!.revision });
    }
    return transaction(this.db, () => {
      const next = replaceInBlock(doc!.editorJson, r.block_id as string, Number(r.range_start), Number(r.range_end), r.original_text as string, finalText);
      const saved = this.documents.save({ id: docId, expectedRevision: doc!.revision, editorJson: next, cause: 'aiAccept' });
      run(this.db, "UPDATE edit_proposals SET state = 'accepted', final_text = ?, decided_at = ?, accepted_revision = ?, pre_accept_revision = ? WHERE id = ? AND state = 'pending'",
        finalText, now(), saved.revision, doc!.revision, id);
      return { proposal: this.get(id), receipt: receiptOf(saved) };
    });
  }

  /** Puts the manuscript text back as it was before the accepted suggestion, as a new revision. Refused when anything was saved after it. */
  undo(id: string, o: { expectedDocumentRevision: number }): { proposal: EditProposal; receipt: SaveReceipt } {
    const r = this.row(id);
    if (r.state !== 'accepted') throw new AppError('CONFLICT', 'Only an accepted suggestion can be undone.');
    const doc = this.doc(r.document_id as string);
    if (!doc) throw new AppError('NOT_FOUND', 'The document was deleted.');
    const accepted = Number(r.accepted_revision);
    if (doc.revision !== accepted || o.expectedDocumentRevision !== accepted) {
      throw new AppError('CONFLICT', 'The document was edited after this suggestion was accepted, so it cannot be undone here without losing those edits. Use Undo in the editor, or restore the text by hand.', { kind: 'undo_blocked', currentRevision: doc.revision });
    }
    const before = this.documents.listRevisions(doc.id).find((x) => x.revision === Number(r.pre_accept_revision));
    if (!before) throw new AppError('NOT_FOUND', 'The earlier revision is no longer stored.');
    return transaction(this.db, () => {
      const saved = this.documents.save({ id: doc.id, expectedRevision: accepted, editorJson: before.snapshot, cause: 'manual' });
      run(this.db, "UPDATE edit_proposals SET state = 'undone' WHERE id = ? AND state = 'accepted'", id);
      return { proposal: this.get(id), receipt: receiptOf(saved) };
    });
  }
}
