// library:searchBooks through the typed boundary: the renderer sends only a query; main builds and validates the address.
import { describe, expect, it } from 'vitest';
import type { CommandContext } from './commands';
import { createCommands, dispatch } from './commands';

function setup(opened: boolean | Error = true, online = true, allowed = true, reachable: boolean | Error = true) {
  const urls: string[] = [];
  const state = { online, allowed, probes: 0 };
  const commands = createCommands({
    store: { settings: { get: () => state.allowed } },
    isOnline: () => state.online,
    checkBooksSearchReachable: async () => { state.probes++; if (reachable instanceof Error) throw reachable; return reachable; },
    openBooksSearch: async (u: string) => { urls.push(u); if (opened instanceof Error) throw opened; return opened; }
  } as unknown as CommandContext);
  return { urls, state, run: (payload: unknown) => dispatch(commands, 'library:searchBooks', payload), availability: (payload: unknown = {}) => dispatch(commands, 'library:searchAvailability', payload) };
}
describe('library:searchBooks', () => {
  it('builds the address in main from an encoded query', async () => {
    const { urls, run } = setup();
    const r = await run({ query: 'Tom & Jerry #1 "q" ünï' });
    expect(r).toEqual({ ok: true, data: { opened: true } });
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]!).hostname).toBe('www.google.com');
    expect(new URL(urls[0]!).searchParams.get('q')).toBe('Tom & Jerry #1 "q" ünï');
    expect(urls[0]).not.toMatch(/[#"\s]|&q=.*&/);
  });
  it('ignores any address the renderer tries to pass', async () => {
    const { urls, run } = setup();
    await run({ query: 'x', url: 'https://evil.example/' });
    expect(urls[0]!.startsWith('https://www.google.com/search?')).toBe(true);
  });
  it('rejects empty, oversized, control-character and malformed requests without opening anything', async () => {
    const { urls, run } = setup();
    for (const p of [undefined, {}, { query: '' }, { query: '  ' }, { query: 'a'.repeat(201) }, { query: 'a\nb' }, { query: 'a\u0000' }, { query: 5 }, [], 'x']) {
      expect(await run(p)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    }
    expect(urls).toEqual([]);
  });
  it('reports an unavailable browser separately from offline connectivity', async () => {
    const { urls, run } = setup(false, true);
    expect(await run({ query: 'x' })).toEqual({ ok: true, data: { opened: false, reason: 'browser_unavailable' } });
    expect(urls).toHaveLength(1);
  });
  it('does not open an external search when the OS reports offline', async () => {
    const { urls, run } = setup(true, false);
    expect(await run({ query: 'x' })).toEqual({ ok: true, data: { opened: false, reason: 'offline' } });
    expect(urls).toEqual([]);
  });
  it('reports an opener exception as browser unavailable without exposing its message', async () => {
    expect(await setup(new Error('private browser handler detail'), true).run({ query: 'x' })).toEqual({
      ok: true, data: { opened: false, reason: 'browser_unavailable' }
    });
  });
  it('still validates a query before returning an offline result', async () => {
    const { urls, run } = setup(true, false);
    for (const payload of [{ query: '' }, { query: 'a\nb' }, { query: 'a'.repeat(201) }, {}]) {
      expect(await run(payload)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    }
    expect(urls).toEqual([]);
  });
  it('reports only browser launch success when the OS reports online', async () => {
    const { urls, run } = setup(true, true);
    expect(await run({ query: 'x' })).toEqual({ ok: true, data: { opened: true } });
    expect(urls).toHaveLength(1);
  });
  it('does not probe or open a browser without permission, including an attempted direct search', async () => {
    const t = setup(true, true, false);
    expect(await t.availability()).toEqual({ ok: true, data: { allowed: false, online: true, available: false, reason: 'permission_denied' } });
    expect(await t.run({ query: 'x' })).toEqual({ ok: true, data: { opened: false, reason: 'permission_denied' } });
    expect(t.state.probes).toBe(0);
    expect(t.urls).toEqual([]);
  });
  it('does not probe an offline system', async () => {
    const t = setup(true, false);
    expect(await t.availability()).toEqual({ ok: true, data: { allowed: true, online: false, available: false, reason: 'offline' } });
    expect(t.state.probes).toBe(0);
    expect(t.urls).toEqual([]);
  });
  it('a successful read-only preflight never opens a browser', async () => {
    const t = setup();
    expect(await t.availability()).toEqual({ ok: true, data: { allowed: true, online: true, available: true } });
    expect(t.state.probes).toBe(1);
    expect(t.urls).toEqual([]);
  });
  it('refuses an unreachable destination or probe exception without exposing private errors', async () => {
    for (const result of [false, new Error('private transport details')]) {
      const t = setup(true, true, true, result);
      expect(await t.availability()).toEqual({ ok: true, data: { allowed: true, online: true, available: false, reason: 'unreachable' } });
      expect(await t.run({ query: 'x' })).toEqual({ ok: true, data: { opened: false, reason: 'unreachable' } });
      expect(t.urls).toEqual([]);
    }
  });
  it('rechecks permission after a pending probe before opening', async () => {
    let allowed = true;
    const urls: string[] = [];
    const commands = createCommands({
      store: { settings: { get: () => allowed } }, isOnline: () => true,
      checkBooksSearchReachable: async () => { allowed = false; return true; },
      openBooksSearch: async (url: string) => { urls.push(url); return true; }
    } as unknown as CommandContext);
    expect(await dispatch(commands, 'library:searchBooks', { query: 'x' })).toEqual({ ok: true, data: { opened: false, reason: 'permission_denied' } });
    expect(urls).toEqual([]);
  });
  it('rejects malformed preflight requests without probing', async () => {
    const t = setup();
    for (const raw of [[], 'bad', 7]) expect(await t.availability(raw)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(t.state.probes).toBe(0);
  });
});
