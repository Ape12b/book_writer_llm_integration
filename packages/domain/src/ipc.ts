import type {
  AuthoredPreview, DocumentKind, DocumentRecord, EditorDoc, LibraryEntry, OutlineItem, Project, ProjectStatus,
  RecoveryDraftInfo, SaveReceipt, SearchHit, SettingKey, SettingsSchema
} from './index';
import type { Result } from './errors';
import type { JournalTarget, JournalContext, JournalAssignment, JournalSubjectType, JournalSummaryTarget, JournalSummaryView, JournalSummaryRun } from './journal';
import type { ActDeleteResult, ActRecord, ActRestoreResult, DeletedAct } from './acts';
import type { DiscoverRequest, DiscoveryResult } from './discovery';
import type { EmbeddingView, IndexUnitView, RetrievalResult, CitationTarget } from './knowledge';
import type { AdapterType, AssistantView, ConnectionStatus, ConnectionView, CredentialStoreInfo, Destination, GrantKind, GrantPart, ProfileInput, StoredProvider } from './grove';
import type { Bookmark, EpubBookInfo, EpubChapter, EpubFindResult, ReaderLocator, ReaderMode, ReaderState, ReadingStatus } from './reader';
import type { PdfBookInfo, PdfFindResult } from './pdf';
import type { ChatMessageView, ChatPlace, ChatRunView, ChatSendRequest, ChatStatus, ChatThreadSummary, EditProposal, SentContext } from './chat';
import type { StagingApplyRequest, StagingApplyResult, StagingBuildView, StagingChooseRequest } from './staging';
import type { CreatedFromDocx, DocxDocument, ExportFormat, ExportJob, StoredConversionReport } from './docx';
import type { Collection, ImportJob, LibraryQuery, RemovalMode, RemovedEntry } from './library';
import type {
  BrainstormNote, LinkEndpointType, LinkView, LoreDraft, LoreEntry, LoreFilter, LoreType, NoteDraft, NoteFilter, NotePlacement, NotePlacementTarget,
  RecordDraftKind, RecordRecoveryList, RecordRecoveryResult, PromotionRequest, PromotionResult, PromotionTargetKind, PromotionView, SceneNote,
  AppendLoreFromSelection, CreateLoreFromSelection, LoreEvidenceView, SelectionLoreResult
} from './lore';
import type { CaptureAttachmentView, CaptureRequest, CaptureResult, NoteProvenanceView } from './capture';
import type { RebuildCountsResult, WordCountsView } from './counting';
import type { ActivityKind, GoalRecord, GoalSaveRequest, HauntingOverview } from './haunting';
import type { MentionEvidencePage, MentionEvidenceRequest } from './mention-evidence';
import type { LoreMentionList, LoreMentionListRequest, LoreMentionsView, RebuildMentionsResult } from './mention-index';
import type { ReplaceApplyRequest, ReplaceApplyResult, ReplaceBatchView, ReplacePreviewRequest, ReplaceUndoResult, ReplacementPreview } from './replace';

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

export type BooksSearchUnavailableReason = 'permission_denied' | 'offline' | 'unreachable' | 'browser_unavailable';
export interface BooksSearchAvailability {
  allowed: boolean;
  online: boolean;
  available: boolean;
  reason?: BooksSearchUnavailableReason;
}

export interface NocturneCommands {
  'journal:context':{request:{projectId:string;target:JournalTarget};response:JournalContext};
  'journal:assign':{request:{projectId:string;subjectType:JournalSubjectType;subjectId:string;target:NotePlacementTarget};response:JournalAssignment};
  'journal:unassign':{request:{projectId:string;subjectType:JournalSubjectType;assignmentId:string};response:null};
  'journal:summary':{request:{projectId:string;target:JournalSummaryTarget};response:JournalSummaryView};
  'journal:refreshSummary':{request:{projectId:string;target:JournalSummaryTarget;force?:boolean};response:JournalSummaryRun};
  'journal:summaryStatus':{request:{runId:string};response:JournalSummaryRun};
  'journal:cancelSummary':{request:{runId:string};response:{cancelled:boolean}};
  'app:info': { request: void; response: AppInfo };
  'project:list': { request: { includeArchived?: boolean } | void; response: Project[] };
  'project:create': { request: { title: string; author?: string; synopsis?: string; clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'project:createDemo': { request: { clientRequestId?: string }; response: { project: Project; firstDocumentId: string } };
  'settings:getAll': { request: void; response: SettingsSchema };
  'settings:set': { request: { key: SettingKey; value: SettingsSchema[SettingKey] }; response: SettingsSchema };
  'workspace:get': { request: { workspace: string }; response: Record<string, unknown> | null };
  /** Plunder & Prose haunting model (docs/HAUNTING_MODEL.md). The overview computes every project's decay stage and the emblem stage at the server clock. */
  'haunting:overview': { request: void; response: HauntingOverview };
  /** Stamps haunting.lastActiveAt (real use of the app). Returns the stamp. Call on use, not on a timer. */
  'haunting:touch': { request: void; response: { lastActiveAt: string } };
  'haunting:goals': { request: { projectId: string }; response: GoalRecord[] };
  'haunting:saveGoal': { request: GoalSaveRequest; response: GoalRecord };
  'haunting:archiveGoal': { request: { projectId: string; goalId: string }; response: { ok: true } };
  'haunting:setPaused': { request: { projectId: string; paused: boolean }; response: HauntingOverview };
  'haunting:record': { request: { projectId: string; kind: ActivityKind; amount?: number; goalId?: string | null }; response: HauntingOverview };
  'workspace:set': { request: { workspace: string; state: Record<string, unknown> }; response: null };
  'project:update': {
    request: { id: string; expectedRevision: number; patch: { title?: string; author?: string; synopsis?: string; status?: ProjectStatus } };
    response: Project;
  };
  'document:outline': { request: { projectId: string }; response: OutlineItem[] };
  'document:get': { request: { id: string }; response: DocumentRecord };
  /** ctId (chapters only) puts the new chapter at the end of that act; without it the chapter is in no act. */
  'document:create': { request: { projectId: string; kind: DocumentKind; parentId: string | null; title: string; actId?: string | null }; response: OutlineItem };
  'document:save': { request: { id: string; expectedRevision: number; editorJson: EditorDoc }; response: SaveReceipt };
  'document:rename': { request: { id: string; title: string }; response: OutlineItem };
  /**
   * Moves a chapter or scene to index among its new siblings. For a chapter, ctId names the act it goes into (null = in no act);
   * leave it out to keep the chapter in its current act and only reorder. Scenes never take ctId. Into no act, index is a slot in the one top-level sequence of acts and chapters in no act. Both the old and the new sibling
   * lists are renumbered, so positions stay dense. Does not change the document's revision.
   */
  'document:move': { request: { id: string; parentId: string | null; /** Absent: the end of the act, or for a chapter leaving an act, immediately after that act. */ index?: number; actId?: string | null }; response: OutlineItem[] };
  /** Live acts of a project in act order (empty for a project without acts). */
  'act:list': { request: { projectId: string }; response: ActRecord[] };
  'act:listDeleted': { request: { projectId: string }; response: DeletedAct[] };
  /** Adds an act at the end of the top-level sequence. */
  'act:create': { request: { projectId: string; title: string }; response: ActRecord };
  /** Refused with CONFLICT when the act changed since xpectedRevision. */
  'act:rename': { request: { id: string; expectedRevision: number; title: string }; response: ActRecord };
  /** Recoverable. The act's chapters are NOT deleted: they leave the act and take its place in the top-level sequence in their own order. They are listed in the result. */
  'act:delete': { request: { id: string; expectedRevision: number }; response: ActDeleteResult };
  /** Puts the act back immediately before its first former chapter that is still in no act (else at its recorded slot) and re-attaches those chapters in their recorded order. */
  'act:restore': { request: { id: string; expectedRevision: number }; response: ActRestoreResult };
  /** Moves an act, with its chapters, to index (0-based) in the top-level sequence of acts and chapters in no act. Returns all live acts. */
  'act:reorder': { request: { id: string; expectedRevision: number; index: number }; response: ActRecord[] };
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
  /** Read-only permission and connectivity check. Does not open a browser or transmit book queries. */
  'library:searchAvailability': { request: Record<string, never>; response: BooksSearchAvailability };
  /** Ghost Librarian: opens a validated Books search only after an explicit choice, permission and a successful connection check. opened: true confirms a browser launch. */
  'library:searchBooks': { request: { query: string }; response: { opened: boolean; reason?: BooksSearchUnavailableReason } };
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
  /** NF-09: confirmed Create lore from a quote selected in the manuscript. Idempotent by requestId; provenance (document, revision, block, offsets, quote) is stored with the entry. */
  'lore:createFromSelection': { request: CreateLoreFromSelection; response: SelectionLoreResult };
  /** NF-09: confirmed Append to lore. The text is added to the body exactly as confirmed. Idempotent by requestId; CONFLICT when the entry changed since the dialog opened. */
  'lore:appendFromSelection': { request: AppendLoreFromSelection; response: SelectionLoreResult };
  /** Quotes an entry was created from or extended with, each with where the quote is now. */
  'lore:evidence': { request: { loreId: string }; response: LoreEvidenceView[] };
  /** NF-09: what a replace-all would change. Read-only. */
  'replace:preview': { request: ReplacePreviewRequest; response: ReplacementPreview };
  /** NF-09: applies the chosen items to every affected document in one transaction (expected revisions checked), journaled for one Undo. */
  'replace:apply': { request: ReplaceApplyRequest; response: ReplaceApplyResult };
  /** NF-09: one Undo for a whole replace-all; documents edited since are refused individually and never overwritten. */
  'replace:undo': { request: { batchId: string }; response: ReplaceUndoResult };
  /** The newest replace-all of a project that still has documents to put back, or null. */
  'replace:latest': { request: { projectId: string }; response: ReplaceBatchView | null };
  'note:list': { request: { projectId: string; query?: string; tag?: string }; response: BrainstormNote[] };
  'note:listDeleted': { request: { projectId: string }; response: BrainstormNote[] };
  'note:get': { request: { id: string }; response: BrainstormNote };
  'note:create': { request: { projectId: string } & Partial<NoteDraft>; response: BrainstormNote };
  'note:update': { request: { id: string; expectedRevision: number; patch: Partial<NoteDraft> }; response: BrainstormNote };
  'note:delete': { request: { id: string }; response: null };
  'note:restore': { request: { id: string }; response: BrainstormNote };
  'note:placements': {request:{noteId:string};response:NotePlacement[]};
  'note:place': {request:{noteId:string;target:NotePlacementTarget};response:NotePlacement};
  'note:unplace': {request:{placementId:string};response:null};
  /** NF-10: confirmed save of a reading selection or an assistant idea as a brainstorming note, with provenance, in one transaction. Idempotent by idempotencyKey. Sends nothing anywhere. */
  'capture:saveIdea': { request: CaptureRequest; response: CaptureResult };
  /** NF-10: where a captured note came from and whether that place still resolves. null for a note that was written by hand. */
  'capture:provenance': { request: { noteId: string }; response: NoteProvenanceView | null };
  'capture:attachment': {request:{noteId:string};response:CaptureAttachmentView|null};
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
  /**
   * Import staging (NF-07). Opens the native folder or file picker in the main process (the renderer never supplies a path), starts building
   * a preview plan in the background and returns its progress at once; null when the user closes the picker. Writes nothing.
   */
  'staging:choose': { request: StagingChooseRequest; response: StagingBuildView | null };
  /** Progress of the build, then the plan (items with classification, hierarchy, warnings and duplicates) when it is ready. */
  'staging:poll': { request: { id: string }; response: StagingBuildView };
  /** Cancels a build, discards a preview, or stops an apply that has not reached its point of no return. Nothing is written. */
  'staging:cancel': { request: { id: string }; response: StagingBuildView };
  /**
   * Applies the plan with the user's corrections (only target, parent, position, title, lore type and the duplicate choices are taken).
   * Re-checks every source file against the plan's hashes, then writes everything in one transaction or nothing at all.
   */
  'staging:apply': { request: StagingApplyRequest; response: StagingApplyResult };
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
  /** Whether the operating system can protect API keys. When it cannot, no key is stored. */
  'grove:credentialStore': { request: void; response: CredentialStoreInfo };
  /** Saved connections with their last test result from this session ("Not tested" after a restart). Never contains a key. */
  'connection:list': { request: void; response: ConnectionView[] };
  /** Creates (no id) or updates a connection. apiKey is write-only: it is encrypted by the operating system and never returned. A saved change resets the test result. */
  'connection:save': { request: { id?: string; expectedRevision?: number; name: string; adapterType: AdapterType; provider?: StoredProvider; endpoint: string; modelId?: string; apiKey?: string; removeCredential?: boolean }; response: ConnectionView };
  /** Deletes the connection and its stored key. Assistants that used it are kept without a connection. */
  'connection:delete': { request: { id: string }; response: { assistantsUpdated: number } };
  /** User-started test: a real request to the configured address. Resolves with the outcome (available, unreachable, ...); never invents one. */
  'connection:test': { request: { id: string }; response: ConnectionStatus };
  'connection:cancelTest': { request: { id: string }; response: ConnectionStatus };
  /**
   * Explicit Detect/Refresh (NF-05): GET requests only, to the saved connection's address (`connectionId`) or to an unsaved form's address
   * (`draft`, key used for this request only and never stored or logged). Lists models and, where the runtime reports it, which are loaded.
   * Resolves with the outcome including typed failures (`error`); rejects only when the request is invalid (bad address, key over plain
   * http beyond this computer, unknown connection). Loaded state the runtime does not provide is 'unknown', never "not loaded".
   * Never scans ports, starts a runtime, or fetches or loads a model, and never shows generation or embedding as working.
   */
  'connection:discover': { request: DiscoverRequest; response: DiscoveryResult };
  /** Cancels a running discovery by the requestId it was started with. `cancelled` is false when nothing with that id was running. */
  'connection:cancelDiscover': { request: { requestId: string }; response: { cancelled: boolean } };
  /** User-started: one real, tiny generation request (small token limit, cancellable with connection:cancelTest) to the connection's chosen model. Fixed text only; no book or manuscript content is sent. */
  'connection:testGeneration': { request: { id: string }; response: ConnectionStatus };
  /** User-started: one real embedding request with two short fixed phrases to modelId. Verifies that vectors of one consistent length come back. No book or manuscript content is sent. */
  'connection:testEmbedding': { request: { id: string; modelId: string }; response: ConnectionStatus };
  /** The embedding service, configured separately from any chat model. Nothing is sent until a connection and model are chosen. */
  'embedding:get': { request: void; response: EmbeddingView };
  'embedding:save': { request: { connectionId: string | null; modelId: string; expectedRevision: number }; response: EmbeddingView };
  /** The user confirms that this assistant's approved sources may be sent to the embedding service's CURRENT destination. */
  'embedding:confirmDestination': { request: { profileId: string; destination: Destination }; response: AssistantView };
  /** Approved sources of one assistant with their index state and progress. */
  'knowledge:units': { request: { profileId: string }; response: IndexUnitView[] };
  /** Starts (or resumes) indexing of one approved source part. 
ebuild discards a resumable partial index and re-embeds everything. Runs in the background; poll knowledge:units. */
  'knowledge:index': { request: { profileId: string; kind: GrantKind; targetId: string; part?: GrantPart; rebuild?: boolean }; response: IndexUnitView };
  'knowledge:cancel': { request: { kind: GrantKind; targetId: string; part?: GrantPart }; response: null };
  'knowledge:removeIndex': { request: { kind: GrantKind; targetId: string; part?: GrantPart }; response: null };
  /** Retrieval for an assistant: scope check, query embedding, scored search over authorized, fresh chunks, citations. Sends only the query text to the embedding service. */
  'knowledge:retrieve': { request: { profileId: string; query: string; topK?: number }; response: RetrievalResult };
  /** Re-checks a cited passage against the live source and says where to open it. */
  'knowledge:openCitation': { request: { chunkId: string }; response: CitationTarget };
  /** What an assistant can do right now (connection, model, sources, embedding) in plain terms. Makes no network request. */
  'chat:status': { request: { profileId: string }; response: ChatStatus };
  /** Starts one request. Checks permissions BEFORE retrieval and again immediately before sending; returns at once and runs in the background. Poll chat:poll. */
  'chat:send': { request: ChatSendRequest; response: ChatRunView };
  /** The current state of a request with the answer so far. */
  'chat:poll': { request: { runId: string }; response: ChatRunView };
  /** Stops the request. Aborts the HTTP request for real; the partial answer is kept and labelled as stopped. */
  'chat:cancel': { request: { runId: string }; response: ChatRunView };
  /** The stored conversation of one assistant in one place (a book or a project). */
  'chat:thread': { request: { profileId: string; place: ChatPlace }; response: { threadId: string | null; messages: ChatMessageView[] } };
  'chat:threads': { request: { profileId?: string }; response: ChatThreadSummary[] };
  /** What left the computer for one answer: passages, destination, model. Null when nothing was sent. */
  'chat:sent': { request: { messageId: string }; response: SentContext | null };
  'chat:deleteThread': { request: { threadId: string }; response: null };
  'chat:clearAll': { request: { profileId?: string }; response: { deleted: number } };
  /** Suggested replacements for manuscript text, with live checks of whether each can still be applied. */
  'proposal:list': { request: { projectId: string; documentId?: string }; response: EditProposal[] };
  /** Applies the (optionally edited) replacement through the manuscript save path with a revision snapshot. Refused when the text changed since the suggestion. */
  'proposal:accept': { request: { id: string; expectedDocumentRevision: number; editedText?: string }; response: { proposal: EditProposal; receipt: SaveReceipt } };
  'proposal:reject': { request: { id: string }; response: EditProposal };
  /** Restores the text from before an accepted suggestion, only when nothing was saved after it. */
  'proposal:undo': { request: { id: string; expectedDocumentRevision: number }; response: { proposal: EditProposal; receipt: SaveReceipt } };
  'assistant:list': { request: void; response: AssistantView[] };
  /** Ensures the app assistant uses a configured saved model. No network request or source approval. Presets are optional. */
  'assistant:ensureDefault': { request:void;response:AssistantView };
  'assistant:save': { request: { id?: string; expectedRevision?: number } & Partial<ProfileInput>; response: AssistantView };
  /** Copies the profile without its source approvals: the copy has to be approved again. */
  'assistant:duplicate': { request: { id: string }; response: AssistantView };
  'assistant:delete': { request: { id: string }; response: null };
  /** Creates the optional starter assistants that do not exist yet. They have no connection and no source access. */
  'assistant:addStarters': { request: void; response: AssistantView[] };
  /** Approves one project (chosen parts) or one imported book for this assistant. When the assistant's connection leaves this computer, confirmDestination must name that destination. */
  'assistant:grant': { request: { profileId: string; kind: GrantKind; targetId: string; parts?: GrantPart[]; confirmDestination?: Destination }; response: AssistantView };
  'assistant:revoke': { request: { grantId: string }; response: AssistantView };
  'assistant:forgetGrant': { request: { grantId: string }; response: AssistantView };
  /** The user confirms that the assistant's approved sources may be sent to its connection's current destination. */
  'assistant:confirmScope': { request: { profileId: string; destination: Destination }; response: AssistantView };
  /** Tower analytics (NF-01): the persisted word counts of a project, aggregated per act, chapter, scene and project, with the freshness of each document. Read-only; never recounts. */
  'analytics:wordCounts': { request: { projectId: string }; response: WordCountsView };
  /** Recounts every document of the project in the background and returns at once; poll `analytics:wordCounts` (state 'rebuilding', progress). Joins a rebuild that is already running. */
  'analytics:rebuildCounts': { request: { projectId: string }; response: RebuildCountsResult };
  /** Stops a running rebuild. Counts finished so far stay; the rest stays stale. `cancelled` is false when nothing was running. */
  'analytics:cancelRebuild': { request: { projectId: string }; response: { cancelled: boolean } };
  /** Tower analytics (NF-02): for EVERY live lore entry of the project (zero-mention ones included) the explicit, alias and name mention counts, distinct scenes/chapters/acts, ambiguous spans (separate) and the unresolved explicit targets, from the stored mention index, with freshness. Read-only; never reindexes. */
  'analytics:loreMentions': { request: { projectId: string }; response: LoreMentionsView };
  /** The stored mentions (ids and NF-13 anchors, manuscript order) behind one entry's count. `loreId` may also be a deleted or missing target. Navigation is resolved by the evidence resolver (task 18), not here. */
  'analytics:loreMentionList': { request: LoreMentionListRequest; response: LoreMentionList };
  /** Evidence resolver (NF-02): for mention ids, or for one entry's count (optionally one kind and one chapter/scene/act bucket, paged), each stored mention re-found in the CURRENT document: excerpt, manuscript location, resolution ok/moved/stale/missing, index freshness and a navigation target. Read-only; project scoped. */
  'analytics:mentionEvidence': { request: MentionEvidenceRequest; response: MentionEvidencePage };
  /** Re-extracts every document of the project in the background and returns at once; poll `analytics:loreMentions` (state 'rebuilding', progress). Joins a rebuild that is already running. */
  'analytics:rebuildMentions': { request: { projectId: string }; response: RebuildMentionsResult };
  /** Stops a running mention rebuild. Documents finished so far stay; the rest stays stale. */
  'analytics:cancelMentionRebuild': { request: { projectId: string }; response: { cancelled: boolean } };
}

export type CommandName = keyof NocturneCommands;
export const COMMAND_NAMES: readonly CommandName[] = [
  'journal:context','journal:assign','journal:unassign','journal:summary','journal:refreshSummary','journal:summaryStatus','journal:cancelSummary',
  'app:info', 'project:list', 'project:create', 'project:createDemo', 'settings:getAll', 'settings:set',
  'workspace:get', 'workspace:set', 'project:update',
  'haunting:overview', 'haunting:touch', 'haunting:goals', 'haunting:saveGoal', 'haunting:archiveGoal', 'haunting:setPaused', 'haunting:record',
  'document:outline', 'document:get', 'document:create', 'document:save', 'document:rename', 'document:move',
  'document:delete', 'document:restore', 'document:listDeleted', 'document:search',
  'act:list', 'act:listDeleted', 'act:create', 'act:rename', 'act:delete', 'act:restore', 'act:reorder',
  'library:list', 'library:get', 'library:update', 'library:markOpened', 'library:removed', 'library:remove', 'library:restore', 'library:purge',
  'library:authoredPreview', 'library:searchAvailability', 'library:searchBooks',
  'import:choose', 'import:jobs', 'import:cancel', 'import:retry', 'import:dismiss',
  'collection:list', 'collection:create', 'collection:rename', 'collection:delete', 'collection:addItem', 'collection:removeItem',
  'recovery:list', 'recovery:restore', 'recovery:restoreAsCopy', 'recovery:exportText', 'recovery:discard',
  'recordRecovery:list', 'recordRecovery:apply', 'recordRecovery:applyOverStored', 'recordRecovery:restoreAndApply',
  'recordRecovery:saveAsNew', 'recordRecovery:exportText', 'recordRecovery:discard', 'recordRecovery:discardCorrupt',
  'lore:list', 'lore:listDeleted', 'lore:get', 'lore:create', 'lore:update', 'lore:delete', 'lore:restore',
  'lore:createFromSelection', 'lore:appendFromSelection', 'lore:evidence', 'replace:preview', 'replace:apply', 'replace:undo', 'replace:latest',
  'note:list', 'note:listDeleted', 'note:get', 'note:create', 'note:update', 'note:delete', 'note:restore', 'note:promote',
  'note:placements','note:place','note:unplace',
  'capture:saveIdea', 'capture:provenance','capture:attachment',
  'promotion:forNote', 'promotion:forTarget', 'link:list', 'link:add', 'link:remove', 'sceneNote:get', 'sceneNote:save',
  'staging:choose', 'staging:poll', 'staging:cancel', 'staging:apply',
  'docx:open', 'docx:cancel', 'docx:createProject', 'project:conversionReport', 'export:start', 'export:status', 'export:cancel',
  'epub:open', 'epub:chapter', 'epub:find', 'epub:findCancel', 'pdf:open', 'pdf:openCancel', 'pdf:bytes', 'pdf:asset', 'pdf:find', 'pdf:findCancel', 'reader:getState', 'reader:saveState', 'reader:setStatus',
  'bookmark:list', 'bookmark:add', 'bookmark:rename', 'bookmark:remove', 'bookmark:restore',
  'grove:credentialStore', 'connection:list', 'connection:save', 'connection:delete', 'connection:test', 'connection:cancelTest',
  'assistant:list', 'assistant:ensureDefault', 'assistant:save', 'assistant:duplicate', 'assistant:delete', 'assistant:addStarters', 'assistant:grant', 'assistant:revoke',
  'assistant:forgetGrant', 'assistant:confirmScope',
  'connection:discover', 'connection:cancelDiscover',
  'connection:testGeneration', 'connection:testEmbedding', 'embedding:get', 'embedding:save', 'embedding:confirmDestination',
  'knowledge:units', 'knowledge:index', 'knowledge:cancel', 'knowledge:removeIndex', 'knowledge:retrieve', 'knowledge:openCitation',
  'chat:status', 'chat:send', 'chat:poll', 'chat:cancel', 'chat:thread', 'chat:threads', 'chat:sent', 'chat:deleteThread', 'chat:clearAll',
  'proposal:list', 'proposal:accept', 'proposal:reject', 'proposal:undo',
  'analytics:wordCounts', 'analytics:rebuildCounts', 'analytics:cancelRebuild',
  'analytics:loreMentions', 'analytics:loreMentionList', 'analytics:mentionEvidence', 'analytics:rebuildMentions', 'analytics:cancelMentionRebuild'
];

export type NocturneApi = {
  invoke<C extends CommandName>(
    command: C,
    ...args: NocturneCommands[C]['request'] extends void ? [] : [NocturneCommands[C]['request']]
  ): Promise<Result<NocturneCommands[C]['response']>>;
  /**
   * Registers the renderer's answer to "the window wants to close": flush pending saves, then report
   * how many documents still have unsaved edits (0 means safe to close), and the names of open forms (Grove settings and similar)
   * with unsaved edits, which have no recovery journal and would be lost.
   */
  onCloseRequest(handler: () => Promise<{ unresolved: number; forms?: string[] }>): void;
};

export function isCommandName(value: unknown): value is CommandName {
  return typeof value === 'string' && (COMMAND_NAMES as readonly string[]).includes(value);
}
