// DOCX reading conversion, conversion report and manuscript export contracts (L06, L08, L11, L12, W07).
// The converter lives in packages/documents; these are the shapes the main process and the renderer share.
import type { DocxLocator } from './reader';

// ---- Converted document -----------------------------------------------------------------------------------------------

export interface DocxRun {
  text: string;
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  sup?: true;
  sub?: true;
  /** Only http, https and mailto targets survive conversion. The reader shows links but does not open them. */
  href?: string;
}

export interface DocxTextBlock {
  /** Stable: a hash of the block's kind and text (with a counter for repeats), so converting the same file twice gives the same ids and inserting a paragraph elsewhere does not rename the others. */
  id: string;
  type: 'heading' | 'paragraph' | 'listItem';
  /** heading: 1 to 6. listItem: nesting depth 0 to 8. paragraph: 0. */
  level: number;
  /** listItem only. */
  ordered?: boolean;
  runs: DocxRun[];
}

export interface DocxImageBlock {
  id: string;
  type: 'image';
  alt: string;
  mediaType: string;
  /** `data:` URI of the picture, or null when the picture could not be shown (see `problem`). */
  dataUri: string | null;
  problem: string | null;
}

export interface DocxTableCell { header: boolean; colSpan: number; blocks: DocxBlock[] }
export interface DocxTableBlock { id: string; type: 'table'; rows: { cells: DocxTableCell[] }[] }

export type DocxBlock = DocxTextBlock | DocxImageBlock | DocxTableBlock;

export interface DocxTocEntry { blockId: string; title: string; level: number }

export const CONVERSION_NOTICE_CODES = [
  'not_print_layout', 'comments', 'track_changes', 'footnotes', 'headers_footers', 'text_boxes', 'unsupported_objects',
  'equations', 'images_unsupported', 'images_external', 'images_too_large', 'images_floating', 'links_removed', 'tables_merged',
  'document_truncated', 'fields', 'columns_sections',
  // Added when an editable project is created: what the editor model does not carry over.
  'editable_tables', 'editable_images', 'editable_formatting', 'editable_headings', 'editable_split'
] as const;
export type ConversionNoticeCode = (typeof CONVERSION_NOTICE_CODES)[number];

export interface ConversionNotice {
  code: ConversionNoticeCode;
  severity: 'info' | 'warning';
  /** What happened and what the user can do about it. */
  message: string;
  /** How many objects of this kind were found. */
  count: number;
}

export interface ConversionReport {
  v: 1;
  converter: string;
  counts: { headings: number; paragraphs: number; listItems: number; tables: number; images: number; words: number };
  notices: ConversionNotice[];
}

/** Said in the reader and stored in every report (L06). */
export const DOCX_NOT_PRINT_LAYOUT = 'This is a reading conversion of the Word file, not its exact print layout. Page size, margins, headers, footers and page breaks are not reproduced.';

export interface DocxDocument {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  title: string;
  author: string;
  language: string;
  blocks: DocxBlock[];
  toc: DocxTocEntry[];
  report: ConversionReport;
}

// ---- Text of a block, locators --------------------------------------------------------------------------------------

export const blockText = (b: DocxTextBlock): string => b.runs.map((r) => r.text).join('');

export interface FlatTextBlock { block: DocxTextBlock; index: number }

/** Text-bearing blocks (headings, paragraphs, list items, including those inside table cells) in document order. */
export function flatTextBlocks(blocks: readonly DocxBlock[]): FlatTextBlock[] {
  const out: FlatTextBlock[] = [];
  const walk = (list: readonly DocxBlock[]): void => {
    for (const b of list) {
      if (b.type === 'table') for (const r of b.rows) for (const c of r.cells) walk(c.blocks);
      else if (b.type !== 'image') out.push({ block: b, index: out.length });
    }
  };
  walk(blocks);
  return out;
}

export type DocxResolution =
  | { status: 'ok'; blockId: string; offset: number; reason?: undefined }
  | { status: 'moved'; blockId: string; offset: number; reason: string }
  | { status: 'stale'; blockId: string | null; offset: number; reason: string };

/**
 * Decides where a stored DOCX location points now: by block id first, then by the remembered words, then by the
 * nearest position. A different source file or revision is stale, never an invented exact place (L09).
 */
export function resolveDocxLocator(loc: DocxLocator, doc: Pick<DocxDocument, 'sourceId' | 'sourceRevision' | 'blocks'>): DocxResolution {
  const flat = flatTextBlocks(doc.blocks);
  const first = flat[0]?.block.id ?? null;
  if (loc.sourceId !== doc.sourceId) return { status: 'stale', blockId: first, offset: 0, reason: 'This place was saved for a different copy of the file.' };
  const byId = flat.find((f) => f.block.id === loc.blockId);
  if (loc.sourceRevision === doc.sourceRevision && byId) {
    return { status: 'ok', blockId: byId.block.id, offset: Math.min(loc.offset, blockText(byId.block).length) };
  }
  const quote = loc.quote.trim();
  if (quote.length >= 8) {
    const hit = flat.find((f) => blockText(f.block).includes(quote));
    if (hit) return { status: 'moved', blockId: hit.block.id, offset: blockText(hit.block).indexOf(quote), reason: 'The file changed after this place was saved. It was found again by its words.' };
  }
  const near = flat[Math.min(loc.blockIndex, Math.max(0, flat.length - 1))]?.block.id ?? null;
  return {
    status: 'stale', blockId: near, offset: 0,
    reason: loc.sourceRevision === doc.sourceRevision
      ? 'The paragraph this place pointed to is no longer in the document. Showing the nearest paragraph.'
      : 'The stored file changed after this place was saved, so the exact spot may be wrong. Showing the nearest paragraph.'
  };
}

// ---- Manuscript export (L12, W07) ---------------------------------------------------------------------------------------

export const EXPORT_FORMATS = ['docx', 'epub'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportNotice {
  severity: 'info' | 'warning';
  message: string;
  count: number;
}

export interface ExportReport {
  format: ExportFormat;
  /** Acts written as a heading level above the chapters (0 for a project without acts, which is exported exactly as before). */
  acts: number;
  chapters: number;
  scenes: number;
  words: number;
  images: number;
  bytes: number;
  notices: ExportNotice[];
}

export const EXPORT_STATES = ['running', 'succeeded', 'failed', 'cancelled'] as const;
export type ExportState = (typeof EXPORT_STATES)[number];

export interface ExportJob {
  id: string;
  projectId: string;
  format: ExportFormat;
  state: ExportState;
  /** Human-readable stage ("Reading chapters", "Writing file"). */
  stage: string;
  done: number;
  total: number;
  /** File name only (never the folder path). */
  fileName: string;
  report: ExportReport | null;
  /** What went wrong and what to do, when state is 'failed'. */
  error: string | null;
  updatedAt: string;
}

/** Report stored with a project that was created from a DOCX (L11). */
export interface StoredConversionReport {
  projectId: string;
  libraryItemId: string;
  sourceId: string;
  sourceRevision: number;
  /** Name of the preserved original this project came from. */
  originalName: string;
  createdAt: string;
  report: ConversionReport;
  /** What the editable project does not carry over (the editor has no images or tables yet). */
  editableNotices: ConversionNotice[];
}

export interface CreatedFromDocx {
  projectId: string;
  firstDocumentId: string;
  chapters: number;
  stored: StoredConversionReport;
}

/** What the exporters read: the saved revisions of a project's chapters and scenes in manuscript order. */
export interface ExportScene { id: string; title: string; doc: import('./records').EditorDoc }
export interface ExportChapter { id: string; title: string; doc: import('./records').EditorDoc; scenes: ExportScene[] }
export interface ExportAct { id: string; title: string; chapters: ExportChapter[] }
export type ExportTopItem = { type: 'chapter'; chapter: ExportChapter } | { type: 'act'; act: ExportAct };
export interface ExportManuscript {
  projectId: string;
  title: string;
  author: string;
  /** Chapters that are in no act, in order. */
  chapters: ExportChapter[];
  /** Acts that hold at least one chapter, in act order. Absent or empty for a project without acts. */
  acts?: ExportAct[];
  /**
   * The top level in manuscript order: acts that hold chapters and chapters in no act, interleaved as the one ordering function made them (NF-08\n   * amendment). Absent (older callers, tests): the chapters in no act first, then the acts.
   */
  top?: ExportTopItem[];
  /** Acts left out because they hold no chapters (reported, never silently dropped). */
  emptyActs?: number;
  /** ISO time of the newest saved revision included. */
  modifiedAt: string;
}
