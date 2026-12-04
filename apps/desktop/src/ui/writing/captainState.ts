import type { ProjectDecayView } from '@nocturne/domain';

export type CaptainMood = 'checking' | 'calm' | 'angry' | 'paused';

/** Missed commitments affect the captain. Inactivity alone belongs to the project binding. */
export function captainMood(decay: ProjectDecayView | null): CaptainMood {
  if (!decay) return 'checking';
  if (decay.paused || decay.reason === 'paused' || decay.reason === 'archived') return 'paused';
  return decay.missedCommitments > 0 ? 'angry' : 'calm';
}

/** A bounded reaction is keyed to the actual missed occurrence, not render count or cover stage. */
export function captainReactionKey(decay: ProjectDecayView | null): string | null {
  return captainMood(decay) === 'angry' && decay
    ? `${decay.projectId}:${decay.lastMissedAt ?? 'missed'}:${decay.missedCommitments}`
    : null;
}

export function missedDeadlineLabel(decay: ProjectDecayView | null): string {
  const mood = captainMood(decay);
  if (mood === 'checking') return 'Checking your commitments…';
  if (mood === 'paused') return 'Project on hold';
  if (mood === 'calm') return 'No missed commitments';
  const n = decay!.missedCommitments;
  return `${n} missed ${n === 1 ? 'commitment' : 'commitments'}`;
}
