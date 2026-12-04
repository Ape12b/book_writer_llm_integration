import { describe, expect, it } from 'vitest';
import { testClock } from './test-clock';
describe('testClock', () => {
  const env = { NOCTURNE_TEST_CLOCK_FILE: 'c.txt' };
  it('is ignored when packaged or unset', () => {
    expect(testClock(true, env, () => '5')).toBeNull();
    expect(testClock(false, {}, () => '5')).toBeNull();
  });
  it('reads milliseconds or ISO on every call and falls back to the real clock on bad content', () => {
    let text = '1700000000000';
    const c = testClock(false, env, () => text)!;
    expect(c()).toBe(1_700_000_000_000);
    text = '2026-12-01T10:00:00Z';
    expect(c()).toBe(Date.parse('2026-12-01T10:00:00Z'));
    text = 'nonsense';
    expect(Math.abs(c() - Date.now())).toBeLessThan(5000);
  });
});
