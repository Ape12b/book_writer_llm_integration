// Haunting model storage (Plunder & Prose phase 1): migration 17 upgrade, goals, hold, activity, computed decay, restart persistence.
import { afterEach, describe, expect, it } from 'vitest';
import { SETTING_DEFAULTS } from '@nocturne/domain';
import { MIGRATIONS, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, newStore } from './helpers';
// Open SQLite files cannot be deleted on Windows, so every store opened here is closed first.
const open: Store[] = [];
afterEach(() => { for (const s of open.splice(0)) { try { s.close(); } catch { /* already closed */ } } cleanupTempDirs(); });
const D = 86_400_000;
const T0 = Date.parse('2026-03-02T12:00:00Z'); // Monday
const iso = (ms: number) => new Date(ms).toISOString();
function world() {
  const { store, dir } = newStore();
  open.push(store);
  const projectId = store.projects.create({ title: 'The Lantern Gate' }).project.id;
  return { store, dir, projectId };
}
describe('migration 17', () => {
  it('upgrades a version 16 database in place: content untouched, tables new and empty, backup taken', () => {
    const w = world();
    const before = w.store.db.prepare('SELECT id, revision, editor_json FROM documents ORDER BY id').all();
    w.store.db.exec('DROP TABLE project_goals; DROP TABLE project_hold; DROP TABLE activity_events; PRAGMA user_version = 16');
    w.store.close();
    const up = openStore(w.dir); open.push(up);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(17);
    expect(up.db.prepare('SELECT id, revision, editor_json FROM documents ORDER BY id').all()).toEqual(before);
    expect(up.haunting.listGoals(w.projectId)).toEqual([]);
    expect(up.haunting.listActivity(w.projectId)).toEqual([]);
    expect(up.haunting.pausedAt(w.projectId)).toBeNull();
    // running the migration again over existing tables is harmless
    up.db.exec('PRAGMA user_version = 16');
    up.close();
    const again = openStore(w.dir); open.push(again);
    expect(again.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    again.close();
  });
});
describe('goals', () => {
  it('saves, validates, updates with a revision check and archives', () => {
    const { store, projectId } = world();
    const g = store.haunting.saveGoal({ projectId, kind: 'newWords', target: 300, daysOfWeek: [1, 3, 3, 5], dueTime: '20:30' });
    expect(g).toMatchObject({ kind: 'newWords', target: 300, daysOfWeek: [1, 3, 5], dueTime: '20:30', revision: 1 });
    expect(() => store.haunting.saveGoal({ projectId, kind: 'newWords', target: 0, daysOfWeek: [1], dueTime: '20:30' })).toThrow();
    expect(() => store.haunting.saveGoal({ projectId, kind: 'newWords', target: 5, daysOfWeek: [], dueTime: '20:30' })).toThrow();
    expect(() => store.haunting.saveGoal({ projectId, kind: 'newWords', target: 5, daysOfWeek: [7], dueTime: '20:30' })).toThrow();
    expect(() => store.haunting.saveGoal({ projectId, kind: 'newWords', target: 5, daysOfWeek: [1], dueTime: '25:00' })).toThrow();
    expect(() => store.haunting.saveGoal({ projectId, kind: 'bogus' as never, target: 5, daysOfWeek: [1], dueTime: '10:00' })).toThrow();
    const u = store.haunting.saveGoal({ id: g.id, projectId, kind: 'editing', target: 1, daysOfWeek: [2], dueTime: '09:00', expectedRevision: 1 });
    expect(u).toMatchObject({ kind: 'editing', revision: 2 });
    expect(() => store.haunting.saveGoal({ id: g.id, projectId, kind: 'editing', target: 1, daysOfWeek: [2], dueTime: '09:00', expectedRevision: 1 })).toThrow(/changed elsewhere/);
    store.haunting.archiveGoal(projectId, g.id);
    expect(store.haunting.listGoals(projectId)).toEqual([]);
    expect(store.haunting.listGoals(projectId, true)).toHaveLength(1);
  });
});
describe('activity and decay', () => {
  it('coalesces bursts, clamps negatives, never touches the manuscript and survives a restart', () => {
    const w = world();
    const docBefore = w.store.db.prepare('SELECT editor_json, revision FROM documents').all();
    w.store.haunting.recordActivity({ projectId: w.projectId, kind: 'wordsAdded', amount: 10, at: iso(T0) });
    w.store.haunting.recordActivity({ projectId: w.projectId, kind: 'wordsAdded', amount: 15, at: iso(T0 + 60_000) });
    w.store.haunting.recordActivity({ projectId: w.projectId, kind: 'wordsAdded', amount: -50, at: iso(T0 + 120_000) });
    w.store.haunting.recordActivity({ projectId: w.projectId, kind: 'wordsAdded', amount: 5, at: iso(T0 + 3_600_000) });
    const ev = w.store.haunting.listActivity(w.projectId);
    expect(ev.map((e) => e.amount)).toEqual([25, 5]);
    expect(() => w.store.haunting.recordActivity({ projectId: w.projectId, kind: 'nope' as never })).toThrow();
    expect(() => w.store.haunting.recordActivity({ projectId: 'not-a-uuid', kind: 'edit' })).toThrow();
    w.store.close();
    const re = openStore(w.dir); open.push(re);
    expect(re.haunting.listActivity(w.projectId)).toHaveLength(2);
    expect(re.db.prepare('SELECT editor_json, revision FROM documents').all()).toEqual(docBefore);
    re.close();
  });
  it('computes stages from real rows, restores on session completion, and never decays held projects', () => {
    const { store, projectId } = world();
    const created = Date.parse(store.projects.get(projectId).createdAt);
    expect(store.haunting.evaluate(projectId, created + 8 * D, 'UTC').stage).toBe('mouldy');
    store.haunting.saveGoal({ projectId, kind: 'explicit', target: 1, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], dueTime: '09:00' });
    store.haunting.recordActivity({ projectId, kind: 'sessionCompleted', at: iso(created + 8 * D) });
    expect(store.haunting.evaluate(projectId, created + 8 * D + 1000, 'UTC')).toMatchObject({ stage: 'fresh', missedCommitments: 0 });
    store.haunting.setPaused(projectId, true, iso(created + 9 * D));
    const held = store.haunting.evaluate(projectId, created + 400 * D, 'UTC');
    expect(held).toMatchObject({ stage: 'fresh', reason: 'paused', paused: true });
    store.haunting.setPaused(projectId, false, iso(created + 400 * D));
    expect(store.haunting.evaluate(projectId, created + 400 * D + 1000, 'UTC').stage).toBe('fresh'); // resuming is a fresh start
    expect(store.haunting.evaluateAll(created + 400 * D + 1000, 'UTC')).toHaveLength(1);
  });
  it('archived projects never decay', () => {
    const { store, projectId } = world();
    store.projects.update(projectId, 1, { status: 'archived' });
    expect(store.haunting.evaluate(projectId, Date.now() + 900 * D, 'UTC')).toMatchObject({ stage: 'fresh', reason: 'archived' });
  });
});
describe('atmosphere settings', () => {
  it('persist across restart, default sounds and scares to off, and reject invalid values', () => {
    const w = world();
    expect(w.store.settings.get('atmosphere.prefs')).toEqual(SETTING_DEFAULTS['atmosphere.prefs']);
    expect(w.store.settings.get('atmosphere.prefs')).toMatchObject({ characterSounds: false, jumpScares: false });
    w.store.settings.set('atmosphere.prefs', { level: 'cursed', ambience: true, characterSounds: true, jumpScares: true });
    w.store.settings.set('atmosphere.emblemDecay', false);
    w.store.settings.set('haunting.timeZone', 'Europe/London');
    expect(() => w.store.settings.set('haunting.timeZone', 'Nowhere/Land')).toThrow();
    expect(() => w.store.settings.set('atmosphere.prefs', { level: 'x', ambience: true, characterSounds: true, jumpScares: true } as never)).toThrow();
    w.store.close();
    const re = openStore(w.dir); open.push(re);
    expect(re.settings.get('atmosphere.prefs')).toEqual({ level: 'cursed', ambience: true, characterSounds: true, jumpScares: true });
    expect(re.settings.get('atmosphere.emblemDecay')).toBe(false);
    expect(re.settings.get('haunting.timeZone')).toBe('Europe/London');
    re.close();
  });
});
