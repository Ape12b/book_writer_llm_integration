import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSceneModelDelay } from './smoke-scene-delay';

afterEach(() => vi.useRealTimers());
describe('isolated scene model delay', () => {
  it('holds the ship and character request callbacks for one second, then releases each once', () => {
    vi.useFakeTimers(); vi.setSystemTime(10000);
    const gate = createSceneModelDelay(), ship = vi.fn(), prisoner = vi.fn();
    gate.request('file:///C:/app/ship/assets/spectral-pinnace.glb', ship);
    gate.request('file:///C:/app/crew/assets/prisoner.glb', prisoner);
    vi.advanceTimersByTime(999); expect(ship).not.toHaveBeenCalled(); expect(prisoner).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); expect(ship).toHaveBeenCalledExactlyOnceWith({ cancel: false }); expect(prisoner).toHaveBeenCalledExactlyOnceWith({ cancel: false });
    expect(gate.records.every(record => record.releasedAt! - record.heldAt === 1000)).toBe(true);
    gate.dispose(); expect(ship).toHaveBeenCalledOnce();
  });
  it('passes unrelated artwork, scripts and unknown GLBs through without delay', () => {
    vi.useFakeTimers(); const gate = createSceneModelDelay();
    for (const url of ['file:///C:/app/crew/assets/captain.jpg', 'file:///C:/app/crew/scene.js', 'file:///C:/app/other.glb', 'not a URL']) {
      const callback = vi.fn(); gate.request(url, callback); expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: false });
    }
    expect(gate.records).toHaveLength(0); expect(vi.getTimerCount()).toBe(0); gate.dispose();
  });
  it('cleanup cancels outstanding held requests once and leaves no delayed callback behind', () => {
    vi.useFakeTimers(); const gate = createSceneModelDelay(), callback = vi.fn();
    gate.request('file:///C:/app/crew/assets/captain.glb', callback);
    gate.dispose(); gate.dispose(); expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: true });
    vi.runAllTimers(); expect(callback).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
    const late = vi.fn(); gate.request('file:///C:/app/crew/assets/banshee.glb', late); expect(late).toHaveBeenCalledExactlyOnceWith({ cancel: true });
  });
});
