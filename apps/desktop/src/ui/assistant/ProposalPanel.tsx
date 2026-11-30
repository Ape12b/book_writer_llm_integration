import { useCallback, useEffect, useState } from 'react';
import { DESTINATION_LABELS, PROPOSAL_STATE_LABELS, wordDiff, type EditProposal } from '@nocturne/domain';
import { call } from '../app/api';
import { sessionFor } from './session';

const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * Suggested replacements for the open scene, each shown as a difference (old against new) with its provenance. NOTHING in the manuscript
 * changes until "Accept" is pressed: Accept goes through the same revision-checked save as typing, stores a revision snapshot, and a
 * suggestion made for text that has since changed is refused as out of date. "Edit first" lets the author change the new text before
 * accepting. After an accept the scene is reloaded; "Undo" restores the earlier text as a new revision when nothing was saved after it.
 */
export function ProposalPanel({ projectId, documentId, documentTitle, refreshKey, sessionKey, prepare, onApplied, focusId }: {
  projectId: string;
  documentId: string;
  documentTitle: string;
  refreshKey: number;
  sessionKey: string;
  /** Saves pending edits and returns the saved revision of the document, or says why not. */
  prepare(documentId: string): Promise<{ ok: true; revision: number } | { ok: false; reason: string }>;
  /** The manuscript changed (accept or undo): the editor reloads. */
  onApplied(): void;
  focusId?: string | null;
}) {
  const session = sessionFor(sessionKey);
  const [items, setItems] = useState<EditProposal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDecided, setShowDecided] = useState(false);
  const [, bump] = useState(0);

  const load = useCallback(async () => {
    try { setItems(await call('proposal:list', { projectId, documentId })); } catch (e) { setError(errText(e)); }
  }, [projectId, documentId]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  async function act(fn: () => Promise<string>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { setNotice(await fn()); } catch (e) { setError(errText(e)); } finally { setBusy(false); await load(); }
  }

  const accept = (p: EditProposal): Promise<void> => act(async () => {
    const prep = await prepare(documentId);
    if (!prep.ok) throw new Error(prep.reason);
    const edited = session.editedProposals[p.id];
    const r = await call('proposal:accept', { id: p.id, expectedDocumentRevision: prep.revision, ...(edited !== undefined && edited !== p.proposedText ? { editedText: edited } : {}) });
    delete session.editedProposals[p.id];
    setEditing(null);
    // The Undo button lives in the list of decided suggestions: open it so the notice below points at something visible.
    setShowDecided(true);
    onApplied();
    return `Accepted. The scene is now at revision ${r.receipt.revision}; the earlier text is kept in its history. To reverse it use "Undo this change" below (Ctrl+Z in the editor does not undo an accepted suggestion).`;
  });
  const reject = (p: EditProposal): Promise<void> => act(async () => { await call('proposal:reject', { id: p.id }); delete session.editedProposals[p.id]; setEditing(null); return 'Rejected. Nothing was changed.'; });
  const undo = (p: EditProposal): Promise<void> => act(async () => {
    const prep = await prepare(documentId);
    if (!prep.ok) throw new Error(prep.reason);
    const r = await call('proposal:undo', { id: p.id, expectedDocumentRevision: prep.revision });
    onApplied();
    return `Undone. The earlier text was restored as revision ${r.receipt.revision}.`;
  });

  const open = (items ?? []).filter((p) => p.state === 'pending' || p.state === 'stale');
  const decided = (items ?? []).filter((p) => p.state !== 'pending' && p.state !== 'stale');

  if (items === null) return error ? <p role="alert" className="error small">{error}</p> : null;
  if (open.length === 0 && decided.length === 0 && !error) return null;

  return (
    <section className="proposals" aria-label={`Suggestions for ${documentTitle}`} data-testid="proposals">
      <h3>Suggestions for this scene</h3>
      <p className="sr-only" role="status" aria-live="polite">{notice}</p>
      {notice && <p className="muted small" data-testid="proposal-notice">{notice}</p>}
      {error && <p role="alert" className="error small" data-testid="proposal-error">{error}</p>}
      {open.length === 0 && <p className="muted small">No suggestion is waiting for a decision.</p>}
      <ul className="proposal-list">
        {open.map((p) => {
          const text = session.editedProposals[p.id] ?? p.proposedText;
          const diff = wordDiff(p.originalText, text);
          const stale = p.state === 'stale';
          return (
            <li key={p.id} data-proposal={p.id} data-proposal-state={p.state} className={focusId === p.id ? 'proposal proposal-focus' : 'proposal'}>
              <p className="small"><span className="status-pill" data-proposal-state={p.state}>{PROPOSAL_STATE_LABELS[p.state]}</span> <span className="muted">{new Date(p.createdAt).toLocaleString()}</span></p>
              {stale && <p role="alert" className="warn small" data-testid="proposal-stale">{p.blockedReason ?? 'The text changed after this suggestion was made.'} It can no longer be applied. You can reject it and ask again.</p>}
              {!stale && p.documentChangedSince && <p className="muted small">The scene was edited elsewhere since; the paragraph for this suggestion is unchanged.</p>}
              <div className="diff" role="group" aria-label="Difference between the current text and the suggestion" data-testid="proposal-diff">
                <p className="diff-old"><span className="diff-label">Now</span> {diff.filter((d) => d.op !== 'add').map((d, i) => <span key={i} className={d.op === 'del' ? 'diff-del' : undefined}>{d.text}</span>)}</p>
                <p className="diff-new"><span className="diff-label">Suggested</span> {diff.filter((d) => d.op !== 'del').map((d, i) => <span key={i} className={d.op === 'add' ? 'diff-add' : undefined}>{d.text}</span>)}</p>
              </div>
              {editing === p.id && (
                <div>
                  <label htmlFor={`prop-edit-${p.id}`} className="small">Edit the new text before accepting</label>
                  <textarea id={`prop-edit-${p.id}`} rows={4} value={text} maxLength={12000} data-testid="proposal-edit"
                    onChange={(e) => { session.editedProposals[p.id] = e.target.value; bump((n) => n + 1); }} />
                </div>
              )}
              <p className="muted small" data-testid="proposal-provenance">
                From “{p.provenance.profileName}” using {p.provenance.modelId} via {p.provenance.connectionName} ({DESTINATION_LABELS[p.provenance.destination]}, {p.provenance.host}).
                {p.provenance.cited.length > 0 ? ` Grounded on: ${p.provenance.cited.map((c) => `${c.sourceTitle} (${c.locationLabel})`).join('; ')}.` : ' No sources were used.'}
              </p>
              <div className="dialog-actions">
                <button type="button" data-action="proposal-accept" disabled={busy || stale} onClick={() => void accept(p)}>Accept</button>
                <button type="button" data-action="proposal-edit" className="secondary" disabled={busy || stale} aria-expanded={editing === p.id} onClick={() => setEditing(editing === p.id ? null : p.id)}>{editing === p.id ? 'Stop editing' : 'Edit first'}</button>
                <button type="button" data-action="proposal-reject" className="secondary" disabled={busy} onClick={() => void reject(p)}>Reject</button>
              </div>
            </li>
          );
        })}
      </ul>
      {decided.length > 0 && (
        <>
          <button type="button" className="secondary" aria-expanded={showDecided} onClick={() => setShowDecided((v) => !v)}>{showDecided ? 'Hide' : 'Show'} earlier suggestions ({decided.length})</button>
          {showDecided && (
            <ul className="proposal-list">
              {decided.map((p) => (
                <li key={p.id} className="proposal" data-proposal={p.id} data-proposal-state={p.state}>
                  <p className="small"><span className="status-pill" data-proposal-state={p.state}>{PROPOSAL_STATE_LABELS[p.state]}</span> <span className="muted">{p.decidedAt ? new Date(p.decidedAt).toLocaleString() : ''}</span></p>
                  <p className="small"><del>{p.originalText}</del> → <ins>{p.finalText ?? p.proposedText}</ins></p>
                  {p.state === 'accepted' && <button type="button" data-action="proposal-undo" disabled={busy} onClick={() => void undo(p)}>Undo this change</button>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
