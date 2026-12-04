import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduleIdleCrewPreload } from './crewRuntime';
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('CPU-only crew warmup scheduling', () => {
  it('starts no work before the idle ticket and can cancel a StrictMode or closed-app ticket', () => {
    let idle: (() => void) | undefined;
    const cancel = vi.fn();
    vi.stubGlobal('window', { requestIdleCallback: vi.fn((callback: () => void) => { idle = callback; return 4; }), cancelIdleCallback: cancel });
    const preload = vi.fn(async () => undefined), stop = scheduleIdleCrewPreload(preload);
    expect(preload).not.toHaveBeenCalled(); stop(); idle?.();
    expect(cancel).toHaveBeenCalledWith(4); expect(preload).not.toHaveBeenCalled();
  });
  it('uses the shared preloader on idle and handles cache failures without unhandled rejections', async () => {
    let idle: (() => void) | undefined;
    vi.stubGlobal('window', { requestIdleCallback: (callback: () => void) => { idle = callback; return 1; }, cancelIdleCallback: vi.fn() });
    const preload = vi.fn(async () => { throw new Error('Missing model'); });
    const stop = scheduleIdleCrewPreload(preload); expect(preload).not.toHaveBeenCalled();
    idle?.(); await Promise.resolve(); expect(preload).toHaveBeenCalledOnce(); stop();
  });
  it('falls back to a cancellable 1.5-second timer without allocating any renderer', () => {
    vi.useFakeTimers(); vi.stubGlobal('window', {});
    const preload = vi.fn(async () => undefined);
    let stop = scheduleIdleCrewPreload(preload); vi.advanceTimersByTime(1499); expect(preload).not.toHaveBeenCalled();
    stop(); vi.advanceTimersByTime(10); expect(preload).not.toHaveBeenCalled();
    stop = scheduleIdleCrewPreload(preload); vi.advanceTimersByTime(1500); expect(preload).toHaveBeenCalledOnce(); stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
