import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommandName, ImportJob, LibraryEntry, Result } from '@nocturne/domain';
import { DocxService, EpubSearchRunner, EpubService, ExportService, ImportService, PdfAssets, PdfRunner, StagingService, buildEpub } from '@nocturne/documents';
import { fileURLToPath } from 'node:url';
/** The real worker bundle, built by the vitest global setup (tests/support/build-find-worker.ts). */
const TEST_WORKER_FILE = fileURLToPath(new URL('../../../../node_modules/.cache/nocturne-test/epub-find-worker.cjs', import.meta.url));
const TEST_PDF_WORKER_FILE = fileURLToPath(new URL('../../../../node_modules/.cache/nocturne-test/pdf-worker.cjs', import.meta.url));
const PDFJS_DIR = fileURLToPath(new URL('../../../../node_modules/pdfjs-dist', import.meta.url));
const pdfAssets = new PdfAssets(PDFJS_DIR);
import { loadExportManuscript, openStore, type Store } from '@nocturne/storage';
import { ChatService, ConnectionTester, KnowledgeService } from '@nocturne/ai';
import { createCommands, dispatch } from './commands';
import { GroveRuntime } from './grove';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });

function setup(picked: () => string[], exportTo: () => string | null = () => null) {
  const root = mkdtempSync(join(tmpdir(), 'nocturne-cmd-'));
  const store: Store = openStore(join(root, 'data'));
  const imports = new ImportService(store);
  const searcher = new EpubSearchRunner(TEST_WORKER_FILE);
  const pdfRunner = new PdfRunner(TEST_PDF_WORKER_FILE, pdfAssets.dirs());
  cleanup.push(() => pdfRunner.dispose());
  cleanup.push(() => searcher.dispose());
  const epub = new EpubService();
  const docx = new DocxService();
  const knowledge = new KnowledgeService({ store, epub, docx, pdf: pdfRunner });
  const staging = new StagingService(store);
  const stagingPick = { path: null as string | null };
  const commands = createCommands({
    store, imports, grove: new GroveRuntime(store, new ConnectionTester()), knowledge, chat: new ChatService({ store, knowledge }), epub, docx, exports: new ExportService({ load: (id) => loadExportManuscript(store.projects, store.documents, id, store.acts) }), pickExportPath: async () => exportTo(), epubSearch: searcher, pdf: { runner: pdfRunner, assets: pdfAssets }, appInfo: () => ({ appVersion: 't', electron: '', chrome: '', node: '', platform: 'test' }),
    pickImportFiles: async () => picked(), openBooksSearch: async () => true, staging, pickStagingPath: async () => stagingPick.path
  });
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const call = <T = unknown>(name: CommandName, payload?: unknown) => dispatch(commands, name, payload) as Promise<Result<T>>;
  return { root, store, imports, call, staging, stagingPick };
}
const code = (r: Result<unknown>): string => (r.ok ? 'ok' : r.error.code);

describe('library and import commands', () => {
  it('validates untrusted payloads at the boundary', async () => {
    const t = setup(() => []);
    const id = '00000000-0000-4000-8000-000000000000';
    expect(code(await t.call('library:list', { sort: 'bogus' }))).toBe('VALIDATION');
    expect(code(await t.call('library:list', { kind: 'other' }))).toBe('VALIDATION');
    expect(code(await t.call('library:list', { collectionId: 'not-a-uuid' }))).toBe('VALIDATION');
    expect(code(await t.call('library:get', { itemId: '../../etc' }))).toBe('VALIDATION');
    expect(code(await t.call('library:remove', { itemId: id, mode: 'everything' }))).toBe('VALIDATION');
    expect(code(await t.call('library:purge', { itemId: id }))).toBe('VALIDATION'); // no confirm flag
    expect(code(await t.call('library:update', { itemId: id, expectedRevision: 0, patch: {} }))).toBe('VALIDATION');
    expect(code(await t.call('import:retry', { jobId: id, allowDuplicate: 'yes' }))).toBe('VALIDATION');
    expect(code(await t.call('import:cancel', { jobId: id }))).toBe('NOT_FOUND');
    expect(code(await t.call('collection:create', { name: '' }))).toBe('VALIDATION');
    expect(code(await t.call('collection:addItem', { collectionId: id, itemId: id }))).toBe('NOT_FOUND');
  });

  it('import:choose uses only absolute paths from the main-process picker, hides local paths and imports through async dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nocturne-pick-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(root, { recursive: true });
    const book = join(root, 'chosen.epub');
    writeFileSync(book, buildEpub({ title: 'Picked' }));
    const t = setup(() => ['relative/evil.epub', book]);
    const r = await t.call<ImportJob[]>('import:choose');
    expect(r.ok && r.data.length).toBe(1); // the relative path was dropped
    await t.imports.whenIdle();
    const jobs = await t.call<ImportJob[]>('import:jobs');
    expect(jobs.ok && jobs.data[0]!.state).toBe('succeeded');
    expect(JSON.stringify(jobs)).not.toContain(root); // the renderer never sees the file system path
    const list = await t.call<LibraryEntry[]>('library:list', { kind: 'imported' });
    expect(list.ok && list.data.map((e) => e.title)).toEqual(['Picked']);
    expect(list.ok && JSON.stringify(list.data)).not.toContain(root);
    const none = setup(() => []);
    const empty = await none.call<ImportJob[]>('import:choose');
    expect(empty).toEqual({ ok: true, data: [] }); // cancelling the picker starts nothing
  });

  it('drives remove, restore and purge only through the typed commands', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nocturne-pick-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const book = join(root, 'b.epub');
    writeFileSync(book, buildEpub({ title: 'Cmd Book' }));
    const t = setup(() => [book]);
    await t.call('import:choose');
    await t.imports.whenIdle();
    const listed = (await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] };
    const item = listed.data[0];
    expect(code(await t.call('library:remove', { itemId: item!.id, mode: 'original' }))).toBe('ok');
    expect(code(await t.call('library:purge', { itemId: item!.id, confirm: false }))).toBe('VALIDATION');
    expect(code(await t.call('library:restore', { itemId: item!.id }))).toBe('ok');
    expect(code(await t.call('library:remove', { itemId: item!.id, mode: 'catalog' }))).toBe('ok');
    expect(code(await t.call('library:purge', { itemId: item!.id, confirm: true }))).toBe('ok');
    const removed = await t.call<unknown[]>('library:removed');
    expect(removed.ok && removed.data).toEqual([]);
  });
});

describe('epub search command', () => {
  it('searches the managed copy in the worker from an item id only, and ignores any path the renderer sends', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nocturne-find-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const book = join(root, 'b.epub');
    writeFileSync(book, buildEpub({ title: 'Findable' }));
    const t = setup(() => [book]);
    await t.call('import:choose');
    await t.imports.whenIdle();
    const item = ((await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] }).data[0]!;
    const evil = join(root, 'evil.epub');
    writeFileSync(evil, buildEpub({ title: 'Evil' }));
    const r = await t.call<{ hits: { spineId: string }[]; sourceId: string }>('epub:find', { itemId: item.id, query: 'lantern', path: evil, absPath: evil });
    expect(r.ok && r.data.hits.length).toBeGreaterThan(0);
    expect(r.ok && r.data.sourceId).toBe(item.source!.id);
    expect(code(await t.call('epub:find', { itemId: '../x', query: 'lantern' }))).toBe('VALIDATION');
    expect(code(await t.call('epub:find', { itemId: item.id, query: 'a' }))).toBe('VALIDATION');
    expect(code(await t.call('epub:findCancel'))).toBe('ok');
  });
});
describe('pdf commands', () => {
  const FIXTURES = fileURLToPath(new URL('../../../../tests/fixtures', import.meta.url));
  const importPdf = async (t: ReturnType<typeof setup>, file = 'lantern-almanac-text.pdf'): Promise<LibraryEntry> => {
    t.imports.start([join(FIXTURES, 'pdf', file)]);
    await t.imports.whenIdle();
    return ((await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] }).data[0]!;
  };

  it('opens a PDF from an item id only, with the page count and text map', async () => {
    const t = setup(() => []);
    const item = await importPdf(t, 'lantern-almanac-mixed.pdf');
    const info = await t.call<{ pageCount: number; textMap: string; sourceId: string; itemId: string }>('pdf:open', { itemId: item.id, path: 'C:\\evil.pdf' });
    expect(info.ok && [info.data.pageCount, info.data.textMap, info.data.sourceId, info.data.itemId]).toEqual([5, 'TTNTN', item.source!.id, item.id]);
    expect(JSON.stringify(info)).not.toContain(t.root);
    expect(code(await t.call('pdf:openCancel'))).toBe('ok');
  });

  it('hands the renderer the bytes of the preserved original only for the stored revision', async () => {
    const t = setup(() => []);
    const item = await importPdf(t);
    const rev = t.store.reader.source(item.id).sourceRevision;
    const ok = await t.call<{ data: Uint8Array; sourceId: string; sourceRevision: number }>('pdf:bytes', { itemId: item.id, sourceRevision: rev });
    if (!ok.ok) throw new Error('pdf:bytes failed');
    const sent = ok.data.data;
    expect(sent.byteLength).toBe(readFileSync(join(FIXTURES, 'pdf', 'lantern-almanac-text.pdf')).byteLength);
    expect(Buffer.from(sent).equals(readFileSync(join(FIXTURES, 'pdf', 'lantern-almanac-text.pdf')))).toBe(true);
    expect(ok.ok && ok.data.data.buffer.byteLength).toBe(ok.ok ? ok.data.data.byteLength : -1); // owns its buffer: nothing else is cloned along
    expect(code(await t.call('pdf:bytes', { itemId: item.id, sourceRevision: rev + 1 }))).toBe('CONFLICT');
    expect(code(await t.call('pdf:bytes', { itemId: item.id }))).toBe('VALIDATION');
    expect(code(await t.call('pdf:bytes', { itemId: '../x', sourceRevision: 1 }))).toBe('VALIDATION');
  });

  it('refuses a PDF command for an EPUB and for a book that is not in the Library', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nocturne-pdfx-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const book = join(root, 'b.epub');
    writeFileSync(book, buildEpub({ title: 'Not a PDF' }));
    const t = setup(() => [book]);
    await t.call('import:choose');
    await t.imports.whenIdle();
    const item = ((await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] }).data[0]!;
    expect(code(await t.call('pdf:open', { itemId: item.id }))).toBe('UNSUPPORTED_FORMAT');
    expect(code(await t.call('pdf:bytes', { itemId: item.id, sourceRevision: 1 }))).toBe('UNSUPPORTED_FORMAT');
    expect(code(await t.call('pdf:find', { itemId: item.id, query: 'lantern' }))).toBe('UNSUPPORTED_FORMAT');
    expect(code(await t.call('pdf:open', { itemId: '00000000-0000-4000-8000-000000000000' }))).toBe('NOT_FOUND');
  });

  it('reports a stored file that is missing as NOT_FOUND with an actionable message', async () => {
    const t = setup(() => []);
    const item = await importPdf(t);
    rmSync(t.store.files.resolve(t.store.reader.source(item.id).managedPath));
    const r = await t.call('pdf:open', { itemId: item.id });
    expect(!r.ok && r.error.code).toBe('NOT_FOUND');
    expect(!r.ok && r.error.message).toMatch(/import it again/);
  });

  it('searches in a worker, validates the query, and serves support files only by allowlisted name', async () => {
    const t = setup(() => []);
    const item = await importPdf(t);
    const r = await t.call<{ hits: { pageIndex: number }[]; sourceId: string }>('pdf:find', { itemId: item.id, query: 'constellation', path: 'C:\\evil.pdf' });
    expect(r.ok && r.data.hits.map((h) => h.pageIndex)).toEqual([2]);
    expect(code(await t.call('pdf:find', { itemId: item.id, query: 'a' }))).toBe('VALIDATION');
    expect(code(await t.call('pdf:find', { itemId: item.id, query: 'x'.repeat(401) }))).toBe('VALIDATION');
    expect(code(await t.call('pdf:findCancel'))).toBe('ok');
    expect(code(await t.call('pdf:asset', { kind: 'standardFontDataUrl', filename: 'FoxitSerif.pfb' }))).toBe('ok');
    expect(code(await t.call('pdf:asset', { kind: 'standardFontDataUrl', filename: '../package.json' }))).toBe('NOT_FOUND');
    expect(code(await t.call('pdf:asset', { kind: 'standardFontDataUrl', filename: 'C:\\Windows\\win.ini' }))).toBe('NOT_FOUND');
    expect(code(await t.call('pdf:asset', { kind: 'file', filename: 'x' }))).toBe('VALIDATION');
    expect(code(await t.call('pdf:asset'))).toBe('VALIDATION');
  });
});
describe('record recovery commands', () => {
  it('lore:update keeps a recovery file when the save fails, and the recovery commands validate untrusted payloads', async () => {
    const t = setup(() => []);
    const proj = t.store.projects.create({ title: 'B' });
    const e = t.store.lore.create({ projectId: proj.project.id, type: 'place', title: 'Harbor', body: 'old' });
    t.store.db.exec(`CREATE TRIGGER nocturne_test_fail BEFORE UPDATE ON lore_entries BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
    const failed = await t.call('lore:update', { id: e.id, expectedRevision: 1, patch: { body: 'new text', title: 'Harbor 2' } });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.details).toMatchObject({ recoverable: true });
    t.store.db.exec('DROP TRIGGER nocturne_test_fail');

    const listed = await t.call<{ items: { kind: string; recordId: string; state: string }[]; corrupt: unknown[] }>('recordRecovery:list');
    expect(listed.ok && listed.data.items).toMatchObject([{ kind: 'lore', recordId: e.id, state: 'pending' }]);
    expect(code(await t.call('recordRecovery:apply', { kind: 'bogus', recordId: e.id }))).toBe('VALIDATION');
    expect(code(await t.call('recordRecovery:apply', { kind: 'lore', recordId: '../x' }))).toBe('VALIDATION');
    expect(code(await t.call('recordRecovery:discardCorrupt', { file: '../catalog.sqlite' }))).toBe('VALIDATION');
    expect(code(await t.call('recordRecovery:discardCorrupt', {}))).toBe('VALIDATION');
    expect(code(await t.call('recordRecovery:apply', { kind: 'lore', recordId: e.id }))).toBe('ok');
    expect(t.store.lore.get(e.id)).toMatchObject({ title: 'Harbor 2', body: 'new text', revision: 2 });
    const after = await t.call<{ items: unknown[] }>('recordRecovery:list');
    expect(after.ok && after.data.items).toEqual([]);
  });
});
describe('docx and export commands', () => {
  const FIXTURES = fileURLToPath(new URL('../../../../tests/fixtures', import.meta.url));
  const importDocx = async (t: ReturnType<typeof setup>): Promise<LibraryEntry> => {
    t.imports.start([join(FIXTURES, 'docx', 'observatory-notes.docx')]);
    await t.imports.whenIdle();
    return ((await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] }).data[0]!;
  };
  const settle = async (t: ReturnType<typeof setup>, jobId: string) => {
    for (let i = 0; i < 400; i++) {
      const r = await t.call<{ state: string; report: { chapters: number } | null; error: string | null }>('export:status', { jobId });
      if (r.ok && r.data.state !== 'running') return r.data;
      await new Promise((res) => setTimeout(res, 5));
    }
    throw new Error('export did not finish');
  };

  it('opens a DOCX from an item id only, with blocks, a table of contents and a report', async () => {
    const t = setup(() => []);
    const item = await importDocx(t);
    const r = await t.call<{ itemId: string; toc: { title: string }[]; report: { notices: { code: string }[] }; blocks: unknown[] }>('docx:open', { itemId: item.id, path: 'C:\\evil.docx' });
    expect(r.ok && r.data.toc.map((x) => x.title)).toEqual(['Chapter One: The Long Night', 'Instruments', 'Chapter Two: Morning']);
    expect(r.ok && r.data.report.notices.map((n) => n.code)).toEqual(expect.arrayContaining(['not_print_layout', 'comments']));
    expect(code(await t.call('docx:cancel', { itemId: item.id }))).toBe('ok');
    expect(code(await t.call('docx:open', { itemId: 'nope' }))).toBe('VALIDATION');
    expect(code(await t.call('docx:open', {}))).toBe('VALIDATION');
  });

  it('refuses a DOCX command for another format or an unknown item', async () => {
    const t = setup(() => []);
    t.imports.start([join(FIXTURES, 'pdf', 'lantern-almanac-text.pdf')]);
    await t.imports.whenIdle();
    const pdf = ((await t.call<LibraryEntry[]>('library:list')) as { ok: true; data: LibraryEntry[] }).data[0]!;
    expect(code(await t.call('docx:open', { itemId: pdf.id }))).toBe('UNSUPPORTED_FORMAT');
    expect(code(await t.call('docx:createProject', { itemId: pdf.id }))).toBe('UNSUPPORTED_FORMAT');
    expect(code(await t.call('docx:open', { itemId: '11111111-2222-4333-8444-555555555555' }))).toBe('NOT_FOUND');
  });

  it('creates a separate project only on the explicit command, once per request id, and stores the report', async () => {
    const t = setup(() => []);
    const item = await importDocx(t);
    expect(t.store.projects.list()).toHaveLength(0);
    const a = await t.call<{ projectId: string; chapters: number }>('docx:createProject', { itemId: item.id, clientRequestId: 'r1' });
    const b = await t.call<{ projectId: string }>('docx:createProject', { itemId: item.id, clientRequestId: 'r1' });
    expect(a.ok && b.ok && a.data.projectId === b.data.projectId && a.data.chapters).toBe(3);
    expect(t.store.projects.list()).toHaveLength(1);
    const rep = await t.call<{ originalName: string; report: { notices: unknown[] } } | null>('project:conversionReport', { projectId: a.ok ? a.data.projectId : '' });
    expect(rep.ok && rep.data?.originalName).toBe('observatory-notes.docx');
    const other = t.store.projects.create({ title: 'Mine' });
    const none = await t.call('project:conversionReport', { projectId: other.project.id });
    expect(none.ok && none.data).toBeNull();
  });

  it('exports through the main-process picker only: a cancelled dialog starts nothing, a bad format is refused, the renderer cannot choose a path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nocturne-exp-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    let chosen: string | null = null;
    const t = setup(() => [], () => chosen);
    const made = t.store.projects.create({ title: 'Export me' });
    expect(await t.call('export:start', { projectId: made.project.id, format: 'docx' })).toEqual({ ok: true, data: null });
    expect(code(await t.call('export:start', { projectId: made.project.id, format: 'pdf' }))).toBe('VALIDATION');
    expect(code(await t.call('export:start', { projectId: 'x', format: 'docx' }))).toBe('VALIDATION');
    chosen = join(root, 'out.docx');
    const started = await t.call<{ id: string; fileName: string }>('export:start', { projectId: made.project.id, format: 'docx', path: 'C:\\Windows\\evil.docx' });
    expect(started.ok && started.data.fileName).toBe('out.docx');
    const done = await settle(t, started.ok ? started.data.id : '');
    expect(done).toMatchObject({ state: 'succeeded', report: { chapters: 1 } });
    expect(readFileSync(join(root, 'out.docx')).subarray(0, 2).toString('latin1')).toBe('PK');
    expect(code(await t.call('export:status', { jobId: 'nope' }))).toBe('VALIDATION');
    expect(code(await t.call('export:cancel', { jobId: '11111111-2222-4333-8444-555555555555' }))).toBe('NOT_FOUND');
    chosen = join(root, 'wrong-extension.epub');
    const mismatch = await t.call('export:start', { projectId: made.project.id, format: 'docx' });
    expect(code(mismatch)).toBe('VALIDATION');
  });
});

describe('import staging commands', () => {
  it('validates payloads, takes the path only from the main-process picker and never returns a path', async () => {
    const t = setup(() => []);
    const id = '00000000-0000-4000-8000-000000000000';
    expect(code(await t.call('staging:choose', { projectId: null, mode: 'both' }))).toBe('VALIDATION');
    expect(code(await t.call('staging:choose', { projectId: 'not-a-uuid', mode: 'folder' }))).toBe('VALIDATION');
    expect(code(await t.call('staging:choose', { projectId: id, mode: 'folder' }))).toBe('NOT_FOUND'); // no such project
    expect(code(await t.call('staging:poll', { id: '../x' }))).toBe('VALIDATION');
    expect(code(await t.call('staging:poll', { id }))).toBe('NOT_FOUND');
    expect(code(await t.call('staging:apply', { id, edits: [], newProject: { title: 'x' } }))).toBe('NOT_FOUND');
    // no choice in the dialog: nothing starts
    const none = await t.call('staging:choose', { projectId: null, mode: 'folder' });
    expect(none.ok && none.data).toBeNull();
    // a relative path (as a renderer could try to smuggle in) is not accepted even from the picker seam
    t.stagingPick.path = 'relative/evil';
    const rel = await t.call('staging:choose', { projectId: null, mode: 'folder' });
    expect(rel.ok && rel.data).toBeNull();
    // a real folder from the picker starts a build; the answer carries the plan with relative paths only
    const root = mkdtempSync(join(tmpdir(), 'nocturne-stg-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'Notes'));
    writeFileSync(join(root, 'Notes', 'a.md'), '# A\n\nSome words here.');
    t.stagingPick.path = root;
    const started = await t.call<{ id: string }>('staging:choose', { projectId: null, mode: 'folder' });
    expect(started.ok).toBe(true);
    const sid = started.ok ? started.data.id : '';
    let view = await t.call<{ state: string; plan: { items: { relativePath: string }[] } | null }>('staging:poll', { id: sid });
    for (let i = 0; i < 200 && view.ok && view.data.state === 'building'; i++) { await new Promise((r) => setTimeout(r, 10)); view = await t.call('staging:poll', { id: sid }); }
    expect(view.ok && view.data.state).toBe('ready');
    const text = JSON.stringify(view);
    expect(text).not.toContain(root.replace(/\\/g, '\\\\'));
    expect(view.ok && view.data.plan!.items.map((i) => i.relativePath)).toEqual(['Notes', 'Notes/a.md']);
    // a correction naming an item that is not in the plan, or a changed path, is refused
    expect(code(await t.call('staging:apply', { id: sid, edits: [{ id: 'stg-evil', target: 'note', parentId: null, position: 0, title: 'x', loreType: null, duplicateResolution: null, sceneResolution: null }], newProject: { title: 'x' } }))).toBe('VALIDATION');
    const cancelled = await t.call<{ state: string }>('staging:cancel', { id: sid });
    expect(cancelled.ok && cancelled.data.state).toBe('cancelled');
    expect(code(await t.call('staging:poll', { id: sid }))).toBe('NOT_FOUND');
    expect(t.store.projects.list()).toEqual([]);
  });
});

describe('capture commands (NF-10)', () => {
  function captureWorld() {
    const t = setup(() => []);
    const projectId = t.store.projects.create({ title: 'Capture' }).project.id;
    const itemId = randomUUID();
    const sourceId = randomUUID();
    t.store.files.writeAtomic('originals/c/a.epub', 'placeholder');
    t.store.library.createImported({ itemId, sourceId, title: 'Book', author: '', format: 'epub', contentHash: 'd'.repeat(64), originalName: 'a.epub', managedPath: 'originals/c/a.epub', mediaType: 'application/epub+zip', byteSize: 1, originalModifiedAt: null, metadata: { notices: [] } });
    const locator = { v: 1, kind: 'epub', sourceId, sourceRevision: 1, spineIndex: 0, spineId: 's1', anchor: null, offset: 0, progression: 0, quote: 'q' };
    const source = { kind: 'reading', bookId: itemId, bookRevision: 1, locator, quote: 'A quoted line.', prefix: '', suffix: '' };
    const req = (over: Record<string, unknown> = {}) => ({ projectId, title: 'Idea', body: 'Body', tags: ['a'], source, idempotencyKey: randomUUID(), ...over });
    return { t, projectId, itemId, source, req };
  }

  it('saves through the IPC boundary, retries safely and reads the provenance back', async () => {
    const w = captureWorld();
    const req = w.req();
    const first = await w.t.call<{ created: boolean; note: { id: string; title: string } }>('capture:saveIdea', req);
    expect(first.ok && first.data).toMatchObject({ created: true, note: { title: 'Idea' } });
    const again = await w.t.call<{ created: boolean; note: { id: string } }>('capture:saveIdea', req);
    expect(again.ok && again.data.created).toBe(false);
    expect(w.t.store.notes.list(w.projectId)).toHaveLength(1);
    const noteId = first.ok ? first.data.note.id : '';
    const prov = await w.t.call<{ kind: string; reading: { state: string; open: { to: string } } }>('capture:provenance', { noteId });
    expect(prov.ok && prov.data).toMatchObject({ kind: 'reading', reading: { state: 'ok', open: { to: 'reader' } } });
    const hand = w.t.store.notes.create({ projectId: w.projectId, title: 'Hand', body: '' });
    const none = await w.t.call('capture:provenance', { noteId: hand.id });
    expect(none.ok && none.data).toBeNull();
    expect(code(await w.t.call('capture:provenance', { noteId: 'nope' }))).toBe('VALIDATION');
    expect(code(await w.t.call('capture:provenance', { noteId: randomUUID() }))).toBe('NOT_FOUND');
  });

  it('refuses bad, oversized and unknown input and writes nothing', async () => {
    const w = captureWorld();
    const bad = async (over: Record<string, unknown>, expected = 'VALIDATION') => expect(code(await w.t.call('capture:saveIdea', w.req(over)))).toBe(expected);
    await bad({ projectId: 'x' });
    await bad({ idempotencyKey: undefined });
    await bad({ idempotencyKey: 'not-a-uuid' });
    await bad({ title: '' });
    await bad({ title: '   ' });
    await bad({ title: 't'.repeat(301) });
    await bad({ body: 'b'.repeat(200_001) });
    await bad({ body: 5 });
    await bad({ tags: 'a' });
    await bad({ tags: ['x'.repeat(81)] });
    await bad({ tags: Array.from({ length: 51 }, (_v, i) => `t${i}`) });
    await bad({ source: undefined });
    await bad({ source: { kind: 'telepathy' } });
    await bad({ source: { ...w.source, quote: '' } });
    await bad({ source: { ...w.source, quote: 'q'.repeat(8_001) } });
    await bad({ source: { ...w.source, prefix: 'p'.repeat(301) } });
    await bad({ source: { ...w.source, quote: 'bad\u0000quote' } });
    await bad({ source: { ...w.source, bookId: 'x' } });
    await bad({ source: { ...w.source, bookRevision: 0 } });
    await bad({ source: { ...w.source, bookRevision: 2 } }); // the locator is for revision 1
    await bad({ source: { ...w.source, locator: { kind: 'epub' } } });
    await bad({ source: { ...w.source, contentHash: 'short' } });
    await bad({ source: { kind: 'assistant', messageId: 'x' } });
    await bad({ source: { kind: 'assistant', messageId: randomUUID(), citedChunkIds: ['x'] } });
    await bad({ source: { kind: 'assistant', messageId: randomUUID(), reading: 5 } });
    await bad({ projectId: randomUUID() }, 'NOT_FOUND');
    await bad({ source: { ...w.source, bookId: randomUUID() } }, 'NOT_FOUND');
    await bad({ source: { kind: 'assistant', messageId: randomUUID() } }, 'NOT_FOUND');
    expect(code(await w.t.call('capture:saveIdea', 'text'))).toBe('VALIDATION');
    expect(w.t.store.notes.list(w.projectId)).toEqual([]);
    expect(Number((w.t.store.db.prepare('SELECT COUNT(*) AS n FROM note_provenance').get() as { n: number }).n)).toBe(0);
  });

  it('accepts the largest allowed fields', async () => {
    const w = captureWorld();
    const r = await w.t.call('capture:saveIdea', w.req({ title: 't'.repeat(300), body: 'b'.repeat(200_000), source: { ...w.source, quote: 'q'.repeat(8_000), prefix: 'p'.repeat(300), suffix: 's'.repeat(300) } }));
    expect(r.ok).toBe(true);
  });
});

describe('analytics word count commands (NF-01 task 16)', () => {
  const body = (n: number) => ({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: randomUUID() }, content: [{ type: 'text', text: Array.from({ length: n }, (_, i) => `w${i}`).join(' ') }] }] });
  it('validates the payload at the boundary', async () => {
    const t = setup(() => []);
    for (const c of ['analytics:wordCounts', 'analytics:rebuildCounts', 'analytics:cancelRebuild'] as const) {
      expect(code(await t.call(c, {}))).toBe('VALIDATION');
      expect(code(await t.call(c, { projectId: '../../etc' }))).toBe('VALIDATION');
      expect(code(await t.call(c, { projectId: 7 }))).toBe('VALIDATION');
    }
    expect(code(await t.call('analytics:wordCounts', { projectId: randomUUID() }))).toBe('NOT_FOUND');
    expect(code(await t.call('analytics:rebuildCounts', { projectId: randomUUID() }))).toBe('NOT_FOUND');
    expect(await t.call('analytics:cancelRebuild', { projectId: randomUUID() })).toEqual({ ok: true, data: { cancelled: false } });
  });

  it('returns the counts with freshness after a real save, and a rebuild started through the command ends fresh', async () => {
    const t = setup(() => []);
    const created = await t.call<{ project: { id: string }; firstDocumentId: string }>('project:create', { title: 'Counted' });
    if (!created.ok) throw new Error('create failed');
    const projectId = created.data.project.id;
    const saved = await t.call<{ wordCount: number; revision: number }>('document:save', { id: created.data.firstDocumentId, expectedRevision: 1, editorJson: body(12) });
    expect(saved.ok && saved.data.wordCount).toBe(12);
    const v = await t.call<{ state: string; counts: { projectWords: number }; documents: { state: string; countedRevision: number }[] }>('analytics:wordCounts', { projectId });
    expect(v.ok && v.data).toMatchObject({ state: 'fresh', counts: { projectWords: 12 }, documents: [{ state: 'fresh', countedRevision: 2 }] });
    t.store.db.exec('DELETE FROM document_counts');
    const never = await t.call<{ state: string }>('analytics:wordCounts', { projectId });
    expect(never.ok && never.data.state).toBe('neverComputed');
    expect(await t.call('analytics:rebuildCounts', { projectId })).toEqual({ ok: true, data: { projectId, status: 'started' } });
    await t.store.counts.whenIdle();
    const after = await t.call<{ state: string; counts: { projectWords: number } }>('analytics:wordCounts', { projectId });
    expect(after.ok && after.data).toMatchObject({ state: 'fresh', counts: { projectWords: 12 } });
  });
});

describe('analytics lore mention commands (NF-02 task 17)', () => {
  it('validates the payload at the boundary', async () => {
    const t = setup(() => []);
    for (const c of ['analytics:loreMentions', 'analytics:rebuildMentions', 'analytics:cancelMentionRebuild'] as const) {
      expect(code(await t.call(c, {}))).toBe('VALIDATION');
      expect(code(await t.call(c, { projectId: '../../etc' }))).toBe('VALIDATION');
      expect(code(await t.call(c, { projectId: 7 }))).toBe('VALIDATION');
    }
    const projectId = randomUUID();
    expect(code(await t.call('analytics:loreMentions', { projectId }))).toBe('NOT_FOUND');
    expect(code(await t.call('analytics:rebuildMentions', { projectId }))).toBe('NOT_FOUND');
    expect(await t.call('analytics:cancelMentionRebuild', { projectId })).toEqual({ ok: true, data: { cancelled: false } });
    for (const bad of [{}, { projectId }, { projectId, loreId: '' }, { projectId, loreId: '../x' }, { projectId, loreId: 7 }, { projectId: 'x', loreId: 'a' },
      { projectId, loreId: 'a', kind: 'everything' }, { projectId, loreId: 'a', offset: -1 }, { projectId, loreId: 'a', limit: 0 }, { projectId, loreId: 'a', limit: 1.5 }, { projectId, loreId: 'a', offset: '1' }]) {
      expect(code(await t.call('analytics:loreMentionList', bad))).toBe('VALIDATION');
    }
    expect(code(await t.call('analytics:loreMentionList', { projectId, loreId: 'a', limit: 10_000 }))).toBe('VALIDATION'); // above MAX_MENTION_LIST
    expect(code(await t.call('analytics:loreMentionList', { projectId, loreId: 'a' }))).toBe('NOT_FOUND');
  });

  it('counts a saved @ mention and a derived alias match, follows a lore alias edit, and lists the evidence', async () => {
    const t = setup(() => []);
    const created = await t.call<{ project: { id: string }; firstDocumentId: string }>('project:create', { title: 'Mentioned' });
    if (!created.ok) throw new Error('create failed');
    const projectId = created.data.project.id;
    const lore = await t.call<{ id: string; revision: number }>('lore:create', { projectId, type: 'character', title: 'Mira Vale', aliases: ['Sparrow'] });
    if (!lore.ok) throw new Error('lore failed');
    const para = (...content: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'p1' }, content }] });
    const saved = await t.call('document:save', {
      id: created.data.firstDocumentId, expectedRevision: 1,
      editorJson: para({ type: 'text', text: 'Sparrow waited for ' }, { type: 'loreMention', attrs: { loreId: lore.data.id, text: 'Mira' } }, { type: 'text', text: ' by the Lamp Post.' })
    });
    expect(saved.ok).toBe(true);
    await t.store.mentions.whenIdle();
    const v1 = await t.call<{ state: string; entries: { loreId: string; explicit: number; alias: number; total: number; scenes: number; chapters: number }[] }>('analytics:loreMentions', { projectId });
    expect(v1.ok && v1.data.state).toBe('fresh');
    expect(v1.ok && v1.data.entries.find((e) => e.loreId === lore.data.id)).toMatchObject({ explicit: 1, alias: 1, total: 2, chapters: 1 });
    // editing the alias through the command layer: fresh again after the job, count follows
    const edit = await t.call('lore:update', { id: lore.data.id, expectedRevision: lore.data.revision, patch: { aliases: ['Lamp Post'] } });
    expect(edit.ok).toBe(true);
    await t.store.mentions.whenIdle(); // (stale-at-once is asserted synchronously in tests/integration/mention-index.test.ts)
    const v2 = await t.call<{ state: string; entries: { loreId: string; explicit: number; alias: number }[] }>('analytics:loreMentions', { projectId });
    expect(v2.ok && v2.data.state).toBe('fresh');
    expect(v2.ok && v2.data.entries.find((e) => e.loreId === lore.data.id)).toMatchObject({ explicit: 1, alias: 1 });
    const list = await t.call<{ total: number; mentions: { kind: string; matchedText: string; anchor: { blockId: string } }[] }>('analytics:loreMentionList', { projectId, loreId: lore.data.id });
    expect(list.ok && list.data.mentions.map((m) => [m.kind, m.matchedText, m.anchor.blockId])).toEqual([['explicit', 'Mira', 'p1'], ['alias', 'Lamp Post', 'p1']]);
    // a rebuild started through the command ends fresh
    t.store.db.exec('DELETE FROM document_mention_state');
    expect((await t.call<{ state: string }>('analytics:loreMentions', { projectId })).ok).toBe(true);
    expect(await t.call('analytics:rebuildMentions', { projectId })).toEqual({ ok: true, data: { projectId, status: 'started' } });
    await t.store.mentions.whenIdle();
    const after = await t.call<{ state: string }>('analytics:loreMentions', { projectId });
    expect(after.ok && after.data.state).toBe('fresh');
  });
});

describe('analytics:mentionEvidence (NF-02 task 18)', () => {
  it('validates the payload at the boundary and refuses an unknown project', async () => {
    const t = setup(() => []);
    const projectId = randomUUID();
    const bad: unknown[] = [undefined, {}, { projectId }, { projectId: 'x', loreId: 'a' }, { projectId, loreId: '../x' }, { projectId, mentionIds: [] }, { projectId, mentionIds: 'a' }, { projectId, mentionIds: ['a b'] },
      { projectId, mentionIds: ['a'], loreId: 'a' }, { projectId, loreId: 'a', kind: 'everything' }, { projectId, loreId: 'a', scope: { kind: 'act', id: 'x' } }, { projectId, loreId: 'a', limit: 201 }, { projectId, loreId: 'a', limit: 0 }, { projectId, loreId: 'a', offset: -1 }];
    for (const b of bad) expect(code(await t.call('analytics:mentionEvidence', b)), JSON.stringify(b)).toBe('VALIDATION');
    expect(code(await t.call('analytics:mentionEvidence', { projectId, loreId: 'a' }))).toBe('NOT_FOUND');
    expect(code(await t.call('analytics:mentionEvidence', { projectId, mentionIds: ['m2:e:x'] }))).toBe('NOT_FOUND');
  });

  it('returns the evidence behind a saved mention with a passage target, and an unknown id is listed as unknown', async () => {
    const t = setup(() => []);
    const created = await t.call<{ project: { id: string }; firstDocumentId: string }>('project:create', { title: 'Evidence' });
    if (!created.ok) throw new Error('create failed');
    const projectId = created.data.project.id;
    const lore = await t.call<{ id: string }>('lore:create', { projectId, type: 'character', title: 'Mira Vale', aliases: [] });
    if (!lore.ok) throw new Error('lore failed');
    const saved = await t.call('document:save', {
      id: created.data.firstDocumentId, expectedRevision: 1,
      editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'p1' }, content: [{ type: 'text', text: 'Hello ' }, { type: 'loreMention', attrs: { loreId: lore.data.id, text: 'Mira' } }, { type: 'text', text: '!' }] }] }
    });
    expect(saved.ok).toBe(true);
    await t.store.mentions.whenIdle();
    const r = await t.call<{ total: number; items: { mentionId: string; resolution: { state: string }; target: { kind: string; blockId: string; start: number; end: number; route: string } }[] }>('analytics:mentionEvidence', { projectId, loreId: lore.data.id, kind: 'explicit', limit: 10 });
    expect(r.ok && r.data.total).toBe(1);
    expect(r.ok && r.data.items[0]).toMatchObject({ resolution: { state: 'ok' }, target: { kind: 'passage', blockId: 'p1', start: 6, end: 10, route: `/writing/${projectId}/manuscript` } });
    const byId = await t.call<{ items: unknown[]; unknownIds: string[] }>('analytics:mentionEvidence', { projectId, mentionIds: [r.ok ? r.data.items[0]!.mentionId : '', 'm2:e:nothing'] });
    expect(byId.ok && byId.data.items).toHaveLength(1);
    expect(byId.ok && byId.data.unknownIds).toEqual(['m2:e:nothing']);
  });
});