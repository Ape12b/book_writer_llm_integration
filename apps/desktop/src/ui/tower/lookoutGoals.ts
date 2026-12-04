import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GoalRecord } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';

export interface LookoutGoalsQuery { goals: GoalRecord[] | null; loading: boolean; error: string | null; reload(): Promise<void> }
export const LookoutGoalsContext = createContext<LookoutGoalsQuery | null>(null);

/** One goals source shared by the overview and Captain's Log; never estimates achieved progress. */
export function useLookoutGoals(projectId: string): LookoutGoalsQuery {
  const app = useApp();
  const [goals, setGoals] = useState<GoalRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(false), generation = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    try {
      const records = await call('haunting:goals', { projectId });
      if (alive.current && mine === generation.current) { setGoals(records.filter(goal => !goal.archivedAt)); setError(null); }
    } catch (cause) {
      if (alive.current && mine === generation.current) setError(cause instanceof Error ? cause.message : 'The saved goals could not be loaded.');
    } finally { if (alive.current && mine === generation.current) setLoading(false); }
  }, [projectId]);
  useEffect(() => {
    alive.current = true; setGoals(null); setError(null); void reload();
    const focus = () => { void reload(); };
    window.addEventListener('focus', focus);
    return () => { alive.current = false; generation.current++; window.removeEventListener('focus', focus); };
  }, [reload, app.dataVersion]);
  return useMemo(() => ({ goals, loading, error, reload }), [goals, loading, error, reload]);
}
