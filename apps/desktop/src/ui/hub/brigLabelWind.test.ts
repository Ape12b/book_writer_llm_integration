import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountBrigLabelWind } from './brigLabelWind';

function harness(dpr = 1) {
  const frames = new Map<number, FrameRequestCallback>();
  const listeners = new Map<string, Set<() => void>>(), windowListeners = new Map<string, Set<() => void>>();
  const observers: { callback: () => void; disconnect: () => void }[] = [];
  let next = 0, clock = 1000, cssWidth = 260;
  const style = { font: '400 23px Georgia', letterSpacing: '0px', textTransform: 'none' };
  const request = vi.fn((callback: FrameRequestCallback) => { frames.set(++next, callback); return next; });
  const cancel = vi.fn((id: number) => { frames.delete(id); });
  const doc = {
    hidden: false,
    addEventListener: vi.fn((type: string, callback: () => void) => {
      const set = listeners.get(type) ?? new Set(); set.add(callback); listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, callback: () => void) => { listeners.get(type)?.delete(callback); })
  };
  const context = {
    clearRect: vi.fn(), setTransform: vi.fn(), fillText: vi.fn(), fillRect: vi.fn(),
    save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
    globalAlpha: 1, letterSpacing: '', font: '',
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      const ratio = width / cssWidth;
      // A small glyph-like area, so an empty frame cannot pass as a working exit.
      for (let y = Math.floor(30 * ratio); y < 48 * ratio; y++) {
        for (let x = Math.floor(85 * ratio); x < 175 * ratio; x++) data[(y * width + x) * 4 + 3] = 255;
      }
      return { data };
    })
  };
  const raw = { width: 300, height: 150, dataset: {} as Record<string, string>, getContext: vi.fn(() => context), getBoundingClientRect: vi.fn(() => ({ width: cssWidth, height: 80 })) };
  const fakeWindow = { devicePixelRatio: dpr,
    addEventListener: vi.fn((type: string, callback: () => void) => { const set = windowListeners.get(type) ?? new Set(); set.add(callback); windowListeners.set(type, set); }),
    removeEventListener: vi.fn((type: string, callback: () => void) => { windowListeners.get(type)?.delete(callback); }) };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('performance', { now: () => clock });
  vi.stubGlobal('getComputedStyle', () => style);
  vi.stubGlobal('ResizeObserver', class {
    record: { callback: () => void; disconnect: () => void };
    constructor(callback: () => void) { this.record = { callback, disconnect: vi.fn() }; observers.push(this.record); }
    observe() {} disconnect() { this.record.disconnect(); }
  });
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  return {
    canvas: raw as unknown as HTMLCanvasElement, raw, context, doc, frames, request, cancel, style, observers, window: fakeWindow,
    resize(width: number) { cssWidth = width; for (const callback of windowListeners.get('resize') ?? []) callback(); },
    time(value: number) { clock = value; },
    visibility(hidden: boolean) { doc.hidden = hidden; for (const callback of listeners.get('visibilitychange') ?? []) callback(); },
    listenerCount() { return listeners.get('visibilitychange')?.size ?? 0; },
    advance(time: number) {
      const entry = frames.entries().next().value as [number, FrameRequestCallback] | undefined;
      if (!entry) throw new Error('Expected an exit frame');
      frames.delete(entry[0]); entry[1](time);
    }
  };
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('Brig label wind exit', () => {
  it('does no frame work for hidden or steadily visible labels; a hover exit completes and stops', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    effect.update(false, false); effect.update(true, false); effect.update(true, false);
    expect(browser.request).not.toHaveBeenCalled();
    browser.time(1300); effect.update(false, false);
    expect(browser.frames.size).toBe(1);
    expect(browser.context.fillText).toHaveBeenCalledWith('Meditate', 130, 40);
    browser.advance(1900);
    expect(browser.context.fillRect).toHaveBeenCalled();
    expect(browser.context.rect).toHaveBeenLastCalledWith(expect.any(Number), 0, expect.any(Number), 80);
    expect(browser.frames.size).toBe(1);
    browser.advance(2450);
    expect(browser.frames.size).toBe(1); // Natural drift remains after the word has gone.
    for (let time = 2466; time <= 4110 && browser.frames.size; time += 16) browser.advance(time);
    expect(browser.frames.size).toBe(0);
    expect(browser.context.clearRect).toHaveBeenLastCalledWith(0, 0, 260, 80);
    effect.dispose();
  });

  it('cancels an unfinished exit immediately on re-entry and starts only one new exit', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Reflect', '#c7e4dc');
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    const stale = [...browser.frames.values()][0]!;
    effect.update(true, false);
    expect(browser.frames.size).toBe(0);
    stale(1600);
    expect(browser.frames.size).toBe(0);
    browser.time(1600); effect.update(false, false);
    expect(browser.frames.size).toBe(1);
    effect.dispose(); expect(browser.frames.size).toBe(0);
  });

  it('reduced motion or pause skips the exit, and turning pause on stops an active exit', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    effect.update(true, true); effect.update(false, true);
    expect(browser.request).not.toHaveBeenCalled();
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    expect(browser.frames.size).toBe(1);
    effect.update(false, true);
    expect(browser.frames.size).toBe(0);
    effect.update(false, false);
    expect(browser.frames.size).toBe(0);
    effect.dispose();
  });

  it('cancels on document hiding and never resumes an abandoned exit in a background tab', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Reflect', '#c7e4dc');
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    browser.visibility(true);
    expect(browser.frames.size).toBe(0);
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    expect(browser.frames.size).toBe(0);
    browser.visibility(false);
    expect(browser.frames.size).toBe(0);
    effect.dispose();
  });

  it('bounds the tiny backing canvas at high DPR and releases its listener and stale callbacks', () => {
    const browser = harness(3), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    expect(browser.listenerCount()).toBe(1);
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    expect(browser.raw.width).toBe(390); expect(browser.raw.height).toBe(120);
    expect(browser.context.setTransform).toHaveBeenCalledWith(1.5, 0, 0, 1.5, 0, 0);
    const stale = [...browser.frames.values()][0]!;
    effect.dispose();
    const draws = browser.context.fillText.mock.calls.length;
    stale(1600); effect.update(true, false); effect.update(false, false); browser.visibility(true);
    expect(browser.context.fillText).toHaveBeenCalledTimes(draws);
    expect(browser.listenerCount()).toBe(0); expect(browser.frames.size).toBe(0);
  });

  it('uses static native text without a rendering loop if canvas is unavailable or has no glyph pixels', () => {
    const browser = harness();
    browser.raw.getContext.mockReturnValueOnce(null as unknown as typeof browser.context);
    const fallback = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    fallback.update(true, false); browser.time(1300); fallback.update(false, false); fallback.dispose();
    expect(browser.listenerCount()).toBe(0); expect(browser.request).not.toHaveBeenCalled();
    browser.context.getImageData.mockImplementation((_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }));
    const empty = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    empty.update(true, false); browser.time(1600); empty.update(false, false);
    expect(browser.request).not.toHaveBeenCalled(); empty.dispose();
  });

  it('does not flash a full word when the pointer leaves before its reveal has begun', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#efd8a4');
    effect.update(true, false); effect.update(false, false);
    expect(browser.context.fillText).toHaveBeenCalledTimes(1); expect(browser.frames.size).toBe(0); // Only cache preparation, no visible exit.
    effect.dispose();
  });

  it('samples once before interactions, uses actual glyph bounds, and never resamples on the exit path', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#fff0bc', '#d6a94e');
    expect(browser.context.getImageData).toHaveBeenCalledOnce();
    const reads = browser.raw.getBoundingClientRect.mock.calls.length;
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    browser.advance(1420);
    expect(browser.context.fillRect).toHaveBeenCalled(); // First letter already crumbling, no blank-margin delay.
    expect(browser.raw.getBoundingClientRect).toHaveBeenCalledTimes(reads);
    expect(browser.context.getImageData).toHaveBeenCalledOnce();
    effect.update(true, false); browser.time(1600); effect.update(false, false);
    expect(browser.context.getImageData).toHaveBeenCalledOnce(); effect.dispose();
  });

  it('invalidates the cache only on layout/font/DPR changes and disconnects late resize callbacks', () => {
    const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#fff0bc');
    browser.observers[0]!.callback(); browser.resize(260);
    expect(browser.context.getImageData).toHaveBeenCalledOnce();
    browser.resize(280); expect(browser.context.getImageData).toHaveBeenCalledTimes(2);
    browser.window.devicePixelRatio = 2; browser.resize(280);
    expect(browser.raw.width).toBe(420); expect(browser.context.getImageData).toHaveBeenCalledTimes(3);
    browser.style.font = '700 30px Georgia'; browser.style.letterSpacing = '1.05px'; browser.style.textTransform = 'uppercase';
    browser.resize(280);
    expect(browser.context.font).toBe('700 30px Georgia'); expect(browser.context.letterSpacing).toBe('1.05px');
    expect(browser.context.fillText).toHaveBeenLastCalledWith('MEDITATE', 140, 40);
    const late = browser.observers[0]!.callback;
    effect.dispose(); browser.style.font = '700 32px Georgia'; late(); browser.resize(290);
    expect(browser.context.getImageData).toHaveBeenCalledTimes(4);
    expect(browser.observers[0]!.disconnect).toHaveBeenCalledOnce();
  });

  it('caps particle work and records one completed-exit measurement while settling without RAF', () => {
    const browser = harness();
    browser.context.getImageData.mockImplementation((_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(255) }));
    const effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#fff0bc', '#d6a94e');
    effect.update(true, false); browser.time(1300); effect.update(false, false);
    expect(browser.raw.dataset.brigExitMetrics).toBeUndefined();
    for (let time = 1316; time <= 4110 && browser.frames.size; time += 16) browser.advance(time);
    const metrics = JSON.parse(browser.raw.dataset.brigExitMetrics!) as { reason: string; particles: number; frames: number; maxStepMs: number };
    expect(metrics.reason).toBe('complete'); expect(metrics.particles).toBe(1000);
    expect(metrics.frames).toBeGreaterThan(60); expect(metrics.maxStepMs).toBe(16);
    expect(browser.frames.size).toBe(0); effect.dispose();
  });

  it('puts dust at the same position after a dropped frame as after multiple intermediate frames', () => {
    function positionAfter(history: number[]) {
      const browser = harness(), effect = mountBrigLabelWind(browser.canvas, 'Meditate', '#fff0bc', '#d6a94e');
      effect.update(true, false); browser.time(1300); effect.update(false, false);
      for (const time of history) { browser.context.fillRect.mockClear(); browser.advance(time); }
      const positions = [...browser.context.fillRect.mock.calls]; effect.dispose(); return positions;
    }
    const skipped = positionAfter([1900]), smooth = positionAfter([1400, 1500, 1600, 1700, 1800, 1900]);
    expect(skipped.length).toBeGreaterThan(0); expect(skipped).toEqual(smooth);
  });
});
