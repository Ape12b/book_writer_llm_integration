import { describe, expect, it, vi } from 'vitest';
import { CAPTAIN_REACTION_MS, createCaptainPerformance, type CaptainPerformance } from './captainPerformance';

describe('captain performance lifecycle', () => {
  it('finishes a gesture once after its bounded duration', () => {
    vi.useFakeTimers();
    try {
      const changed = vi.fn();
      const player = createCaptainPerformance(changed);
      player.play('deadline');
      vi.advanceTimersByTime(CAPTAIN_REACTION_MS - 1);
      expect(changed.mock.calls).toEqual([['deadline']]);
      vi.advanceTimersByTime(1);
      expect(changed.mock.calls).toEqual([['deadline'], ['idle']]);
      vi.advanceTimersByTime(60_000);
      expect(changed).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('stops immediately for Mutiny or another freeze and leaves no timer', () => {
    vi.useFakeTimers();
    try {
      const changed = vi.fn();
      const player = createCaptainPerformance(changed);
      player.play('preview');
      player.stop();
      expect(changed.mock.calls).toEqual([['preview'], ['idle']]);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(CAPTAIN_REACTION_MS);
      expect(changed).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('an old callback cannot end a replacement preview even if already queued', () => {
    const callbacks: (() => void)[] = [];
    const states: CaptainPerformance[] = [];
    const clear = vi.fn();
    const player = createCaptainPerformance(state => states.push(state), {
      set: callback => { callbacks.push(callback); return callbacks.length; }, clear
    });
    player.play('deadline');
    player.play('preview');
    callbacks[0]!();
    expect(states).toEqual(['deadline', 'preview']);
    callbacks[1]!();
    expect(states).toEqual(['deadline', 'preview', 'idle']);
    expect(clear).toHaveBeenCalledWith(1);
  });

  it('unmount cleanup does not publish a late callback', () => {
    const changed = vi.fn();
    let callback: (() => void) | undefined;
    const player = createCaptainPerformance(changed, { set: fn => { callback = fn; return 1; }, clear: vi.fn() });
    player.play('preview');
    player.dispose();
    callback!();
    expect(changed.mock.calls).toEqual([['preview']]);
  });
});
