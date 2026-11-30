// MOCK HTTP SERVERS. Each preset's adapter shape is checked against a small local server that imitates what that provider's
// documentation describes (paths, Bearer authentication, model list and chat/embedding answers). These tests prove the registry
// definitions drive the existing adapters correctly. They are NOT verification against LM Studio, Ollama or OpenAI;
// see docs/VALIDATION_LOG.md for live results.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkEndpoint } from '@nocturne/domain';
import { ConnectionTester, type TestTarget } from '../index';
import {
  PROVIDERS, PROVIDER_IDS, applyPresetPlan, getProvider, planPresetFill, presetNeedsKey, validateProviderDefinitions, type PresetFormState, type ProviderDefinition
} from './registry';

interface Seen { method: string; url: string; auth: string | undefined }
const servers: Server[] = [];
async function mock(handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void): Promise<{ origin: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization };
      seen.push(s);
      handler(req, res, s);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); });
});
const json = (res: ServerResponse, status: number, body: unknown): void => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const fakeKey = (): string => ['sk', 'test', 'Zy9x8w7v6u5t4s3r2q1p0o9n8m7l'].join('-');
/** The preset's own path prefix on a mock origin, so the test follows whatever the registry says. */
const pathOf = (def: ProviderDefinition): string => new URL(def.defaultEndpoint!).pathname.replace(/\/$/, '');
const targetFor = (def: ProviderDefinition, origin: string, over: Partial<TestTarget> = {}): TestTarget =>
  ({ id: `c-${def.id}`, revision: 1, adapterType: def.adapterType, endpoint: origin + pathOf(def), modelId: 'mock-model', apiKey: null, ...over });

describe('provider registry definitions', () => {
  it('contains exactly LM Studio, Ollama, OpenAI and Custom', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(['lm-studio', 'ollama', 'openai', 'custom']);
    expect([...PROVIDER_IDS]).toEqual(PROVIDERS.map((p) => p.id));
  });
  it('encodes the verified defaults (adapter, address, authentication)', () => {
    expect(getProvider('lm-studio')).toMatchObject({ adapterType: 'openai-compatible', defaultEndpoint: 'http://127.0.0.1:1234/v1', auth: 'optional' });
    expect(getProvider('ollama')).toMatchObject({ adapterType: 'ollama', defaultEndpoint: 'http://127.0.0.1:11434', auth: 'none' });
    expect(getProvider('openai')).toMatchObject({ adapterType: 'openai-compatible', defaultEndpoint: 'https://api.openai.com/v1', auth: 'required' });
    expect(getProvider('openai').requiredFields).toContain('apiKey');
    expect(getProvider('custom')).toMatchObject({ defaultEndpoint: null, defaultName: null });
  });
  it('is internally consistent and every default address passes the app\'s endpoint validation', () => {
    expect(validateProviderDefinitions()).toEqual([]);
    expect(checkEndpoint('openai-compatible', 'https://api.openai.com/v1')).toMatchObject({ ok: true, destination: 'online', secure: true });
    expect(checkEndpoint('openai-compatible', 'http://127.0.0.1:1234/v1')).toMatchObject({ ok: true, destination: 'loopback' });
  });
  it('rejects a definition that is inconsistent', () => {
    const bad: ProviderDefinition = { ...getProvider('openai'), requiredFields: ['name', 'endpoint'] };
    expect(validateProviderDefinitions([bad]).join()).toMatch(/key required/);
    expect(validateProviderDefinitions([{ ...getProvider('openai'), defaultEndpoint: 'http://api.openai.com/v1' }]).join()).toMatch(/rejected/);
  });
  it('lists no model IDs anywhere (models come from discovery or manual entry)', () => {
    expect(JSON.stringify(PROVIDERS)).not.toMatch(/gpt-|llama\d|gemma|qwen|mistral/i);
  });
});

describe('preset fill planning', () => {
  const empty: PresetFormState = { name: '', adapterType: 'ollama', adapterPopulated: false, endpoint: '' };
  it('fills every empty field without asking', () => {
    const plan = planPresetFill(getProvider('lm-studio'), empty);
    expect(plan.replaces).toEqual([]);
    expect(plan.fills.map((c) => c.field).sort()).toEqual(['adapterType', 'endpoint', 'name']);
    expect(applyPresetPlan({ name: '', adapterType: 'ollama' as const, endpoint: '' }, plan, false)).toEqual({ name: 'LM Studio', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:1234/v1' });
  });
  it('asks before replacing populated fields and keeps them when not confirmed', () => {
    const form: PresetFormState = { name: 'My server', adapterType: 'openai-compatible', adapterPopulated: true, endpoint: 'http://192.168.1.5:9000/v1' };
    const plan = planPresetFill(getProvider('ollama'), form);
    expect(plan.fills).toEqual([]);
    expect(plan.replaces.map((c) => [c.field, c.from, c.to])).toEqual([
      ['name', 'My server', 'Ollama'], ['adapterType', 'openai-compatible', 'ollama'], ['endpoint', 'http://192.168.1.5:9000/v1', 'http://127.0.0.1:11434']
    ]);
    const base = { name: form.name, adapterType: form.adapterType, endpoint: form.endpoint };
    expect(applyPresetPlan(base, plan, false)).toEqual(base);
    expect(applyPresetPlan(base, plan, true)).toEqual({ name: 'Ollama', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434' });
  });
  it('mixes: fills the empty field silently, lists only the populated one that differs', () => {
    const plan = planPresetFill(getProvider('openai'), { name: '', adapterType: 'ollama', adapterPopulated: false, endpoint: 'http://127.0.0.1:1234/v1' });
    expect(plan.fills.map((c) => c.field).sort()).toEqual(['adapterType', 'name']);
    expect(plan.replaces.map((c) => c.field)).toEqual(['endpoint']);
  });
  it('Custom changes nothing', () => {
    const plan = planPresetFill(getProvider('custom'), { name: '', adapterType: 'ollama', adapterPopulated: false, endpoint: '' });
    expect(plan).toEqual({ fills: [], replaces: [], same: [] });
  });
  it('knows when the key requirement is unmet', () => {
    const openai = getProvider('openai');
    expect(presetNeedsKey(openai, 'https://api.openai.com/v1/', false)).toBe(true);
    expect(presetNeedsKey(openai, 'https://api.openai.com/v1', true)).toBe(false);
    expect(presetNeedsKey(openai, 'https://my-proxy.example.com/v1', false)).toBe(false); // edited away from the preset
    expect(presetNeedsKey(getProvider('lm-studio'), 'http://127.0.0.1:1234/v1', false)).toBe(false);
    expect(presetNeedsKey(getProvider('ollama'), 'http://127.0.0.1:11434', false)).toBe(false);
  });

  // Exhaustive over a small grid (no property-testing library in this repository): declining confirmation never changes a populated field.
  it('declining confirmation never changes a populated field; confirming applies the preset value', () => {
    const texts = ['', '   ', 'http://127.0.0.1:1234/v1', 'http://192.168.1.5:9000/v1', 'My server'];
    let cases = 0;
    for (const id of PROVIDER_IDS) for (const name of texts) for (const endpoint of texts) for (const adapterType of ['ollama', 'openai-compatible'] as const) for (const adapterPopulated of [false, true]) {
      const form = { name, adapterType, endpoint };
      const def = getProvider(id);
      const plan = planPresetFill(def, { ...form, adapterPopulated });
      const out = applyPresetPlan(form, plan, false);
      if (name.trim() !== '') expect(out.name).toBe(name);
      if (endpoint.trim() !== '') expect(out.endpoint).toBe(endpoint);
      if (adapterPopulated) expect(out.adapterType).toBe(adapterType);
      const confirmed = applyPresetPlan(form, plan, true);
      if (def.defaultEndpoint !== null) expect(confirmed.endpoint).toBe(def.defaultEndpoint);
      if (def.defaultName !== null) expect(confirmed.name).toBe(def.defaultName);
      if (def.id !== 'custom') expect(confirmed.adapterType).toBe(def.adapterType);
      cases++;
    }
    expect(cases).toBe(4 * 5 * 5 * 2 * 2);
  });
});
describe('LM Studio preset shape against a MOCK server', () => {
  const def = getProvider('lm-studio');
  it('lists models with GET <prefix>/models (OpenAI shape) and sends no key when none is set', async () => {
    const m = await mock((req, res) => (req.url === '/v1/models' ? json(res, 200, { object: 'list', data: [{ id: 'mock-model', object: 'model' }, { id: 'mock-embed' }] }) : json(res, 404, {})));
    const s = await new ConnectionTester().test(targetFor(def, m.origin));
    expect(s.state).toBe('available');
    expect(s.models).toEqual(['mock-model', 'mock-embed']);
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /v1/models']);
    expect(m.seen[0]!.auth).toBeUndefined();
  });
  it('sends a Bearer token when the user enabled LM Studio authentication, and reports a wrong one as auth failure', async () => {
    const key = fakeKey();
    const m = await mock((req, res, s) => (s.auth === `Bearer ${key}` ? json(res, 200, { data: [{ id: 'mock-model' }] }) : json(res, 401, { error: { message: 'bad token' } })));
    expect((await new ConnectionTester().test(targetFor(def, m.origin, { apiKey: key }))).state).toBe('available');
    const bad = await new ConnectionTester().test(targetFor(def, m.origin, { apiKey: 'wrong-token-value-1234' }));
    expect(bad.state).toBe('auth_failed');
  });
  it('tests generation and embeddings with POST <prefix>/chat/completions and /embeddings', async () => {
    const m = await mock((req, res) => {
      if (req.url === '/v1/chat/completions') return json(res, 200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      if (req.url === '/v1/embeddings') return json(res, 200, { data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }, { index: 1, embedding: [0.3, 0.2, 0.1] }] });
      return json(res, 200, { data: [{ id: 'mock-model' }] });
    });
    const t = new ConnectionTester();
    const g = await t.testCapability('generation', targetFor(def, m.origin));
    expect(g.capabilities.generation.state).toBe('verified');
    const e = await t.testCapability('embedding', targetFor(def, m.origin), 'mock-embed');
    expect(e.capabilities.embedding).toMatchObject({ state: 'verified', dimension: 3 });
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['POST /v1/chat/completions', 'POST /v1/embeddings']);
  });
});

describe('Ollama preset shape against a MOCK server', () => {
  const def = getProvider('ollama');
  it('lists models with GET /api/tags (native shape) and sends no Authorization header', async () => {
    const m = await mock((req, res) => (req.url === '/api/tags' ? json(res, 200, { models: [{ name: 'mock-model:latest' }] }) : json(res, 404, {})));
    const s = await new ConnectionTester().test(targetFor(def, m.origin));
    expect(s.state).toBe('available');
    expect(s.models).toEqual(['mock-model:latest']);
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /api/tags']);
    expect(m.seen[0]!.auth).toBeUndefined();
  });
  it('tests generation and embeddings with POST /api/chat and /api/embed', async () => {
    const m = await mock((req, res) => {
      if (req.url === '/api/chat') return json(res, 200, { message: { content: 'ok' }, done_reason: 'stop' });
      if (req.url === '/api/embed') return json(res, 200, { embeddings: [[1, 0], [0, 1]] });
      return json(res, 200, { models: [{ name: 'mock-model:latest' }] });
    });
    const t = new ConnectionTester();
    expect((await t.testCapability('generation', targetFor(def, m.origin, { modelId: 'mock-model' }))).capabilities.generation.state).toBe('verified');
    expect((await t.testCapability('embedding', targetFor(def, m.origin), 'mock-embed')).capabilities.embedding.state).toBe('verified');
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['POST /api/chat', 'POST /api/embed']);
  });
  it('is reported as the wrong kind of server when it answers in OpenAI shape', async () => {
    const m = await mock((req, res) => json(res, 200, { object: 'list', data: [{ id: 'x' }] }));
    expect((await new ConnectionTester().test(targetFor(def, m.origin))).state).toBe('error');
  });
});

describe('OpenAI preset shape against a MOCK server (no request ever reaches api.openai.com)', () => {
  const def = getProvider('openai');
  // The preset address is https://api.openai.com/v1; the mock is plain loopback http, so only the path layout and header shape are exercised.
  it('uses the /v1 prefix and an Authorization: Bearer header; no key means the mock (like the real service) answers 401', async () => {
    const key = fakeKey();
    const m = await mock((req, res, s) => (s.auth === `Bearer ${key}` && req.url === '/v1/models' ? json(res, 200, { object: 'list', data: [{ id: 'mock-model' }] }) : json(res, 401, { error: { message: 'You didn\'t provide an API key.' } })));
    const ok = await new ConnectionTester().test(targetFor(def, m.origin, { apiKey: key }));
    expect(ok.state).toBe('available');
    expect(m.seen[0]).toMatchObject({ method: 'GET', url: '/v1/models', auth: `Bearer ${key}` });
    const none = await new ConnectionTester().test(targetFor(def, m.origin, { id: 'c-openai-nokey', apiKey: null }));
    expect(none.state).toBe('auth_failed');
  });
  it('never puts the key into the status text', async () => {
    const key = fakeKey();
    const m = await mock((req, res) => json(res, 401, { error: { message: `Incorrect API key provided: ${key}` } }));
    const s = await new ConnectionTester().test(targetFor(def, m.origin, { apiKey: key }));
    expect(s.state).toBe('auth_failed');
    expect(JSON.stringify(s)).not.toContain(key);
  });
});

describe('Custom preset', () => {
  it('keeps the existing manual configuration working for both adapter types (no preset logic in the way)', async () => {
    const a = await mock((req, res) => json(res, 200, { data: [{ id: 'mock-model' }] }));
    const s = await new ConnectionTester().test({ id: 'custom1', revision: 1, adapterType: 'openai-compatible', endpoint: a.origin + '/custom/v1', modelId: 'mock-model', apiKey: null });
    expect(s.state).toBe('available');
    expect(a.seen[0]!.url).toBe('/custom/v1/models');
  });
});
