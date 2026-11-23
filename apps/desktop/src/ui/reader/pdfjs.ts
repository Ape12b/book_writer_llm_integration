// The renderer's PDF.js setup (Task 8). PDF.js draws the pages in the renderer, with its parser in its own Web Worker. The
// file never reaches it by path or URL: the main process hands over the bytes of the preserved original through the typed
// `pdf:bytes` command, and PDF.js's support files (CMaps, standard fonts, wasm decoders) come through `pdf:asset`, which
// only serves names that exist in the pdfjs-dist package. Nothing in a PDF can run or fetch anything:
//   - scripting stays off (`enableScripting` is never set) and PDF.js 6 no longer has the `isEvalSupported` code path that
//     CVE-2024-4367 abused (no `eval` or `new Function` for font data);
//   - XFA forms are off, no annotation layer is created (so no link, form field or action can be activated), and
//     annotation appearance streams are not drawn onto the page canvas (`AnnotationMode.DISABLE`);
//   - range requests, streaming and auto-fetch are off, and the document is opened from bytes, so there is no network.
import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { call } from '../app/api';

export type { PDFDocumentProxy };
export { pdfjs };

let workerReady = false;
function ensureWorker(): void {
  if (workerReady) return;
  pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
  workerReady = true;
}

/** Loads PDF.js support files through the main process. PDF.js calls `fetch` on this class in place of fetching URLs. */
class IpcBinaryDataFactory {
  async fetch({ kind, filename }: { kind: 'cMapUrl' | 'standardFontDataUrl' | 'wasmUrl'; filename: string }): Promise<Uint8Array> {
    return call('pdf:asset', { kind, filename });
  }
}

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  sourceId: string;
  destroy(): Promise<void>;
}

/** Opens the stored original of `itemId` at `sourceRevision`. Refused by the main process when the stored revision differs. */
export async function openPdfDocument(itemId: string, sourceRevision: number): Promise<OpenedPdf> {
  ensureWorker();
  const { data, sourceId } = await call('pdf:bytes', { itemId, sourceRevision });
  const task = pdfjs.getDocument({
    data,
    BinaryDataFactory: IpcBinaryDataFactory,
    useWorkerFetch: false,
    useWasm: true,
    disableWorkerRendering: true,
    enableXfa: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    stopAtErrors: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    maxImageSize: 16_777_216,
    canvasMaxAreaInBytes: 64 * 1024 * 1024
  } as Parameters<typeof pdfjs.getDocument>[0]);
  const doc = await task.promise;
  return { doc, sourceId, destroy: () => task.destroy() };
}
