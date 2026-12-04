import { describe, expect, it } from 'vitest';
import { FOCUS_GAP_MS, INITIAL_FOCUS, focusInput, focusTake } from './focusMeter';
describe('focus meter', () => {
  it('counts short gaps, ignores long gaps and inactive input', () => {
    let s = focusInput(INITIAL_FOCUS, 0, true);
    for (let t = 20_000; t <= 80_000; t += 20_000) s = focusInput(s, t, true);
    expect(s.accMs).toBe(80_000);
    s = focusInput(s, 80_000 + FOCUS_GAP_MS + 1, true);
    expect(s.accMs).toBe(80_000);
    s = focusInput(s, 200_000, false);
    expect(s.lastAt).toBeNull();
    s = focusInput(s, 210_000, true);
    expect(s.accMs).toBe(80_000);
  });
  it('takes whole minutes, keeps the remainder, bounds one take and tolerates a clock moving back', () => {
    const t = focusTake({ lastAt: 5, accMs: 150_000 });
    expect(t.minutes).toBe(2);
    expect(t.state.accMs).toBe(30_000);
    expect(focusTake({ lastAt: 0, accMs: 99 * 3_600_000 }).minutes).toBe(60);
    expect(focusInput({ lastAt: 100, accMs: 10 }, 50, true)).toEqual({ lastAt: 50, accMs: 10 });
  });
});
