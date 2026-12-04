import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, pdfTextNotices, resolvePdfLocator, textCoverage, type LibraryEntry, type PdfLocator } from '@nocturne/domain';
import { ImportService, PdfAssets, PdfRunner, manyPagePdf, type PdfSourceRef } from '@nocturne/documents';
import { openStore, type Store } from '@nocturne/storage';
import { TEST_PDF_WORKER_FILE } from '../support/build-find-worker';
import { cleanupTempDirs, expectAppError, tempDir } from './helpers';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/pdf');
const PDFJS = join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/pdfjs-dist');
const assets = new PdfAssets(PDFJS);
const ITEM = '11111111-1111-4111-8111-111111111111';
const ref = (over: Partial<PdfSourceRef> = {}): PdfSourceRef => ({ itemId: ITEM, sourceId: '22222222-2222-4222-8222-222222222222', sourceRevision: 1, title: 'Catalog title', author: 'Catalog author', ...over });
const fixture = (name: string): string => join(FIX, name);

const runners: PdfRunner[] = [];
const runner = (limits: ConstructorParameters<typeof PdfRunner>[2] = {}, worker = TEST_PDF_WORKER_FILE): PdfRunner => {
  const r = new PdfRunner(worker, assets.dirs(), limits);
  runners.push(r);
  return r;
};
const opened: Store[] = [];
afterEach(() => {
  for (const r of runners.splice(0)) r.dispose();
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } }
  cleanupTempDirs();
});
const waitFor = async (cond: () => boolean, ms = 4000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return cond();
};

describe('PDF analysis: known page counts, outline and text layers (L05)', () => {
  it('reads a text PDF: 6 pages of 612 x 792 points, an outline two levels deep, text on every page', async () => {
    const info = await runner().analyze(fixture('lantern-almanac-text.pdf'), ref());
    expect(info.pageCount).toBe(6);
    expect(info.sizes).toHaveLength(6);
    expect(info.sizes.every((s) => Math.round(s.w) === 612 && Math.round(s.h) === 792)).toBe(true);
    expect(info.title).toBe('The Lantern Almanac');
    expect(info.textMap).toBe('TTTTTT');
    expect(info.analysis).toBe('complete');
    expect(info.outline.map((o) => [o.title, o.level, o.pageIndex])).toEqual([
      ['Cover', 0, 0], ['Chapter One', 0, 1], ['The Clock Gate', 1, 1], ['The Slope of the Street', 1, 2],
      ['Chapter Two', 0, 3], ['The Harbour Lights', 1, 3], ['Mending Day', 1, 4], ['Afterword', 0, 5]
    ]);
    expect(pdfTextNotices(info.textMap)).toEqual([]);
  });

  it('detects a scanned PDF and explains selected-region OCR without claiming a text layer', async () => {
    const info = await runner().analyze(fixture('lantern-almanac-scanned.pdf'), ref());
    expect(info.pageCount).toBe(3);
    expect(info.textMap).toBe('NNN');
    expect(info.outline).toEqual([]);
    expect(textCoverage(info.textMap).kind).toBe('scanned');
    const [n] = pdfTextNotices(info.textMap);
    expect(n).toMatch(/None of this document's 3 pages has a text layer/);
    expect(n).toMatch(/Select region.*local English OCR/);
    expect(n).toMatch(/does not add a searchable text layer/);
  });

  it('reports which pages of a mixed PDF have no text', async () => {
    const info = await runner().analyze(fixture('lantern-almanac-mixed.pdf'), ref());
    expect(info.pageCount).toBe(5);
    expect(info.textMap).toBe('TTNTN');
    expect(textCoverage(info.textMap)).toMatchObject({ kind: 'mixed', withText: 3, withoutText: [2, 4] });
    expect(pdfTextNotices(info.textMap)[0]).toMatch(/2 of 5 pages have no text layer \(pages 3, 5\)/);
  });

  it('falls back to catalog metadata when the file has none, and caches a finished analysis per stored revision', async () => {
    const r = runner();
    const a = await r.analyze(fixture('lantern-almanac-text.pdf'), ref());
    const again = await r.analyze(fixture('lantern-almanac-text.pdf'), ref());
    expect(again).toBe(a); // same revision: served from memory, no second worker
    const other = await r.analyze(fixture('lantern-almanac-text.pdf'), ref({ sourceRevision: 2 }));
    expect(other).not.toBe(a);
    expect(other.sourceRevision).toBe(2);
  });
});

describe('malformed, hostile and missing PDFs fail with typed errors', () => {
  const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'resolved'; } catch (e) { return e instanceof AppError ? e.code : `non-AppError ${String(e)}`; } };

  it('a file that only starts like a PDF is a PARSE error', async () => {
    expect(await code(runner().analyze(fixture('not-a-pdf.pdf'), ref()))).toBe('PARSE');
  });
  it('an encrypted file is refused with a typed error, never opened', async () => {
    const c = await code(runner().analyze(fixture('encrypted-marker.pdf'), ref()));
    expect(['PARSE', 'UNSUPPORTED_FORMAT']).toContain(c);
  });
  it('a truncated file either fails with a typed error or opens with what can be read, and never crashes the worker', async () => {
    const r = runner();
    const outcome = await r.analyze(fixture('truncated.pdf'), ref()).then((i) => i.pageCount, (e: unknown) => (e instanceof AppError ? e.code : 'crash'));
    expect(typeof outcome === 'number' ? outcome <= 6 : ['PARSE', 'UNSUPPORTED_FORMAT'].includes(outcome)).toBe(true);
  });
  it('a missing stored file is NOT_FOUND, and a non-PDF is rejected before PDF.js sees it', async () => {
    expect(await code(runner().analyze(join(tempDir(), 'gone.pdf'), ref()))).toBe('NOT_FOUND');
    const f = join(tempDir(), 'text.pdf');
    writeFileSync(f, 'just some text, not a PDF');
    expect(await code(runner().analyze(f, ref()))).toBe('PARSE');
  });
  it('rejects an invalid item id and an invalid query before starting a worker', async () => {
    const r = runner();
    await expect(r.analyze(fixture('lantern-almanac-text.pdf'), ref({ itemId: '../x' }))).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(() => r.find(fixture('lantern-almanac-text.pdf'), ref(), 'a')).toThrow(/between 2 and 100/);
    expect(r.liveWorkers).toBe(0);
  });
});

describe('PDF search', () => {
  it('finds a word on the one page that has it, with its page index and surrounding words', async () => {
    const res = await runner().find(fixture('lantern-almanac-text.pdf'), ref(), 'Constellation');
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({ pageIndex: 2, index: 0, match: 'constellation' });
    expect(res.hits[0]!.before.length + res.hits[0]!.after.length).toBeGreaterThan(5);
    expect(res).toMatchObject({ sourceId: ref().sourceId, sourceRevision: 1, truncated: false, skipped: 0, pagesWithoutText: 0 });
  });

  it('finds the same word on several pages, ignoring case', async () => {
    const res = await runner().find(fixture('lantern-almanac-text.pdf'), ref(), 'LANTERN');
    expect(new Set(res.hits.map((h) => h.pageIndex))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
  });

  it('scanned pages cannot be searched and are counted, not guessed at', async () => {
    const scanned = await runner().find(fixture('lantern-almanac-scanned.pdf'), ref(), 'lantern');
    expect(scanned).toMatchObject({ hits: [], pagesWithoutText: 3, skipped: 0 });
    const mixed = await runner().find(fixture('lantern-almanac-mixed.pdf'), ref(), 'lantern');
    expect(mixed.pagesWithoutText).toBe(2);
    expect([...new Set(mixed.hits.map((h) => h.pageIndex))]).toEqual([0, 1, 3]);
  });

  it('stops at the hit limit and says the list is a prefix', async () => {
    const res = await runner({ maxHits: 3 }).find(fixture('lantern-almanac-text.pdf'), ref(), 'lantern');
    expect(res.hits).toHaveLength(3);
    expect(res.truncated).toBe(true);
  });
});

describe('cancellation, supersession, limits and responsiveness', () => {
  const big = (): string => {
    const f = join(tempDir(), 'long.pdf');
    writeFileSync(f, manyPagePdf(400));
    return f;
  };

  it('cancel() rejects with CANCELLED at once and leaves no worker thread behind', async () => {
    const r = runner();
    const p = r.find(big(), ref(), 'lantern');
    const settled = p.then(() => 'resolved', (e: AppError) => e.code);
    r.cancel('find');
    expect(await settled).toBe('CANCELLED');
    expect(await waitFor(() => r.liveWorkers === 0)).toBe(true);
    expect(r.busy('find')).toBe(false);
  });

  it('a newer search supersedes the running one; only the newer one completes', async () => {
    const r = runner({ maxHits: 10_000 });
    const file = big();
    const first = r.find(file, ref(), 'lantern').then(() => 'resolved', (e: AppError) => `${e.code}:${String(e.details.reason)}`);
    const second = await r.find(file, ref(), 'marker');
    expect(await first).toBe('CANCELLED:superseded');
    expect(second.hits.length).toBeGreaterThanOrEqual(400);
    expect(await waitFor(() => r.liveWorkers === 0)).toBe(true);
  });

  it('a search that runs out of total time fails with TIMEOUT, not a partial answer', async () => {
    const r = runner({ totalMs: 1 });
    await expect(r.find(big(), ref(), 'lantern')).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(await waitFor(() => r.liveWorkers === 0)).toBe(true);
  });

  it('a worker that cannot start or dies fails with WORKER_FAILED', async () => {
    const r = runner({}, join(tempDir(), 'no-such-worker.cjs'));
    await expect(r.find(fixture('lantern-almanac-text.pdf'), ref(), 'lantern')).rejects.toMatchObject({ code: 'WORKER_FAILED' });
    await expect(r.analyze(fixture('lantern-almanac-text.pdf'), ref())).rejects.toMatchObject({ code: 'WORKER_FAILED' });
  });

  it('the main thread stays responsive while a long search runs (no event-loop stall over 250 ms)', async () => {
    const r = runner({ maxHits: 10_000 });
    let last = Date.now(), worst = 0;
    const timer = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last); last = now; }, 20);
    try {
      const res = await r.find(big(), ref(), 'lantern');
      expect(res.hits.length).toBeGreaterThan(400);
    } finally { clearInterval(timer); }
    expect(worst).toBeLessThan(250);
  });

  it('an analysis can be cancelled too', async () => {
    const r = runner();
    const p = r.analyze(big(), ref()).then(() => 'resolved', (e: AppError) => e.code);
    r.cancel('analyze');
    expect(await p).toBe('CANCELLED');
    expect(await waitFor(() => r.liveWorkers === 0)).toBe(true);
  });
});

describe('a busy main thread does not cause a false "took too long to open" (Task 14)', () => {
  // Task 8 smoke p1 once failed with "This PDF took too long to open" for a 6-page PDF whose first open measures 160 to 360 ms.
  // Hypothesis tested here: a supervising thread blocked for longer than pageMs lets the stall timer win against the worker's
  // already-delivered first message. These tests PASSED on the unchanged runner, so that hypothesis is NOT confirmed (at least
  // under plain Node). They stay as guards; the cause of the smoke failure is still unknown (docs/VALIDATION_LOG.md, Task 14).
  const blockMainThread = (ms: number): void => { const end = Date.now() + ms; while (Date.now() < end) { /* busy */ } };
  it('analysis still succeeds when the supervising thread was blocked longer than the page limit', async () => {
    const r = runner({ pageMs: 400 });
    const p = r.analyze(fixture('lantern-almanac-text.pdf'), ref());
    await new Promise((res) => setTimeout(res, 20)); // the worker is starting
    blockMainThread(2500);
    const info = await p;
    expect(info.pageCount).toBe(6);
  });
  it('a really silent worker is still stopped with TIMEOUT', async () => {
    const silent = join(tempDir(), 'silent-worker.mjs');
    writeFileSync(silent, 'setInterval(() => {}, 1000);\n');
    await expect(runner({ pageMs: 300, totalMs: 3000 }, silent).analyze(fixture('lantern-almanac-text.pdf'), ref())).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});

describe('support files are served only by name from the pdfjs-dist package', () => {
  it('reads a real standard font, CMap and wasm decoder', () => {
    expect(assets.read('standardFontDataUrl', 'FoxitSerif.pfb').byteLength).toBeGreaterThan(1000);
    expect(assets.read('cMapUrl', 'UniJIS-UTF16-H.bcmap').byteLength).toBeGreaterThan(100);
    expect(assets.read('wasmUrl', 'openjpeg.wasm').byteLength).toBeGreaterThan(1000);
  });
  it('refuses traversal, absolute paths, wrong kinds and unknown names', () => {
    for (const name of ['../package.json', '..\\package.json', '/etc/passwd', 'C:\\Windows\\win.ini', 'package.json', '', '.hidden', 'a'.repeat(200)]) {
      expect(() => assets.read('standardFontDataUrl', name), name).toThrow(AppError);
    }
    expect(() => assets.read('somethingElse', 'FoxitSerif.pfb')).toThrow(/Invalid asset kind/);
    expect(() => assets.read('cMapUrl', 42)).toThrow(AppError);
  });
});

describe('PDF reading position, bookmarks and stale handling survive a restart (L08, L09)', () => {
  async function setup(file = 'lantern-almanac-text.pdf'): Promise<{ dir: string; store: Store; entry: LibraryEntry; loc: (over?: Partial<PdfLocator>) => PdfLocator }> {
    const dir = join(tempDir(), 'data');
    const store = openStore(dir);
    opened.push(store);
    const svc = new ImportService(store);
    svc.start([fixture(file)]);
    await svc.whenIdle();
    const entry = store.library.list({ kind: 'imported' })[0]!;
    const loc = (over: Partial<PdfLocator> = {}): PdfLocator => ({ v: 1, kind: 'pdf', sourceId: entry.source!.id, sourceRevision: 1, pageIndex: 3, pageCount: 6, offset: 0.4, quote: 'Harbour lights are counted at dusk.', ...over });
    return { dir, store, entry, loc };
  }

  it('imports the fixture as a PDF and restores page, offset, mode and bookmarks after reopening the database', async () => {
    const { dir, store, entry, loc } = await setup();
    expect(entry.format).toBe('pdf');
    const saved = store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: loc(), mode: 'paged', progress: 0.57 });
    const mark = store.reader.addBookmark(entry.id, { label: 'Harbour', locator: loc({ pageIndex: 3, offset: 0 }), progress: 0.5 });
    store.close();
    const again = openStore(dir);
    opened.push(again);
    expect(again.reader.getState(entry.id)).toEqual(saved);
    expect(again.reader.getState(entry.id)).toMatchObject({ mode: 'paged', readingStatus: 'reading', locator: { kind: 'pdf', pageIndex: 3, pageCount: 6, offset: 0.4 } });
    expect(again.reader.listBookmarks(entry.id).map((b) => [b.id, b.label, b.locator.kind])).toEqual([[mark.id, 'Harbour', 'pdf']]);
  });

  it('rejects a locator that is malformed or names a page outside its own page count', async () => {
    const { store, entry, loc } = await setup();
    const src = entry.source!.id;
    for (const bad of [loc({ pageIndex: 6 }), loc({ pageIndex: -1 }), loc({ offset: 1.5 }), loc({ pageCount: 0 }), loc({ pageIndex: 1.5 }), { ...loc(), kind: 'djvu' }]) {
      await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: bad, mode: 'scroll', progress: 0.1 }), 'VALIDATION');
    }
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: loc({ sourceRevision: 2 }), mode: 'scroll', progress: 0.1 }), 'CONFLICT');
    expect(store.reader.getState(entry.id)).toBeNull();
  });

  it('a stored location is validated against the document as it is now: stale reasons and the nearest page, never an invented spot', async () => {
    const { loc } = await setup();
    const now = { sourceId: loc().sourceId, sourceRevision: 1, pageCount: 6 };
    expect(resolvePdfLocator(loc(), now)).toEqual({ status: 'ok', pageIndex: 3, offset: 0.4 });
    expect(resolvePdfLocator(loc(), { ...now, sourceRevision: 2 })).toMatchObject({ status: 'stale', pageIndex: 3, reason: expect.stringMatching(/changed after this place was saved/) });
    expect(resolvePdfLocator(loc({ pageIndex: 5, pageCount: 9 }), { ...now, pageCount: 4 })).toMatchObject({ status: 'stale', pageIndex: 3, reason: expect.stringMatching(/no longer in the document/) });
    expect(resolvePdfLocator(loc({ pageCount: 9 }), now)).toMatchObject({ status: 'stale', pageIndex: 3, reason: expect.stringMatching(/page count changed from 9 to 6/) });
    expect(resolvePdfLocator(loc(), { ...now, sourceId: '33333333-3333-4333-8333-333333333333' })).toMatchObject({ status: 'stale', pageIndex: 0 });
  });

  it('the stored original is the unchanged file and a scanned original imports as a PDF too', async () => {
    const { store, entry } = await setup();
    const abs = store.files.resolve(store.reader.source(entry.id).managedPath);
    expect(readFileSync(abs).equals(readFileSync(fixture('lantern-almanac-text.pdf')))).toBe(true);
    const s = await setup('lantern-almanac-scanned.pdf');
    expect(s.entry.format).toBe('pdf');
  });
});
