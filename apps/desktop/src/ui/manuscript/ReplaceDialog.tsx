// Replace-all with preview and one Undo (NF-09, refinement task 12). Two explicit actions, both started by the author:
// - canonical: "Use canonical name in manuscript": explicit mentions of one entry get the entry's current title as their written text.
// - text: "Rename text across manuscript": plain-text occurrences of the entry's name or aliases are replaced by text the author types.
// The preview lists every change with its document and surrounding words, each with an include box; matches that cannot be changed safely
// are listed separately and never replaced. Apply writes every chosen document in one transaction (the server re-checks every revision) and
// one Undo puts all of them back. The lore entry itself is never renamed here.
import { useEffect, useRef, useState } from 'react';
import type { ReplaceBatchView, ReplaceItem, ReplaceMode, ReplacementPreview, ReplaceUndoResult } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { saves } from './registry';
import { countsLabel, documentsToCheck, groupByDocument } from './selectionLogic';

const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

export interface ReplaceTarget { projectId: string; loreId: string; loreTitle: string; mode: ReplaceMode }

const Ctx = ({ prefix, mid, suffix, kind }: { prefix: string; mid: string; suffix: string; kind: 'del' | 'ins' }) => (
  <span className={`rep-ctx rep-${kind}`}>…{prefix}<mark>{mid}</mark>{suffix}…</span>
);

/** Saves every open document of the project and says why not when something stays unsaved: a replace-all never races unsaved editor text. */
async function settleEditors(projectId: string): Promise<string | null> {
  await saves.flushAll().catch(() => undefined);
  const open = saves.unresolvedFor(projectId);
  if (open.length === 0) return null;
  return `${open.length === 1 ? 'A document has' : `${open.length} documents have`} edits that are not saved yet, so nothing was changed. Resolve the save problem in the editor (retry the save or export the text), then try again.`;
}

export function ReplaceDialog({ target, onClose }: { target: ReplaceTarget; onClose(): void }) {
  const app = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [replacement, setReplacement] = useState(target.loreTitle);
  const [preview, setPreview] = useState<ReplacementPreview | null>(null);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<ReplaceBatchView | null>(null);
  const [undone, setUndone] = useState<ReplaceUndoResult | null>(null);
  const inFlight = useRef(false);
  // One id per opened preview: a double click on Apply can only apply once.
  const requestId = useRef(crypto.randomUUID());

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  async function runPreview(): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const stop = await settleEditors(target.projectId);
      if (stop) { setError(stop); return; }
      const p = await call('replace:preview', { projectId: target.projectId, loreId: target.loreId, mode: target.mode, ...(target.mode === 'text' ? { to: replacement } : {}) });
      requestId.current = crypto.randomUUID();
      setPreview(p);
      setIncluded(new Set(p.plan.items.map((i) => i.id)));
    } catch (e) { setError(message(e)); setPreview(null); } finally { inFlight.current = false; setBusy(false); }
  }
  // The canonical preview needs no input, so it opens straight away; the text preview waits for the typed replacement.
  useEffect(() => { if (target.mode === 'canonical') void runPreview(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function apply(): Promise<void> {
    if (inFlight.current || !preview || included.size === 0) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const stop = await settleEditors(target.projectId);
      if (stop) { setError(stop); return; }
      const r = await call('replace:apply', {
        requestId: requestId.current, projectId: target.projectId, loreId: target.loreId, mode: target.mode, to: preview.plan.to,
        itemIds: [...included], documents: documentsToCheck(preview.plan.items, included)
      });
      setApplied(r.batch);
      app.bumpData(); // open editors reload the changed documents (everything was saved first)
    } catch (e) { setError(message(e)); } finally { inFlight.current = false; setBusy(false); }
  }

  async function undo(): Promise<void> {
    if (inFlight.current || !applied) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const stop = await settleEditors(target.projectId);
      if (stop) { setError(stop); return; }
      const r = await call('replace:undo', { batchId: applied.id });
      setUndone(r);
      app.bumpData();
    } catch (e) { setError(message(e)); } finally { inFlight.current = false; setBusy(false); }
  }

  const toggle = (id: string, on: boolean): void => setIncluded((cur) => { const n = new Set(cur); if (on) n.add(id); else n.delete(id); return n; });
  const groups = preview ? groupByDocument(preview.plan.items) : [];
  const docCount = new Set(preview?.plan.items.filter((i) => included.has(i.id)).map((i) => i.documentId)).size;
  const title = target.mode === 'canonical' ? 'Use canonical name in manuscript' : 'Rename text across manuscript';
  const close = (): void => { if (!inFlight.current) onClose(); };
  const plan = preview?.plan;

  return (
    <dialog ref={ref} className="dialog replace-dialog" aria-labelledby="replace-title" data-testid="replace-dialog" onCancel={(e) => { e.preventDefault(); close(); }}>
      <h2 id="replace-title">{title}: {target.loreTitle}</h2>
      {!applied && target.mode === 'canonical' && <p className="muted">Mentions of this entry keep pointing at it; only the words written in the manuscript change to the entry’s current name. The entry itself is not changed.</p>}
      {!applied && target.mode === 'text' && (
        <>
          <p className="muted">Replaces the entry’s name and aliases where they appear as plain text. Mentions you inserted with @ keep the words you wrote. The entry itself is not renamed.</p>
          <form onSubmit={(e) => { e.preventDefault(); void runPreview(); }}>
            <label htmlFor="replace-with">Replace with</label>
            <input id="replace-with" type="text" maxLength={300} autoFocus value={replacement} onChange={(e) => { setReplacement(e.target.value); setPreview(null); }} />
            <div className="dialog-actions"><button type="submit" disabled={busy || replacement.trim() === ''} data-action="replace-preview">Preview changes</button></div>
          </form>
        </>
      )}
      {error && <p role="alert" className="error" data-testid="replace-error">{error}</p>}
      {busy && !applied && !preview && <p role="status" className="muted">Reading the manuscript…</p>}

      {preview && plan && !applied && (
        <section aria-label="Preview of changes">
          <p role="status" data-testid="replace-summary"><strong>{countsLabel(included.size, docCount)}</strong> will be made{plan.items.length !== included.size ? ` (${plan.items.length - included.size} left out)` : ''}. New text: “{plan.to}”.</p>
          {plan.items.length === 0 && <p className="muted">Nothing needs to change.{plan.alreadyEqual > 0 ? ` ${plan.alreadyEqual} place${plan.alreadyEqual === 1 ? '' : 's'} already read “${plan.to}”.` : ''}</p>}
          {plan.items.length > 0 && (
            <div className="dialog-actions rep-bulk">
              <button type="button" className="secondary" onClick={() => setIncluded(new Set(plan.items.map((i) => i.id)))}>Include all</button>
              <button type="button" className="secondary" onClick={() => setIncluded(new Set())}>Exclude all</button>
            </div>
          )}
          <div className="rep-list" role="group" aria-label="Changes">
            {groups.map((g) => (
              <div key={g.documentId} className="rep-doc" data-document-id={g.documentId}>
                <h3>{g.title} <span className="muted">({g.items.length})</span></h3>
                <ul>
                  {g.items.map((i: ReplaceItem) => (
                    <li key={i.id} data-item-id={i.id}>
                      <label>
                        <input type="checkbox" checked={included.has(i.id)} onChange={(e) => toggle(i.id, e.target.checked)}
                          aria-label={`Change “${i.from}” to “${i.to}” in ${i.documentTitle}`} />{' '}
                        <span className="rep-pair">
                          <Ctx prefix={i.prefix} mid={i.from} suffix={i.suffix} kind="del" />
                          <span aria-hidden="true"> → </span>
                          <Ctx prefix={i.prefix} mid={i.to} suffix={i.suffix} kind="ins" />
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {(plan.explicitKept > 0 || plan.alreadyEqual > 0) && plan.items.length > 0 && (
            <p className="muted small">{plan.explicitKept > 0 ? `${plan.explicitKept} mention${plan.explicitKept === 1 ? '' : 's'} inserted with @ keep the words you wrote. ` : ''}{plan.alreadyEqual > 0 ? `${plan.alreadyEqual} place${plan.alreadyEqual === 1 ? '' : 's'} already read “${plan.to}”.` : ''}</p>
          )}
          {plan.ambiguous.length > 0 && (
            <details className="rep-skipped" open data-testid="replace-ambiguous">
              <summary>Not changed: could mean another entry ({plan.ambiguous.length})</summary>
              <ul>{plan.ambiguous.map((a) => (
                <li key={a.id}><strong>{a.documentTitle}</strong>: …{a.prefix}<mark>{a.matched}</mark>{a.suffix}… <span className="muted">(also {a.others.join(', ')})</span></li>
              ))}</ul>
            </details>
          )}
          {plan.unsupported.length > 0 && (
            <details className="rep-skipped" open data-testid="replace-unsupported">
              <summary>Not changed: cannot be changed safely ({plan.unsupported.length})</summary>
              <ul>{plan.unsupported.map((a) => (
                <li key={a.id}><strong>{a.documentTitle}</strong>: …{a.prefix}<mark>{a.matched}</mark>{a.suffix}… <span className="muted">({a.reason})</span></li>
              ))}</ul>
            </details>
          )}
        </section>
      )}

      {applied && (
        <section aria-label="Result" data-testid="replace-result">
          {!undone ? (
            <>
              <p role="status" data-testid="replace-applied"><strong>Applied {countsLabel(applied.changes, applied.documents.length)}.</strong> Each document keeps its earlier version, and one Undo puts them all back.</p>
              <ul>{applied.documents.map((d) => <li key={d.documentId}>{d.title}: {d.changes}</li>)}</ul>
            </>
          ) : (
            <>
              <p role="status" data-testid="replace-undone"><strong>{undone.restored === 0 ? 'Nothing was put back.' : `Put back ${undone.restored} ${undone.restored === 1 ? 'document' : 'documents'}.`}</strong></p>
              {undone.refused.length > 0 && (
                <div role="alert" data-testid="replace-refused">
                  <p>{undone.refused.length === 1 ? 'One document was' : `${undone.refused.length} documents were`} left as they are:</p>
                  <ul>{undone.refused.map((r) => <li key={r.documentId}><strong>{r.title}</strong>: {r.reason}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <div className="dialog-actions">
        {!applied && <button type="button" disabled={busy || !preview || included.size === 0} onClick={() => void apply()} data-action="replace-apply">Apply {included.size > 0 ? countsLabel(included.size, docCount) : 'changes'}</button>}
        {applied && !undone && <button type="button" disabled={busy} onClick={() => void undo()} data-action="replace-undo">Undo all</button>}
        {error && !applied && preview && <button type="button" className="secondary" disabled={busy} onClick={() => void runPreview()}>Preview again</button>}
        <button type="button" className="secondary" disabled={busy} onClick={close} data-action="replace-close">{applied ? 'Close' : 'Cancel'}</button>
      </div>
    </dialog>
  );
}

/** A line above the editor while the latest replace-all can still be undone (it survives a restart: the journal is in the database). */
export function ReplaceUndoStrip({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const app = useApp();
  const [batch, setBatch] = useState<ReplaceBatchView | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReplaceUndoResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void call('replace:latest', { projectId }).then((b) => { if (alive) setBatch(b); }).catch(() => undefined);
    return () => { alive = false; };
  }, [projectId, refreshKey, app.dataVersion]);

  async function undo(): Promise<void> {
    if (!batch || busy) return;
    setBusy(true);
    setError(null);
    try {
      const stop = await settleEditors(projectId);
      if (stop) { setError(stop); return; }
      const r = await call('replace:undo', { batchId: batch.id });
      setResult(r);
      setBatch(null);
      app.bumpData();
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  if (result) {
    return (
      <div className="replace-strip" role="status" data-testid="replace-strip-result">
        {result.restored === 0 ? 'Nothing was put back.' : `Put back ${result.restored} ${result.restored === 1 ? 'document' : 'documents'}.`}
        {result.refused.map((r) => <span key={r.documentId}> {r.title}: {r.reason}</span>)}
        <button type="button" className="secondary" onClick={() => setResult(null)}>Dismiss</button>
      </div>
    );
  }
  if (!batch) return null;
  const open = batch.documents.filter((d) => d.state === 'applied').length;
  return (
    <div className="replace-strip" role="group" aria-label="Last replace-all" data-testid="replace-strip">
      <span>Last replace-all for “{batch.loreTitle}”: {countsLabel(batch.changes, batch.documents.length)} ({open} still to put back).</span>
      <button type="button" disabled={busy} onClick={() => void undo()} data-action="replace-strip-undo">Undo</button>
      {error && <span role="alert" className="error"> {error}</span>}
    </div>
  );
}
