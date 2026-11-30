/**
 * Entry point of the PDF worker thread (bundled as its own file, see `electron.vite.config.ts`). It receives only what the
 * supervisor (`PdfRunner`, main process) validated: the managed file path, the support-file directories, a normalized query
 * and limits. It reads the file, analyzes or searches page by page and streams each page's result back. It never touches
 * the database, the renderer or any path other than the ones it was given, and it never draws or runs anything from the PDF.
 * The supervisor can terminate this thread at any moment, including in the middle of one page.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { AppError } from '@nocturne/domain';
import { analyzePage, extractPageText, openDocument, pdfError, readMeta, readPdfBytes, searchPage } from './engine';
import type { PdfWorkerData, PdfWorkerMessage } from './runner';

function post(m: PdfWorkerMessage): void {
  parentPort!.postMessage(m);
}

async function main(d: PdfWorkerData): Promise<void> {
  const started = Date.now();
  const bytes = readPdfBytes(d.absPath);
  const opened = await openDocument(bytes, d.assets);
  const doc = opened.doc;
  try {
    if (d.job === 'analyze') {
      const meta = await readMeta(doc);
      post({ t: 'meta', meta, byteSize: bytes.byteLength });
      for (let i = d.startIndex; i < doc.numPages; i++) {
        if (Date.now() - started > d.budgetMs) { post({ t: 'done', truncated: true }); return; }
        post({ t: 'start', i });
        try {
          const r = await analyzePage(doc, i);
          post({ t: 'page', i, w: r.w, h: r.h, hasText: r.hasText, hits: [], skipped: false });
        } catch {
          post({ t: 'page', i, hits: [], skipped: true });
        }
      }
      post({ t: 'done', truncated: false });
      return;
    }
    if (d.job === 'extract') {
      const meta = await readMeta(doc);
      post({ t: 'meta', meta, byteSize: bytes.byteLength });
      for (let i = d.startIndex; i < doc.numPages; i++) {
        if (Date.now() - started > d.budgetMs) { post({ t: 'done', truncated: true }); return; }
        post({ t: 'start', i });
        try {
          const r = await extractPageText(doc, i);
          post({ t: 'page', i, hasText: r.hasText, text: r.text, hits: [], skipped: false });
        } catch {
          post({ t: 'page', i, hits: [], skipped: true });
        }
      }
      post({ t: 'done', truncated: false });
      return;
    }
    let hits = 0;
    const needle = d.needle ?? '';
    for (let i = d.startIndex; i < doc.numPages; i++) {
      if (Date.now() - started > d.budgetMs || hits >= d.maxHits) { post({ t: 'done', truncated: true }); return; }
      post({ t: 'start', i });
      try {
        const r = await searchPage(doc, i, needle);
        const room = d.maxHits - hits;
        const list = r.hits.slice(0, room);
        hits += list.length;
        post({ t: 'page', i, hasText: r.hasText, hits: list, skipped: false });
      } catch {
        post({ t: 'page', i, hits: [], skipped: true });
      }
    }
    post({ t: 'done', truncated: false });
  } finally {
    await opened.destroy().catch(() => undefined);
  }
}

if (parentPort && workerData && (workerData as PdfWorkerData).kind === 'nocturne-pdf-worker') {
  main(workerData as PdfWorkerData).catch((err: unknown) => {
    const e = err instanceof AppError ? err : pdfError(err);
    post({ t: 'error', code: e.code, message: e.message, details: e.details });
  });
}
