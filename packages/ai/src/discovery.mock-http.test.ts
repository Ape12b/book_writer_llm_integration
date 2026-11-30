// MOCK HTTP SERVERS. The response shapes imitate what the official documentation describes (checked 2026-11-25, see
// docs/TECH_DECISIONS.md "Model discovery") and what a real LM Studio answered to read-only GETs. These tests prove how Nocturne
// reads those shapes and handles failures. They are NOT verification against a real LM Studio, Ollama or OpenAI service.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@nocturne/domain';
import { discoverModels, type DiscoveryTarget } from './discovery';

interface Seen { method: string; url: string; auth: string | undefined }
const servers: Server[] = [];
async function mock(handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void): Promise<{ origin: string; seen: Seen[]; paths: () => string[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization };
    seen.push(s);
    handler(req, res, s);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, paths: () => seen.map((x) => `${x.method} ${x.url}`) };
}
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
});
const json = (res: ServerResponse, status: number, body: unknown): void => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const fakeKey = (): string => ['sk', 'disc', 'Zy9x8w7v6u5t4s3r2q1p0o9n8m7l'].join('-');
const lmTarget = (origin: string, over: Partial<DiscoveryTarget> = {}): DiscoveryTarget =>
  ({ adapterType: 'openai-compatible', endpoint: `${origin}/v1`, apiKey: null, presetId: 'lm-studio', ...over });

// --- shapes -------------------------------------------------------------------------------------------------------------
const OPENAI_LIST = { object: 'list', data: [{ id: 'chat-a', object: 'model' }, { id: 'chat-b', object: 'model' }, { id: 'embed-a', object: 'model' }, { id: 'mystery', object: 'model' }] };
const LM_V1 = {
  models: [
    { type: 'llm', publisher: 'p', key: 'chat-a', display_name: 'A', loaded_instances: [{ id: 'chat-a', config: { context_length: 4096 } }], max_context_length: 8192, format: 'gguf' },
    { type: 'llm', publisher: 'p', key: 'chat-b', display_name: 'B', loaded_instances: [], max_context_length: 8192, format: 'gguf' },
    { type: 'embedding', publisher: 'p', key: 'embed-a', display_name: 'E', loaded_instances: [], max_context_length: 2048, format: 'gguf' }
    // "mystery" is in /v1/models but not in this report
  ]
};
const LM_V0 = {
  object: 'list',
  data: [
    { id: 'chat-a', object: 'model', type: 'vlm', state: 'loaded' },
    { id: 'chat-b', object: 'model', type: 'llm', state: 'not-loaded' },
    { id: 'embed-a', object: 'model', type: 'embeddings', state: 'something-new' }
  ]
};

describe('LM Studio (preset lm-studio) against a MOCK server', () => {
  it('reads loaded, not loaded and unknown from REST v1 and reports explicit kinds only', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : req.url === '/api/v1/models' ? json(res, 200, LM_V1) : json(res, 404, {})));
    const r = await discoverModels(lmTarget(m.origin));
    expect(r.error).toBeNull();
    expect(r).toMatchObject({ reachable: true, loadedStateSource: '/api/v1/models', destination: 'loopback' });
    expect(r.models).toEqual([
      { id: 'chat-a', loaded: true, kindHint: 'llm' },
      { id: 'chat-b', loaded: false, kindHint: 'llm' },
      { id: 'embed-a', loaded: false, kindHint: 'embedding' },
      { id: 'mystery', loaded: 'unknown' } // not in the runtime's report: unknown, NOT false, and no kind guessed
    ]);
    expect(r.loadedStateNote).toMatch(/unknown/);
    expect(m.paths()).toEqual(['GET /v1/models', 'GET /api/v1/models']);
    expect(new Date(r.checkedAt).toString()).not.toBe('Invalid Date');
  });
  it('treats a model whose loaded_instances field is missing as unknown (never as not loaded)', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, { data: [{ id: 'x' }] }) : json(res, 200, { models: [{ type: 'llm', key: 'x' }] })));
    const r = await discoverModels(lmTarget(m.origin));
    expect(r.models).toEqual([{ id: 'x', loaded: 'unknown', kindHint: 'llm' }]);
  });
  it('matches a loaded instance identifier that differs from the model key', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, { data: [{ id: 'my-instance' }] })
      : json(res, 200, { models: [{ type: 'llm', key: 'the/key', loaded_instances: [{ id: 'my-instance' }] }] })));
    expect((await discoverModels(lmTarget(m.origin))).models).toEqual([{ id: 'my-instance', loaded: true, kindHint: 'llm' }]);
  });
  it('falls back to the legacy /api/v0/models (state field) when REST v1 does not exist', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : req.url === '/api/v0/models' ? json(res, 200, LM_V0) : json(res, 404, {})));
    const r = await discoverModels(lmTarget(m.origin));
    expect(r.loadedStateSource).toBe('/api/v0/models');
    expect(r.models).toEqual([
      { id: 'chat-a', loaded: true, kindHint: 'vlm' },
      { id: 'chat-b', loaded: false, kindHint: 'llm' },
      { id: 'embed-a', loaded: 'unknown', kindHint: 'embedding' }, // an unrecognized state value is unknown
      { id: 'mystery', loaded: 'unknown' }
    ]);
    expect(m.paths()).toEqual(['GET /v1/models', 'GET /api/v1/models', 'GET /api/v0/models']);
  });
  it('keeps the list and marks everything unknown when no loaded-state endpoint answers', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : json(res, 404, { error: 'nope' })));
    const r = await discoverModels(lmTarget(m.origin));
    expect(r.error).toBeNull();
    expect(r.loadedStateSource).toBe('none');
    expect(r.models.map((x) => x.loaded)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
    expect(r.models.every((x) => x.kindHint === undefined)).toBe(true);
    expect(r.loadedStateNote).toMatch(/unknown/);
  });
  it('does not retry the legacy endpoint after an authentication failure and leaves the state unknown', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : json(res, 401, { error: 'token required' })));
    const r = await discoverModels(lmTarget(m.origin));
    expect(r.models.every((x) => x.loaded === 'unknown')).toBe(true);
    expect(r.loadedStateSource).toBe('none');
    expect(m.paths()).toEqual(['GET /v1/models', 'GET /api/v1/models']);
  });
  it('sends the Bearer token to the same address only and never loads, posts or probes other paths', async () => {
    const key = fakeKey();
    const m = await mock((req, res, s) => (s.auth === `Bearer ${key}` ? (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : json(res, 200, LM_V1)) : json(res, 401, {})));
    const r = await discoverModels(lmTarget(m.origin, { apiKey: key }));
    expect(r.error).toBeNull();
    expect(m.seen.every((s) => s.method === 'GET')).toBe(true);
    expect(m.paths()).toEqual(['GET /v1/models', 'GET /api/v1/models']);
  });
});

describe('Ollama against a MOCK server', () => {
  const tags = { models: [{ name: 'llama-x:latest', model: 'llama-x:latest' }, { name: 'embed-y:latest' }, { name: 'tagged:7b' }] };
  const ollama = (origin: string, over: Partial<DiscoveryTarget> = {}): DiscoveryTarget => ({ adapterType: 'ollama', endpoint: origin, apiKey: null, ...over });
  it('marks models in /api/ps as loaded and the other installed models as not loaded', async () => {
    const m = await mock((req, res) => (req.url === '/api/tags' ? json(res, 200, tags) : req.url === '/api/ps' ? json(res, 200, { models: [{ name: 'tagged:7b', model: 'tagged:7b' }, { name: 'llama-x', model: 'llama-x' }] }) : json(res, 404, {})));
    const r = await discoverModels(ollama(m.origin));
    expect(r.loadedStateSource).toBe('/api/ps');
    expect(r.models).toEqual([{ id: 'llama-x:latest', loaded: true }, { id: 'embed-y:latest', loaded: false }, { id: 'tagged:7b', loaded: true }]);
    expect(r.models.every((x) => x.kindHint === undefined)).toBe(true); // /api/tags states no kind
    expect(m.paths()).toEqual(['GET /api/tags', 'GET /api/ps']);
  });
  it('an empty running list means nothing is loaded (explicit report), not unknown', async () => {
    const m = await mock((req, res) => (req.url === '/api/tags' ? json(res, 200, tags) : json(res, 200, { models: [] })));
    expect((await discoverModels(ollama(m.origin))).models.map((x) => x.loaded)).toEqual([false, false, false]);
  });
  it('is unknown when /api/ps is missing (older Ollama) or malformed', async () => {
    for (const ps of [(res: ServerResponse) => json(res, 404, {}), (res: ServerResponse) => json(res, 200, { running: [] }), (res: ServerResponse) => { res.writeHead(200); res.end('<html>'); }]) {
      const m = await mock((req, res) => (req.url === '/api/tags' ? json(res, 200, tags) : ps(res)));
      const r = await discoverModels(ollama(m.origin));
      expect(r.error).toBeNull();
      expect(r.models.map((x) => x.loaded)).toEqual(['unknown', 'unknown', 'unknown']);
      expect(r.loadedStateSource).toBe('none');
      expect(r.loadedStateNote).toMatch(/unknown/);
    }
  });
  it('reports an OpenAI-shaped answer as bad_response', async () => {
    const m = await mock((req, res) => json(res, 200, OPENAI_LIST));
    expect((await discoverModels(ollama(m.origin))).error).toMatchObject({ kind: 'bad_response' });
  });
});

describe('OpenAI and custom OpenAI-compatible servers against a MOCK server (no real request leaves this computer)', () => {
  it('lists models with Bearer auth and reports every loaded state as unknown with source none', async () => {
    const key = fakeKey();
    const m = await mock((req, res, s) => (s.auth === `Bearer ${key}` && req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : json(res, 401, { error: { message: 'no' } })));
    for (const presetId of ['openai', 'custom', undefined] as const) {
      const r = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${m.origin}/v1`, apiKey: key, presetId });
      expect(r).toMatchObject({ reachable: true, loadedStateSource: 'none', error: null });
      expect(r.models.map((x) => x.id)).toEqual(['chat-a', 'chat-b', 'embed-a', 'mystery']);
      expect(r.models.every((x) => x.loaded === 'unknown' && x.kindHint === undefined)).toBe(true);
      expect(r.loadedStateNote).toMatch(/does not say which models are loaded/);
    }
    expect(m.seen.every((s) => s.url === '/v1/models' && s.method === 'GET')).toBe(true); // no loaded-state probing for other providers
  });
  it('never infers a kind from a name that looks like an embedding model', async () => {
    const m = await mock((req, res) => json(res, 200, { data: [{ id: 'text-embedding-3-small' }, { id: 'whisper-1' }] }));
    const r = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${m.origin}/v1`, apiKey: null, presetId: 'openai' });
    expect(r.models).toEqual([{ id: 'text-embedding-3-small', loaded: 'unknown' }, { id: 'whisper-1', loaded: 'unknown' }]);
  });
  it('de-duplicates ids and caps the list at 200 with a truncation flag', async () => {
    const data = [{ id: 'dup' }, { id: 'dup' }, ...Array.from({ length: 300 }, (_, i) => ({ id: `m${i}` }))];
    const m = await mock((req, res) => json(res, 200, { data }));
    const r = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${m.origin}/v1`, apiKey: null });
    expect(r.models).toHaveLength(200);
    expect(r.modelsTruncated).toBe(true);
    expect(r.models.filter((x) => x.id === 'dup')).toHaveLength(1);
  });
  it('an empty list is a success with no models (not an error)', async () => {
    const m = await mock((req, res) => json(res, 200, { object: 'list', data: [] }));
    const r = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${m.origin}/v1`, apiKey: null });
    expect(r).toMatchObject({ reachable: true, error: null, models: [] });
  });
});

describe('typed errors', () => {
  const plain = (origin: string, over: Partial<DiscoveryTarget> = {}): DiscoveryTarget => ({ adapterType: 'openai-compatible', endpoint: `${origin}/v1`, apiKey: null, ...over });
  const kindFor = async (status: number): Promise<{ kind: string; reachable: boolean }> => {
    const m = await mock((req, res) => json(res, status, { error: { message: 'x' } }));
    const r = await discoverModels(plain(m.origin));
    return { kind: r.error!.kind, reachable: r.reachable };
  };
  it('maps HTTP statuses', async () => {
    expect(await kindFor(401)).toEqual({ kind: 'auth_failed', reachable: true });
    expect(await kindFor(403)).toEqual({ kind: 'auth_failed', reachable: true });
    expect(await kindFor(404)).toEqual({ kind: 'not_found', reachable: true });
    expect(await kindFor(405)).toEqual({ kind: 'unsupported', reachable: true });
    expect(await kindFor(501)).toEqual({ kind: 'unsupported', reachable: true });
    expect(await kindFor(429)).toEqual({ kind: 'rate_limited', reachable: true });
    expect(await kindFor(500)).toEqual({ kind: 'bad_response', reachable: true });
  });
  it('reports a closed port as unreachable', async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const r = await discoverModels(plain(`http://127.0.0.1:${port}`));
    expect(r).toMatchObject({ reachable: false, models: [], error: { kind: 'unreachable' } });
  });
  it('times out against a silent server', async () => {
    const m = await mock(() => { /* never answers */ });
    const started = Date.now();
    const r = await discoverModels(plain(m.origin), { timeoutMs: 300 });
    expect(r.error).toMatchObject({ kind: 'timeout' });
    expect(r.reachable).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
  });
  it('applies one overall deadline across the list and the loaded-state request', async () => {
    const m = await mock((req, res) => { if (req.url === '/v1/models') json(res, 200, OPENAI_LIST); /* the loaded-state request never answers */ });
    const started = Date.now();
    const r = await discoverModels(lmTarget(m.origin), { timeoutMs: 600 });
    expect(r.error).toBeNull(); // the list was read
    expect(r.models.every((x) => x.loaded === 'unknown')).toBe(true);
    expect(r.loadedStateNote).toMatch(/unknown/);
    expect(Date.now() - started).toBeLessThan(3000);
  });
  it('can be cancelled while waiting, and an already-cancelled signal makes no request', async () => {
    const m = await mock(() => { /* never answers */ });
    const ctrl = new AbortController();
    const running = discoverModels(plain(m.origin), { signal: ctrl.signal, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 100));
    ctrl.abort();
    const r = await running;
    expect(r.error).toMatchObject({ kind: 'cancelled' });
    expect(r.reachable).toBe(false);
    const done = new AbortController();
    done.abort();
    const before = m.seen.length;
    expect((await discoverModels(plain(m.origin), { signal: done.signal })).error).toMatchObject({ kind: 'cancelled' });
    expect(m.seen.length).toBe(before);
  });
  it('can be cancelled during the loaded-state request', async () => {
    const m = await mock((req, res) => { if (req.url === '/v1/models') json(res, 200, OPENAI_LIST); });
    const ctrl = new AbortController();
    const running = discoverModels(lmTarget(m.origin), { signal: ctrl.signal, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 150));
    ctrl.abort();
    expect((await running).error).toMatchObject({ kind: 'cancelled' });
  });
  it('refuses to follow a redirect, so the key cannot follow it either', async () => {
    const key = fakeKey();
    const other = await mock((req, res) => json(res, 200, OPENAI_LIST));
    const m = await mock((req, res) => { res.writeHead(302, { Location: `${other.origin}/v1/models` }); res.end(); });
    const r = await discoverModels(plain(m.origin, { apiKey: key }));
    expect(r.error).toMatchObject({ kind: 'bad_response' });
    expect(r.error!.message).toMatch(/redirect/i);
    expect(other.seen).toEqual([]);
    expect(JSON.stringify(r)).not.toContain(key);
  });
  it('reports malformed JSON, wrong shapes and an empty body as bad_response', async () => {
    const bodies: (string | object)[] = ['{"data": [', '<html>login</html>', '', '42', { data: 'nope' }, { data: [{ name: 'no id' }] }, { models: [] }];
    for (const b of bodies) {
      const m = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(typeof b === 'string' ? b : JSON.stringify(b)); });
      const r = await discoverModels(plain(m.origin));
      expect(r.error, JSON.stringify(b)).toMatchObject({ kind: 'bad_response' });
      expect(r.models).toEqual([]);
    }
  });
  it('ignores an answer larger than 2 MB', async () => {
    const big = JSON.stringify({ data: [{ id: 'x'.repeat(3 * 1024 * 1024) }] });
    const m = await mock((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(big); });
    const r = await discoverModels(plain(m.origin));
    expect(r.error).toMatchObject({ kind: 'bad_response' });
    expect(r.error!.message).toMatch(/larger than/);
    expect(r.models).toEqual([]);
  });
});

describe('validation and redaction', () => {
  it('throws before any request when the address is unusable or a key would travel over plain http beyond this computer', async () => {
    const m = await mock((req, res) => json(res, 200, OPENAI_LIST));
    const bad: DiscoveryTarget[] = [
      { adapterType: 'openai-compatible', endpoint: 'ftp://127.0.0.1/v1', apiKey: null },
      { adapterType: 'openai-compatible', endpoint: 'http://api.example.com/v1', apiKey: null }, // plain http to the internet
      { adapterType: 'openai-compatible', endpoint: 'http://192.168.1.20:8080/v1', apiKey: fakeKey() }, // key over plain http to the LAN
      { adapterType: 'ollama', endpoint: `${m.origin}/api`, apiKey: null }
    ];
    for (const t of bad) {
      await expect(discoverModels(t)).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(discoverModels(t)).rejects.toBeInstanceOf(AppError);
    }
    expect(m.seen).toEqual([]);
    // The same address without a key is allowed (a LAN server without authentication), but this test does not contact one.
  });
  it('never puts the key into any field of the result, even when the server echoes it', async () => {
    const key = fakeKey();
    const echo = await mock((req, res) => json(res, 401, { error: { message: `Incorrect API key provided: ${key}. Authorization: Bearer ${key}` } }));
    const r1 = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${echo.origin}/v1`, apiKey: key });
    expect(r1.error).toMatchObject({ kind: 'auth_failed' });
    expect(JSON.stringify(r1)).not.toContain(key);
    expect(JSON.stringify(r1)).not.toContain('Zy9x8w7v6u5t');
    const named = await mock((req, res) => json(res, 200, { data: [{ id: `model-${key}` }, { id: 'ok-model' }] }));
    const r2 = await discoverModels({ adapterType: 'openai-compatible', endpoint: `${named.origin}/v1`, apiKey: key });
    expect(JSON.stringify(r2)).not.toContain(key);
    expect(r2.models.map((x) => x.id)).toContain('ok-model');
    const lmErr = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, OPENAI_LIST) : json(res, 500, { error: `bad token ${key}` })));
    const r3 = await discoverModels(lmTarget(lmErr.origin, { apiKey: key }));
    expect(r3.loadedStateNote).toBeTruthy();
    expect(JSON.stringify(r3)).not.toContain(key);
  });
});
