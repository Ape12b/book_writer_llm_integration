// PDF analysis and text search on top of PDF.js, for the worker thread (Task 8). The renderer has its own PDF.js instance
// for drawing; this one only reads structure and text, never draws and never runs anything from the file. It is used
// through `pdf-worker.ts` so a slow or hostile file can be cancelled by terminating the thread.
import { readFileSync, statSync } from 'node:fs';
import { AppError, type PdfFindHit, type PdfOutlineEntry } from '@nocturne/domain';

/** Absolute directories (with a trailing separator) of PDF.js's own support files. */
export interface PdfAssetDirs { cMapUrl: string; standardFontDataUrl: string; wasmUrl: string }

export const MAX_PDF_BYTES = 512 * 1024 * 1024;
/** A page counts as having a text layer when it holds at least this many non-space characters of text. */
export const MIN_TEXT_CHARS = 3;
export const MAX_OUTLINE_ENTRIES = 1500;
export const MAX_OUTLINE_DEPTH = 8;
export const HITS_PER_PAGE = 50;
const CONTEXT = 40;

type Pdfjs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type DocProxy = Awaited<ReturnType<Pdfjs['getDocument']>['promise']>;
let lib: Promise<Pdfjs> | null = null;

/** Loads the Node (legacy) build once. The worker module is registered on the global so PDF.js runs its parser on this thread instead of searching for a file to load. */
function pdfjs(): Promise<Pdfjs> {
  lib ??= (async () => {
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import('pdfjs-dist/legacy/build/pdf.mjs');
  })();
  return lib;
}

/** A Uint8Array that owns its whole ArrayBuffer: structured clone (IPC) copies the entire underlying buffer, so a view into a shared pool would leak its neighbours. */
export function ownBytes(b: Buffer): Uint8Array {
  return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? new Uint8Array(b.buffer, 0, b.byteLength) : Uint8Array.from(b);
}

export function readPdfBytes(absPath: string, maxBytes = MAX_PDF_BYTES): Uint8Array {
  let size: number;
  try { size = statSync(absPath).size; } catch { throw new AppError('NOT_FOUND', 'The stored copy of this document is missing from Library storage. Remove it from the Library and import it again.', { kind: 'missing_file' }); }
  if (size > maxBytes) throw new AppError('UNSUPPORTED_FORMAT', 'This PDF is too large to open (over 512 MB).', { kind: 'too_large' });
  const b = readFileSync(absPath);
  if (!b.subarray(0, 1024).includes('%PDF-')) throw new AppError('PARSE', 'This file is not a readable PDF.', { kind: 'pdf_not_pdf' });
  return ownBytes(b);
}

/** Turns a PDF.js failure into a typed error with a message the reader can show. */
export function pdfError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const name = (err as { name?: string } | null)?.name ?? '';
  if (name === 'PasswordException') return new AppError('UNSUPPORTED_FORMAT', 'This PDF is protected with a password. Nocturne does not open protected PDFs.', { kind: 'pdf_encrypted' });
  if (name === 'InvalidPDFException' || name === 'FormatError') return new AppError('PARSE', 'This PDF is damaged and cannot be opened.', { kind: 'pdf_damaged' });
  if (name === 'MissingPDFException') return new AppError('NOT_FOUND', 'The PDF could not be found.', { kind: 'missing_file' });
  // PDF.js error text is about the file's structure, not its content; it is kept (shortened) to make a failure diagnosable.
  return new AppError('PARSE', 'This PDF could not be read.', { kind: 'pdf_unreadable', cause: `${name}: ${String((err as { message?: unknown } | null)?.message ?? '').slice(0, 160)}` });
}

/** Opens the document with every active feature switched off: no scripting, no XFA forms, no network, no auto-fetch. */
export async function openDocument(bytes: Uint8Array, assets: PdfAssetDirs): Promise<{ doc: DocProxy; destroy(): Promise<void> }> {
  const lib = await pdfjs();
  try {
    const task = lib.getDocument({
      data: bytes,
      cMapUrl: assets.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: assets.standardFontDataUrl,
      wasmUrl: assets.wasmUrl,
      enableXfa: false,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
      stopAtErrors: false,
      verbosity: lib.VerbosityLevel.ERRORS,
      maxImageSize: 16_777_216
    });
    return { doc: await task.promise, destroy: () => task.destroy() };
  } catch (e) {
    throw pdfError(e);
  }
}

export interface PdfMeta {
  pageCount: number;
  title: string;
  author: string;
  outline: PdfOutlineEntry[];
  outlineTruncated: boolean;
}

const clean = (s: unknown, max: number): string => (typeof s === 'string' ? s : '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

type OutlineNode = { title?: string; dest?: unknown; items?: OutlineNode[] };

async function pageOfDest(doc: DocProxy, dest: unknown): Promise<number | null> {
  try {
    const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(d) || d.length === 0) return null;
    const target = d[0];
    if (typeof target === 'number') return Number.isInteger(target) && target >= 0 && target < doc.numPages ? target : null;
    if (target && typeof target === 'object') {
      const i = await doc.getPageIndex(target as Parameters<DocProxy['getPageIndex']>[0]);
      return i >= 0 && i < doc.numPages ? i : null;
    }
  } catch { /* an entry whose destination cannot be resolved just has no page */ }
  return null;
}

/** Page count, title, author and the outline (entries without a destination inside the file are kept but have no page; web links are never followed). */
export async function readMeta(doc: DocProxy): Promise<PdfMeta> {
  let title = '', author = '';
  try {
    const m = await doc.getMetadata();
    const info = (m?.info ?? {}) as Record<string, unknown>;
    title = clean(info.Title, 300);
    author = clean(info.Author, 300);
  } catch { /* metadata is optional */ }
  const out: PdfOutlineEntry[] = [];
  let truncated = false;
  try {
    const tree = (await doc.getOutline()) as OutlineNode[] | null;
    const walk = async (items: OutlineNode[], level: number): Promise<void> => {
      for (const it of items) {
        if (out.length >= MAX_OUTLINE_ENTRIES) { truncated = true; return; }
        out.push({ id: `o${out.length}`, title: clean(it.title, 200) || 'Untitled', level, pageIndex: it.dest ? await pageOfDest(doc, it.dest) : null });
        if (it.items?.length) {
          if (level + 1 >= MAX_OUTLINE_DEPTH) truncated = true;
          else await walk(it.items, level + 1);
        }
      }
    };
    if (Array.isArray(tree)) await walk(tree, 0);
  } catch { /* a broken outline means no contents, not a failed open */ }
  return { pageCount: doc.numPages, title, author, outline: out, outlineTruncated: truncated };
}

interface TextItem { str?: string; hasEOL?: boolean }

async function pageItems(doc: DocProxy, index: number): Promise<{ items: TextItem[]; w: number; h: number; release(): void }> {
  const page = await doc.getPage(index + 1);
  const v = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  return { items: tc.items as TextItem[], w: v.width, h: v.height, release: () => { page.cleanup(); } };
}

const nonSpace = (items: TextItem[]): number => {
  let n = 0;
  for (const it of items) if (typeof it.str === 'string') n += it.str.replace(/\s+/g, '').length;
  return n;
};

/** Longest text kept for one page when indexing (a sanity bound on a hostile or enormous page). */
export const MAX_PAGE_TEXT_CHARS = 200_000;

/** The text layer of one page for indexing. `hasText` is false for an image-only (scanned) page: its text is empty, never invented. */
export async function extractPageText(doc: DocProxy, index: number): Promise<{ text: string; hasText: boolean }> {
  const p = await pageItems(doc, index);
  try {
    const hasText = nonSpace(p.items) >= MIN_TEXT_CHARS;
    return { hasText, text: hasText ? pageText(p.items).trim().slice(0, MAX_PAGE_TEXT_CHARS) : '' };
  } finally { p.release(); }
}

/** Size and text-layer presence of one page. */
export async function analyzePage(doc: DocProxy, index: number): Promise<{ w: number; h: number; hasText: boolean }> {
  const p = await pageItems(doc, index);
  try { return { w: p.w, h: p.h, hasText: nonSpace(p.items) >= MIN_TEXT_CHARS }; } finally { p.release(); }
}

/** The text of a page as one normalized string (runs joined, line ends as spaces, whitespace collapsed, compatibility forms folded). Case is kept for display. */
export function pageText(items: TextItem[]): string {
  let s = '';
  for (const it of items) { if (typeof it.str === 'string') s += it.str; if (it.hasEOL) s += ' '; }
  return s.normalize('NFKC').replace(/\s+/g, ' ');
}

/** Occurrences of `needle` (already normalized) in one page's text, with surrounding words. */
export function findInText(text: string, needle: string, max = HITS_PER_PAGE): { before: string; match: string; after: string }[] {
  const hits: { before: string; match: string; after: string }[] = [];
  if (!needle) return hits;
  const lower = text.toLowerCase();
  if (lower.length !== text.length) text = lower; // a few characters change length when lower-cased; then show the folded text
  let from = 0;
  for (;;) {
    const at = lower.indexOf(needle, from);
    if (at < 0 || hits.length >= max) break;
    hits.push({ before: text.slice(Math.max(0, at - CONTEXT), at).trimStart(), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + CONTEXT).trimEnd() });
    from = at + Math.max(1, needle.length);
  }
  return hits;
}

export async function searchPage(doc: DocProxy, index: number, needle: string, pageIndex = index): Promise<{ hits: PdfFindHit[]; hasText: boolean }> {
  const p = await pageItems(doc, index);
  try {
    const hasText = nonSpace(p.items) >= MIN_TEXT_CHARS;
    if (!hasText) return { hits: [], hasText };
    const found = findInText(pageText(p.items), needle);
    return { hits: found.map((h, i) => ({ pageIndex, index: i, ...h })), hasText };
  } finally { p.release(); }
}
