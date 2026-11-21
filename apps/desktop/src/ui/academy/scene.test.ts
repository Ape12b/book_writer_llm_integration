import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROOM_IDS } from '@nocturne/domain';
import { SceneClock, type ClockHost } from './scene/clock';
import { auroraWeights } from './scene/controller';
import { sampleOwl, OWL_HOME, OWL_DEST } from './scene/owl';
import { sampleCat, CAT_FORMS } from './scene/cat';
import { waterDisplacement } from './scene/water';
import { ROOM_POLYGONS, pointInPolygon } from './rooms';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../../design/asset-manifest.json', import.meta.url)), 'utf8')) as {
  rooms: { id: string; polygon: [number, number][] }[];
};

function fakeHost() {
  let next = 1;
  let hidden = false;
  const pending = new Map<number, (t: number) => void>();
  const listeners = new Set<() => void>();
  const host: ClockHost = {
    requestFrame: (cb) => { const id = next++; pending.set(id, cb); return id; },
    cancelFrame: (id) => { pending.delete(id); },
    isHidden: () => hidden,
    onVisibilityChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }
  };
  return {
    host, pending, listeners,
    step(now: number) { const cbs = [...pending.values()]; pending.clear(); cbs.forEach((cb) => cb(now)); },
    setHidden(h: boolean) { hidden = h; listeners.forEach((l) => l()); }
  };
}

describe('hotspots', () => {
  it('match design/asset-manifest.json exactly and in keyboard order', () => {
    expect(manifest.rooms.map((r) => r.id)).toEqual([...ROOM_IDS]);
    for (const r of manifest.rooms) expect(ROOM_POLYGONS[r.id as keyof typeof ROOM_POLYGONS]).toEqual(r.polygon);
  });
  it('do not overlap at the probe points used by the UI smoke test', () => {
    const probes: Record<string, [number, number]> = { library: [0.15, 0.55], writing: [0.48, 0.58], tower: [0.84, 0.3], grove: [0.83, 0.76] };
    for (const [room, [x, y]] of Object.entries(probes)) {
      const hits = ROOM_IDS.filter((id) => pointInPolygon(x, y, ROOM_POLYGONS[id]));
      expect(hits).toEqual([room]);
    }
    expect(ROOM_IDS.filter((id) => pointInPolygon(0.5, 0.04, ROOM_POLYGONS[id]))).toEqual([]);
  });
});

describe('SceneClock lifecycle (AC16)', () => {
  it('schedules nothing until assets are ready and stops on pause, reduced motion and hidden page', () => {
    const f = fakeHost();
    const frames: number[] = [];
    const clock = new SceneClock(f.host, (e) => frames.push(e));
    clock.update({ ready: false });
    expect(clock.scheduled).toBe(0);
    clock.update({ ready: true });
    expect(clock.scheduled).toBe(1);
    f.step(1000); f.step(1500);
    expect(clock.elapsed).toBeCloseTo(0.1); // dt is capped at 100 ms
    clock.update({ paused: true });
    expect(clock.scheduled).toBe(0);
    clock.update({ paused: false, reducedMotion: true });
    expect(clock.scheduled).toBe(0);
    expect(frames.at(-1)).toBe(0); // reduced motion renders the static first frame
    clock.update({ reducedMotion: false });
    f.setHidden(true);
    expect(clock.scheduled).toBe(0);
    f.setHidden(false);
    expect(clock.scheduled).toBe(1);
    clock.dispose();
  });

  it('never runs more than one loop and leaves nothing behind after dispose', () => {
    const f = fakeHost();
    const clock = new SceneClock(f.host, () => undefined);
    for (let i = 0; i < 10; i++) clock.update({ ready: true, paused: i % 2 === 0 });
    clock.update({ paused: false });
    expect(f.pending.size).toBe(1);
    clock.dispose();
    expect(f.pending.size).toBe(0);
    expect(f.listeners.size).toBe(0);
    clock.update({ paused: false });
    expect(f.pending.size).toBe(0);
  });

  it('applies speed to elapsed time', () => {
    const f = fakeHost();
    const clock = new SceneClock(f.host, () => undefined);
    clock.update({ ready: true, speed: 2 });
    f.step(0); f.step(50);
    expect(clock.elapsed).toBeCloseTo(0.1);
    clock.dispose();
  });
});

describe('ported animation math matches the supplied modules', () => {
  it('aurora weights always sum to 1 and loop every 24 s', () => {
    for (const t of [0, 3, 6.5, 12, 23.9, 48]) expect(auroraWeights(t).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(auroraWeights(0)).toEqual(auroraWeights(24));
  });
  it('owl rests home, lands on the tower, vanishes, and loops in 20 s', () => {
    expect(sampleOwl(0)).toMatchObject({ x: OWL_HOME.x, y: OWL_HOME.y, opacity: 1 });
    expect(sampleOwl(11)).toMatchObject({ x: OWL_DEST.x, y: OWL_DEST.y, label: 'Resting on the tower' });
    expect(sampleOwl(15.3).opacity).toBe(0);
    expect(sampleOwl(21)).toEqual(sampleOwl(1));
  });
  it('cat cycles three forms in 24 s with transformation bursts, same sprite sheet', () => {
    expect([0, 8, 16].map((t) => sampleCat(t).label)).toEqual([...CAT_FORMS]);
    expect(sampleCat(6.5).effectFrame).toBeGreaterThanOrEqual(0);
    expect(sampleCat(7.0).catVisible).toBe(false);
    expect(sampleCat(24)).toEqual(sampleCat(0));
  });
  it('water displacement loops every 32 s and grows with depth', () => {
    const a = waterDisplacement(800, 3), b = waterDisplacement(800, 35);
    expect(a.x).toBeCloseTo(b.x); expect(a.y).toBeCloseTo(b.y);
    const z = waterDisplacement(800, 0, 0);
    expect(Math.abs(z.x) + Math.abs(z.y)).toBe(0);
    expect(Math.abs(waterDisplacement(935, 5).x)).toBeGreaterThan(0);
  });
});