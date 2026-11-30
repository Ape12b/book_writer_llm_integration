// Query hooks of the Astronomy Tower (NF-03, refinement task 19). Presentation consumes ONLY the typed results of the `analytics:*` commands through
// these hooks (no storage access, no recounting in the UI). A hook loads on mount, reloads when the window regains focus or stored data changed
// elsewhere, polls while a refresh runs (or while a queued lore reindex is still settling), and keeps the old numbers on screen when a reload fails.
import { useCallback, useEffect, useRef, useState } from 'react';
import { safeDetail, type CountsState, type LoreMentionsView, type WordCountsView } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';

export interface AnalyticsQuery<V> {
  data: V | null;
  /** True until the first result (or error) arrived. */
  loading: boolean;
  /** Redacted message of the last failed load; the old data stays in `data`. */
  error: string | null;
  /** The user chose Refresh and the recount is not reported as finished yet (shows Cancel at once, before the next poll). */
  requested: boolean;
  /** The user cancelled the last refresh of this view. */
  cancelled: boolean;
  /** Polite sentence for the live region: starts, finishes, cancels, fails. */
  announcement: string;
  reload(): Promise<void>;
  /** Refresh: recount everything in the background. */
  refresh(): Promise<void>;
  cancel(): Promise<void>;
}

interface Config<V> {
  projectId: string;
  load(): Promise<V>;
  startRebuild(): Promise<unknown>;
  cancelRebuild(): Promise<{ cancelled: boolean }>;
  stateOf(v: V): CountsState;
  staleOf(v: V): number;
  what: string;
}

const REBUILD_POLL_MS = 400;
const SETTLE_POLL_MS = 1500;
const SETTLE_TRIES = 12;

/** Redacted, short text for a failed command (the message of a CommandError is already safe; this is the second line of defence). */
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const errorText = (e: unknown): string => safeDetail(e instanceof Error ? e.message : 'Something went wrong', [], 240) || 'Something went wrong';

function usePolled<V>(cfg: Config<V>): AnalyticsQuery<V> {
  const app = useApp();
  const [data, setData] = useState<V | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const seq = useRef(0);
  const alive = useRef(true);
  const settle = useRef(0);
  const requestedRef = useRef(false);
  const lastState = useRef<CountsState | null>(null);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async (): Promise<void> => {
    const mine = ++seq.current;
    try {
      const v = await cfgRef.current.load();
      if (!alive.current || mine !== seq.current) return;
      setData(v);
      setError(null);
      const st = cfgRef.current.stateOf(v);
      // A refresh counts as finished once a result after it was started no longer says "rebuilding".
      const wasRequested = requestedRef.current;
      if (wasRequested && st !== 'rebuilding') { requestedRef.current = false; setRequested(false); }
      if ((lastState.current === 'rebuilding' || wasRequested) && st !== 'rebuilding') {
        const left = cfgRef.current.staleOf(v);
        setAnnouncement(left === 0 ? `Refresh finished. ${cap(cfgRef.current.what)} are up to date.` : `Refresh stopped. ${left} ${left === 1 ? 'document is' : 'documents are'} still out of date.`);
      }
      lastState.current = st;
    } catch (e) {
      if (!alive.current || mine !== seq.current) return;
      setError(errorText(e));
      setAnnouncement(`Could not load ${cfgRef.current.what}. ${errorText(e)}`);
      if (requestedRef.current) { requestedRef.current = false; setRequested(false); }
    } finally {
      if (alive.current && mine === seq.current) setLoading(false);
    }
  }, []);

  // Load again when the project changes, stored data changed elsewhere (recovery) or the window regains focus (the user may have edited in the Writing Hall).
  useEffect(() => { setData(null); setLoading(true); setError(null); setCancelled(false); lastState.current = null; settle.current = 0; void reload(); }, [cfg.projectId, reload, app.dataVersion]);
  useEffect(() => {
    const onFocus = (): void => { settle.current = 0; void reload(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  // Polling: fast while a refresh runs, slow and bounded while a queued repair (a lore reindex) has not started reporting yet.
  const state = data ? cfg.stateOf(data) : null;
  useEffect(() => {
    if (!data) return;
    let delay: number | null = null;
    if (state === 'rebuilding' || requested) { delay = REBUILD_POLL_MS; settle.current = 0; }
    else if (state === 'partiallyStale' && settle.current < SETTLE_TRIES) { delay = SETTLE_POLL_MS; settle.current += 1; }
    if (delay === null) return;
    const t = setTimeout(() => { void reload(); }, delay);
    return () => clearTimeout(t);
  }, [data, state, requested, reload]);

  const refresh = useCallback(async (): Promise<void> => {
    setCancelled(false);
    requestedRef.current = true;
    setRequested(true);
    setAnnouncement(`Refreshing ${cfgRef.current.what}.`);
    try {
      await cfgRef.current.startRebuild();
    } catch (e) {
      requestedRef.current = false;
      setRequested(false);
      setError(errorText(e));
      setAnnouncement(`Could not start the refresh. ${errorText(e)}`);
      return;
    }
    await reload();
  }, [reload]);

  const cancel = useCallback(async (): Promise<void> => {
    try {
      const r = await cfgRef.current.cancelRebuild();
      setCancelled(r.cancelled);
      setAnnouncement(r.cancelled ? 'Cancelling the refresh.' : 'There was no refresh to cancel.');
    } catch (e) {
      setError(errorText(e));
    }
    requestedRef.current = false;
    setRequested(false);
    settle.current = 0;
    await reload();
  }, [reload]);

  return { data, loading, error, requested, cancelled, announcement, reload, refresh, cancel };
}

export function useWordCounts(projectId: string): AnalyticsQuery<WordCountsView> {
  return usePolled<WordCountsView>({
    projectId,
    what: 'word counts',
    load: () => call('analytics:wordCounts', { projectId }),
    startRebuild: () => call('analytics:rebuildCounts', { projectId }),
    cancelRebuild: () => call('analytics:cancelRebuild', { projectId }),
    stateOf: (v) => v.state,
    staleOf: (v) => v.staleCount
  });
}

export function useLoreMentions(projectId: string): AnalyticsQuery<LoreMentionsView> {
  return usePolled<LoreMentionsView>({
    projectId,
    what: 'lore mention counts',
    load: () => call('analytics:loreMentions', { projectId }),
    startRebuild: () => call('analytics:rebuildMentions', { projectId }),
    cancelRebuild: () => call('analytics:cancelMentionRebuild', { projectId }),
    stateOf: (v) => v.state,
    staleOf: (v) => v.staleCount
  });
}
