import { describe, expect, it } from 'vitest';
import { acceptsQuartermasterEnd, canReuseQuartermasterHold, nextQuartermasterClip, quartermasterHandoffTime, quartermasterHoldRemaining } from './quartermasterVideo';

describe('quartermaster clip actions', () => {
  it('always apologizes after an outburst, without attaching an online promise', () => {
    expect(nextQuartermasterClip('outburst', false)).toBe('apology');
    expect(nextQuartermasterClip('outburst', true)).toBe('apology');
  });
  it('only plays the invitation after a fresh available result', () => {
    expect(nextQuartermasterClip('apology', true)).toBe('invitation');
    expect(nextQuartermasterClip('apology', false)).toBe('idle');
    expect(nextQuartermasterClip('found', true)).toBe('idle');
    expect(nextQuartermasterClip('invitation', true)).toBe('idle');
  });
  it('ignores completion from a cancelled search or previous clip', () => {
    const current = { clip: 'apology' as const, id: 3 };
    expect(acceptsQuartermasterEnd(current, { clip: 'apology', id: 2 })).toBe(false);
    expect(acceptsQuartermasterEnd(current, { clip: 'outburst', id: 3 })).toBe(false);
    expect(acceptsQuartermasterEnd(current, current)).toBe(true);
    expect(acceptsQuartermasterEnd({ clip: 'idle', id: 3 }, { clip: 'idle', id: 3 })).toBe(false);
  });
  it('finishes every normalized action at its actual last frame before holding neutral', () => {
    const durations = { found: 5.5, outburst: 10.25, apology: 4, invitation: 3.75 } as const;
    for (const clip of Object.keys(durations) as (keyof typeof durations)[]) {
      expect(quartermasterHandoffTime(clip, durations[clip])).toBe(durations[clip]);
    }
  });
  it('never estimates an early cut when a clip is truncated or its duration is unknown', () => {
    expect(quartermasterHandoffTime('apology', 2.8)).toBe(2.8);
    expect(quartermasterHandoffTime('found', Infinity)).toBeNull();
    expect(quartermasterHandoffTime('outburst', NaN)).toBeNull();
    expect(quartermasterHandoffTime('idle', 5.208)).toBeNull();
  });
  it('counts an existing neutral pause only for a natural continuation of the completed request', () => {
    const outburst = { clip: 'outburst' as const, id: 2 };
    const apology = { clip: 'apology' as const, id: 3 };
    const found = { clip: 'found' as const, id: 4 };
    const invitation = { clip: 'invitation' as const, id: 5 };
    expect(canReuseQuartermasterHold(outburst, outburst, 'apology')).toBe(true);
    expect(canReuseQuartermasterHold(apology, apology, 'invitation')).toBe(true);
    expect(canReuseQuartermasterHold(apology, apology, 'idle')).toBe(true);
    expect(canReuseQuartermasterHold(found, found, 'idle')).toBe(true);
    expect(canReuseQuartermasterHold(invitation, invitation, 'idle')).toBe(true);
    expect(canReuseQuartermasterHold(found, found, 'found')).toBe(false);
    expect(canReuseQuartermasterHold(invitation, apology, 'idle')).toBe(false);
    expect(canReuseQuartermasterHold(outburst, null, 'apology')).toBe(false);
    expect(canReuseQuartermasterHold(apology, apology, 'outburst')).toBe(false);
  });
  it('holds the exact neutral pose for at least two seconds without adding another two after a slow decision', () => {
    expect(quartermasterHoldRemaining(1000, 1000)).toBe(2000);
    expect(quartermasterHoldRemaining(1000, 2999)).toBe(1);
    expect(quartermasterHoldRemaining(1000, 3000)).toBe(0);
    expect(quartermasterHoldRemaining(1000, 4500)).toBe(0);
    expect(quartermasterHoldRemaining(1000, 900)).toBe(2000);
  });
});
