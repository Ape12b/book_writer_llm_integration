import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { extractText } from '@nocturne/domain';
import { MIGRATIONS, createDemoProject, currentVersion, migrate, openDb, openStore, transaction } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore, tempDir } from './helpers';

afterEach(cleanupTempDirs);

describe('migrations', () => {
  it('creates the latest schema and reopens without changes', () => {
    const { store, dir } = newStore();
    expect(store.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    store.close();
    const again = openStore(dir);
    expect(again.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    again.close();
  });

  it('rolls back a failing migration and leaves the previous version intact', async () => {
    const db = openDb(join(tempDir(), 'm.sqlite'));
    migrate(db, undefined, [MIGRATIONS[0]!]);
    const bad = { version: 2, name: 'bad', sql: 'CREATE TABLE ok_table (id TEXT); CREATE TABLE ok_table (id TEXT);' };
    await expectAppError(() => migrate(db, undefined, [MIGRATIONS[0]!, bad]), 'STORAGE');
    expect(currentVersion(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='ok_table'").get()).toBeUndefined();
    db.close();
  });

  it('takes a backup callback before upgrading an existing database and refuses newer data', async () => {
    const db = openDb(join(tempDir(), 'm.sqlite'));
    migrate(db, undefined, [MIGRATIONS[0]!]);
    let from = -1;
    const v2 = { version: 2, name: 'extra', sql: 'CREATE TABLE extra (id TEXT)' };
    migrate(db, (v) => (from = v), [MIGRATIONS[0]!, v2]);
    expect(from).toBe(1);
    expect(currentVersion(db)).toBe(2);
    await expectAppError(() => migrate(db, undefined, [MIGRATIONS[0]!]), 'STORAGE');
    db.close();
  });
});

describe('database settings', () => {
  it('uses WAL, foreign keys and full synchronous mode on the file database', () => {
    const { store } = newStore();
    expect((store.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    expect((store.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect((store.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous).toBe(2);
    store.close();
  });
});

describe('projects', () => {
  it('creates project, authored Library item and first chapter together', () => {
    const { store } = newStore();
    const c = store.projects.create({ title: '  My Novel ', author: 'A. Writer' });
    expect(c.project.title).toBe('My Novel');
    expect(c.project.status).toBe('draft');
    expect(c.project.origin).toBe('user');
    const item = store.db.prepare('SELECT * FROM library_items WHERE project_id = ?').get(c.project.id) as Record<string, unknown>;
    expect(item.kind).toBe('authored');
    expect(item.source_id).toBeNull();
    expect(store.documents.get(c.firstDocumentId).title).toBe('Chapter 1');
    store.close();
  });

  it('is idempotent for a repeated request id and validates titles', async () => {
    const { store } = newStore();
    const a = store.projects.create({ title: 'One', clientRequestId: 'req-1' });
    const b = store.projects.create({ title: 'One', clientRequestId: 'req-1' });
    expect(b.project.id).toBe(a.project.id);
    expect(store.projects.list()).toHaveLength(1);
    await expectAppError(() => store.projects.create({ title: '   ' }), 'VALIDATION');
    expect(store.projects.list()).toHaveLength(1);
    store.close();
  });

  it('renames with revision check, mirrors Library title, and archives', async () => {
    const { store } = newStore();
    const { project } = store.projects.create({ title: 'Old' });
    const renamed = store.projects.update(project.id, 1, { title: 'New' });
    expect(renamed.revision).toBe(2);
    const item = store.db.prepare('SELECT title FROM library_items WHERE project_id = ?').get(project.id) as { title: string };
    expect(item.title).toBe('New');
    const details = await expectAppError(() => store.projects.update(project.id, 1, { title: 'Stale' }), 'CONFLICT');
    expect(details.currentRevision).toBe(2);
    store.projects.update(project.id, 2, { status: 'archived' });
    expect(store.projects.list()).toHaveLength(0);
    expect(store.projects.list({ includeArchived: true })).toHaveLength(1);
    store.close();
  });

  it('enforces foreign keys and Library item shape', () => {
    const { store } = newStore();
    expect(() => store.documents.create({ projectId: 'missing', kind: 'chapter', parentId: null, title: 'x', editorJson: doc('x') })).toThrow();
    expect(() =>
      store.db.prepare("INSERT INTO library_items (id,kind,title,format,created_at,updated_at) VALUES ('i','authored','t','f','a','a')").run()
    ).toThrow();
    store.close();
  });

  it('nested transactions roll back only the inner work', () => {
    const { store } = newStore();
    transaction(store.db, () => {
      store.projects.create({ title: 'Kept' });
      try {
        transaction(store.db, () => {
          store.projects.create({ title: 'Dropped' });
          throw new Error('inner failure');
        });
      } catch {
        /* expected */
      }
    });
    expect(store.projects.list().map((p) => p.title)).toEqual(['Kept']);
    store.close();
  });
});

describe('restart durability (P01, W03)', () => {
  it('keeps projects, content, revisions, settings and workspace state across close and reopen', () => {
    const { store, dir } = newStore();
    const { project, firstDocumentId } = store.projects.create({ title: 'Persistent' });
    const saved = store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('Hello lantern light') });
    expect(saved.revision).toBe(2);
    store.settings.set('ui.reducedMotion', 'on');
    store.settings.set('nav.activeProjectId', project.id);
    store.settings.setWorkspace('writing:' + project.id, { tab: 'manuscript', selectedDocumentId: firstDocumentId });
    store.close();

    const again = openStore(dir);
    const d = again.documents.get(firstDocumentId);
    expect(extractText(d.editorJson)).toBe('Hello lantern light');
    expect(d.wordCount).toBe(3);
    expect(d.revision).toBe(2);
    expect(again.documents.listRevisions(firstDocumentId).map((r) => r.revision)).toEqual([1, 2]);
    expect(again.settings.get('ui.reducedMotion')).toBe('on');
    expect(again.settings.get('nav.activeProjectId')).toBe(project.id);
    expect(again.settings.getWorkspace('writing:' + project.id)).toEqual({ tab: 'manuscript', selectedDocumentId: firstDocumentId });
    expect(again.journal.list()).toHaveLength(0);
    again.close();
  });

  it('rejects invalid settings and falls back to defaults for unreadable stored values', async () => {
    const { store } = newStore();
    await expectAppError(() => store.settings.set('ui.animationSpeed', 99 as never), 'VALIDATION');
    await expectAppError(() => store.settings.set('unknown.key' as never, 1 as never), 'VALIDATION');
    store.db.prepare("INSERT INTO settings VALUES ('ui.theme','\"neon\"','x')").run();
    expect(store.settings.get('ui.theme')).toBe('dark');
    store.close();
  });
});

describe('expected-revision conflicts', () => {
  it('returns a conflict with current content and never overwrites newer text', async () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'C' });
    store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('newer text') });
    const details = await expectAppError(
      () => store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('stale text') }),
      'CONFLICT'
    );
    expect(details.currentRevision).toBe(2);
    expect(details.recoverable).toBe(true);
    expect(extractText(store.documents.get(firstDocumentId).editorJson)).toBe('newer text');
    // The losing edit is preserved for review, not discarded.
    expect(store.journal.read(firstDocumentId)?.baseRevision).toBe(1);
    store.close();
  });

  it('recover() refuses a stale draft but keeps it', async () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'C' });
    store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('direct save') });
    store.journal.write({ documentId: firstDocumentId, projectId: null, baseRevision: 1, title: '', editorJson: doc('draft') });
    await expectAppError(() => store.documentService.recover(firstDocumentId), 'CONFLICT');
    expect(store.journal.read(firstDocumentId)).not.toBeNull();
    store.close();
  });
});

describe('failed commits (no false Saved, recoverable edits)', () => {
  it('rolls back the whole save when a mid-transaction statement fails, then recovers after restart', async () => {
    const { store, dir } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'F' });
    store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('safe text') });
    store.db.exec(`CREATE TRIGGER fail_rev BEFORE INSERT ON document_revisions BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

    const details = await expectAppError(
      () => store.documentService.save({ id: firstDocumentId, expectedRevision: 2, editorJson: doc('unsaved text') }),
      'STORAGE'
    );
    expect(details.recoverable).toBe(true);

    const row = store.documents.get(firstDocumentId);
    expect(row.revision).toBe(2);
    expect(extractText(row.editorJson)).toBe('safe text'); // document update rolled back with the revision insert
    expect(store.journal.read(firstDocumentId)).not.toBeNull();
    store.close();

    // Restart: trigger was part of the old connection's schema, so remove it explicitly to mimic repaired disk.
    const raw = new DatabaseSync(join(dir, 'catalog.sqlite'));
    raw.exec('DROP TRIGGER IF EXISTS fail_rev');
    raw.close();
    const again = openStore(dir);
    expect(again.documentService.pendingDrafts().map((d) => d.documentId)).toEqual([firstDocumentId]);
    const recovered = again.documentService.recover(firstDocumentId);
    expect(extractText(recovered.editorJson)).toBe('unsaved text');
    expect(again.documents.listRevisions(firstDocumentId).at(-1)?.cause).toBe('recovery');
    expect(again.journal.list()).toHaveLength(0);
    again.close();
  });

  it('keeps the edit when the database connection itself fails', async () => {
    const { store, dir } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'F' });
    store.db.close(); // simulated storage failure
    const details = await expectAppError(
      () => store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('typed while broken') }),
      'STORAGE'
    );
    expect(details.recoverable).toBe(true);
    const again = openStore(dir);
    const recovered = again.documentService.recover(firstDocumentId);
    expect(extractText(recovered.editorJson)).toBe('typed while broken');
    again.close();
  });

  it('does not clear a newer draft when an older save succeeds', () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'F' });
    const older = store.journal.write({ documentId: firstDocumentId, projectId: null, baseRevision: 1, title: '', editorJson: doc('a') });
    store.journal.write({ documentId: firstDocumentId, projectId: null, baseRevision: 1, title: '', editorJson: doc('b') });
    store.journal.clearIfMatches(firstDocumentId, older.contentHash);
    expect(extractText(store.journal.read(firstDocumentId)!.editorJson)).toBe('b');
    store.close();
  });

  it('ignores a corrupt draft file instead of crashing', () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'F' });
    writeFileSync(join(store.files.root, 'recovery', `${firstDocumentId}.json`), '{ not json');
    expect(store.journal.list()).toEqual([]);
    store.close();
  });
});

describe('managed files', () => {
  it('rejects traversal and sanitizes names', async () => {
    const { store } = newStore();
    for (const bad of ['../x', '..\\x', 'a/../../x', 'C:\\x', '/abs', '\\\\server\\s', '', 'a\0b']) {
      await expectAppError(() => store.files.resolve(bad), 'VALIDATION');
    }
    const { sanitizeFilename } = await import('@nocturne/storage');
    expect(sanitizeFilename('..\\..\\evil.epub')).toBe('evil.epub');
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFilename('a<b>:c?.pdf')).toBe('a_b__c_.pdf');
    expect(sanitizeFilename('...')).toBe('file');
    expect(sanitizeFilename('x'.repeat(300) + '.epub').length).toBeLessThanOrEqual(120);
    store.close();
  });

  it('stores originals by content hash, byte-for-byte, and reuses identical content', () => {
    const { store } = newStore();
    const bytes = Buffer.from([1, 2, 3, 250, 251]);
    const a = store.files.storeOriginal(bytes, 'My Book.epub');
    const b = store.files.storeOriginal(bytes, 'My Book.epub');
    expect(a).toEqual(b);
    expect(a.managedPath).toBe(`originals/${a.contentHash}/My Book.epub`);
    expect(readFileSync(store.files.resolve(a.managedPath))).toEqual(bytes);
    store.close();
  });

  it('leaves no temp files after atomic writes and removes stale ones', () => {
    const { store } = newStore();
    store.files.writeAtomic('derived/x/a.txt', 'one');
    store.files.writeAtomic('derived/x/a.txt', 'two');
    expect(readFileSync(store.files.resolve('derived/x/a.txt'), 'utf8')).toBe('two');
    expect(readdirSync(store.files.resolve('derived/x'))).toEqual(['a.txt']);
    writeFileSync(store.files.resolve('derived/x/.a.txt.deadbeef.tmp'), 'junk');
    expect(store.files.cleanupTemps()).toBe(1);
    store.close();
  });
});

describe('backup and restore', () => {
  function seeded() {
    const ctx = newStore();
    const { project, firstDocumentId } = ctx.store.projects.create({ title: 'Backed up' });
    ctx.store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('precious words') });
    const orig = ctx.store.files.storeOriginal(Buffer.from('original-bytes'), 'book.pdf');
    ctx.store.db.prepare(
      `INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,created_at,updated_at)
       VALUES ('s1',?,?,?,?,?,'t','t')`
    ).run(orig.contentHash, 'book.pdf', orig.managedPath, 'application/pdf', 14);
    return { ...ctx, project, firstDocumentId, orig };
  }

  it('round-trips data and originals into a fresh data directory', () => {
    const { store, firstDocumentId, orig } = seeded();
    const dest = join(tempDir(), 'backup');
    const manifest = store.backup(dest);
    expect(manifest.files.map((f) => f.path)).toContain('catalog.sqlite');
    expect(manifest.files.some((f) => f.path.includes('credential'))).toBe(false);
    store.close();

    const target = join(tempDir(), 'restored');
    return import('@nocturne/storage').then(({ restoreBackup }) => {
      const report = restoreBackup(dest, target);
      expect(report.missingFiles).toEqual([]);
      const restored = openStore(target);
      expect(extractText(restored.documents.get(firstDocumentId).editorJson)).toBe('precious words');
      expect(readFileSync(restored.files.resolve(orig.managedPath), 'utf8')).toBe('original-bytes');
      restored.close();
    });
  });

  it('detects tampering and refuses to restore over existing data', async () => {
    const { store, orig } = seeded();
    const dest = join(tempDir(), 'backup');
    store.backup(dest);
    store.close();
    const { restoreBackup } = await import('@nocturne/storage');
    writeFileSync(join(dest, orig.managedPath), 'tampered');
    await expectAppError(() => restoreBackup(dest, join(tempDir(), 'r')), 'VALIDATION');
    const occupied = tempDir();
    writeFileSync(join(occupied, 'keep.txt'), 'x');
    await expectAppError(() => restoreBackup(dest, occupied), 'VALIDATION');
    expect(existsSync(join(occupied, 'keep.txt'))).toBe(true);
  });

  it('reports source files whose managed original is missing', async () => {
    const { store, dir } = seeded();
    store.db.prepare(
      `INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,created_at,updated_at)
       VALUES ('s2','h','gone.epub','originals/h/gone.epub','application/epub+zip',1,'t','t')`
    ).run();
    const dest = join(tempDir(), 'backup');
    store.backup(dest);
    store.close();
    const { restoreBackup } = await import('@nocturne/storage');
    const report = restoreBackup(dest, join(tempDir(), 'r2'));
    expect(report.missingFiles).toEqual(['originals/h/gone.epub']);
    expect(dir).toBeTruthy();
  });

  it('refuses a backup written by a newer schema', async () => {
    const { store } = seeded();
    const dest = join(tempDir(), 'backup');
    store.backup(dest);
    store.close();
    const mf = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
    mf.schemaVersion = 999;
    writeFileSync(join(dest, 'manifest.json'), JSON.stringify(mf));
    const { restoreBackup } = await import('@nocturne/storage');
    await expectAppError(() => restoreBackup(dest, join(tempDir(), 'r3')), 'VALIDATION');
  });
});

describe('demo project', () => {
  it('is created only on request, flagged as demo, and is original multi-chapter content', () => {
    const { store } = newStore();
    expect(store.projects.list()).toHaveLength(0);
    const demo = createDemoProject(store);
    expect(demo.project.origin).toBe('demo');
    const docs = store.documents.listByProject(demo.project.id);
    expect(docs.map((d) => d.kind).sort()).toEqual(['chapter', 'chapter', 'scene']);
    expect(docs.every((d) => d.wordCount > 5)).toBe(true);
    store.close();
  });

  it('does not duplicate when requested twice with the same id', () => {
    const { store } = newStore();
    createDemoProject(store, 'demo-1');
    createDemoProject(store, 'demo-1');
    expect(store.projects.list()).toHaveLength(1);
    expect(store.documents.listByProject(store.projects.list()[0]!.id)).toHaveLength(3);
    store.close();
  });
});
describe('regression: restore staging and manifest strictness', () => {
  function backupOf() {
    const ctx = newStore();
    const { firstDocumentId } = ctx.store.projects.create({ title: 'R' });
    ctx.store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('words') });
    const orig = ctx.store.files.storeOriginal(Buffer.from('listed-bytes'), 'a.pdf');
    const backupDir = join(tempDir(), 'backup');
    ctx.store.backup(backupDir);
    ctx.store.close();
    return { backupDir, orig };
  }
  const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
  function rewriteManifest(dir: string, fn: (m: { schemaVersion: number; files: { path: string; sha256: string; bytes: number }[] }) => void) {
    const mf = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    fn(mf);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(mf));
  }

  it('never touches a pre-existing <target>.restoring neighbour, on success or failure', async () => {
    const { backupDir } = backupOf();
    const { restoreBackup } = await import('@nocturne/storage');
    const parent = tempDir();
    const target = join(parent, 'data');
    const neighbour = `${target}.restoring`;
    mkdirSync(neighbour);
    writeFileSync(join(neighbour, 'precious.txt'), 'keep me');

    restoreBackup(backupDir, target);
    expect(readFileSync(join(neighbour, 'precious.txt'), 'utf8')).toBe('keep me');
    expect(readdirSync(parent).filter((n) => n.includes('.restoring-'))).toEqual([]); // own staging gone

    // Failure path: corrupt a file so the restore aborts after staging would be created.
    writeFileSync(join(backupDir, 'catalog.sqlite'), 'not a database');
    rewriteManifest(backupDir, (m) => {
      const e = m.files.find((x) => x.path === 'catalog.sqlite')!;
      e.sha256 = sha(join(backupDir, 'catalog.sqlite'));
    });
    const target2 = join(parent, 'data2');
    mkdirSync(`${target2}.restoring`);
    writeFileSync(join(`${target2}.restoring`, 'also-precious.txt'), 'x');
    expect(() => restoreBackup(backupDir, target2)).toThrow();
    expect(existsSync(target2)).toBe(false);
    expect(readFileSync(join(`${target2}.restoring`, 'also-precious.txt'), 'utf8')).toBe('x');
    expect(readdirSync(parent).filter((n) => n.includes('.restoring-'))).toEqual([]);
  });

  it('rejects files that are present but not listed in the manifest', async () => {
    const { backupDir } = backupOf();
    const { restoreBackup } = await import('@nocturne/storage');
    writeFileSync(join(backupDir, 'originals', 'stray.bin'), 'unlisted');
    const target = join(tempDir(), 'r');
    const d = await expectAppError(() => restoreBackup(backupDir, target), 'VALIDATION');
    expect(String(d.path)).toContain('stray.bin');
    expect(existsSync(target)).toBe(false);
  });

  it('rejects unlisted top-level files and manifest entries outside catalog/originals', async () => {
    const a = backupOf();
    const { restoreBackup } = await import('@nocturne/storage');
    writeFileSync(join(a.backupDir, 'extra.txt'), 'x');
    await expectAppError(() => restoreBackup(a.backupDir, join(tempDir(), 'r1')), 'VALIDATION');

    const b = backupOf();
    writeFileSync(join(b.backupDir, 'recovery.json'), 'x');
    rewriteManifest(b.backupDir, (m) => m.files.push({ path: 'recovery.json', sha256: sha(join(b.backupDir, 'recovery.json')), bytes: 1 }));
    await expectAppError(() => restoreBackup(b.backupDir, join(tempDir(), 'r2')), 'VALIDATION');
  });

  it('restores listed originals exactly', async () => {
    const { backupDir, orig } = backupOf();
    const { restoreBackup } = await import('@nocturne/storage');
    const target = join(tempDir(), 'ok');
    restoreBackup(backupDir, target);
    expect(readFileSync(join(target, orig.managedPath), 'utf8')).toBe('listed-bytes');
  });

  it("checks the restored database's actual user_version, not just the manifest", async () => {
    const { restoreBackup } = await import('@nocturne/storage');
    // (a) database newer than supported, manifest honestly says the same and checksums are valid
    const a = backupOf();
    const dbA = new DatabaseSync(join(a.backupDir, 'catalog.sqlite'));
    dbA.exec('PRAGMA user_version = 999');
    dbA.close();
    rewriteManifest(a.backupDir, (m) => {
      m.files.find((x) => x.path === 'catalog.sqlite')!.sha256 = sha(join(a.backupDir, 'catalog.sqlite'));
    });
    await expectAppError(() => restoreBackup(a.backupDir, join(tempDir(), 'ra')), 'VALIDATION');

    // (b) manifest claims a supported version but the database says otherwise
    const b = backupOf();
    const dbB = new DatabaseSync(join(b.backupDir, 'catalog.sqlite'));
    dbB.exec('PRAGMA user_version = 999');
    dbB.close();
    rewriteManifest(b.backupDir, (m) => {
      m.files.find((x) => x.path === 'catalog.sqlite')!.sha256 = sha(join(b.backupDir, 'catalog.sqlite'));
      m.schemaVersion = 1;
    });
    const targetB = join(tempDir(), 'rb');
    const d = await expectAppError(() => restoreBackup(b.backupDir, targetB), 'VALIDATION');
    expect(d.actual).toBe(999);
    expect(existsSync(targetB)).toBe(false);

    // (c) database version 0 / manifest 0 is not a Nocturne catalog
    const c = backupOf();
    rewriteManifest(c.backupDir, (m) => (m.schemaVersion = 0));
    await expectAppError(() => restoreBackup(c.backupDir, join(tempDir(), 'rc')), 'VALIDATION');
  });
});

describe('regression: post-commit draft cleanup', () => {
  it('reports success when the database committed but draft cleanup fails, and reconciles on restart', () => {
    const { store, dir } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'Cleanup' });
    store.journal.clearIfMatches = () => {
      throw new Error('EBUSY: file is locked');
    };
    const saved = store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('committed text') });
    expect(saved.revision).toBe(2);
    expect(store.documentService.cleanupFailures).toBe(1);
    // The commit is real...
    expect(extractText(store.documents.get(firstDocumentId).editorJson)).toBe('committed text');
    // ...and the leftover draft is on disk, but it is identified as already committed.
    expect(store.journal.read(firstDocumentId)).not.toBeNull();
    store.close();

    const again = openStore(dir);
    expect(again.journal.list()).toHaveLength(1);
    const rec = again.documentService.reconcile();
    expect(rec.cleared).toEqual([firstDocumentId]);
    expect(rec.pending).toEqual([]);
    expect(again.journal.list()).toHaveLength(0);
    again.close();
  });

  it('reconcile keeps drafts that were never committed and drafts for missing documents', () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'Keep' });
    store.documentService.save({ id: firstDocumentId, expectedRevision: 1, editorJson: doc('v2') });
    store.journal.write({ documentId: firstDocumentId, projectId: null, baseRevision: 2, title: '', editorJson: doc('never saved') });
    const ghost = '11111111-1111-4111-8111-111111111111';
    store.journal.write({ documentId: ghost, projectId: null, baseRevision: 1, title: '', editorJson: doc('ghost') });
    const rec = store.documentService.reconcile();
    expect(rec.cleared).toEqual([]);
    expect(rec.pending.map((d) => d.documentId)).toEqual([firstDocumentId]);
    expect(rec.orphaned.map((d) => d.documentId)).toEqual([ghost]);
    expect(store.documentService.pendingDrafts()).toHaveLength(2);
    store.close();
  });

  it('recover() also succeeds when cleanup fails after its commit', () => {
    const { store, dir } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'Rec' });
    store.journal.write({ documentId: firstDocumentId, projectId: null, baseRevision: 1, title: '', editorJson: doc('recovered') });
    store.journal.clearIfMatches = () => {
      throw new Error('EPERM');
    };
    const r = store.documentService.recover(firstDocumentId);
    expect(r.revision).toBe(2);
    store.close();
    const again = openStore(dir);
    expect(again.documentService.pendingDrafts()).toEqual([]);
    again.close();
  });

  it('a failed save is still reported as failed (cleanup separation does not hide real failures)', async () => {
    const { store } = newStore();
    const { firstDocumentId } = store.projects.create({ title: 'Real failure' });
    const d = await expectAppError(
      () => store.documentService.save({ id: firstDocumentId, expectedRevision: 7, editorJson: doc('x') }),
      'CONFLICT'
    );
    expect(d.recoverable).toBe(true);
    store.close();
  });
});