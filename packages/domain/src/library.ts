// Library catalog, collections, import jobs and removal (L01, L02, L03, L12, L13).

export const IMPORT_FORMATS = ['epub', 'pdf', 'docx'] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export const FORMAT_MEDIA_TYPES: Record<ImportFormat, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
};
export const FORMAT_LABELS: Record<ImportFormat, string> = { epub: 'EPUB', pdf: 'PDF', docx: 'Word (DOCX)' };

/** Largest file the importer accepts (bounded processing, L13). */
export const MAX_IMPORT_BYTES = 1024 * 1024 * 1024;

/** Why an import did not produce a Library item. Each kind has its own message and next step. */
export const IMPORT_FAILURE_KINDS = [
  'missing_file', 'parse_error', 'unsupported_format', 'encrypted', 'too_large', 'unsafe_archive', 'storage_failure', 'interrupted'
] as const;
export type ImportFailureKind = (typeof IMPORT_FAILURE_KINDS)[number];

export const IMPORT_JOB_STATES = ['running', 'succeeded', 'duplicate', 'failed', 'cancelled'] as const;
export type ImportJobState = (typeof IMPORT_JOB_STATES)[number];
export const IMPORT_STAGES = ['queued', 'reading', 'checking', 'inspecting', 'saving', 'done'] as const;
export type ImportStage = (typeof IMPORT_STAGES)[number];

/** A Library item that already holds the same bytes as a file being imported. */
export interface DuplicateRef {
  itemId: string;
  title: string;
  /** The existing item is in the Removed list (restoring it is an alternative to importing another copy). */
  removed: boolean;
}

export interface ImportFailure {
  kind: ImportFailureKind;
  /** What happened and what the user can do next. Contains no file contents. */
  message: string;
}

export interface ImportJob {
  id: string;
  fileName: string;
  state: ImportJobState;
  stage: ImportStage;
  bytesDone: number;
  bytesTotal: number;
  failure: ImportFailure | null;
  duplicates: DuplicateRef[];
  /** Set once the item exists (state 'succeeded'). */
  itemId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceMetadata {
  language?: string;
  publisher?: string;
  identifier?: string;
  /** EPUB only. 'fixed' means pre-paginated; the EPUB reader decides whether it can show it. */
  layout?: 'reflowable' | 'fixed';
  version?: string;
  /** Facts the reader and the conversion must tell the user about (for example comments in a DOCX). */
  notices: string[];
}

export interface SourceInfo {
  id: string;
  originalName: string;
  mediaType: string;
  byteSize: number;
  contentHash: string;
  /** Last-modified time of the file when it was imported, if the file system reported one. */
  originalModifiedAt: string | null;
  importedAt: string;
  metadata: SourceMetadata;
}

export type RemovalMode = 'catalog' | 'original' | 'project';
export const REMOVAL_MODES: readonly RemovalMode[] = ['catalog', 'original', 'project'];

export const LIBRARY_SORTS = ['updated', 'title', 'lastOpened'] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export interface LibraryQuery {
  /** Every word must occur in the title, author or a tag (case-insensitive). */
  query?: string;
  sort?: LibrarySort;
  collectionId?: string;
  kind?: 'imported' | 'authored';
}

export interface Collection {
  id: string;
  name: string;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** An item in the Removed list. */
export interface RemovedEntry {
  id: string;
  kind: 'imported' | 'authored';
  title: string;
  author: string;
  format: string;
  removedKind: RemovalMode;
  deletedAt: string;
  /** Imported items: the managed original can still be restored (catalog removal keeps it in place, original deletion keeps it in trash). */
  originalAvailable: boolean;
}

export const MAX_COLLECTION_NAME = 80;

/** A user-facing summary line for a failure kind. */
export const IMPORT_FAILURE_TITLES: Record<ImportFailureKind, string> = {
  missing_file: 'File not found',
  parse_error: 'File could not be read',
  unsupported_format: 'Format not supported',
  encrypted: 'File is protected',
  too_large: 'File is too large',
  unsafe_archive: 'Unsafe file contents',
  storage_failure: 'Could not save to Library storage',
  interrupted: 'Import was interrupted'
};
