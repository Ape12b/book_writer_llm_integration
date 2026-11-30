import { randomUUID } from 'node:crypto';
import {
  AppError, type ConversionNotice, type ConversionReport, type CreatedFromDocx, type EditorDoc, type ExportChapter, type ExportManuscript, type StoredConversionReport
} from '@nocturne/domain';
import type { ActRepository } from './acts';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { DocumentRepository, insertDocument } from './documents';
import type { ProjectRepository } from './projects';

export interface EditableProjectInput {
  itemId: string;
  title: string;
  author: string;
  chapters: { title: string; editorJson: EditorDoc }[];
  report: ConversionReport;
  editableNotices: ConversionNotice[];
  /** Makes a repeated click return the project the first click made. */
  clientRequestId?: string;
}

const MAX_CHAPTERS = 5000;

function toStored(r: Row): StoredConversionReport {
  return {
    projectId: r.project_id as string,
    libraryItemId: r.library_item_id as string,
    sourceId: r.source_id as string,
    sourceRevision: Number(r.source_revision),
    originalName: r.original_name as string,
    createdAt: r.created_at as string,
    report: JSON.parse(r.report_json as string) as ConversionReport,
    editableNotices: JSON.parse(r.editable_notices_json as string) as ConversionNotice[]
  };
}

/**
 * Projects created from a preserved DOCX (L11). Creating one only reads the Library item and its source row; the stored
 * original is never written. The project, its chapters and the report commit together or not at all.
 */
export class ConversionRepository {
  constructor(private readonly db: Db, private readonly projects: ProjectRepository, private readonly documents: DocumentRepository) {}

  reportFor(projectId: string): StoredConversionReport | null {
    const r = get(this.db, 'SELECT * FROM conversion_reports WHERE project_id = ?', projectId);
    return r ? toStored(r) : null;
  }

  /** Reports of every project made from this Library item, newest first. */
  forItem(itemId: string): StoredConversionReport[] {
    return all(this.db, 'SELECT * FROM conversion_reports WHERE library_item_id = ? ORDER BY created_at DESC', itemId).map(toStored);
  }

  createProject(input: EditableProjectInput): CreatedFromDocx {
    if (input.chapters.length < 1 || input.chapters.length > MAX_CHAPTERS) throw new AppError('VALIDATION', 'The document has no chapters to create');
    return transaction(this.db, () => {
      const src = get(this.db,
        `SELECT li.id, li.format, s.id AS sid, s.source_revision AS srev, s.original_name AS name
         FROM library_items li JOIN source_files s ON s.id = li.source_id
         WHERE li.id = ? AND li.kind = 'imported' AND li.deleted_at IS NULL AND s.deleted_at IS NULL`, input.itemId);
      if (!src) throw new AppError('NOT_FOUND', 'This document is not in the Library');
      if (src.format !== 'docx') throw new AppError('UNSUPPORTED_FORMAT', 'Only Word (DOCX) documents can be turned into an editable project');
      const originalName = src.name as string;
      const created = this.projects.create({
        title: input.title,
        author: input.author,
        synopsis: `Created from the Word file “${originalName}” on ${now().slice(0, 10)}. The original file is kept in the Library; the conversion report lists what could not be carried over.`,
        clientRequestId: input.clientRequestId
      });
      const existing = this.reportFor(created.project.id);
      if (existing) {
        const outline = this.documents.outline(created.project.id);
        return { projectId: created.project.id, firstDocumentId: created.firstDocumentId, chapters: outline.filter((d) => d.kind === 'chapter').length, stored: existing };
      }
      const [first, ...rest] = input.chapters;
      this.documents.save({ id: created.firstDocumentId, expectedRevision: 1, title: first!.title, editorJson: first!.editorJson, cause: 'import' });
      for (const c of rest) insertDocument(this.db, { projectId: created.project.id, kind: 'chapter', parentId: null, title: c.title, editorJson: c.editorJson, cause: 'import' });
      const ts = now();
      run(this.db,
        `INSERT INTO conversion_reports (id, project_id, library_item_id, source_id, source_revision, original_name, report_json, editable_notices_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        randomUUID(), created.project.id, input.itemId, src.sid as string, Number(src.srev), originalName,
        JSON.stringify(input.report), JSON.stringify(input.editableNotices), ts);
      return {
        projectId: created.project.id, firstDocumentId: created.firstDocumentId, chapters: input.chapters.length,
        stored: this.reportFor(created.project.id)!
      };
    });
  }
}

/**
 * The saved revisions of a project's chapters and scenes in manuscript order, for DOCX and EPUB export. The order comes from the one
 * domain ordering function (via inOrder): acts and chapters in no act interleaved as in the outline, each act followed by its chapters.
 * Acts without chapters are counted, not written.
 */
export function loadExportManuscript(projects: ProjectRepository, documents: DocumentRepository, projectId: string, acts: ActRepository): ExportManuscript {
  const project = projects.get(projectId);
  const docs = documents.inOrder(projectId);
  const actRows = acts.list(projectId);
  const actById = new Map(actRows.map((a) => [a.id, a]));
  const chapters: ExportChapter[] = [];
  const inAct = new Map<string, ExportChapter[]>();
  const order: ({ type: 'chapter'; chapter: ExportChapter } | { type: 'act'; id: string })[] = [];
  let current: ExportChapter | null = null;
  for (const d of docs) {
    if (d.kind === 'chapter') {
      current = { id: d.id, title: d.title, doc: d.editorJson, scenes: [] };
      if (d.actId && actById.has(d.actId)) {
        if (!inAct.has(d.actId)) { inAct.set(d.actId, []); order.push({ type: 'act', id: d.actId }); }
        inAct.get(d.actId)!.push(current);
      } else { chapters.push(current); order.push({ type: 'chapter', chapter: current }); }
    } else if (current && d.parentId === current.id) current.scenes.push({ id: d.id, title: d.title, doc: d.editorJson });
  }
  const exportActs = actRows.filter((a) => inAct.has(a.id)).map((a) => ({ id: a.id, title: a.title, chapters: inAct.get(a.id)! }));
  const byId = new Map(exportActs.map((a) => [a.id, a]));
  const top = order.map((o) => (o.type === 'chapter' ? o : { type: 'act' as const, act: byId.get(o.id)! }));
  const modifiedAt = docs.reduce((m, d) => (d.updatedAt > m ? d.updatedAt : m), project.updatedAt);
  return { projectId, title: project.title, author: project.author, chapters, acts: exportActs, top, emptyActs: actRows.length - exportActs.length, modifiedAt };
}
