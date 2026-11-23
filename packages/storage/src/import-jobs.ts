import {
  type DuplicateRef, type ImportFailure, type ImportFailureKind, type ImportJob, type ImportJobState, type ImportStage
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run } from './db';

export interface JobRow extends ImportJob {
  sourcePath: string;
  allowDuplicate: boolean;
  managedPath: string | null;
  sourceId: string | null;
}

function parseDuplicates(json: unknown): DuplicateRef[] {
  try {
    const v = JSON.parse(String(json)) as unknown;
    return Array.isArray(v) ? (v as DuplicateRef[]) : [];
  } catch {
    return [];
  }
}

function rowToJob(r: Row): JobRow {
  const failure: ImportFailure | null = r.failure_kind
    ? { kind: r.failure_kind as ImportFailureKind, message: String(r.failure_message ?? '') }
    : null;
  return {
    id: r.id as string,
    fileName: r.file_name as string,
    state: r.state as ImportJobState,
    stage: r.stage as ImportStage,
    bytesDone: Number(r.bytes_done),
    bytesTotal: Number(r.bytes_total),
    failure,
    duplicates: parseDuplicates(r.duplicate_json),
    itemId: (r.item_id as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    sourcePath: r.source_path as string,
    allowDuplicate: Number(r.allow_duplicate) === 1,
    managedPath: (r.managed_path as string | null) ?? null,
    sourceId: (r.source_id as string | null) ?? null
  };
}

export interface JobPatch {
  state?: ImportJobState;
  stage?: ImportStage;
  bytesDone?: number;
  bytesTotal?: number;
  allowDuplicate?: boolean;
  managedPath?: string | null;
  sourceId?: string | null;
  itemId?: string | null;
  sourcePath?: string;
  failure?: ImportFailure | null;
  duplicates?: DuplicateRef[];
}

/** Persistent journal of import attempts (migration 3). The importer's source of truth for state across restarts. */
export class ImportJobRepository {
  constructor(private readonly db: Db) {}

  create(id: string, sourcePath: string, fileName: string, allowDuplicate = false): JobRow {
    const ts = now();
    run(this.db,
      `INSERT INTO import_jobs (id,source_path,file_name,state,stage,allow_duplicate,created_at,updated_at)
       VALUES (?,?,?,'running','queued',?,?,?)`, id, sourcePath, fileName, allowDuplicate ? 1 : 0, ts, ts);
    return this.get(id)!;
  }

  get(id: string): JobRow | undefined {
    const r = get(this.db, 'SELECT * FROM import_jobs WHERE id = ?', id);
    return r ? rowToJob(r) : undefined;
  }

  list(): JobRow[] {
    return all(this.db, 'SELECT * FROM import_jobs ORDER BY created_at, rowid').map(rowToJob);
  }

  update(id: string, p: JobPatch): void {
    const sets: string[] = ['updated_at = ?'];
    const vals: (string | number | null)[] = [now()];
    const add = (col: string, v: string | number | null): void => { sets.push(`${col} = ?`); vals.push(v); };
    if (p.state !== undefined) add('state', p.state);
    if (p.stage !== undefined) add('stage', p.stage);
    if (p.bytesDone !== undefined) add('bytes_done', p.bytesDone);
    if (p.bytesTotal !== undefined) add('bytes_total', p.bytesTotal);
    if (p.allowDuplicate !== undefined) add('allow_duplicate', p.allowDuplicate ? 1 : 0);
    if (p.managedPath !== undefined) add('managed_path', p.managedPath);
    if (p.sourceId !== undefined) add('source_id', p.sourceId);
    if (p.itemId !== undefined) add('item_id', p.itemId);
    if (p.sourcePath !== undefined) add('source_path', p.sourcePath);
    if (p.failure !== undefined) {
      add('failure_kind', p.failure?.kind ?? null);
      add('failure_message', p.failure?.message ?? null);
    }
    if (p.duplicates !== undefined) add('duplicate_json', JSON.stringify(p.duplicates));
    run(this.db, `UPDATE import_jobs SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
  }

  delete(id: string): void {
    run(this.db, 'DELETE FROM import_jobs WHERE id = ?', id);
  }
}
