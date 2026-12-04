import { describe, expect, it } from 'vitest';
import type { ProjectDecayView } from '@nocturne/domain';
import { captainMood, captainReactionKey, missedDeadlineLabel } from './captainState';

const decay = (patch: Partial<ProjectDecayView> = {}): ProjectDecayView => ({
  projectId: 'one', stage: 'fresh', reason: 'fresh', lastActivityAt: '2026-12-03T12:00:00Z',
  idleDays: 0, missedCommitments: 0, lastMissedAt: null, paused: false, ...patch
});

describe('captain mood', () => {
  it('leaves inactivity to the binding, even when its combined decay stage is haunted', () => {
    expect(captainMood(decay({ stage: 'haunted', reason: 'idle', idleDays: 22 }))).toBe('calm');
    expect(captainReactionKey(decay({ stage: 'haunted', reason: 'idle', idleDays: 22 }))).toBeNull();
  });
  it('uses actual missed commitments even when inactivity is the dominant decay reason', () => {
    const d = decay({ stage: 'haunted', reason: 'idle', idleDays: 22, missedCommitments: 1, lastMissedAt: '2026-12-02T20:00:00Z' });
    expect(captainMood(d)).toBe('angry');
    expect(missedDeadlineLabel(d)).toBe('1 missed commitment');
  });
  it('calms held projects and restored sessions', () => {
    expect(captainMood(decay({ reason: 'paused', paused: true, missedCommitments: 3 }))).toBe('paused');
    expect(captainReactionKey(decay({ reason: 'paused', paused: true, missedCommitments: 3 }))).toBeNull();
    expect(captainMood(decay())).toBe('calm');
  });
  it('changes a reaction signature only for a different missed event, count or project', () => {
    const d = decay({ missedCommitments: 2, lastMissedAt: '2026-12-02T20:00:00Z' });
    expect(captainReactionKey(d)).toBe(captainReactionKey({ ...d, idleDays: 18, stage: 'haunted' }));
    expect(captainReactionKey(d)).not.toBe(captainReactionKey({ ...d, missedCommitments: 3 }));
    expect(captainReactionKey(d)).not.toBe(captainReactionKey({ ...d, projectId: 'two' }));
    expect(captainReactionKey(d)).not.toBe(captainReactionKey({ ...d, lastMissedAt: '2026-12-03T20:00:00Z' }));
  });
  it('does not invent a verdict before the overview loads', () => {
    expect(captainMood(null)).toBe('checking');
    expect(captainReactionKey(null)).toBeNull();
    expect(missedDeadlineLabel(null)).toBe('Checking your commitments…');
  });
});
