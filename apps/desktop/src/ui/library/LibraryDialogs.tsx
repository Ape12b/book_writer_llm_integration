import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Collection, LibraryEntry, RemovalMode, RemovedEntry } from '@nocturne/domain';
import { call } from '../app/api';
import { combinedSaves } from '../app/combinedSaves';
import { dirtyForms } from '../app/navGuard';

/** Modal dialog. Escape closes only this dialog (it never navigates). */
export function ModalDialog({ title, titleId, onClose, children }: { title: string; titleId: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/** Shared by the book dialog and the writing-project picker; it never opens a second modal. */
export function RemovalControls({ entry, onClose, onDone, onBusyChange }: { entry: LibraryEntry; onClose(): void; onDone(removed: RemovedEntry): void; onBusyChange?(busy:boolean):void }) {
  const imported = entry.kind === 'imported';
  const [mode, setMode] = useState<RemovalMode>(imported ? 'catalog' : 'project');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if(busyRef.current)return;
    busyRef.current=true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      if(!imported){
        if(dirtyForms().length>0)throw new Error('Finish or cancel your unsaved forms before deleting a project. Your changes are still here.');
        if(await combinedSaves.flushAllAndCount()>0)throw new Error('Some writing or journal changes could not be saved. Resolve them before deleting this project.');
      }
      onDone(await call('library:remove', { itemId: entry.id, mode }));
    } catch (e) {
      setError(errText(e));
    } finally {
      busyRef.current=false;setBusy(false);onBusyChange?.(false);
    }
  }

  return (
    <>
      {imported ? (
        <fieldset className="remove-choices" disabled={busy}>
          <legend>Choose what to delete</legend>
          <label>
            <input type="radio" name="remove-mode" value="catalog" checked={mode === 'catalog'} onChange={() => setMode('catalog')} />
            <span><strong>Delete from the Library only.</strong> Keep the stored copy. Restore the book from Removed whenever you need it.</span>
          </label>
          <label>
            <input type="radio" name="remove-mode" value="original" checked={mode === 'original'} onChange={() => setMode('original')} />
            <span><strong>Also move the stored copy to trash.</strong> Restore both from Removed until you explicitly delete them permanently there.</span>
          </label>
        </fieldset>
      ) : (
        <p>
          <strong>This moves the project and its book to Removed.</strong> Chapters, scenes, lore, journal entries and their references stay together. Restore brings everything back.
        </p>
      )}
      <p className="muted">
        {imported ? 'The file you originally imported, outside Prose & Plunder, is never changed or deleted.' : 'Nothing is erased in this step.'}
      </p>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="danger" data-action="confirm-remove" disabled={busy} onClick={() => void submit()}>{busy?'Deleting…':imported?'Delete book':'Delete project'}</button>
        <button type="button" className="secondary" autoFocus disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </>
  );
}

export function RemoveDialog({entry,onClose,onDone}:{entry:LibraryEntry;onClose():void;onDone(removed:RemovedEntry):void}) {
  const [busy,setBusy]=useState(false);
  return <ModalDialog title={`Delete ${entry.kind==='imported'?'book':'project'} “${entry.title}”?`} titleId="remove-title" onClose={()=>{if(!busy)onClose();}}>
    <RemovalControls entry={entry} onClose={onClose} onDone={onDone} onBusyChange={setBusy}/>
  </ModalDialog>;
}

export function PurgeDialog({ entry, onClose, onDone }: { entry: RemovedEntry; onClose(): void; onDone(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await call('library:purge', { itemId: entry.id, confirm: true });
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }
  return (
    <ModalDialog title={`Delete “${entry.title}” permanently?`} titleId="purge-title" onClose={onClose}>
      <p>
        <strong>This cannot be undone.</strong> The stored copy of the book and its Library entry are deleted from Prose &amp; Plunder.
        The file you originally imported, outside Prose &amp; Plunder, is not affected.
      </p>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="danger" data-action="confirm-purge" disabled={busy} onClick={() => void submit()}>Delete permanently</button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>Keep it in Removed</button>
      </div>
    </ModalDialog>
  );
}

export type CollectionDialogMode = { kind: 'create' } | { kind: 'rename'; collection: Collection } | { kind: 'delete'; collection: Collection };

export function CollectionDialog({ mode, onClose, onDone }: { mode: CollectionDialogMode; onClose(): void; onDone(c: Collection | null): void }) {
  const [name, setName] = useState(mode.kind === 'rename' ? mode.collection.name : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (mode.kind === 'create') onDone(await call('collection:create', { name }));
      else if (mode.kind === 'rename') onDone(await call('collection:rename', { id: mode.collection.id, expectedRevision: mode.collection.revision, name }));
      else { await call('collection:delete', { id: mode.collection.id }); onDone(null); }
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }

  if (mode.kind === 'delete') {
    return (
      <ModalDialog title={`Delete collection “${mode.collection.name}”?`} titleId="collection-title" onClose={onClose}>
        <p>Only the collection is deleted. The {mode.collection.itemCount} item{mode.collection.itemCount === 1 ? '' : 's'} in it stay in your Library.</p>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" data-action="confirm-collection" disabled={busy} onClick={() => void submit()}>Delete collection</button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </ModalDialog>
    );
  }
  return (
    <ModalDialog title={mode.kind === 'create' ? 'New collection' : 'Rename collection'} titleId="collection-title" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void submit(); }}>
        <label htmlFor="collection-name">Collection name</label>
        <input id="collection-name" value={name} maxLength={80} autoFocus autoComplete="off" onChange={(e) => setName(e.target.value)} />
        {error && <p role="alert" className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" disabled={busy || !name.trim()}>{mode.kind === 'create' ? 'Create collection' : 'Save name'}</button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </form>
    </ModalDialog>
  );
}
