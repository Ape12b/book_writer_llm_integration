// Knowledge: embedding settings, indexes, retrieval and citations (G04 to G07, G10).
// Pure types, validation and rules. No network, no storage, no secrets.
import { AppError } from './errors';
import { GRANT_PARTS, GRANT_PART_LABELS, type AdapterType, type CapabilityResult, type Destination, type GrantKind, type GrantPart } from './grove';
import { parseLocator, type ReaderLocator } from './reader';
import { isUuid } from './settings';

// ---------------------------------------------------------------------------------------------------------------------
// Limits (G10). One place, so the service, the UI text and the tests agree.

export const INDEX_LIMITS = {
  /** Characters per chunk (about 300 tokens). A chunk never spans two documents, sections or pages. */
  chunkChars: 1200,
  /** A trailing piece shorter than this is merged into the previous chunk of the same section. */
  minChunkChars: 120,
  /** At most this many chunks per source; a larger source is refused with an explanation, never half-indexed. */
  maxChunksPerUnit: 20_000,
  /** Texts per embedding request. */
  batchSize: 16,
  /** Retries of one batch after a rate limit, timeout or dropped connection. */
  maxRetries: 2,
  /** Indexing jobs running at once. Others wait as "queued". */
  maxConcurrentJobs: 1,
  topK: 6,
  maxTopK: 12,
  /** The context handed to a model never exceeds this many characters of source text. */
  contextChars: 6000,
  maxQueryChars: 2000,
  /** Limit of one embedding vector. */
  maxDimension: 8192,
  excerptChars: 240
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Embedding settings (separate from the chat model)

export interface EmbeddingConfig {
  /** null means no embedding service is configured: nothing is sent anywhere. */
  connectionId: string | null;
  modelId: string;
  revision: number;
  updatedAt: string | null;
}

export interface EmbeddingConfigInput { connectionId: string | null; modelId: string }

export function validateEmbeddingConfigInput(raw: Record<string, unknown>): EmbeddingConfigInput {
  const connectionId = raw.connectionId === undefined || raw.connectionId === null || raw.connectionId === '' ? null : raw.connectionId;
  if (connectionId !== null && !isUuid(connectionId)) throw new AppError('VALIDATION', 'Choose one of the saved connections.', { field: 'connectionId' });
  const m = raw.modelId === undefined || raw.modelId === null ? '' : raw.modelId;
  // eslint-disable-next-line no-control-regex
  if (typeof m !== 'string' || m.length > 200 || /[\u0000-\u001f\u007f]/.test(m)) throw new AppError('VALIDATION', 'The embedding model name is not valid.', { field: 'modelId' });
  const modelId = m.trim();
  if (connectionId !== null && modelId === '') throw new AppError('VALIDATION', 'Enter the embedding model name, or remove the embedding connection.', { field: 'modelId' });
  return { connectionId, modelId: connectionId === null ? '' : modelId };
}

/**
 * The identity of an embedding model for index compatibility. Two vectors are only comparable when they come from the same model
 * behind the same kind of server at the same address; any change means the index must be rebuilt (G05). The key never contains a secret.
 */
export function embeddingIdentity(adapterType: AdapterType, endpoint: string, modelId: string): string {
  let origin = endpoint;
  try { origin = new URL(endpoint).origin + new URL(endpoint).pathname.replace(/\/+$/, ''); } catch { /* keep the raw text */ }
  return `${adapterType}|${origin}|${modelId}`;
}

export interface EmbeddingView {
  config: EmbeddingConfig;
  /** Null when no connection is chosen or the chosen one was deleted. */
  connection: { id: string; name: string; adapterType: AdapterType; endpoint: string; destination: Destination } | null;
  /** null while nothing is configured. */
  identity: string | null;
  /** The last real embedding test for exactly this connection (same revision) and model, else "untested". */
  capability: CapabilityResult;
  /** True when a connection was chosen but no longer exists. */
  connectionMissing: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------
// What can be indexed: one unit per approved source part

export interface IndexSourceRef {
  kind: GrantKind;
  targetId: string;
  /** For a project: which part. Null for an imported book. */
  part: GrantPart | null;
}

export function normalizeSourceRef(raw: Record<string, unknown>): IndexSourceRef {
  if (raw.kind !== 'project' && raw.kind !== 'libraryItem') throw new AppError('VALIDATION', 'Choose a project or a book.');
  if (!isUuid(raw.targetId)) throw new AppError('VALIDATION', 'Invalid source.');
  if (raw.kind === 'libraryItem') return { kind: 'libraryItem', targetId: raw.targetId, part: null };
  if (!(GRANT_PARTS as readonly unknown[]).includes(raw.part)) throw new AppError('VALIDATION', 'Choose which part of the project to index.');
  return { kind: 'project', targetId: raw.targetId, part: raw.part as GrantPart };
}
export const unitKeyOf = (r: IndexSourceRef): string => `${r.kind}:${r.targetId}:${r.part ?? ''}`;
export const partLabel = (r: IndexSourceRef): string => (r.part ? GRANT_PART_LABELS[r.part] : 'Whole book');

export const INDEX_STATES = ['queued', 'extracting', 'embedding', 'ready', 'failed', 'cancelled'] as const;
export type IndexState = (typeof INDEX_STATES)[number];
export const isIndexState = (v: unknown): v is IndexState => (INDEX_STATES as readonly unknown[]).includes(v);
export const RUNNING_STATES: readonly IndexState[] = ['queued', 'extracting', 'embedding'];

/**
 * What the user sees. `stale` (the source changed after indexing), `incompatible` (indexed with another embedding model or
 * address), `missing` (the source file or project is gone) and `not_indexed` are derived from the current state, never stored.
 */
export const INDEX_DISPLAY_STATES = ['not_indexed', 'queued', 'extracting', 'embedding', 'ready', 'stale', 'incompatible', 'missing', 'failed', 'cancelled'] as const;
export type IndexDisplayState = (typeof INDEX_DISPLAY_STATES)[number];
export const INDEX_STATE_LABELS: Record<IndexDisplayState, string> = {
  not_indexed: 'Not indexed',
  queued: 'Queued',
  extracting: 'Extracting text',
  embedding: 'Embedding',
  ready: 'Ready',
  stale: 'Stale: source changed',
  incompatible: 'Needs rebuild: embedding model changed',
  missing: 'Source missing',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

export const LIMITATIONS = ['no_text_layer', 'some_pages_without_text', 'too_many_chunks', 'empty', 'unsupported_format', 'source_missing', 'extraction_partial'] as const;
export type ExtractionLimitation = (typeof LIMITATIONS)[number];
export const OCR_LIMITATION = 'Whole-document OCR is not performed during indexing. Use Select region in the PDF reader to extract text locally and save a reviewed passage to brainstorming.';
export function limitationMessage(l: ExtractionLimitation, n?: number): string {
  switch (l) {
    case 'no_text_layer': return `This document has no text layer (a scanned or image-only PDF), so there is nothing to index. ${OCR_LIMITATION}`;
    case 'some_pages_without_text': return `${n ?? 'Some'} page${n === 1 ? ' has' : 's have'} no text layer and ${n === 1 ? 'was' : 'were'} not indexed. ${OCR_LIMITATION}`;
    case 'too_many_chunks': return `This source is larger than the index limit of ${INDEX_LIMITS.maxChunksPerUnit.toLocaleString()} passages, so it was not indexed.`;
    case 'empty': return 'This source has no text to index.';
    case 'unsupported_format': return 'This format cannot be indexed.';
    case 'source_missing': return 'The stored file of this source is missing, so it cannot be indexed.';
    case 'extraction_partial': return 'Reading the text took too long or stopped early, so only part of this source was indexed.';
  }
}

/** One approved source as the Knowledge tab lists it. */
export interface IndexUnitView {
  key: string;
  ref: IndexSourceRef;
  title: string;
  partLabel: string;
  state: IndexDisplayState;
  /** The state of the latest job. It can differ from `state` (for example a cancelled rebuild keeps the earlier, still usable index). */
  jobState: IndexState | null;
  progress: { done: number; total: number } | null;
  chunkCount: number;
  /** The embedding model identity the stored vectors came from (no secrets). */
  embeddingIdentity: string | null;
  dimension: number | null;
  indexedAt: string | null;
  limitation: ExtractionLimitation | null;
  limitationMessage: string | null;
  error: { code: string; message: string } | null;
  /** True when a usable index exists (ready, or stale and still searchable only if allowed). */
  hasIndex: boolean;
  /** Why indexing cannot start now, in plain words, or null. */
  blockedReason: string | null;
  /** Set when the only thing missing is the user's confirmation that this source may be sent to the embedding service. */
  needsEmbeddingConfirmation: Destination | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Locators for sources that are not imported books

/** A place in a written manuscript document. `revision` is the document revision the chunk was made from. */
export interface ManuscriptLocator { v: 1; kind: 'manuscript'; projectId: string; documentId: string; revision: number; blockId: string; offset: number; quote: string }
export interface LoreLocator { v: 1; kind: 'lore'; projectId: string; entryId: string; revision: number; offset: number; quote: string }
export interface NoteLocator { v: 1; kind: 'note'; projectId: string; noteId: string; revision: number; offset: number; quote: string }
export type SourceLocator = ReaderLocator | ManuscriptLocator | LoreLocator | NoteLocator;

const clipQuote = (q: string): string => q.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160); // eslint-disable-line no-control-regex

/** Validates untrusted locator JSON (stored data or renderer input). Returns a clean copy. */
export function parseSourceLocator(v: unknown): SourceLocator {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError('VALIDATION', 'Invalid location');
  const o = v as Record<string, unknown>;
  if (o.kind === 'epub' || o.kind === 'pdf' || o.kind === 'docx') return parseLocator(v);
  const int = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max;
  if (o.v !== 1 || !isUuid(o.projectId) || typeof o.quote !== 'string' || !int(o.revision, 1_000_000) || !int(o.offset, 50_000_000)) throw new AppError('VALIDATION', 'Invalid location');
  const quote = clipQuote(o.quote);
  if (o.kind === 'manuscript') {
    if (!isUuid(o.documentId) || typeof o.blockId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(o.blockId)) throw new AppError('VALIDATION', 'Invalid location');
    return { v: 1, kind: 'manuscript', projectId: o.projectId, documentId: o.documentId, revision: o.revision, blockId: o.blockId, offset: o.offset, quote };
  }
  if (o.kind === 'lore') {
    if (!isUuid(o.entryId)) throw new AppError('VALIDATION', 'Invalid location');
    return { v: 1, kind: 'lore', projectId: o.projectId, entryId: o.entryId, revision: o.revision, offset: o.offset, quote };
  }
  if (o.kind === 'note') {
    if (!isUuid(o.noteId)) throw new AppError('VALIDATION', 'Invalid location');
    return { v: 1, kind: 'note', projectId: o.projectId, noteId: o.noteId, revision: o.revision, offset: o.offset, quote };
  }
  throw new AppError('VALIDATION', 'Unsupported location kind');
}

/** The same place with a different offset/quote. PDF offsets are a fraction of the page height, so a character position is mapped proportionally (approximate; the quote is the witness). */
export function locatorAt(base: SourceLocator, charOffset: number, blockLength: number, quote: string): SourceLocator {
  const q = clipQuote(quote);
  switch (base.kind) {
    case 'pdf': return { ...base, offset: blockLength > 0 ? Math.min(1, Math.max(0, charOffset / blockLength)) : 0, quote: q };
    case 'epub': case 'docx': return { ...base, offset: Math.max(0, charOffset), quote: q };
    default: return { ...base, offset: Math.max(0, charOffset), quote: q };
  }
}

/** A piece of source text as an extractor saw it: one paragraph, list item, heading, PDF page or lore body. */
export interface ExtractedBlock {
  /** What the block belongs to. A chunk never spans two different refs. */
  ref: ChunkRef;
  /** Chapter, scene, section or page heading shown in citations. */
  sectionTitle: string;
  /** A chunk never spans two different section keys. */
  sectionKey: string;
  text: string;
  /** Where the block starts. The chunk's locator is this, moved to the chunk's start offset. */
  locator: SourceLocator;
}

/** What an extractor found in one source part: text blocks and, when it could not read everything, an honest limitation. */
export interface ExtractedSource {
  blocks: ExtractedBlock[];
  limitation: ExtractionLimitation | null;
  /** For `some_pages_without_text`: how many pages. */
  limitationCount: number | null;
}

/** Short place text for a citation line. */
export function locatorLabel(loc: SourceLocator, sectionTitle: string): string {
  const t = sectionTitle.trim();
  switch (loc.kind) {
    case 'pdf': return `page ${loc.pageIndex + 1}${t ? ` · ${t}` : ''}`;
    case 'epub': return t || `section ${loc.spineIndex + 1}`;
    case 'docx': return t || 'document';
    case 'manuscript': return t || 'manuscript';
    case 'lore': return t || 'lore entry';
    case 'note': return t || 'brainstorming note';
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Chunks, citations, retrieval

/** The thing a chunk was made from, whose revision decides whether the chunk is still true. */
export interface ChunkRef { kind: 'document' | 'lore' | 'note' | 'source'; id: string; revision: number }

export const CITATION_RESOLUTIONS = ['resolved', 'stale', 'missing'] as const;
export type CitationResolution = (typeof CITATION_RESOLUTIONS)[number];

/**
 * A pointer from an answer to the passage it used. Every field is read from the stored chunk and re-checked against the live
 * source when the citation is created and again when it is opened; nothing is invented. `stale` means the source changed after
 * indexing (the passage may differ); `missing` means the source or its file is gone.
 */
export interface Citation {
  /** The chunk id. Answers cite these; ids that were not retrieved are rejected. */
  id: string;
  /** Display number within one retrieval, 1-based ("[1]"). */
  n: number;
  source: IndexSourceRef;
  /** The Library item or project the passage belongs to. */
  sourceTitle: string;
  /** Stored source file id (imported books) or the document/entry id (written work). */
  sourceId: string;
  /** The stored original revision (books) or document/entry revision (written work) the chunk was made from. */
  sourceRevision: number;
  /** SHA-256 of the passage text as it was indexed. */
  contentHash: string;
  sectionTitle: string;
  /** For example "page 12 · Chapter 3" or "Chapter 2". */
  locationLabel: string;
  excerpt: string;
  locator: SourceLocator;
  resolution: CitationResolution;
  /** Why it is stale or missing; null when resolved. */
  reason: string | null;
}

export interface RetrievedPassage {
  citation: Citation;
  score: number;
  text: string;
}

export type SkipReason =
  | { kind: 'not_indexed'; source: IndexSourceRef; title: string }
  | { kind: 'incompatible'; source: IndexSourceRef; title: string }
  | { kind: 'stale_excluded'; source: IndexSourceRef; title: string; chunks: number }
  | { kind: 'needs_confirmation'; source: IndexSourceRef; title: string; destination: Destination }
  | { kind: 'not_approved'; source: IndexSourceRef; title: string };

export interface RetrievalResult {
  query: string;
  profileId: string;
  /** The embedding model the query was embedded with. */
  embeddingIdentity: string | null;
  passages: RetrievedPassage[];
  /** Sources that were approved but contributed nothing, and why. */
  skipped: SkipReason[];
  /** True when nothing relevant was found. The assistant must say so rather than invent a citation. */
  insufficient: boolean;
  /** One plain sentence about the outcome. */
  summary: string;
  retrievedAt: string;
}

/** Where opening a citation should go. Produced by the service from the live source, not from the renderer. */
export interface CitationTarget {
  citation: Citation;
  /** 'reader': Library reader at `locator`. 'writing': Writing Hall tab for a document, lore entry or note. */
  open:
    | { to: 'reader'; itemId: string; locator: ReaderLocator }
    | { to: 'writing'; projectId: string; tab: 'manuscript' | 'lore' | 'brainstorm'; recordId: string; blockId: string | null; quote: string }
    | { to: 'none'; why: string };
}
