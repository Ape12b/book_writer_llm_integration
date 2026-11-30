// Tower counting through the real store (NF-01, refinement task 15): the analytics numbers agree with the stored word counts the editor shows,
// follow the shared manuscript order, and react to delete/restore. Persisted counts and incremental updates are task 16.
import { afterEach, describe, expect, it } from 'vitest';
import { checkCountInvariants, countManuscript, mentionNode, type CountableDocument, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { cleanupTempDirs, newStore } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const p = (id: string, ...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c });
const doc = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const body = (text: string): EditorDoc => doc(p(`b-${text.length}`, t(text)));

function count(store: ReturnType<typeof newStore>['store'], pid: string) {
  const rows: CountableDocument[] = store.documents.outline(pid).map((o) => ({
    id: o.id, kind: o.kind, parentId: o.parentId, actId: o.actId, orderKey: o.orderKey, title: o.title, revision: o.revision, editorJson: store.documents.get(o.id).editorJson
  }));
  return countManuscript(rows, store.acts.list(pid).map((a) => ({ id: a.id, position: a.position, title: a.title, revision: a.revision })));
}

describe('counting over a real project', () => {
  it('agrees with the stored (editor) word count of every document, follows the shared order, and reacts to delete and restore', () => {
    const { store } = newStore();
    const created = store.projects.create({ title: 'Counted' });
    const pid = created.project.id;
    const mk = (title: string, kind: 'chapter' | 'scene', parentId: string | null, text: EditorDoc, actId: string | null = null) =>
      store.documents.create({ projectId: pid, kind, parentId, actId, title, editorJson: text });
    const first = store.documents.get(created.firstDocumentId);
    store.documentService.save({ id: first.id, expectedRevision: first.revision, editorJson: body('prologue words here') });
    const act = store.acts.create(pid, 'Act I');
    const a1 = mk('Arrival', 'chapter', null, body('two words'), act.id);
    const s1 = mk('Dusk', 'scene', a1.id, doc(p('m1', t('Late, '), mentionNode('lore-x', 'Sparrow'), t(' lit the lamp.')), p('m2', mentionNode('lore-x', 'the old keeper'), t(' waited.'))));
    const inter = mk('Interlude', 'chapter', null, doc(p('h1', t('one'), { type: 'hardBreak' }, t('two'))));

    const c = count(store, pid);
    expect(checkCountInvariants(c)).toEqual([]);
    expect(c.items.map((i) => i.title)).toEqual(['Chapter 1', 'Act I', 'Arrival', 'Dusk', 'Interlude'].map((x) => (x === 'Chapter 1' ? store.documents.get(first.id).title : x)));
    // Every document's analytics own count is exactly the word_count the store keeps (the number the editor and Library show).
    for (const i of c.items.filter((x) => x.kind !== 'act')) {
      const stored = store.documents.get(i.id);
      expect(i.ownWords, i.title).toBe(stored.wordCount);
      expect(i.sourceRevision, i.title).toBe(stored.revision);
    }
    expect(c.items.find((i) => i.id === s1.id)!.ownWords).toBe(9);
    expect(c.items.find((i) => i.id === inter.id)!.ownWords).toBe(2);
    expect(c.projectWords).toBe(3 + 2 + 9 + 2);
    expect(c.items.find((i) => i.id === a1.id)!.totalWords).toBe(11);
    expect(c.items.find((i) => i.id === act.id)!.totalWords).toBe(11);

    store.documents.softDelete(a1.id); // takes its scene with it
    const gone = count(store, pid);
    expect(gone.projectWords).toBe(3 + 2);
    expect(gone.items.map((i) => i.id)).not.toContain(s1.id);
    store.documents.restore(a1.id);
    const back = count(store, pid);
    expect(back.projectWords).toBe(3 + 2 + 9 + 2);
    expect(checkCountInvariants(back)).toEqual([]);

    // A save changes the source revision and the number, nothing else.
    const cur = store.documents.get(inter.id);
    store.documentService.save({ id: inter.id, expectedRevision: cur.revision, editorJson: body('now there are five words') });
    const after = count(store, pid);
    expect(after.items.find((i) => i.id === inter.id)).toMatchObject({ ownWords: 5, sourceRevision: cur.revision + 1 });
    expect(after.projectWords).toBe(3 + 2 + 9 + 5);
    store.close();
  });
});
