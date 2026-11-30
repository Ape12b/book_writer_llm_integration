// Selection actions of the Writing Hall (NF-09, refinement task 12): "Create lore from selection" and "Append selection to lore".
// Both are confirmed commands: nothing here runs unless the author confirmed a dialog. Provenance is the NF-13 MentionAnchor, built on the
// server from the saved document (the renderer's claim about revision, block, offsets and quote is re-checked, never trusted), stored in
// lore_quote_evidence together with the entry change in ONE transaction, plus the existing entity link between the entry and the document
// (so the Links panels show it). A repeated request id returns the first result and writes nothing.
import { randomUUID } from 'node:crypto';
import {
  AppError, MAX_BODY, MAX_SELECTION_QUOTE, appendToLoreBody, buildAnchor, isLoreType, isUuid, resolveAnchor,
  type AppendLoreFromSelection, type CreateLoreFromSelection, type DocumentMeta, type LoreEvidence, type LoreEvidenceView, type MentionAnchor,
  type SelectionLoreResult, type SelectionSource
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { rowToDocument } from './documents';
import type { LinkRepository, LoreRepository } from './lore';

function rowToEvidence(r: Row): LoreEvidence {
  return {
    id: r.id as string,
    loreId: r.lore_id as string,
    action: r.action as 'create' | 'append',
    text: r.text as string,
    anchor: {
      documentId: r.document_id as string, documentRevision: Number(r.document_revision), blockId: r.block_id as string,
      start: Number(r.start_offset), end: Number(r.end_offset), quote: r.quote as string, prefix: r.prefix as string, suffix: r.suffix as string
    },
    loreRevision: Number(r.lore_revision),
    createdAt: r.created_at as string
  };
}

const LINK_LABEL = { create: 'Created from a quote in this document', append: 'Extended with a quote from this document' } as const;

export class EvidenceRepository {
  constructor(private readonly db: Db, private readonly lore: LoreRepository, private readonly links: LinkRepository) {}

  private checkSource(s: SelectionSource): void {
    if (!s || typeof s !== 'object' || !isUuid(s.documentId) || typeof s.blockId !== 'string' || typeof s.quote !== 'string'
      || !Number.isInteger(s.expectedRevision) || !Number.isInteger(s.start) || !Number.isInteger(s.end)) {
      throw new AppError('VALIDATION', 'The selection is not valid. Select the text again.');
    }
    if (s.quote.length > MAX_SELECTION_QUOTE) throw new AppError('VALIDATION', `Select at most ${MAX_SELECTION_QUOTE.toLocaleString()} characters.`, { kind: 'quote_too_long' });
  }

  /** Verifies the selection against the saved document and returns its anchor. Throws a message the author can act on. */
  private anchorFor(s: SelectionSource, projectId: string | null): { anchor: MentionAnchor; projectId: string } {
    const r = get(this.db, 'SELECT * FROM documents WHERE id = ?', s.documentId);
    if (!r) throw new AppError('NOT_FOUND', 'The document of this selection no longer exists.');
    const doc = rowToDocument(r);
    if (projectId !== null && doc.projectId !== projectId) throw new AppError('VALIDATION', 'The selection is from another project.');
    const meta: DocumentMeta & { expectedRevision: number } = { documentId: doc.id, revision: doc.revision, deletedAt: doc.deletedAt, expectedRevision: s.expectedRevision };
    const built = buildAnchor(doc.editorJson, meta, s);
    if (built.ok) return { anchor: built.anchor, projectId: doc.projectId };
    const why: Record<string, string> = {
      'document-deleted': 'The document of this selection is in Recently deleted.',
      'document-mismatch': 'The selection does not belong to this document.',
      revision: 'The document changed since the text was selected. Select the text again.',
      block: 'The paragraph of this selection changed. Select the text again.',
      range: 'The selection is outside its paragraph. Select the text again.',
      quote: 'The selected text changed. Select it again.'
    };
    throw new AppError(built.reason === 'revision' ? 'CONFLICT' : 'VALIDATION', why[built.reason]!, { kind: `selection_${built.reason}` });
  }

  private insertEvidence(requestId: string, projectId: string, loreId: string, action: 'create' | 'append', text: string, a: MentionAnchor, loreRevision: number): LoreEvidence {
    const id = randomUUID();
    run(this.db,
      `INSERT INTO lore_quote_evidence (id,request_id,project_id,lore_id,action,text,document_id,document_revision,block_id,start_offset,end_offset,quote,prefix,suffix,lore_revision,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, requestId, projectId, loreId, action, text, a.documentId, a.documentRevision, a.blockId, a.start, a.end, a.quote, a.prefix, a.suffix, loreRevision, now());
    // The existing evidence link, so the entry and the document list each other in their Links panels. The pair keeps one link.
    this.links.add({ type: 'lore', id: loreId }, { type: 'document', id: a.documentId }, LINK_LABEL[action]);
    return rowToEvidence(get(this.db, 'SELECT * FROM lore_quote_evidence WHERE id = ?', id)!);
  }

  private earlier(requestId: string, action: 'create' | 'append', loreId?: string): SelectionLoreResult | null {
    const r = get(this.db, 'SELECT * FROM lore_quote_evidence WHERE request_id = ?', requestId);
    if (!r) return null;
    if (r.action !== action || (loreId !== undefined && r.lore_id !== loreId)) throw new AppError('VALIDATION', 'This request id was already used for a different action.');
    return { created: false, entry: this.lore.get(r.lore_id as string, { includeDeleted: true }), evidence: rowToEvidence(r) };
  }

  create(req: CreateLoreFromSelection): SelectionLoreResult {
    if (!isUuid(req?.requestId) || !isUuid(req?.projectId) || !req.draft || typeof req.draft !== 'object') throw new AppError('VALIDATION', 'Invalid request');
    if (!isLoreType(req.draft.type)) throw new AppError('VALIDATION', 'Choose a lore type');
    this.checkSource(req.source);
    return transaction(this.db, () => {
      const earlier = this.earlier(req.requestId, 'create');
      if (earlier) return earlier;
      const { anchor, projectId } = this.anchorFor(req.source, req.projectId);
      // The body is whatever the author confirmed (prefilled with the quote, editable). No text is invented here.
      const entry = this.lore.create({
        projectId, type: req.draft.type, customType: req.draft.customType, title: req.draft.title, aliases: req.draft.aliases, body: req.draft.body ?? ''
      });
      const evidence = this.insertEvidence(req.requestId, projectId, entry.id, 'create', entry.body, anchor, entry.revision);
      return { created: true, entry, evidence };
    });
  }

  append(req: AppendLoreFromSelection): SelectionLoreResult {
    if (!isUuid(req?.requestId) || !isUuid(req?.loreId) || !Number.isInteger(req.expectedRevision) || typeof req.text !== 'string') throw new AppError('VALIDATION', 'Invalid request');
    this.checkSource(req.source);
    return transaction(this.db, () => {
      const earlier = this.earlier(req.requestId, 'append', req.loreId);
      if (earlier) return earlier;
      const cur = this.lore.get(req.loreId); // NOT_FOUND for a deleted entry: restore it first
      const { anchor, projectId } = this.anchorFor(req.source, cur.projectId);
      const body = appendToLoreBody(cur.body, req.text);
      if (body === null) throw new AppError('VALIDATION', 'There is no text to append.');
      if (body.length > MAX_BODY) throw new AppError('VALIDATION', 'The entry would become too long.');
      // Expected-revision update: a changed entry raises CONFLICT and nothing is written (the evidence row is in the same transaction).
      const entry = this.lore.update(req.loreId, req.expectedRevision, { body });
      const evidence = this.insertEvidence(req.requestId, projectId, entry.id, 'append', req.text.replace(/\r\n?/g, '\n').trim(), anchor, entry.revision);
      return { created: true, entry, evidence };
    });
  }

  /** Quotes of one entry, oldest first, each with where it is now. Works for a deleted entry too (its quotes are kept). */
  list(loreId: string): LoreEvidenceView[] {
    return all(this.db, 'SELECT * FROM lore_quote_evidence WHERE lore_id = ? ORDER BY created_at, id', loreId).map((r) => {
      const ev = rowToEvidence(r);
      const d = get(this.db, 'SELECT * FROM documents WHERE id = ?', ev.anchor.documentId);
      const doc = d ? rowToDocument(d) : null;
      const res = resolveAnchor(ev.anchor, doc ? { documentId: doc.id, revision: doc.revision, deletedAt: doc.deletedAt, editorJson: doc.editorJson } : null);
      return {
        ...ev,
        documentTitle: doc?.title ?? '(missing)',
        documentDeleted: !doc || doc.deletedAt !== null,
        state: res.status,
        ...(res.reason ? { staleReason: res.reason } : {}),
        ...(res.blockId !== undefined && res.start !== undefined && res.end !== undefined ? { location: { blockId: res.blockId, start: res.start, end: res.end } } : {})
      };
    });
  }
}
