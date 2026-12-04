import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ATMOSPHERE, DEFAULT_DECAY_THRESHOLDS, INITIAL_CHALLENGE, atmosphereGates, challengeElapsed, challengeReducer, evaluateDecay,
  evaluateEmblem, isChallengeTicking, isDecayThresholds, activePauseReasons, zonedToUtc, describeDecay, isNeglected,
  type ActivityEvent, type ChallengeEvent, type DecayProject, type Goal
} from './haunting';
import { SETTING_DEFAULTS, assertSetting } from './settings';

const D = 86_400_000;
const T0 = Date.parse('2026-03-02T12:00:00Z'); // a Monday
const iso = (ms: number) => new Date(ms).toISOString();
const project = (over: Partial<DecayProject> = {}): DecayProject => ({ status: 'inProgress', pausedAt: null, createdAt: iso(T0), ...over });
const ev = (kind: ActivityEvent['kind'], at: number, amount = 1, goalId: string | null = null): ActivityEvent => ({ kind, at: iso(at), amount, goalId });
const goal = (over: Partial<Goal> = {}): Goal => ({ id: 'g1', kind: 'newWords', target: 100, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], dueTime: '20:00', createdAt: iso(T0), ...over });
const evalAt = (now: number, p = project(), events: ActivityEvent[] = [], goals: Goal[] = [], timeZone = 'UTC') => evaluateDecay({ project: p, events, goals, now, timeZone });

describe('atmosphere gating', () => {
  it('defaults: calm level, no sounds, no scares', () => {
    const g = atmosphereGates(DEFAULT_ATMOSPHERE, false);
    expect(g).toMatchObject({ ambience: false, characterSounds: false, jumpScares: false, hauntedVisuals: false });
  });
  it('jump scares need Cursed AND the explicit switch', () => {
    const on = { ambience: true, characterSounds: true, jumpScares: true };
    expect(atmosphereGates({ level: 'candlelight', ...on }, false).jumpScares).toBe(false);
    expect(atmosphereGates({ level: 'haunted', ...on }, false).jumpScares).toBe(false);
    expect(atmosphereGates({ level: 'cursed', ...on, jumpScares: false }, false).jumpScares).toBe(false);
    expect(atmosphereGates({ level: 'cursed', ...on }, false).jumpScares).toBe(true);
  });
  it('character sounds need Haunted or above and the switch; ambience only the switch', () => {
    expect(atmosphereGates({ level: 'candlelight', ambience: true, characterSounds: true, jumpScares: false }, false)).toMatchObject({ ambience: true, characterSounds: false });
    expect(atmosphereGates({ level: 'haunted', ambience: false, characterSounds: true, jumpScares: false }, false)).toMatchObject({ ambience: false, characterSounds: true });
  });
  it('reduced motion makes effects static', () => {
    expect(atmosphereGates({ level: 'cursed', ambience: false, characterSounds: false, jumpScares: true }, true).staticEffects).toBe(true);
  });
});

describe('project decay: idle thresholds', () => {
  it('moves through the four stages at the documented defaults', () => {
    const stage = (days: number) => evalAt(T0 + days * D).stage;
    expect([stage(0), stage(2.9), stage(3), stage(7), stage(20.9), stage(21)]).toEqual(['fresh', 'fresh', 'tarnished', 'mouldy', 'mouldy', 'haunted']);
  });
  it('activity restarts the idle clock', () => {
    const r = evalAt(T0 + 30 * D, project(), [ev('edit', T0 + 29 * D)]);
    expect(r.stage).toBe('fresh');
    expect(r.idleDays).toBeCloseTo(1);
  });
  it('ignores activity from the future', () => {
    expect(evalAt(T0 + 10 * D, project(), [ev('edit', T0 + 20 * D)]).stage).toBe('mouldy');
  });
  it('respects custom thresholds', () => {
    const r = evaluateDecay({ project: project(), events: [], goals: [], now: T0 + D, timeZone: 'UTC', thresholds: { ...DEFAULT_DECAY_THRESHOLDS, idleTarnishedDays: 1 } });
    expect(r.stage).toBe('tarnished');
  });
  it('paused and archived projects never decay', () => {
    expect(evalAt(T0 + 400 * D, project({ pausedAt: iso(T0 + D) }))).toMatchObject({ stage: 'fresh', reason: 'paused' });
    expect(evalAt(T0 + 400 * D, project({ status: 'archived' }))).toMatchObject({ stage: 'fresh', reason: 'archived' });
  });
});

describe('project decay: scheduled goals', () => {
  it('a missed commitment advances decay before the idle threshold would', () => {
    // Due Monday 20:00 UTC; evaluated Tuesday 00:00 -> missed once, idle only 0.5 days.
    const r = evalAt(Date.parse('2026-03-03T00:00:00Z'), project(), [], [goal()]);
    expect(r).toMatchObject({ stage: 'tarnished', reason: 'missed', missedCommitments: 1 });
  });
  it('does not count a commitment inside the grace period or before it is due', () => {
    expect(evalAt(Date.parse('2026-03-02T19:00:00Z'), project(), [], [goal()]).missedCommitments).toBe(0);
    expect(evalAt(Date.parse('2026-03-02T21:00:00Z'), project(), [], [goal()]).missedCommitments).toBe(0); // 1h after, grace is 3h
  });
  it('meeting the goal the same local day is not a miss', () => {
    const r = evalAt(Date.parse('2026-03-03T00:00:00Z'), project(), [ev('wordsAdded', Date.parse('2026-03-02T15:00:00Z'), 120)], [goal()]);
    expect(r.missedCommitments).toBe(0);
  });
  it('too few words is a miss; net word loss from editing is not', () => {
    const now = Date.parse('2026-03-03T00:00:00Z');
    expect(evalAt(now, project(), [ev('wordsAdded', now - 5 * 3_600_000, 10)], [goal()]).missedCommitments).toBe(1);
    expect(evalAt(now, project(), [ev('edit', now - 5 * 3_600_000, 1)], [goal({ kind: 'editing', target: 1 })]).missedCommitments).toBe(0);
    expect(evalAt(now, project(), [ev('edit', now - 5 * 3_600_000, -400)], [goal({ kind: 'editing', target: 1 })]).missedCommitments).toBe(1); // negative amounts are clamped, never credited
  });
  it('focused writing, research and explicit completion', () => {
    const now = Date.parse('2026-03-03T00:00:00Z'), at = now - 4 * 3_600_000;
    expect(evalAt(now, project(), [ev('focusedMinutes', at, 25)], [goal({ kind: 'focusedWriting', target: 25 })]).missedCommitments).toBe(0);
    expect(evalAt(now, project(), [ev('research', at, 1)], [goal({ kind: 'research', target: 1 })]).missedCommitments).toBe(0);
    expect(evalAt(now, project(), [], [goal({ kind: 'explicit' })]).missedCommitments).toBe(1);
    expect(evalAt(now, project(), [ev('sessionCompleted', at, 0, 'g1')], [goal({ kind: 'explicit' })]).missedCommitments).toBe(0);
  });
  it('only scheduled weekdays count', () => {
    // Monday is day 1; goal only on Wednesdays.
    expect(evalAt(Date.parse('2026-03-03T00:00:00Z'), project(), [], [goal({ daysOfWeek: [3] })]).missedCommitments).toBe(0);
  });
  it('misses accumulate to mouldy and haunted', () => {
    const now = Date.parse('2026-03-06T00:00:00Z'); // Mon..Thu 20:00 = 4 misses... plus keep activity so idle does not dominate
    const events = [ev('edit', now - 1000)];
    expect(evalAt(now, project(), events, [goal()]).stage).toBe('mouldy'); // 4 misses >= 3
    const later = Date.parse('2026-03-09T00:00:00Z'); // 7 misses >= 6
    expect(evalAt(later, project(), [ev('edit', later - 1000)], [goal()]).stage).toBe('haunted');
  });
  it('session completion restores the cover and forgets earlier misses', () => {
    const now = Date.parse('2026-03-06T00:00:00Z');
    const r = evalAt(now, project(), [ev('sessionCompleted', now - 1000)], [goal()]);
    expect(r).toMatchObject({ stage: 'fresh', missedCommitments: 0 });
  });
  it('paused projects ignore missed goals; an archived goal is ignored', () => {
    const now = Date.parse('2026-03-06T00:00:00Z');
    expect(evalAt(now, project({ pausedAt: iso(T0) }), [], [goal()]).stage).toBe('fresh');
    expect(evalAt(now, project(), [ev('edit', now - 1000)], [goal({ archivedAt: iso(T0) })]).missedCommitments).toBe(0);
  });
  it('evaluates schedules in the given time zone', () => {
    // 20:00 in Pacific/Auckland on 2026-03-03 is 07:00 UTC on 2026-03-03 (NZDT, UTC+13).
    expect(iso(zonedToUtc(2026, 3, 3, 20, 0, 'Pacific/Auckland'))).toBe('2026-03-03T07:00:00.000Z');
    const g = goal({ daysOfWeek: [2], createdAt: iso(Date.parse('2026-03-01T00:00:00Z')) }); // Tuesday only
    const p = project({ createdAt: iso(Date.parse('2026-03-01T00:00:00Z')) });
    const now = Date.parse('2026-03-03T12:00:00Z');
    expect(evaluateDecay({ project: p, events: [], goals: [g], now, timeZone: 'Pacific/Auckland' }).missedCommitments).toBe(1); // Tue 20:00 NZ already passed
    expect(evaluateDecay({ project: p, events: [], goals: [g], now, timeZone: 'America/Los_Angeles' }).missedCommitments).toBe(0); // still Tue 04:00 in LA
  });
  it('handles a DST change without losing a day', () => {
    // US spring forward 2026-03-08.
    const g = goal({ createdAt: iso(Date.parse('2026-03-05T00:00:00Z')), dueTime: '12:00' });
    const p = project({ createdAt: iso(Date.parse('2026-03-05T00:00:00Z')) });
    const r = evaluateDecay({ project: p, events: [], goals: [g], now: Date.parse('2026-03-11T00:00:00Z'), timeZone: 'America/New_York' });
    expect(r.missedCommitments).toBe(6); // Mar 5..10 at noon local
  });
});

describe('emblem decay', () => {
  const now = T0;
  it('is bright on first run, when disabled and after recent use', () => {
    expect(evaluateEmblem({ lastActiveAt: null, now, enabled: true })).toBe('bright');
    expect(evaluateEmblem({ lastActiveAt: iso(now - 90 * D), now, enabled: false })).toBe('bright');
    expect(evaluateEmblem({ lastActiveAt: iso(now - 2 * D), now, enabled: true })).toBe('bright');
  });
  it('tarnishes and then seeps with inactivity, and is restored by a new activity stamp', () => {
    expect(evaluateEmblem({ lastActiveAt: iso(now - 6 * D), now, enabled: true })).toBe('tarnished');
    expect(evaluateEmblem({ lastActiveAt: iso(now - 30 * D), now, enabled: true })).toBe('seeping');
    expect(evaluateEmblem({ lastActiveAt: iso(now), now, enabled: true })).toBe('bright');
  });
});

describe('challenge pause reducer', () => {
  const run = (events: ChallengeEvent[]) => events.reduce(challengeReducer, INITIAL_CHALLENGE);
  it('counts only active time', () => {
    const s = run([{ type: 'start', at: 1000 }, { type: 'pause', reason: 'blur', at: 3000 }, { type: 'resume', reason: 'blur', at: 9000 }]);
    expect(challengeElapsed(s, 10_000)).toBe(3000);
    expect(isChallengeTicking(s)).toBe(true);
  });
  it('any one reason stops the clock; all reasons must clear', () => {
    const s = run([{ type: 'start', at: 0 }, { type: 'pause', reason: 'refuge', at: 1000 }, { type: 'pause', reason: 'whale', at: 1500 }, { type: 'resume', reason: 'refuge', at: 2000 }]);
    expect(activePauseReasons(s)).toEqual(['whale']);
    expect(challengeElapsed(s, 50_000)).toBe(1000);
  });
  it('stacked dialogs need matching resumes; pauses are idempotent for other reasons', () => {
    const s = run([{ type: 'start', at: 0 }, { type: 'pause', reason: 'dialog', at: 0 }, { type: 'pause', reason: 'dialog', at: 0 }, { type: 'pause', reason: 'sleep', at: 0 }, { type: 'pause', reason: 'sleep', at: 0 }, { type: 'resume', reason: 'dialog', at: 0 }, { type: 'resume', reason: 'sleep', at: 0 }]);
    expect(activePauseReasons(s)).toEqual(['dialog']);
  });
  it('extra resumes never go negative; a backwards clock adds nothing', () => {
    const s = run([{ type: 'start', at: 5000 }, { type: 'resume', reason: 'blur', at: 6000 }, { type: 'pause', reason: 'user', at: 4000 }]);
    expect(s.pauses.blur).toBe(0);
    expect(challengeElapsed(s, 4000)).toBeGreaterThanOrEqual(1000);
    expect(challengeElapsed(s, 4000)).toBe(s.elapsedMs);
  });
  it('complete and cancel are terminal and stop timing', () => {
    const done = run([{ type: 'start', at: 0 }, { type: 'complete', at: 2000 }, { type: 'pause', reason: 'blur', at: 3000 }]);
    expect(done.status).toBe('completed');
    expect(challengeElapsed(done, 99_000)).toBe(2000);
    expect(run([{ type: 'start', at: 0 }, { type: 'cancel', at: 10 }]).status).toBe('cancelled');
  });
});

describe('settings validation', () => {
  it('defaults are valid and unsafe values are rejected', () => {
    for (const k of ['atmosphere.prefs', 'atmosphere.emblemDecay', 'haunting.lastActiveAt', 'haunting.thresholds', 'haunting.timeZone'] as const) {
      expect(() => assertSetting(k, SETTING_DEFAULTS[k])).not.toThrow();
    }
    expect(SETTING_DEFAULTS['atmosphere.prefs']).toMatchObject({ characterSounds: false, jumpScares: false });
    expect(() => assertSetting('atmosphere.prefs', { level: 'doom', ambience: false, characterSounds: false, jumpScares: false })).toThrow();
    expect(() => assertSetting('haunting.timeZone', 'Mars/Olympus')).toThrow();
    expect(isDecayThresholds({ ...DEFAULT_DECAY_THRESHOLDS, idleMouldyDays: 1 })).toBe(false); // must increase
  });
});

describe('decay presentation', () => {
  it('names every stage in text and offers actions only from tarnished', () => {
    expect(isNeglected('fresh')).toBe(false);
    for (const s of ['tarnished', 'mouldy', 'haunted'] as const) expect(isNeglected(s)).toBe(true);
    expect(describeDecay({ stage: 'mouldy', reason: 'idle', idleDays: 8.4, missedCommitments: 0 })).toBe('Mouldy: 8 days since your last session.');
    expect(describeDecay({ stage: 'tarnished', reason: 'missed', idleDays: 0.5, missedCommitments: 1 })).toBe('Tarnished: 1 missed commitment.');
    expect(describeDecay({ stage: 'fresh', reason: 'paused', idleDays: 90, missedCommitments: 0 })).toMatch(/On hold/);
  });
});
