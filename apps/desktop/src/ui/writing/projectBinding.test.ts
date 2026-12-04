import { describe, expect, it } from 'vitest';
import { DEFAULT_DECAY_THRESHOLDS, type ProjectDecayView } from '@nocturne/domain';
import { projectBinding } from './projectBinding';

const decay = (patch: Partial<ProjectDecayView> = {}): ProjectDecayView => ({
  projectId: 'one', stage: 'fresh', reason: 'fresh', lastActivityAt: '2026-12-03T12:00:00Z',
  idleDays: 0, missedCommitments: 0, lastMissedAt: null, paused: false, ...patch
});

describe('project binding condition', () => {
  it('keeps an active book healthy despite missed deadlines', () => {
    expect(projectBinding(decay({ stage: 'haunted', reason: 'missed', missedCommitments: 6 }), DEFAULT_DECAY_THRESHOLDS))
      .toEqual({ stage: 'fresh', label: 'Writing · Active' });
  });
  it('uses inactivity even when the combined result has a different reason or severity', () => {
    expect(projectBinding(decay({ stage: 'haunted', reason: 'missed', missedCommitments: 6, idleDays: 8 }), DEFAULT_DECAY_THRESHOLDS))
      .toEqual({ stage: 'mouldy', label: 'Untouched for 8 days' });
  });
  it('shows distinct stages at the saved idle thresholds', () => {
    expect([2.9, 3, 7, 21].map(idleDays => projectBinding(decay({ idleDays }), DEFAULT_DECAY_THRESHOLDS).stage))
      .toEqual(['fresh', 'tarnished', 'mouldy', 'haunted']);
  });
  it('honours a planned break and a completed restoration', () => {
    expect(projectBinding(decay({ paused: true, idleDays: 90, missedCommitments: 10 }), DEFAULT_DECAY_THRESHOLDS))
      .toEqual({ stage: 'fresh', label: 'On hold' });
    expect(projectBinding(decay(), DEFAULT_DECAY_THRESHOLDS).stage).toBe('fresh');
  });
  it('honours custom thresholds and labels partial-day neglect honestly', () => {
    expect(projectBinding(decay({ idleDays: .75 }), { ...DEFAULT_DECAY_THRESHOLDS, idleTarnishedDays: .5, idleMouldyDays: 1, idleHauntedDays: 2 }))
      .toEqual({ stage: 'tarnished', label: 'Untouched for 18 hours' });
  });
  it('does not invent activity before the overview loads', () => {
    expect(projectBinding(null, DEFAULT_DECAY_THRESHOLDS)).toEqual({ stage: 'checking', label: 'Checking activity…' });
  });
});
