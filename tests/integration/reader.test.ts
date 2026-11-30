import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpubLocator, LibraryEntry } from '@nocturne/domain';
import { EpubService, ImportService, buildPdf } from '@nocturne/documents';
import { MIGRATIONS, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, tempDir } from './helpers';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/epub/the-lantern-orchard.epub');

const opened: Store[] = [];
function open(dir: string): Store {
  const s = openStore(dir);
  opened.push(s);
  return s;
}
afterEach(() => {
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } }
  cleanupTempDirs();
});

async function setup(): Promise<{ dir: string; store: Store; entry: LibraryEntry; locator: (over?: Partial<EpubLocator>) => EpubLocator }> {
  const dir = join(tempDir(), 'data');
  const store = open(dir);
  const svc = new ImportService(store);
  svc.start([FIXTURE]);
  await svc.whenIdle();
  const entry = store.library.list({ kind: 'imported' })[0]!;
  const source = entry.source!;
  const locator = (over: Partial<EpubLocator> = {}): EpubLocator => ({
    v: 1, kind: 'epub', sourceId: source.id, sourceRevision: 1, spineIndex: 1, spineId: 'ch01', anchor: 12, offset: 30, progression: 0.25, quote: 'The first night', ...over
  });
  return { dir, store, entry, locator };
}
const count = (s: Store, table: string): number => (s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('migration 4 (reader state and bookmarks)', () => {
  it('upgrades a version 3 database in place, keeps the library and takes a safety copy first', async () => {
    const { dir, store, entry } = await setup();
    store.db.exec('DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; DROP TABLE source_grants; DROP TABLE assistant_profiles; DROP TABLE connections; DROP TABLE conversion_reports; DROP TABLE bookmarks; DROP TABLE reader_state; PRAGMA user_version = 3');
    store.close();
    const upgraded = open(dir);
    expect(upgraded.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(upgraded.library.getEntry(entry.id).title).toBe('The Lantern Orchard');
    expect(upgraded.reader.getState(entry.id)).toBeNull();
    expect(readdirSync(join(dir, 'backups')).some((f) => f.startsWith('pre-migration-v3-'))).toBe(true);
  });
});

describe('reading position (L08)', () => {
  it('survives a restart with the exact logical location, mode and progress', async () => {
    const { dir, store, entry, locator } = await setup();
    expect(entry.readingStatus).toBe('unread');
    const saved = store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'paged', progress: 0.3 });
    expect(saved).toMatchObject({ mode: 'paged', progress: 0.3, readingStatus: 'reading', locator: locator() });
    store.close();
    const again = open(dir);
    expect(again.reader.getState(entry.id)).toEqual(saved);
    expect(again.library.getEntry(entry.id).readingStatus).toBe('reading');
  });

  it('a mode change without a location keeps the stored place and progress', async () => {
    const { store, entry, locator } = await setup();
    store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator({ anchor: 99, offset: 5 }), mode: 'scroll', progress: 0.6 });
    const s = store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: null, mode: 'paged', progress: 0 });
    expect(s.mode).toBe('paged');
    expect(s.locator).toMatchObject({ anchor: 99, offset: 5 });
    expect(s.progress).toBe(0.6);
  });

  it('keeps "finished" independent of position and view mode', async () => {
    const { store, entry, locator } = await setup();
    store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.9 });
    store.reader.setReadingStatus(entry.id, 'finished');
    const s = store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator({ spineIndex: 0, spineId: 'cover', anchor: null, offset: 0, progression: 0 }), mode: 'paged', progress: 0 });
    expect(s.readingStatus).toBe('finished');
    expect(store.reader.setReadingStatus(entry.id, 'unread')?.readingStatus).toBe('unread');
    await expectAppError(() => store.reader.setReadingStatus(entry.id, 'abandoned'), 'VALIDATION');
  });

  it('rejects invalid input and a location made for another copy, and leaves the stored state untouched', async () => {
    const { store, entry, locator } = await setup();
    const good = store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.1 });
    const src = entry.source!.id;
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: { ...locator(), kind: 'pdf' }, mode: 'scroll', progress: 0.2 }), 'VALIDATION');
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: locator(), mode: 'sideways', progress: 0.2 }), 'VALIDATION');
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: locator(), mode: 'scroll', progress: 2 }), 'VALIDATION');
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: src, locator: locator({ sourceRevision: 2 }), mode: 'scroll', progress: 0.2 }), 'CONFLICT');
    await expectAppError(() => store.reader.saveState(entry.id, { sourceId: '22222222-2222-4222-8222-222222222222', locator: null, mode: 'scroll', progress: 0.2 }), 'CONFLICT');
    await expectAppError(() => store.reader.saveState('33333333-3333-4333-8333-333333333333', { sourceId: src, locator: locator(), mode: 'scroll', progress: 0.2 }), 'NOT_FOUND');
    expect(store.reader.getState(entry.id)).toEqual(good);
  });

  it('is atomic: a failure while saving leaves neither a new position nor a status change', async () => {
    const { store, entry, locator } = await setup();
    store.db.exec(`CREATE TRIGGER fail_state BEFORE INSERT ON reader_state BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
    expect(() => store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.5 })).toThrow();
    expect(store.reader.getState(entry.id)).toBeNull();
    expect(store.library.getEntry(entry.id).readingStatus).toBe('unread');
    store.db.exec('DROP TRIGGER fail_state');
    expect(store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.5 }).readingStatus).toBe('reading');
  });

  it('treats a stored location that no longer validates as "no saved place" instead of crashing', async () => {
    const { store, entry, locator } = await setup();
    store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.5 });
    store.db.prepare('UPDATE reader_state SET locator_json = ? WHERE library_item_id = ?').run('{"kind":"epub","v":1,"spineIndex":"x"}', entry.id);
    expect(store.reader.getState(entry.id)).toMatchObject({ locator: null, mode: 'scroll', progress: 0.5 });
  });

  it('only imported, live items have reader state', async () => {
    const { store, entry } = await setup();
    const p = store.projects.create({ title: 'Mine' });
    const authored = store.library.list({ kind: 'authored' })[0]!;
    expect(authored.projectId).toBe(p.project.id);
    await expectAppError(() => store.reader.source(authored.id), 'NOT_FOUND');
    store.library.remove(entry.id, 'catalog');
    await expectAppError(() => store.reader.source(entry.id), 'NOT_FOUND');
    expect(store.library.restore(entry.id).id).toBe(entry.id);
    expect(store.reader.source(entry.id).format).toBe('epub');
  });
});

describe('bookmarks (L09)', () => {
  it('creates, lists in book order, renames, removes (recoverably) and restores, across restarts', async () => {
    const { dir, store, entry, locator } = await setup();
    const late = store.reader.addBookmark(entry.id, { label: '  Late   scene ', locator: locator({ spineIndex: 3, spineId: 'ch03', anchor: 40 }), progress: 0.7 });
    const early = store.reader.addBookmark(entry.id, { locator: locator(), progress: 0.2 });
    expect(late.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(late.id).not.toBe(early.id);
    expect(late.label).toBe('Late scene');
    expect(early.label).toBe('');
    expect(store.reader.listBookmarks(entry.id).map((b) => b.id)).toEqual([early.id, late.id]);
    expect(store.reader.renameBookmark(early.id, 'The first night').label).toBe('The first night');

    store.reader.removeBookmark(late.id);
    expect(store.reader.listBookmarks(entry.id).map((b) => b.id)).toEqual([early.id]);
    await expectAppError(() => store.reader.removeBookmark(late.id), 'NOT_FOUND');
    store.close();

    const again = open(dir);
    expect(again.reader.listBookmarks(entry.id)).toMatchObject([{ id: early.id, label: 'The first night', locator: locator() }]);
    expect(again.reader.restoreBookmark(late.id).label).toBe('Late scene');
    expect(again.reader.listBookmarks(entry.id).map((b) => b.id)).toEqual([early.id, late.id]);
    await expectAppError(() => again.reader.restoreBookmark(late.id), 'NOT_FOUND');
  });

  it('validates labels and locations, and a failed write leaves nothing behind', async () => {
    const { store, entry, locator } = await setup();
    await expectAppError(() => store.reader.addBookmark(entry.id, { label: 'x'.repeat(201), locator: locator(), progress: 0 }), 'VALIDATION');
    await expectAppError(() => store.reader.addBookmark(entry.id, { label: 5, locator: locator(), progress: 0 }), 'VALIDATION');
    await expectAppError(() => store.reader.addBookmark(entry.id, { locator: { ...locator(), spineIndex: -1 }, progress: 0 }), 'VALIDATION');
    await expectAppError(() => store.reader.addBookmark(entry.id, { locator: locator({ sourceRevision: 7 }), progress: 0 }), 'CONFLICT');
    store.db.exec(`CREATE TRIGGER fail_bm BEFORE INSERT ON bookmarks BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
    expect(() => store.reader.addBookmark(entry.id, { locator: locator(), progress: 0.1 })).toThrow();
    store.db.exec('DROP TRIGGER fail_bm');
    expect(count(store, 'bookmarks')).toBe(0);
    expect(store.reader.addBookmark(entry.id, { locator: locator(), progress: 0.1 }).locator).toEqual(locator());
  });

  it('skips a bookmark whose stored location is unreadable instead of failing the list', async () => {
    const { store, entry, locator } = await setup();
    const ok = store.reader.addBookmark(entry.id, { locator: locator(), progress: 0.1 });
    const bad = store.reader.addBookmark(entry.id, { locator: locator({ anchor: 3 }), progress: 0.2 });
    store.db.prepare('UPDATE bookmarks SET locator_json = ? WHERE id = ?').run('not json', bad.id);
    expect(store.reader.listBookmarks(entry.id).map((b) => b.id)).toEqual([ok.id]);
  });

  it('are removed together with a permanently deleted book, and with nothing else', async () => {
    const { store, entry, locator } = await setup();
    store.reader.saveState(entry.id, { sourceId: entry.source!.id, locator: locator(), mode: 'scroll', progress: 0.1 });
    store.reader.addBookmark(entry.id, { locator: locator(), progress: 0.1 });
    // A second book keeps its own state and bookmarks.
    const other = join(tempDir(), 'other.pdf');
    writeFileSync(other, buildPdf({ title: 'Other', pages: 2 }));
    const svc = new ImportService(store);
    svc.start([other]);
    await svc.whenIdle();
    expect(store.library.list({ kind: 'imported' })).toHaveLength(2);
    store.library.remove(entry.id, 'catalog');
    store.library.purge(entry.id, true);
    expect(count(store, 'reader_state')).toBe(0);
    expect(count(store, 'bookmarks')).toBe(0);
    expect(store.library.list({ kind: 'imported' })).toHaveLength(1);
  });
});

describe('reading settings', () => {
  it('persist reader preferences across a restart and refuse invalid ones', async () => {
    const { dir, store } = await setup();
    const prefs = { fontFamily: 'sans', fontSize: 24, lineHeight: 2, width: 'wide', theme: 'sepia' } as const;
    store.settings.set('reader.prefs', prefs);
    expect(() => store.settings.set('reader.prefs', { ...prefs, fontSize: 100 })).toThrow();
    store.close();
    expect(open(dir).settings.get('reader.prefs')).toEqual(prefs);
  });
});

describe('reading an imported EPUB end to end', () => {
  it('opens the preserved original (not the source file), shows its sections, and the original stays byte-identical', async () => {
    const { store, entry } = await setup();
    const src = store.reader.source(entry.id);
    const abs = store.files.resolve(src.managedPath);
    const ref = { itemId: entry.id, sourceId: src.sourceId, sourceRevision: src.sourceRevision, title: src.title, author: src.author };
    const svc = new EpubService();
    const info = svc.openBook(abs, ref);
    expect(info.title).toBe('The Lantern Orchard');
    expect(info.spine.map((s) => s.title)).toEqual(['Cover', 'Chapter One: The Gate Beneath the Trees', 'Chapter Two: Counting Lanterns', 'Chapter Three: The Lamp Rule', 'Epilogue: What the Keeper Kept']);
    const ch = svc.chapter(abs, ref, 3);
    expect(ch.html).toContain('The Lamp Rule');
    expect(ch.problem).toBeNull();
    // Reading never changes the stored original.
    expect(store.reader.source(entry.id).sourceRevision).toBe(src.sourceRevision);
    const before = readdirSync(dirname(abs)).sort();
    svc.chapter(abs, ref, 1);
    expect(readdirSync(dirname(abs)).sort()).toEqual(before);
    // If the managed file disappears the error is actionable and typed, not a crash.
    rmSync(abs);
    let err: unknown;
    try { new EpubService().openBook(abs, { ...ref, sourceId: 'gone' }); } catch (e) { err = e; }
    expect(err).toMatchObject({ code: 'NOT_FOUND' });
    expect((err as Error).message).toMatch(/import it again/);
  });
});
