import { useEffect, useState } from 'react';
import type { SceneNote } from '@nocturne/domain';
import { call } from '../app/api';
import { DraftState, FailureAlert, message } from './shared';
import { drafts } from './registry';
import type { DraftController } from './drafts';

interface Loaded { documentId: string; initial: string; controller: DraftController<string, SceneNote> }

async function loadSceneNote(documentId: string, projectId: string): Promise<Loaded> {
  const key = `scene-note:${documentId}`;
  await drafts.settled();
  const held = drafts.get<string, SceneNote>(key);
  const note = await call('sceneNote:get', { documentId });
  if (held && held.state !== 'saved' && held.latest !== null) return { documentId, initial: held.latest, controller: held };
  const controller = drafts.open<string, SceneNote>(key, projectId, note.revision,
    (body, expectedRevision) => call('sceneNote:save', { documentId, expectedRevision, body }));
  return { documentId, initial: note.body, controller };
}

/** The author's private note for one chapter or scene, saved with the same rules as every other edit. */
export function SceneNotePanel({ documentId, projectId, title }: { documentId: string; projectId: string; title: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    void loadSceneNote(documentId, projectId)
      .then((l) => { if (!cancelled) { setLoaded(l); setError(null); } })
      .catch((e) => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, [documentId, projectId]);

  if (error) return <p role="alert" className="error">Could not open the scene note: {error}</p>;
  // loaded may still belong to the previously selected document for one render; never show or edit it for this one.
  if (!loaded || loaded.documentId !== documentId) return <p className="muted" role="status">Loading note…</p>;
  return <SceneNoteEditor key={loaded.documentId} loaded={loaded} title={title} />;
}

function SceneNoteEditor({ loaded, title }: { loaded: Loaded; title: string }) {
  const { controller, initial } = loaded;
  const [body, setBody] = useState(initial);
  useEffect(() => () => { void controller.flush(); }, [controller]);
  return (
    <section className="scene-note" aria-label="Scene notes">
      <div className="lore-editor-head">
        <h3>Notes on this {'document'}</h3>
        <DraftState controller={controller} className="scene-note-state" />
      </div>
      <FailureAlert controller={controller} exportName={`${title} notes.txt`} exportText={() => body} />
      <label htmlFor="scene-note-body" className="sr-only">Private notes for {title}</label>
      <textarea id="scene-note-body" rows={5} value={body} placeholder="Private notes: reminders, open questions, continuity."
        onChange={(e) => { setBody(e.target.value); controller.edit(e.target.value); }} />
    </section>
  );
}
