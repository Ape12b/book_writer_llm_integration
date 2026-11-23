import { randomUUID } from 'node:crypto';
import {
  AppError, countWords, extractText, isEditorDoc,
  type DocumentKind, type DocumentRecord, type DocumentRevisionRecord, type EditorDoc, type OutlineItem, type RevisionCause,
  type SearchHit
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { sha256 } from './managed-files';

const MAX_DOC_BYTES = 20 * 1024 * 1024;

export function rowToDocument(r: Row): DocumentRecord {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    kind: r.kind as DocumentKind,
    parentId: (r.parent_id as string | null) ?? null,
    orderKey: r.order_key as string,
    title: r.title as string,
    editorJson: JSON.parse(r.editor_json as string) as EditorDoc,
    derivedText: r.derived_text as string,
    wordCount: Number(r.word_count),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision),
    deletedAt: (r.deleted_at as string | null) ?? null
  };
}

export function rowToOutline(r: Row): OutlineItem {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    kind: r.kind as DocumentKind,
    parentId: (r.parent_id as string | null) ?? null,
    orderKey: r.order_key as string,
    title: r.title as string,
    wordCount: Number(r.word_count),
    revision: Number(r.revision),
    updatedAt: r.updated_at as string
  };
}

/** Chapters (and any top-level document) by order, each followed by its own children by order. */
export function orderTree<T extends OutlineItem>(items: T[]): T[] {
  const byOrder = (a: T, b: T): number => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0);
  const kids = new Map<string, T[]>();
  const top: T[] = [];
  for (const i of items) {
    if (i.parentId) {
      const l = kids.get(i.parentId) ?? [];
      l.push(i);
      kids.set(i.parentId, l);
    } else top.push(i);
  }
  const out: T[] = [];
  for (const t of top.sort(byOrder)) {
    out.push(t, ...(kids.get(t.id) ?? []).sort(byOrder));
  }
  return out;
}

function serialize(doc: unknown): { json: string; text: string; words: number } {
  if (!isEditorDoc(doc)) throw new AppError('VALIDATION', 'Invalid document structure');
  const json = JSON.stringify(doc);
  if (Buffer.byteLength(json) > MAX_DOC_BYTES) throw new AppError('VALIDATION', 'Document is too large');
  const text = extractText(doc);
  return { json, text, words: countWords(text) };
}

function nextOrderKey(db: Db, projectId: string, parentId: string | null): string {
  const r = get(db,
    `SELECT max(order_key) AS k FROM documents WHERE project_id = ? AND parent_id IS ?`, projectId, parentId);
  const n = r?.k ? parseInt(r.k as string, 10) + 1 : 1;
  return String(n).padStart(8, '0');
}

export interface InsertDocumentInput {
  projectId: string;
  kind: DocumentKind;
  parentId: string | null;
  title: string;
  editorJson: EditorDoc;
  cause: RevisionCause;
}

/** Caller must already be inside a transaction when atomicity with other writes matters. */
export function insertDocument(db: Db, input: InsertDocumentInput): DocumentRecord {
  const { json, text, words } = serialize(input.editorJson);
  if (input.parentId) {
    const parent = get(db, 'SELECT project_id, kind FROM documents WHERE id = ? AND deleted_at IS NULL', input.parentId);
    if (!parent || parent.project_id !== input.projectId) throw new AppError('VALIDATION', 'Parent must be in the same project');
    if (parent.kind !== 'chapter' || input.kind !== 'scene') throw new AppError('VALIDATION', 'Only scenes can nest in chapters');
  }
  const id = randomUUID();
  const ts = now();
  run(db,
    `INSERT INTO documents (id,project_id,kind,parent_id,order_key,title,editor_json,derived_text,word_count,created_at,updated_at,revision)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`,
    id, input.projectId, input.kind, input.parentId, nextOrderKey(db, input.projectId, input.parentId),
    input.title, json, text, words, ts, ts);
  run(db,
    `INSERT INTO document_revisions (id,document_id,base_revision,revision,title,snapshot_json,cause,created_at)
     VALUES (?,?,0,1,?,?,?,?)`, randomUUID(), id, input.title, json, input.cause, ts);
  return rowToDocument(get(db, 'SELECT * FROM documents WHERE id = ?', id)!);
}

export interface SaveDocumentInput {
  id: string;
  expectedRevision: number;
  editorJson: EditorDoc;
  title?: string;
  cause?: RevisionCause;
}

export class DocumentRepository {
  constructor(private readonly db: Db) {}

  create(input: Omit<InsertDocumentInput, 'cause'>): DocumentRecord {
    return transaction(this.db, () => {
      const p = get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', input.projectId);
      if (!p) throw new AppError('NOT_FOUND', 'Project not found');
      return insertDocument(this.db, { ...input, cause: 'manual' });
    });
  }

  get(id: string): DocumentRecord {
    const r = get(this.db, 'SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', id);
    if (!r) throw new AppError('NOT_FOUND', 'Document not found');
    return rowToDocument(r);
  }

  listByProject(projectId: string): DocumentRecord[] {
    return all(this.db,
      'SELECT * FROM documents WHERE project_id = ? AND deleted_at IS NULL ORDER BY parent_id IS NOT NULL, parent_id, order_key',
      projectId).map(rowToDocument);
  }

  /**
   * Saves with an expected-revision check. A stale revision raises CONFLICT carrying the current
   * revision and content; nothing is overwritten. Document update and revision snapshot commit together.
   */
  save(input: SaveDocumentInput): DocumentRecord {
    const { json, text, words } = serialize(input.editorJson);
    return transaction(this.db, () => {
      const cur = get(this.db, 'SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', input.id);
      if (!cur) throw new AppError('NOT_FOUND', 'Document not found');
      const curRev = Number(cur.revision);
      if (curRev !== input.expectedRevision) {
        throw new AppError('CONFLICT', 'Document changed since it was loaded', {
          documentId: input.id,
          expectedRevision: input.expectedRevision,
          currentRevision: curRev,
          current: { title: cur.title, editorJson: JSON.parse(cur.editor_json as string) }
        });
      }
      const title = input.title === undefined ? (cur.title as string) : input.title.trim().slice(0, 300) || (cur.title as string);
      const ts = now();
      const changed = run(this.db,
        `UPDATE documents SET title=?, editor_json=?, derived_text=?, word_count=?, updated_at=?, revision=revision+1
         WHERE id=? AND revision=?`, title, json, text, words, ts, input.id, curRev);
      if (changed !== 1) throw new AppError('CONFLICT', 'Document changed during save', { currentRevision: curRev });
      run(this.db,
        `INSERT INTO document_revisions (id,document_id,base_revision,revision,title,snapshot_json,cause,created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        randomUUID(), input.id, curRev, curRev + 1, title, json, input.cause ?? 'autosave', ts);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.project_id as string);
      return rowToDocument(get(this.db, 'SELECT * FROM documents WHERE id = ?', input.id)!);
    });
  }

  /** True if a revision after aseRevision has exactly this content (sha256 of the stored snapshot JSON). */
  hasCommittedContent(documentId: string, baseRevision: number, contentHash: string): boolean {
    return all(this.db, 'SELECT snapshot_json FROM document_revisions WHERE document_id = ? AND revision > ?', documentId, baseRevision)
      .some((r) => sha256(r.snapshot_json as string) === contentHash);
  }

  /** Outline rows in tree order (chapters by order, each followed by its scenes by order). No bodies. */
  outline(projectId: string): OutlineItem[] {
    return orderTree(all(this.db,
      `SELECT id,project_id,kind,parent_id,order_key,title,word_count,revision,updated_at
       FROM documents WHERE project_id = ? AND deleted_at IS NULL`, projectId).map(rowToOutline));
  }

  outlineItem(id: string): OutlineItem {
    const r = get(this.db,
      `SELECT id,project_id,kind,parent_id,order_key,title,word_count,revision,updated_at
       FROM documents WHERE id = ? AND deleted_at IS NULL`, id);
    if (!r) throw new AppError('NOT_FOUND', 'Document not found');
    return rowToOutline(r);
  }

  listDeleted(projectId: string): OutlineItem[] {
    return all(this.db,
      `SELECT id,project_id,kind,parent_id,order_key,title,word_count,revision,updated_at
       FROM documents WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, order_key`, projectId)
      .map(rowToOutline);
  }

  /**
   * Structural edits (rename, move, delete) never change `revision`. Revision tracks body content only,
   * so an open editor's expected revision stays valid when the outline changes around it.
   */
  rename(id: string, title: string): OutlineItem {
    const t = typeof title === 'string' ? title.trim() : '';
    if (t.length < 1 || t.length > 300) throw new AppError('VALIDATION', 'Title must be 1 to 300 characters');
    return transaction(this.db, () => {
      const ts = now();
      const cur = get(this.db, 'SELECT project_id FROM documents WHERE id = ? AND deleted_at IS NULL', id);
      if (!cur) throw new AppError('NOT_FOUND', 'Document not found');
      run(this.db, 'UPDATE documents SET title=?, updated_at=? WHERE id=?', t, ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.project_id as string);
      return this.outlineItem(id);
    });
  }

  /**
   * Moves a document under `parentId` (null for chapters) at position `index` among its new siblings and
   * renumbers those siblings. Identity (id) is unchanged. Chapters are top level; scenes need a chapter.
   * Returns the whole outline of the project.
   */
  move(id: string, parentId: string | null, index: number): OutlineItem[] {
    if (!Number.isInteger(index) || index < 0) throw new AppError('VALIDATION', 'Invalid position');
    return transaction(this.db, () => {
      const cur = get(this.db, 'SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', id);
      if (!cur) throw new AppError('NOT_FOUND', 'Document not found');
      const projectId = cur.project_id as string;
      if (cur.kind === 'chapter' && parentId !== null) throw new AppError('VALIDATION', 'A chapter cannot be nested');
      if (cur.kind === 'scene') {
        const parent = parentId ? get(this.db, 'SELECT project_id, kind FROM documents WHERE id = ? AND deleted_at IS NULL', parentId) : undefined;
        if (!parent || parent.project_id !== projectId || parent.kind !== 'chapter') {
          throw new AppError('VALIDATION', 'A scene must belong to a chapter in the same project');
        }
      }
      const siblings = all(this.db,
        'SELECT id FROM documents WHERE project_id = ? AND parent_id IS ? AND deleted_at IS NULL AND id <> ? ORDER BY order_key, created_at',
        projectId, parentId, id).map((r) => r.id as string);
      siblings.splice(Math.min(index, siblings.length), 0, id);
      siblings.forEach((sid, i) => {
        run(this.db, 'UPDATE documents SET parent_id=?, order_key=? WHERE id=?', parentId, String(i + 1).padStart(8, '0'), sid);
      });
      const ts = now();
      run(this.db, 'UPDATE documents SET updated_at=? WHERE id=?', ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, projectId);
      return this.outline(projectId);
    });
  }

  /** Recoverable delete. A chapter takes its scenes with it; they share one deletion timestamp. */
  softDelete(id: string): string[] {
    return transaction(this.db, () => {
      const cur = get(this.db, 'SELECT project_id FROM documents WHERE id = ? AND deleted_at IS NULL', id);
      if (!cur) throw new AppError('NOT_FOUND', 'Document not found');
      const ts = now();
      const ids = [id, ...all(this.db, 'SELECT id FROM documents WHERE parent_id = ? AND deleted_at IS NULL', id).map((r) => r.id as string)];
      for (const d of ids) run(this.db, 'UPDATE documents SET deleted_at=?, updated_at=? WHERE id=?', ts, ts, d);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.project_id as string);
      return ids;
    });
  }

  /** Restores a deleted document (and the scenes deleted with it) to the end of its sibling list. */
  restore(id: string): string[] {
    return transaction(this.db, () => {
      const cur = get(this.db, 'SELECT * FROM documents WHERE id = ? AND deleted_at IS NOT NULL', id);
      if (!cur) throw new AppError('NOT_FOUND', 'Nothing to restore');
      const parentId = (cur.parent_id as string | null) ?? null;
      if (parentId) {
        const p = get(this.db, 'SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', parentId);
        if (!p) throw new AppError('VALIDATION', 'Restore its chapter first');
      }
      const ts = now();
      const deletedAt = cur.deleted_at as string;
      const children = all(this.db, 'SELECT id FROM documents WHERE parent_id = ? AND deleted_at = ?', id, deletedAt).map((r) => r.id as string);
      run(this.db, 'UPDATE documents SET deleted_at=NULL, order_key=?, updated_at=? WHERE id=?',
        nextOrderKey(this.db, cur.project_id as string, parentId), ts, id);
      for (const c of children) run(this.db, 'UPDATE documents SET deleted_at=NULL, updated_at=? WHERE id=?', ts, c);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.project_id as string);
      return [id, ...children];
    });
  }

  /** Case-insensitive text search across titles and bodies of live documents in one project. */
  search(projectId: string, query: string, limit = 50): SearchHit[] {
    const q = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
    if (q.length < 1 || q.length > 200) return [];
    const rows = all(this.db,
      `SELECT id,project_id,kind,parent_id,order_key,title,word_count,revision,updated_at,derived_text
       FROM documents WHERE project_id = ? AND deleted_at IS NULL`, projectId);
    const text = new Map(rows.map((r) => [r.id as string, r.derived_text as string]));
    const hits: SearchHit[] = [];
    for (const d of orderTree(rows.map(rowToOutline))) {
      const body = text.get(d.id) ?? '';
      const at = body.toLocaleLowerCase().indexOf(q);
      if (at < 0 && !d.title.toLocaleLowerCase().includes(q)) continue;
      const start = Math.max(0, at - 40);
      const snippet = at < 0 ? '' : (start > 0 ? '…' : '') + body.slice(start, at + q.length + 60).replace(/\s+/g, ' ');
      hits.push({ documentId: d.id, title: d.title, kind: d.kind, snippet });
      if (hits.length >= limit) break;
    }
    return hits;
  }

  listRevisions(documentId: string): DocumentRevisionRecord[] {
    return all(this.db, 'SELECT * FROM document_revisions WHERE document_id = ? ORDER BY revision', documentId).map((r) => ({
      id: r.id as string,
      documentId: r.document_id as string,
      baseRevision: Number(r.base_revision),
      revision: Number(r.revision),
      title: r.title as string,
      snapshot: JSON.parse(r.snapshot_json as string) as EditorDoc,
      cause: r.cause as RevisionCause,
      createdAt: r.created_at as string
    }));
  }
}