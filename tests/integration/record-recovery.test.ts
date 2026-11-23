import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore } from './helpers';

afterEach(cleanupTempDirs);

const FAIL = 'nocturne_test_fail_';
/** Makes every write to one table fail like a full disk would (a SQL trigger; the real disk is not touched). */
function breakWrites(s: Store, table: string): void {
  s.db.exec(`CREATE TRIGGER ${FAIL}${table}_u BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;
             CREATE TRIGGER ${FAIL}${table}_i BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
}
function fixWrites(s: Store, table: string): void {
  s.db.exec(`DROP TRIGGER IF EXISTS ${FAIL}${table}_u; DROP TRIGGER IF EXISTS ${FAIL}${table}_i;`);
}
const recDir = (s: Store) => join(s.dataDir, 'recovery', 'records');
const recFiles = (s: Store) => (existsSync(recDir(s)) ? readdirSync(recDir(s)) : []);

function setup() {
  const { store, dir } = newStore();
  const c = store.projects.create({ title: 'Book' });
  const scene = store.documents.create({ projectId: c.project.id, kind: 'scene', parentId: c.firstDocumentId, title: 'Opening', editorJson: doc('hi') });
  const pid = c.project.id;
  const lore = store.lore.create({ projectId: pid, type: 'character', title: 'Mira', aliases: ['M'], body: 'Original body', tags: ['hero'] });
  const note = store.notes.create({ projectId: pid, title: 'Idea', body: 'Original idea', tags: ['plot'] });
  return { store, dir, pid, lore, note, sceneId: scene.id, chapterId: c.firstDocumentId };
}
/** Closes and reopens the same data folder, as after a crash. The injected failure was only for that session, so it is removed. */
const reopen = (s: Store, dir: string) => {
  s.close();
  const again = openStore(dir);
  const triggers = again.db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '${FAIL}%'`).all() as { name: string }[];
  for (const t of triggers) again.db.exec(`DROP TRIGGER ${t.name}`);
  return again;
};

describe('failed save -> recovery file -> restart -> recover (lore, note, scene note)', () => {
  it('lore: keeps every editable field with revision and identity, then applies after a restart', () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    const patch = { type: 'custom' as const, customType: 'Spell', title: 'Mira the Bold', aliases: ['M', 'Bold'], body: 'Typed while the disk was full', tags: ['hero', 'edited'] };
    const err = () => t.store.recordDrafts.saveLore(t.lore.id, t.lore.revision, patch);
    expect(err).toThrow(/recovery file/);
    expect(t.store.lore.get(t.lore.id).body).toBe('Original body'); // nothing reached the database

    const files = recFiles(t.store);
    expect(files).toEqual([`lore-${t.lore.id}.json`]);
    const onDisk = JSON.parse(readFileSync(join(recDir(t.store), files[0]!), 'utf8'));
    expect(onDisk).toMatchObject({ version: 1, kind: 'lore', recordId: t.lore.id, projectId: t.pid, baseRevision: 1, fields: patch });

    // "crash": the process is gone, a new one opens the same folder
    const again = reopen(t.store, t.dir);
    const list = again.recordDrafts.list();
    expect(list.corrupt).toEqual([]);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ kind: 'lore', recordId: t.lore.id, state: 'pending', baseRevision: 1, currentRevision: 1, title: 'Mira the Bold' });
    expect(again.lore.get(t.lore.id).body).toBe('Original body'); // not applied before the user chooses

    const r = again.recordDrafts.apply('lore', t.lore.id);
    expect(r.revision).toBe(2);
    expect(again.lore.get(t.lore.id)).toMatchObject({ ...patch, revision: 2 });
    expect(recFiles(again)).toEqual([]);
    expect(again.recordDrafts.list().items).toEqual([]);
    again.close();
  });

  it('note: same flow', () => {
    const t = setup();
    breakWrites(t.store, 'brainstorm_notes');
    const patch = { title: 'Idea v2', body: 'Better idea', tags: ['plot', 'new'] };
    expect(() => t.store.recordDrafts.saveNote(t.note.id, 1, patch)).toThrow();
    const again = reopen(t.store, t.dir);
    const [item] = again.recordDrafts.list().items;
    expect(item).toMatchObject({ kind: 'note', recordId: t.note.id, state: 'pending', title: 'Idea v2' });
    again.recordDrafts.apply('note', t.note.id);
    expect(again.notes.get(t.note.id)).toMatchObject({ ...patch, revision: 2 });
    expect(recFiles(again)).toEqual([]);
    again.close();
  });

  it('scene note: works for a document that had no note yet (revision 0), then for an existing note', () => {
    const t = setup();
    breakWrites(t.store, 'scene_notes');
    expect(() => t.store.recordDrafts.saveSceneNote(t.sceneId, 0, 'first note text')).toThrow();
    let again = reopen(t.store, t.dir);
    expect(again.recordDrafts.list().items[0]).toMatchObject({ kind: 'sceneNote', recordId: t.sceneId, state: 'pending', baseRevision: 0, title: 'Opening' });
    again.recordDrafts.apply('sceneNote', t.sceneId);
    expect(again.sceneNotes.get(t.sceneId)).toMatchObject({ body: 'first note text', revision: 1 });

    breakWrites(again, 'scene_notes');
    expect(() => again.recordDrafts.saveSceneNote(t.sceneId, 1, 'second text')).toThrow();
    again = reopen(again, t.dir);
    again.recordDrafts.apply('sceneNote', t.sceneId);
    expect(again.sceneNotes.get(t.sceneId)).toMatchObject({ body: 'second text', revision: 2 });
    expect(recFiles(again)).toEqual([]);
    again.close();
  });

  it('a successful save writes no leftover file, and a retry after a failure clears the file only after the commit', () => {
    const t = setup();
    t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'ok' });
    expect(recFiles(t.store)).toEqual([]);
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 2, { body: 'attempt 1' })).toThrow();
    expect(recFiles(t.store)).toHaveLength(1);
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 2, { body: 'attempt 2' })).toThrow();
    expect(JSON.parse(readFileSync(join(recDir(t.store), recFiles(t.store)[0]!), 'utf8')).fields.body).toBe('attempt 2'); // latest wins
    fixWrites(t.store, 'lore_entries');
    t.store.recordDrafts.saveLore(t.lore.id, 2, { body: 'attempt 2' });
    expect(recFiles(t.store)).toEqual([]);
    expect(t.store.lore.get(t.lore.id).body).toBe('attempt 2');
    t.store.close();
  });

  it('a leftover file whose text is already stored is removed on the next listing, not offered', () => {
    const t = setup();
    t.store.recordJournal.write({ kind: 'note', recordId: t.note.id, projectId: t.pid, baseRevision: 1, title: 'Idea',
      fields: { title: 'Idea', body: 'Original idea', tags: ['plot'] } });
    expect(t.store.recordDrafts.list().items).toEqual([]);
    expect(recFiles(t.store)).toEqual([]);
    t.store.close();
  });

  it('refuses to save (and says so) when the recovery file cannot be written, so nothing is falsely reported as protected', async () => {
    const t = setup();
    mkdirSync(join(t.store.dataDir, 'recovery'), { recursive: true });
    writeFileSync(join(t.store.dataDir, 'recovery', 'records'), 'a file where the folder should be');
    const d = await expectAppError(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'x' }), 'STORAGE');
    expect(d.recoverable).toBe(false);
    expect(t.store.lore.get(t.lore.id).body).toBe('Original body');
    t.store.close();
  });
});

describe('conflicts (the stored revision moved on)', () => {
  it('never overwrites: apply is refused, the file stays; only the explicit choice replaces the stored text', async () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'my draft', title: 'Draft title' })).toThrow();
    fixWrites(t.store, 'lore_entries');
    t.store.lore.update(t.lore.id, 1, { body: 'edited elsewhere' }); // revision 2

    const again = reopen(t.store, t.dir);
    const [item] = again.recordDrafts.list().items;
    expect(item).toMatchObject({ state: 'conflict', baseRevision: 1, currentRevision: 2, preview: 'my draft', storedPreview: 'edited elsewhere' });
    await expectAppError(() => again.recordDrafts.apply('lore', t.lore.id), 'CONFLICT');
    expect(again.lore.get(t.lore.id)).toMatchObject({ body: 'edited elsewhere', revision: 2 });
    expect(recFiles(again)).toHaveLength(1);

    const r = again.recordDrafts.applyOverStored('lore', t.lore.id);
    expect(r.revision).toBe(3);
    expect(again.lore.get(t.lore.id)).toMatchObject({ body: 'my draft', title: 'Draft title', revision: 3 });
    expect(recFiles(again)).toEqual([]);
    again.close();
  });

  it('keep-stored and export-copy choices: export returns the full draft, saveAsNew leaves the stored record untouched', () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'draft text', tags: ['a', 'b'] })).toThrow();
    fixWrites(t.store, 'lore_entries');
    t.store.lore.update(t.lore.id, 1, { body: 'stored text' });
    const exp = t.store.recordDrafts.exportText('lore', t.lore.id);
    expect(exp.text).toContain('draft text');
    expect(exp.text).toContain('Tags: a, b');
    expect(recFiles(t.store)).toHaveLength(1); // exporting does not discard

    const made = t.store.recordDrafts.saveAsNew('lore', t.lore.id);
    expect(made.kind).toBe('lore');
    expect(made.recordId).not.toBe(t.lore.id);
    expect(t.store.lore.get(made.recordId)).toMatchObject({ title: 'Recovered: Mira', body: 'draft text', tags: ['a', 'b'], type: 'character' });
    expect(t.store.lore.get(t.lore.id).body).toBe('stored text'); // keep-stored: the original is untouched
    expect(recFiles(t.store)).toEqual([]);
    t.store.close();
  });

  it('a scene note changed since (another revision) is a conflict too', async () => {
    const t = setup();
    t.store.sceneNotes.save(t.sceneId, 0, 'v1');
    breakWrites(t.store, 'scene_notes');
    expect(() => t.store.recordDrafts.saveSceneNote(t.sceneId, 1, 'draft v2')).toThrow();
    fixWrites(t.store, 'scene_notes');
    t.store.sceneNotes.save(t.sceneId, 1, 'other v2');
    const [item] = t.store.recordDrafts.list().items;
    expect(item).toMatchObject({ state: 'conflict', storedPreview: 'other v2' });
    await expectAppError(() => t.store.recordDrafts.apply('sceneNote', t.sceneId), 'CONFLICT');
    t.store.close();
  });
});

describe('deleted and missing records', () => {
  it('a record deleted after the failed save is neither resurrected nor dropped: restore-and-apply is explicit', async () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'text for a deleted entry' })).toThrow();
    fixWrites(t.store, 'lore_entries');
    t.store.lore.softDelete(t.lore.id);

    const again = reopen(t.store, t.dir);
    const [item] = again.recordDrafts.list().items;
    expect(item).toMatchObject({ state: 'deleted', projectLive: true });
    await expectAppError(() => again.recordDrafts.apply('lore', t.lore.id), 'NOT_FOUND');
    expect(again.lore.list(t.pid)).toEqual([]); // still deleted
    expect(recFiles(again)).toHaveLength(1);

    const r = again.recordDrafts.restoreAndApply('lore', t.lore.id);
    expect(r.revision).toBe(2);
    expect(again.lore.get(t.lore.id)).toMatchObject({ body: 'text for a deleted entry', deletedAt: null });
    expect(recFiles(again)).toEqual([]);
    again.close();
  });

  it('a deleted record can instead be kept as a new record; the original stays deleted', () => {
    const t = setup();
    breakWrites(t.store, 'brainstorm_notes');
    expect(() => t.store.recordDrafts.saveNote(t.note.id, 1, { body: 'rescued words' })).toThrow();
    fixWrites(t.store, 'brainstorm_notes');
    t.store.notes.softDelete(t.note.id);
    const made = t.store.recordDrafts.saveAsNew('note', t.note.id);
    expect(t.store.notes.get(made.recordId)).toMatchObject({ title: 'Recovered: Idea', body: 'rescued words', tags: ['plot'] });
    expect(t.store.notes.listDeleted(t.pid).map((n) => n.id)).toEqual([t.note.id]);
    expect(recFiles(t.store)).toEqual([]);
    t.store.close();
  });

  it('a permanently missing record offers save-as-new or export, and apply says so', async () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'orphan text' })).toThrow();
    fixWrites(t.store, 'lore_entries');
    t.store.db.exec('PRAGMA foreign_keys = OFF');
    t.store.db.prepare('DELETE FROM lore_entries WHERE id = ?').run(t.lore.id);
    t.store.db.exec('PRAGMA foreign_keys = ON');
    const [item] = t.store.recordDrafts.list().items;
    expect(item).toMatchObject({ state: 'missing', currentRevision: null, preview: 'orphan text' });
    await expectAppError(() => t.store.recordDrafts.apply('lore', t.lore.id), 'NOT_FOUND');
    expect(t.store.recordDrafts.exportText('lore', t.lore.id).text).toContain('orphan text');
    const made = t.store.recordDrafts.saveAsNew('lore', t.lore.id);
    expect(t.store.lore.get(made.recordId).body).toBe('orphan text');
    expect(recFiles(t.store)).toEqual([]);
    t.store.close();
  });

  it('a scene note whose scene was deleted: restore-and-apply brings the scene back and applies the note', () => {
    const t = setup();
    breakWrites(t.store, 'scene_notes');
    expect(() => t.store.recordDrafts.saveSceneNote(t.sceneId, 0, 'note for a deleted scene')).toThrow();
    fixWrites(t.store, 'scene_notes');
    t.store.documents.softDelete(t.sceneId);
    const [item] = t.store.recordDrafts.list().items;
    expect(item).toMatchObject({ kind: 'sceneNote', state: 'deleted', title: 'Opening' });
    t.store.recordDrafts.restoreAndApply('sceneNote', t.sceneId);
    expect(t.store.documents.get(t.sceneId).title).toBe('Opening');
    expect(t.store.sceneNotes.get(t.sceneId).body).toBe('note for a deleted scene');
    t.store.close();
  });

  it('restore-and-apply rolls back as a whole when the apply step fails after the restore step worked', () => {
    const t = setup();
    // Only revision-changing updates fail: deleting/restoring (no revision change) works, applying does not.
    t.store.db.exec(`CREATE TRIGGER ${FAIL}rev BEFORE UPDATE ON lore_entries WHEN NEW.revision <> OLD.revision BEGIN SELECT RAISE(ABORT, 'disk full (injected)'); END;`);
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'x' })).toThrow();
    t.store.lore.softDelete(t.lore.id);
    expect(() => t.store.recordDrafts.restoreAndApply('lore', t.lore.id)).toThrow(/disk full/);
    expect(t.store.lore.listDeleted(t.pid).map((e) => e.id)).toEqual([t.lore.id]); // restore was rolled back
    expect(recFiles(t.store)).toHaveLength(1); // and the draft is still there
    t.store.close();
  });

  it('restore-and-apply is refused for a record that is not deleted', async () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'x' })).toThrow();
    await expectAppError(() => t.store.recordDrafts.restoreAndApply('lore', t.lore.id), 'VALIDATION');
    t.store.close();
  });
});

describe('discard', () => {
  it('removes only the chosen draft and leaves the record as stored', () => {
    const t = setup();
    breakWrites(t.store, 'lore_entries');
    breakWrites(t.store, 'brainstorm_notes');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'a' })).toThrow();
    expect(() => t.store.recordDrafts.saveNote(t.note.id, 1, { body: 'b' })).toThrow();
    expect(recFiles(t.store)).toHaveLength(2);
    t.store.recordDrafts.discard('lore', t.lore.id);
    expect(recFiles(t.store)).toEqual([`note-${t.note.id}.json`]);
    fixWrites(t.store, 'lore_entries');
    expect(t.store.lore.get(t.lore.id)).toMatchObject({ body: 'Original body', revision: 1 });
    t.store.close();
  });
});

describe('recovery files are untrusted input', () => {
  const good = (t: ReturnType<typeof setup>) => {
    breakWrites(t.store, 'lore_entries');
    expect(() => t.store.recordDrafts.saveLore(t.lore.id, 1, { body: 'valid draft' })).toThrow();
    fixWrites(t.store, 'lore_entries');
  };
  const other = '11111111-1111-4111-8111-111111111111';

  it('reports corrupt, tampered, mismatched and oversized files without crashing, and still lists the valid draft', () => {
    const t = setup();
    good(t);
    const dir = recDir(t.store);
    const valid = JSON.parse(readFileSync(join(dir, `lore-${t.lore.id}.json`), 'utf8'));
    writeFileSync(join(dir, `note-${other}.json`), '{ not json');
    writeFileSync(join(dir, `lore-${other}.json`), JSON.stringify({ ...valid, recordId: other, fields: { ...valid.fields, body: 'tampered' } })); // checksum mismatch
    writeFileSync(join(dir, `sceneNote-${other}.json`), JSON.stringify({ ...valid, kind: 'sceneNote', recordId: other })); // wrong shape for kind
    writeFileSync(join(dir, `lore-22222222-2222-4222-8222-222222222222.json`), JSON.stringify({ ...valid, recordId: other })); // id differs from file name
    writeFileSync(join(dir, 'notes.txt'), 'stray');
    writeFileSync(join(dir, `note-33333333-3333-4333-8333-333333333333.json`), 'x'.repeat(2_100_000));
    writeFileSync(join(dir, `note-44444444-4444-4444-8444-444444444444.json`), JSON.stringify({ ...valid, kind: 'note', recordId: '44444444-4444-4444-8444-444444444444', baseRevision: -1, fields: { title: 't', body: 'b', tags: [] } }));

    const list = t.store.recordDrafts.list();
    expect(list.items.map((i) => i.recordId)).toEqual([t.lore.id]);
    expect(list.corrupt.map((c) => c.file).sort()).toEqual([
      `lore-22222222-2222-4222-8222-222222222222.json`, `lore-${other}.json`, `note-${other}.json`,
      'note-33333333-3333-4333-8333-333333333333.json', 'note-44444444-4444-4444-8444-444444444444.json', 'notes.txt', `sceneNote-${other}.json`
    ].sort());
    expect(list.corrupt.every((c) => c.reason.length > 0)).toBe(true);
    // reporting does not delete anything
    expect(recFiles(t.store)).toHaveLength(8);
    t.store.close();
  });

  it('removing an unreadable file is explicit, limited to the folder, and refused for valid drafts', async () => {
    const t = setup();
    good(t);
    writeFileSync(join(recDir(t.store), `note-${other}.json`), '{ broken');
    await expectAppError(() => t.store.recordJournal.discardCorrupt(`lore-${t.lore.id}.json`), 'VALIDATION');
    await expectAppError(() => t.store.recordJournal.discardCorrupt('..\\..\\catalog.sqlite'), 'VALIDATION');
    await expectAppError(() => t.store.recordJournal.discardCorrupt('../catalog.sqlite'), 'VALIDATION');
    await expectAppError(() => t.store.recordJournal.discardCorrupt('missing.json'), 'NOT_FOUND');
    t.store.recordJournal.discardCorrupt(`note-${other}.json`);
    expect(t.store.recordDrafts.list()).toMatchObject({ corrupt: [], items: [{ recordId: t.lore.id }] });
    expect(existsSync(join(t.store.dataDir, 'catalog.sqlite'))).toBe(true);
    t.store.close();
  });

  it('an interrupted temp write is ignored and removed at startup; the previous complete draft survives', () => {
    const t = setup();
    good(t);
    writeFileSync(join(recDir(t.store), `.lore-${t.lore.id}.json.abc123.tmp`), '{"half');
    const again = reopen(t.store, t.dir);
    expect(recFiles(again)).toEqual([`lore-${t.lore.id}.json`]);
    expect(again.recordDrafts.list()).toMatchObject({ corrupt: [], items: [{ recordId: t.lore.id, state: 'pending' }] });
    again.close();
  });
});
