// The Tower's remembered view state as a hook (NF-03, refinement task 19): workspace state tower:<projectId> plus an in-memory copy, so that coming
// back from a passage (Back in the Writing Hall) shows the same view. Scroll is memory only. Pure parts (types, sanitizing) are in towerPrefs.ts.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EvidenceBack } from '@nocturne/domain';
import { call } from '../app/api';
import { lastEvidenceBack } from './evidenceNav';
import { DEFAULT_TOWER_STATE, sanitizeTowerState, type TowerViewState } from './towerPrefs';

// ---- in-memory part ----------------------------------------------------------------------------------------------------------------

const cache = new Map<string, TowerViewState>();
const scrolls = new Map<string, number>();
const handledBack = new WeakSet<EvidenceBack>();

const key = (projectId: string): string => `tower:${projectId}`;

/** The Tower scrolls the app's content area; its position is kept so that Back from a passage puts the reader where they were. */
const scroller = (): HTMLElement | null => document.querySelector<HTMLElement>('main.content');
export function rememberScroll(projectId: string): void { const s = scroller(); if (s) scrolls.set(projectId, s.scrollTop); }
export function restoreScroll(projectId: string): void { const s = scroller(); const y = scrolls.get(projectId); if (s && y !== undefined) s.scrollTop = y; }

/**
 * The Tower count the user last opened a passage from, if they are now coming back to this project's Tower and it was not handled yet.
 * Reading does not consume it (React may render twice); `markReturnHandled` does.
 */
export function pendingReturn(projectId: string): EvidenceBack | null {
  const b = lastEvidenceBack();
  return b && !handledBack.has(b) && b.route.endsWith(`/${projectId}`) ? b : null;
}
export function markReturnHandled(b: EvidenceBack): void { handledBack.add(b); }

export interface TowerStateApi {
  state: TowerViewState;
  /** False until the saved state was read (the Tower shows its loading state until then, so saved filters are not flashed away). */
  loaded: boolean;
  update(patch: Partial<TowerViewState> | ((s: TowerViewState) => Partial<TowerViewState>)): void;
}

export function useTowerState(projectId: string): TowerStateApi {
  const [state, setState] = useState<TowerViewState>(() => cache.get(projectId) ?? DEFAULT_TOWER_STATE);
  const [loaded, setLoaded] = useState<boolean>(() => cache.has(projectId));
  const latest = useRef(state);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (cache.has(projectId)) return;
    let live = true;
    void call('workspace:get', { workspace: key(projectId) })
      .then((saved) => { if (live) { const s = sanitizeTowerState(saved); cache.set(projectId, s); latest.current = s; setState(s); setLoaded(true); } })
      .catch(() => { if (live) { cache.set(projectId, DEFAULT_TOWER_STATE); setLoaded(true); } }); // a view preference is only a convenience
    return () => { live = false; };
  }, [projectId]);

  const persistNow = useCallback(() => {
    timer.current = null;
    void call('workspace:set', { workspace: key(projectId), state: { ...latest.current } }).catch(() => undefined);
  }, [projectId]);

  const update = useCallback((patch: Partial<TowerViewState> | ((s: TowerViewState) => Partial<TowerViewState>)) => {
    const next = { ...latest.current, ...(typeof patch === 'function' ? patch(latest.current) : patch) };
    latest.current = next;
    cache.set(projectId, next);
    setState(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(persistNow, 250);
  }, [projectId, persistNow]);

  // Leaving the Tower (route change) must not drop the last change.
  useEffect(() => () => { if (timer.current) { clearTimeout(timer.current); persistNow(); } }, [persistNow]);

  return { state, loaded, update };
}
