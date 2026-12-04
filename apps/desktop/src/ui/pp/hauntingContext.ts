import { createContext, useContext } from 'react';
import type { HauntingOverview, ProjectDecayView } from '@nocturne/domain';
export type PendingAction = { projectId: string; action: 'session' | 'goal' } | null;
export interface HauntingValue {
  overview: HauntingOverview | null;
  /** Re-reads decay now. Call when a project list renders; the clock is the command layer's, not a timer. */
  refresh(): Promise<void>;
  setHold(projectId: string, paused: boolean): Promise<void>;
  /** An action chosen from the neglected-project menu, consumed by the Writing Hall panel after navigation. */
  pending: PendingAction;
  setPending(p: PendingAction): void;
}
export const HauntingContext = createContext<HauntingValue | null>(null);
export const useHauntingContext = (): HauntingValue => {
  const v = useContext(HauntingContext);
  if (!v) throw new Error('HauntingContext missing');
  return v;
};
export const decayOf = (o: HauntingOverview | null, projectId: string | null | undefined): ProjectDecayView | null =>
  (projectId && o?.projects.find((p) => p.projectId === projectId)) || null;
