import { useEffect, useRef, useState } from 'react';
import type { RecoveryDraftInfo } from '@nocturne/domain';
import { call } from './api';
import { useApp } from './AppState';
import { downloadText } from '../manuscript/registry';

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * Lists edits that were protected in the recovery journal but never reached the database
 * (for example the app closed during a failed save). Nothing is applied or discarded without a click.
 */
export function RecoveryDialog({ drafts, onDone }: { drafts: RecoveryDraftInfo[]; onDone(): void }) {
  const app = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState(drafts);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => { if (items.length === 0) onDone(); }, [items.length, onDone]);

  async function act(d: RecoveryDraftInfo, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      app.bumpData();
      setItems((cur) => cur.filter((x) => x.documentId !== d.documentId));
    } catch (e) {
      setNotes((n) => ({ ...n, [d.documentId]: `${message(e)}` }));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  return (
    <dialog ref={ref} className="dialog recovery" aria-labelledby="recovery-title" onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <h2 id="recovery-title">Unsaved edits were found</h2>
      <p>These edits were kept on this computer but never reached your manuscript. Choose what to do with each one. Nothing changes until you choose.</p>
      <ul className="recovery-list">
        {items.map((d) => (
          <li key={d.documentId} data-document-id={d.documentId}>
            <strong>{d.title || 'Untitled'}</strong>
            <span className="muted"> · {d.wordCount.toLocaleString()} words · kept {new Date(d.savedAt).toLocaleString()}</span>
            <p className="preview">{d.preview || '(empty)'}</p>
            {d.state === 'orphaned' && <p className="muted">The original document no longer exists.</p>}
            {d.state === 'pending' && d.stale && <p className="muted">The document changed after this copy was made. Restoring over it is not possible; keep it as a new chapter instead.</p>}
            <div className="dialog-actions">
              <button type="button" data-action="restore" disabled={busy || d.state === 'orphaned' || d.stale}
                onClick={() => void act(d, () => call('recovery:restore', { documentId: d.documentId }))}>Restore into the document</button>
              <button type="button" data-action="copy" disabled={busy || !d.projectId}
                onClick={() => void act(d, () => call('recovery:restoreAsCopy', { documentId: d.documentId }))}>Keep as a new chapter</button>
              <button type="button" data-action="export" disabled={busy}
                onClick={() => void call('recovery:exportText', { documentId: d.documentId }).then((r) => downloadText(`${r.title || 'recovered'}.txt`, r.text)).catch((e) => setNotes((n) => ({ ...n, [d.documentId]: message(e) })))}>Export text</button>
              {confirming === d.documentId ? (
                <>
                  <button type="button" data-action="confirm-discard" disabled={busy} onClick={() => void act(d, () => call('recovery:discard', { documentId: d.documentId }))}>Discard for good</button>
                  <button type="button" className="secondary" onClick={() => setConfirming(null)}>Keep it</button>
                </>
              ) : (
                <button type="button" data-action="discard" disabled={busy} onClick={() => setConfirming(d.documentId)}>Discard…</button>
              )}
            </div>
            {notes[d.documentId] && <p role="alert" className="error">{notes[d.documentId]}</p>}
          </li>
        ))}
      </ul>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onDone}>Decide later</button>
      </div>
    </dialog>
  );
}
