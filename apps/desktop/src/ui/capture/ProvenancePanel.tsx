// NF-10: where a captured note came from, shown on the note. The state is read from the catalog each time the note is shown: ok (the book
// is the one the note came from), stale (the book is there but its stored revision or content changed) or missing (not in the Library),
// and for an assistant idea whether the stored answer still exists. A stale or missing source is said plainly; nothing is guessed.
import { useCallback, useEffect, useState } from 'react';
import { DESTINATION_LABELS, formatRoute, type CaptureAttachmentView, type ManuscriptProvenanceView, type NoteProvenanceView, type ReadingProvenanceView } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { openInTab } from '../lore/LoreView';
import { setJump } from '../knowledge/jump';
import { locatorLabel } from './captureLogic';

const STATE_LABEL = { ok: 'Source found', stale: 'Book changed since', missing: 'Book not in the Library' } as const;
const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

export function ProvenancePanel({ noteId, projectId, go }: { noteId: string; projectId: string; go(path: string): void }) {
  const app = useApp();
  const [view, setView] = useState<NoteProvenanceView | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  const [attachment, setAttachment] = useState<CaptureAttachmentView | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setView(undefined); setError(null); setOpenNote(null); setImageOpen(false); setAttachment(null); setAttachmentError(null);
    void call('capture:provenance', { noteId }).then((v) => { if (alive) setView(v); }).catch((e) => { if (alive) { setView(null); setError(errText(e)); } });
    return () => { alive = false; };
  }, [noteId]);
  useEffect(() => {
    let active = true;
    if (!imageOpen || !view?.region) { setAttachment(null); return; }
    setAttachmentError(null);
    void call('capture:attachment', { noteId }).then(next => {
      if (active) { setAttachment(next); if (!next) setAttachmentError('The saved image is unavailable. Its source reference and notes are still kept.'); }
    }).catch(e => { if (active) setAttachmentError(errText(e)); });
    return () => { active = false; };
  }, [imageOpen, view?.region?.attachmentHash, noteId]);

  const openSource = useCallback((r: ReadingProvenanceView): void => {
    if (r.open.to !== 'reader') { setOpenNote(r.open.why); return; }
    // The same navigation as opening a citation, with a way back to this note (the Writing Hall remembers which note is selected).
    setJump({ itemId: r.open.itemId, locator: r.open.locator, label: 'the note', origin: 'a saved note', returnTo: formatRoute({ name: 'writing', projectId, tab: 'brainstorm' }) });
    go(formatRoute({ name: 'reader', itemId: r.open.itemId }));
  }, [go, projectId]);
  const openManuscript = async (source:ManuscriptProvenanceView) => {
    if (source.open.to !== 'writing') { setOpenNote(source.open.why); return; }
    try {
      setJump({ recordId:source.documentId, blockId:source.blockId, quote:source.quote, label:'the note', origin:'a saved note', returnTo:formatRoute({ name:'writing', projectId, tab:'brainstorm' }) });
      app.selectProject(source.open.projectId);
      await openInTab(source.open.projectId, 'manuscript', source.documentId, go);
    } catch (e) { setOpenNote(errText(e)); }
  };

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
          {reading.quote && <blockquote className="capture-quote" data-testid="provenance-quote">{reading.quote}</blockquote>}
          {view.region && <div className="provenance-region">
            <p className="small">Selected region · {view.region.width} × {view.region.height} pixels · {view.region.extraction.status === 'extracted' ? 'Text extracted locally' : view.region.extraction.status === 'failed' ? 'Local extraction unsuccessful' : 'Image saved without extraction'}</p>
            <details onToggle={event => setImageOpen(event.currentTarget.open)}><summary>Original selected image</summary>
              {imageOpen && (attachment ? <img className="capture-region-preview" src={attachment.dataUrl} alt={`Saved selection from ${reading.bookTitle}, ${locatorLabel(reading.locator)}`} />
                : attachmentError ? <p role="alert" className="warn small">{attachmentError}</p> : <p role="status" className="muted small">Opening saved image…</p>)}
            </details>
            {view.region.extraction.rawText && view.region.extraction.rawText !== view.region.extraction.correctedText && <details><summary>Original OCR output</summary><blockquote className="capture-quote">{view.region.extraction.rawText}</blockquote></details>}
            {!reading.quote && <p className="muted small">Awaiting text extraction or a compatible vision connection. The image remains available locally; nothing is sent automatically.</p>}
          </div>}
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
      {view.manuscript && <div className="provenance-block" data-testid="provenance-manuscript" data-state={view.manuscript.state}>
        <dl><dt>Manuscript</dt><dd>{view.manuscript.documentTitle}</dd><dt>Section</dt><dd>Saved manuscript section · revision {view.manuscript.documentRevision}</dd></dl>
        <blockquote className="capture-quote" data-testid="provenance-quote">{view.manuscript.quote}</blockquote>
        <p className="small"><span className="status-pill" data-provenance-state={view.manuscript.state}>{view.manuscript.state === 'ok' ? 'Source found' : view.manuscript.state === 'stale' ? 'Manuscript changed since' : 'Source unavailable'}</span>{' '}{view.manuscript.reason}</p>
        <button type="button" data-action="open-source" disabled={view.manuscript.open.to !== 'writing'} onClick={() => void openManuscript(view.manuscript!)}>Open source manuscript</button>
        {openNote && <p role="status" className="warn small">{openNote}</p>}
      </div>}
    </section>
  );
}
