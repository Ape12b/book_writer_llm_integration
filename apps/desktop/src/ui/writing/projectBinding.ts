import type { DecayStage, DecayThresholds, ProjectDecayView } from '@nocturne/domain';

/** Covers dry with inactivity; missed deadlines belong to the captain, even when domain decay combines both. */
export function projectBinding(decay: ProjectDecayView | null, thresholds: DecayThresholds): { stage: DecayStage | 'checking'; label: string } {
  if (!decay) return { stage: 'checking', label: 'Checking activity…' };
  if (decay.paused || decay.reason === 'paused') return { stage: 'fresh', label: 'On hold' };
  if (decay.reason === 'archived') return { stage: 'fresh', label: 'Archived' };
  const stage = decay.idleDays >= thresholds.idleHauntedDays ? 'haunted'
    : decay.idleDays >= thresholds.idleMouldyDays ? 'mouldy'
    : decay.idleDays >= thresholds.idleTarnishedDays ? 'tarnished' : 'fresh';
  if (stage === 'fresh') return { stage, label: 'Writing · Active' };
  const hours = decay.idleDays < 1;
  const elapsed = Math.max(1, Math.floor(decay.idleDays * (hours ? 24 : 1)));
  const unit = hours ? 'hour' : 'day';
  return { stage, label: `Untouched for ${elapsed} ${unit}${elapsed === 1 ? '' : 's'}` };
}
