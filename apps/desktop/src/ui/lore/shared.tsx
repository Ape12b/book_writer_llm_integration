import { useEffect, useReducer, useState } from 'react';
import { call } from '../app/api';
import { SAVE_LABEL } from '../manuscript/DocEditor';
import { downloadText } from '../manuscript/registry';
import type { DraftView } from './drafts';

export const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong');

/** Re-renders when a draft controller changes state. */
export function useDraftState(c: DraftView): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => c.subscribe(bump), [c]);
}

/** Small per-record save indicator; the top bar shows the combined state. */
export function DraftState({ controller, className }: { controller: DraftView; className?: string }) {
  useDraftState(controller);
  return (
    <span className={`save-state save-${controller.state}${className ? ' ' + className : ''}`} role="status" data-save-state={controller.state}>
      {SAVE_LABEL[controller.state]}
    </span>
  );
}

/** Shown while a record's latest edits are not saved. The text stays in the window; nothing is dropped. */
export function FailureAlert({ controller, exportName, exportText }: {
  controller: DraftView; exportName: string; exportText: () => string;
}) {
  useDraftState(controller);
  if (controller.state !== 'failed' || !controller.failure) return null;
  const f = controller.failure;
  return (
    <div className="save-alert" role="alert">
      <strong>Your latest edits are not saved.</strong>{' '}
      {f.conflict
        ? 'This record changed since it was opened. Your text is kept here and in a recovery file on this computer. Export it now, or restart the app to choose what to do with it.'
        : 'Your text is kept here and in a recovery file on this computer, so a crash or closing the app does not lose it. Retry now, or the app will offer it back on the next start.'}
      <span className="muted"> ({f.message})</span>
      <div className="dialog-actions">
        <button type="button" onClick={() => void controller.retry()}>Retry save</button>
        <button type="button" onClick={() => downloadText(exportName, exportText())}>Export unsaved text</button>
      </div>
    </div>
  );
}

/** Persists small view preferences (selection, filters) for one project and tab. */
export async function loadPrefs<T extends object>(key: string, defaults: T): Promise<T> {
  const saved = await call('workspace:get', { workspace: key });
  return { ...defaults, ...((saved ?? {}) as Partial<T>) };
}
export function savePrefs(key: string, value: object): void {
  void call('workspace:set', { workspace: key, state: { ...value } }).catch(() => undefined);
}

/** Updates part of a saved workspace state; used to open a record in another tab. */
export async function patchPrefs(key: string, patch: object): Promise<void> {
  const cur = (await call('workspace:get', { workspace: key })) ?? {};
  await call('workspace:set', { workspace: key, state: { ...cur, ...patch } });
}

export function useBusy() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function guarded(fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    try { await fn(); setError(null); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  return { busy, error, setError, guarded };
}
