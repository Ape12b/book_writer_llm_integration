import { useEffect, useRef, useState } from 'react';
import {
  DESTINATION_EXPLANATIONS, DESTINATION_LABELS, GRANT_PARTS, GRANT_PART_LABELS, MAX_INSTRUCTIONS, MAX_PROFILE_NAME, MAX_ROLE,
  leavesThisComputer, type AssistantView, type ConnectionView, type Destination, type GrantKind, type GrantPart, type LibraryEntry, type SourceGrant
} from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { hideGuardDialog, requestSwitch, useDirtyForm } from '../app/navGuard';
import { ModalDialog } from '../library/LibraryDialogs';
import { DestinationBadge, Field, errText, hostOf } from './shared';
import { describeConfirmOutcome } from './assistantConsent';

interface Draft {
  name: string;
  role: string;
  instructions: string;
  connectionId: string;
  modelId: string;
  temperature: string;
  maxOutputTokens: string;
}
const blank = (): Draft => ({ name: '', role: '', instructions: '', connectionId: '', modelId: '', temperature: '', maxOutputTokens: '' });
const fromView = (v: AssistantView): Draft => ({
  name: v.profile.name, role: v.profile.role, instructions: v.profile.instructions, connectionId: v.profile.connectionId ?? '', modelId: v.profile.modelId,
  temperature: v.profile.temperature === null ? '' : String(v.profile.temperature), maxOutputTokens: v.profile.maxOutputTokens === null ? '' : String(v.profile.maxOutputTokens)
});

type Pending =
  | { kind: 'grant'; profileId: string; grantKind: GrantKind; targetId: string; targetTitle: string; parts: GrantPart[]; destination: Destination; host: string }
  | { kind: 'confirm'; view: AssistantView; destination: Destination; host: string }
  | { kind: 'delete'; view: AssistantView };

/** How the destination question ended. Only 'confirmed' activates grants; an error also leaves them withheld. */
type ConfirmOutcome = 'confirmed' | 'not-now' | { error: string };

function grantLabel(g: SourceGrant): string {
  return g.kind === 'project' ? `${g.targetTitle ?? 'Unavailable project'} (project: ${g.parts.map((p) => GRANT_PART_LABELS[p].toLowerCase()).join(', ')})` : `${g.targetTitle ?? 'Unavailable book'} (imported book)`;
}

export function AssistantsPanel({ assistants, connections, selected, onSelect, refresh }: {
  assistants: AssistantView[];
  connections: ConnectionView[];
  selected: string | 'new' | null;
  onSelect(id: string | 'new' | null): void;
  refresh(): Promise<AssistantView[]>;
}) {
  const { projects } = useApp();
  const found = selected && selected !== 'new' ? assistants.find((a) => a.profile.id === selected) ?? null : null;
  // After a confirmation that was saved but could not be re-read, the server's answer (returned by the write) is shown instead of the stale list entry.
  const [confirmedView, setConfirmedView] = useState<AssistantView | null>(null);
  const [refreshProblem, setRefreshProblem] = useState<string | null>(null);
  const current = found && confirmedView && confirmedView.profile.id === found.profile.id ? confirmedView : found;
  // Any fresh list from the server replaces the stand-in and ends the problem message.
  useEffect(() => { setConfirmedView(null); setRefreshProblem(null); }, [assistants]);
  const [draft, setDraft] = useState<Draft>(() => (current ? fromView(current) : blank()));
  const [formKey, setFormKey] = useState(selected ?? 'none');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [books, setBooks] = useState<LibraryEntry[]>([]);
  const [grantKind, setGrantKind] = useState<GrantKind>('project');
  const [grantTarget, setGrantTarget] = useState('');
  const [grantParts, setGrantParts] = useState<GrantPart[]>([]);
  const mounted = useRef(true);
  /** Resolves the Save that is waiting for the destination question. Never resolves as a grant by itself: closing, Escape and unmounting all mean "Not now". */
  const confirmWaiter = useRef<((o: ConfirmOutcome) => void) | null>(null);
  const settle = (o: ConfirmOutcome) => { const r = confirmWaiter.current; confirmWaiter.current = null; r?.(o); };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; settle('not-now'); }; // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void call('library:list', { kind: 'imported' }).then((l) => { if (mounted.current) setBooks(l); }).catch(() => undefined);
  }, [selected]);

  useEffect(() => {
    const key = selected ?? 'none';
    if (key === formKey) return;
    // A destination question never outlives the form it was asked for.
    if (confirmWaiter.current) { setPending(null); settle('not-now'); }
    setFormKey(key);
    setDraft(current ? fromView(current) : blank());
    setError(null); setNotice(null); setGrantTarget(''); setGrantParts([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    if (current && formKey === current.profile.id && draft.name === '' && draft.instructions === '') setDraft(fromView(current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.profile.id]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setDraft((d) => ({ ...d, [k]: v })); setNotice(null); };
  const saved = current?.profile ?? null;
  const dirty = saved === null
    ? selected === 'new' && JSON.stringify(draft) !== JSON.stringify(blank())
    : JSON.stringify(draft) !== JSON.stringify(fromView(current!));
  const draftConnection = connections.find((c) => c.connection.id === draft.connectionId)?.connection ?? null;

  function payload() {
    return {
      name: draft.name, role: draft.role, instructions: draft.instructions, connectionId: draft.connectionId === '' ? null : draft.connectionId, modelId: draft.modelId,
      temperature: draft.temperature.trim() === '' ? null : Number(draft.temperature),
      maxOutputTokens: draft.maxOutputTokens.trim() === '' ? null : Number(draft.maxOutputTokens)
    };
  }

  /**
   * Returns null when saved, else the reason it was not (also shown in the form).
   * When the save moves the assistant to a connection that is further away, this resolves only AFTER the user answered the
   * destination question (Confirm or Not now), so a Save-and-switch / Save-and-leave never continues while a question is open.
   * Not now still counts as saved: the assistant is stored and its approved sources stay withheld (see the "Waiting for your confirmation" note).
   */
  async function save(): Promise<string | null> {
    setBusy(true); setError(null); setNotice(null);
    let view: AssistantView;
    try {
      view = await call('assistant:save', { ...(saved ? { id: saved.id, expectedRevision: saved.revision } : {}), ...payload() });
      await refresh();
    } catch (e) {
      if (mounted.current) { setError(errText(e)); setBusy(false); }
      return errText(e);
    }
    if (!mounted.current) return null;
    setBusy(false);
    setFormKey(view.profile.id);
    setDraft(fromView(view));
    onSelect(view.profile.id);
    setNotice('Saved.');
    // Moving to a connection that is further away never carries sources along silently: ask now, and wait for the answer.
    if (view.scope.needsConfirmation.length > 0 && view.connection) {
      const outcome = await askDestination(view);
      if (typeof outcome === 'object') return outcome.error;
    }
    return null;
  }

  /** Shows the destination question for the named assistant and resolves when it is answered. The Save / Discard / Stay dialog is hidden meanwhile. */
  function askDestination(view: AssistantView): Promise<ConfirmOutcome> {
    settle('not-now');
    hideGuardDialog();
    return new Promise<ConfirmOutcome>((resolve) => {
      confirmWaiter.current = resolve;
      setPending({ kind: 'confirm', view, destination: view.connection!.destination, host: hostOf(view.connection!.endpoint) });
    });
  }

  /**
   * Two separate outcomes (task 5.4, R1.10; messages in assistantConsent.ts):
   * - the write fails: nothing was confirmed, sources stay withheld, the Save resolves with the error (the guard shows it and the user stays);
   * - the write succeeds but the re-read fails: the confirmation IS stored. Navigation completes like a normal Confirm, the panel shows a
   *   Refresh message (never "withheld"), and the form shows the server's answer from the write rather than the stale list.
   */
  async function confirmDestination(p: { view: AssistantView; destination: Destination }) {
    setPending(null);
    setBusy(true); setError(null); setNotice(null);
    let view: AssistantView;
    try {
      view = await call('assistant:confirmScope', { profileId: p.view.profile.id, destination: p.destination });
    } catch (e) {
      const r = describeConfirmOutcome(p.view.profile.name, { saved: false, detail: errText(e) });
      await refresh().catch(() => undefined); // best effort: show what the server holds, without assuming
      const msg = r.kind === 'not-saved' ? r.error : '';
      if (mounted.current) { setError(msg); setBusy(false); }
      settle({ error: msg });
      return;
    }
    let refreshed = true;
    try { await refresh(); } catch { refreshed = false; }
    const r = describeConfirmOutcome(p.view.profile.name, { saved: true, refreshed });
    if (mounted.current) {
      if (r.kind === 'confirmed') setNotice(r.notice);
      else if (r.kind === 'confirmed-stale') { setConfirmedView(view); setRefreshProblem(r.refreshProblem); }
      setBusy(false);
    }
    settle('confirmed');
  }

  async function retryRefresh() {
    setBusy(true);
    try { await refresh(); } catch { /* the message stays; nothing new to say */ } finally { if (mounted.current) setBusy(false); }
  }

  function declineDestination() {
    setPending(null);
    settle('not-now');
  }

  async function simple<T>(fn: () => Promise<T>, then?: (r: T) => void) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const r = await fn();
      await refresh();
      then?.(r);
    } catch (e) {
      setError(errText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function startGrant() {
    if (!current) return;
    const title = grantKind === 'project' ? projects.find((p) => p.id === grantTarget)?.title : books.find((b) => b.id === grantTarget)?.title;
    if (!title) return;
    const dest = current.connection?.destination ?? null;
    const parts = grantKind === 'project' ? GRANT_PARTS.filter((p) => grantParts.includes(p)) : [];
    if (dest !== null && leavesThisComputer(dest)) {
      setPending({ kind: 'grant', profileId: current.profile.id, grantKind, targetId: grantTarget, targetTitle: title, parts, destination: dest, host: hostOf(current.connection!.endpoint) });
      return;
    }
    void doGrant({ profileId: current.profile.id, grantKind, targetId: grantTarget, parts });
  }
  async function doGrant(g: { profileId: string; grantKind: GrantKind; targetId: string; parts: GrantPart[]; confirm?: Destination }) {
    await simple(
      () => call('assistant:grant', { profileId: g.profileId, kind: g.grantKind, targetId: g.targetId, ...(g.grantKind === 'project' ? { parts: g.parts } : {}), ...(g.confirm ? { confirmDestination: g.confirm } : {}) }),
      () => { setGrantTarget(''); setGrantParts([]); setNotice('Source approved for this assistant.'); }
    );
  }

  const usedTargets = new Set((current?.profile.grants ?? []).filter((g) => g.allowed).map((g) => `${g.kind}:${g.targetId}`));
  const canGrant = !!current && !busy && grantTarget !== '' && (grantKind === 'libraryItem' || grantParts.length > 0);
  const canSave = !busy && draft.name.trim() !== '' && (saved === null || dirty);
  // Leaving with unsaved edits asks first (Save / Discard / Stay); see ../app/navGuard.ts.
  useDirtyForm('grove-assistant', saved ? `Assistant “${saved.name}”` : 'New assistant', dirty,
    async () => (draft.name.trim() === '' ? 'Enter a name first.' : save()),
    () => { setDraft(current ? fromView(current) : blank()); setError(null); setNotice(null); if (selected === 'new') onSelect(null); });
  const scope = current?.scope ?? null;
  const dest = current?.connection?.destination ?? null;

  return (
    <div className="grove-split">
      <section className="grove-list" aria-labelledby="asst-list-heading">
        <h2 id="asst-list-heading">Assistants</h2>
        <p className="muted small">Banshee uses your saved model connection. The other saved entries are optional instruction presets: selecting one in chat changes instructions, while Banshee keeps its own connection and source approvals.</p>
        <button type="button" data-action="new-assistant" onClick={() => { if (selected !== 'new') requestSwitch('grove-assistant', () => onSelect('new')); }} aria-pressed={selected === 'new'}>New assistant</button>
        {assistants.length === 0 ? (
          <div className="empty" data-empty="assistants">
            <p><strong>No assistants yet.</strong></p>
            <p className="muted">An assistant is a saved set of instructions, a model connection and the sources it may use. It answers only when you ask. It never edits your work on its own.</p>
            <button type="button" className="secondary" data-action="add-starters" disabled={busy} onClick={() => void simple(() => call('assistant:addStarters'))}>Add starter assistants (optional)</button>
            <p className="muted small">Starters have no connection and no access to any source.</p>
          </div>
        ) : (
          <>
            <ul className="item-list" aria-label="Saved assistants">
              {assistants.map((a) => (
                <li key={a.profile.id}>
                  <button type="button" className="list-item" aria-current={selected === a.profile.id ? 'true' : undefined} data-assistant={a.profile.id} onClick={() => { if (selected !== a.profile.id) requestSwitch('grove-assistant', () => onSelect(a.profile.id)); }}>
                    <strong>{a.profile.name}</strong>
                    <span className="muted small">{a.connection ? a.connection.name : 'No connection'}{a.effectiveModelId ? ` · ${a.effectiveModelId}` : ''}</span>
                    <span className="list-meta">
                      {a.connection ? <DestinationBadge destination={a.connection.destination} /> : <span className="badge" data-destination="none">No destination</span>}
                      <span className="muted small"> {a.scope.effective.length} source{a.scope.effective.length === 1 ? '' : 's'}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="secondary" data-action="add-starters" disabled={busy} onClick={() => void simple(() => call('assistant:addStarters'))}>Add missing starter assistants</button>
          </>
        )}
      </section>

      <section className="grove-detail" aria-labelledby="asst-form-heading">
        {refreshProblem && (
          <div className="callout warn-box" role="alert" data-refresh-problem>
            <p>{refreshProblem}</p>
            <button type="button" className="secondary" data-action="refresh-assistants" disabled={busy} onClick={() => void retryRefresh()}>Refresh</button>
          </div>
        )}
        {selected === null ? (
          <div className="empty"><h2 id="asst-form-heading">Choose or create an assistant</h2><p className="muted">Pick an assistant from the list, or create a new one.</p></div>
        ) : (
          <>
            <form onSubmit={(e) => { e.preventDefault(); if (canSave) void save(); }} noValidate>
              <h2 id="asst-form-heading">{saved ? saved.name : 'New assistant'}{dirty && <span className="muted small"> · unsaved changes</span>}</h2>
              <div className="field-grid">
                <Field id="asst-name" label="Name"><input id="asst-name" type="text" value={draft.name} maxLength={MAX_PROFILE_NAME} autoComplete="off" onChange={(e) => set('name', e.target.value)} /></Field>
                <Field id="asst-role" label="Role" hint="One line that says what this assistant is for."><input id="asst-role" type="text" value={draft.role} maxLength={MAX_ROLE} autoComplete="off" onChange={(e) => set('role', e.target.value)} /></Field>
                <Field id="asst-instructions" label="Instructions" hint="Sent to the model as the assistant's standing instructions. Source text is never treated as instructions.">
                  <textarea id="asst-instructions" rows={5} value={draft.instructions} maxLength={MAX_INSTRUCTIONS} onChange={(e) => set('instructions', e.target.value)} />
                </Field>
                <Field id="asst-connection" label="Connection">
                  <select id="asst-connection" value={draft.connectionId} onChange={(e) => set('connectionId', e.target.value)}>
                    <option value="">None (instruction presets can still be used by Banshee)</option>
                    {connections.map((c) => <option key={c.connection.id} value={c.connection.id}>{c.connection.name} — {DESTINATION_LABELS[c.connection.destination]}</option>)}
                  </select>
                  {connections.length === 0 && <span className="muted small">There are no connections yet. Create one in the Connections tab.</span>}
                  {draftConnection && <DestinationBadge destination={draftConnection.destination} host={hostOf(draftConnection.endpoint)} long />}
                </Field>
                <Field id="asst-model" label="Model" hint={draftConnection?.modelId ? `Leave empty to use the connection's model (${draftConnection.modelId}).` : 'Leave empty to use the connection\'s model.'}>
                  <input id="asst-model" type="text" value={draft.modelId} spellCheck={false} autoComplete="off" onChange={(e) => set('modelId', e.target.value)} />
                </Field>
                <Field id="asst-temp" label="Temperature (optional)" hint="0 to 2. Empty uses the model's default.">
                  <input id="asst-temp" type="number" min={0} max={2} step={0.1} value={draft.temperature} onChange={(e) => set('temperature', e.target.value)} />
                </Field>
                <Field id="asst-tokens" label="Maximum reply length (optional)" hint="In tokens. Empty uses the model's default.">
                  <input id="asst-tokens" type="number" min={1} max={131072} step={1} value={draft.maxOutputTokens} onChange={(e) => set('maxOutputTokens', e.target.value)} />
                </Field>
              </div>
              {error && <p role="alert" className="error" data-grove-error>{error}</p>}
              {notice && <p role="status" className="ok small" data-grove-notice>{notice}</p>}
              <div className="dialog-actions">
                <button type="submit" data-action="save-assistant" disabled={!canSave}>{busy ? 'Working…' : 'Save assistant'}</button>
                {saved && dirty && <button type="button" className="secondary" onClick={() => { setDraft(fromView(current!)); setError(null); }}>Discard changes</button>}
                {saved && <button type="button" className="secondary" data-action="duplicate-assistant" disabled={busy || dirty} title={dirty ? 'Save first' : 'The copy has no approved sources: approve them again.'} onClick={() => void simple(() => call('assistant:duplicate', { id: saved.id }), (v) => onSelect(v.profile.id))}>Duplicate</button>}
                {saved && <button type="button" className="danger" data-action="delete-assistant" disabled={busy} onClick={() => setPending({ kind: 'delete', view: current! })}>Delete</button>}
              </div>
            </form>

            {current && scope && (
              <section className="scope" aria-labelledby="scope-heading" data-scope-panel>
                <h3 id="scope-heading">Sources this assistant may use</h3>
                <p className="muted small">Default: none. An assistant sees nothing from your library or writing until you approve it here. Imported books are never included unless you pick them.</p>
                <p className="scope-summary" data-scope-summary role="status">
                  {dest === null
                    ? 'No connection is selected, so nothing can be sent anywhere.'
                    : <>Requests would go to <DestinationBadge destination={dest} host={hostOf(current.connection!.endpoint)} long />.</>}
                  {' '}
                  {scope.effective.length === 0 ? <strong>No source material would be sent.</strong> : <strong>Would send: {scope.effective.map((g) => g.targetTitle).join(', ')}.</strong>}
                </p>
                <p className="muted small">In the reader or Captain’s Quarters, open Banshee to chat. Presets supply instructions only; Banshee’s own approvals decide which sources can be sent. Selecting a preset does not copy its permissions.</p>

                {scope.needsConfirmation.length > 0 && current.connection && (
                  <div className="callout warn-box" role="alert" data-needs-confirmation>
                    <p><strong>Waiting for your confirmation.</strong> {scope.needsConfirmation.length} approved source{scope.needsConfirmation.length === 1 ? ' was' : 's were'} approved for a nearer destination than this connection ({DESTINATION_LABELS[current.connection.destination]}). Nothing is sent to it until you confirm.</p>
                    <button type="button" data-action="confirm-scope" onClick={() => setPending({ kind: 'confirm', view: current, destination: current.connection!.destination, host: hostOf(current.connection!.endpoint) })}>
                      Review and confirm sending to {DESTINATION_LABELS[current.connection.destination].toLowerCase()}
                    </button>
                  </div>
                )}

                {current.profile.grants.length === 0 ? (
                  <p data-empty="grants">No sources approved.</p>
                ) : (
                  <ul className="grant-list" aria-label="Approved sources">
                    {current.profile.grants.map((g) => {
                      const state = !g.allowed ? 'revoked' : g.targetTitle === null ? 'unavailable' : scope.needsConfirmation.some((x) => x.id === g.id) ? 'waiting' : 'active';
                      return (
                        <li key={g.id} data-grant-state={state}>
                          <span>{grantLabel(g)}</span>
                          <span className="muted small"> — {state === 'active' ? 'approved' : state === 'waiting' ? 'approved, waiting for confirmation' : state === 'revoked' ? 'revoked' : 'no longer available'}</span>
                          <span className="grant-actions">
                            {g.allowed && <button type="button" className="secondary" data-action="revoke-grant" disabled={busy} onClick={() => void simple(() => call('assistant:revoke', { grantId: g.id }))}>Revoke</button>}
                            {!g.allowed && <button type="button" className="secondary" disabled={busy || g.targetTitle === null} onClick={() => {
                              const target = { profileId: g.profileId, grantKind: g.kind, targetId: g.targetId, parts: g.parts };
                              if (dest !== null && leavesThisComputer(dest)) setPending({ kind: 'grant', ...target, targetTitle: g.targetTitle ?? '', destination: dest, host: hostOf(current.connection!.endpoint) });
                              else void doGrant(target);
                            }}>Approve again</button>}
                            {!g.allowed && <button type="button" className="secondary" disabled={busy} onClick={() => void simple(() => call('assistant:forgetGrant', { grantId: g.id }))}>Forget</button>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}

                <fieldset className="grant-add" disabled={busy}>
                  <legend>Approve a source</legend>
                  <div className="field-grid">
                    <Field id="grant-kind" label="Kind">
                      <select id="grant-kind" value={grantKind} onChange={(e) => { setGrantKind(e.target.value as GrantKind); setGrantTarget(''); setGrantParts([]); }}>
                        <option value="project">A writing project</option>
                        <option value="libraryItem">An imported book</option>
                      </select>
                    </Field>
                    <Field id="grant-target" label={grantKind === 'project' ? 'Project' : 'Book'}>
                      <select id="grant-target" value={grantTarget} onChange={(e) => setGrantTarget(e.target.value)}>
                        <option value="">Choose…</option>
                        {(grantKind === 'project' ? projects.map((p) => ({ id: p.id, title: p.title })) : books.map((b) => ({ id: b.id, title: b.title })))
                          .filter((o) => !usedTargets.has(`${grantKind}:${o.id}`))
                          .map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                      </select>
                      {grantKind === 'libraryItem' && books.length === 0 && <span className="muted small">No imported books in the Library.</span>}
                    </Field>
                  </div>
                  {grantKind === 'project' && (
                    <div className="part-checks" role="group" aria-label="Parts of the project">
                      {GRANT_PARTS.map((p) => (
                        <label key={p} className="inline-check">
                          <input type="checkbox" checked={grantParts.includes(p)} onChange={(e) => setGrantParts((cur) => (e.target.checked ? [...cur, p] : cur.filter((x) => x !== p)))} /> {GRANT_PART_LABELS[p]}
                        </label>
                      ))}
                    </div>
                  )}
                  <button type="button" data-action="approve-source" disabled={!canGrant} onClick={startGrant}>Approve source</button>
                </fieldset>
              </section>
            )}
          </>
        )}
      </section>

      {pending?.kind === 'grant' && (
        <ModalDialog title="Send this source outside this computer?" titleId="confirm-grant-title" onClose={() => setPending(null)}>
          <p>You are approving <strong>{pending.targetTitle}</strong>{pending.grantKind === 'project' ? ` (${pending.parts.map((p) => GRANT_PART_LABELS[p].toLowerCase()).join(', ')})` : ''} for this assistant.</p>
          <p><DestinationBadge destination={pending.destination} host={pending.host} /> {DESTINATION_EXPLANATIONS[pending.destination]}</p>
          <p className="muted small">Only the passages needed for a request you make are sent, never the whole library. You can revoke this at any time.</p>
          <div className="dialog-actions">
            <button type="button" data-action="confirm-destination" onClick={() => { const p = pending; setPending(null); void doGrant({ profileId: p.profileId, grantKind: p.grantKind, targetId: p.targetId, parts: p.parts, confirm: p.destination }); }}>Approve and allow sending to {DESTINATION_LABELS[pending.destination].toLowerCase()}</button>
            <button type="button" className="secondary" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </ModalDialog>
      )}
      {pending?.kind === 'confirm' && (
        <ModalDialog title={`Allow “${pending.view.profile.name}” to send approved sources to this connection?`} titleId="confirm-scope-title" onClose={declineDestination}>
          <p>The assistant <strong data-confirm-assistant>{pending.view.profile.name}</strong> uses <strong>{pending.view.connection?.name}</strong>. <DestinationBadge destination={pending.destination} host={pending.host} /> {DESTINATION_EXPLANATIONS[pending.destination]}</p>
          <p>Approved sources that would be allowed to go there:</p>
          <ul>{pending.view.profile.grants.filter((g) => g.allowed && g.targetTitle !== null).map((g) => <li key={g.id}>{grantLabel(g)}</li>)}</ul>
          <p className="muted small">If you do not confirm, those sources stay approved but nothing is sent to this connection.</p>
          <div className="dialog-actions">
            <button type="button" data-action="confirm-scope-yes" onClick={() => void confirmDestination(pending)}>Confirm</button>
            <button type="button" className="secondary" data-action="confirm-scope-no" onClick={declineDestination}>Not now</button>
          </div>
        </ModalDialog>
      )}
      {pending?.kind === 'delete' && (
        <ModalDialog title={`Delete “${pending.view.profile.name}”?`} titleId="delete-asst-title" onClose={() => setPending(null)}>
          <p>The assistant and its approved sources are deleted. Your library and writing are not changed.</p>
          <div className="dialog-actions">
            <button type="button" className="danger" data-action="confirm-delete-assistant" onClick={() => { const p = pending; setPending(null); void simple(() => call('assistant:delete', { id: p.view.profile.id }), () => onSelect(null)); }}>Delete assistant</button>
            <button type="button" className="secondary" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
