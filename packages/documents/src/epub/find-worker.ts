/**
 * Entry point of the EPUB search worker thread (bundled as its own file, see `electron.vite.config.ts`). It receives only
 * what the supervisor (`EpubSearchRunner`, main process) validated: the managed file path, ids, the normalized query and
 * limits. It opens the file read-only, searches section by section and streams each section's hits back. It never
 * touches the database, the renderer or any path other than the one it was given. The supervisor can terminate this
 * thread at any moment, including in the middle of one section's parsing.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { AppError } from '@nocturne/domain';
import { EpubService } from './service';
import type { FindWorkerData, FindWorkerMessage } from './find-runner';

function post(m: FindWorkerMessage): void {
  parentPort!.postMessage(m);
}

if (parentPort && workerData && (workerData as FindWorkerData).kind === 'nocturne-epub-find') {
  const d = workerData as FindWorkerData;
  try {
    const r = new EpubService().searchSections(d.absPath, d.ref, d.needle, {
      startIndex: d.startIndex,
      budgetMs: d.budgetMs,
      maxHits: d.maxHits,
      onSectionStart: (i) => post({ t: 'start', i }),
      onSectionDone: (i, hits, skipped) => post({ t: 'section', i, hits, skipped })
    });
    post({ t: 'done', truncated: r.truncated });
  } catch (err) {
    if (err instanceof AppError) post({ t: 'error', code: err.code, message: err.message, details: err.details });
    else post({ t: 'error', code: 'WORKER_FAILED', message: 'The search stopped unexpectedly.', details: {} });
  }
}
