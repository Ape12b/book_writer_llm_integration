// PDF reader contracts shared by the main process and the renderer (Task 8): zoom, page input, locator resolution,
// the text-layer report and search results. Everything here is pure so it can be tested without Electron or PDF.js.
import type { PdfLocator } from './reader';

// ---- Zoom (L05: zoom, fit width, fit page; persisted as a setting) ----------------------------------------------------

export const PDF_ZOOM_MODES = ['fitWidth', 'fitPage', 'percent'] as const;
export type PdfZoomMode = (typeof PDF_ZOOM_MODES)[number];

export interface PdfZoom {
  mode: PdfZoomMode;
  /** Used when `mode` is 'percent'. 100 means actual size (one PDF point = 96/72 CSS pixels). */
  percent: number;
}

export const PDF_ZOOM = { min: 25, max: 400, steps: [25, 33, 50, 67, 75, 100, 125, 150, 200, 300, 400] as readonly number[] } as const;
export const DEFAULT_PDF_ZOOM: PdfZoom = { mode: 'fitWidth', percent: 100 };
/** A PDF point is 1/72 inch; a CSS pixel is 1/96 inch. */
export const CSS_PX_PER_POINT = 96 / 72;

export function isPdfZoom(v: unknown): v is PdfZoom {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  return keys.length === 2 && keys.includes('mode') && keys.includes('percent')
    && (PDF_ZOOM_MODES as readonly unknown[]).includes(o.mode)
    && typeof o.percent === 'number' && Number.isInteger(o.percent) && o.percent >= PDF_ZOOM.min && o.percent <= PDF_ZOOM.max;
}

export const clampPercent = (n: number): number => Math.min(PDF_ZOOM.max, Math.max(PDF_ZOOM.min, Math.round(Number.isFinite(n) ? n : 100)));

/** A page size in PDF points, after the page's own rotation. */
export interface PdfPageSize { w: number; h: number }
export interface PdfViewSize { w: number; h: number }

/** The reading area is inset by this much on each side before a "fit" is computed. It is larger than the page margin (16) so a fitted page never overflows by a rounding pixel, which would add a scroll bar, change the area and make the scale oscillate. */
export const PDF_FIT_PADDING = { x: 24, y: 24 } as const;

/** Largest page in the document in each direction; "fit" uses these so the scale does not change while scrolling between pages of different sizes. */
export function largestPage(sizes: readonly PdfPageSize[]): PdfPageSize {
  let w = 0, h = 0;
  for (const s of sizes) { if (s.w > w) w = s.w; if (s.h > h) h = s.h; }
  return { w: w || 612, h: h || 792 };
}

/** CSS pixels per PDF point for a zoom setting in a reading area of `view` CSS pixels. Always inside the allowed percentage range. */
export function zoomScale(zoom: PdfZoom, sizes: readonly PdfPageSize[], view: PdfViewSize): number {
  const lo = (PDF_ZOOM.min / 100) * CSS_PX_PER_POINT;
  const hi = (PDF_ZOOM.max / 100) * CSS_PX_PER_POINT;
  let scale: number;
  if (zoom.mode === 'percent') scale = (clampPercent(zoom.percent) / 100) * CSS_PX_PER_POINT;
  else {
    const big = largestPage(sizes);
    const byWidth = Math.max(1, view.w - 2 * PDF_FIT_PADDING.x) / big.w;
    const byHeight = Math.max(1, view.h - 2 * PDF_FIT_PADDING.y) / big.h;
    scale = zoom.mode === 'fitWidth' ? byWidth : Math.min(byWidth, byHeight);
  }
  return Math.min(hi, Math.max(lo, scale));
}

export const scalePercent = (scale: number): number => clampPercent((scale / CSS_PX_PER_POINT) * 100);

/** The next zoom step above (dir 1) or below (dir -1) a percentage, which need not be one of the steps. Stays at the end of the range. */
export function stepPercent(current: number, dir: 1 | -1): number {
  const c = clampPercent(current);
  const steps = PDF_ZOOM.steps;
  if (dir > 0) return steps.find((s) => s > c) ?? PDF_ZOOM.max;
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]! < c) return steps[i]!;
  return PDF_ZOOM.min;
}

// ---- Page number input (L05) ---------------------------------------------------------------------------------------------

export type PageInputResult = { ok: true; pageIndex: number } | { ok: false; message: string };

/** Validates what the user typed in the page box (1-based). Never throws; an invalid entry explains itself and moves nothing. */
export function parsePageInput(text: string, pageCount: number): PageInputResult {
  const t = text.trim();
  if (t === '') return { ok: false, message: `Type a page number from 1 to ${pageCount}.` };
  if (!/^\d{1,7}$/.test(t)) return { ok: false, message: `“${t.slice(0, 20)}” is not a page number. Use a whole number from 1 to ${pageCount}.` };
  const n = Number(t);
  if (n < 1 || n > pageCount) return { ok: false, message: `This document has ${pageCount} page${pageCount === 1 ? '' : 's'}. Choose a page from 1 to ${pageCount}.` };
  return { ok: true, pageIndex: n - 1 };
}

// ---- Locator resolution (L08/L09: stale handling as in EPUB) --------------------------------------------------------------

export interface PdfDocRef { sourceId: string; sourceRevision: number; pageCount: number }
export type PdfLocatorResolution =
  | { status: 'ok'; pageIndex: number; offset: number }
  | { status: 'stale'; pageIndex: number; reason: string };

/**
 * Decides where a stored PDF location points now. A different copy, revision or page count, or a page that no longer
 * exists, never produces an invented position: the result is `stale` with a reason and the nearest page to offer.
 */
export function resolvePdfLocator(loc: PdfLocator, doc: PdfDocRef): PdfLocatorResolution {
  const last = Math.max(0, doc.pageCount - 1);
  const nearest = Math.min(loc.pageIndex, last);
  if (loc.sourceId !== doc.sourceId) return { status: 'stale', pageIndex: 0, reason: 'This place was saved for a different copy of the document.' };
  if (loc.sourceRevision !== doc.sourceRevision) {
    return { status: 'stale', pageIndex: nearest, reason: 'The stored document changed after this place was saved, so the exact spot may be wrong. Showing the nearest page.' };
  }
  if (loc.pageIndex >= doc.pageCount) return { status: 'stale', pageIndex: last, reason: `The page this place pointed to (page ${loc.pageIndex + 1}) is no longer in the document, which now has ${doc.pageCount}. Showing the last page.` };
  if (loc.pageCount !== doc.pageCount) return { status: 'stale', pageIndex: nearest, reason: `The page count changed from ${loc.pageCount} to ${doc.pageCount} after this place was saved. Showing the nearest page.` };
  return { status: 'ok', pageIndex: loc.pageIndex, offset: loc.offset };
}

/** Overall progress through the document: 0 at the top of page 1, 1 at the bottom of the last page. */
export function pdfProgress(pageIndex: number, pageCount: number, offset: number): number {
  if (pageCount <= 0) return 0;
  const p = (Math.min(Math.max(pageIndex, 0), pageCount - 1) + Math.min(Math.max(offset, 0), 1)) / pageCount;
  return Math.min(1, Math.max(0, p));
}

// ---- Document info and the text-layer report (L03/L05: scanned pages cannot be searched) ----------------------------------

export interface PdfOutlineEntry {
  id: string;
  title: string;
  level: number;
  /** Zero-based page, or null when the entry has no destination inside this document (for example a web link, which is never followed). */
  pageIndex: number | null;
}

/** Per page: 'T' has a text layer, 'N' has none (scanned or image-only), '?' was not checked. */
export type PdfTextMap = string;

export interface PdfBookInfo {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  title: string;
  author: string;
  pageCount: number;
  /** Page sizes in points, one per page (pages that were not measured repeat the nearest measured size). */
  sizes: PdfPageSize[];
  outline: PdfOutlineEntry[];
  outlineTruncated: boolean;
  textMap: PdfTextMap;
  /** 'partial' when the per-page text check stopped early (limit or slow pages); unchecked pages are '?'. */
  analysis: 'complete' | 'partial';
  byteSize: number;
}

export interface PdfTextCoverage {
  total: number;
  withText: number;
  withoutText: number[];
  unchecked: number;
  kind: 'text' | 'scanned' | 'mixed' | 'unknown';
}

export function textCoverage(textMap: PdfTextMap): PdfTextCoverage {
  const withoutText: number[] = [];
  let withText = 0, unchecked = 0;
  for (let i = 0; i < textMap.length; i++) {
    const c = textMap[i];
    if (c === 'T') withText++;
    else if (c === 'N') withoutText.push(i);
    else unchecked++;
  }
  const total = textMap.length;
  const kind = total === 0 || withText + withoutText.length === 0 ? 'unknown'
    : withoutText.length === 0 ? 'text'
      : withText === 0 && unchecked === 0 ? 'scanned' : 'mixed';
  return { total, withText, withoutText, unchecked, kind };
}

export const OCR_NOTE = 'Use Select region to save a page image or run local English OCR. Region extraction does not add a searchable text layer to the PDF.';

const pageList = (pages: number[]): string => {
  const shown = pages.slice(0, 12).map((p) => p + 1).join(', ');
  return pages.length > 12 ? `${shown} and ${pages.length - 12} more` : shown;
};

/** Facts the reader must say out loud about the text layer. Empty when every page has text. */
export function pdfTextNotices(textMap: PdfTextMap): string[] {
  const c = textCoverage(textMap);
  const out: string[] = [];
  if (c.kind === 'scanned') {
    out.push(`None of this document's ${c.total} page${c.total === 1 ? '' : 's'} has a text layer (a scanned or image-only PDF). The pages display normally, but their text cannot be searched or selected. ${OCR_NOTE}`);
  } else if (c.withoutText.length > 0) {
    out.push(`${c.withoutText.length} of ${c.total} pages have no text layer (page${c.withoutText.length === 1 ? '' : 's'} ${pageList(c.withoutText)}). They display normally, but their text cannot be searched or selected. ${OCR_NOTE}`);
  }
  if (c.unchecked > 0) {
    out.push(`The text check covered only ${c.total - c.unchecked} of ${c.total} pages, so search may miss text on the other ${c.unchecked}.`);
  }
  return out;
}

/** Short statement for one page, used next to a page that has no text layer. */
export const NO_TEXT_PAGE_NOTE = `This page is a picture without a text layer, so its text cannot be searched or selected. ${OCR_NOTE}`;

// ---- Search ------------------------------------------------------------------------------------------------------------------

export interface PdfFindHit {
  pageIndex: number;
  /** Which occurrence of the query this is on its page (0-based). */
  index: number;
  before: string;
  match: string;
  after: string;
}

export interface PdfFindResult {
  query: string;
  /** Provenance: a hit is only valid for this stored revision of this original. */
  sourceId: string;
  sourceRevision: number;
  hits: PdfFindHit[];
  truncated: boolean;
  /** Pages that could not be searched because reading them failed or took too long (counted in `skipped`, slow ones also in `slow`). */
  skipped: number;
  slow: number;
  /** Pages searched that have no text layer; their text cannot be searched at all. */
  pagesWithoutText: number;
}
