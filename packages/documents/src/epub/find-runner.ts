import { Worker } from 'node:worker_threads';
import { AppError, isUuid, type EpubFindHit, type EpubFindResult, type ErrorCode } from '@nocturne/domain';
import { FIND_BUDGET_MS, FIND_MAX_HITS, normalizeQuery, type EpubSourceRef } from './service';

/** What the supervisor hands to the worker. Nothing here comes from the renderer except the validated query and ids. */
export interface FindWorkerData {
  kind: 'nocturne-epub-find';
  absPath: string;
  ref: EpubSourceRef;
  needle: string;
  startIndex: number;
  budgetMs: number;
  maxHits: number;
}

export type FindWorkerMessage =
  | { t: 'start'; i: number }
  | { t: 'section'; i: number; hits: EpubFindHit[]; skipped: boolean }
  | { t: 'done'; truncated: boolean }
  | { t: 'error'; code: ErrorCode; message: string; details: Record<string, unknown> };

export interface SearchLimits {
  /** One section may take at most this long. A section that takes longer is abandoned (the worker is terminated) and counted as skipped. */
  sectionMs: number;
  /** The whole search is abandoned with a TIMEOUT error after this long. */
  totalMs: number;
  /** Soft stop between sections: the result is returned, marked truncated. */
  softBudgetMs: number;
  maxHits: number;
  /** Heap cap of the worker thread; a runaway section fails the worker instead of the app. */
  maxHeapMb: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = { sectionMs: 4000, totalMs: 20_000, softBudgetMs: FIND_BUDGET_MS, maxHits: FIND_MAX_HITS, maxHeapMb: 512 };

export type CancelReason = 'superseded' | 'cancelled';

interface Active {
  token: number;
  stop: (err: AppError) => void;
}

/**
 * Runs EPUB searches in a worker thread so the main process stays responsive, and supervises them.
 *
 * - One search at a time: `search()` cancels the previous one (it rejects with CANCELLED, reason `superseded`).
 * - `cancel()` terminates the worker thread. `Worker#terminate` interrupts JavaScript even in the middle of one
 *   section's parsing, so cancellation does not wait for a section boundary. The caller is released immediately and does
 *   not wait for the thread to finish dying.
 * - Limits are enforced from outside the worker, because a deadline checked inside a busy section cannot fire: a section
 *   that stays silent longer than `sectionMs` is abandoned and the search resumes after it in a fresh worker (the section
 *   is reported as skipped); a search longer than `totalMs` fails with TIMEOUT; a worker that dies fails with WORKER_FAILED.
 * - Hits carry their section id and index; the result carries the source id and revision they are valid for.
 */
export class EpubSearchRunner {
  private readonly limits: SearchLimits;
  private active: Active | null = null;
  private live = 0;
  private counter = 0;

  constructor(private readonly workerFile: string, limits: Partial<SearchLimits> = {}) {
    this.limits = { ...DEFAULT_SEARCH_LIMITS, ...limits };
  }

  /** Worker threads that were started and have not exited yet. Zero shortly after any search ends or is cancelled (diagnostics and tests). */
  get liveWorkers(): number { return this.live; }

  private kill(w: Worker): void {
    w.removeAllListeners('message');
    w.removeAllListeners('error');
    w.on('error', () => undefined);
    void w.terminate().catch(() => undefined);
  }

  /** True while a search is running (for diagnostics and tests). */
  get busy(): boolean { return this.active !== null; }

  cancel(reason: CancelReason = 'cancelled'): void {
    this.active?.stop(new AppError('CANCELLED', reason === 'superseded' ? 'This search was replaced by a newer one.' : 'The search was cancelled.', { kind: 'search_cancelled', reason }));
  }

  search(absPath: string, ref: EpubSourceRef, query: unknown): Promise<EpubFindResult> {
    // Validate before anything else; these come from untrusted callers.
    const q = normalizeQuery(query);
    if (!isUuid(ref.itemId)) throw new AppError('VALIDATION', 'Invalid itemId');
    this.cancel('superseded');
    const token = ++this.counter;
    const L = this.limits;
    const started = Date.now();
    const hits: EpubFindHit[] = [];
    let skipped = 0;
    let slow = 0;

    return new Promise<EpubFindResult>((resolve, reject) => {
      let worker: Worker | null = null;
      let sectionTimer: NodeJS.Timeout | null = null;
      let totalTimer: NodeJS.Timeout | null = null;
      let current = -1;
      let finished = false;

      const cleanup = (): void => {
        if (sectionTimer) clearTimeout(sectionTimer);
        if (totalTimer) clearTimeout(totalTimer);
        sectionTimer = totalTimer = null;
        const w = worker;
        worker = null;
        // Do not wait for the thread: terminate() resolves when it is gone, but the caller must not depend on that.
        if (w) this.kill(w);
        if (this.active?.token === token) this.active = null;
      };
      const fail = (err: AppError): void => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(err);
      };
      const succeed = (truncated: boolean): void => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve({ query: q, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision, hits, truncated, skipped, slow });
      };
      this.active = { token, stop: fail };

      const armSection = (): void => {
        if (sectionTimer) clearTimeout(sectionTimer);
        sectionTimer = setTimeout(onSectionStalled, L.sectionMs);
      };

      const spawn = (startIndex: number): void => {
        const remainingSoft = L.softBudgetMs - (Date.now() - started);
        if (remainingSoft <= 0) { succeed(true); return; }
        const data: FindWorkerData = { kind: 'nocturne-epub-find', absPath, ref, needle: q.toLowerCase(), startIndex, budgetMs: remainingSoft, maxHits: L.maxHits - hits.length };
        let w: Worker;
        try {
          w = new Worker(this.workerFile, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: L.maxHeapMb }, stdout: true, stderr: true });
        } catch {
          fail(new AppError('WORKER_FAILED', 'The search could not be started. Try again, or restart Nocturne if this keeps happening.', { kind: 'search_worker_start' }));
          return;
        }
        worker = w;
        this.live++;
        w.once('exit', () => { this.live--; });
        current = -1;
        armSection();
        w.on('message', (m: FindWorkerMessage) => {
          if (finished || worker !== w) return;
          switch (m.t) {
            case 'start': current = m.i; armSection(); break;
            case 'section':
              hits.push(...m.hits);
              if (m.skipped) skipped++;
              armSection();
              break;
            case 'done': succeed(m.truncated); break;
            case 'error': fail(new AppError(m.code, m.message, m.details)); break;
          }
        });
        const died = (why: string): void => {
          if (finished || worker !== w) return;
          fail(new AppError('WORKER_FAILED', 'The search stopped unexpectedly. Your book is unchanged. Try searching again.', { kind: 'search_worker_failed', why }));
        };
        w.on('error', (e: Error & { code?: string }) => died(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'out_of_memory' : 'exception'));
        w.on('exit', (code) => died(`exit ${code}`));
      };

      const onSectionStalled = (): void => {
        if (finished) return;
        const stuck = current;
        const w = worker;
        worker = null;
        if (w) this.kill(w);
        if (stuck < 0) { fail(new AppError('TIMEOUT', 'The search could not read this book in time.', { kind: 'search_timeout', phase: 'open' })); return; }
        // Abandon the one slow section and carry on after it.
        skipped++; slow++;
        spawn(stuck + 1);
      };

      totalTimer = setTimeout(() => fail(new AppError('TIMEOUT', 'The search took too long and was stopped. Try a more specific search.', { kind: 'search_timeout', phase: 'total' })), L.totalMs);
      spawn(0);
    });
  }

  dispose(): void {
    this.cancel('cancelled');
  }
}
