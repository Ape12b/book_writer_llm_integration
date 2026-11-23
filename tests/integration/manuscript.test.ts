import { afterEach, describe, expect, it } from 'vitest';
import { extractText } from '@nocturne/domain';
import { createDemoProject, openStore } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore } from './helpers';

afterEach(cleanupTempDirs);

function projectWithScenes() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'Book' });
  const ch1 = created.firstDocumentId;
  const ch2 = store.documents.create({ projectId: created.project.id, kind: 'chapter', parentId: null, title: 'Two', editorJson: doc('two') });
  const s1 = store.documents.create({ projectId: created.project.id, kind: 'scene', parentId: ch1, title: 'S1', editorJson: doc('one') });
  const s2 = store.documents.create({ projectId: created.project.id, kind: 'scene', parentId: ch1, title: 'S2', editorJson: doc('two words') });
  return { store, dir, project: created.project, libraryItemId: created.libraryItemId, ch1, ch2: ch2.id, s1: s1.id, s2: s2.id };
}

describe('outline structure (W02)', () => {
  it('returns chapters in order, each followed by its scenes, without bodies', () => {
    const p = projectWithScenes();
    expect(p.store.documents.outline(p.project.id).map((o) => o.title)).toEqual(['Chapter 1', 'S1', 'S2', 'Two']);
    expect('editorJson' in p.store.documents.outline(p.project.id)[0]!).toBe(false);
    p.store.close();
  });

  it('reorders by changing order only: ids and content revisions stay the same', () => {
    const p = projectWithScenes();
    const before = p.store.documents.get(p.s1);
    p.store.documents.move(p.s2, p.ch1, 0);
    const o = p.store.documents.outline(p.project.id);
    expect(o.map((x) => x.title)).toEqual(['Chapter 1', 'S2', 'S1', 'Two']);
    expect(p.store.documents.get(p.s1).revision).toBe(before.revision);
    p.store.documents.move(p.ch2, null, 0);
    expect(p.store.documents.outline(p.project.id).map((x) => x.title)).toEqual(['Two', 'Chapter 1', 'S2', 'S1']);
    expect(p.store.documents.outline(p.project.id).map((x) => x.id).sort()).toEqual([p.ch1, p.ch2, p.s1, p.s2].sort());
    p.store.close();
  });

  it('moves a scene to another chapter and rejects invalid structure', async () => {
    const p = projectWithScenes();
    p.store.documents.move(p.s1, p.ch2, 5);
    const o = p.store.documents.outline(p.project.id);
    expect(o.find((x) => x.id === p.s1)!.parentId).toBe(p.ch2);
    await expectAppError(() => p.store.documents.move(p.ch2, p.ch1, 0), 'VALIDATION');
    await expectAppError(() => p.store.documents.move(p.s1, null, 0), 'VALIDATION');
    await expectAppError(() => p.store.documents.move(p.s1, p.s2, 0), 'VALIDATION');
    p.store.close();
  });

  it('renames without touching the content revision, so an open editor can still save', () => {
    const p = projectWithScenes();
    const rev = p.store.documents.get(p.s1).revision;
    p.store.documents.rename(p.s1, '  Renamed  ');
    expect(p.store.documents.get(p.s1).title).toBe('Renamed');
    const saved = p.store.documentService.save({ id: p.s1, expectedRevision: rev, editorJson: doc('after rename') });
    expect(saved.revision).toBe(rev + 1);
    expect(saved.title).toBe('Renamed');
    p.store.close();
  });

  it('rejects empty and overlong titles', async () => {
    const p = projectWithScenes();
    await expectAppError(() => p.store.documents.rename(p.s1, '   '), 'VALIDATION');
    await expectAppError(() => p.store.documents.rename(p.s1, 'x'.repeat(301)), 'VALIDATION');
    p.store.close();
  });

  it('deletes recoverably: a chapter takes its scenes and restoring brings them back with content', () => {
    const p = projectWithScenes();
    const ids = p.store.documents.softDelete(p.ch1);
    expect(ids.sort()).toEqual([p.ch1, p.s1, p.s2].sort());
    expect(p.store.documents.outline(p.project.id).map((x) => x.title)).toEqual(['Two']);
    expect(p.store.documents.listDeleted(p.project.id).length).toBe(3);
    const restored = p.store.documents.restore(p.ch1);
    expect(restored.sort()).toEqual([p.ch1, p.s1, p.s2].sort());
    expect(p.store.documents.outline(p.project.id).map((x) => x.title)).toEqual(['Two', 'Chapter 1', 'S1', 'S2']);
    expect(extractText(p.store.documents.get(p.s2).editorJson)).toBe('two words');
    p.store.close();
  });

  it('restoring a scene needs its chapter first', async () => {
    const p = projectWithScenes();
    p.store.documents.softDelete(p.s1);
    p.store.documents.softDelete(p.ch1);
    await expectAppError(() => p.store.documents.restore(p.s1), 'VALIDATION');
    p.store.documents.restore(p.ch1);
    p.store.documents.restore(p.s1);
    expect(p.store.documents.outline(p.project.id).map((x) => x.title).sort()).toEqual(['Chapter 1', 'S1', 'S2', 'Two']);
    p.store.close();
  });

  it('keeps order, structure and content after the app restarts', () => {
    const p = projectWithScenes();
    p.store.documents.move(p.s2, p.ch1, 0);
    p.store.documents.rename(p.ch2, 'Second');
    p.store.close();
    const again = openStore(p.dir);
    expect(again.documents.outline(p.project.id).map((x) => x.title)).toEqual(['Chapter 1', 'S2', 'S1', 'Second']);
    expect(extractText(again.documents.get(p.s2).editorJson)).toBe('two words');
    again.close();
  });

  it('searches titles and text case-insensitively, in outline order, and ignores deleted documents', () => {
    const p = projectWithScenes();
    expect(p.store.documents.search(p.project.id, 'WORDS').map((h) => h.title)).toEqual(['S2']);
    expect(p.store.documents.search(p.project.id, 'two').map((h) => h.title)).toEqual(['S2', 'Two']);
    expect(p.store.documents.search(p.project.id, 'chapter 1')[0]!.title).toBe('Chapter 1');
    p.store.documents.softDelete(p.s2);
    expect(p.store.documents.search(p.project.id, 'words')).toEqual([]);
    expect(p.store.documents.search(p.project.id, '   ')).toEqual([]);
    p.store.close();
  });
});

describe('authored Library entry and preview (L10)', () => {
  it('lists the authored entry from project data, with the same word count as the documents', () => {
    const p = projectWithScenes();
    const list = p.store.library.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'authored', projectId: p.project.id, wordCount: 1 + 1 + 2 });
    p.store.close();
  });

  it('previews the saved revision in manuscript order and never the unsaved editor text', () => {
    const p = projectWithScenes();
    p.store.documentService.save({ id: p.s1, expectedRevision: 1, editorJson: doc('saved text') });
    const pv = p.store.library.authoredPreview(p.libraryItemId);
    expect(pv.sections.map((s) => s.title)).toEqual(['Chapter 1', 'S1', 'S2', 'Two']);
    expect(extractText(pv.sections[1]!.editorJson)).toBe('saved text');
    expect(pv.sections[1]!.revision).toBe(2);
    // A failed save leaves the journal draft but the preview still shows the committed revision.
    p.store.db.exec("CREATE TRIGGER fail_rev BEFORE INSERT ON document_revisions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => p.store.documentService.save({ id: p.s1, expectedRevision: 2, editorJson: doc('unsaved') })).toThrow();
    expect(extractText(p.store.library.authoredPreview(p.libraryItemId).sections[1]!.editorJson)).toBe('saved text');
    p.store.close();
  });

  it('follows rename and reorder, and leaves out deleted documents', () => {
    const p = projectWithScenes();
    p.store.projects.update(p.project.id, 1, { title: 'New Title' });
    p.store.documents.move(p.ch2, null, 0);
    p.store.documents.softDelete(p.s1);
    const pv = p.store.library.authoredPreview(p.libraryItemId);
    expect(pv.item.title).toBe('New Title');
    expect(pv.sections.map((s) => s.title)).toEqual(['Two', 'Chapter 1', 'S2']);
    p.store.close();
  });

  it('rejects unknown items and flags sample projects', async () => {
    const { store } = newStore();
    await expectAppError(() => store.library.authoredPreview('missing'), 'NOT_FOUND');
    createDemoProject(store);
    expect(store.library.list()[0]!.projectOrigin).toBe('demo');
    store.close();
  });
});

describe('recovery as a copy', () => {
  it('keeps a stale draft as a new chapter and removes the draft', async () => {
    const p = projectWithScenes();
    p.store.documentService.save({ id: p.s1, expectedRevision: 1, editorJson: doc('newer') });
    // Draft based on revision 1 (stale now): a direct restore conflicts, the copy does not.
    p.store.journal.write({ documentId: p.s1, projectId: p.project.id, baseRevision: 1, title: 'S1', editorJson: doc('old draft') });
    await expectAppError(() => p.store.documentService.recover(p.s1), 'CONFLICT');
    const copy = p.store.documentService.restoreAsCopy(p.s1);
    expect(copy.title).toBe('Recovered: S1');
    expect(extractText(copy.editorJson)).toBe('old draft');
    expect(p.store.journal.read(p.s1)).toBeNull();
    expect(extractText(p.store.documents.get(p.s1).editorJson)).toBe('newer');
    p.store.close();
  });

  it('keeps a draft of a deleted document available as a copy', () => {
    const p = projectWithScenes();
    p.store.journal.write({ documentId: p.s2, projectId: p.project.id, baseRevision: 1, title: 'S2', editorJson: doc('lost words') });
    p.store.documents.softDelete(p.s2);
    expect(p.store.documentService.pendingDrafts().map((d) => d.documentId)).toEqual([p.s2]);
    const copy = p.store.documentService.restoreAsCopy(p.s2);
    expect(extractText(copy.editorJson)).toBe('lost words');
    p.store.close();
  });
});
