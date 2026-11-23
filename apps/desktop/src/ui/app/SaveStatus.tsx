import { useSyncExternalStore } from 'react';
import { SAVE_LABEL } from '../manuscript/DocEditor';
import { combinedSaves } from './combinedSaves';

/** Shared top-bar save state. "Saved" is shown only when every edited record's save (manuscript, lore, notes) was acknowledged. */
export function SaveStatus() {
  const snap = useSyncExternalStore(combinedSaves.subscribe, combinedSaves.getSnapshot);
  if (snap.state === 'idle') return null;
  const extra = snap.state === 'failed' ? ` (${snap.failed})` : '';
  return (
    <span className={`save-state save-${snap.state}`} role="status" aria-live="polite" id="topbar-save-state" data-save-state={snap.state}>
      {SAVE_LABEL[snap.state]}{extra}
    </span>
  );
}
