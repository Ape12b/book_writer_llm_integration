import type {
  AuthoredPreview, DocumentKind, DocumentRecord, EditorDoc, LibraryEntry, OutlineItem, Project, ProjectStatus,
  RecoveryDraftInfo, SaveReceipt, SearchHit, SettingKey, SettingsSchema
} from './index';
import type { Result } from './errors';
import type { Bookmark, EpubBookInfo, EpubChapter, EpubFindResult, ReaderLocator, ReaderMode, ReaderState, ReadingStatus } from './reader';
import type { PdfBookInfo, PdfFindResult } from './pdf';
import type { CreatedFromDocx, DocxDocument, ExportFormat, ExportJob, StoredConversionReport } from './docx';
import type { Collection, ImportJob, LibraryQuery, RemovalMode, RemovedEntry } from './library';
import type {
  BrainstormNote, LinkEndpointType, LinkView, LoreDraft, LoreEntry, LoreFilter, LoreType, NoteDraft, NoteFilter,
  RecordDraftKind, RecordRecoveryList, RecordRecoveryResult, PromotionRequest, PromotionResult, PromotionTargetKind, PromotionView, SceneNote
} from './lore';

/**
 * Narrow, typed command surface between renderer and privileged main process.
 * Every command is listed here; the preload bridge exposes only these, and main validates payloads.
 */
export interface AppInfo {
  appVersion: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  schemaVersion: number;
}

export interface NocturneCommands {
  'app:info': { request: void; response: AppInfo };
  'project:list': { request: { includeArchived?: boolean } | void; response: Project[] };
  'project:create': { request: { title: string; author?: string; synopsis?: string; clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'project:createDemo': { request: { clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'settings:getAll': { request: void; response: SettingsSchema };
  'settings:set': { request: { key: SettingKey; value: SettingsSchema[SettingKey] }; response: SettingsSchema };
  'workspace:get': { request: { workspace: string }; response: Record<string, unknown> | null };
  'workspace:set': { request: { workspace: string; state: Record<string, unknown> }; response: null };
  'project:update': {
    request: { id: string; expectedRevision: number; patch: { title?: string; author?: string; synopsis?: string; status?: ProjectStatus } };
    response: Project;
  };
  'document:outline': { request: { projectId: string }; response: OutlineItem[] };
  'document:get': { request: { id: string }; response: DocumentRecord };
  'document:create': { request: { projectId: string; kind: DocumentKind; parentId: string | null; title: string }; response: OutlineItem };
  'document:save': { request: { id: string; expectedRevision: number; editorJson: EditorDoc }; response: SaveReceipt };
  'document:rename': { request: { id: string; title: string }; response: OutlineItem };
  'document:move': { request: { id: string; parentId: string | null; index: number }; response: OutlineItem[] };
  'document:delete': { request: { id: string }; response: { deletedIds: string[] } };
  'document:restore': { request: { id: string }; response: { restoredIds: string[] } };
  'document:listDeleted': { request: { projectId: string }; response: OutlineItem[] };
  'document:search': { request: { projectId: string; query: string }; response: SearchHit[] };
  'library:list': { request: LibraryQuery | void; response: LibraryEntry[] };
  'library:get': { request: { itemId: string }; response: LibraryEntry };
  'library:update': { request: { itemId: string; expectedRevision: number; patch: { title?: string; author?: string; tags?: string[] } }; response: LibraryEntry };
  'library:markOpened': { request: { itemId: string }; response: null };
  'library:removed': { request: void; response: RemovedEntry[] };
  'library:remove': { request: { itemId: string; mode: RemovalMode }; response: RemovedEntry };
  'library:restore': { request: { itemId: string }; response: LibraryEntry };
  /** Irreversible. Imported items only; requires confirm: true. */
  'library:purge': { request: { itemId: string; confirm: boolean }; response: null };
  /** Opens the native file picker in the main process and starts one import job per chosen file. The renderer never supplies paths. */
  'import:choose': { request: void; response: ImportJob[] };
  'import:jobs': { request: void; response: ImportJob[] };
  'import:cancel': { request: { jobId: string }; response: ImportJob };
  'import:retry': { request: { jobId: string; allowDuplicate?: boolean }; response: ImportJob };
  'import:dismiss': { request: { jobId: string }; response: null };
  'collection:list': { request: void; response: Collection[] };
  'collection:create': { request: { name: string }; response: Collection };
  'collection:rename': { request: { id: string; expectedRevision: number; name: string }; response: Collection };
  'collection:delete': { request: { id: string }; response: null };
  'collection:addItem': { request: { collectionId: string; itemId: string }; response: Collection };
  'collection:removeItem': { request: { collectionId: string; itemId: string }; response: Collection };
  'library:authoredPreview': { request: { itemId: string }; response: AuthoredPreview };
  'recovery:list': { request: void; response: RecoveryDraftInfo[] };
  'recovery:restore': { request: { documentId: string }; response: SaveReceipt };
  'recovery:restoreAsCopy': { request: { documentId: string }; response: OutlineItem };
  'recovery:exportText': { request: { documentId: string }; response: { title: string; text: string } };
  'recovery:discard': { request: { documentId: string }; response: null };
  'recordRecovery:list': { request: void; response: RecordRecoveryList };
  /** Applies the draft to the record it was based on; refused (CONFLICT) if the record changed since. */
  'recordRecovery:apply': { request: { kind: RecordDraftKind; recordId: string }; response: RecordRecoveryResult };
  /** Explicit: replace the changed stored text with the draft. */
  'recordRecovery:applyOverStored': { request: { kind: RecordDraftKind; recordId: string }; response: RecordRecoveryResult };
  /** Explicit: restore the record from Recently deleted, then apply the draft. */
  'recordRecovery:restoreAndApply': { request: { kind: RecordDraftKind; recordId: string }; response: RecordRecoveryResult };
  'recordRecovery:saveAsNew': { request: { kind: RecordDraftKind; recordId: string }; response: RecordRecoveryResult };
  'recordRecovery:exportText': { request: { kind: RecordDraftKind; recordId: string }; response: { title: string; text: string } };
  'recordRecovery:discard': { request: { kind: RecordDraftKind; recordId: string }; response: null };
  'recordRecovery:discardCorrupt': { request: { file: string }; response: null };
  'lore:list': { request: { projectId: string; query?: string; type?: LoreType; tag?: string }; response: LoreEntry[] };
  'lore:listDeleted': { request: { projectId: string }; response: LoreEntry[] };
  'lore:get': { request: { id: string }; response: LoreEntry };
  'lore:create': { request: { projectId: string } & Partial<LoreDraft>; response: LoreEntry };
  'lore:update': { request: { id: string; expectedRevision: number; patch: Partial<LoreDraft> }; response: LoreEntry };
  'lore:delete': { request: { id: string }; response: null };
  'lore:restore': { request: { id: string }; response: LoreEntry };
  'note:list': { request: { projectId: string; query?: string; tag?: string }; response: BrainstormNote[] };
  'note:listDeleted': { request: { projectId: string }; response: BrainstormNote[] };
  'note:get': { request: { id: string }; response: BrainstormNote };
  'note:create': { request: { projectId: string } & Partial<NoteDraft>; response: BrainstormNote };
  'note:update': { request: { id: string; expectedRevision: number; patch: Partial<NoteDraft> }; response: BrainstormNote };
  'note:delete': { request: { id: string }; response: null };
  'note:restore': { request: { id: string }; response: BrainstormNote };
  'note:promote': { request: { noteId: string; target: PromotionRequest }; response: PromotionResult };
  'promotion:forNote': { request: { noteId: string }; response: PromotionView[] };
  'promotion:forTarget': { request: { kind: PromotionTargetKind; id: string }; response: PromotionView[] };
  'link:list': { request: { type: LinkEndpointType; id: string }; response: LinkView[] };
  'link:add': { request: { type: LinkEndpointType; id: string; otherType: LinkEndpointType; otherId: string; label?: string }; response: LinkView[] };
  'link:remove': { request: { linkId: string }; response: null };
  'sceneNote:get': { request: { documentId: string }; response: SceneNote };
  'sceneNote:save': { request: { documentId: string; expectedRevision: number; body: string }; response: SceneNote };
  /** Opens the preserved EPUB original for reading: reading order, contents and notices. Never changes the file. */
  'epub:open': { request: { itemId: string }; response: EpubBookInfo };
  /** One section as sanitized HTML (scripts, active content and remote resources removed; images inlined from the archive). */
  'epub:chapter': { request: { itemId: string; spineIndex: number }; response: EpubChapter };
  /** Converts the preserved DOCX original into a readable representation (headings, text, lists, tables, pictures) and a conversion report. Never changes the file. */
  'docx:open': { request: { itemId: string }; response: DocxDocument };
  /** Stops a running conversion of this item's DOCX, if any. */
  'docx:cancel': { request: { itemId: string }; response: null };
  /** Explicit action: creates a separate editable project from the DOCX and stores the conversion report with it. The original is not modified. */
  'docx:createProject': { request: { itemId: string; clientRequestId?: string }; response: CreatedFromDocx };
  /** The conversion report of a project that was created from a DOCX, or null for any other project. */
  'project:conversionReport': { request: { projectId: string }; response: StoredConversionReport | null };
  /** Shows the native Save dialog and starts exporting the saved manuscript. Returns null when the user cancels the dialog. Poll xport:status for progress. */
  'export:start': { request: { projectId: string; format: ExportFormat }; response: ExportJob | null };
  'export:status': { request: { jobId: string }; response: ExportJob };
  /** Safe to call at any time: nothing is written to the chosen file unless the export completes. */
  'export:cancel': { request: { jobId: string }; response: ExportJob };
  'reader:getState': { request: { itemId: string }; response: ReaderState | null };
  'reader:saveState': { request: { itemId: string; sourceId: string; locator: ReaderLocator | null; mode: ReaderMode; progress: number }; response: ReaderState };
  'reader:setStatus': { request: { itemId: string; status: ReadingStatus }; response: ReaderState | null };
  /** Searches the text of every section of the book (case-insensitive, 2 to 100 characters). */
  'epub:find': { request: { itemId: string; query: string }; response: EpubFindResult };
  /** Stops the running search, if any (the reader calls this when it closes). A search that is replaced by a newer one is cancelled automatically. */
  'epub:findCancel': { request: void; response: null };
  /** Opens the preserved PDF original for reading: page count and sizes, outline, and which pages have a text layer. Runs in a worker thread; never changes the file. */
  'pdf:open': { request: { itemId: string }; response: PdfBookInfo };
  /** Stops a running pdf:open analysis, if any. */
  'pdf:openCancel': { request: void; response: null };
  /** The bytes of the preserved PDF for the renderer's PDF.js worker (the renderer never supplies a path). Refused when the stored revision is not the one asked for. */
  'pdf:bytes': { request: { itemId: string; sourceRevision: number }; response: { sourceId: string; sourceRevision: number; data: Uint8Array } };
  /** One PDF.js support file (CMap, standard font or wasm decoder) from the app's own PDF.js package; the name is checked against an allowlist. */
  'pdf:asset': { request: { kind: 'cMapUrl' | 'standardFontDataUrl' | 'wasmUrl'; filename: string }; response: Uint8Array };
  /** Searches the text layer of every page (case-insensitive, 2 to 100 characters). Cancellable; pages without a text layer are counted, not searched. */
  'pdf:find': { request: { itemId: string; query: string }; response: PdfFindResult };
  'pdf:findCancel': { request: void; response: null };
  'bookmark:list': { request: { itemId: string }; response: Bookmark[] };
  'bookmark:add': { request: { itemId: string; label?: string; locator: ReaderLocator; progress: number }; response: Bookmark };
  'bookmark:rename': { request: { id: string; label: string }; response: Bookmark };
  'bookmark:remove': { request: { id: string }; response: null };
  'bookmark:restore': { request: { id: string }; response: Bookmark };
}

export type CommandName = keyof NocturneCommands;
export const COMMAND_NAMES: readonly CommandName[] = [
  'app:info', 'project:list', 'project:create', 'project:createDemo', 'settings:getAll', 'settings:set',
  'workspace:get', 'workspace:set', 'project:update',
  'document:outline', 'document:get', 'document:create', 'document:save', 'document:rename', 'document:move',
  'document:delete', 'document:restore', 'document:listDeleted', 'document:search',
  'library:list', 'library:get', 'library:update', 'library:markOpened', 'library:removed', 'library:remove', 'library:restore', 'library:purge',
  'library:authoredPreview',
  'import:choose', 'import:jobs', 'import:cancel', 'import:retry', 'import:dismiss',
  'collection:list', 'collection:create', 'collection:rename', 'collection:delete', 'collection:addItem', 'collection:removeItem',
  'recovery:list', 'recovery:restore', 'recovery:restoreAsCopy', 'recovery:exportText', 'recovery:discard',
  'recordRecovery:list', 'recordRecovery:apply', 'recordRecovery:applyOverStored', 'recordRecovery:restoreAndApply',
  'recordRecovery:saveAsNew', 'recordRecovery:exportText', 'recordRecovery:discard', 'recordRecovery:discardCorrupt',
  'lore:list', 'lore:listDeleted', 'lore:get', 'lore:create', 'lore:update', 'lore:delete', 'lore:restore',
  'note:list', 'note:listDeleted', 'note:get', 'note:create', 'note:update', 'note:delete', 'note:restore', 'note:promote',
  'promotion:forNote', 'promotion:forTarget', 'link:list', 'link:add', 'link:remove', 'sceneNote:get', 'sceneNote:save',
  'docx:open', 'docx:cancel', 'docx:createProject', 'project:conversionReport', 'export:start', 'export:status', 'export:cancel',
  'epub:open', 'epub:chapter', 'epub:find', 'epub:findCancel', 'pdf:open', 'pdf:openCancel', 'pdf:bytes', 'pdf:asset', 'pdf:find', 'pdf:findCancel', 'reader:getState', 'reader:saveState', 'reader:setStatus',
  'bookmark:list', 'bookmark:add', 'bookmark:rename', 'bookmark:remove', 'bookmark:restore'
];

export type NocturneApi = {
  invoke<C extends CommandName>(
    command: C,
    ...args: NocturneCommands[C]['request'] extends void ? [] : [NocturneCommands[C]['request']]
  ): Promise<Result<NocturneCommands[C]['response']>>;
  /**
   * Registers the renderer's answer to "the window wants to close": flush pending saves, then report
   * how many documents still have unsaved edits (0 means safe to close).
   */
  onCloseRequest(handler: () => Promise<{ unresolved: number }>): void;
};

export function isCommandName(value: unknown): value is CommandName {
  return typeof value === 'string' && (COMMAND_NAMES as readonly string[]).includes(value);
}