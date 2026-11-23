import { describe, expect, it } from 'vitest';
import { DraftController, DraftRegistry } from './drafts';

function fakeTimers() {
  const pending = new Map<number, () => void>();
  let n = 0;
  return {
    setTimer: (fn: () => void) => { pending.set(++n, fn); return n; },
    clearTimer: (h: unknown) => { pending.delete(h as number); },
    fire: () => { const all = [...pending.values()]; pending.clear(); all.forEach((f) => f()); }
  };
}
const failure = () => Object.assign(new Error('disk'), { safe: { code: 'STORAGE', message: 'disk full', details: {} } });

function backend(failTimes = 0) {
  let rev = 1, fails = failTimes;
  const calls: { value: string; expected: number }[] = [];
  return {
    calls,
    save: async (value: string, expected: number) => {
      calls.push({ value, expected });
      if (fails > 0) { fails--; throw failure(); }
      if (expected !== rev) throw Object.assign(new Error('c'), { safe: { code: 'CONFLICT', message: 'changed', details: {} } });
      rev++;
      return { revision: rev };
    }
  };
}

describe('DraftController', () => {
  it('debounces to one save and reports saved only after the acknowledgement', async () => {
    const t = fakeTimers(), b = backend();
    const c = new DraftController<string>('k', 'p', 1, b.save, t);
    c.edit('a'); c.edit('ab'); c.edit('abc');
    expect(c.state).toBe('dirty');
    expect(b.calls).toHaveLength(0);
    t.fire();
    await c.settled();
    expect(b.calls).toEqual([{ value: 'abc', expected: 1 }]);
    expect(c.state).toBe('saved');
    expect(c.revision).toBe(2);
  });

  it('keeps the text and stays failed after a failed save, then saves on retry (no false "saved")', async () => {
    const t = fakeTimers(), b = backend(1);
    const c = new DraftController<string>('k', 'p', 1, b.save, t);
    c.edit('keep me');
    await c.flush();
    expect(c.state).toBe('failed');
    expect(c.failure?.message).toBe('disk full');
    expect(c.latest).toBe('keep me');
    expect(c.hasUnsaved).toBe(true);
    await c.retry();
    expect(c.state).toBe('saved');
    expect(c.hasUnsaved).toBe(false);
  });

  it('saves edits made during a running save right after it, with the new revision', async () => {
    const t = fakeTimers();
    let release!: () => void;
    let calls = 0;
    const c = new DraftController<string>('k', 'p', 1, async (_v, expected) => {
      calls++;
      if (calls === 1) await new Promise<void>((r) => { release = r; });
      return { revision: expected + 1 };
    }, t);
    c.edit('one');
    const first = c.flush();
    await Promise.resolve();
    c.edit('two');
    release();
    await first;
    await c.flush();
    expect(calls).toBe(2);
    expect(c.revision).toBe(3);
    expect(c.state).toBe('saved');
  });

  it('reports a conflict as a failure without overwriting', async () => {
    const t = fakeTimers(), b = backend();
    const c = new DraftController<string>('k', 'p', 5, b.save, t); // wrong revision on purpose
    c.edit('x');
    await c.flush();
    expect(c.state).toBe('failed');
    expect(c.failure?.conflict).toBe(true);
  });
});

describe('DraftRegistry', () => {
  it('keeps a failed controller (and its text) when a record is reopened, and counts it as unresolved', async () => {
    const reg = new DraftRegistry();
    const b = backend(1);
    const c = reg.open('lore:1', 'p', 1, b.save);
    c.edit('unsaved words');
    await c.flush();
    expect(reg.getSnapshot()).toMatchObject({ state: 'failed', unresolved: 1, failed: 1 });
    expect(reg.unresolved()).toEqual(['lore:1']);
    const reopened = reg.open('lore:1', 'p', 1, b.save);
    expect(reopened).toBe(c);
    expect(reopened.latest).toBe('unsaved words');
    await reg.flushAll();
    expect(reg.getSnapshot()).toMatchObject({ state: 'saved', unresolved: 0 });
    // Once saved, reopening starts from the freshly loaded revision.
    const fresh = reg.open('lore:1', 'p', 7, b.save);
    expect(fresh).not.toBe(c);
    expect(fresh.revision).toBe(7);
  });
});
