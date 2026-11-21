import { useEffect, useRef, useState } from 'react';
import type { Project } from '@nocturne/domain';
import { useApp } from './AppState';

export interface ProjectPickerProps {
  /** Escape or backdrop dismissal: close the dialog without leaving the current screen. */
  onDismiss(): void;
  /** Cancel button: return to the Academy. */
  onCancel(): void;
  onOpen(project: Project): void;
}

export function ProjectPicker({ onDismiss, onCancel, onOpen }: ProjectPickerProps) {
  const { projects, createProject, createDemo } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key per open dialog: a double click cannot create two projects.
  const requestId = useRef(crypto.randomUUID());
  const demoRequestId = useRef(crypto.randomUUID());

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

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
    <dialog ref={ref} className="dialog" aria-labelledby="picker-title" onCancel={(e) => { e.preventDefault(); onDismiss(); }}>
      <h2 id="picker-title">Choose a writing project</h2>
      {projects.length === 0 ? (
        <p className="muted">You have no projects yet. Create one, or add the clearly marked sample project.</p>
      ) : (
        <ul className="picker-list">
          {projects.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onOpen(p)}>
                <strong>{p.title}</strong>
                <span className="muted"> {p.origin === 'demo' ? '(sample) ' : ''}· {p.status}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) void run(() => createProject(title.trim(), requestId.current)); }}>
        <label htmlFor="new-project-title">New project title</label>
        <input id="new-project-title" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !title.trim()}>Create project</button>
          <button type="button" disabled={busy} onClick={() => void run(() => createDemo(demoRequestId.current))}>Add sample project</button>
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        </div>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
    </dialog>
  );
}