import { describe, expect, it } from 'vitest';
import type { EditorDoc, SaveReceipt } from '@nocturne/domain';
import { SaveController, SaveRegistry, type SaveRequest } from './saveController';

const docOf = (t: string): EditorDoc => ({ type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'a' }, content: [{ type: 'text', text: t }] }] });
const ID = '11111111-1111-4111-8111-111111111111';
const PID = '22222222-2222-4222-8222-222222222222';

/** Manual timers so debounce is deterministic. */
function fakeTimers() {
  const pending = new Map<number, () => void>();
  let n = 0;
  return {
    setTimer: (fn: () => void) => { pending.set(++n, fn); return n; },
    clearTimer: (h: unknown) => { pending.delete(h as number); },
    fire: () => { const all = [...pending.values()]; pending.clear(); all.forEach((f) => f()); },
    count: () => pending.size
  };
}

function backend(opts: { failTimes?: number } = {}) {
  let rev = 1;
  let fails = opts.failTimes ?? 0;
  const calls: SaveRequest[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  return {
    calls,
    holdNext: () => { hold = true; },
    release: () => release?.(),
    save: async (req: SaveRequest): Promise<SaveReceipt> => {
      calls.push(req);
      if (hold) { hold = false; await new Promise<void>((r) => { release = r; }); }
      if (fails > 0) { fails--; throw Object.assign(new Error('disk'), { safe: { code: 'STORAGE', message: 'disk full', details: { recoverable: true } } }); }
      if (req.expectedRevision !== rev) throw Object.assign(new Error('conflict'), { safe: { code: 'CONFLICT', message: 'changed', details: {} } });
      rev++;
      return { id: req.id, revision: rev, wordCount: 1, updatedAt: 'now', title: 't' };
    }
  };
}

describe('SaveController', () => {
  it('debounces edits into one save and reports saved only after the acknowledgement', async () => {
    const t = fakeTimers(); const b = backend();
    const c = new SaveController(ID, PID, 1, { save: b.save, ...t });
    c.edit(docOf('a')); c.edit(docOf('ab')); c.edit(docOf('abc'));
    expect(c.state).toBe('dirty');
    expect(t.count()).toBe(1);
    expect(b.calls).toHaveLength(0);
    t.fire();
    expect(c.state).toBe('saving');
    await c.settled();
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]!.editorJson).toEqual(docOf('abc'));
    expect(c.state).toBe('saved');
    expect(c.revision).toBe(2);
  });

  it('never shows saved while a failing save is unresolved, and a retry can succeed', async () => {
    const t = fakeTimers(); const b = backend({ failTimes: 1 });
    const c = new SaveController(ID, PID, 1, { save: b.save, ...t });
    c.edit(docOf('x'));
    await c.flush();
    expect(c.state).toBe('failed');
    expect(c.failure).toMatchObject({ recoverable: true, conflict: false, code: 'STORAGE' });
    expect(c.hasUnsaved).toBe(true);
    await c.retry();
    expect(c.state).toBe('saved');
    expect(b.calls.map((x) => x.expectedRevision)).toEqual([1, 1]);
  });

  it('saves edits made during an in-flight save right after it, with the new revision', async () => {
    const t = fakeTimers(); const b = backend();
    const c = new SaveController(ID, PID, 1, { save: b.save, ...t });
    b.holdNext();
    c.edit(docOf('one'));
    const first = c.flush();
    c.edit(docOf('one two'));
    expect(c.state).toBe('saving');
    b.release();
    await first;
    await c.flush();
    expect(b.calls.map((x) => x.expectedRevision)).toEqual([1, 2]);
    expect(b.calls[1]!.editorJson).toEqual(docOf('one two'));
    expect(c.state).toBe('saved');
  });

  it('reports a conflict as such and keeps the edit', async () => {
    const t = fakeTimers(); const b = backend();
    const c = new SaveController(ID, PID, 7, { save: b.save, ...t });
    c.edit(docOf('x'));
    await c.flush();
    expect(c.failure).toMatchObject({ conflict: true });
    expect(c.latest).toEqual(docOf('x'));
  });

  it('flush with nothing pending does nothing', async () => {
    const t = fakeTimers(); const b = backend();
    const c = new SaveController(ID, PID, 1, { save: b.save, ...t });
    await c.flush();
    expect(b.calls).toHaveLength(0);
    expect(c.state).toBe('saved');
  });
});

describe('SaveRegistry', () => {
  it('aggregates state and keeps a failed controller across reopen so edits are not lost', async () => {
    const t = fakeTimers(); const b = backend({ failTimes: 1 });
    const r = new SaveRegistry({ save: b.save, ...t });
    expect(r.getSnapshot().state).toBe('idle');
    const c = r.open(ID, PID, 1);
    expect(r.getSnapshot().state).toBe('saved');
    c.edit(docOf('draft'));
    expect(r.getSnapshot().state).toBe('dirty');
    await r.flushAll();
    expect(r.getSnapshot()).toMatchObject({ state: 'failed', failed: 1, unresolved: 1 });
    // Reopening the same document hands back the controller that still holds the unsaved text.
    expect(r.open(ID, PID, 1)).toBe(c);
    expect(r.unresolvedFor(PID)).toHaveLength(1);
    expect(r.unresolvedFor('other')).toHaveLength(0);
    await c.retry();
    expect(r.getSnapshot()).toMatchObject({ state: 'saved', unresolved: 0 });
    // Once saved, a reopen creates a fresh controller from the loaded revision.
    expect(r.open(ID, PID, 2)).not.toBe(c);
  });

  it('flushAll waits for every controller', async () => {
    const t = fakeTimers(); const b = backend();
    const r = new SaveRegistry({ save: b.save, ...t });
    const a = r.open(ID, PID, 1);
    a.edit(docOf('a'));
    await r.flushAll();
    expect(a.state).toBe('saved');
    expect(r.unresolvedFor()).toHaveLength(0);
  });
});
