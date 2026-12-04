import type { GoalKind, GoalRecord } from '@nocturne/domain';

const UNITS: Record<GoalKind, string> = { newWords:'words', focusedWriting:'minutes', editing:'saves', research:'sessions', explicit:'session' };

/** Prefer the writing target when several commitments exist. A target is never treated as achieved progress. */
export function goalTarget(records: readonly GoalRecord[] | null): { goal: GoalRecord; amount: number; unit: string } | null {
  const active = records?.filter(goal => !goal.archivedAt) ?? [];
  const goal = active.find(goal => goal.kind === 'newWords') ?? active[0];
  return goal ? { goal, amount:goal.kind === 'explicit' ? 1 : goal.target, unit:UNITS[goal.kind] } : null;
}
