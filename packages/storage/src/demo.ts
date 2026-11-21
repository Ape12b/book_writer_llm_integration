import { randomUUID } from 'node:crypto';
import type { EditorDoc, EditorNode } from '@nocturne/domain';
import { transaction } from './db';
import { insertDocument } from './documents';
import type { CreatedProject } from './projects';
import type { Store } from './store';

const p = (text: string): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: [{ type: 'text', text }] });
const h = (text: string): EditorNode => ({ type: 'heading', attrs: { id: randomUUID(), level: 1 }, content: [{ type: 'text', text }] });
const doc = (...nodes: EditorNode[]): EditorDoc => ({ type: 'doc', content: nodes });

/**
 * Original sample text written for Nocturne (no third-party content). Created only on explicit
 * request and flagged origin='demo' so it is never mistaken for user data.
 */
export function createDemoProject(store: Store, clientRequestId?: string): CreatedProject {
  return transaction(store.db, () => {
    const created = store.projects.create({
      title: 'The Lantern Archive (demo)',
      author: 'Nocturne sample',
      synopsis: 'A short original sample project for trying Nocturne. Delete it any time.',
      origin: 'demo',
      clientRequestId
    });
    const first = store.documents.get(created.firstDocumentId);
    if (first.revision === 1 && first.derivedText === '') {
      store.documents.save({
        id: first.id,
        expectedRevision: 1,
        title: 'The Night Shift',
        cause: 'import',
        editorJson: doc(
          h('The Night Shift'),
          p('Mira climbed the tower stairs with a lantern in each hand, one for the dark and one for the archive.'),
          p('At the top, the old catalogue was waiting. Its pages smelled of rain, and one of them was already turning.')
        )
      });
      const second = insertDocument(store.db, {
        projectId: created.project.id, kind: 'chapter', parentId: null, title: 'The Missing Shelf',
        editorJson: doc(
          h('The Missing Shelf'),
          p('By morning the third shelf had gone. Nobody had heard a sound, and the dust formed a perfect rectangle.')
        ),
        cause: 'import'
      });
      insertDocument(store.db, {
        projectId: created.project.id, kind: 'scene', parentId: second.id, title: 'Dust and Footprints',
        editorJson: doc(p('Mira knelt and traced the outline with a finger. The footprints inside it were small, and they led up the wall.')),
        cause: 'import'
      });
    }
    return created;
  });
}