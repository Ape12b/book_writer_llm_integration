// Persisted word counts (NF-01, refinement task 16). DERIVED data only: `document_counts` is never authoritative content and can be dropped and
// rebuilt from `documents.editor_json` at any time (docs/DATA_CONTRACTS.md "Counting contract", "Persisted counts").
//
// Design decisions (each one explained where it matters):
//  * Stored per document only. Chapter / act / project totals are aggregated on read with `aggregateManuscript` (the same roll-up `countManuscript`
//    uses, over `orderManuscript`). A total can therefore never go stale on its own: moving a chapter, creating an act, deleting or restoring an act
//    or a document changes the aggregation input, not any stored number.
//  * Updated IN THE SAME TRANSACTION as the document write (`insertDocument`, `DocumentRepository.save`). Every content writer (autosave, replace-all and
//    its undo, accepted proposals and their undo, staging apply, DOCX create-editable-project, scene-from-note promotion, the demo) goes through those two
//    functions, so there is no post-commit step that could be lost by a crash between "document committed" and "count updated".
//  * The derived write runs in its own savepoint and its failure does NOT fail the user's save: the document commits, the count row keeps its older
//    `source_revision`, and the read side reports that document stale (revision differs). A missed or failed update is therefore always visible as
//    stale, never wrong-and-fresh. A rebuild repairs it.
//  * Fresh means: row exists, `source_revision` == the document's current revision, `rules_version` == COUNT_RULES_VERSION (classifyCount).
//  * Delete / restore of documents and acts, and project removal, write nothing here: rows are keyed by document and a soft-deleted document keeps its
//    row (revision unchanged), so a restore is fresh again immediately. Which documents count is decided at read time by `aggregateManuscript`.
//  * Rebuild refreshes the derived `documents.word_count` column too (never the revision, content or updated_at). See `refreshWordCount`.
import {
  AppError, COUNT_RULES_VERSION, aggregateManuscript, classifyCount, countDocumentWords, overallCountsState, isEditorDoc,
  type CountedDocument, type DocumentCountFreshness, type DocumentKind, type EditorDoc, type PersistedCountRow, type WordCountsView
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';

export interface DocumentCountInput { documentId: string; projectId: string; kind: DocumentKind; ownWords: number; revision: number }

/** Writes (or replaces) the derived row of one document. Plain SQL, no clock but the one passed in. */
export function writeDocumentCount(db: Db, c: DocumentCountInput, ts: string): void {
  run(db,
    `INSERT INTO document_counts (document_id, project_id, kind, own_words, source_revision, rules_version, computed_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(document_id) DO UPDATE SET project_id=excluded.project_id, kind=excluded.kind, own_words=excluded.own_words,
       source_revision=excluded.source_revision, rules_version=excluded.rules_version, computed_at=excluded.computed_at`,
    c.documentId, c.projectId, c.kind, c.ownWords, c.revision, COUNT_RULES_VERSION, ts);
}

/**
 * Called by the document writers inside their transaction, after the document row is written. Its own savepoint: if this write fails the document
 * write still commits and the count stays stale (older revision), see the header. `onError` lets a caller or a test observe the failure.
 */
export function recordDocumentCount(db: Db, c: DocumentCountInput, ts: string): void {
  try {
    transaction(db, () => writeDocumentCount(db, c, ts));
  } catch (err) {
    countUpdateErrors.push(String(err));
    if (countUpdateErrors.length > 20) countUpdateErrors.shift();
  }
}
/** The most recent derived-count write failures in this process (diagnostics and tests; not persisted). */
export const countUpdateErrors: string[] = [];

export interface RebuildOutcome {
  projectId: string;
  /** Documents recounted (the whole project in mode 'all'; only stale ones in mode 'stale'). */
  recounted: number;
  /** Documents whose stored `word_count` column differed and was refreshed (hard-break fix). */
  wordCountsRefreshed: number;
  orphansRemoved: number;
  cancelled: boolean;
}
export interface RebuildOptions {
  /** 'all' recounts every document of the project (the user's Rebuild); 'stale' only the ones that are not fresh (startup, rules change). */
  mode?: 'all' | 'stale';
  signal?: AbortSignal;
  /** Documents per transaction. Between batches the event loop is yielded and cancellation is checked. */
  batchSize?: number;
}

const yieldLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

interface Running { done: number; total: number; controller: AbortController; promise: Promise<RebuildOutcome> }

export class CountRepository {
  private readonly running = new Map<string, Running>();
  private readonly lastError = new Map<string, string>();
  private closed = false;

  constructor(private readonly db: Db) {}

  /** The aggregated counts of a project from the stored rows, with the freshness of each document. Read-only; never recounts. */
  wordCounts(projectId: string): WordCountsView {
    if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) throw new AppError('NOT_FOUND', 'Project not found');
    const docs = all(this.db,
      `SELECT d.id, d.kind, d.parent_id, d.act_id, d.order_key, d.title, d.revision, d.deleted_at,
              c.own_words, c.source_revision, c.rules_version, c.computed_at
       FROM documents d LEFT JOIN document_counts c ON c.document_id = d.id WHERE d.project_id = ?`, projectId);
    const stored = new Map<string, PersistedCountRow | null>();
    const counted: CountedDocument[] = docs.map((r) => {
      const row = rowToPersisted(r);
      stored.set(r.id as string, row);
      return {
        id: r.id as string, kind: r.kind as DocumentKind, parentId: (r.parent_id as string | null) ?? null, actId: (r.act_id as string | null) ?? null,
        orderKey: r.order_key as string, title: r.title as string, revision: Number(r.revision), deletedAt: (r.deleted_at as string | null) ?? null,
        ownWords: row ? row.ownWords : 0
      };
    });
    const acts = all(this.db, 'SELECT id, position, title, revision, deleted_at FROM acts WHERE project_id = ?', projectId).map((r) => ({
      id: r.id as string, position: Number(r.position), title: r.title as string, revision: Number(r.revision), deletedAt: (r.deleted_at as string | null) ?? null
    }));
    const counts = aggregateManuscript(counted, acts);
    const freshness: DocumentCountFreshness[] = [];
    let computedAt: string | null = null;
    for (const it of counts.items) {
      if (it.kind === 'act') continue;
      const row = stored.get(it.id) ?? null;
      const f = classifyCount(row, it.sourceRevision);
      freshness.push({ id: it.id, state: f.state, reason: f.reason, countedRevision: row ? row.sourceRevision : null, currentRevision: it.sourceRevision, computedAt: row ? row.computedAt : null });
      if (row && (computedAt === null || row.computedAt > computedAt)) computedAt = row.computedAt;
    }
    const run_ = this.running.get(projectId);
    return {
      projectId, rulesVersion: COUNT_RULES_VERSION,
      state: overallCountsState(freshness, run_ !== undefined),
      counts, documents: freshness, staleCount: freshness.filter((f) => f.state === 'stale').length, computedAt,
      rebuild: run_ ? { done: run_.done, total: run_.total } : null,
      lastRebuildError: this.lastError.get(projectId) ?? null
    };
  }

  /** Starts a rebuild in the background (returns at once). A second request for the same project joins the running one. */
  startRebuild(projectId: string, mode: 'all' | 'stale' = 'all'): 'started' | 'running' {
    if (this.closed) throw new AppError('STORAGE', 'The catalog is closed');
    if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) throw new AppError('NOT_FOUND', 'Project not found');
    if (this.running.has(projectId)) return 'running';
    this.lastError.delete(projectId);
    const controller = new AbortController();
    const entry: Running = { done: 0, total: 0, controller, promise: undefined as unknown as Promise<RebuildOutcome> };
    // Registered before the first await so a second call in the same tick joins this one.
    this.running.set(projectId, entry);
    entry.promise = this.rebuild(projectId, { mode, signal: controller.signal }, entry).catch((err: unknown) => {
      this.lastError.set(projectId, err instanceof Error ? err.message : String(err));
      return { projectId, recounted: 0, wordCountsRefreshed: 0, orphansRemoved: 0, cancelled: false };
    }).finally(() => { this.running.delete(projectId); });
    return 'started';
  }

  cancelRebuild(projectId: string): boolean {
    const r = this.running.get(projectId);
    if (!r) return false;
    r.controller.abort();
    return true;
  }

  /** Resolves when no rebuild is running (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running.values()].map((r) => r.promise));
  }

  /**
   * Startup and rules-change catch-up: rebuilds, one project at a time in the background, every project that has any document without a fresh
   * row. "Marking stale first" is inherent: a row with another rules version already reads as stale, so counts are never presented as fresh while
   * this runs (the state is 'rebuilding' / 'partiallyStale'). Returns when done.
   */
  async catchUp(): Promise<void> {
    for (const p of all(this.db, 'SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY created_at, id')) {
      if (this.closed) return;
      const n = Number(get(this.db,
        `SELECT count(*) AS n FROM documents d LEFT JOIN document_counts c ON c.document_id = d.id
         WHERE d.project_id = ? AND (c.document_id IS NULL OR c.source_revision <> d.revision OR c.rules_version <> ?)`, p.id as string, COUNT_RULES_VERSION)!.n);
      if (n === 0) continue;
      this.startRebuild(p.id as string, 'stale');
      await this.running.get(p.id as string)?.promise;
    }
  }

  /** Stops running rebuilds and refuses new ones. Called before the database is closed. */
  dispose(): void {
    this.closed = true;
    for (const r of this.running.values()) r.controller.abort();
  }

  /**
   * Recounts documents of a project in batches (each batch one transaction, the event loop yielded and cancellation checked between batches), so a
   * big project neither blocks the app nor loses finished work when cancelled: finished batches stay, the rest stays stale. Idempotent: running it
   * again gives the same rows (only `computed_at` moves). A save during a rebuild is safe: each batch reads the current row inside its transaction.
   * The progress object is internal (used by startRebuild); direct callers get the outcome.
   */
  async rebuild(projectId: string, options: RebuildOptions = {}, progress?: { done: number; total: number }): Promise<RebuildOutcome> {
    const mode = options.mode ?? 'all';
    const batch = Math.max(1, options.batchSize ?? 100);
    const stateOf = (r: Row): boolean => classifyCount(rowToPersisted(r), Number(r.revision)).state === 'fresh';
    const listed = all(this.db,
      `SELECT d.id, d.revision, c.own_words, c.source_revision, c.rules_version, c.computed_at
       FROM documents d LEFT JOIN document_counts c ON c.document_id = d.id WHERE d.project_id = ? ORDER BY d.id`, projectId);
    const todo = (mode === 'all' ? listed : listed.filter((r) => !stateOf(r))).map((r) => r.id as string);
    if (progress) { progress.total = todo.length; progress.done = 0; }
    const outcome: RebuildOutcome = { projectId, recounted: 0, wordCountsRefreshed: 0, orphansRemoved: 0, cancelled: false };
    for (let i = 0; i < todo.length; i += batch) {
      if (this.closed || options.signal?.aborted) { outcome.cancelled = true; return outcome; }
      const ids = todo.slice(i, i + batch);
      transaction(this.db, () => {
        for (const id of ids) {
          const r = get(this.db, 'SELECT id, project_id, kind, editor_json, revision, word_count FROM documents WHERE id = ?', id);
          if (!r) continue;
          const doc = JSON.parse(r.editor_json as string) as unknown;
          if (!isEditorDoc(doc)) throw new AppError('STORAGE', 'A document body could not be read while counting', { documentId: id });
          const words = countDocumentWords(doc as EditorDoc);
          writeDocumentCount(this.db, { documentId: id, projectId, kind: r.kind as DocumentKind, ownWords: words, revision: Number(r.revision) }, now());
          outcome.recounted++;
          if (refreshWordCount(this.db, id, Number(r.revision), Number(r.word_count), words)) outcome.wordCountsRefreshed++;
        }
      });
      if (progress) progress.done = Math.min(todo.length, i + ids.length);
      await yieldLoop();
    }
    if (this.closed || options.signal?.aborted) { outcome.cancelled = true; return outcome; }
    outcome.orphansRemoved = run(this.db,
      'DELETE FROM document_counts WHERE project_id = ? AND document_id NOT IN (SELECT id FROM documents WHERE project_id = ?)', projectId, projectId);
    return outcome;
  }
}

/**
 * The hard-break fix. `documents.word_count` is a derived cache of the body; before task 15 aligned the tokenizer a body with hard breaks could
 * have been stored with a different number. A recount rewrites ONLY that column and only when it differs, guarded by the revision the body was read
 * at: no content, title, revision or updated_at changes (so no editor conflict and no new revision snapshot). Returns whether it changed.
 */
export function refreshWordCount(db: Db, documentId: string, revision: number, stored: number, counted: number): boolean {
  if (stored === counted) return false;
  return run(db, 'UPDATE documents SET word_count = ? WHERE id = ? AND revision = ?', counted, documentId, revision) === 1;
}

function rowToPersisted(r: Row): PersistedCountRow | null {
  if (r.source_revision === null || r.source_revision === undefined) return null;
  return { ownWords: Number(r.own_words), sourceRevision: Number(r.source_revision), rulesVersion: Number(r.rules_version), computedAt: r.computed_at as string };
}
