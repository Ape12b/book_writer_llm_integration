// Haunting commands through the typed boundary with an injected clock: validation, overview, emblem restore on touch, activity from saves.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CommandName, HauntingOverview, Result } from '@nocturne/domain';
import { openStore } from '@nocturne/storage';
import { createCommands, dispatch, type CommandContext } from './commands';
const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });
const D = 86_400_000;
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nocturne-haunt-'));
  const store = openStore(join(root, 'data'));
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  // Projects are stamped by the real storage clock, so the injected clock starts at the real now.
  const clock = { t: Date.now() };
  const commands = createCommands({ store, now: () => clock.t } as unknown as CommandContext);
  const call = <T = unknown>(name: CommandName, payload?: unknown) => dispatch(commands, name, payload) as Promise<Result<T>>;
  return { store, clock, call };
}
describe('haunting commands', () => {
  it('overview reports decay and the emblem; touch restores the emblem; disabling it keeps it bright', async () => {
    const { store, clock, call } = setup();
    const created = store.projects.create({ title: 'Book' });
    await call('haunting:touch');
    clock.t += 20 * D;
    const o = await call<HauntingOverview>('haunting:overview');
    expect(o.ok && o.data.emblem).toBe('seeping');
    expect(o.ok && o.data.projects[0]).toMatchObject({ projectId: created.project.id, stage: 'mouldy' });
    await call('haunting:touch');
    const after = await call<HauntingOverview>('haunting:overview');
    expect(after.ok && after.data.emblem).toBe('bright');
    clock.t += 20 * D;
    await call('settings:set', { key: 'atmosphere.emblemDecay', value: false });
    const off = await call<HauntingOverview>('haunting:overview');
    expect(off.ok && off.data.emblem).toBe('bright');
  });
  it('rejects bad payloads and records sessions, holds and goals', async () => {
    const { store, call } = setup();
    const id = store.projects.create({ title: 'Book' }).project.id;
    expect((await call('haunting:record', { projectId: 'x', kind: 'edit' })).ok).toBe(false);
    expect((await call('haunting:record', { projectId: id, kind: 'dance' })).ok).toBe(false);
    expect((await call('haunting:saveGoal', { projectId: id, kind: 'newWords', target: 5, daysOfWeek: 'all', dueTime: '10:00' })).ok).toBe(false);
    expect((await call('haunting:saveGoal', { projectId: id, kind: 'research', target: 1, daysOfWeek: [1], dueTime: '10:00' })).ok).toBe(true);
    expect((await call('haunting:setPaused', { projectId: id, paused: 'yes' })).ok).toBe(false);
    const held = await call<HauntingOverview>('haunting:setPaused', { projectId: id, paused: true });
    expect(held.ok && held.data.projects[0]).toMatchObject({ paused: true, stage: 'fresh' });
    expect((await call('haunting:record', { projectId: id, kind: 'sessionCompleted' })).ok).toBe(true);
  });
  it('a saved edit becomes meaningful activity and net word loss is not failure', async () => {
    const { store, clock, call } = setup();
    const created = store.projects.create({ title: 'Book' });
    const words = (n: number) => ({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: '00000000-0000-4000-8000-000000000001' }, content: [{ type: 'text', text: Array.from({ length: n }, (_, i) => `w${i}`).join(' ') }] }] });
    const s1 = await call<{ revision: number }>('document:save', { id: created.firstDocumentId, expectedRevision: 1, editorJson: words(30) });
    expect(s1.ok).toBe(true);
    clock.t += 10 * 60_000;
    const rev = s1.ok ? s1.data.revision : 0;
    expect((await call('document:save', { id: created.firstDocumentId, expectedRevision: rev, editorJson: words(10) })).ok).toBe(true);
    const ev = store.haunting.listActivity(created.project.id);
    expect(ev.filter((e) => e.kind === 'wordsAdded').map((e) => e.amount)).toEqual([30]);
    expect(ev.filter((e) => e.kind === 'edit').length).toBe(2);
  });
  it('missed daily commitments in a non-UTC zone advance the stage, a completed session restores, a hold freezes, all with the injected clock', async () => {
    const { store, clock, call } = setup();
    const id = store.projects.create({ title: 'Book' }).project.id;
    // Idle thresholds are far away so only missed commitments move the stage.
    expect((await call('settings:set', { key: 'haunting.thresholds', value: { idleTarnishedDays: 30, idleMouldyDays: 60, idleHauntedDays: 90, missedTarnished: 1, missedMouldy: 3, missedHaunted: 6, graceHours: 3 } })).ok).toBe(true);
    expect((await call('settings:set', { key: 'haunting.timeZone', value: 'Pacific/Auckland' })).ok).toBe(true);
    expect((await call('settings:set', { key: 'haunting.timeZone', value: 'Not/AZone' })).ok).toBe(false);
    const goal = await call<{ createdAt: string }>('haunting:saveGoal', { projectId: id, kind: 'newWords', target: 100, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], dueTime: '09:00' });
    expect(goal.ok && goal.data.createdAt).toBe(new Date(clock.t).toISOString()); // created at the injected clock
    const stageAfter = async (days: number) => {
      clock.t = Date.parse((goal as { data: { createdAt: string } }).data.createdAt) + days * D;
      const o = await call<HauntingOverview>('haunting:overview');
      return o.ok ? { stage: o.data.projects[0]!.stage, zone: o.data.timeZone } : null;
    };
    expect(await stageAfter(0)).toEqual({ stage: 'fresh', zone: 'Pacific/Auckland' });
    expect((await stageAfter(2))!.stage).toBe('tarnished');
    expect((await stageAfter(4))!.stage).toBe('mouldy');
    expect((await stageAfter(7))!.stage).toBe('haunted');
    expect((await call('haunting:record', { projectId: id, kind: 'sessionCompleted' })).ok).toBe(true);
    const restored = await call<HauntingOverview>('haunting:overview');
    expect(restored.ok && restored.data.projects[0]).toMatchObject({ stage: 'fresh', missedCommitments: 0 });
    clock.t += 5 * D;
    expect((await call<HauntingOverview>('haunting:overview')).ok).toBe(true);
    const late = await call<HauntingOverview>('haunting:setPaused', { projectId: id, paused: true });
    expect(late.ok && late.data.projects[0]).toMatchObject({ stage: 'fresh', reason: 'paused' });
    clock.t += 30 * D;
    const stillHeld = await call<HauntingOverview>('haunting:overview');
    expect(stillHeld.ok && stillHeld.data.projects[0]!.stage).toBe('fresh');
    const resumed = await call<HauntingOverview>('haunting:setPaused', { projectId: id, paused: false });
    expect(resumed.ok && resumed.data.projects[0]!.stage).toBe('fresh'); // resuming is a fresh start, not an already decayed cover
  });});
