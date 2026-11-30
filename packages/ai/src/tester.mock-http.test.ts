// MOCK HTTP SERVERS. These tests start small local servers that imitate the shape of Ollama and OpenAI-compatible
// APIs. They prove the adapters send real HTTP requests and map answers honestly. They are NOT verification against a
// live provider; see tests/live/connection.live.test.ts and docs/VALIDATION_LOG.md for that.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, type AdapterType } from '@nocturne/domain';
import { ConnectionTester, ollamaModelMatches, type TestTarget } from './index';

interface Seen { method: string; url: string; auth: string | undefined; body: string }
type Handler = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void;

const servers: Server[] = [];
async function mock(handler: Handler): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(s);
      handler(req, res, s);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
});

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const fakeKey = (): string => ['sk', 'test', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('-');
const target = (adapterType: AdapterType, endpoint: string, over: Partial<TestTarget> = {}): TestTarget =>
  ({ id: 'c1', revision: 1, adapterType, endpoint, modelId: 'llama3', apiKey: null, ...over });

describe('Ollama adapter against a MOCK server', () => {
  it('reports available only after a real /api/tags answer that lists the model', async () => {
    const m = await mock((req, res) => json(res, 200, { models: [{ name: 'llama3:latest' }, { name: 'qwen2.5:7b', model: 'qwen2.5:7b' }] }));
    const s = await new ConnectionTester().test(target('ollama', m.url));
    expect(s.state).toBe('available');
    expect(s.models).toEqual(['llama3:latest', 'qwen2.5:7b']);
    expect(s.checkedVia).toBe('list');
    expect(s.httpStatus).toBe(200);
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /api/tags']);
    expect(m.seen[0]!.auth).toBeUndefined();
  });
  it('reports "model not found" and never asks the server to pull or load anything', async () => {
    const m = await mock((req, res) => json(res, 200, { models: [{ name: 'other:latest' }] }));
    const s = await new ConnectionTester().test(target('ollama', m.url, { modelId: 'llama3' }));
    expect(s.state).toBe('model_missing');
    expect(s.detail).toMatch(/never fetches/);
    expect(m.seen.every((x) => x.method === 'GET' && x.url === '/api/tags')).toBe(true);
  });
  it('is "not configured" (but shows the server\'s models) when no model is chosen', async () => {
    const m = await mock((req, res) => json(res, 200, { models: [{ name: 'a:1' }] }));
    const s = await new ConnectionTester().test(target('ollama', m.url, { modelId: '' }));
    expect(s.state).toBe('unconfigured');
    expect(s.models).toEqual(['a:1']);
  });
  it('is unreachable, with a typed code, when nothing listens', async () => {
    const m = await mock((req, res) => json(res, 200, {}));
    const url = m.url;
    await m.close();
    const s = await new ConnectionTester().test(target('ollama', url));
    expect(s.state).toBe('unreachable');
    expect(s.errorCode).toBe('PROVIDER_UNAVAILABLE');
    expect(s.detail).toMatch(/Nothing is listening/);
    expect(s.detail).toMatch(/runtime/);
  });
  it('does not call a wrong kind of server available', async () => {
    const m = await mock((req, res) => json(res, 200, { hello: 'world' }));
    const s = await new ConnectionTester().test(target('ollama', m.url));
    expect(s.state).toBe('error');
    expect(s.detail).toMatch(/not like an Ollama server/);
    const html = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>hi</html>'); });
    expect((await new ConnectionTester().test(target('ollama', html.url, { id: 'c2' }))).state).toBe('error');
  });
  it('matches "name" with the implicit :latest tag', () => {
    expect(ollamaModelMatches(['llama3:latest'], 'llama3')).toBe(true);
    expect(ollamaModelMatches(['llama3:8b'], 'llama3')).toBe(false);
    expect(ollamaModelMatches(['llama3:8b'], 'llama3:8b')).toBe(true);
    expect(ollamaModelMatches(['llama3:latest'], '')).toBe(false);
  });
});

describe('OpenAI-compatible adapter against a MOCK server', () => {
  it('sends the key as a Bearer header and reports available when the model is listed', async () => {
    const key = fakeKey();
    const m = await mock((req, res, s) => (s.auth === `Bearer ${key}` ? json(res, 200, { object: 'list', data: [{ id: 'gpt-x' }, { id: 'local-model' }] }) : json(res, 401, { error: { message: 'no' } })));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { modelId: 'local-model', apiKey: key }));
    expect(s.state).toBe('available');
    expect(m.seen[0]).toMatchObject({ method: 'GET', url: '/v1/models', auth: `Bearer ${key}` });
    expect(JSON.stringify(s)).not.toContain(key);
  });
  it('maps 401 to "sign-in failed" and redacts a key the server echoes back', async () => {
    const key = fakeKey();
    const m = await mock((req, res) => json(res, 401, { error: { message: `Incorrect API key provided: ${key}. Find your key at the dashboard.` } }));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { apiKey: key }));
    expect(s.state).toBe('auth_failed');
    expect(s.errorCode).toBe('AUTH');
    expect(s.httpStatus).toBe(401);
    expect(JSON.stringify(s)).not.toContain(key);
    expect(JSON.stringify(s)).not.toContain('A1b2C3d4E5f6');
    expect(s.detail).toMatch(/rejected the API key/);
  });
  it('says a key is needed when none was sent', async () => {
    const m = await mock((req, res) => json(res, 401, {}));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1'));
    expect(s.state).toBe('auth_failed');
    expect(s.detail).toMatch(/requires an API key/);
  });
  it('maps 429 to an error with RATE_LIMIT and 5xx to an error', async () => {
    const limited = await mock((req, res) => json(res, 429, { error: 'slow down' }));
    const a = await new ConnectionTester().test(target('openai-compatible', limited.url + '/v1'));
    expect(a).toMatchObject({ state: 'error', errorCode: 'RATE_LIMIT', httpStatus: 429 });
    const broken = await mock((req, res) => json(res, 503, { error: 'busy' }));
    const b = await new ConnectionTester().test(target('openai-compatible', broken.url + '/v1', { id: 'c2' }));
    expect(b).toMatchObject({ state: 'error', httpStatus: 503 });
  });
  it('reports "model not found" when the list does not contain the model', async () => {
    const m = await mock((req, res) => json(res, 200, { data: [{ id: 'a' }, { id: 'b' }] }));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { modelId: 'zzz' }));
    expect(s.state).toBe('model_missing');
    expect(s.models).toEqual(['a', 'b']);
  });
  it('falls back to ONE minimal request when the server has no model list', async () => {
    const m = await mock((req, res) => (req.method === 'GET' ? json(res, 404, { error: 'nope' }) : json(res, 200, { choices: [{ message: { content: 'x' } }] })));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { modelId: 'm1' }));
    expect(s.state).toBe('available');
    expect(s.checkedVia).toBe('minimal-request');
    const post = m.seen.filter((x) => x.method === 'POST');
    expect(post).toHaveLength(1);
    expect(post[0]!.url).toBe('/v1/chat/completions');
    const body = JSON.parse(post[0]!.body);
    expect(body).toMatchObject({ model: 'm1', max_tokens: 1, stream: false });
    expect(JSON.stringify(body)).not.toMatch(/manuscript|chapter/i);
  });
  it('maps a model-not-found answer of the minimal request, and asks for a model name when there is none', async () => {
    const m = await mock((req, res) => (req.method === 'GET' ? json(res, 404, {}) : json(res, 404, { error: { code: 'model_not_found', message: 'The model m1 does not exist' } })));
    expect((await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { modelId: 'm1' }))).state).toBe('model_missing');
    const none = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1', { id: 'c2', modelId: '' }));
    expect(none.state).toBe('unconfigured');
    expect(none.detail).toMatch(/does not list its models/);
    expect(m.seen.filter((x) => x.method === 'POST')).toHaveLength(1);
  });
  it('does not call an unexpected answer available', async () => {
    const m = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>login</html>'); });
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1'));
    expect(s.state).toBe('error');
    expect(s.detail).toMatch(/not like an OpenAI-compatible server/);
  });
  it('ignores an answer that is too large', async () => {
    const m = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[' + '{"id":"x"},'.repeat(400_000) + '{"id":"y"}]}'); });
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1'));
    expect(s.state).toBe('error');
    expect(s.detail).toMatch(/larger than Nocturne reads/);
  });
  it('never follows a redirect to another origin, and never sends the key there', async () => {
    const other = await mock((req, res) => json(res, 200, { data: [{ id: 'llama3' }] }));
    const first = await mock((req, res) => { res.writeHead(302, { Location: `${other.url}/v1/models` }); res.end(); });
    const key = fakeKey();
    const s = await new ConnectionTester().test(target('openai-compatible', first.url + '/v1', { apiKey: key }));
    expect(s.state).toBe('error');
    expect(s.detail).toMatch(/redirected/);
    expect(s.detail).toMatch(/does not follow redirects/);
    expect(other.seen).toHaveLength(0);
    expect(JSON.stringify(s)).not.toContain(key);
  });
  it('times out and reports the server unreachable', async () => {
    const m = await mock(() => { /* never answers */ });
    const started = Date.now();
    const s = await new ConnectionTester({ timeoutMs: 150 }).test(target('openai-compatible', m.url + '/v1'));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(s).toMatchObject({ state: 'unreachable', errorCode: 'TIMEOUT' });
  });
});

describe('ConnectionTester lifecycle (MOCK server)', () => {
  it('cancels a running test and goes back to "not tested"', async () => {
    const m = await mock(() => { /* never answers */ });
    const t = new ConnectionTester({ timeoutMs: 10_000 });
    const tg = target('openai-compatible', m.url + '/v1');
    const run = t.test(tg);
    await new Promise((r) => setTimeout(r, 100));
    expect(m.seen).toHaveLength(1);
    expect(t.isTesting('c1')).toBe(true);
    expect(t.status(tg).state).toBe('testing');
    t.cancel(tg);
    const s = await run;
    expect(s).toMatchObject({ state: 'untested', errorCode: 'CANCELLED' });
    expect(t.isTesting('c1')).toBe(false);
    expect(t.status(tg).state).toBe('untested');
  });
  it('drops the result of a test whose connection was edited meanwhile', async () => {
    let release: (() => void) | undefined;
    const m = await mock((req, res) => { release = () => json(res, 200, { data: [{ id: 'llama3' }] }); });
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    const run = t.test(tg);
    await new Promise((r) => setTimeout(r, 100));
    t.invalidate('c1');
    release?.();
    const s = await run;
    expect(s.state).toBe('untested');
    expect(t.status({ ...tg, revision: 1 }).state).toBe('untested');
  });
  it('treats a result for an older revision as stale', async () => {
    const m = await mock((req, res) => json(res, 200, { data: [{ id: 'llama3' }] }));
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    expect((await t.test(tg)).state).toBe('available');
    expect(t.status(tg).state).toBe('available');
    expect(t.status({ ...tg, revision: 2 }).state).toBe('untested');
    expect(t.status({ ...tg, revision: 2, modelId: '' }).state).toBe('unconfigured');
  });
  it('refuses a second test of the same connection and bounds concurrent tests', async () => {
    const m = await mock(() => { /* never answers */ });
    const t = new ConnectionTester({ timeoutMs: 5_000, maxConcurrent: 2 });
    const a = t.test(target('openai-compatible', m.url + '/v1', { id: 'a' }));
    const b = t.test(target('openai-compatible', m.url + '/v1', { id: 'b' }));
    await new Promise((r) => setTimeout(r, 50));
    await expect(t.test(target('openai-compatible', m.url + '/v1', { id: 'a' }))).rejects.toMatchObject({ code: 'CONFLICT', details: { kind: 'already_testing' } });
    await expect(t.test(target('openai-compatible', m.url + '/v1', { id: 'c' }))).rejects.toMatchObject({ code: 'CONFLICT', details: { kind: 'too_many_tests' } });
    t.cancel({ id: 'a', revision: 1, modelId: 'x' });
    t.cancel({ id: 'b', revision: 1, modelId: 'x' });
    await Promise.all([a, b]);
  });
  it('records a failure that happened before any request (no network call)', () => {
    const t = new ConnectionTester();
    const s = t.report({ id: 'x', revision: 3, modelId: 'm' }, 'error', `The key ${fakeKey()} cannot be read`, 'STORAGE', [fakeKey()]);
    expect(s).toMatchObject({ state: 'error', errorCode: 'STORAGE', connectionRevision: 3 });
    expect(s.detail).not.toContain(fakeKey());
    expect(new AppError('STORAGE', 'x').code).toBe('STORAGE');
  });
});
