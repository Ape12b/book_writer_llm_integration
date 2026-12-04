import { INITIAL_CHALLENGE, atmosphereGates, challengeElapsed, challengeReducer, isChallengeTicking, type ChallengeState } from '@nocturne/domain';
import { describe, expect, it } from 'vitest';
import { checkpointSetup, dread, formatClock, gapKind, judge, lanternLight, reactionFor, stageOf, timedSetup } from './readChallenge';
const gates = (level: 'candlelight' | 'haunted' | 'cursed', jumpScares: boolean, reduced = false) =>
  atmosphereGates({ level, ambience: false, characterSounds: false, jumpScares }, reduced);
describe('read before the bell: verdicts', () => {
  it('timed: completes only when the interval has run', () => {
    const s = timedSetup(5);
    expect(judge(s, 299_999, 0)).toBe('running');
    expect(judge(s, 300_000, 0)).toBe('completed');
  });
  it('checkpoint: reaching the target wins early; the interval ending first is a miss', () => {
    const s = checkpointSetup(10, 0.2, 10);
    expect(s).toMatchObject({ startProgress: 0.2, targetProgress: expect.closeTo(0.3, 6) });
    expect(judge(s, 1000, 0.29)).toBe('running');
    expect(judge(s, 1000, 0.3)).toBe('completed');
    expect(judge(s, 600_000, 0.29)).toBe('missed');
    expect(judge(s, 600_000, 0.3)).toBe('completed');
  });
  it('a target never goes beyond the end of the book', () => {
    expect(checkpointSetup(5, 0.95, 25)).toMatchObject({ targetProgress: 1 });
  });
});
describe('read before the bell: dread and reactions', () => {
  it('dread follows active time and is eased by progress toward the checkpoint', () => {
    const t = timedSetup(10);
    expect(dread(t, 0, 0)).toBe(0);
    expect(dread(t, 300_000, 0)).toBe(0.5);
    const c = checkpointSetup(10, 0, 10);
    expect(dread(c, 300_000, 0)).toBe(0.5);
    expect(dread(c, 300_000, 0.1)).toBe(0.25);
  });
  it('stages and lantern light stay bounded', () => {
    expect([0, 0.24, 0.25, 0.5, 0.75, 1].map(stageOf)).toEqual([0, 0, 1, 2, 3, 3]);
    expect(lanternLight(0)).toBe(1);
    expect(lanternLight(1)).toBeCloseTo(0.4, 6);
    expect(lanternLight(5)).toBeCloseTo(0.4, 6);
  });
  it('a jump scare is possible only at Cursed with the scare switch on', () => {
    for (const level of ['candlelight', 'haunted', 'cursed'] as const) {
      for (const on of [false, true]) {
        const expected = level === 'cursed' && on ? 'scare' : level === 'candlelight' ? 'notice' : 'restrained';
        expect(reactionFor(gates(level, on)), `${level}/${on}`).toBe(expected);
      }
    }
    expect(reactionFor(gates('cursed', true, true))).toBe('scare'); // reduced motion keeps the scare, but static (see staticEffects)
    expect(gates('cursed', true, true).staticEffects).toBe(true);
  });
});
describe('read before the bell: wiring with the shared reducer', () => {
  const send = (s: ChallengeState, ...events: Parameters<typeof challengeReducer>[1][]) => events.reduce(challengeReducer, s);
  it('blur, dialog, refuge and whale pauses stop the count; sleep gaps are cut out', () => {
    let s = send(INITIAL_CHALLENGE, { type: 'start', at: 0 });
    s = send(s, { type: 'pause', reason: 'blur', at: 10_000 }, { type: 'pause', reason: 'dialog', at: 20_000 }, { type: 'resume', reason: 'blur', at: 30_000 });
    expect(isChallengeTicking(s)).toBe(false); // the dialog is still open
    s = send(s, { type: 'resume', reason: 'dialog', at: 40_000 }, { type: 'pause', reason: 'refuge', at: 50_000 }, { type: 'pause', reason: 'whale', at: 55_000 });
    expect(challengeElapsed(s, 999_999)).toBe(20_000);
    s = send(s, { type: 'resume', reason: 'whale', at: 60_000 }, { type: 'resume', reason: 'refuge', at: 70_000 });
    expect(challengeElapsed(s, 75_000)).toBe(25_000);
    // sleep: the tick notices a long gap, so the app pauses at the last tick and resumes now
    const last = 75_000, now = last + 3_600_000;
    expect(gapKind(last, now)).toBe('sleep');
    s = send(s, { type: 'pause', reason: 'sleep', at: last }, { type: 'resume', reason: 'sleep', at: now });
    expect(challengeElapsed(s, now)).toBe(25_000);
  });
  it('a clock that moves backwards adds nothing, and a normal tick is not a gap', () => {
    expect(gapKind(10_000, 5_000)).toBe('backwards');
    expect(gapKind(10_000, 11_000)).toBe('none');
    const s = send(INITIAL_CHALLENGE, { type: 'start', at: 10_000 }, { type: 'pause', reason: 'user', at: 5_000 });
    expect(challengeElapsed(s, 5_000)).toBe(0);
  });
  it('cancel and complete are terminal', () => {
    const s = send(INITIAL_CHALLENGE, { type: 'start', at: 0 }, { type: 'cancel', at: 1000 }, { type: 'resume', reason: 'user', at: 2000 }, { type: 'complete', at: 3000 });
    expect(s.status).toBe('cancelled');
  });
  it('formats the clock', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(61_000)).toBe('01:01');
    expect(formatClock(299_001)).toBe('05:00');
  });
});
