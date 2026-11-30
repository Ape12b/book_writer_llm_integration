// NF-10: where a captured note came from, shown on the note. The state is read from the catalog each time the note is shown: ok (the book
// is the one the note came from), stale (the book is there but its stored revision or content changed) or missing (not in the Library),
// and for an assistant idea whether the stored answer still exists. A stale or missing source is said plainly; nothing is guessed.
import { useCallback, useEffect, useState } from 'react';
import { DESTINATION_LABELS, formatRoute, type NoteProvenanceView, type ReadingProvenanceView } from '@nocturne/domain';
import { call } from '../app/api';
import { setJump } from '../knowledge/jump';
import { locatorLabel } from './captureLogic';

const STATE_LABEL = { ok: 'Source found', stale: 'Book changed since', missing: 'Book not in the Library' } as const;
const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

export function ProvenancePanel({ noteId, projectId, go }: { noteId: string; projectId: string; go(path: string): void }) {
  const [view, setView] = useState<NoteProvenanceView | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setView(undefined); setError(null); setOpenNote(null);
    void call('capture:provenance', { noteId }).then((v) => { if (alive) setView(v); }).catch((e) => { if (alive) { setView(null); setError(errText(e)); } });
    return () => { alive = false; };
  }, [noteId]);

  const openSource = useCallback((r: ReadingProvenanceView): void => {
    if (r.open.to !== 'reader') { setOpenNote(r.open.why); return; }
    // The same navigation as opening a citation, with a way back to this note (the Writing Hall remembers which note is selected).
    setJump({ itemId: r.open.itemId, locator: r.open.locator, label: 'the note', origin: 'a saved note', returnTo: formatRoute({ name: 'writing', projectId, tab: 'brainstorm' }) });
    go(formatRoute({ name: 'reader', itemId: r.open.itemId }));
  }, [go, projectId]);

  if (error) return <p role="alert" className="error small" data-testid="provenance-error">The source of this note could not be read: {error}</p>;
  if (!view) return null; // loading, or a note written by hand: nothing to show

  const reading = view.reading;
  return (
    <section className="provenance" aria-label="Where this note came from" data-testid="provenance" data-kind={view.kind}>
      <h3>Where this note came from</h3>
      {view.assistant && (
        <div className="provenance-block" data-testid="provenance-assistant" data-state={view.assistant.state}>
          <p>
            Saved from an answer by <strong>{view.assistant.profileName || 'an assistant'}</strong>{view.assistant.profileExists ? '' : ' (that assistant was deleted since)'}
            {view.assistant.modelId ? ` · model ${view.assistant.modelId}` : ''}
            {view.assistant.destination ? ` · ${DESTINATION_LABELS[view.assistant.destination]}` : ''}
            {view.assistant.citedChunkIds.length > 0 ? ` · ${view.assistant.citedChunkIds.length} cited passage${view.assistant.citedChunkIds.length === 1 ? '' : 's'}` : ''}.
          </p>
          <p className="small"><span className="status-pill" data-provenance-state={view.assistant.state}>{view.assistant.state === 'ok' ? 'Answer kept in the conversation' : 'Original answer is gone'}</span>
            {view.assistant.reason && <span className="muted"> {view.assistant.reason}</span>}</p>
        </div>
      )}
      {reading && (
        <div className="provenance-block" data-testid="provenance-reading" data-state={reading.state}>
          <dl>
            <dt>Book</dt><dd data-testid="provenance-book">{reading.bookTitle}</dd>
            <dt>Location</dt><dd data-testid="provenance-location">{locatorLabel(reading.locator)}</dd>
          </dl>
          <blockquote className="capture-quote" data-testid="provenance-quote">{reading.quote}</blockquote>
          <p className="small">
            <span className="status-pill" data-provenance-state={reading.state} data-testid="provenance-state">{STATE_LABEL[reading.state]}</span>{' '}
            {reading.reason && <span className={reading.state === 'ok' ? 'muted' : 'warn'} data-testid="provenance-reason">{reading.reason}</span>}
          </p>
          <div className="dialog-actions">
            <button type="button" data-action="open-source" disabled={reading.open.to !== 'reader'} onClick={() => openSource(reading)}>
              {reading.state === 'stale' ? 'Open source (it may have moved)' : 'Open source'}
            </button>
          </div>
          {openNote && <p role="status" className="warn small">{openNote}</p>}
        </div>
      )}
    </section>
  );
}
