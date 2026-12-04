import { useSyncExternalStore } from 'react';
import { SAVE_LABEL } from '../manuscript/DocEditor';
import { combinedSaves } from './combinedSaves';

/** Keep the navbar quiet after saving; pending edits and save failures remain visible. */
export function SaveStatus() {
  const snap = useSyncExternalStore(combinedSaves.subscribe, combinedSaves.getSnapshot);
  if (snap.state === 'idle') return null;
  const extra = snap.state === 'failed' ? ` (${snap.failed})` : '';
  return (
    <span hidden={snap.state === 'saved'} className={`save-state save-${snap.state}`} role="status" aria-live="polite" id="topbar-save-state" data-save-state={snap.state}>
      {SAVE_LABEL[snap.state]}{extra}
    </span>
  );
}
