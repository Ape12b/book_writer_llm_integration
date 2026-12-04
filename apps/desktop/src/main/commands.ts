import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  AppError, buildBooksSearchUrl, EXPORT_FORMATS, ACTIVITY_KINDS, evaluateEmblem, isActivityKind, isGoalKind, type HauntingOverview, parseEvidenceRequest, parseChatPlace, LIBRARY_SORTS, MAX_BODY, REMOVAL_MODES, assertSetting, countWords, extractText, isEditorDoc, isLinkEndpointType, isLoreType, isRecordDraftKind, isUuid, normalizeSourceRef, toSafeError,
  MAX_SELECTION_QUOTE, type ReplaceMode, type SelectionSource, type DiscoverRequest, type ExportFormat, type RecordDraftKind, type AppInfo, type CommandName, type LibrarySort, type RemovalMode, type DocumentKind, type EditorDoc, type LinkEndpointType, type LoreDraft, type LoreType, type NoteDraft,
  type AssistantView, type EpubFindResult, type RecoveryDraftInfo, type Result, type SaveReceipt
} from '@nocturne/domain';
import { docxToManuscript, readPdfBytes, type StagingService, type DocxService, type EpubService, type EpubSourceRef, type ExportService, type ImportService, type PdfAssets, type PdfRunner } from '@nocturne/documents';
import type { ChatService, KnowledgeService } from '@nocturne/ai';
import {JournalSummaryService} from '@nocturne/ai';
import {parseJournalSubject} from '@nocturne/domain';
import { createDemoProject, type Store } from '@nocturne/storage';
import type { GroveRuntime } from './grove';
import type { BooksSearchAvailability } from '@nocturne/domain';

type Payload = Record<string, unknown>;

function obj(v: unknown): Payload {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new AppError('VALIDATION', 'Invalid request');
  return v as Payload;
}
function optString(p: Payload, key: string, max: number): string | undefined {
  const v = p[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v;
}

function uuid(p: Payload, key: string): string {
  const v = p[key];
  if (!isUuid(v)) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v;
}
function nullableUuid(p: Payload, key: string): string | null {
  const v = p[key];
  if (v === null || v === undefined) return null;
  return uuid(p, key);
}
function int(p: Payload, key: string, min: number): number {
  const v = p[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v;
}
const PROJECT_STATUS = ['draft', 'inProgress', 'completed', 'archived'];

function optLoreType(p: Payload): LoreType | undefined {
  if (p.type === undefined) return undefined;
  if (!isLoreType(p.type)) throw new AppError('VALIDATION', 'Invalid lore type');
  return p.type;
}
function optStringList(p: Payload, key: string): string[] | undefined {
  const v = p[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 200 || v.some((x) => typeof x !== 'string' || x.length > 300)) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v as string[];
}
/** Only the editable lore fields are taken from the (untrusted) payload; anything else is ignored. */
function loreFields(p: Payload): Partial<LoreDraft> {
  return {
    type: optLoreType(p),
    customType: optString(p, 'customType', 60),
    title: optString(p, 'title', 300),
    aliases: optStringList(p, 'aliases'),
    body: optString(p, 'body', MAX_BODY),
    tags: optStringList(p, 'tags')
  };
}
function noteFields(p: Payload): Partial<NoteDraft> {
  if(p.purpose!==undefined&&p.purpose!=='idea'&&p.purpose!=='reference')throw new AppError('VALIDATION','Choose idea or reference');
  return { title: optString(p, 'title', 300), body: optString(p, 'body', MAX_BODY),adaptation:optString(p,'adaptation',MAX_BODY), tags: optStringList(p, 'tags'),...(p.purpose===undefined?{}:{purpose:p.purpose as 'idea'|'reference'}) };
}
function draftKind(p: Payload): RecordDraftKind {
  if (!isRecordDraftKind(p.kind)) throw new AppError('VALIDATION', 'Invalid kind');
  return p.kind;
}
function selectionSource(raw: unknown): SelectionSource {
  const s = obj(raw);
  return { documentId: uuid(s, 'documentId'), expectedRevision: int(s, 'expectedRevision', 1), blockId: optString(s, 'blockId', 100) ?? '', start: int(s, 'start', 0), end: int(s, 'end', 1), quote: optString(s, 'quote', MAX_SELECTION_QUOTE) ?? '' };
}
function endpointType(p: Payload, key: string): LinkEndpointType {
  const v = p[key];
  if (!isLinkEndpointType(v)) throw new AppError('VALIDATION', `Invalid ${key}`);
  return v;
}

export interface CommandContext {
  store: Store;
  imports: ImportService;
  /** Reads preserved EPUB originals for the reader. */
  epub: EpubService;
  /** Searches run in a cancellable worker thread (never on the main thread). The main process only gives it the managed file path it resolved itself. */
  epubSearch: { search(absPath: string, ref: EpubSourceRef, query: unknown): Promise<EpubFindResult>; cancel(): void };
  /** PDF analysis and search (worker threads, cancellable) and the PDF.js support files the renderer may ask for. */
  pdf: { runner: Pick<PdfRunner, 'analyze' | 'find' | 'cancel'>; assets: Pick<PdfAssets, 'read'> };
  /** Converts preserved DOCX originals (cached, cancellable). */
  docx: Pick<DocxService, 'convert' | 'open' | 'cancel'>;
  /** Runs manuscript exports as cancellable jobs. */
  exports: Pick<ExportService, 'start' | 'get' | 'cancel'>;
  /** Shows the native Save dialog (main process) and returns the absolute path the user chose, or null. The renderer never supplies a path. */
  pickExportPath: (format: ExportFormat, suggestedName: string) => Promise<string | null>;
  /** Shows the native file picker (main process) and returns the absolute paths the user chose. */
  pickImportFiles: () => Promise<string[]>;
  /** Import staging: holds plans and applies them. */
  staging: StagingService;
  /** Shows the native folder or file picker for import staging (main process) and returns the absolute path chosen, or null. The renderer never supplies a path. */
  pickStagingPath: (mode: 'folder' | 'file') => Promise<string | null>;
  appInfo: () => Omit<AppInfo, 'schemaVersion'>;
  /** Connections, real connection tests and assistant profiles (Grove). */
  grove: GroveRuntime;
  /** Embedding settings, source indexing, retrieval and citations. */
  knowledge: KnowledgeService;
  /** Contextual assistance: requests, answers, citations and reviewed edit proposals. */
  chat: ChatService;
  summaries?:JournalSummaryService;
  /** Clock for the haunting model (epoch ms). Tests inject one; production uses Date.now. */
  now?: () => number;
  /** Opens an already validated Books search address in the user's browser. Resolves false when it could not be opened. */
  openBooksSearch: (url: string) => Promise<boolean>;
  /** OS connectivity signal. False prevents an external search; true does not guarantee the destination is reachable. */
  isOnline?: () => boolean;
  /** Query-free, bounded destination reachability check; called only after the library opt-in. */
  checkBooksSearchReachable?: () => Promise<boolean>;
}

/** Validated command handlers. All payloads come from an untrusted renderer. */
export function createCommands(ctx: CommandContext): Record<CommandName, (payload: unknown) => unknown> {
  const { store } = ctx;
  const summaries=ctx.summaries??new JournalSummaryService({store,isForegroundBusy:()=>ctx.chat.hasActiveRuns?.()??false});
  const clock = (): number => (ctx.now ? ctx.now() : Date.now());
  const booksSearchAvailability = async (): Promise<BooksSearchAvailability> => {
    const current = (): BooksSearchAvailability => {
      const allowed = store.settings.get('library.internetSearchAllowed') === true;
      const online = ctx.isOnline?.() === true;
      if (!allowed) return { allowed, online, available: false, reason: 'permission_denied' };
      if (!online) return { allowed, online, available: false, reason: 'offline' };
      if (typeof ctx.openBooksSearch !== 'function') return { allowed, online, available: false, reason: 'browser_unavailable' };
      return { allowed, online, available: false };
    };
    const before = current();
    if (before.reason) return before;
    let reachable = false;
    try { reachable = await ctx.checkBooksSearchReachable?.() === true; } catch { /* Fail closed without leaking transport details. */ }
    const after = current();
    if (after.reason) return after;
    return reachable ? { allowed: true, online: true, available: true } : { ...after, reason: 'unreachable' };
  };
  /** 'local' follows the computer; the zone is validated when saved, so anything else here is an IANA name. */
  const zone = (): string => { const z = store.settings.get('haunting.timeZone'); return z === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : z; };
  const overview = (): HauntingOverview => {
    const now = clock();
    return {
      now: new Date(now).toISOString(), timeZone: zone(),
      projects: store.haunting.evaluateAll(now, zone(), store.settings.get('haunting.thresholds')),
      emblem: evaluateEmblem({ lastActiveAt: store.settings.get('haunting.lastActiveAt'), now, enabled: store.settings.get('atmosphere.emblemDecay') })
    };
  };
  /** Looks up the preserved EPUB of a Library item. The renderer only ever names an item id, never a path. */
  const epubSource = (itemId: string) => {
    const s = store.reader.source(itemId);
    if (s.format !== 'epub') throw new AppError('UNSUPPORTED_FORMAT', 'This book is not an EPUB');
    const abs = store.files.resolve(s.managedPath);
    if (!existsSync(abs)) {
      throw new AppError('NOT_FOUND', 'The stored copy of this book is missing from Library storage. Remove the book from the Library and import it again.', { kind: 'missing_file' });
    }
    return { abs, ref: { itemId, sourceId: s.sourceId, sourceRevision: s.sourceRevision, title: s.title, author: s.author } };
  };
  /** Looks up the preserved PDF of a Library item. The renderer only ever names an item id, never a path. */
  const pdfSource = (itemId: string) => {
    const s = store.reader.source(itemId);
    if (s.format !== 'pdf') throw new AppError('UNSUPPORTED_FORMAT', 'This document is not a PDF');
    const abs = store.files.resolve(s.managedPath);
    if (!existsSync(abs)) {
      throw new AppError('NOT_FOUND', 'The stored copy of this document is missing from Library storage. Remove it from the Library and import it again.', { kind: 'missing_file' });
    }
    return { abs, ref: { itemId, sourceId: s.sourceId, sourceRevision: s.sourceRevision, title: s.title, author: s.author } };
  };
  /** Looks up the preserved DOCX of a Library item. The renderer only ever names an item id, never a path. */
  const docxSource = (itemId: string) => {
    const s = store.reader.source(itemId);
    if (s.format !== 'docx') throw new AppError('UNSUPPORTED_FORMAT', 'This document is not a Word (DOCX) file');
    const abs = store.files.resolve(s.managedPath);
    if (!existsSync(abs)) {
      throw new AppError('NOT_FOUND', 'The stored copy of this document is missing from Library storage. Remove it from the Library and import it again.', { kind: 'missing_file' });
    }
    return { abs, ref: { itemId, sourceId: s.sourceId, sourceRevision: s.sourceRevision, title: s.title, author: s.author } };
  };
  const handlers:Record<CommandName,(payload:unknown)=>unknown> = {
    'journal:context':raw=>{const p=obj(raw);return store.authorJournal.context(uuid(p,'projectId'),p.target);},
    'journal:assign':raw=>{const p=obj(raw);return store.authorJournal.assign(uuid(p,'projectId'),parseJournalSubject(p.subjectType),uuid(p,'subjectId'),p.target);},
    'journal:unassign':raw=>{const p=obj(raw);store.authorJournal.unassign(uuid(p,'projectId'),parseJournalSubject(p.subjectType),uuid(p,'assignmentId'));return null;},
    'journal:summary':raw=>{const p=obj(raw);return summaries.summary(uuid(p,'projectId'),p.target);},
    'journal:refreshSummary':raw=>{const p=obj(raw);if(p.force!==undefined&&typeof p.force!=='boolean')throw new AppError('VALIDATION','Invalid refresh option');return summaries.refresh(uuid(p,'projectId'),p.target,p.force===true);},
    'journal:summaryStatus':raw=>summaries.status(uuid(obj(raw),'runId')),
    'journal:cancelSummary':raw=>summaries.cancel(uuid(obj(raw),'runId')),
    'app:info': () => ({ ...ctx.appInfo(), schemaVersion: store.schemaVersion }),
    'project:list': (raw) => store.projects.list({ includeArchived: obj(raw).includeArchived === true }),
    'project:create': (raw) => {
      const p = obj(raw);
      const r = store.projects.create({
        title: p.title as string,
        author: optString(p, 'author', 300),
        synopsis: optString(p, 'synopsis', 20_000),
        clientRequestId: optString(p, 'clientRequestId', 100)
      });
      return { project: r.project, firstDocumentId: r.firstDocumentId };
    },
    'project:createDemo': (raw) => {
      const r = createDemoProject(store, optString(obj(raw), 'clientRequestId', 100));
      return { project: r.project, firstDocumentId: r.firstDocumentId };
    },
    'settings:getAll': () => store.settings.all(),
    'workspace:get': (raw) => store.settings.getWorkspace(obj(raw).workspace as string),
    'haunting:overview': () => overview(),
    'haunting:touch': () => {
      const lastActiveAt = new Date(clock()).toISOString();
      store.settings.set('haunting.lastActiveAt', lastActiveAt);
      return { lastActiveAt };
    },
    'haunting:goals': (raw) => store.haunting.listGoals(uuid(obj(raw), 'projectId')),
    'haunting:saveGoal': (raw) => {
      const p = obj(raw);
      if (!isGoalKind(p.kind) || !Array.isArray(p.daysOfWeek) || typeof p.target !== 'number' || typeof p.dueTime !== 'string') throw new AppError('VALIDATION', 'Invalid goal');
      return store.haunting.saveGoal({
        id: p.id === undefined ? undefined : uuid(p, 'id'), projectId: uuid(p, 'projectId'), kind: p.kind, target: p.target,
        daysOfWeek: p.daysOfWeek as number[], dueTime: p.dueTime, expectedRevision: p.expectedRevision === undefined ? undefined : int(p, 'expectedRevision', 1), at: new Date(clock()).toISOString()
      });
    },
    'haunting:archiveGoal': (raw) => {
      const p = obj(raw);
      store.haunting.archiveGoal(uuid(p, 'projectId'), uuid(p, 'goalId'));
      return { ok: true };
    },
    'haunting:setPaused': (raw) => {
      const p = obj(raw);
      if (typeof p.paused !== 'boolean') throw new AppError('VALIDATION', 'Invalid paused');
      store.haunting.setPaused(uuid(p, 'projectId'), p.paused, new Date(clock()).toISOString());
      return overview();
    },
    'haunting:record': (raw) => {
      const p = obj(raw);
      if (!isActivityKind(p.kind)) throw new AppError('VALIDATION', `Invalid kind (one of ${ACTIVITY_KINDS.join(', ')})`);
      store.haunting.recordActivity({ projectId: uuid(p, 'projectId'), kind: p.kind, amount: p.amount === undefined ? 0 : int(p, 'amount', 0), goalId: nullableUuid(p, 'goalId'), at: new Date(clock()).toISOString() });
      return overview();
    },    'workspace:set': (raw) => {
      const p = obj(raw);
      if (!p.state || typeof p.state !== 'object' || Array.isArray(p.state)) throw new AppError('VALIDATION', 'Invalid state');
      store.settings.setWorkspace(p.workspace as string, p.state as Record<string, unknown>);
      return null;
    },
    'settings:set': (raw) => {
      const p = obj(raw);
      assertSetting(p.key, p.value);
      store.settings.set(p.key, p.value as never);
      if(p.key.startsWith('journal.'))summaries.settingsChanged();
      return store.settings.all();
    },
    'project:update': (raw) => {
      const p = obj(raw);
      const patch = obj(p.patch);
      if (patch.status !== undefined && !PROJECT_STATUS.includes(patch.status as string)) throw new AppError('VALIDATION', 'Invalid status');
      return store.projects.update(uuid(p, 'id'), int(p, 'expectedRevision', 1), {
        title: optString(patch, 'title', 300),
        author: optString(patch, 'author', 300),
        synopsis: optString(patch, 'synopsis', 20_000),
        status: patch.status as never
      });
    },
    'analytics:wordCounts': (raw) => store.counts.wordCounts(uuid(obj(raw), 'projectId')),
    'analytics:rebuildCounts': (raw) => { const projectId = uuid(obj(raw), 'projectId'); return { projectId, status: store.counts.startRebuild(projectId, 'all') }; },
    'analytics:cancelRebuild': (raw) => ({ cancelled: store.counts.cancelRebuild(uuid(obj(raw), 'projectId')) }),
    'analytics:loreMentions': (raw) => store.mentions.loreMentions(uuid(obj(raw), 'projectId')),
    'analytics:loreMentionList': (raw) => {
      const p = obj(raw);
      const kind = p.kind;
      if (kind !== undefined && kind !== 'all' && kind !== 'explicit' && kind !== 'derived') throw new AppError('VALIDATION', 'Invalid kind');
      const loreId = p.loreId;
      if (typeof loreId !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(loreId)) throw new AppError('VALIDATION', 'Invalid loreId');
      return store.mentions.loreMentionList({
        projectId: uuid(p, 'projectId'), loreId, kind,
        offset: p.offset === undefined ? undefined : int(p, 'offset', 0), limit: p.limit === undefined ? undefined : int(p, 'limit', 1)
      });
    },
    'analytics:mentionEvidence': (raw) => store.mentionEvidence.resolve(parseEvidenceRequest(raw)),
    'analytics:rebuildMentions': (raw) => { const projectId = uuid(obj(raw), 'projectId'); return { projectId, status: store.mentions.startRebuild(projectId, 'all') }; },
    'analytics:cancelMentionRebuild': (raw) => ({ cancelled: store.mentions.cancelRebuild(uuid(obj(raw), 'projectId')) }),
    'document:outline': (raw) => store.documents.outline(uuid(obj(raw), 'projectId')),
    'document:get': (raw) => store.documents.get(uuid(obj(raw), 'id')),
    'document:create': (raw) => {
      const p = obj(raw);
      const kind = p.kind;
      if (kind !== 'chapter' && kind !== 'scene') throw new AppError('VALIDATION', 'Invalid kind');
      const title = optString(p, 'title', 300)?.trim();
      if (!title) throw new AppError('VALIDATION', 'Title is required');
      const d = store.documents.create({
        projectId: uuid(p, 'projectId'), kind: kind as DocumentKind, parentId: nullableUuid(p, 'parentId'), actId: nullableUuid(p, 'actId'), title,
        editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: randomUUID() } }] }
      });
      return store.documents.outlineItem(d.id);
    },
    'document:save': (raw) => {
      const p = obj(raw);
      if (!isEditorDoc(p.editorJson)) throw new AppError('VALIDATION', 'Invalid document');
      const before = (() => { try { return store.documents.get(uuid(p, 'id')).wordCount; } catch { return null; } })();
      const d = store.documentService.save({
        id: uuid(p, 'id'), expectedRevision: int(p, 'expectedRevision', 1), editorJson: p.editorJson as EditorDoc
      });
      // Meaningful activity for the haunting model. Best effort: a failure here must never fail or delay the user's save.
      try {
        const at = new Date(clock()).toISOString();
        store.haunting.recordActivity({ projectId: d.projectId, kind: 'edit', amount: 1, at });
        if (before !== null && d.wordCount > before) store.haunting.recordActivity({ projectId: d.projectId, kind: 'wordsAdded', amount: d.wordCount - before, at });
      } catch { /* activity is a convenience */ }
      const receipt: SaveReceipt = { id: d.id, revision: d.revision, wordCount: d.wordCount, updatedAt: d.updatedAt, title: d.title };
      summaries.onSaved(d.projectId);
      return receipt;
    },
    'document:rename': (raw) => {
      const p = obj(raw);
      return store.documents.rename(uuid(p, 'id'), p.title as string);
    },
    'document:move': (raw) => {
      const p = obj(raw);
      // ctId left out keeps the chapter's act; null takes it out of its act; an id puts it into that act.
      return store.documents.move(uuid(p, 'id'), nullableUuid(p, 'parentId'), p.index === undefined ? undefined : int(p, 'index', 0), p.actId === undefined ? undefined : nullableUuid(p, 'actId'));
    },
    'act:list': (raw) => store.acts.list(uuid(obj(raw), 'projectId')),
    'act:listDeleted': (raw) => store.acts.listDeleted(uuid(obj(raw), 'projectId')),
    'act:create': (raw) => { const p = obj(raw); return store.acts.create(uuid(p, 'projectId'), p.title as string); },
    'act:rename': (raw) => { const p = obj(raw); return store.acts.rename(uuid(p, 'id'), int(p, 'expectedRevision', 1), p.title as string); },
    'act:delete': (raw) => { const p = obj(raw); return store.acts.delete(uuid(p, 'id'), int(p, 'expectedRevision', 1)); },
    'act:restore': (raw) => { const p = obj(raw); return store.acts.restore(uuid(p, 'id'), int(p, 'expectedRevision', 1)); },
    'act:reorder': (raw) => { const p = obj(raw); return store.acts.reorder(uuid(p, 'id'), int(p, 'expectedRevision', 1), int(p, 'index', 0)); },
    'document:delete': (raw) => ({ deletedIds: store.documents.softDelete(uuid(obj(raw), 'id')) }),
    'document:restore': (raw) => ({ restoredIds: store.documents.restore(uuid(obj(raw), 'id')) }),
    'document:listDeleted': (raw) => store.documents.listDeleted(uuid(obj(raw), 'projectId')),
    'document:search': (raw) => {
      const p = obj(raw);
      return store.documents.search(uuid(p, 'projectId'), optString(p, 'query', 200) ?? '');
    },
    'library:list': (raw) => {
      const p = obj(raw);
      if (p.sort !== undefined && !LIBRARY_SORTS.includes(p.sort as LibrarySort)) throw new AppError('VALIDATION', 'Invalid sort');
      if (p.kind !== undefined && p.kind !== 'imported' && p.kind !== 'authored') throw new AppError('VALIDATION', 'Invalid kind');
      return store.library.list({
        query: optString(p, 'query', 200),
        sort: p.sort as LibrarySort | undefined,
        kind: p.kind as 'imported' | 'authored' | undefined,
        collectionId: p.collectionId === undefined ? undefined : uuid(p, 'collectionId')
      });
    },
    'library:searchAvailability': async (raw) => { obj(raw); return booksSearchAvailability(); },
    'library:searchBooks': async (raw) => {
      const url = buildBooksSearchUrl(obj(raw).query);
      const availability = await booksSearchAvailability();
      if (!availability.available) return { opened: false, reason: availability.reason };
      let opened = false;
      try { opened = await ctx.openBooksSearch(url); } catch { /* A missing browser handler must not be mistaken for offline connectivity. */ }
      return opened ? { opened: true } : { opened: false, reason: 'browser_unavailable' as const };
    },
    'library:get': (raw) => store.library.getEntry(uuid(obj(raw), 'itemId')),
    'library:update': (raw) => {
      const p = obj(raw);
      const patch = obj(p.patch);
      return store.library.update(uuid(p, 'itemId'), int(p, 'expectedRevision', 1), {
        title: optString(patch, 'title', 300),
        author: optString(patch, 'author', 300),
        tags: optStringList(patch, 'tags')
      });
    },
    'library:markOpened': (raw) => { store.library.markOpened(uuid(obj(raw), 'itemId')); return null; },
    'library:removed': () => store.library.listRemoved(),
    'library:remove': (raw) => {
      const p = obj(raw);
      if (!REMOVAL_MODES.includes(p.mode as RemovalMode)) throw new AppError('VALIDATION', 'Choose how to remove this item');
      return store.library.remove(uuid(p, 'itemId'), p.mode as RemovalMode);
    },
    'library:restore': (raw) => store.library.restore(uuid(obj(raw), 'itemId')),
    'library:purge': (raw) => {
      const p = obj(raw);
      store.library.purge(uuid(p, 'itemId'), p.confirm === true);
      return null;
    },
    'import:choose': async () => {
      const paths = (await ctx.pickImportFiles()).filter((x) => typeof x === 'string' && isAbsolute(x));
      return paths.length === 0 ? [] : ctx.imports.start(paths);
    },
    'import:jobs': () => ctx.imports.list(),
    'import:cancel': (raw) => ctx.imports.cancel(uuid(obj(raw), 'jobId')),
    'import:retry': (raw) => {
      const p = obj(raw);
      if (p.allowDuplicate !== undefined && typeof p.allowDuplicate !== 'boolean') throw new AppError('VALIDATION', 'Invalid allowDuplicate');
      return ctx.imports.retry(uuid(p, 'jobId'), { allowDuplicate: p.allowDuplicate === true });
    },
    'import:dismiss': (raw) => { ctx.imports.dismiss(uuid(obj(raw), 'jobId')); return null; },
    'collection:list': () => store.collections.list(),
    'collection:create': (raw) => store.collections.create(obj(raw).name as string),
    'collection:rename': (raw) => {
      const p = obj(raw);
      return store.collections.rename(uuid(p, 'id'), int(p, 'expectedRevision', 1), p.name as string);
    },
    'collection:delete': (raw) => { store.collections.delete(uuid(obj(raw), 'id')); return null; },
    'collection:addItem': (raw) => {
      const p = obj(raw);
      return store.collections.addItem(uuid(p, 'collectionId'), uuid(p, 'itemId'));
    },
    'collection:removeItem': (raw) => {
      const p = obj(raw);
      return store.collections.removeItem(uuid(p, 'collectionId'), uuid(p, 'itemId'));
    },
    'library:authoredPreview': (raw) => {
      const id = obj(raw).itemId;
      if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new AppError('VALIDATION', 'Invalid itemId');
      return store.library.authoredPreview(id);
    },
    'recovery:list': () => store.documentService.pendingDrafts().map((d): RecoveryDraftInfo => {
      let exists = true;
      let stale = false;
      try {
        stale = store.documents.get(d.documentId).revision !== d.baseRevision;
      } catch {
        exists = false;
      }
      const text = extractText(d.editorJson);
      return {
        documentId: d.documentId, projectId: d.projectId, title: d.title, savedAt: d.savedAt, baseRevision: d.baseRevision,
        wordCount: countWords(text), preview: text.slice(0, 300), state: exists ? 'pending' : 'orphaned', stale
      };
    }),
    'recovery:restore': (raw) => {
      const d = store.documentService.recover(uuid(obj(raw), 'documentId'));
      const receipt: SaveReceipt = { id: d.id, revision: d.revision, wordCount: d.wordCount, updatedAt: d.updatedAt, title: d.title };
      return receipt;
    },
    'recovery:restoreAsCopy': (raw) => {
      const d = store.documentService.restoreAsCopy(uuid(obj(raw), 'documentId'));
      return store.documents.outlineItem(d.id);
    },
    'recovery:exportText': (raw) => {
      const draft = store.journal.read(uuid(obj(raw), 'documentId'));
      if (!draft) throw new AppError('NOT_FOUND', 'No recovery draft for this document');
      return { title: draft.title, text: extractText(draft.editorJson) };
    },
    'recovery:discard': (raw) => {
      store.journal.discard(uuid(obj(raw), 'documentId'));
      return null;
    },
    'lore:list': (raw) => {
      const p = obj(raw);
      return store.lore.list(uuid(p, 'projectId'), { query: optString(p, 'query', 200), type: optLoreType(p), tag: optString(p, 'tag', 80) });
    },
    'lore:listDeleted': (raw) => store.lore.listDeleted(uuid(obj(raw), 'projectId')),
    'lore:get': (raw) => store.lore.get(uuid(obj(raw), 'id')),
    'lore:create': (raw) => {
      const p = obj(raw);
      return store.lore.create({ projectId: uuid(p, 'projectId'), ...loreFields(p) });
    },
    'lore:update': (raw) => {
      const p = obj(raw);
      // Journal first, then commit, then clear (see RecordDraftService): a failed save leaves a recovery file.
      return store.recordDrafts.saveLore(uuid(p, 'id'), int(p, 'expectedRevision', 1), loreFields(obj(p.patch)));
    },
    'lore:delete': (raw) => { store.lore.softDelete(uuid(obj(raw), 'id')); return null; },
    'lore:restore': (raw) => store.lore.restore(uuid(obj(raw), 'id')),
    // NF-09 selection actions and replace-all. Fields are picked one by one; the repositories re-validate and re-check everything against the stored data.
    'lore:createFromSelection': (raw) => {
      const p = obj(raw);
      const d = obj(p.draft);
      return store.evidence.create({
        requestId: uuid(p, 'requestId'), projectId: uuid(p, 'projectId'), source: selectionSource(p.source),
        draft: { type: d.type as LoreType, customType: optString(d, 'customType', 60), title: optString(d, 'title', 300) ?? '', aliases: optStringList(d, 'aliases'), body: optString(d, 'body', MAX_BODY) }
      });
    },
    'lore:appendFromSelection': (raw) => {
      const p = obj(raw);
      return store.evidence.append({
        requestId: uuid(p, 'requestId'), loreId: uuid(p, 'loreId'), expectedRevision: int(p, 'expectedRevision', 1),
        text: optString(p, 'text', MAX_BODY) ?? '', source: selectionSource(p.source)
      });
    },
    'lore:evidence': (raw) => store.evidence.list(uuid(obj(raw), 'loreId')),
    'replace:preview': (raw) => {
      const p = obj(raw);
      return store.replace.preview({ projectId: uuid(p, 'projectId'), loreId: uuid(p, 'loreId'), mode: p.mode as ReplaceMode, ...(p.to === undefined ? {} : { to: optString(p, 'to', 1000) }) });
    },
    'replace:apply': (raw) => {
      const p = obj(raw);
      if (!Array.isArray(p.itemIds) || !Array.isArray(p.documents)) throw new AppError('VALIDATION', 'Invalid request');
      return store.replace.apply({
        requestId: uuid(p, 'requestId'), projectId: uuid(p, 'projectId'), loreId: uuid(p, 'loreId'), mode: p.mode as ReplaceMode, to: optString(p, 'to', 1000) ?? '',
        itemIds: p.itemIds as string[], documents: (p.documents as unknown[]).map((d) => { const o = obj(d); return { documentId: uuid(o, 'documentId'), expectedRevision: int(o, 'expectedRevision', 1) }; })
      });
    },
    'replace:undo': (raw) => store.replace.undo(uuid(obj(raw), 'batchId')),
    'replace:latest': (raw) => store.replace.latest(uuid(obj(raw), 'projectId')),
    'note:list': (raw) => {
      const p = obj(raw);
      return store.notes.list(uuid(p, 'projectId'), { query: optString(p, 'query', 200), tag: optString(p, 'tag', 80) });
    },
    'note:listDeleted': (raw) => store.notes.listDeleted(uuid(obj(raw), 'projectId')),
    'note:get': (raw) => store.notes.get(uuid(obj(raw), 'id')),
    'note:create': (raw) => {
      const p = obj(raw);
      return store.notes.create({ projectId: uuid(p, 'projectId'), ...noteFields(p) });
    },
    'note:update': (raw) => {
      const p = obj(raw);
      return store.recordDrafts.saveNote(uuid(p, 'id'), int(p, 'expectedRevision', 1), noteFields(obj(p.patch)));
    },
    'note:delete': (raw) => { store.notes.softDelete(uuid(obj(raw), 'id')); return null; },
    'note:restore': (raw) => store.notes.restore(uuid(obj(raw), 'id')),
    // NF-10 capture. Validation (every field, size and id) is in the domain parser and is repeated by the repository; the book and the
    // assistant answer are read from the catalog, never trusted from the payload. No network access: this only writes the local catalog.
    'capture:saveIdea': (raw) => store.capture.saveIdea(obj(raw)),
    'capture:provenance': (raw) => store.capture.provenance(uuid(obj(raw), 'noteId')),
    'capture:attachment': (raw) => store.capture.attachment(uuid(obj(raw),'noteId')),
    'note:placements': (raw) => store.notePlacements.list(uuid(obj(raw),'noteId')),
    'note:place': (raw) => { const p = obj(raw); return store.notePlacements.add(uuid(p,'noteId'),p.target); },
    'note:unplace': (raw) => { store.notePlacements.remove(uuid(obj(raw),'placementId')); return null; },
    'note:promote': (raw) => {
      const p = obj(raw);
      const t = obj(p.target);
      if (t.kind === 'lore') {
        if (!isLoreType(t.type)) throw new AppError('VALIDATION', 'Choose a lore type');
        return store.promotions.promote(uuid(p, 'noteId'), {
          kind: 'lore', type: t.type, customType: optString(t, 'customType', 60), title: optString(t, 'title', 300)
        });
      }
      if (t.kind === 'scene') {
        return store.promotions.promote(uuid(p, 'noteId'), { kind: 'scene', chapterId: uuid(t, 'chapterId'), title: optString(t, 'title', 300) });
      }
      throw new AppError('VALIDATION', 'Choose where to promote the note');
    },
    'promotion:forNote': (raw) => store.promotions.forNote(uuid(obj(raw), 'noteId')),
    'promotion:forTarget': (raw) => {
      const p = obj(raw);
      if (p.kind !== 'lore' && p.kind !== 'scene') throw new AppError('VALIDATION', 'Invalid kind');
      return store.promotions.forTarget(p.kind, uuid(p, 'id'));
    },
    'link:list': (raw) => {
      const p = obj(raw);
      return store.links.list(endpointType(p, 'type'), uuid(p, 'id'));
    },
    'link:add': (raw) => {
      const p = obj(raw);
      return store.links.add(
        { type: endpointType(p, 'type'), id: uuid(p, 'id') },
        { type: endpointType(p, 'otherType'), id: uuid(p, 'otherId') },
        optString(p, 'label', 200) ?? '');
    },
    'link:remove': (raw) => { store.links.remove(uuid(obj(raw), 'linkId')); return null; },
    'sceneNote:get': (raw) => store.sceneNotes.get(uuid(obj(raw), 'documentId')),
    'sceneNote:save': (raw) => {
      const p = obj(raw);
      if (typeof p.body !== 'string') throw new AppError('VALIDATION', 'Invalid body');
      if (p.body.length > MAX_BODY) throw new AppError('VALIDATION', 'Text is too long');
      return store.recordDrafts.saveSceneNote(uuid(p, 'documentId'), int(p, 'expectedRevision', 0), p.body);
    },
    'epub:open': (raw) => {
      const { abs, ref } = epubSource(uuid(obj(raw), 'itemId'));
      return ctx.epub.openBook(abs, ref);
    },
    'epub:chapter': (raw) => {
      const p = obj(raw);
      const { abs, ref } = epubSource(uuid(p, 'itemId'));
      return ctx.epub.chapter(abs, ref, int(p, 'spineIndex', 0));
    },
    'epub:find': (raw) => {
      const p = obj(raw);
      const { abs, ref } = epubSource(uuid(p, 'itemId'));
      if (typeof p.query !== 'string' || p.query.length > 400) throw new AppError('VALIDATION', 'Invalid search');
      return ctx.epubSearch.search(abs, ref, p.query);
    },
    'epub:findCancel': () => { ctx.epubSearch.cancel(); return null; },
    'pdf:open': (raw) => {
      const { abs, ref } = pdfSource(uuid(obj(raw), 'itemId'));
      return ctx.pdf.runner.analyze(abs, ref);
    },
    'pdf:openCancel': () => { ctx.pdf.runner.cancel('analyze'); return null; },
    'pdf:bytes': (raw) => {
      const p = obj(raw);
      const { abs, ref } = pdfSource(uuid(p, 'itemId'));
      if (int(p, 'sourceRevision', 1) !== ref.sourceRevision) throw new AppError('CONFLICT', 'The stored original of this document changed; reopen it');
      return { sourceId: ref.sourceId, sourceRevision: ref.sourceRevision, data: readPdfBytes(abs) };
    },
    'pdf:asset': (raw) => { const p = obj(raw); return ctx.pdf.assets.read(p.kind, p.filename); },
    'pdf:find': (raw) => {
      const p = obj(raw);
      const { abs, ref } = pdfSource(uuid(p, 'itemId'));
      if (typeof p.query !== 'string' || p.query.length > 400) throw new AppError('VALIDATION', 'Invalid search');
      return ctx.pdf.runner.find(abs, ref, p.query);
    },
    'pdf:findCancel': () => { ctx.pdf.runner.cancel('find'); return null; },
    'docx:open': (raw) => {
      const { abs, ref } = docxSource(uuid(obj(raw), 'itemId'));
      return ctx.docx.open(abs, ref);
    },
    'docx:cancel': (raw) => {
      const { ref } = docxSource(uuid(obj(raw), 'itemId'));
      ctx.docx.cancel(ref.sourceId, ref.sourceRevision);
      return null;
    },
    'docx:createProject': async (raw) => {
      const p = obj(raw);
      const { abs, ref } = docxSource(uuid(p, 'itemId'));
      const conv = await ctx.docx.convert(abs, ref);
      const plan = docxToManuscript(conv, ref.title);
      return store.conversions.createProject({
        itemId: ref.itemId, title: plan.title, author: plan.author || ref.author,
        chapters: plan.chapters.map((c) => ({ title: c.title, editorJson: c.doc })),
        report: conv.report, editableNotices: plan.notices, clientRequestId: optString(p, 'clientRequestId', 100)
      });
    },
    'staging:choose': async (raw) => {
      const p = obj(raw);
      if (p.mode !== 'folder' && p.mode !== 'file') throw new AppError('VALIDATION', 'Choose a folder or a file');
      const projectId = nullableUuid(p, 'projectId');
      if (projectId !== null) store.projects.get(projectId);
      const path = await ctx.pickStagingPath(p.mode);
      if (typeof path !== 'string' || !isAbsolute(path)) return null;
      return ctx.staging.start(path, projectId);
    },
    'staging:poll': (raw) => ctx.staging.poll(uuid(obj(raw), 'id')),
    'staging:cancel': (raw) => ctx.staging.cancel(uuid(obj(raw), 'id')),
    'staging:apply': (raw) => {
      const p = obj(raw);
      const np = p.newProject === undefined ? undefined : obj(p.newProject);
      return ctx.staging.apply({ id: uuid(p, 'id'), edits: p.edits as never, ...(np ? { newProject: { title: optString(np, 'title', 300) ?? '' } } : {}) });
    },
    'project:conversionReport': (raw) => store.conversions.reportFor(uuid(obj(raw), 'projectId')),
    'export:start': async (raw) => {
      const p = obj(raw);
      const projectId = uuid(p, 'projectId');
      if (!EXPORT_FORMATS.includes(p.format as ExportFormat)) throw new AppError('VALIDATION', 'Choose DOCX or EPUB');
      const format = p.format as ExportFormat;
      const project = store.projects.get(projectId);
      const dest = await ctx.pickExportPath(format, project.title);
      if (!dest) return null;
      return ctx.exports.start(projectId, format, dest);
    },
    'export:status': (raw) => ctx.exports.get(uuid(obj(raw), 'jobId')),
    'export:cancel': (raw) => ctx.exports.cancel(uuid(obj(raw), 'jobId')),
    'reader:getState': (raw) => store.reader.getState(uuid(obj(raw), 'itemId')),
    'reader:saveState': (raw) => {
      const p = obj(raw);
      return store.reader.saveState(uuid(p, 'itemId'), { sourceId: uuid(p, 'sourceId') as string, locator: p.locator === undefined ? null : p.locator, mode: p.mode, progress: p.progress });
    },
    'reader:setStatus': (raw) => { const p = obj(raw); return store.reader.setReadingStatus(uuid(p, 'itemId'), p.status); },
    'bookmark:list': (raw) => store.reader.listBookmarks(uuid(obj(raw), 'itemId')),
    'bookmark:add': (raw) => {
      const p = obj(raw);
      return store.reader.addBookmark(uuid(p, 'itemId'), { label: optString(p, 'label', 400), locator: p.locator, progress: p.progress });
    },
    'bookmark:rename': (raw) => { const p = obj(raw); return store.reader.renameBookmark(uuid(p, 'id'), p.label); },
    'bookmark:remove': (raw) => { store.reader.removeBookmark(uuid(obj(raw), 'id')); return null; },
    'bookmark:restore': (raw) => store.reader.restoreBookmark(uuid(obj(raw), 'id')),
    'grove:credentialStore': () => ctx.grove.credentialStore(),
    'connection:list': () => ctx.grove.listConnections(),
    'connection:save': (raw) => {
      const p = obj(raw);
      return ctx.grove.saveConnection({
        id: p.id === undefined ? undefined : uuid(p, 'id'),
        expectedRevision: p.expectedRevision === undefined ? undefined : int(p, 'expectedRevision', 1),
        name: p.name, adapterType: p.adapterType, provider: p.provider, endpoint: p.endpoint, modelId: p.modelId,
        apiKey: p.apiKey, removeCredential: p.removeCredential as boolean | undefined
      });
    },
    'connection:delete': (raw) => ctx.grove.deleteConnection(uuid(obj(raw), 'id')),
    'connection:test': (raw) => ctx.grove.testConnection(uuid(obj(raw), 'id')),
    'connection:cancelTest': (raw) => ctx.grove.cancelTest(uuid(obj(raw), 'id')),
    'connection:discover': (raw) => {
      const p = obj(raw);
      const draft = p.draft === undefined ? undefined : obj(p.draft);
      if (p.connectionId !== undefined && draft !== undefined) throw new AppError('VALIDATION', 'Give either a saved connection or the address to check.');
      return ctx.grove.discover({
        requestId: p.requestId === undefined ? undefined : uuid(p, 'requestId'),
        connectionId: p.connectionId === undefined ? undefined : uuid(p, 'connectionId'),
        // Field validation (address rules, key over plain http) happens in the runtime; only the shape is checked here.
        draft: draft === undefined ? undefined : { adapterType: draft.adapterType, endpoint: draft.endpoint, apiKey: optString(draft, 'apiKey', 1024) } as DiscoverRequest['draft'],
        presetId: optString(p, 'presetId', 40)
      });
    },
    'connection:cancelDiscover': (raw) => ctx.grove.cancelDiscover(uuid(obj(raw), 'requestId')),
    'connection:testGeneration': (raw) => ctx.grove.testGeneration(uuid(obj(raw), 'id')),
    'connection:testEmbedding': (raw) => { const p = obj(raw); return ctx.grove.testEmbedding(uuid(p, 'id'), p.modelId as string); },
    'embedding:get': () => ctx.knowledge.embeddingView(),
    'embedding:save': async (raw) => {
      const p = obj(raw);
      store.knowledge.saveEmbeddingConfig({ connectionId: p.connectionId, modelId: p.modelId }, int(p, 'expectedRevision', 1));
      ctx.knowledge.reassess(); // a request in flight to the previous embedding model is stopped and its result discarded
      return ctx.knowledge.embeddingView();
    },
    'embedding:confirmDestination': async (raw) => {
      const p = obj(raw);
      const t = await ctx.knowledge.target();
      const profile = store.assistants.confirmEmbeddingDestination(uuid(p, 'profileId'), p.destination, t ? t.destination : null);
      return ctx.grove.assistant(profile.id);
    },
    'knowledge:units': (raw) => ctx.knowledge.units(uuid(obj(raw), 'profileId')),
    'knowledge:index': async (raw) => {
      const p = obj(raw);
      if (p.rebuild !== undefined && typeof p.rebuild !== 'boolean') throw new AppError('VALIDATION', 'Invalid rebuild');
      return ctx.knowledge.startIndex(uuid(p, 'profileId'), normalizeSourceRef({ kind: p.kind, targetId: p.targetId, part: p.part }), { rebuild: p.rebuild === true });
    },
    'knowledge:cancel': (raw) => { const p = obj(raw); ctx.knowledge.cancelIndex(normalizeSourceRef({ kind: p.kind, targetId: p.targetId, part: p.part })); return null; },
    'knowledge:removeIndex': (raw) => { const p = obj(raw); ctx.knowledge.removeIndex(normalizeSourceRef({ kind: p.kind, targetId: p.targetId, part: p.part })); return null; },
    'knowledge:retrieve': (raw) => {
      const p = obj(raw);
      if (typeof p.query !== 'string') throw new AppError('VALIDATION', 'Type a question first.');
      if (p.topK !== undefined && (typeof p.topK !== 'number' || !Number.isInteger(p.topK))) throw new AppError('VALIDATION', 'Invalid topK');
      return ctx.knowledge.retrieve(uuid(p, 'profileId'), p.query, { topK: p.topK as number | undefined });
    },
    'knowledge:openCitation': (raw) => ctx.knowledge.openCitation(uuid(obj(raw), 'chunkId')),
    'chat:status': (raw) => ctx.chat.status(uuid(obj(raw), 'profileId'), ctx.grove.tester),
    'chat:send': (raw) => {summaries.interruptForChat();return ctx.chat.start(raw);},
    'chat:poll': (raw) => ctx.chat.poll(uuid(obj(raw), 'runId')),
    'chat:cancel': (raw) => ctx.chat.cancel(uuid(obj(raw), 'runId')),
    'chat:thread': (raw) => { const p = obj(raw); return ctx.chat.thread(uuid(p, 'profileId'), parseChatPlace(p.place)); },
    'chat:threads': (raw) => { const p = obj(raw); return store.chat.listThreads(p.profileId === undefined ? undefined : uuid(p, 'profileId')); },
    'chat:sent': (raw) => store.chat.sent(uuid(obj(raw), 'messageId')),
    'chat:deleteThread': (raw) => { store.chat.deleteThread(uuid(obj(raw), 'threadId')); return null; },
    'chat:clearAll': (raw) => { const p = obj(raw); return { deleted: store.chat.clearAll(p.profileId === undefined ? undefined : uuid(p, 'profileId')) }; },
    'proposal:list': (raw) => { const p = obj(raw); return store.proposals.list(uuid(p, 'projectId'), p.documentId === undefined ? undefined : uuid(p, 'documentId')); },
    'proposal:accept': (raw) => {
      const p = obj(raw);
      return store.proposals.accept(uuid(p, 'id'), { expectedDocumentRevision: int(p, 'expectedDocumentRevision', 1), editedText: optString(p, 'editedText', 20_000) });
    },
    'proposal:reject': (raw) => store.proposals.reject(uuid(obj(raw), 'id')),
    'proposal:undo': (raw) => { const p = obj(raw); return store.proposals.undo(uuid(p, 'id'), { expectedDocumentRevision: int(p, 'expectedDocumentRevision', 1) }); },
    'assistant:list': () => ctx.grove.listAssistants(),
    'assistant:ensureDefault': () => {
      const connections=store.connections.list();
      const failed=connections.filter(c=>{const s=ctx.grove.tester.status(c);return s.capabilities.generation.state==='failed'||s.state==='error'||s.state==='model_missing';}).map(c=>c.id);
      return store.assistants.ensureDefault(connections,store.settings.get('ai.defaultConnectionId'),failed);
    },
    'assistant:save': (raw) => {
      const p = obj(raw);
      if (p.id === undefined) return ctx.grove.assistant(store.assistants.create(p as never).id);
      const done = (id: string): AssistantView => { ctx.knowledge.reassess(); return ctx.grove.assistant(id); };
      const id = uuid(p, 'id');
      const cur = store.assistants.get(id);
      // Fields the request leaves out keep their stored value.
      const merged = {
        name: p.name ?? cur.name, role: p.role ?? cur.role, instructions: p.instructions ?? cur.instructions,
        connectionId: p.connectionId === undefined ? cur.connectionId : p.connectionId, modelId: p.modelId ?? cur.modelId,
        temperature: p.temperature === undefined ? cur.temperature : p.temperature,
        maxOutputTokens: p.maxOutputTokens === undefined ? cur.maxOutputTokens : p.maxOutputTokens
      };
      return done(store.assistants.update(id, int(p, 'expectedRevision', 1), merged as never).id);
    },
    'assistant:duplicate': (raw) => ctx.grove.assistant(store.assistants.duplicate(uuid(obj(raw), 'id')).id),
    'assistant:delete': (raw) => { store.assistants.delete(uuid(obj(raw), 'id')); ctx.knowledge.reassess(); ctx.knowledge.sweep(); return null; },
    'assistant:addStarters': () => { store.assistants.addStarters(); return ctx.grove.listAssistants(); },
    'assistant:grant': (raw) => {
      const p = obj(raw);
      const g = store.assistants.grant({ profileId: uuid(p, 'profileId'), kind: p.kind, targetId: p.targetId, parts: p.parts, confirmDestination: p.confirmDestination });
      ctx.knowledge.reassess();
      return ctx.grove.assistant(g.id);
    },
    'assistant:revoke': (raw) => {
      const gid = uuid(obj(raw), 'grantId');
      const g = store.assistants.list().flatMap((x) => x.grants).find((x) => x.id === gid);
      const a = store.assistants.revoke(gid);
      if (g) store.chat.purgeSourceText(a.id, g.kind, g.targetId); // stored copies of what was sent from this source are removed
      // Takes effect at once: requests in flight are re-checked and stopped, and indexes nobody is approved for any more are removed.
      ctx.knowledge.reassess();
      ctx.knowledge.sweep();
      return ctx.grove.assistant(a.id);
    },
    'assistant:forgetGrant': (raw) => {
      const gid = uuid(obj(raw), 'grantId');
      const g = store.assistants.list().flatMap((x) => x.grants).find((x) => x.id === gid);
      const a = store.assistants.forgetGrant(gid);
      if (g) store.chat.purgeSourceText(a.id, g.kind, g.targetId);
      ctx.knowledge.reassess();
      ctx.knowledge.sweep();
      return ctx.grove.assistant(a.id);
    },
    'assistant:confirmScope': (raw) => {
      const p = obj(raw);
      const a = store.assistants.confirmScope(uuid(p, 'profileId'), p.destination);
      ctx.knowledge.reassess();
      return ctx.grove.assistant(a.id);
    },
    'recordRecovery:list': () => store.recordDrafts.list(),
    'recordRecovery:apply': (raw) => { const p = obj(raw); return store.recordDrafts.apply(draftKind(p), uuid(p, 'recordId')); },
    'recordRecovery:applyOverStored': (raw) => { const p = obj(raw); return store.recordDrafts.applyOverStored(draftKind(p), uuid(p, 'recordId')); },
    'recordRecovery:restoreAndApply': (raw) => { const p = obj(raw); return store.recordDrafts.restoreAndApply(draftKind(p), uuid(p, 'recordId')); },
    'recordRecovery:saveAsNew': (raw) => { const p = obj(raw); return store.recordDrafts.saveAsNew(draftKind(p), uuid(p, 'recordId')); },
    'recordRecovery:exportText': (raw) => { const p = obj(raw); return store.recordDrafts.exportText(draftKind(p), uuid(p, 'recordId')); },
    'recordRecovery:discard': (raw) => { const p = obj(raw); store.recordDrafts.discard(draftKind(p), uuid(p, 'recordId')); return null; },
    'recordRecovery:discardCorrupt': (raw) => {
      const f = obj(raw).file;
      if (typeof f !== 'string') throw new AppError('VALIDATION', 'Invalid file');
      store.recordJournal.discardCorrupt(f);
      return null;
    }
  };
  for(const name of ['document:create','document:rename','document:move','document:delete','document:restore','act:create','act:rename','act:delete','act:restore','act:reorder','proposal:accept','proposal:undo','replace:apply','replace:undo','recordRecovery:apply','recordRecovery:applyOverStored','recordRecovery:restoreAndApply','recordRecovery:saveAsNew','staging:apply','note:promote'] as const){
    const original=handlers[name];handlers[name]=raw=>{
      const p=obj(raw);let projectId=typeof p.projectId==='string'?p.projectId:null;
      if(!projectId&&typeof p.id==='string'){try{projectId=name.startsWith('act:')?store.acts.get(p.id).projectId:name.startsWith('proposal:')?store.proposals.get(p.id).projectId:store.documents.outlineItem(p.id).projectId;}catch{/* The original command reports the typed validation/not-found error. */}}
      if(!projectId&&name==='note:promote'&&typeof p.noteId==='string'){try{projectId=store.notes.get(p.noteId).projectId;}catch{/* Original validation follows. */}}
      const result=original(raw);if(!projectId&&result&&typeof result==='object'&&'projectId' in result&&typeof result.projectId==='string')projectId=result.projectId;
      if(projectId)summaries.onSaved(projectId);return result;
    };
  }
  return handlers;
}

export async function dispatch(commands: ReturnType<typeof createCommands>, name: CommandName, payload: unknown): Promise<Result<unknown>> {
  try {
    return { ok: true, data: await commands[name](payload) };
  } catch (err) {
    const safe = toSafeError(err);
    // Log only the code; never payloads (they may contain manuscript text).
    console.error(`[command ${name}] ${safe.code}`);
    return { ok: false, error: safe };
  }
}
