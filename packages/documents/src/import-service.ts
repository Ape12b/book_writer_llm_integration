import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  AppError, MAX_IMPORT_BYTES, type ImportFailure, type ImportFailureKind, type ImportJob, type ImportStage
} from '@nocturne/domain';
import { sanitizeFilename, transaction, type Store } from '@nocturne/storage';
import { detectDocument } from './detect';
import { failureKindOf } from './errors';

const MAX_FILES_PER_BATCH = 50;

/** What the user can do about each kind of failure. The reason from the failing step is put in front of it. */
const ADVICE: Record<ImportFailureKind, string> = {
  missing_file: 'Check that the file still exists and is not open in another program, then retry.',
  parse_error: 'The file may be damaged. Download or export it again, or open and re-save it in its original program, then import it again.',
  unsupported_format: 'Nocturne imports unencrypted EPUB, PDF and DOCX files. Convert the book to one of those formats and import it again.',
  encrypted: 'Nocturne does not remove passwords or DRM. Import an unprotected copy that you have the right to use.',
  too_large: 'Files larger than 1 GiB are not imported.',
  unsafe_archive: 'The file was not imported because its internal structure is unsafe. Use a different copy of the book.',
  storage_failure: 'Nothing was added to your Library. Free some disk space or check the data folder, then retry.',
  interrupted: 'Nocturne was closed during this import. Nothing was added to your Library. Retry to import it again.'
};

export function describeFailure(kind: ImportFailureKind, reason: string): ImportFailure {
  const r = reason.replace(/\.+$/, '');
  return { kind, message: r ? `${r}. ${ADVICE[kind]}` : ADVICE[kind] };
}

export interface ImportHooks {
  /** Awaited before each chunk of the source is read. Test seam: pause or cancel at an exact byte count. */
  beforeChunk?: (jobId: string, bytesDone: number) => Promise<void> | void;
  /** Called after each step succeeds. Throwing simulates a failure at that point. */
  atStage?: (jobId: string, step: 'copied' | 'inspected' | 'renamed') => void;
}

export interface ImportServiceOptions {
  maxBytes?: number;
  chunkSize?: number;
}

interface LiveJob {
  controller: AbortController;
  stage: ImportStage;
  bytesDone: number;
  bytesTotal: number;
}

/**
 * Imports books into the Library (L02, L03, L13).
 *
 * One job runs at a time. The chosen file is only read. Its bytes are streamed into a temp file inside the data
 * directory while being hashed; the temp file is inspected there; only then is it renamed to its managed path and
 * the catalog rows written in a single transaction. The job journal row names the managed path before the rename,
 * so a crash between rename and commit is cleaned up on the next start. Any failure removes the temp and managed
 * file, leaving no catalog row, so a retry cannot produce duplicate partial data.
 */
export class ImportService {
  readonly hooks: ImportHooks = {};
  private readonly live = new Map<string, LiveJob>();
  private readonly queue: string[] = [];
  private pumping = false;
  private idle: (() => void)[] = [];
  private readonly maxBytes: number;
  private readonly chunkSize: number | undefined;

  constructor(private readonly store: Store, opts: ImportServiceOptions = {}) {
    this.maxBytes = opts.maxBytes ?? MAX_IMPORT_BYTES;
    this.chunkSize = opts.chunkSize;
  }

  /**
   * Marks imports that were running when the app stopped as failed and removes a managed file that was renamed
   * into place but never committed to the catalog. Temp files are removed by `openStore`.
   */
  recoverInterrupted(): { jobs: number; filesRemoved: number } {
    let jobs = 0;
    let filesRemoved = 0;
    for (const j of this.store.importJobs.list()) {
      if (j.state !== 'running') continue;
      if (j.managedPath?.startsWith('originals/') && !this.store.library.ownsPath(j.managedPath) && this.store.files.exists(j.managedPath)) {
        this.store.files.deleteFile(j.managedPath);
        filesRemoved++;
      }
      this.store.importJobs.update(j.id, { state: 'failed', stage: 'done', failure: describeFailure('interrupted', 'The import was interrupted') });
      jobs++;
    }
    return { jobs, filesRemoved };
  }

  list(): ImportJob[] {
    return this.store.importJobs.list().map((j) => this.snapshot(j.id));
  }

  /** Queues one job per path. Paths come from the native file picker in the main process, never from the renderer. */
  start(paths: readonly string[], opts: { allowDuplicate?: boolean } = {}): ImportJob[] {
    if (paths.length > MAX_FILES_PER_BATCH) throw new AppError('VALIDATION', `Import at most ${MAX_FILES_PER_BATCH} files at a time`);
    const ids: string[] = [];
    for (const p of paths) {
      const id = randomUUID();
      this.store.importJobs.create(id, p, basename(p) || 'file', opts.allowDuplicate === true);
      this.queue.push(id);
      ids.push(id);
    }
    void this.pump();
    return ids.map((id) => this.snapshot(id));
  }

  /** Re-runs a job that failed, was cancelled or stopped on a duplicate. `allowDuplicate` imports another copy. */
  retry(jobId: string, opts: { allowDuplicate?: boolean } = {}): ImportJob {
    const job = this.store.importJobs.get(jobId);
    if (!job) throw new AppError('NOT_FOUND', 'Import not found');
    if (job.state === 'running' || job.state === 'succeeded') throw new AppError('VALIDATION', 'This import cannot be retried');
    this.store.importJobs.update(jobId, {
      state: 'running', stage: 'queued', bytesDone: 0, bytesTotal: 0, failure: null, duplicates: [], managedPath: null, sourceId: null,
      allowDuplicate: opts.allowDuplicate === true || job.allowDuplicate
    });
    this.queue.push(jobId);
    void this.pump();
    return this.snapshot(jobId);
  }

  cancel(jobId: string): ImportJob {
    const job = this.store.importJobs.get(jobId);
    if (!job) throw new AppError('NOT_FOUND', 'Import not found');
    if (job.state !== 'running') return this.snapshot(jobId);
    const live = this.live.get(jobId);
    if (live) {
      live.controller.abort();
    } else {
      const i = this.queue.indexOf(jobId);
      if (i >= 0) this.queue.splice(i, 1);
      this.store.importJobs.update(jobId, { state: 'cancelled', stage: 'done' });
    }
    return this.snapshot(jobId);
  }

  /** Removes a finished job from the list. Nothing else changes. */
  dismiss(jobId: string): void {
    const job = this.store.importJobs.get(jobId);
    if (!job) return;
    if (job.state === 'running') throw new AppError('VALIDATION', 'Cancel the import before dismissing it');
    this.store.importJobs.delete(jobId);
  }

  /** Resolves when no job is queued or running. */
  whenIdle(): Promise<void> {
    if (!this.pumping && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  private snapshot(id: string): ImportJob {
    const j = this.store.importJobs.get(id)!;
    const live = this.live.get(id);
    return {
      id: j.id, fileName: j.fileName, state: j.state,
      stage: live?.stage ?? j.stage,
      bytesDone: live?.bytesDone ?? j.bytesDone,
      bytesTotal: live?.bytesTotal ?? j.bytesTotal,
      failure: j.failure, duplicates: j.duplicates, itemId: j.itemId, createdAt: j.createdAt, updatedAt: j.updatedAt
    };
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const id = this.queue.shift()!;
        try {
          await this.run(id);
        } catch (err) {
          console.error('[import] unexpected failure', err instanceof Error ? err.name : 'error');
        }
      }
    } finally {
      this.pumping = false;
      for (const r of this.idle.splice(0)) r();
    }
  }

  private setStage(id: string, stage: ImportStage): void {
    const live = this.live.get(id);
    if (live) live.stage = stage;
    this.store.importJobs.update(id, { stage });
  }

  private async run(id: string): Promise<void> {
    const job = this.store.importJobs.get(id);
    if (!job || job.state !== 'running') return;
    const live: LiveJob = { controller: new AbortController(), stage: 'reading', bytesDone: 0, bytesTotal: 0 };
    this.live.set(id, live);
    const { files, library, importJobs } = this.store;
    const tmpRel = `originals/.import-${id}.tmp`;
    let finalRel: string | null = null;
    let committed = false;
    try {
      this.setStage(id, 'reading');
      const copy = await files.copyIn(job.sourcePath, tmpRel, {
        maxBytes: this.maxBytes,
        chunkSize: this.chunkSize,
        signal: live.controller.signal,
        onProgress: (done, total) => { live.bytesDone = done; live.bytesTotal = total; },
        beforeChunk: (done) => this.hooks.beforeChunk?.(id, done)
      });
      importJobs.update(id, { bytesDone: copy.size, bytesTotal: copy.size });
      this.hooks.atStage?.(id, 'copied');

      this.setStage(id, 'checking');
      const duplicates = library.findDuplicates(copy.contentHash);
      if (duplicates.length > 0 && !job.allowDuplicate) {
        files.deleteFile(tmpRel);
        importJobs.update(id, { state: 'duplicate', stage: 'done', duplicates });
        return;
      }

      this.setStage(id, 'inspecting');
      const detected = detectDocument(files.resolve(tmpRel), job.fileName);
      this.hooks.atStage?.(id, 'inspected');
      if (live.controller.signal.aborted) throw new AppError('CANCELLED', 'Import cancelled');

      // Point of no return: from here the import completes (a cancel request is ignored).
      this.setStage(id, 'saving');
      const sourceId = randomUUID();
      const itemId = randomUUID();
      const safeName = sanitizeFilename(job.fileName);
      const plain = `originals/${copy.contentHash}/${safeName}`;
      finalRel = files.exists(plain) || library.ownsPath(plain) ? `originals/${copy.contentHash}/${sourceId}/${safeName}` : plain;
      importJobs.update(id, { managedPath: finalRel, sourceId, itemId });
      files.commit(tmpRel, finalRel);
      this.hooks.atStage?.(id, 'renamed');
      transaction(this.store.db, () => {
        library.createImported({
          itemId, sourceId, title: detected.title, author: detected.author, format: detected.format,
          contentHash: copy.contentHash, originalName: job.fileName, managedPath: finalRel!, mediaType: detected.mediaType,
          byteSize: copy.size, originalModifiedAt: copy.modifiedAt, metadata: detected.metadata
        });
        importJobs.update(id, { state: 'succeeded', stage: 'done', itemId, sourcePath: '', failure: null, duplicates: [] });
      });
      committed = true;
    } catch (err) {
      try { files.deleteFile(tmpRel); } catch { /* temp is also removed on the next start */ }
      if (finalRel && !committed) {
        try { files.deleteFile(finalRel); } catch { /* recoverInterrupted removes it if the row still says running */ }
      }
      if (err instanceof AppError && err.code === 'CANCELLED') {
        importJobs.update(id, { state: 'cancelled', stage: 'done', managedPath: null, failure: null });
      } else {
        const kind = failureKindOf(err) ?? 'storage_failure';
        const reason = err instanceof AppError ? err.message : 'The Library database could not be updated';
        importJobs.update(id, { state: 'failed', stage: 'done', managedPath: null, failure: describeFailure(kind, reason) });
      }
    } finally {
      this.live.delete(id);
    }
  }
}
