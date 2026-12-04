import { useEffect, useRef, useState } from 'react';
import type { LibraryEntry, Project, RemovedEntry } from '@nocturne/domain';
import { isNeglected, describeDecay } from '@nocturne/domain';
import { CoverDecay } from '../pp/CoverDecay';
import { decayOf, useHauntingContext } from '../pp/hauntingContext';
import { useApp } from './AppState';
import { call } from './api';
import { RemovalControls } from '../library/LibraryDialogs';
import { projectBook } from '../library/deletionLogic';
import './preferences-polish.css';

export interface ProjectPickerProps {
  /** Escape or backdrop dismissal: close the dialog without leaving the current screen. */
  onDismiss(): void;
  /** Cancel button: return to the Academy. */
  onCancel(): void;
  onOpen(project: Project, action?: 'session' | 'goal'): void;
}

export function ProjectPicker({ onDismiss, onCancel, onOpen }: ProjectPickerProps) {
  const app=useApp();
  const { projects, createProject, createDemo } = app;
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const haunting = useHauntingContext();
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing,setRemoving]=useState<LibraryEntry|null>(null);
  const [removed,setRemoved]=useState<RemovedEntry[]>([]);
  const [lastRemoved,setLastRemoved]=useState<RemovedEntry|null>(null);
  const [notice,setNotice]=useState('');
  // One idempotency key per open dialog: a double click cannot create two projects.
  const requestId = useRef(crypto.randomUUID());
  const demoRequestId = useRef(crypto.randomUUID());

  // The list renders: evaluate decay now with the command layer's clock.
  useEffect(() => { void haunting.refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const refreshRemoved=async()=>setRemoved((await call('library:removed')).filter(entry=>entry.kind==='authored'));
  useEffect(()=>{void refreshRemoved().catch(reason=>setError(reason instanceof Error?reason.message:'Could not load deleted projects.'));},[projects,app.dataVersion]);
  const cancelRemoval=()=>{
    const id=removing?.projectId;setRemoving(null);
    requestAnimationFrame(()=>{if(id)document.querySelector<HTMLButtonElement>(`[data-delete-project="${id}"]`)?.focus();});
  };
  const askDelete=async(project:Project)=>{
    if(busy)return;setBusy(true);setError(null);
    try{setRemoving(projectBook(await call('library:list',{kind:'authored'}),project.id));setActionsFor(null);}
    catch(reason){setError(reason instanceof Error?reason.message:'This project could not be selected for deletion.');}
    finally{setBusy(false);}
  };
  const deleted=(entry:RemovedEntry)=>{
    setRemoving(null);setLastRemoved(entry);setNotice(`“${entry.title}” was moved to Removed. It can be restored.`);setError(null);
    void app.reloadProjects().catch(reason=>setError(reason instanceof Error?reason.message:'Could not refresh projects.'));
    void refreshRemoved().catch(()=>undefined);void haunting.refresh();
  };
  const restore=async(entry:RemovedEntry)=>{
    if(busy)return;setBusy(true);setError(null);
    try{await call('library:restore',{itemId:entry.id});await app.reloadProjects();await refreshRemoved();setLastRemoved(null);setNotice(`“${entry.title}” was restored.`);void haunting.refresh();}
    catch(reason){setError(reason instanceof Error?reason.message:'The project could not be restored.');}
    finally{setBusy(false);}
  };

  async function run(fn: () => Promise<Project>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onOpen(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="dialog project-picker" aria-labelledby="picker-title" onCancel={(e) => { e.preventDefault(); if(!busy){if(removing)cancelRemoval();else onDismiss();} }}>
      <h2 id="picker-title">Choose a writing project</h2>
      {notice&&!removing&&<div role="status" className="picker-delete-notice"><span>{notice}</span>{lastRemoved&&<button type="button" data-action="undo-delete-project" disabled={busy} onClick={()=>void restore(lastRemoved)}>Undo</button>}</div>}
      {removing?<section className="picker-delete-confirmation" aria-labelledby="picker-delete-title">
        <h3 id="picker-delete-title">Delete project “{removing.title}”?</h3>
        <RemovalControls key={removing.id} entry={removing} onClose={cancelRemoval} onDone={deleted} onBusyChange={setBusy}/>
      </section>:<>
      {projects.length === 0 ? (
        <p className="muted">You have no projects yet. Create one, or add the clearly marked sample project.</p>
      ) : (
        <ul className="picker-list">
          {projects.map((p) => {
            const d = decayOf(haunting.overview, p.id);
            const menu = !!d && (isNeglected(d.stage) || d.paused);
            return (
              <li key={p.id} data-project-id={p.id} data-decay-stage={d?.stage ?? 'fresh'}>
                <button type="button" className="picker-open-project" disabled={busy} aria-expanded={menu ? actionsFor === p.id : undefined} onClick={() => (menu ? setActionsFor(actionsFor === p.id ? null : p.id) : onOpen(p))}>
                  <CoverDecay projectId={p.id} className="pp-cover-mini"><span aria-hidden="true">✎</span></CoverDecay>
                  <span className="pp-picker-text">
                    <strong>{p.title}</strong>
                    <span className="muted"> {p.origin === 'demo' ? '(sample) ' : ''}· {p.status}{d && d.stage !== 'fresh' ? ` · ${describeDecay(d)}` : d?.paused ? ' · On hold' : ''}</span>
                  </span>
                </button>
                <button type="button" className="picker-delete-project" data-delete-project={p.id} aria-label={`Delete project “${p.title}”`} disabled={busy} onClick={()=>void askDelete(p)}>Delete project…</button>
                {menu && actionsFor === p.id && (
                  <div className="pp-neglect-actions" role="group" aria-label={`Actions for ${p.title}`}>
                    <button type="button" data-action="continue" onClick={() => onOpen(p)}>Continue writing</button>
                    {!d!.paused && <button type="button" data-action="short-session" onClick={() => onOpen(p, 'session')}>Start a short session</button>}
                    {!d!.paused && <button type="button" data-action="adjust-goal" onClick={() => onOpen(p, 'goal')}>Adjust goal</button>}
                    {d!.paused
                      ? <button type="button" data-action="resume" onClick={() => void haunting.setHold(p.id, false).catch((e) => setError(e instanceof Error ? e.message : 'Could not resume'))}>Resume project</button>
                      : <button type="button" data-action="hold" onClick={() => void haunting.setHold(p.id, true).catch((e) => setError(e instanceof Error ? e.message : 'Could not put on hold'))}>Put project on hold</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) void run(() => createProject(title.trim(), requestId.current)); }}>
        <label htmlFor="new-project-title">New project title</label>
        <input id="new-project-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !title.trim()}>Create project</button>
          <button type="button" disabled={busy} onClick={() => void run(() => createDemo(demoRequestId.current))}>Add sample project</button>
          <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
      </form>
      <details className="picker-removed-projects"><summary>Recently deleted projects ({removed.length})</summary>
        {removed.length===0?<p className="muted">Deleted projects stay recoverable here and in The Hold’s Removed list.</p>:<ul>{removed.map(entry=><li key={entry.id}><span>{entry.title}</span><button type="button" disabled={busy} data-action="restore-project" onClick={()=>void restore(entry)}>Restore</button></li>)}</ul>}
      </details>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
    </dialog>
  );
}
