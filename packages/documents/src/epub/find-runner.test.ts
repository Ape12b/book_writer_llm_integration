import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@nocturne/domain';
import { EpubSearchRunner } from './find-runner';
import { EpubService, normalizeQuery, type EpubSourceRef } from './service';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURE = join(root, 'tests/fixtures/epub/the-lantern-orchard.epub');
/** The real worker, bundled by tests/support/build-find-worker.ts (vitest global setup). */
const REAL_WORKER = join(root, 'node_modules/.cache/nocturne-test/epub-find-worker.cjs');
const ref: EpubSourceRef = { itemId: '00000000-0000-4000-8000-000000000001', sourceId: 'src-1', sourceRevision: 3, title: 'T', author: 'A' };

const dir = mkdtempSync(join(tmpdir(), 'nocturne-find-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const stub = (body: string): string => {
  const p = join(dir, `worker-${++n}.cjs`);
  writeFileSync(p, `const { parentPort, workerData } = require('node:worker_threads');\n${body}`);
  return p;
};
/** A catastrophic regular expression: one synchronous call that would run for years. This is what a pathological section looks like to the thread. */
const BLOCK = `/(a+)+$/.test('a'.repeat(80) + 'b');`;
const start = (i: number) => `parentPort.postMessage({ t: 'start', i: ${i} });`;
const done = (i: number, hit = false) => `parentPort.postMessage({ t: 'section', i: ${i}, skipped: false, hits: ${hit ? `[{ spineIndex: ${i}, spineId: 'c${i}', title: 's', index: 0, before: '', match: 'ab', after: '' }]` : '[]'} });`;

const runners: EpubSearchRunner[] = [];
const runner = (file: string, limits: ConstructorParameters<typeof EpubSearchRunner>[1] = {}): EpubSearchRunner => {
  const r = new EpubSearchRunner(file, limits);
  runners.push(r);
  return r;
};
afterEach(() => { for (const r of runners.splice(0)) r.dispose(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(10);
  return cond();
}
const rejection = async (p: Promise<unknown>): Promise<AppError> => {
  try { await p; } catch (e) { return e as AppError; }
  throw new Error('expected the search to fail');
};

describe('epub search worker', () => {
  it('finds the same matches as the in-process core, with section ids and the source revision', async () => {
    const r = runner(REAL_WORKER);
    const res = await r.search(FIXTURE, ref, 'LANTERN');
    const direct: unknown[] = [];
    new EpubService().searchSections(FIXTURE, ref, normalizeQuery('LANTERN').toLowerCase(), { onSectionDone: (_i, h) => direct.push(...h) });
    expect(res.hits).toEqual(direct);
    expect(res.hits.length).toBeGreaterThan(10);
    expect(res).toMatchObject({ query: 'LANTERN', sourceId: 'src-1', sourceRevision: 3, truncated: false, skipped: 0, slow: 0 });
    expect(res.hits.every((h) => typeof h.spineId === 'string' && h.spineId.length > 0)).toBe(true);
    expect(await until(() => r.liveWorkers === 0)).toBe(true);
  });

  it('returns an empty result for no match and a typed NOT_FOUND for a missing stored file', async () => {
    const r = runner(REAL_WORKER);
    expect((await r.search(FIXTURE, ref, 'zzzzqqqq')).hits).toEqual([]);
    const err = await rejection(r.search(join(dir, 'gone.epub'), { ...ref, sourceId: 'gone' }, 'lantern'));
    expect(err.code).toBe('NOT_FOUND');
  });

  it('rejects a bad query or id before any worker starts', () => {
    const r = runner(REAL_WORKER);
    expect(() => r.search(FIXTURE, ref, 'a')).toThrow(AppError);
    expect(() => r.search(FIXTURE, ref, 'x'.repeat(101))).toThrow(AppError);
    expect(() => r.search(FIXTURE, { ...ref, itemId: '../etc' }, 'lantern')).toThrow(AppError);
    expect(r.liveWorkers).toBe(0);
  });

  it('a soft budget returns a truncated result, not an error', async () => {
    const r = runner(REAL_WORKER, { softBudgetMs: 1 });
    const res = await r.search(FIXTURE, ref, 'the');
    expect(res.truncated).toBe(true);
  });

  it('cancelling stops a section that is stuck in the middle of its work, promptly, and the thread really exits', async () => {
    const r = runner(stub(`${start(0)}${done(0, true)}${start(1)}${BLOCK}`), { sectionMs: 60_000, totalMs: 60_000 });
    const p = r.search(FIXTURE, ref, 'ab');
    const failed = rejection(p);
    await sleep(300);
    expect(r.busy).toBe(true);
    expect(r.liveWorkers).toBe(1);
    const t0 = Date.now();
    r.cancel();
    const err = await failed;
    expect(Date.now() - t0).toBeLessThan(500);
    expect(err).toMatchObject({ code: 'CANCELLED', details: { reason: 'cancelled' } });
    expect(r.busy).toBe(false);
    // A blocking regex never reaches a section boundary: only terminating the thread can end it.
    expect(await until(() => r.liveWorkers === 0, 5000)).toBe(true);
  });

  it('keeps the main thread responsive while a worker is stuck', async () => {
    const r = runner(stub(`${start(0)}${BLOCK}`), { sectionMs: 60_000, totalMs: 60_000 });
    const failed = rejection(r.search(FIXTURE, ref, 'ab'));
    let last = Date.now();
    let worstGap = 0;
    const timer = setInterval(() => { const now = Date.now(); worstGap = Math.max(worstGap, now - last); last = now; }, 10);
    await sleep(600);
    clearInterval(timer);
    r.cancel();
    await failed;
    expect(worstGap).toBeLessThan(250);
  });

  it('a newer search cancels the one before it', async () => {
    const r = runner(stub(`if (workerData.needle === 'ab') { ${start(0)}${BLOCK} } else { ${start(0)}${done(0, true)} parentPort.postMessage({ t: 'done', truncated: false }); }`), { sectionMs: 60_000, totalMs: 60_000 });
    const first = rejection(r.search(FIXTURE, ref, 'ab'));
    await sleep(200);
    const second = await r.search(FIXTURE, ref, 'cd');
    const err = await first;
    expect(err).toMatchObject({ code: 'CANCELLED', details: { reason: 'superseded' } });
    expect(second.hits).toHaveLength(1);
    expect(second.query).toBe('cd');
    expect(await until(() => r.liveWorkers === 0)).toBe(true);
  });

  it('with the real worker, only the last of several quick searches completes', async () => {
    const r = runner(REAL_WORKER);
    const a = r.search(FIXTURE, ref, 'lant').then(() => 'ok', (e: AppError) => e.details.reason);
    const b = r.search(FIXTURE, ref, 'lante').then(() => 'ok', (e: AppError) => e.details.reason);
    const c = r.search(FIXTURE, ref, 'lanter');
    expect(await a).toBe('superseded');
    expect(await b).toBe('superseded');
    expect((await c).query).toBe('lanter');
  });

  it('abandons one section that takes too long, keeps earlier and later results, and says so', async () => {
    const r = runner(stub(`if (workerData.startIndex === 0) { ${start(0)}${done(0, true)}${start(1)}${BLOCK} } else { ${start(2)}${done(2, true)} parentPort.postMessage({ t: 'done', truncated: false }); }`), { sectionMs: 300, totalMs: 20_000, softBudgetMs: 20_000 });
    const t0 = Date.now();
    const res = await r.search(FIXTURE, ref, 'ab');
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(res.hits.map((h) => h.spineIndex)).toEqual([0, 2]);
    expect(res).toMatchObject({ skipped: 1, slow: 1, truncated: false });
    expect(await until(() => r.liveWorkers === 0)).toBe(true);
  });

  it('fails with a typed TIMEOUT when the whole search runs too long, and the thread is gone', async () => {
    const r = runner(stub(`${start(0)}${done(0)}${start(1)}${BLOCK}`), { sectionMs: 60_000, totalMs: 400 });
    const t0 = Date.now();
    const err = await rejection(r.search(FIXTURE, ref, 'ab'));
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(err).toMatchObject({ code: 'TIMEOUT', details: { kind: 'search_timeout', phase: 'total' } });
    expect(await until(() => r.liveWorkers === 0, 5000)).toBe(true);
  });

  it('fails with TIMEOUT when the worker never gets as far as the first section', async () => {
    const r = runner(stub(BLOCK), { sectionMs: 300, totalMs: 20_000 });
    const err = await rejection(r.search(FIXTURE, ref, 'ab'));
    expect(err).toMatchObject({ code: 'TIMEOUT', details: { phase: 'open' } });
  });

  it('turns a worker that throws, or exits without an answer, into a typed WORKER_FAILED and never hangs', async () => {
    const thrown = await rejection(runner(stub(`throw new Error('boom');`)).search(FIXTURE, ref, 'ab'));
    expect(thrown).toMatchObject({ code: 'WORKER_FAILED', details: { kind: 'search_worker_failed' } });
    expect(thrown.message).not.toContain('boom');
    const exited = await rejection(runner(stub(`${start(0)} process.exit(3);`)).search(FIXTURE, ref, 'ab'));
    expect(exited.code).toBe('WORKER_FAILED');
    const missing = await rejection(runner(join(dir, 'does-not-exist.cjs')).search(FIXTURE, ref, 'ab'));
    expect(missing.code).toBe('WORKER_FAILED');
  });

  it('a runaway heap fails the worker, not the app', async () => {
    const r = runner(stub(`${start(0)} const keep = []; for (;;) keep.push(new Array(1e5).fill(Math.random()));`), { maxHeapMb: 64, sectionMs: 30_000, totalMs: 30_000 });
    const err = await rejection(r.search(FIXTURE, ref, 'ab'));
    expect(err).toMatchObject({ code: 'WORKER_FAILED', details: { why: 'out_of_memory' } });
  }, 30_000);

  it('can run again after a failure', async () => {
    const r = runner(stub(`if (workerData.needle === 'ab') throw new Error('x'); ${start(0)}${done(0, true)} parentPort.postMessage({ t: 'done', truncated: false });`));
    expect((await rejection(r.search(FIXTURE, ref, 'ab'))).code).toBe('WORKER_FAILED');
    expect((await r.search(FIXTURE, ref, 'cd')).hits).toHaveLength(1);
  });
});
