import { Worker } from 'node:worker_threads';
import { AppError, isUuid, type ErrorCode, type PdfBookInfo, type PdfFindHit, type PdfFindResult, type PdfPageSize } from '@nocturne/domain';
import { normalizeQuery } from '../epub/service';
import type { PdfAssetDirs, PdfMeta } from './engine';

/** What the main process knows about the stored original (the renderer never supplies any of it except the item id). */
export interface PdfSourceRef {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  /** Fallback metadata from the catalog (what the Library shows). */
  title: string;
  author: string;
}

/** What the supervisor hands to the worker. Nothing here comes from the renderer except the validated query. */
export interface PdfWorkerData {
  kind: 'nocturne-pdf-worker';
  job: 'analyze' | 'find';
  absPath: string;
  assets: PdfAssetDirs;
  needle?: string;
  startIndex: number;
  budgetMs: number;
  maxHits: number;
}

export type PdfWorkerMessage =
  | { t: 'meta'; meta: PdfMeta; byteSize: number }
  | { t: 'start'; i: number }
  | { t: 'page'; i: number; w?: number; h?: number; hasText?: boolean; hits: PdfFindHit[]; skipped: boolean }
  | { t: 'done'; truncated: boolean }
  | { t: 'error'; code: ErrorCode; message: string; details: Record<string, unknown> };

export interface PdfLimits {
  /** One page may take at most this long. A page that takes longer is abandoned (the worker is terminated) and counted as skipped / unchecked. */
  pageMs: number;
  /** The whole job is abandoned after this long: a search fails with TIMEOUT, an analysis that already knows the page count returns what it has. */
  totalMs: number;
  /** Soft stop between pages: the result is returned, marked truncated or partial. */
  softBudgetMs: number;
  maxHits: number;
  /** Heap cap of the worker thread; a runaway page fails the worker instead of the app. */
  maxHeapMb: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = { pageMs: 5000, totalMs: 60_000, softBudgetMs: 30_000, maxHits: 300, maxHeapMb: 768 };

export type PdfJob = 'analyze' | 'find';
export type PdfCancelReason = 'superseded' | 'cancelled';

interface Active { token: number; stop: (err: AppError) => void }

/**
 * Runs PDF analysis and PDF searches in worker threads so the main process (and so the window) stays responsive, and
 * supervises them. The same rules as the EPUB search apply:
 * - one job of each kind at a time: starting another cancels the first (CANCELLED, reason `superseded`);
 * - `cancel()` terminates the worker thread, which interrupts JavaScript even in the middle of one page; the caller is
 *   released immediately and does not wait for the thread to die;
 * - limits are enforced from outside the worker: a page that stays silent longer than `pageMs` is abandoned and the job
 *   resumes after it in a fresh worker; a job longer than `totalMs` fails with TIMEOUT (an analysis that already has the
 *   page count returns a partial result instead); a worker that dies fails with WORKER_FAILED.
 */
export class PdfRunner {
  private readonly limits: PdfLimits;
  private readonly active: Record<PdfJob, Active | null> = { analyze: null, find: null };
  private live = 0;
  private counter = 0;
  /** Completed analyses, by stored revision. A replaced original has a new revision, so a stale entry is never used. */
  private readonly cache = new Map<string, PdfBookInfo>();

  constructor(private readonly workerFile: string, private readonly assets: PdfAssetDirs, limits: Partial<PdfLimits> = {}) {
    this.limits = { ...DEFAULT_PDF_LIMITS, ...limits };
  }

  /** Worker threads that were started and have not exited yet. Zero shortly after any job ends or is cancelled. */
  get liveWorkers(): number { return this.live; }
  busy(job: PdfJob): boolean { return this.active[job] !== null; }

  cancel(job: PdfJob | 'all' = 'all', reason: PdfCancelReason = 'cancelled'): void {
    const jobs: PdfJob[] = job === 'all' ? ['analyze', 'find'] : [job];
    for (const j of jobs) {
      this.active[j]?.stop(new AppError('CANCELLED', reason === 'superseded' ? 'This request was replaced by a newer one.' : 'The request was cancelled.', { kind: 'pdf_cancelled', job: j, reason }));
    }
  }

  async analyze(absPath: string, ref: PdfSourceRef): Promise<PdfBookInfo> {
    if (!isUuid(ref.itemId)) throw new AppError('VALIDATION', 'Invalid itemId');
    const key = `${ref.sourceId}:${ref.sourceRevision}`;
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit; }
    let meta: PdfMeta | null = null;
    let byteSize = 0;
    let sizes: (PdfPageSize | null)[] = [];
    let textMap: string[] = [];
    let partial = false;
    const info = await this.run<PdfBookInfo>('analyze', absPath, { needle: undefined }, {
      needsMeta: true,
      onMessage: (m) => {
        if (m.t === 'meta') {
          if (!meta) { sizes = Array.from({ length: m.meta.pageCount }, () => null); textMap = Array.from({ length: m.meta.pageCount }, () => '?'); }
          meta = m.meta; byteSize = m.byteSize;
        } else if (m.t === 'page' && !m.skipped && m.i < textMap.length && m.w !== undefined && m.h !== undefined) {
          sizes[m.i] = { w: m.w, h: m.h };
          textMap[m.i] = m.hasText ? 'T' : 'N';
        }
      },
      hitCount: () => 0,
      result: (truncated) => {
        const md = meta!;
        partial = truncated || textMap.includes('?');
        // Pages that were not measured repeat the nearest measured size so the page list always has a size per page.
        let last: PdfPageSize = sizes.find((s) => s !== null) ?? { w: 612, h: 792 };
        const filled = sizes.map((s) => { if (s) last = s; return s ?? last; });
        return {
          itemId: ref.itemId, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision,
          title: md.title || ref.title, author: md.author || ref.author, pageCount: md.pageCount, sizes: filled,
          outline: md.outline, outlineTruncated: md.outlineTruncated, textMap: textMap.join(''), analysis: partial ? 'partial' : 'complete', byteSize
        };
      }
    });
    if (info.analysis === 'complete') {
      this.cache.set(key, info);
      while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!);
    }
    return info;
  }

  find(absPath: string, ref: PdfSourceRef, query: unknown): Promise<PdfFindResult> {
    // Validate before anything else; these come from untrusted callers.
    const q = normalizeQuery(query);
    if (!isUuid(ref.itemId)) throw new AppError('VALIDATION', 'Invalid itemId');
    const hits: PdfFindHit[] = [];
    let skipped = 0, slow = 0, withoutText = 0;
    return this.run<PdfFindResult>('find', absPath, { needle: q.normalize('NFKC').toLowerCase() }, {
      needsMeta: false,
      onMessage: (m) => {
        if (m.t !== 'page') return;
        if (m.skipped) { skipped++; return; }
        if (m.hasText === false) withoutText++;
        for (const h of m.hits) hits.push(h);
      },
      hitCount: () => hits.length,
      onSlow: () => { skipped++; slow++; },
      result: (truncated) => ({ query: q, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision, hits, truncated, skipped, slow, pagesWithoutText: withoutText })
    });
  }

  private run<R>(job: PdfJob, absPath: string, extra: { needle: string | undefined }, h: {
    needsMeta: boolean;
    onMessage(m: PdfWorkerMessage): void;
    hitCount(): number;
    onSlow?(): void;
    result(truncated: boolean): R;
  }): Promise<R> {
    this.cancel(job, 'superseded');
    const token = ++this.counter;
    const L = this.limits;
    const started = Date.now();

    return new Promise<R>((resolve, reject) => {
      let worker: Worker | null = null;
      let pageTimer: NodeJS.Timeout | null = null;
      let totalTimer: NodeJS.Timeout | null = null;
      let current = -1;
      let finished = false;
      let metaSeen = false;

      const cleanup = (): void => {
        if (pageTimer) clearTimeout(pageTimer);
        if (totalTimer) clearTimeout(totalTimer);
        pageTimer = totalTimer = null;
        const w = worker;
        worker = null;
        if (w) { w.removeAllListeners('message'); w.removeAllListeners('error'); w.on('error', () => undefined); void w.terminate().catch(() => undefined); }
        if (this.active[job]?.token === token) this.active[job] = null;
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
        resolve(h.result(truncated));
      };
      this.active[job] = { token, stop: fail };

      const armPage = (): void => {
        if (pageTimer) clearTimeout(pageTimer);
        pageTimer = setTimeout(onPageStalled, L.pageMs);
      };

      const spawn = (startIndex: number): void => {
        const remainingSoft = L.softBudgetMs - (Date.now() - started);
        if (remainingSoft <= 0) { if (h.needsMeta && !metaSeen) fail(new AppError('TIMEOUT', 'This PDF took too long to open.', { kind: 'pdf_timeout', phase: 'open' })); else succeed(true); return; }
        const data: PdfWorkerData = { kind: 'nocturne-pdf-worker', job, absPath, assets: this.assets, needle: extra.needle, startIndex, budgetMs: remainingSoft, maxHits: L.maxHits - h.hitCount() };
        let w: Worker;
        try {
          w = new Worker(this.workerFile, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: L.maxHeapMb }, stdout: true, stderr: true });
        } catch {
          fail(new AppError('WORKER_FAILED', 'The PDF could not be processed. Try again, or restart Nocturne if this keeps happening.', { kind: 'pdf_worker_start', job }));
          return;
        }
        worker = w;
        this.live++;
        w.once('exit', () => { this.live--; });
        current = -1;
        armPage();
        w.on('message', (m: PdfWorkerMessage) => {
          if (finished || worker !== w) return;
          switch (m.t) {
            case 'meta': metaSeen = true; h.onMessage(m); armPage(); break;
            case 'start': current = m.i; armPage(); break;
            case 'page': h.onMessage(m); armPage(); break;
            case 'done': succeed(m.truncated); break;
            case 'error': fail(new AppError(m.code, m.message, m.details)); break;
          }
        });
        const died = (why: string): void => {
          if (finished || worker !== w) return;
          fail(new AppError('WORKER_FAILED', 'Reading the PDF stopped unexpectedly. Your document is unchanged. Try again.', { kind: 'pdf_worker_failed', job, why }));
        };
        w.on('error', (e: Error & { code?: string }) => died(e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'out_of_memory' : 'exception'));
        w.on('exit', (code) => died(`exit ${code}`));
      };

      const onPageStalled = (): void => {
        if (finished) return;
        const stuck = current;
        const w = worker;
        worker = null;
        if (w) { w.removeAllListeners('message'); w.removeAllListeners('error'); w.on('error', () => undefined); void w.terminate().catch(() => undefined); }
        if (stuck < 0) {
          if (h.needsMeta && metaSeen) { succeed(true); return; }
          fail(new AppError('TIMEOUT', job === 'analyze' ? 'This PDF took too long to open.' : 'The search could not read this document in time.', { kind: 'pdf_timeout', phase: 'open' }));
          return;
        }
        // Abandon the one slow page and carry on after it. For an analysis the page simply stays unchecked ('?').
        h.onSlow?.();
        spawn(stuck + 1);
      };

      totalTimer = setTimeout(() => {
        if (h.needsMeta && metaSeen) { succeed(true); return; }
        fail(new AppError('TIMEOUT', job === 'analyze' ? 'This PDF took too long to open.' : 'The search took too long and was stopped. Try a more specific search.', { kind: 'pdf_timeout', phase: 'total', job }));
      }, L.totalMs);
      spawn(0);
    });
  }

  dispose(): void {
    this.cancel('all', 'cancelled');
  }
}
