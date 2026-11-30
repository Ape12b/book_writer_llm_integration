// Runs manuscript exports as cancellable jobs. A job never touches the destination until the whole file is built and
// written next to it as a temporary file; cancelling or failing removes that temporary file and leaves any existing file alone.
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import {
  AppError, EXPORT_FORMATS, type ExportFormat, type ExportJob, type ExportManuscript, type ExportReport
} from '@nocturne/domain';
import { writeDocx, type BuiltExport } from './docx-writer';
import { writeEpub } from './epub-writer';

export interface ExportServiceOptions {
  /** Reads the saved revisions of a project. Throws NOT_FOUND for an unknown project. */
  load(projectId: string): ExportManuscript;
  /** Test seam: awaited between the build and the write, so a test can cancel at an exact point. */
  beforeWrite?: (job: ExportJob) => Promise<void> | void;
  /** Test seam: replaces the file write (for example to simulate a full disk). */
  writeFile?: (tempPath: string, bytes: Buffer) => void;
}

const MAX_JOBS = 20;
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

function describeFsError(err: unknown): string {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  if (code === 'ENOSPC') return 'There is not enough free space at the chosen location. Free some space or pick another place. Nothing was written.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') return 'The file could not be written. It may be open in another program (close it and try again) or the folder is protected. Any earlier file was left as it was.';
  if (code === 'ENOENT') return 'The folder you chose no longer exists. Pick another location.';
  return 'The file could not be saved. Pick another location and try again. Any earlier file was left as it was.';
}

function defaultWrite(tempPath: string, bytes: Buffer): void {
  const fd = openSync(tempPath, 'wx');
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export class ExportService {
  private readonly jobs = new Map<string, { job: ExportJob; abort: AbortController }>();

  constructor(private readonly opts: ExportServiceOptions) {}

  /** Starts a job and returns at once with its first state; poll `get` for progress. */
  start(projectId: string, format: ExportFormat, destPath: string): ExportJob {
    if (!EXPORT_FORMATS.includes(format)) throw new AppError('VALIDATION', 'Choose DOCX or EPUB');
    if (typeof destPath !== 'string' || !isAbsolute(destPath) || extname(destPath).toLowerCase() !== `.${format}`) {
      throw new AppError('VALIDATION', `The file name must end in .${format}`);
    }
    const job: ExportJob = {
      id: randomUUID(), projectId, format, state: 'running', stage: 'Reading chapters', done: 0, total: 1,
      fileName: basename(destPath), report: null, error: null, updatedAt: new Date().toISOString()
    };
    const abort = new AbortController();
    this.jobs.set(job.id, { job, abort });
    while (this.jobs.size > MAX_JOBS) {
      const old = [...this.jobs.values()].find((j) => j.job.state !== 'running');
      if (!old) break;
      this.jobs.delete(old.job.id);
    }
    void this.run(job, abort, destPath);
    return { ...job };
  }

  get(id: string): ExportJob {
    const j = this.jobs.get(id);
    if (!j) throw new AppError('NOT_FOUND', 'Unknown export');
    return { ...j.job };
  }

  cancel(id: string): ExportJob {
    const j = this.jobs.get(id);
    if (!j) throw new AppError('NOT_FOUND', 'Unknown export');
    if (j.job.state === 'running') j.abort.abort();
    return { ...j.job };
  }

  private set(job: ExportJob, patch: Partial<ExportJob>): void {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  }

  private async run(job: ExportJob, abort: AbortController, destPath: string): Promise<void> {
    const temp = join(dirname(destPath), `.${basename(destPath)}.${randomUUID().slice(0, 8)}.tmp`);
    let tempWritten = false;
    try {
      const manuscript = this.opts.load(job.projectId);
      const chapterTotal = manuscript.chapters.length + (manuscript.acts ?? []).reduce((n, a) => n + a.chapters.length, 0);
      const total = chapterTotal + 2;
      this.set(job, { total, done: 1, stage: 'Building chapters' });
      await tick();
      let built: BuiltExport;
      const onChapter = (done: number): void => this.set(job, { done: 1 + done, stage: `Building chapter ${done} of ${chapterTotal}` });
      if (job.format === 'docx') built = await writeDocx(manuscript, abort.signal, onChapter);
      else built = await writeEpub(manuscript, abort.signal, onChapter);
      if (abort.signal.aborted) throw new AppError('CANCELLED', 'The export was cancelled');
      this.set(job, { done: total - 1, stage: 'Writing file' });
      await this.opts.beforeWrite?.({ ...job });
      await tick();
      if (abort.signal.aborted) throw new AppError('CANCELLED', 'The export was cancelled');
      tempWritten = true;
      (this.opts.writeFile ?? defaultWrite)(temp, built.bytes);
      if (abort.signal.aborted) throw new AppError('CANCELLED', 'The export was cancelled');
      renameSync(temp, destPath);
      tempWritten = false;
      const report: ExportReport = {
        format: job.format, acts: built.model.counts.acts, chapters: built.model.counts.chapters, scenes: built.model.counts.scenes, words: built.model.counts.words,
        images: built.model.counts.images, bytes: built.bytes.length, notices: built.model.notices
      };
      this.set(job, { state: 'succeeded', stage: 'Done', done: total, report });
    } catch (err) {
      if (tempWritten) rmSync(temp, { force: true });
      if (err instanceof AppError && err.code === 'CANCELLED') this.set(job, { state: 'cancelled', stage: 'Cancelled', error: null });
      else if (err instanceof AppError) this.set(job, { state: 'failed', stage: 'Failed', error: err.message });
      else this.set(job, { state: 'failed', stage: 'Failed', error: describeFsError(err) });
    }
  }
}
