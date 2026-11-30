import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractText } from '@nocturne/domain';
import { MIGRATIONS, migrate, openDb, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore, tempDir } from './helpers';

afterEach(cleanupTempDirs);

function setup() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'Book' });
  const scene = store.documents.create({ projectId: created.project.id, kind: 'scene', parentId: created.firstDocumentId, title: 'Opening', editorJson: doc('hello') });
  return { store, dir, pid: created.project.id, chapterId: created.firstDocumentId, sceneId: scene.id };
}
const counts = (s: Store, pid: string) => ({
  lore: s.lore.list(pid).length,
  deletedLore: s.lore.listDeleted(pid).length,
  notes: s.notes.list(pid).length,
  docs: s.documents.outline(pid).length,
  promotions: (s.db.prepare('SELECT count(*) AS n FROM promotions').get() as { n: number }).n
});

describe('migration 2 (W04/W05 schema)', () => {
  it('upgrades a version 1 database in place, keeps its data and takes a pre-migration copy', () => {
    // Build a real v1 database with data (current schema minus the version 2 tables), then open it with the current app code.
    const dir2 = join(tempDir(), 'data');
    const first = openStore(dir2);
    const p = first.projects.create({ title: 'Old book' });
    first.documents.create({ projectId: p.project.id, kind: 'scene', parentId: p.firstDocumentId, title: 'S', editorJson: doc('kept') });
    first.db.exec('DROP TABLE bookmarks; DROP TABLE reader_state; DROP TABLE import_jobs; DROP TABLE collection_items; DROP TABLE collections; ALTER TABLE library_items DROP COLUMN last_opened_at; ALTER TABLE library_items DROP COLUMN removed_kind; ALTER TABLE source_files DROP COLUMN original_modified_at; ALTER TABLE source_files DROP COLUMN metadata_json;');
    first.db.exec('DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; DROP TABLE source_grants; DROP TABLE assistant_profiles; DROP TABLE connections; DROP TABLE conversion_reports; DROP TABLE promotions; DROP TABLE entity_links; DROP TABLE scene_notes; DROP TABLE brainstorm_notes; DROP TABLE lore_entries; PRAGMA user_version = 1');
    first.close();

    const upgraded = openStore(dir2);
    expect(upgraded.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(upgraded.projects.list().map((x) => x.title)).toEqual(['Old book']);
    expect(upgraded.documents.outline(p.project.id).map((o) => o.title)).toEqual(['Chapter 1', 'S']);
    expect(upgraded.lore.create({ projectId: p.project.id, type: 'place', title: 'New' }).title).toBe('New');
    expect(readdirSync(join(dir2, 'backups')).some((f) => f.startsWith('pre-migration-v1-'))).toBe(true);
    upgraded.close();
  });

  it('rolls back a failing version 2 migration and leaves version 1 untouched', async () => {
    const db = openDb(join(tempDir(), 'm.sqlite'));
    migrate(db, undefined, [MIGRATIONS[0]!]);
    const broken = { ...MIGRATIONS[1]!, sql: MIGRATIONS[1]!.sql + '\nCREATE TABLE lore_entries (id TEXT);' };
    await expectAppError(() => migrate(db, undefined, [MIGRATIONS[0]!, broken]), 'STORAGE');
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('lore_entries','promotions','entity_links')").all()).toEqual([]);
    db.close();
  });
});

describe('typed lore (W04)', () => {
  it('creates every lore type, normalizes aliases and tags, and survives a restart', () => {
    const t = setup();
    for (const type of ['character', 'place', 'organization', 'object', 'event', 'concept'] as const) {
      t.store.lore.create({ projectId: t.pid, type, title: `A ${type}` });
    }
    const mira = t.store.lore.create({
      projectId: t.pid, type: 'character', title: ' Mira Vale ', aliases: ['The Owl Keeper', 'the owl keeper', ' Mira '],
      tags: ['protagonist', 'Protagonist', 'keeper'], body: 'Keeper of the lantern tower.'
    });
    const custom = t.store.lore.create({ projectId: t.pid, type: 'custom', customType: ' Spell ', title: 'Moonlight' });
    expect(mira).toMatchObject({ title: 'Mira Vale', aliases: ['The Owl Keeper', 'Mira'], tags: ['protagonist', 'keeper'], revision: 1, entityId: null });
    expect(custom).toMatchObject({ type: 'custom', customType: 'Spell' });
    t.store.close();

    const again = openStore(t.dir);
    expect(again.lore.get(mira.id)).toEqual(mira);
    expect(again.lore.list(t.pid)).toHaveLength(8);
    again.close();
  });

  it('rejects invalid input without writing anything', async () => {
    const t = setup();
    await expectAppError(() => t.store.lore.create({ projectId: t.pid, type: 'character', title: '   ' }), 'VALIDATION');
    await expectAppError(() => t.store.lore.create({ projectId: t.pid, type: 'dragon' as never, title: 'x' }), 'VALIDATION');
    await expectAppError(() => t.store.lore.create({ projectId: t.pid, title: 'no type' }), 'VALIDATION');
    await expectAppError(() => t.store.lore.create({ projectId: t.pid, type: 'place', title: 'x', body: 'y'.repeat(200_001) }), 'VALIDATION');
    await expectAppError(() => t.store.lore.create({ projectId: '11111111-1111-4111-8111-111111111111', type: 'place', title: 'x' }), 'NOT_FOUND');
    expect(counts(t.store, t.pid).lore).toBe(0);
    t.store.close();
  });

  it('searches title, alias, body and tags and filters by type and tag', () => {
    const t = setup();
    const mira = t.store.lore.create({ projectId: t.pid, type: 'character', title: 'Mira Vale', aliases: ['Owl Keeper'], tags: ['protagonist'], body: 'Lantern bearer' });
    const tower = t.store.lore.create({ projectId: t.pid, type: 'place', title: 'Lantern Tower', tags: ['setting'], body: 'Where the owl sleeps' });
    const ids = (f: Parameters<Store['lore']['list']>[1]) => t.store.lore.list(t.pid, f).map((e) => e.id);
    expect(ids({ query: 'owl keeper' })).toEqual([mira.id]);
    expect(ids({ query: 'OWL' }).sort()).toEqual([mira.id, tower.id].sort());
    expect(ids({ query: 'lantern' })).toHaveLength(2);
    expect(ids({ query: 'lantern', type: 'place' })).toEqual([tower.id]);
    expect(ids({ tag: 'PROTAGONIST' })).toEqual([mira.id]);
    expect(ids({ query: 'place' })).toEqual([tower.id]); // type label is searchable
    expect(ids({ query: 'nothing here' })).toEqual([]);
    expect(t.store.lore.list(t.pid).map((e) => e.title)).toEqual(['Lantern Tower', 'Mira Vale']);
    t.store.close();
  });

  it('updates with an expected revision and reports a conflict without overwriting', async () => {
    const t = setup();
    const e = t.store.lore.create({ projectId: t.pid, type: 'place', title: 'Tower', body: 'v1' });
    const e2 = t.store.lore.update(e.id, 1, { body: 'v2', type: 'custom', customType: 'Ruin' });
    expect(e2).toMatchObject({ revision: 2, body: 'v2', type: 'custom', customType: 'Ruin', title: 'Tower' });
    const details = await expectAppError(() => t.store.lore.update(e.id, 1, { body: 'stale write' }), 'CONFLICT');
    expect(details.currentRevision).toBe(2);
    expect(t.store.lore.get(e.id).body).toBe('v2');
    await expectAppError(() => t.store.lore.update(e.id, 2, { title: '' }), 'VALIDATION');
    expect(t.store.lore.get(e.id).revision).toBe(2);
    t.store.close();
  });

  it('delete is recoverable and keeps links and provenance', () => {
    const t = setup();
    const e = t.store.lore.create({ projectId: t.pid, type: 'place', title: 'Tower' });
    t.store.links.add({ type: 'lore', id: e.id }, { type: 'document', id: t.sceneId });
    t.store.lore.softDelete(e.id);
    expect(t.store.lore.list(t.pid)).toHaveLength(0);
    expect(t.store.lore.listDeleted(t.pid).map((x) => x.id)).toEqual([e.id]);
    const link = t.store.links.list('document', t.sceneId)[0]!;
    expect(link).toMatchObject({ otherTitle: 'Tower', otherDeleted: true, evidence: true });
    t.store.lore.restore(e.id);
    expect(t.store.links.list('document', t.sceneId)[0]!.otherDeleted).toBe(false);
    t.store.close();
  });

  it('a failed write leaves nothing behind (transaction)', () => {
    const t = setup();
    t.store.db.exec("CREATE TRIGGER fail_lore BEFORE UPDATE ON lore_entries BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END");
    const e = t.store.lore.create({ projectId: t.pid, type: 'place', title: 'Tower', body: 'safe' });
    expect(() => t.store.lore.update(e.id, 1, { body: 'lost?' })).toThrow();
    expect(t.store.lore.get(e.id)).toMatchObject({ body: 'safe', revision: 1 });
    t.store.close();
  });
});

describe('brainstorm notes (W05)', () => {
  it('creates, searches, edits with revision checks, deletes recoverably and survives restart', async () => {
    const t = setup();
    const a = t.store.notes.create({ projectId: t.pid, title: 'What if the owl lies', body: 'twist idea', tags: ['twist'] });
    const b = t.store.notes.create({ projectId: t.pid, title: 'Names', body: 'list of names' });
    expect(t.store.notes.list(t.pid, { query: 'owl' }).map((n) => n.id)).toEqual([a.id]);
    expect(t.store.notes.list(t.pid, { tag: 'TWIST' }).map((n) => n.id)).toEqual([a.id]);
    expect(t.store.notes.list(t.pid, { query: 'names list' }).map((n) => n.id)).toEqual([b.id]);
    t.store.notes.update(a.id, 1, { body: 'edited' });
    await expectAppError(() => t.store.notes.update(a.id, 1, { body: 'stale' }), 'CONFLICT');
    t.store.notes.softDelete(b.id);
    expect(t.store.notes.listDeleted(t.pid).map((n) => n.id)).toEqual([b.id]);
    t.store.close();
    const again = openStore(t.dir);
    expect(again.notes.get(a.id)).toMatchObject({ body: 'edited', revision: 2, tags: ['twist'] });
    expect(again.notes.list(t.pid).map((n) => n.id)).toEqual([a.id]);
    again.notes.restore(b.id);
    expect(again.notes.list(t.pid)).toHaveLength(2);
    again.close();
  });
});

describe('scene notes', () => {
  it('saves per document with a revision check and survives restart', async () => {
    const t = setup();
    expect(t.store.sceneNotes.get(t.sceneId)).toEqual({ documentId: t.sceneId, body: '', revision: 0, updatedAt: null });
    const n1 = t.store.sceneNotes.save(t.sceneId, 0, 'Remember the lantern.');
    expect(n1).toMatchObject({ revision: 1, body: 'Remember the lantern.' });
    await expectAppError(() => t.store.sceneNotes.save(t.sceneId, 0, 'stale first write'), 'CONFLICT');
    const n2 = t.store.sceneNotes.save(t.sceneId, 1, 'Remember the lantern. And the owl.');
    expect(n2.revision).toBe(2);
    await expectAppError(() => t.store.sceneNotes.save('11111111-1111-4111-8111-111111111111', 0, 'x'), 'NOT_FOUND');
    t.store.close();
    const again = openStore(t.dir);
    expect(again.sceneNotes.get(t.sceneId).body).toBe('Remember the lantern. And the owl.');
    again.close();
  });
});

describe('links and backlinks', () => {
  it('stores one record per pair that both endpoints see, and is idempotent from either side', () => {
    const t = setup();
    const mira = t.store.lore.create({ projectId: t.pid, type: 'character', title: 'Mira' });
    const tower = t.store.lore.create({ projectId: t.pid, type: 'place', title: 'Tower' });
    t.store.links.add({ type: 'lore', id: mira.id }, { type: 'lore', id: tower.id }, 'lives in');
    t.store.links.add({ type: 'lore', id: tower.id }, { type: 'lore', id: mira.id });
    t.store.links.add({ type: 'lore', id: mira.id }, { type: 'lore', id: tower.id });
    expect((t.store.db.prepare('SELECT count(*) AS n FROM entity_links').get() as { n: number }).n).toBe(1);
    const fromMira = t.store.links.list('lore', mira.id);
    const fromTower = t.store.links.list('lore', tower.id);
    expect(fromMira).toHaveLength(1);
    expect(fromMira[0]).toMatchObject({ otherId: tower.id, otherTitle: 'Tower', otherKind: 'Place', label: 'lives in', evidence: false });
    expect(fromTower[0]).toMatchObject({ otherId: mira.id, otherTitle: 'Mira', otherKind: 'Character' });
    expect(fromMira[0]!.id).toBe(fromTower[0]!.id);
    t.store.close();
  });

  it('links lore to scenes and chapters as evidence, visible from the manuscript side', () => {
    const t = setup();
    const mira = t.store.lore.create({ projectId: t.pid, type: 'character', title: 'Mira' });
    t.store.links.add({ type: 'document', id: t.sceneId }, { type: 'lore', id: mira.id });
    t.store.links.add({ type: 'lore', id: mira.id }, { type: 'document', id: t.chapterId });
    expect(t.store.links.list('document', t.sceneId)[0]).toMatchObject({ otherType: 'lore', otherTitle: 'Mira', evidence: true, otherDeleted: false });
    expect(t.store.links.list('lore', mira.id).map((l) => l.otherTitle).sort()).toEqual(['Chapter 1', 'Opening']);
    t.store.close();
  });

  it('rejects self links, chapter-to-chapter links, missing or deleted endpoints and links across projects', async () => {
    const t = setup();
    const other = t.store.projects.create({ title: 'Other' });
    const mira = t.store.lore.create({ projectId: t.pid, type: 'character', title: 'Mira' });
    const foreign = t.store.lore.create({ projectId: other.project.id, type: 'character', title: 'Foreign' });
    const gone = t.store.notes.create({ projectId: t.pid, title: 'Gone' });
    t.store.notes.softDelete(gone.id);
    await expectAppError(() => t.store.links.add({ type: 'lore', id: mira.id }, { type: 'lore', id: mira.id }), 'VALIDATION');
    await expectAppError(() => t.store.links.add({ type: 'document', id: t.sceneId }, { type: 'document', id: t.chapterId }), 'VALIDATION');
    await expectAppError(() => t.store.links.add({ type: 'lore', id: mira.id }, { type: 'lore', id: foreign.id }), 'VALIDATION');
    await expectAppError(() => t.store.links.add({ type: 'lore', id: mira.id }, { type: 'note', id: gone.id }), 'NOT_FOUND');
    await expectAppError(() => t.store.links.add({ type: 'lore', id: mira.id }, { type: 'lore', id: '11111111-1111-4111-8111-111111111111' }), 'NOT_FOUND');
    await expectAppError(() => t.store.links.add({ type: 'lore', id: mira.id }, { type: 'bogus' as never, id: mira.id }), 'VALIDATION');
    expect((t.store.db.prepare('SELECT count(*) AS n FROM entity_links').get() as { n: number }).n).toBe(0);
    t.store.close();
  });

  it('keeps the link and the title when a scene is deleted, and removing is explicit', () => {
    const t = setup();
    const mira = t.store.lore.create({ projectId: t.pid, type: 'character', title: 'Mira' });
    t.store.links.add({ type: 'lore', id: mira.id }, { type: 'document', id: t.sceneId });
    t.store.documents.softDelete(t.sceneId);
    const l = t.store.links.list('lore', mira.id)[0]!;
    expect(l).toMatchObject({ otherTitle: 'Opening', otherDeleted: true });
    t.store.documents.restore(t.sceneId);
    expect(t.store.links.list('lore', mira.id)[0]!.otherDeleted).toBe(false);
    t.store.links.remove(l.id);
    expect(t.store.links.list('lore', mira.id)).toEqual([]);
    expect(() => t.store.links.remove(l.id)).toThrow();
    t.store.close();
  });
});

describe('explicit promotion with provenance (W05)', () => {
  it('promotes a note to a lore entry: copies content, records provenance, leaves the note untouched', () => {
    const t = setup();
    const note = t.store.notes.create({ projectId: t.pid, title: 'The Keeper', body: 'Guards the tower.', tags: ['npc'] });
    const r = t.store.promotions.promote(note.id, { kind: 'lore', type: 'character' });
    expect(r.created).toBe(true);
    const entry = t.store.lore.get(r.promotion.targetId);
    expect(entry).toMatchObject({ title: 'The Keeper', body: 'Guards the tower.', tags: ['npc'], type: 'character' });
    expect(r.promotion).toMatchObject({ noteId: note.id, noteTitle: 'The Keeper', noteRevision: 1, targetKind: 'lore', targetTitle: 'The Keeper', noteDeleted: false, targetDeleted: false });
    expect(t.store.notes.get(note.id)).toEqual(note); // not modified, not deleted
    expect(t.store.promotions.forTarget('lore', entry.id)).toEqual([r.promotion]);
    expect(t.store.promotions.forNote(note.id)).toEqual([r.promotion]);
    t.store.close();
  });

  it('does not duplicate on repeat, double submit or after a restart, even with different options', () => {
    const t = setup();
    const note = t.store.notes.create({ projectId: t.pid, title: 'Idea', body: 'one\n\ntwo' });
    const first = t.store.promotions.promote(note.id, { kind: 'lore', type: 'concept' });
    const before = counts(t.store, t.pid);
    const again = t.store.promotions.promote(note.id, { kind: 'lore', type: 'place', title: 'Another title' });
    expect(again.created).toBe(false);
    expect(again.promotion.id).toBe(first.promotion.id);
    expect(counts(t.store, t.pid)).toEqual(before);
    t.store.close();

    const reopened = openStore(t.dir);
    const third = reopened.promotions.promote(note.id, { kind: 'lore', type: 'concept' });
    expect(third).toEqual({ created: false, promotion: first.promotion });
    expect(counts(reopened, t.pid)).toEqual(before);
    // Promoting to the other destination kind is a separate, explicit action and is allowed once.
    const scene = reopened.promotions.promote(note.id, { kind: 'scene', chapterId: t.chapterId });
    expect(scene.created).toBe(true);
    expect(reopened.promotions.promote(note.id, { kind: 'scene', chapterId: t.chapterId }).created).toBe(false);
    expect(counts(reopened, t.pid)).toEqual({ ...before, docs: before.docs + 1, promotions: before.promotions + 1 });
    reopened.close();
  });

  it('promotes a note to a scene inside the chosen chapter with the note text as paragraphs', () => {
    const t = setup();
    const note = t.store.notes.create({ projectId: t.pid, title: 'Night scene', body: 'The owl wakes.\n\nThe lantern flickers.' });
    const r = t.store.promotions.promote(note.id, { kind: 'scene', chapterId: t.chapterId });
    const scene = t.store.documents.get(r.promotion.targetId);
    expect(scene).toMatchObject({ kind: 'scene', parentId: t.chapterId, title: 'Night scene', projectId: t.pid });
    expect(extractText(scene.editorJson)).toBe('The owl wakes.\nThe lantern flickers.');
    expect(new Set(scene.editorJson.content.map((n) => n.attrs?.id)).size).toBe(2);
    expect(t.store.documents.listRevisions(scene.id)).toHaveLength(1);
    t.store.close();
  });

  it('is atomic: a failure while recording provenance leaves no lore entry or scene behind', () => {
    const t = setup();
    const note = t.store.notes.create({ projectId: t.pid, title: 'Atomic', body: 'x' });
    t.store.db.exec("CREATE TRIGGER fail_prom BEFORE INSERT ON promotions BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END");
    const before = counts(t.store, t.pid);
    expect(() => t.store.promotions.promote(note.id, { kind: 'lore', type: 'place' })).toThrow();
    expect(() => t.store.promotions.promote(note.id, { kind: 'scene', chapterId: t.chapterId })).toThrow();
    expect(counts(t.store, t.pid)).toEqual(before);
    t.store.db.exec('DROP TRIGGER fail_prom');
    expect(t.store.promotions.promote(note.id, { kind: 'lore', type: 'place' }).created).toBe(true);
    t.store.close();
  });

  it('refuses invalid destinations and deleted notes, and reports a deleted target on repeat instead of recreating it', async () => {
    const t = setup();
    const other = t.store.projects.create({ title: 'Other' });
    const note = t.store.notes.create({ projectId: t.pid, title: 'N', body: 'b' });
    await expectAppError(() => t.store.promotions.promote(note.id, { kind: 'scene', chapterId: t.sceneId }), 'VALIDATION'); // a scene is not a chapter
    await expectAppError(() => t.store.promotions.promote(note.id, { kind: 'scene', chapterId: other.firstDocumentId }), 'VALIDATION');
    await expectAppError(() => t.store.promotions.promote(note.id, { kind: 'lore', type: 'nope' as never }), 'VALIDATION');
    await expectAppError(() => t.store.promotions.promote(note.id, { kind: 'wat' } as never), 'VALIDATION');
    expect(counts(t.store, t.pid)).toMatchObject({ lore: 0, promotions: 0, docs: 2 });
    const r = t.store.promotions.promote(note.id, { kind: 'lore', type: 'concept' });
    t.store.lore.softDelete(r.promotion.targetId);
    const again = t.store.promotions.promote(note.id, { kind: 'lore', type: 'concept' });
    expect(again.created).toBe(false);
    expect(again.promotion.targetDeleted).toBe(true);
    expect(counts(t.store, t.pid)).toMatchObject({ lore: 0, deletedLore: 1 });
    t.store.notes.softDelete(note.id);
    await expectAppError(() => t.store.promotions.promote(note.id, { kind: 'scene', chapterId: t.chapterId }), 'NOT_FOUND');
    expect(t.store.promotions.forTarget('lore', r.promotion.targetId)[0]).toMatchObject({ noteDeleted: true, noteTitle: 'N' });
    t.store.close();
  });
});

describe('backup includes the new records', () => {
  it('a backup copy opens with lore, notes, links and promotions intact', () => {
    const t = setup();
    const note = t.store.notes.create({ projectId: t.pid, title: 'N', body: 'b' });
    const p = t.store.promotions.promote(note.id, { kind: 'lore', type: 'concept' });
    t.store.links.add({ type: 'lore', id: p.promotion.targetId }, { type: 'document', id: t.sceneId });
    t.store.sceneNotes.save(t.sceneId, 0, 'scene note');
    const dest = join(tempDir(), 'bk');
    t.store.backup(dest);
    t.store.close();
    const copy = openStore(dest);
    expect(copy.lore.get(p.promotion.targetId).title).toBe('N');
    expect(copy.links.list('document', t.sceneId)).toHaveLength(1);
    expect(copy.promotions.forNote(note.id)).toHaveLength(1);
    expect(copy.sceneNotes.get(t.sceneId).body).toBe('scene note');
    copy.close();
  });
});
