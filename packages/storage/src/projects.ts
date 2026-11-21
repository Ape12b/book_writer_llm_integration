import { randomUUID } from 'node:crypto';
import {
  AppError, PROJECT_STATUSES, emptyEditorDoc,
  type Project, type ProjectOrigin, type ProjectStatus
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { insertDocument } from './documents';

export function rowToProject(r: Row): Project {
  return {
    id: r.id as string,
    title: r.title as string,
    author: r.author as string,
    synopsis: r.synopsis as string,
    status: r.status as ProjectStatus,
    origin: r.origin as ProjectOrigin,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision),
    deletedAt: (r.deleted_at as string | null) ?? null
  };
}

export interface CreateProjectInput {
  title: string;
  author?: string;
  synopsis?: string;
  origin?: ProjectOrigin;
  /** Optional idempotency key so a double click cannot create two projects. */
  clientRequestId?: string;
}

export interface CreatedProject {
  project: Project;
  libraryItemId: string;
  firstDocumentId: string;
}

function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') throw new AppError('VALIDATION', 'Title is required');
  const t = title.trim();
  if (t.length < 1 || t.length > 300) throw new AppError('VALIDATION', 'Title must be 1 to 300 characters');
  return t;
}

export class ProjectRepository {
  constructor(private readonly db: Db) {}

  create(input: CreateProjectInput): CreatedProject {
    const title = cleanTitle(input.title);
    const author = (input.author ?? '').trim().slice(0, 300);
    const synopsis = (input.synopsis ?? '').slice(0, 20_000);
    return transaction(this.db, () => {
      if (input.clientRequestId) {
        const existing = get(this.db, 'SELECT * FROM projects WHERE client_request_id = ?', input.clientRequestId);
        if (existing) {
          const item = get(this.db, 'SELECT id FROM library_items WHERE project_id = ?', existing.id as string);
          const doc = get(this.db, `SELECT id FROM documents WHERE project_id = ? ORDER BY order_key LIMIT 1`, existing.id as string);
          return { project: rowToProject(existing), libraryItemId: item!.id as string, firstDocumentId: doc!.id as string };
        }
      }
      const id = randomUUID();
      const ts = now();
      run(this.db,
        `INSERT INTO projects (id,title,author,synopsis,status,origin,client_request_id,created_at,updated_at,revision)
         VALUES (?,?,?,?, 'draft', ?, ?, ?, ?, 1)`,
        id, title, author, synopsis, input.origin ?? 'user', input.clientRequestId ?? null, ts, ts);
      const libraryItemId = randomUUID();
      run(this.db,
        `INSERT INTO library_items (id,kind,title,author,format,project_id,created_at,updated_at,revision)
         VALUES (?, 'authored', ?, ?, 'nocturne', ?, ?, ?, 1)`,
        libraryItemId, title, author, id, ts, ts);
      const first = insertDocument(this.db, {
        projectId: id, kind: 'chapter', parentId: null, title: 'Chapter 1',
        editorJson: emptyEditorDoc(randomUUID()), cause: 'manual'
      });
      return { project: rowToProject(get(this.db, 'SELECT * FROM projects WHERE id = ?', id)!), libraryItemId, firstDocumentId: first.id };
    });
  }

  get(id: string): Project {
    const r = get(this.db, 'SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL', id);
    if (!r) throw new AppError('NOT_FOUND', 'Project not found');
    return rowToProject(r);
  }

  list(opts: { includeArchived?: boolean } = {}): Project[] {
    const sql = opts.includeArchived
      ? 'SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC'
      : "SELECT * FROM projects WHERE deleted_at IS NULL AND status <> 'archived' ORDER BY updated_at DESC";
    return all(this.db, sql).map(rowToProject);
  }

  /** Rename / change synopsis / status (archive = status 'archived'). Uses expected-revision. */
  update(id: string, expectedRevision: number,
    patch: Partial<Pick<Project, 'title' | 'author' | 'synopsis' | 'status'>>): Project {
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) {
        throw new AppError('CONFLICT', 'Project was changed elsewhere', { currentRevision: cur.revision });
      }
      const title = patch.title === undefined ? cur.title : cleanTitle(patch.title);
      const status = patch.status ?? cur.status;
      if (!PROJECT_STATUSES.includes(status)) throw new AppError('VALIDATION', 'Invalid status');
      const author = (patch.author ?? cur.author).slice(0, 300);
      const synopsis = (patch.synopsis ?? cur.synopsis).slice(0, 20_000);
      const ts = now();
      run(this.db, 'UPDATE projects SET title=?, author=?, synopsis=?, status=?, updated_at=?, revision=revision+1 WHERE id=?',
        title, author, synopsis, status, ts, id);
      // The authored Library entry mirrors title/author; content stays in the project.
      run(this.db, 'UPDATE library_items SET title=?, author=?, updated_at=?, revision=revision+1 WHERE project_id=?',
        title, author, ts, id);
      return this.get(id);
    });
  }
}