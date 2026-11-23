// Reader contracts shared by the main process and the renderer: preferences, locators, bookmarks, EPUB book info.
// Task 7 implements the EPUB kind and Task 8 the PDF kind; DOCX (Task 9) adds its own locator kind to `ReaderLocator`.
import { AppError } from './errors';

// Own copy of the UUID check: settings.ts imports this file, so importing it back would create an import cycle.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export const READER_MODES = ['scroll', 'paged'] as const;
export type ReaderMode = (typeof READER_MODES)[number];
export const READING_STATUSES = ['unread', 'reading', 'finished'] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];

// ---- Preferences (L07) ----------------------------------------------------------------------------------------------

export const READER_FONTS = ['serif', 'sans', 'mono'] as const;
export const READER_WIDTHS = ['narrow', 'medium', 'wide'] as const;
export const READER_THEMES = ['dark', 'light', 'sepia'] as const;

export interface ReaderPrefs {
  fontFamily: (typeof READER_FONTS)[number];
  /** CSS pixels. */
  fontSize: number;
  lineHeight: number;
  width: (typeof READER_WIDTHS)[number];
  theme: (typeof READER_THEMES)[number];
}

export const READER_FONT_SIZE = { min: 12, max: 40, step: 2 } as const;
export const READER_LINE_HEIGHT = { min: 1.2, max: 2.4, step: 0.1 } as const;
/** Text column width in CSS pixels for each width setting. */
export const READER_WIDTH_PX: Record<ReaderPrefs['width'], number> = { narrow: 520, medium: 680, wide: 880 };

export const DEFAULT_READER_PREFS: ReaderPrefs = { fontFamily: 'serif', fontSize: 18, lineHeight: 1.7, width: 'medium', theme: 'dark' };

export function isReaderPrefs(v: unknown): v is ReaderPrefs {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  const keys = Object.keys(p);
  if (keys.length !== 5 || !['fontFamily', 'fontSize', 'lineHeight', 'width', 'theme'].every((k) => keys.includes(k))) return false;
  return (READER_FONTS as readonly unknown[]).includes(p.fontFamily)
    && typeof p.fontSize === 'number' && Number.isInteger(p.fontSize) && p.fontSize >= READER_FONT_SIZE.min && p.fontSize <= READER_FONT_SIZE.max
    && typeof p.lineHeight === 'number' && Number.isFinite(p.lineHeight) && p.lineHeight >= READER_LINE_HEIGHT.min - 1e-9 && p.lineHeight <= READER_LINE_HEIGHT.max + 1e-9
    && (READER_WIDTHS as readonly unknown[]).includes(p.width)
    && (READER_THEMES as readonly unknown[]).includes(p.theme);
}

export const clampFontSize = (n: number): number => Math.min(READER_FONT_SIZE.max, Math.max(READER_FONT_SIZE.min, Math.round(n)));
export const clampLineHeight = (n: number): number => Math.min(READER_LINE_HEIGHT.max, Math.max(READER_LINE_HEIGHT.min, Math.round(n * 10) / 10));

// ---- Locators (L08, DATA_CONTRACTS "Locator discriminated union") -----------------------------------------------------

/**
 * A reflow-proof place in an EPUB. It never stores a screen page. `anchor` is the document-order index of an element
 * in the section's source markup (counted before sanitizing, so it does not depend on what the sanitizer removes) and
 * `offset` is a UTF-16 offset into that element's text. `progression` is the fallback when the anchor is gone.
 */
export interface EpubLocator {
  v: 1;
  kind: 'epub';
  sourceId: string;
  sourceRevision: number;
  spineIndex: number;
  /** The spine `idref`, kept so a moved or removed section is noticed. */
  spineId: string;
  /** null means the start of the section. */
  anchor: number | null;
  offset: number;
  /** 0..1 position inside the section. */
  progression: number;
  /** A few words at the location, for display and as a human-checkable witness. */
  quote: string;
}
/**
 * A place in a PDF (fixed layout, so a page is a stable unit): zero-based page index plus a relative offset from the top
 * of that page (0..1, a fraction of the page height, so it survives a zoom change). pageCount is the page count of the
 * document when the place was saved; a different count means the file is not the one the place was made for.
 */
export interface PdfLocator {
  v: 1;
  kind: 'pdf';
  sourceId: string;
  sourceRevision: number;
  pageIndex: number;
  pageCount: number;
  /** 0..1 from the top of the page. */
  offset: number;
  /** A few words at the place when the page has a text layer, else an empty string. */
  quote: string;
}
/**
 * A place in a converted DOCX: the stable id of a text block plus a UTF-16 offset into that block's text. `blockIndex`
 * (position among text blocks) and `quote` are fallbacks for when the id is gone after a different revision of the file.
 */
export interface DocxLocator {
  v: 1;
  kind: 'docx';
  sourceId: string;
  sourceRevision: number;
  blockId: string;
  blockIndex: number;
  offset: number;
  /** 0..1 over the document, for the progress indicator. */
  progression: number;
  quote: string;
}
export type ReaderLocator = EpubLocator | PdfLocator | DocxLocator;

const MAX_QUOTE = 160;
/** Upper bound on PDF pages the reader accepts in a stored location (a sanity limit, not a promise to open such files). */
export const MAX_PDF_PAGES = 100_000;

const finite01 = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;

/** Validates untrusted locator JSON (from the renderer or from stored data). Returns a clean copy. */
export function parseLocator(v: unknown): ReaderLocator {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError('VALIDATION', 'Invalid location');
  const o = v as Record<string, unknown>;
  if ((o.kind !== 'epub' && o.kind !== 'pdf' && o.kind !== 'docx') || o.v !== 1) throw new AppError('VALIDATION', 'Unsupported location kind');
  const int = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max;
  if (!isUuid(o.sourceId)) throw new AppError('VALIDATION', 'Invalid location source');
  if (!int(o.sourceRevision, 1_000_000) || o.sourceRevision < 1) throw new AppError('VALIDATION', 'Invalid location revision');
  if (typeof o.quote !== 'string') throw new AppError('VALIDATION', 'Invalid location quote');
  // eslint-disable-next-line no-control-regex
  const quote = o.quote.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, MAX_QUOTE);
  if (o.kind === 'docx') {
    if (typeof o.blockId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(o.blockId)) throw new AppError('VALIDATION', 'Invalid location block');
    if (!int(o.blockIndex, 10_000_000)) throw new AppError('VALIDATION', 'Invalid location block position');
    if (!int(o.offset, 50_000_000)) throw new AppError('VALIDATION', 'Invalid location offset');
    if (!finite01(o.progression)) throw new AppError('VALIDATION', 'Invalid location progression');
    return {
      v: 1, kind: 'docx', sourceId: o.sourceId, sourceRevision: o.sourceRevision, blockId: o.blockId, blockIndex: o.blockIndex,
      offset: o.offset, progression: o.progression, quote
    };
  }
  if (o.kind === 'pdf') {
    if (!int(o.pageCount, MAX_PDF_PAGES) || o.pageCount < 1) throw new AppError('VALIDATION', 'Invalid location page count');
    if (!int(o.pageIndex, MAX_PDF_PAGES) || o.pageIndex >= o.pageCount) throw new AppError('VALIDATION', 'Invalid location page');
    if (!finite01(o.offset)) throw new AppError('VALIDATION', 'Invalid location offset');
    return { v: 1, kind: 'pdf', sourceId: o.sourceId, sourceRevision: o.sourceRevision, pageIndex: o.pageIndex, pageCount: o.pageCount, offset: o.offset, quote };
  }
  if (!int(o.spineIndex, 100_000)) throw new AppError('VALIDATION', 'Invalid location section');
  if (typeof o.spineId !== 'string' || o.spineId.length > 300) throw new AppError('VALIDATION', 'Invalid location section id');
  if (!(o.anchor === null || int(o.anchor, 5_000_000))) throw new AppError('VALIDATION', 'Invalid location anchor');
  if (!int(o.offset, 50_000_000)) throw new AppError('VALIDATION', 'Invalid location offset');
  if (!finite01(o.progression)) throw new AppError('VALIDATION', 'Invalid location progression');
  return {
    v: 1, kind: 'epub', sourceId: o.sourceId, sourceRevision: o.sourceRevision, spineIndex: o.spineIndex, spineId: o.spineId,
    anchor: o.anchor as number | null, offset: o.offset, progression: o.progression, quote
  };
}
export const parseProgress = (v: unknown): number => {
  if (!finite01(v)) throw new AppError('VALIDATION', 'Invalid progress');
  return v;
};

// ---- Reader state and bookmarks (L08, L09) --------------------------------------------------------------------------

export interface ReaderState {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  /** null until the reader has reported a position. */
  locator: ReaderLocator | null;
  mode: ReaderMode;
  /** 0..1 over the whole book (approximate: sections are weighted equally). */
  progress: number;
  updatedAt: string;
  readingStatus: ReadingStatus;
}

export interface Bookmark {
  id: string;
  itemId: string;
  label: string;
  locator: ReaderLocator;
  sourceId: string;
  sourceRevision: number;
  progress: number;
  createdAt: string;
  updatedAt: string;
}

export const MAX_BOOKMARK_LABEL = 200;

// ---- EPUB book info and sections ------------------------------------------------------------------------------------

export interface ReaderProblem {
  kind: 'missing_spine_item' | 'missing_file' | 'unsupported_media' | 'too_large' | 'unreadable';
  /** What is wrong and what the reader can do next. */
  message: string;
}

export interface EpubSpineItem {
  index: number;
  id: string;
  linear: boolean;
  mediaType: string;
  title: string;
  /** A section that is listed but cannot be shown is flagged up front so the contents can say so. */
  problem: ReaderProblem | null;
}

export interface EpubTocEntry {
  id: string;
  title: string;
  level: number;
  /** False for a grouping heading that has no link (for example "Part One"). */
  linked: boolean;
  /** null when the target is not part of the reading order. */
  spineIndex: number | null;
  fragment: string | null;
}

export interface EpubBookInfo {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  title: string;
  author: string;
  language: string;
  layout: 'reflowable' | 'fixed';
  spine: EpubSpineItem[];
  toc: EpubTocEntry[];
  tocSource: 'nav' | 'ncx' | 'spine';
  /** Facts the reader must say out loud (fixed layout, no contents, broken entries). */
  notices: string[];
}

export interface EpubChapter {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  spineIndex: number;
  spineId: string;
  title: string;
  /** Sanitized HTML fragment (the body's content). Empty when `problem` is set. */
  html: string;
  /** Sanitized book CSS, already scoped to `.nct-book`. */
  css: string;
  problem: ReaderProblem | null;
  stats: { blockedRemote: number; missingImages: number; strippedActive: number; textLength: number };
}

/**
 * Reader limitations that are shown to the user, defined once so the app, the documentation and the tests say the same thing.
 * Changing a sentence here means updating docs/DATA_CONTRACTS.md ("EPUB reader behaviour"), docs/VALIDATION_LOG.md and README.md.
 */
export const FIXED_LAYOUT_NOTICE = 'This is a fixed-layout EPUB. Nocturne does not yet reproduce fixed page designs, so the text is shown reflowed and the original page layout is not preserved.';
export const SCROLL_MODE_NOTE = 'Scroll shows one section at a time, not the whole book. Use Previous and Next section to move on.';

export const MIN_FIND = 2;
export const MAX_FIND = 100;

export interface EpubFindHit {
  spineIndex: number;
  /** Provenance: the reading-order id of the section (the idref in the package), so a hit names a resolvable place in the book. */
  spineId: string;
  title: string;
  /** Which occurrence of the query this is inside its section (0-based), so the reader can highlight and scroll to it. */
  index: number;
  before: string;
  match: string;
  after: string;
}

export interface EpubFindResult {
  query: string;
  /** Provenance: the stored source revision the search ran against. A hit is only valid for this revision. */
  sourceId: string;
  sourceRevision: number;
  hits: EpubFindHit[];
  /** True when the search stopped early (too many matches or too slow); the list is then a prefix of all matches. */
  truncated: boolean;
  /** Sections that could not be searched (damaged or missing). */
  skipped: number;
  /** Sections the search gave up on because one took too long to read (included in skipped). */
  slow: number;
}

// ---- Resolving a stored location against the book as it is now (L09: failure explains why) ----------------------------

export type LocatorResolution =
  | { status: 'ok'; spineIndex: number }
  | { status: 'moved'; spineIndex: number; reason: string }
  | { status: 'stale'; spineIndex: number; reason: string };

/**
 * Decides where a stored EPUB location points now. A different source revision or an unknown section never produces an
 * invented position: the result is `stale` with a reason and the nearest section to offer instead.
 */
export function resolveEpubLocator(loc: EpubLocator, book: Pick<EpubBookInfo, 'sourceId' | 'sourceRevision' | 'spine'>): LocatorResolution {
  const last = Math.max(0, book.spine.length - 1);
  const nearest = Math.min(loc.spineIndex, last);
  if (loc.sourceId !== book.sourceId) return { status: 'stale', spineIndex: 0, reason: 'This place was saved for a different copy of the book.' };
  if (loc.sourceRevision !== book.sourceRevision) {
    return { status: 'stale', spineIndex: nearest, reason: 'The stored book changed after this place was saved, so the exact spot may be wrong. Showing the nearest section.' };
  }
  if (book.spine[loc.spineIndex]?.id === loc.spineId) return { status: 'ok', spineIndex: loc.spineIndex };
  const moved = book.spine.findIndex((s) => s.id === loc.spineId);
  if (moved >= 0) return { status: 'moved', spineIndex: moved, reason: 'The section moved in the reading order.' };
  return { status: 'stale', spineIndex: nearest, reason: 'The section this place pointed to is no longer in the book. Showing the nearest section.' };
}

/** Approximate overall progress: sections are weighted equally. */
export function overallProgress(spineIndex: number, spineCount: number, progression: number): number {
  if (spineCount <= 0) return 0;
  const p = (Math.min(Math.max(spineIndex, 0), spineCount - 1) + Math.min(Math.max(progression, 0), 1)) / spineCount;
  return Math.min(1, Math.max(0, p));
}
