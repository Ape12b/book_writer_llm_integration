// Inline lore mentions through the real store (NF-09, refinement task 11): the author's surface text survives saving, restarts, recovery,
// lore rename/re-alias/delete, search, the Library preview, the knowledge extractor and exports. Mention nodes are produced the way the
// editor produces them ({ type: 'loreMention', attrs: { loreId, text } }).
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildLoreIndex, countWords, describeMentionTarget, extractMentions, extractText, loreLookup, mentionNode, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { ExportService, ZipArchive, convertDocx } from '@nocturne/documents';
import { loadExportManuscript, openStore } from '@nocturne/storage';
import { extractSource } from '../../packages/ai/src/knowledge/extract';
import { cleanupTempDirs, newStore, tempDir } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const para = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c });
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });

function world() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'The Lantern Gate', author: 'A. Writer' });
  const projectId = created.project.id;
  const lore = store.lore.create({ projectId, type: 'character', title: 'Sparrow the Keeper', aliases: ['Sparrow', 'the old keeper'] });
  const scene = store.documents.create({ projectId, kind: 'scene', parentId: created.firstDocumentId, title: 'Dusk', editorJson: docOf(para(t('start'))) });
  const body = (): EditorDoc => docOf(para(t('Late, '), mentionNode(lore.id, 'Sparrow'), t(' lit the lamp.')), para(mentionNode(lore.id, 'the old keeper'), t(' waited.')));
  return { store, dir, projectId, chapterId: created.firstDocumentId, lore, sceneId: scene.id, body, libraryItemId: created.libraryItemId };
}
const EXPECTED = 'Late, Sparrow lit the lamp.\nthe old keeper waited.';

describe('saving and reloading', () => {
  it('stores the structured document unchanged, derives text and word count from the surface text, and survives a restart', () => {
    const w = world();
    const saved = w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    expect(saved.derivedText).toBe(EXPECTED);
    expect(saved.wordCount).toBe(countWords(EXPECTED));
    expect(saved.wordCount).toBe(9);
    w.store.close();
    const again = openStore(w.dir);
    const d = again.documents.get(w.sceneId);
    expect(JSON.stringify(d.editorJson)).toContain(`"type":"loreMention","attrs":{"loreId":"${w.lore.id}","text":"Sparrow"}`);
    expect(d.derivedText).toBe(EXPECTED);
    expect(extractText(d.editorJson)).toBe(EXPECTED);
    again.close();
  });

  it('documents without mentions keep their text and counts', () => {
    const w = world();
    const d = w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: docOf(para(t('plain words only'))) });
    expect(d.derivedText).toBe('plain words only');
    expect(d.wordCount).toBe(3);
    w.store.close();
  });

  it('search finds the surface text and not the canonical title or the id', () => {
    const w = world();
    w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    expect(w.store.documents.search(w.projectId, 'old keeper waited').map((h) => h.title)).toEqual(['Dusk']);
    expect(w.store.documents.search(w.projectId, 'Keeper Sparrow')).toEqual([]);
    expect(w.store.documents.search(w.projectId, w.lore.id)).toEqual([]);
    w.store.close();
  });
});

describe('lore changes never touch manuscript text', () => {
  it('rename, re-alias, delete and restore leave the document, its revision, text and exports unchanged; only the described target changes', () => {
    const w = world();
    w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    const before = w.store.documents.get(w.sceneId);
    const lookup = () => loreLookup(buildLoreIndex([...w.store.lore.list(w.projectId), ...w.store.lore.listDeleted(w.projectId)]));
    const node = { loreId: w.lore.id, text: 'Sparrow' };

    expect(describeMentionTarget(node, lookup())).toMatchObject({ state: 'live', canonicalTitle: 'Sparrow the Keeper', surfaceMatchesCanonical: false });
    const renamed = w.store.lore.update(w.lore.id, w.lore.revision, { title: 'Warden Sparrow Vale', aliases: ['Warden'] });
    expect(describeMentionTarget(node, lookup())).toMatchObject({ state: 'live', canonicalTitle: 'Warden Sparrow Vale' });
    w.store.lore.softDelete(w.lore.id);
    expect(describeMentionTarget(node, lookup())).toMatchObject({ state: 'deleted', canonicalTitle: 'Warden Sparrow Vale' });
    w.store.lore.restore(w.lore.id);
    expect(renamed.revision).toBe(2);

    const after = w.store.documents.get(w.sceneId);
    expect(after.revision).toBe(before.revision);
    expect(after.editorJson).toEqual(before.editorJson);
    expect(after.derivedText).toBe(EXPECTED);
    w.store.close();
  });

  it('a mention of an entry that does not exist in the project is reported missing, and its text stays', () => {
    const w = world();
    const ghost = randomUUID();
    const d = w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: docOf(para(t('See '), mentionNode(ghost, 'Ghost Lantern'), t('.'))) });
    expect(d.derivedText).toBe('See Ghost Lantern.');
    const idx = buildLoreIndex(w.store.lore.list(w.projectId));
    expect(describeMentionTarget({ loreId: ghost, text: 'Ghost Lantern' }, loreLookup(idx))).toMatchObject({ state: 'missing' });
    const ex = extractMentions(d.editorJson, { documentId: d.id, revision: d.revision, deletedAt: null }, idx);
    expect(ex.mentions.map((m) => [m.kind, m.targetState, m.matchedText])).toEqual([['explicit', 'missing', 'Ghost Lantern']]);
    w.store.close();
  });
});

describe('recovery drafts', () => {
  it('a recovery draft with mentions round-trips, restores as the document, and survives the mentioned lore being deleted meanwhile', () => {
    const w = world();
    w.store.journal.write({ documentId: w.sceneId, projectId: w.projectId, baseRevision: 1, title: 'Dusk', editorJson: w.body() });
    w.store.lore.softDelete(w.lore.id); // deleted after the draft was written
    w.store.close();
    const again = openStore(w.dir);
    const pending = again.documentService.pendingDrafts();
    expect(pending.map((d) => d.documentId)).toEqual([w.sceneId]);
    expect(extractText(pending[0]!.editorJson)).toBe(EXPECTED);
    expect(countWords(extractText(pending[0]!.editorJson))).toBe(9);
    expect(JSON.stringify(again.journal.read(w.sceneId)!.editorJson)).toContain("loreMention");
    const restored = again.documentService.recover(w.sceneId);
    expect(restored.derivedText).toBe(EXPECTED);
    expect(JSON.stringify(restored.editorJson)).toContain(w.lore.id);
    const idx = buildLoreIndex([...again.lore.list(w.projectId), ...again.lore.listDeleted(w.projectId)]);
    expect(describeMentionTarget({ loreId: w.lore.id, text: 'Sparrow' }, loreLookup(idx)).state).toBe('deleted');
    again.close();
  });

  it('a draft restored as a copy keeps the mention nodes', () => {
    const w = world();
    w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: docOf(para(t('newer'))) });
    w.store.journal.write({ documentId: w.sceneId, projectId: w.projectId, baseRevision: 1, title: 'Dusk', editorJson: w.body() });
    const copy = w.store.documentService.restoreAsCopy(w.sceneId);
    expect(extractText(copy.editorJson)).toBe(EXPECTED);
    expect(JSON.stringify(copy.editorJson)).toContain('loreMention');
    w.store.close();
  });
});

describe('Library preview and knowledge text', () => {
  it('the Library read preview carries the mention nodes (rendered as surface text by the reader)', () => {
    const w = world();
    w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    const pv = w.store.library.authoredPreview(w.libraryItemId);
    const sec = pv.sections.find((s) => s.title === 'Dusk')!;
    expect(extractText(sec.editorJson)).toBe(EXPECTED);
    w.store.close();
  });

  it('the knowledge extractor indexes exactly the editor text, and its citation quote is surface text', async () => {
    const w = world();
    const d = w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    const src = await extractSource({ store: w.store, epub: {} as never, docx: {} as never, pdf: {} as never }, { kind: 'project', targetId: w.projectId, part: 'manuscript' }, new AbortController().signal);
    const mine = src.blocks.filter((b) => b.ref.id === d.id);
    expect(mine.map((b) => b.text).join('\n')).toBe(extractText(d.editorJson));
    expect(mine.map((b) => (b.locator as { quote: string }).quote)).toEqual(['Late, Sparrow lit the lamp.', 'the old keeper waited.']);
    expect(mine.every((b) => !b.text.includes(w.lore.id) && !b.text.includes('Sparrow the Keeper'))).toBe(true);
    w.store.close();
  });
});

describe('exports reopened independently', () => {
  it('DOCX and EPUB show the surface text after the lore entry was renamed and deleted; the words match the editor', async () => {
    const w = world();
    w.store.documentService.save({ id: w.sceneId, expectedRevision: 1, editorJson: w.body() });
    w.store.lore.update(w.lore.id, w.lore.revision, { title: 'Totally Different Name', aliases: [] });
    w.store.lore.softDelete(w.lore.id);
    const svc = new ExportService({ load: (id) => loadExportManuscript(w.store.projects, w.store.documents, id, w.store.acts) });
    const settle = async (id: string) => { for (let i = 0; i < 400; i++) { const j = svc.get(id); if (j.state !== 'running') return j; await new Promise((r) => setTimeout(r, 5)); } throw new Error('timeout'); };
    const folder = tempDir();
    const docxPath = join(folder, 'm.docx');
    const j1 = await settle(svc.start(w.projectId, 'docx', docxPath).id);
    expect(j1.state).toBe('succeeded');
    const c = await convertDocx(docxPath);
    const text = JSON.stringify(c.blocks);
    expect(text).toContain('Late, Sparrow lit the lamp.');
    expect(text).toContain('the old keeper waited.');
    expect(text).not.toContain('Totally Different Name');
    const epubPath = join(folder, 'm.epub');
    const j2 = await settle(svc.start(w.projectId, 'epub', epubPath).id);
    expect(j2.state).toBe('succeeded');
    const zip = ZipArchive.open(epubPath);
    try {
      const xhtml = zip.entries.filter((e) => /\.xhtml$/.test(e.path)).map((e) => zip.readText(e.path)).join('\n');
      expect(xhtml).toContain('Late, Sparrow lit the lamp.');
      expect(xhtml).not.toContain('Totally Different Name');
      expect(xhtml).not.toContain(w.lore.id);
    } finally { zip.close(); }
    const editorWords = w.store.documents.outline(w.projectId).reduce((n, o) => n + w.store.documents.get(o.id).wordCount, 0);
    expect(j1.report?.words).toBe(editorWords);
    expect(j2.report?.words).toBe(editorWords);
    w.store.close();
  });
});
