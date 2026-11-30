import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImportFailureKind, ImportJob } from '@nocturne/domain';
import { AppError } from '@nocturne/domain';
import { ImportService, buildDocx, buildEpub, buildPdf } from '@nocturne/documents';
import { MIGRATIONS, migrate, openDb, openStore, restoreBackup, type Store } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, tempDir } from './helpers';

const opened: Store[] = [];
/** Every store a test opens is closed afterwards; Windows cannot delete a directory with an open database. */
function open(dir: string): Store {
  const s = openStore(dir);
  opened.push(s);
  return s;
}
afterEach(() => {
  for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } }
  cleanupTempDirs();
});

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

function setup(opts: ConstructorParameters<typeof ImportService>[1] = {}) {
  const dir = join(tempDir(), 'data');
  const store = open(dir);
  const svc = new ImportService(store, opts);
  const inbox = join(tempDir(), 'inbox');
  mkdirSync(inbox, { recursive: true });
  const sample = (name: string, bytes: Buffer | string): string => {
    const p = join(inbox, name);
    writeFileSync(p, bytes);
    return p;
  };
  const run = async (...paths: string[]): Promise<ImportJob[]> => {
    const started = svc.start(paths);
    await svc.whenIdle();
    return started.map((j) => svc.list().find((x) => x.id === j.id)!);
  };
  return { store, dir, svc, inbox, sample, run };
}
const filesUnder = (dir: string, sub: string): string[] => {
  const root = join(dir, sub);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name)) : out.push(join(d, e.name)));
  };
  if (existsSync(root)) walk(root);
  return out;
};
const counts = (s: Store) => ({
  items: (s.db.prepare("SELECT count(*) AS n FROM library_items WHERE kind='imported'").get() as { n: number }).n,
  sources: (s.db.prepare('SELECT count(*) AS n FROM source_files').get() as { n: number }).n
});
const failure = (j: ImportJob): ImportFailureKind | undefined => j.failure?.kind;

describe('migration 3 (library import, collections, removal)', () => {
  it('upgrades a version 2 database in place and keeps its data', () => {
    const dir = join(tempDir(), 'data');
    const first = open(dir);
    const p = first.projects.create({ title: 'Old book' });
    first.documents.create({ projectId: p.project.id, kind: 'scene', parentId: p.firstDocumentId, title: 'S', editorJson: doc('kept') });
    first.db.exec(`DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; DROP TABLE source_grants; DROP TABLE assistant_profiles; DROP TABLE connections; DROP TABLE conversion_reports; DROP TABLE bookmarks; DROP TABLE reader_state; DROP TABLE import_jobs; DROP TABLE collection_items; DROP TABLE collections;
      ALTER TABLE library_items DROP COLUMN last_opened_at; ALTER TABLE library_items DROP COLUMN removed_kind;
      ALTER TABLE source_files DROP COLUMN original_modified_at; ALTER TABLE source_files DROP COLUMN metadata_json; PRAGMA user_version = 2`);
    first.close();
    const upgraded = open(dir);
    expect(upgraded.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(upgraded.library.list().map((e) => e.title)).toEqual(['Old book']);
    expect(upgraded.collections.create('Shelf').name).toBe('Shelf');
    expect(readdirSync(join(dir, 'backups')).some((f) => f.startsWith('pre-migration-v2-'))).toBe(true);
    upgraded.close();
  });
  it('rolls back a failing version 3 migration and leaves version 2 untouched', async () => {
    const db = openDb(join(tempDir(), 'm.sqlite'));
    migrate(db, undefined, MIGRATIONS.slice(0, 2));
    const broken = { ...MIGRATIONS[2]!, sql: MIGRATIONS[2]!.sql + '\nCREATE TABLE collections (id TEXT);' };
    await expectAppError(() => migrate(db, undefined, [...MIGRATIONS.slice(0, 2), broken]), 'STORAGE');
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(2);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('collections','import_jobs','collection_items')").all()).toEqual([]);
    expect((db.prepare('PRAGMA table_info(library_items)').all() as { name: string }[]).some((c) => c.name === 'last_opened_at')).toBe(false);
    db.close();
  });
});

describe('import: managed original, metadata and durability (L02, L03)', () => {
  it('copies EPUB, PDF and DOCX byte-for-byte, keeps names, never touches the source and creates no project', async () => {
    const t = setup();
    const epub = buildEpub({ title: 'The Lantern Orchard', author: 'Mira Vale' });
    const pdf = buildPdf({ title: 'Orbit Almanac', author: 'Tomas Wren' });
    const docx = buildDocx({ title: 'Observatory Notes', author: 'Ines Marrow' });
    const paths = [t.sample('Lantern Orchard (final).epub', epub), t.sample('almanac.pdf', pdf), t.sample('notes.docx', docx)];
    const before = paths.map((p) => ({ hash: sha(readFileSync(p)), mtime: statSync(p).mtimeMs }));
    const projectsBefore = t.store.projects.list().length;

    const jobs = await t.run(...paths);
    expect(jobs.map((j) => j.state)).toEqual(['succeeded', 'succeeded', 'succeeded']);

    const items = t.store.library.list({ kind: 'imported', sort: 'title' });
    expect(items.map((i) => [i.title, i.author, i.format])).toEqual([
      ['Observatory Notes', 'Ines Marrow', 'docx'], ['Orbit Almanac', 'Tomas Wren', 'pdf'], ['The Lantern Orchard', 'Mira Vale', 'epub']
    ]);
    const orchard = items.find((i) => i.format === 'epub')!;
    expect(orchard.source).toMatchObject({ originalName: 'Lantern Orchard (final).epub', byteSize: epub.length, contentHash: sha(epub), mediaType: 'application/epub+zip' });
    expect(orchard.source!.originalModifiedAt).toMatch(/^\d{4}-/);
    expect(readFileSync(join(t.dir, orchard.source ? t.store.db.prepare('SELECT managed_path FROM source_files WHERE id = ?').get(orchard.source.id)!.managed_path as string : ''))).toEqual(epub);
    expect(orchard.source!.metadata.language).toBe('en');
    // The source files are exactly as they were; no editable project was created (L02).
    expect(paths.map((p) => ({ hash: sha(readFileSync(p)), mtime: statSync(p).mtimeMs }))).toEqual(before);
    expect(t.store.projects.list().length).toBe(projectsBefore);
    // Nothing is left in a temp state.
    expect(filesUnder(t.dir, 'originals').filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(filesUnder(t.dir, 'originals').length).toBe(3);
  });

  it('survives a restart with the catalog, the originals and the job journal intact', async () => {
    const t = setup();
    const epub = buildEpub();
    await t.run(t.sample('a.epub', epub));
    const id = t.store.library.list()[0]!.id;
    t.store.library.markOpened(id);
    t.store.close();
    const again = open(t.dir);
    const item = again.library.list()[0]!;
    expect(item.id).toBe(id);
    expect(item.lastOpenedAt).not.toBeNull();
    const managed = again.db.prepare('SELECT managed_path FROM source_files').get() as { managed_path: string };
    expect(readFileSync(join(t.dir, managed.managed_path))).toEqual(epub);
    expect(new ImportService(again).list().map((j) => j.state)).toEqual(['succeeded']);
    again.close();
  });

  it('cleans the source path from the journal after success (nothing to retry)', async () => {
    const t = setup();
    const [j] = await t.run(t.sample('a.epub', buildEpub()));
    expect(t.store.importJobs.get(j!.id)!.sourcePath).toBe('');
  });
});

describe('duplicates by content hash (L02)', () => {
  it('stops on a duplicate without writing anything, then opens the existing item or imports another copy', async () => {
    const t = setup();
    const bytes = buildEpub({ title: 'Twin' });
    const [first] = await t.run(t.sample('twin.epub', bytes));
    const [dup] = await t.run(t.sample('twin-renamed.epub', bytes));
    expect(dup!.state).toBe('duplicate');
    expect(dup!.duplicates).toEqual([{ itemId: first!.itemId, title: 'Twin', removed: false }]);
    expect(counts(t.store)).toEqual({ items: 1, sources: 1 });
    expect(filesUnder(t.dir, 'originals').length).toBe(1);

    t.svc.retry(dup!.id, { allowDuplicate: true });
    await t.svc.whenIdle();
    expect(t.svc.list().find((j) => j.id === dup!.id)!.state).toBe('succeeded');
    expect(counts(t.store)).toEqual({ items: 2, sources: 2 });
    const paths = (t.store.db.prepare('SELECT managed_path FROM source_files').all() as { managed_path: string }[]).map((r) => r.managed_path);
    expect(new Set(paths).size).toBe(2);
    expect(paths.every((p) => readFileSync(join(t.dir, p)).equals(bytes))).toBe(true);

    // Removing one copy's original must not damage the other copy.
    const second = t.store.library.list().find((i) => i.id !== first!.itemId)!;
    t.store.library.remove(second.id, 'original');
    const firstPath = (t.store.db.prepare('SELECT managed_path FROM source_files WHERE id = ?').get(t.store.library.getEntry(first!.itemId!).sourceId!) as { managed_path: string }).managed_path;
    expect(readFileSync(join(t.dir, firstPath))).toEqual(bytes);
  });

  it('reports a match against a removed item so it can be restored instead', async () => {
    const t = setup();
    const bytes = buildPdf({ title: 'Gone' });
    const [first] = await t.run(t.sample('g.pdf', bytes));
    t.store.library.remove(first!.itemId!, 'catalog');
    const [again] = await t.run(t.sample('g2.pdf', bytes));
    expect(again!.state).toBe('duplicate');
    expect(again!.duplicates[0]).toMatchObject({ itemId: first!.itemId, removed: true });
  });
});

describe('distinct failures and no usable-looking partial entry (L13)', () => {
  it('reports missing file, unsupported, encrypted, parse and unsafe failures, each with its own kind and an actionable message', async () => {
    const t = setup();
    const jobs = await t.run(
      join(t.inbox, 'does-not-exist.epub'),
      t.sample('notes.txt', 'just text'),
      t.sample('locked.pdf', buildPdf({ encrypted: true })),
      t.sample('cut.pdf', buildPdf({ truncated: true })),
      t.sample('drm.epub', buildEpub({ drm: true })),
      t.sample('zipslip.epub', buildEpub({ extra: [{ name: '../../evil.txt', data: 'x' }] })),
      t.sample('empty.pdf', Buffer.alloc(0))
    );
    expect(jobs.map(failure)).toEqual(['missing_file', 'unsupported_format', 'encrypted', 'parse_error', 'encrypted', 'unsafe_archive', 'parse_error']);
    expect(jobs.every((j) => j.state === 'failed' && j.failure!.message.length > 40)).toBe(true);
    expect(jobs[1]!.failure!.message).toMatch(/EPUB, PDF and DOCX/);
    expect(jobs[2]!.failure!.message).toMatch(/does not remove passwords or DRM/);
    // None of them left a catalog row, a stored file or a temp file.
    expect(counts(t.store)).toEqual({ items: 0, sources: 0 });
    expect(filesUnder(t.dir, 'originals')).toEqual([]);
  });

  it('rejects files over the size limit without storing them', async () => {
    const t = setup({ maxBytes: 1000 });
    const [j] = await t.run(t.sample('big.pdf', buildPdf({ pages: 40 })));
    expect(failure(j!)).toBe('too_large');
    expect(filesUnder(t.dir, 'originals')).toEqual([]);
  });

  it('turns a database failure into storage_failure, leaves nothing behind, and a retry yields exactly one item', async () => {
    const t = setup();
    t.store.db.exec("CREATE TRIGGER fail_src BEFORE INSERT ON source_files BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END");
    const [j] = await t.run(t.sample('a.epub', buildEpub()));
    expect(failure(j!)).toBe('storage_failure');
    expect(j!.failure!.message).toMatch(/Nothing was added/);
    expect(counts(t.store)).toEqual({ items: 0, sources: 0 });
    expect(filesUnder(t.dir, 'originals')).toEqual([]); // the already-renamed managed file was removed again
    t.store.db.exec('DROP TRIGGER fail_src');
    t.svc.retry(j!.id);
    await t.svc.whenIdle();
    expect(t.svc.list()[0]!.state).toBe('succeeded');
    expect(counts(t.store)).toEqual({ items: 1, sources: 1 });
    expect(filesUnder(t.dir, 'originals').length).toBe(1);
  });

  it('also cleans up when the failure happens right after the rename or after copying', async () => {
    for (const step of ['copied', 'inspected', 'renamed'] as const) {
      const t = setup();
      t.svc.hooks.atStage = (_id, s) => { if (s === step) throw new AppError('STORAGE', 'injected'); };
      const [j] = await t.run(t.sample('a.pdf', buildPdf()));
      expect(failure(j!)).toBe('storage_failure');
      expect(counts(t.store)).toEqual({ items: 0, sources: 0 });
      expect(filesUnder(t.dir, 'originals')).toEqual([]);
      t.svc.hooks.atStage = undefined;
      t.svc.retry(j!.id);
      await t.svc.whenIdle();
      expect(counts(t.store)).toEqual({ items: 1, sources: 1 });
    }
  });

  it('reports a source that disappears or becomes unreadable mid-way as missing_file, not as success', async () => {
    const t = setup({ chunkSize: 512 });
    const p = t.sample('a.pdf', buildPdf({ pages: 30 }));
    t.svc.hooks.beforeChunk = (_id, done) => { if (done >= 1024) throw new AppError('NOT_FOUND', 'gone', { kind: 'missing_file' }); };
    const [j] = await t.run(p);
    expect(failure(j!)).toBe('missing_file');
    expect(filesUnder(t.dir, 'originals')).toEqual([]);
  });
});

describe('cancellation and interrupted imports (L13)', () => {
  it('cancels mid-copy, removes the partial file, adds nothing, and can be retried', async () => {
    const t = setup({ chunkSize: 512 });
    const p = t.sample('big.pdf', buildPdf({ pages: 60 }));
    let cancelled = false;
    let progressSeen = 0;
    t.svc.hooks.beforeChunk = (id, done) => {
      progressSeen = Math.max(progressSeen, done);
      if (done >= 2048 && !cancelled) { cancelled = true; t.svc.cancel(id); }
    };
    const [j] = await t.run(p);
    expect(j!.state).toBe('cancelled');
    expect(progressSeen).toBeGreaterThanOrEqual(2048);
    expect(counts(t.store)).toEqual({ items: 0, sources: 0 });
    expect(filesUnder(t.dir, 'originals')).toEqual([]);
    t.svc.hooks.beforeChunk = undefined;
    t.svc.retry(j!.id);
    await t.svc.whenIdle();
    expect(t.svc.list()[0]!.state).toBe('succeeded');
    expect(counts(t.store)).toEqual({ items: 1, sources: 1 });
  });

  it('cancels a queued job before it starts', async () => {
    const t = setup();
    const a = t.sample('a.epub', buildEpub({ title: 'A' }));
    const b = t.sample('b.epub', buildEpub({ title: 'B' }));
    const [ja, jb] = t.svc.start([a, b]);
    t.svc.cancel(jb!.id);
    await t.svc.whenIdle();
    expect(t.svc.list().map((j) => j.state)).toEqual(['succeeded', 'cancelled']);
    expect(ja!.id).not.toBe(jb!.id);
    expect(counts(t.store)).toEqual({ items: 1, sources: 1 });
  });

  it('reports progress while copying', async () => {
    const t = setup({ chunkSize: 256 });
    const p = t.sample('a.pdf', buildPdf({ pages: 40 }));
    const seen: number[] = [];
    t.svc.hooks.beforeChunk = (id) => { const j = t.svc.list().find((x) => x.id === id)!; seen.push(j.bytesDone); };
    await t.run(p);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    expect(Math.max(...seen)).toBeGreaterThan(0);
  });

  it('after a crash between rename and commit, recovery deletes the orphan, marks the job failed and keeps owned files', async () => {
    const t = setup();
    await t.run(t.sample('keep.epub', buildEpub({ title: 'Keep' })));
    const kept = filesUnder(t.dir, 'originals');
    // Simulate the crash window: journal row says "running", the file was renamed in, the catalog row was never written.
    t.store.importJobs.create('11111111-1111-4111-8111-111111111111', join(t.inbox, 'x.pdf'), 'x.pdf');
    t.store.importJobs.update('11111111-1111-4111-8111-111111111111', { managedPath: 'originals/abc/x.pdf', stage: 'saving' });
    mkdirSync(join(t.dir, 'originals', 'abc'), { recursive: true });
    writeFileSync(join(t.dir, 'originals', 'abc', 'x.pdf'), 'half-imported');
    writeFileSync(join(t.dir, 'originals', '.import-zzz.tmp'), 'partial copy');
    t.store.close();

    const again = open(t.dir); // removes leftover temp files
    expect(existsSync(join(t.dir, 'originals', '.import-zzz.tmp'))).toBe(false);
    const rec = new ImportService(again).recoverInterrupted();
    expect(rec).toEqual({ jobs: 1, filesRemoved: 1 });
    expect(existsSync(join(t.dir, 'originals', 'abc', 'x.pdf'))).toBe(false);
    const j = new ImportService(again).list().find((x) => x.id.startsWith('11111111'))!;
    expect(j.state).toBe('failed');
    expect(j.failure!.kind).toBe('interrupted');
    expect(filesUnder(t.dir, 'originals')).toEqual(kept);
    expect(again.library.list({ kind: 'imported' }).length).toBe(1);
    again.close();
  });

  it('retry of an interrupted job imports the file once', async () => {
    const t = setup();
    const p = t.sample('a.epub', buildEpub());
    t.store.importJobs.create('22222222-2222-4222-8222-222222222222', p, 'a.epub');
    t.store.close();
    const again = open(t.dir);
    const svc = new ImportService(again);
    svc.recoverInterrupted();
    svc.retry('22222222-2222-4222-8222-222222222222');
    await svc.whenIdle();
    expect(counts(again)).toEqual({ items: 1, sources: 1 });
    again.close();
  });
});

describe('catalog: search, sort, collections (L01)', () => {
  async function library() {
    const t = setup();
    await t.run(
      t.sample('a.epub', buildEpub({ title: 'Zebra Tales', author: 'Ann Alder' })),
      t.sample('b.pdf', buildPdf({ title: 'apple orchard', author: 'Bo Birch' })),
      t.sample('c.docx', buildDocx({ title: 'Mango Notes', author: 'Cy Cedar' }))
    );
    const by = (title: string) => t.store.library.list().find((e) => e.title === title)!;
    const project = t.store.projects.create({ title: 'My Novel', author: 'Me' });
    return { ...t, by, project };
  }

  it('searches title, author and tags case-insensitively and requires every word', async () => {
    const t = await library();
    const q = (s: string) => t.store.library.list({ query: s, sort: 'title' }).map((e) => e.title);
    expect(q('ZEBRA')).toEqual(['Zebra Tales']);
    expect(q('birch')).toEqual(['apple orchard']);
    expect(q('novel me')).toEqual(['My Novel']);
    expect(q('orchard zebra')).toEqual([]);
    expect(q('nothing')).toEqual([]);
    const z = t.by('Zebra Tales');
    t.store.library.update(z.id, z.revision, { tags: ['Fantasy', 'to-read', 'fantasy'] });
    expect(q('fantasy')).toEqual(['Zebra Tales']);
    expect(t.store.library.getEntry(z.id).tags).toEqual(['Fantasy', 'to-read']);
  });

  it('sorts by title (case-insensitive) and by last opened (never-opened last)', async () => {
    const t = await library();
    expect(t.store.library.list({ sort: 'title' }).map((e) => e.title)).toEqual(['apple orchard', 'Mango Notes', 'My Novel', 'Zebra Tales']);
    t.store.library.markOpened(t.by('Mango Notes').id);
    await new Promise((r) => setTimeout(r, 5));
    t.store.library.markOpened(t.by('Zebra Tales').id);
    expect(t.store.library.list({ sort: 'lastOpened' }).map((e) => e.title)).toEqual(['Zebra Tales', 'Mango Notes', 'apple orchard', 'My Novel']);
  });

  it('edits imported title/author but only tags on authored entries', async () => {
    const t = await library();
    const m = t.by('Mango Notes');
    expect(t.store.library.update(m.id, m.revision, { title: 'Mango Notes (2nd)', author: 'C. Cedar' })).toMatchObject({ title: 'Mango Notes (2nd)', author: 'C. Cedar' });
    await expectAppError(() => t.store.library.update(m.id, m.revision, { title: 'stale' }), 'CONFLICT');
    const authored = t.by('My Novel');
    await expectAppError(() => t.store.library.update(authored.id, authored.revision, { title: 'x' }), 'VALIDATION');
    expect(t.store.library.update(authored.id, authored.revision, { tags: ['wip'] }).tags).toEqual(['wip']);
  });

  it('creates, renames, fills and deletes collections without ever deleting a book', async () => {
    const t = await library();
    const shelf = t.store.collections.create('  To  read ');
    expect(shelf.name).toBe('To read');
    await expectAppError(() => t.store.collections.create('to READ'), 'CONFLICT');
    await expectAppError(() => t.store.collections.create('   '), 'VALIDATION');
    const z = t.by('Zebra Tales');
    const m = t.by('Mango Notes');
    t.store.collections.addItem(shelf.id, z.id);
    expect(t.store.collections.addItem(shelf.id, z.id).itemCount).toBe(1); // idempotent
    t.store.collections.addItem(shelf.id, m.id);
    expect(t.store.library.list({ collectionId: shelf.id, sort: 'title' }).map((e) => e.title)).toEqual(['Mango Notes', 'Zebra Tales']);
    expect(t.store.library.getEntry(z.id).collectionIds).toEqual([shelf.id]);

    // Remove from collection: the book stays in the Library, its file stays on disk.
    const filesBefore = filesUnder(t.dir, 'originals').length;
    expect(t.store.collections.removeItem(shelf.id, z.id).itemCount).toBe(1);
    expect(t.store.library.getEntry(z.id).title).toBe('Zebra Tales');
    expect(filesUnder(t.dir, 'originals').length).toBe(filesBefore);

    const renamed = t.store.collections.rename(shelf.id, shelf.revision, 'Reading list');
    await expectAppError(() => t.store.collections.rename(shelf.id, shelf.revision, 'again'), 'CONFLICT');
    t.store.collections.delete(renamed.id);
    expect(t.store.collections.list()).toEqual([]);
    expect(t.store.library.list().length).toBe(4);
    expect(filesUnder(t.dir, 'originals').length).toBe(filesBefore);
    expect(t.store.library.getEntry(m.id).collectionIds).toEqual([]);
  });

  it('keeps authored status visible and does not lock the manuscript when completed', async () => {
    const t = await library();
    const entry = t.store.library.list({ kind: 'authored' })[0]!;
    expect(entry.projectStatus).toBe('draft');
    t.store.projects.update(t.project.project.id, entry.projectRevision!, { status: 'completed' });
    expect(t.store.library.list({ kind: 'authored' })[0]!.projectStatus).toBe('completed');
    const d = t.store.documents.get(t.project.firstDocumentId);
    const saved = t.store.documentService.save({ id: d.id, expectedRevision: d.revision, editorJson: doc('still editable after completion') });
    expect(saved.revision).toBe(d.revision + 1);
  });
});

describe('recoverable removal (L12)', () => {
  async function one() {
    const t = setup();
    const bytes = buildEpub({ title: 'Keeper' });
    const [j] = await t.run(t.sample('keeper.epub', bytes));
    const item = t.store.library.getEntry(j!.itemId!);
    const managed = (t.store.db.prepare('SELECT managed_path FROM source_files WHERE id = ?').get(item.sourceId!) as { managed_path: string }).managed_path;
    const coll = t.store.collections.create('Shelf');
    t.store.collections.addItem(coll.id, item.id);
    return { ...t, item, bytes, managed, coll };
  }

  it('catalog removal hides the item but keeps the stored original; restore brings back tags and collections', async () => {
    const t = await one();
    t.store.library.update(t.item.id, t.item.revision, { tags: ['keep'] });
    const removed = t.store.library.remove(t.item.id, 'catalog');
    expect(removed).toMatchObject({ removedKind: 'catalog', originalAvailable: true });
    expect(t.store.library.list()).toEqual([]);
    expect(t.store.collections.list()[0]!.itemCount).toBe(0);
    expect(readFileSync(join(t.dir, t.managed))).toEqual(t.bytes);
    const back = t.store.library.restore(t.item.id);
    expect(back.tags).toEqual(['keep']);
    expect(back.collectionIds).toEqual([t.coll.id]);
    expect(t.store.library.list().length).toBe(1);
  });

  it('original removal moves the stored file to the trash and restore moves it back; the trash survives a restart', async () => {
    const t = await one();
    const removed = t.store.library.remove(t.item.id, 'original');
    expect(removed.removedKind).toBe('original');
    expect(existsSync(join(t.dir, t.managed))).toBe(false);
    expect(filesUnder(t.dir, 'trash').length).toBe(1);
    t.store.close();
    const again = open(t.dir);
    expect(again.library.listRemoved()[0]).toMatchObject({ title: 'Keeper', removedKind: 'original', originalAvailable: true });
    again.library.restore(t.item.id);
    expect(readFileSync(join(t.dir, t.managed))).toEqual(t.bytes);
    expect(filesUnder(t.dir, 'trash')).toEqual([]);
    again.close();
  });

  it('refuses to restore an item whose stored original is gone, and reports it', async () => {
    const t = await one();
    t.store.library.remove(t.item.id, 'original');
    for (const f of filesUnder(t.dir, 'trash')) rmSync(f); // the stored copy is lost
    expect(t.store.library.listRemoved()[0]!.originalAvailable).toBe(false);
    await expectAppError(() => t.store.library.restore(t.item.id), 'NOT_FOUND');
    expect(t.store.library.listRemoved().length).toBe(1);
  });

  it('purge needs the item to be removed first and an explicit confirmation, then deletes file, row and memberships', async () => {
    const t = await one();
    await expectAppError(() => t.store.library.purge(t.item.id, true), 'VALIDATION'); // not removed yet
    t.store.library.remove(t.item.id, 'original');
    await expectAppError(() => t.store.library.purge(t.item.id, false), 'VALIDATION');
    expect(filesUnder(t.dir, 'trash').length).toBe(1);
    t.store.library.purge(t.item.id, true);
    expect(filesUnder(t.dir, 'trash')).toEqual([]);
    expect(filesUnder(t.dir, 'originals')).toEqual([]);
    expect(t.store.library.listRemoved()).toEqual([]);
    expect(counts(t.store)).toEqual({ items: 0, sources: 0 });
    expect(t.store.collections.list()[0]!.itemCount).toBe(0);
  });

  it('rejects the wrong removal mode for the item kind', async () => {
    const t = await one();
    const p = t.store.projects.create({ title: 'Mine' });
    const authored = t.store.library.list({ kind: 'authored' }).find((e) => e.projectId === p.project.id)!;
    await expectAppError(() => t.store.library.remove(authored.id, 'catalog'), 'VALIDATION');
    await expectAppError(() => t.store.library.remove(t.item.id, 'project'), 'VALIDATION');
  });

  it('authored removal hides the whole project and restore returns every chapter and note unchanged; it cannot be purged', async () => {
    const t = setup();
    const p = t.store.projects.create({ title: 'Saga' });
    t.store.documents.create({ projectId: p.project.id, kind: 'scene', parentId: p.firstDocumentId, title: 'Opening', editorJson: doc('long ago') });
    t.store.lore.create({ projectId: p.project.id, type: 'place', title: 'Harbor' });
    const entry = t.store.library.list({ kind: 'authored' })[0]!;
    const outlineBefore = t.store.documents.outline(p.project.id);
    expect(t.store.library.remove(entry.id, 'project').removedKind).toBe('project');
    expect(t.store.projects.list().map((x) => x.title)).toEqual([]);
    expect(t.store.library.list()).toEqual([]);
    await expectAppError(() => t.store.library.purge(entry.id, true), 'VALIDATION');
    t.store.close();
    const again = open(t.dir);
    again.library.restore(entry.id);
    expect(again.projects.list().map((x) => x.title)).toEqual(['Saga']);
    expect(again.documents.outline(p.project.id)).toEqual(outlineBefore);
    expect(again.lore.list(p.project.id).map((l) => l.title)).toEqual(['Harbor']);
    expect(again.library.list().map((e) => e.title)).toEqual(['Saga']);
    again.close();
  });

  it('backups include the trash, so a restored backup can still restore a trashed original', async () => {
    const t = await one();
    t.store.library.remove(t.item.id, 'original');
    const dest = join(tempDir(), 'backup');
    t.store.backup(dest);
    const target = join(tempDir(), 'restored');
    restoreBackup(dest, target);
    const restored = open(target);
    expect(restored.library.listRemoved()[0]).toMatchObject({ title: 'Keeper', originalAvailable: true });
    restored.library.restore(t.item.id);
    expect(readFileSync(join(target, t.managed))).toEqual(t.bytes);
    restored.close();
  });
});
