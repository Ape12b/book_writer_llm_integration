import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  AppError, EXPORT_FORMATS, LIBRARY_SORTS, MAX_BODY, REMOVAL_MODES, assertSetting, countWords, extractText, isEditorDoc, isLinkEndpointType, isLoreType, isRecordDraftKind, isUuid, toSafeError,
  type ExportFormat, type RecordDraftKind, type AppInfo, type CommandName, type LibrarySort, type RemovalMode, type DocumentKind, type EditorDoc, type LinkEndpointType, type LoreDraft, type LoreType, type NoteDraft,
  type EpubFindResult, type RecoveryDraftInfo, type Result, type SaveReceipt
} from '@nocturne/domain';
import { docxToManuscript, readPdfBytes, type DocxService, type EpubService, type EpubSourceRef, type ExportService, type ImportService, type PdfAssets, type PdfRunner } from '@nocturne/documents';
import { createDemoProject, type Store } from '@nocturne/storage';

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
  return { title: optString(p, 'title', 300), body: optString(p, 'body', MAX_BODY), tags: optStringList(p, 'tags') };
}
function draftKind(p: Payload): RecordDraftKind {
  if (!isRecordDraftKind(p.kind)) throw new AppError('VALIDATION', 'Invalid kind');
  return p.kind;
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
  appInfo: () => Omit<AppInfo, 'schemaVersion'>;
}

/** Validated command handlers. All payloads come from an untrusted renderer. */
export function createCommands(ctx: CommandContext): Record<CommandName, (payload: unknown) => unknown> {
  const { store } = ctx;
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
  return {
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
    'workspace:set': (raw) => {
      const p = obj(raw);
      if (!p.state || typeof p.state !== 'object' || Array.isArray(p.state)) throw new AppError('VALIDATION', 'Invalid state');
      store.settings.setWorkspace(p.workspace as string, p.state as Record<string, unknown>);
      return null;
    },
    'settings:set': (raw) => {
      const p = obj(raw);
      assertSetting(p.key, p.value);
      store.settings.set(p.key, p.value as never);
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
    'document:outline': (raw) => store.documents.outline(uuid(obj(raw), 'projectId')),
    'document:get': (raw) => store.documents.get(uuid(obj(raw), 'id')),
    'document:create': (raw) => {
      const p = obj(raw);
      const kind = p.kind;
      if (kind !== 'chapter' && kind !== 'scene') throw new AppError('VALIDATION', 'Invalid kind');
      const title = optString(p, 'title', 300)?.trim();
      if (!title) throw new AppError('VALIDATION', 'Title is required');
      const d = store.documents.create({
        projectId: uuid(p, 'projectId'), kind: kind as DocumentKind, parentId: nullableUuid(p, 'parentId'), title,
        editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: randomUUID() } }] }
      });
      return store.documents.outlineItem(d.id);
    },
    'document:save': (raw) => {
      const p = obj(raw);
      if (!isEditorDoc(p.editorJson)) throw new AppError('VALIDATION', 'Invalid document');
      const d = store.documentService.save({
        id: uuid(p, 'id'), expectedRevision: int(p, 'expectedRevision', 1), editorJson: p.editorJson as EditorDoc
      });
      const receipt: SaveReceipt = { id: d.id, revision: d.revision, wordCount: d.wordCount, updatedAt: d.updatedAt, title: d.title };
      return receipt;
    },
    'document:rename': (raw) => {
      const p = obj(raw);
      return store.documents.rename(uuid(p, 'id'), p.title as string);
    },
    'document:move': (raw) => {
      const p = obj(raw);
      return store.documents.move(uuid(p, 'id'), nullableUuid(p, 'parentId'), int(p, 'index', 0));
    },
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