// NF-10 capture (refinement task 13): saving a reading selection or an assistant idea as a brainstorming note, with provenance.
// Pure types and validation. Nothing here touches the network, storage or the renderer. Capture never transmits text anywhere: it only
// writes the user's confirmed text and its origin into the local catalog. See docs/DATA_CONTRACTS.md "Capture (NF-10)".
import { AppError } from './errors';
import type { Destination } from './grove';
import type { ReaderLocator, PdfLocator } from './reader';
import { parseLocator } from './reader';
import type { BrainstormNote, NotePlacementTarget } from './lore';
import { MAX_BODY, MAX_TITLE, normalizeList } from './lore';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export const CAPTURE_LIMITS = {
  maxTitle: MAX_TITLE,
  maxBody: MAX_BODY,
  /** The selected passage kept as the quote. A longer selection is refused (the user picks a shorter passage), never cut. */
  maxQuote: 8_000,
  /** Text kept on each side of the quote so it can be found again. */
  maxContext: 300,
  maxTags: 50,
  maxTagLength: 80,
  maxCitedPassages: 50,
  maxImageBytes: 4 * 1024 * 1024,
  maxImagePixels: 4_000_000,
  maxPlacements: 50
} as const;

/** A place in an imported book the idea came from. The server re-checks every field against the stored book. */
export interface CaptureReadingSource {
  /** Library item id of the imported book. */
  bookId: string;
  /** The stored original's revision the reader showed. A different current revision refuses the capture (nothing is saved for a copy the reader did not show). */
  bookRevision: number;
  /** Optional: the SHA-256 the renderer believes the stored original has. Checked when given; the stored value is always what is recorded. */
  contentHash?: string;
  locator: ReaderLocator;
  quote: string;
  prefix: string;
  suffix: string;
}

export interface CaptureManuscriptSource {
  kind:'manuscript'; documentId:string; documentRevision:number; blockId:string;
  quote:string; prefix:string; suffix:string;
}
export interface CaptureRegionExtraction {
  status:'pending'|'extracted'|'failed'; rawText:string; correctedText:string; engine:string|null; language:string|null;
}
export interface CaptureRegionRect { x:number; y:number; width:number; height:number }
export interface CapturePdfRegionSource {
  kind:'pdf-region'; bookId:string; bookRevision:number; contentHash?:string; locator:PdfLocator;
  rect:CaptureRegionRect; rotation:0|90|180|270; imageDataUrl:string; extraction:CaptureRegionExtraction;
}
export interface CaptureAttachmentView { dataUrl:string; mimeType:'image/png'; width:number; height:number; sha256:string }
export interface ManuscriptProvenanceView {
  documentId:string; projectId:string; documentTitle:string; documentRevision:number; blockId:string;
  quote:string; prefix:string; suffix:string; state:CaptureSourceState; reason:string|null;
  open:{to:'writing';projectId:string;documentId:string;blockId:string}|{to:'none';why:string};
}
export interface RegionProvenanceView {
  rect:CaptureRegionRect; rotation:0|90|180|270; width:number; height:number;
  extraction:CaptureRegionExtraction; attachmentHash:string;
}

export type CaptureSource =
  | ({ kind: 'reading' } & CaptureReadingSource)
  | CaptureManuscriptSource
  | CapturePdfRegionSource
  | {
      kind: 'assistant';
      /** The stored assistant answer. Profile, model, connection and destination are read from the stored message, never from the request. */
      messageId: string;
      /** Passages of that answer the idea relies on. Each must be one of the answer's citations. */
      citedChunkIds: string[];
      /** Present when the answer was about a selection in a book. */
      reading: CaptureReadingSource | null;
    };

export interface CaptureRequest {
  /** The writing project that receives the note. */
  projectId: string;
  title: string;
  body: string;
  tags: string[];
  adaptation?:string;
  placements?:NotePlacementTarget[];
  purpose?:'idea'|'reference';
  loreIds?:string[];
  source: CaptureSource;
  /** One key per opened dialog. The same key again returns the first result and writes nothing. */
  idempotencyKey: string;
}

export interface CaptureResult {
  /** false: the key was used before; the first result is returned and nothing was written. */
  created: boolean;
  note: BrainstormNote;
  provenance: NoteProvenanceView;
  /** Other live notes of this project captured from the same book with the same quote. Informational: a second capture is allowed, never dropped. */
  possibleDuplicates: { noteId: string; title: string }[];
}

// ---- Read side ----------------------------------------------------------------------------------------------------------

/** 'ok': the stored book is the one the idea came from. 'stale': the book is there but its stored revision or content changed. 'missing': the book is not in the Library (removed or purged). */
export type CaptureSourceState = 'ok' | 'stale' | 'missing';

/** Where opening the source goes. Same shape as `CitationTarget['open']` for the reader, so the same navigation code opens it. */
export type CaptureOpenTarget =
  | { to: 'reader'; itemId: string; locator: ReaderLocator }
  | { to: 'none'; why: string };

export interface ReadingProvenanceView {
  bookId: string;
  /** The title now (falls back to the title recorded at capture when the book is gone). */
  bookTitle: string;
  bookRevision: number;
  contentHash: string;
  locator: ReaderLocator;
  quote: string;
  prefix: string;
  suffix: string;
  state: CaptureSourceState;
  /** Plain words: why the state is not ok. Null when ok. */
  reason: string | null;
  open: CaptureOpenTarget;
}

export interface AssistantProvenanceView {
  messageId: string;
  profileId: string;
  profileName: string;
  /** As recorded when the idea was saved. */
  modelId: string;
  connectionName: string;
  destination: Destination | null;
  citedChunkIds: string[];
  /** 'ok': the stored answer still exists. 'message-deleted': the conversation was deleted or cleared; the note keeps the text the user saved. */
  state: 'ok' | 'message-deleted';
  reason: string | null;
  /** The assistant profile still exists (it may have been deleted since). */
  profileExists: boolean;
}

export interface NoteProvenanceView {
  noteId: string;
  projectId: string;
  kind: 'reading' | 'assistant' | 'manuscript' | 'pdf-region';
  /** The reading source: the selection itself, or for an assistant idea the selection the answer was about. */
  reading: ReadingProvenanceView | null;
  assistant: AssistantProvenanceView | null;
  manuscript?:ManuscriptProvenanceView;
  region?:RegionProvenanceView;
  /** Where the note lives, so a reader opened from here can offer a way back. */
  backTo: { to: 'writing'; projectId: string; tab: 'brainstorm'; recordId: string };
  createdAt: string;
}

// ---- Validation ---------------------------------------------------------------------------------------------------------

const bad = (m: string, field: string): AppError => new AppError('VALIDATION', m, { field });
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function text(v: unknown, field: string, max: number, opts: { required?: boolean; trim?: boolean } = {}): string {
  if (v === undefined || v === null) {
    if (opts.required) throw bad(`${field} is required.`, field);
    return '';
  }
  if (typeof v !== 'string') throw bad(`${field} must be text.`, field);
  const s = v.replace(/\r\n?/g, '\n');
  if (CONTROL.test(s)) throw bad(`${field} contains characters that cannot be saved.`, field);
  const out = opts.trim ? s.trim() : s;
  if (out.length > max) throw bad(`${field} can have at most ${max.toLocaleString()} characters.`, field);
  if (opts.required && out.trim() === '') throw bad(`${field} is required.`, field);
  return out;
}

function parseReading(raw: unknown, field: string): CaptureReadingSource {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('The book source is not valid.', field);
  const o = raw as Record<string, unknown>;
  if (!isId(o.bookId)) throw bad('The book is not valid.', `${field}.bookId`);
  if (typeof o.bookRevision !== 'number' || !Number.isInteger(o.bookRevision) || o.bookRevision < 1 || o.bookRevision > 1_000_000) throw bad('The book revision is not valid.', `${field}.bookRevision`);
  if (o.contentHash !== undefined && (typeof o.contentHash !== 'string' || !/^[0-9a-f]{64}$/i.test(o.contentHash))) throw bad('The content hash is not valid.', `${field}.contentHash`);
  const locator = parseLocator(o.locator);
  if (locator.sourceRevision !== o.bookRevision) throw bad('The location belongs to a different revision of the book.', `${field}.locator`);
  const quote = text(o.quote, 'The quote', CAPTURE_LIMITS.maxQuote, { required: true, trim: true });
  return {
    bookId: o.bookId, bookRevision: o.bookRevision, ...(o.contentHash === undefined ? {} : { contentHash: (o.contentHash as string).toLowerCase() }), locator, quote,
    prefix: text(o.prefix, 'The text before the quote', CAPTURE_LIMITS.maxContext), suffix: text(o.suffix, 'The text after the quote', CAPTURE_LIMITS.maxContext)
  };
}

export function parseNotePlacementTarget(raw:unknown):NotePlacementTarget {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Choose a valid manuscript destination.','placements');
  const o = raw as Record<string,unknown>;
  if (typeof o.kind !== 'string' || !['act','document','section'].includes(o.kind) || !isId(o.id)) throw bad('Choose a valid manuscript destination.','placements');
  if (o.kind === 'section' && (typeof o.blockId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(o.blockId))) throw bad('Choose a valid manuscript section.','placements.blockId');
  return {kind:o.kind as NotePlacementTarget['kind'],id:o.id,...(o.kind === 'section' ? {blockId:o.blockId as string} : {})};
}

function parseManuscript(o:Record<string,unknown>):CaptureManuscriptSource {
  if (!isId(o.documentId) || typeof o.documentRevision !== 'number' || !Number.isInteger(o.documentRevision) || o.documentRevision < 1 || o.documentRevision > 1_000_000) throw bad('The manuscript source is not valid.','source.documentId');
  if (typeof o.blockId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(o.blockId)) throw bad('The manuscript section is not valid.','source.blockId');
  return {kind:'manuscript',documentId:o.documentId,documentRevision:o.documentRevision,blockId:o.blockId,
    quote:text(o.quote,'The quote',CAPTURE_LIMITS.maxQuote,{required:true,trim:true}),
    prefix:text(o.prefix,'The text before the quote',CAPTURE_LIMITS.maxContext),suffix:text(o.suffix,'The text after the quote',CAPTURE_LIMITS.maxContext)};
}

function parseRegion(o:Record<string,unknown>):CapturePdfRegionSource {
  // Reuse the complete book/locator validation while allowing an image-only region.
  const r = parseReading({...o,quote:'Selected PDF image region',prefix:'',suffix:''},'source');
  if (r.locator.kind !== 'pdf') throw bad('A region must belong to a PDF page.','source.locator');
  const rect = o.rect as Record<string,unknown> | null;
  const finite = (n:unknown):n is number => typeof n === 'number' && Number.isFinite(n);
  if (!rect || !finite(rect.x) || !finite(rect.y) || !finite(rect.width) || !finite(rect.height) || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > 1.000001 || rect.y + rect.height > 1.000001) throw bad('The selected PDF region is not valid.','source.rect');
  if (![0,90,180,270].includes(o.rotation as number)) throw bad('The page rotation is not valid.','source.rotation');
  if (typeof o.imageDataUrl !== 'string' || o.imageDataUrl.length > Math.ceil(CAPTURE_LIMITS.maxImageBytes / 3) * 4 + 32 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(o.imageDataUrl)) throw bad('The region must be a PNG image no larger than 4 MiB.','source.imageDataUrl');
  const e = o.extraction as Record<string,unknown> | null;
  if (!e || typeof e.status !== 'string' || !['pending','extracted','failed'].includes(e.status)) throw bad('The extraction status is not valid.','source.extraction');
  const nullableText = (v:unknown,field:string) => v === null || v === undefined ? null : text(v,field,80,{trim:true});
  return {kind:'pdf-region',bookId:r.bookId,bookRevision:r.bookRevision,...(r.contentHash ? {contentHash:r.contentHash} : {}),locator:r.locator,
    rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},rotation:o.rotation as CapturePdfRegionSource['rotation'],imageDataUrl:o.imageDataUrl,
    extraction:{status:e.status as CaptureRegionExtraction['status'],rawText:text(e.rawText,'The extracted text',CAPTURE_LIMITS.maxBody),correctedText:text(e.correctedText,'The corrected text',CAPTURE_LIMITS.maxQuote),engine:nullableText(e.engine,'OCR engine'),language:nullableText(e.language,'OCR language')}};
}

/** Validates an untrusted capture request and returns a clean copy. Throws VALIDATION naming the field. No size is silently cut. */
export function parseCaptureRequest(raw: unknown): CaptureRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Invalid request.', 'request');
  const o = raw as Record<string, unknown>;
  if (!isId(o.projectId)) throw bad('Choose the project to save to.', 'projectId');
  if (!isId(o.idempotencyKey)) throw bad('The request has no valid idempotency key.', 'idempotencyKey');
  const title = text(o.title, 'The title', CAPTURE_LIMITS.maxTitle, { required: true, trim: true });
  const body = text(o.body ?? '', 'The text', CAPTURE_LIMITS.maxBody);
  const adaptation = o.adaptation === undefined ? undefined : text(o.adaptation,'Intended adaptation',CAPTURE_LIMITS.maxBody);
  if (o.purpose !== undefined && o.purpose !== 'idea' && o.purpose !== 'reference') throw bad('Choose idea or reference.','purpose');
  let loreIds:string[]|undefined;
  if (o.loreIds !== undefined) {
    if (!Array.isArray(o.loreIds) || o.loreIds.length>50 || o.loreIds.some(id=>!isId(id))) throw bad('Choose at most 50 valid lore entries.','loreIds');
    loreIds=[...new Set(o.loreIds as string[])];
  }
  let placements:NotePlacementTarget[]|undefined;
  if (o.placements !== undefined) {
    if (!Array.isArray(o.placements) || o.placements.length > CAPTURE_LIMITS.maxPlacements) throw bad('Use at most 50 manuscript destinations.','placements');
    placements = o.placements.map(parseNotePlacementTarget);
  }
  let tags: string[] = [];
  if (o.tags !== undefined) {
    if (!Array.isArray(o.tags) || o.tags.length > CAPTURE_LIMITS.maxTags) throw bad(`Use at most ${CAPTURE_LIMITS.maxTags} tags.`, 'tags');
    if (o.tags.some((t) => typeof t !== 'string' || t.length > CAPTURE_LIMITS.maxTagLength || CONTROL.test(t))) throw bad(`A tag can have at most ${CAPTURE_LIMITS.maxTagLength} characters.`, 'tags');
    tags = normalizeList(o.tags);
  }
  const s = o.source;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw bad('Say where the idea came from.', 'source');
  const so = s as Record<string, unknown>;
  let source: CaptureSource;
  if (so.kind === 'reading') {
    source = { kind: 'reading', ...parseReading(so, 'source') };
  } else if (so.kind === 'manuscript') {
    source = parseManuscript(so);
  } else if (so.kind === 'pdf-region') {
    source = parseRegion(so);
  } else if (so.kind === 'assistant') {
    if (!isId(so.messageId)) throw bad('The assistant answer is not valid.', 'source.messageId');
    let cited: string[] = [];
    if (so.citedChunkIds !== undefined) {
      if (!Array.isArray(so.citedChunkIds) || so.citedChunkIds.length > CAPTURE_LIMITS.maxCitedPassages || so.citedChunkIds.some((c) => !isId(c))) throw bad('The cited passages are not valid.', 'source.citedChunkIds');
      cited = [...new Set(so.citedChunkIds as string[])];
    }
    source = { kind: 'assistant', messageId: so.messageId, citedChunkIds: cited, reading: so.reading === undefined || so.reading === null ? null : parseReading(so.reading, 'source.reading') };
  } else throw bad('Unknown source kind.', 'source.kind');
  return { projectId: o.projectId, title, body, tags, source, idempotencyKey: o.idempotencyKey,...(adaptation === undefined ? {} : {adaptation}),...(placements === undefined ? {} : {placements}),...(o.purpose===undefined?{}:{purpose:o.purpose as 'idea'|'reference'}),...(loreIds===undefined?{}:{loreIds}) };
}
