import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommandName, ImportJob, LibraryEntry, Result } from '@nocturne/domain';
import { DocxService, EpubSearchRunner, EpubService, ExportService, ImportService, PdfAssets, PdfRunner, buildEpub } from '@nocturne/documents';
import { fileURLToPath } from 'node:url';
/** The real worker bundle, built by the vitest global setup (tests/support/build-find-worker.ts). */
const TEST_WORKER_FILE = fileURLToPath(new URL('../../../../node_modules/.cache/nocturne-test/epub-find-worker.cjs', import.meta.url));
const TEST_PDF_WORKER_FILE = fileURLToPath(new URL('../../../../node_modules/.cache/nocturne-test/pdf-worker.cjs', import.meta.url));
const PDFJS_DIR = fileURLToPath(new URL('../../../../node_modules/pdfjs-dist', import.meta.url));
const pdfAssets = new PdfAssets(PDFJS_DIR);
import { loadExportManuscript, openStore, type Store } from '@nocturne/storage';
import { createCommands, dispatch } from './commands';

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
  const commands = createCommands({
    store, imports, epub: new EpubService(), docx: new DocxService(), exports: new ExportService({ load: (id) => loadExportManuscript(store.projects, store.documents, id) }), pickExportPath: async () => exportTo(), epubSearch: searcher, pdf: { runner: pdfRunner, assets: pdfAssets }, appInfo: () => ({ appVersion: 't', electron: '', chrome: '', node: '', platform: 'test' }),
    pickImportFiles: async () => picked()
  });
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const call = <T = unknown>(name: CommandName, payload?: unknown) => dispatch(commands, name, payload) as Promise<Result<T>>;
  return { root, store, imports, call };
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
