import { useEffect, useRef, useState } from 'react';
import type { CorruptRecordDraft, RecordRecoveryItem, RecordRecoveryList, RecordRecoveryResult } from '@nocturne/domain';
import { call } from './api';
import { useApp } from './AppState';
import { downloadText } from '../manuscript/registry';

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');
const keyOf = (d: { kind: string; recordId: string }): string => `${d.kind}:${d.recordId}`;

type Confirm = { key: string; action: 'overwrite' | 'discard' } | null;

/**
 * Lists lore entries, notes and scene notes whose latest edit was kept in a recovery file but never reached the
 * database (a failed save followed by a crash, "Close anyway" or a restart). Nothing is applied, overwritten or
 * discarded without a click, and changed or deleted records get their own explicit choices.
 */
export function RecordRecoveryDialog({ list, onDone }: { list: RecordRecoveryList; onDone(): void }) {
  const app = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<RecordRecoveryItem[]>(list.items);
  const [corrupt, setCorrupt] = useState<CorruptRecordDraft[]>(list.corrupt);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => { if (items.length === 0 && corrupt.length === 0) onDone(); }, [items.length, corrupt.length, onDone]);

  async function act(d: RecordRecoveryItem, fn: () => Promise<RecordRecoveryResult | null>, doneText: (r: RecordRecoveryResult | null) => string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fn();
      app.bumpData();
      setDone((m) => ({ ...m, [keyOf(d)]: doneText(r) }));
      setItems((cur) => cur.filter((x) => keyOf(x) !== keyOf(d)));
    } catch (e) {
      setNotes((n) => ({ ...n, [keyOf(d)]: message(e) }));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const ref2 = (d: RecordRecoveryItem) => ({ kind: d.kind, recordId: d.recordId });

  return (
    <dialog ref={ref} className="dialog record-recovery recovery-wide" aria-labelledby="record-recovery-title" onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <h2 id="record-recovery-title">Unsaved lore and notes were found</h2>
      <p>These edits were kept on this computer but never reached your lore, notes or scene notes. Nothing changes until you choose.</p>
      <ul className="recovery-list" aria-label="Unsaved lore and notes">
        {items.map((d) => {
          const k = keyOf(d);
          return (
            <li key={k} data-record-kind={d.kind} data-record-id={d.recordId} data-state={d.state}>
              <strong>{d.title || 'Untitled'}</strong>
              <span className="muted"> · {d.label} · {d.wordCount.toLocaleString()} words · kept {new Date(d.savedAt).toLocaleString()}</span>
              <p className="preview" aria-label="Kept text">{d.preview || '(empty)'}</p>
              {d.state === 'conflict' && (
                <div role="note">
                  <p className="muted">The stored record changed after this copy was made (it is now at revision {d.currentRevision}; this copy started from revision {d.baseRevision}). Stored text now:</p>
                  <p className="preview" aria-label="Stored text">{d.storedPreview || '(empty)'}</p>
                </div>
              )}
              {d.state === 'deleted' && <p className="muted">The record is in Recently deleted. Restoring it brings it back to the list; saving the text as a new record leaves it deleted.</p>}
              {d.state === 'missing' && <p className="muted">The record no longer exists. Save the text as a new record, or export it.</p>}
              {!d.projectLive && d.state !== 'pending' && <p className="muted">Its project is no longer available, so it cannot be saved as a new record here. Export the text instead.</p>}
              <div className="dialog-actions">
                {d.state === 'pending' && (
                  <button type="button" data-action="apply" disabled={busy}
                    onClick={() => void act(d, () => call('recordRecovery:apply', ref2(d)), () => `Applied “${d.title || 'Untitled'}”.`)}>Apply to the record</button>
                )}
                {d.state === 'conflict' && (confirm?.key === k && confirm.action === 'overwrite' ? (
                  <>
                    <button type="button" data-action="confirm-overwrite" disabled={busy}
                      onClick={() => void act(d, () => call('recordRecovery:applyOverStored', ref2(d)), () => `Replaced the stored text of “${d.title || 'Untitled'}” with the kept copy.`)}>Replace stored text for good</button>
                    <button type="button" className="secondary" onClick={() => setConfirm(null)}>Keep stored text</button>
                  </>
                ) : (
                  <button type="button" data-action="overwrite" disabled={busy} onClick={() => setConfirm({ key: k, action: 'overwrite' })}>Replace stored text with this copy…</button>
                ))}
                {d.state === 'deleted' && (
                  <button type="button" data-action="restore-apply" disabled={busy}
                    onClick={() => void act(d, () => call('recordRecovery:restoreAndApply', ref2(d)), () => `Restored “${d.title || 'Untitled'}” and applied the kept copy.`)}>Restore the record and apply</button>
                )}
                {d.state !== 'pending' && (
                  <button type="button" data-action="save-new" disabled={busy || !d.projectLive}
                    onClick={() => void act(d, () => call('recordRecovery:saveAsNew', ref2(d)), (r) => `Saved as the new ${r?.kind === 'lore' ? 'lore entry' : 'note'} “${r?.title ?? ''}”.`)}>Save as a new {d.kind === 'lore' ? 'lore entry' : 'note'}</button>
                )}
                <button type="button" data-action="export" disabled={busy}
                  onClick={() => void call('recordRecovery:exportText', ref2(d)).then((r) => downloadText(`${r.title || 'recovered'}.txt`, r.text)).catch((e) => setNotes((n) => ({ ...n, [k]: message(e) })))}>Export text</button>
                {confirm?.key === k && confirm.action === 'discard' ? (
                  <>
                    <button type="button" data-action="confirm-discard" disabled={busy}
                      onClick={() => void act(d, () => call('recordRecovery:discard', ref2(d)).then(() => null), () => `Discarded the kept copy of “${d.title || 'Untitled'}”.`)}>Discard for good</button>
                    <button type="button" className="secondary" onClick={() => setConfirm(null)}>Keep it</button>
                  </>
                ) : (
                  <button type="button" data-action="discard" disabled={busy} onClick={() => setConfirm({ key: k, action: 'discard' })}>Discard…</button>
                )}
              </div>
              {notes[k] && <p role="alert" className="error">{notes[k]}</p>}
            </li>
          );
        })}
      </ul>
      {corrupt.length > 0 && (
        <section aria-label="Unreadable recovery files">
          <h3>Recovery files that could not be read</h3>
          <p className="muted">These files were not changed. Each one is listed with the reason; remove it only if you do not need it.</p>
          <ul className="recovery-list">
            {corrupt.map((c) => (
              <li key={c.file} data-corrupt-file={c.file}>
                <code>{c.file}</code> <span className="muted">({c.bytes.toLocaleString()} bytes): {c.reason}</span>
                <div className="dialog-actions">
                  <button type="button" data-action="remove-corrupt" disabled={busy}
                    onClick={() => { setBusy(true); void call('recordRecovery:discardCorrupt', { file: c.file }).then(() => setCorrupt((cur) => cur.filter((x) => x.file !== c.file))).catch((e) => setNotes((n) => ({ ...n, [c.file]: message(e) }))).finally(() => setBusy(false)); }}>Remove this file</button>
                </div>
                {notes[c.file] && <p role="alert" className="error">{notes[c.file]}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p role="status" data-testid="record-recovery-status" className="muted">{Object.values(done).join(' ')}</p>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onDone}>Decide later</button>
      </div>
    </dialog>
  );
}
