// MOCK HTTP SERVERS (see tester.mock-http.test.ts): small local servers that imitate the REST shapes of Ollama and OpenAI-compatible
// servers. They prove the adapters send the right real HTTP requests, validate answers and keep the three capabilities apart
// (discovery, generation, embedding). They are NOT verification against a live model; see tests/live/ for that.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, summarizeConnections, type AdapterType } from '@nocturne/domain';
import { ADAPTERS, ConnectionTester, EMBEDDING_CHECK_INPUTS, GENERATION_CHECK_MAX_TOKENS, GENERATION_CHECK_PROMPT, validateVectors, type TestTarget } from './index';

interface Seen { method: string; url: string; body: string; auth: string | undefined }
const servers: Server[] = [];
async function mock(handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => { const s = { method: req.method ?? '', url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8'), auth: req.headers.authorization }; seen.push(s); handler(req, res, s); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}
afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()); }); });
const json = (res: ServerResponse, status: number, body: unknown): void => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const target = (adapterType: AdapterType, endpoint: string, over: Partial<TestTarget> = {}): TestTarget => ({ id: 'c1', revision: 1, adapterType, endpoint, modelId: 'chat-m', apiKey: null, ...over });

/** An OpenAI-shaped server: lists two models, answers chat and embeddings (3 numbers per input, or per `dims`). */
const openAiServer = (o: { dims?: number; chat?: (res: ServerResponse) => void; embed?: (res: ServerResponse, input: string[]) => void } = {}) => mock((req, res, s) => {
  if (s.method === 'GET' && s.url === '/v1/models') return json(res, 200, { data: [{ id: 'chat-m' }, { id: 'embed-m' }] });
  if (s.url === '/v1/chat/completions') return o.chat ? o.chat(res) : json(res, 200, { choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] });
  if (s.url === '/v1/embeddings') {
    const body = JSON.parse(s.body) as { input: string[] };
    return o.embed ? o.embed(res, body.input) : json(res, 200, { data: body.input.map((_, index) => ({ index, embedding: Array.from({ length: o.dims ?? 3 }, (_, k) => (index + 1) * (k + 1)) })) });
  }
  json(res, 404, { error: { message: 'not found' } });
});

describe('discovery, generation and embedding are separate capabilities', () => {
  it('a model list proves discovery only: generation and embedding stay "Not tested", and the summary does not say it works', async () => {
    const m = await openAiServer();
    const t = new ConnectionTester();
    const s = await t.test(target('openai-compatible', m.url + '/v1'));
    expect(s.state).toBe('available');
    expect(s.capabilities.discovery.state).toBe('verified');
    expect(s.capabilities.generation.state).toBe('untested');
    expect(s.capabilities.embedding.state).toBe('untested');
    expect(m.seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /v1/models']); // no generation or embedding request was made
    expect(summarizeConnections([s])).toBe('1 of 1 connection reachable (generation not verified)');
  });

  it('a real generation request verifies generation only, with a tiny fixed prompt and token limit', async () => {
    const m = await openAiServer();
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    await t.test(tg);
    const s = await t.testCapability('generation', tg);
    expect(s.capabilities.generation).toMatchObject({ state: 'verified', model: 'chat-m' });
    expect(s.capabilities.embedding.state).toBe('untested');
    const req = m.seen.find((x) => x.url === '/v1/chat/completions')!;
    expect(JSON.parse(req.body)).toMatchObject({ model: 'chat-m', max_tokens: GENERATION_CHECK_MAX_TOKENS, stream: false, messages: [{ role: 'user', content: GENERATION_CHECK_PROMPT }] });
    expect(summarizeConnections([s])).toBe('1 of 1 connection verified for generation');
  });

  it('a failing generation request does not undo discovery and is shown as failed, not as working', async () => {
    const m = await openAiServer({ chat: (res) => json(res, 500, { error: { message: 'model crashed' } }) });
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    await t.test(tg);
    const s = await t.testCapability('generation', tg);
    expect(s.capabilities.discovery.state).toBe('verified');
    expect(s.capabilities.generation).toMatchObject({ state: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' });
    expect(s.capabilities.generation.detail).toMatch(/internal error/);
  });

  it('a malformed generation answer is not "verified"', async () => {
    const m = await openAiServer({ chat: (res) => json(res, 200, { nothing: true }) });
    const s = await new ConnectionTester().testCapability('generation', target('openai-compatible', m.url + '/v1'));
    expect(s.capabilities.generation.state).toBe('failed');
  });

  it('a real embedding request verifies embedding with the vector length; the chat model name is not used', async () => {
    const m = await openAiServer({ dims: 5 });
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    const s = await t.testCapability('embedding', tg, 'embed-m');
    expect(s.capabilities.embedding).toMatchObject({ state: 'verified', model: 'embed-m', dimension: 5 });
    expect(s.capabilities.generation.state).toBe('untested');
    const req = m.seen.find((x) => x.url === '/v1/embeddings')!;
    expect(JSON.parse(req.body)).toMatchObject({ model: 'embed-m', input: [...EMBEDDING_CHECK_INPUTS] });
  });

  it.each([
    ['vectors of different lengths', (res: ServerResponse) => json(res, 200, { data: [{ index: 0, embedding: [1, 2, 3] }, { index: 1, embedding: [1, 2] }] })],
    ['the wrong number of vectors', (res: ServerResponse) => json(res, 200, { data: [{ index: 0, embedding: [1, 2, 3] }] })],
    ['an empty vector', (res: ServerResponse) => json(res, 200, { data: [{ index: 0, embedding: [] }, { index: 1, embedding: [] }] })],
    ['non-numbers', (res: ServerResponse) => json(res, 200, { data: [{ index: 0, embedding: [1, 'a', 3] }, { index: 1, embedding: [1, 2, 3] }] })],
    ['a chat model answering the embeddings path', (res: ServerResponse) => json(res, 400, { error: { message: 'model does not support embeddings' } })]
  ])('rejects %s: embedding is not verified', async (_n, embed) => {
    const m = await openAiServer({ embed: (res) => embed(res) });
    const s = await new ConnectionTester().testCapability('embedding', target('openai-compatible', m.url + '/v1'), 'embed-m');
    expect(s.capabilities.embedding.state).toBe('failed');
    expect(s.capabilities.embedding.dimension).toBeNull();
  });

  it('reorders an out-of-order OpenAI embedding answer by index', async () => {
    const m = await openAiServer({ embed: (res) => json(res, 200, { data: [{ index: 1, embedding: [2, 2] }, { index: 0, embedding: [1, 1] }] }) });
    const v = await ADAPTERS['openai-compatible'].embed({ endpoint: m.url + '/v1', modelId: 'e', apiKey: null }, ['a', 'b'], { timeoutMs: 2000, minimalRequestTimeoutMs: 2000 });
    expect(v).toEqual([[1, 1], [2, 2]]);
  });

  it('the Ollama adapter uses /api/chat and /api/embed, and says "model not found" without pulling anything', async () => {
    const m = await mock((req, res, s) => {
      if (s.url === '/api/tags') return json(res, 200, { models: [{ name: 'llama3:latest' }, { name: 'nomic:latest' }] });
      if (s.url === '/api/chat') return json(res, 200, { message: { role: 'assistant', content: 'ok' }, done: true, done_reason: 'stop' });
      if (s.url === '/api/embed') {
        const b = JSON.parse(s.body) as { model: string; input: string[] };
        if (b.model !== 'nomic') return json(res, 404, { error: `model "${b.model}" not found, try pulling it first` });
        return json(res, 200, { embeddings: b.input.map(() => [0.1, 0.2, 0.3, 0.4]) });
      }
      json(res, 404, {});
    });
    const t = new ConnectionTester();
    const tg = target('ollama', m.url, { modelId: 'llama3' });
    expect((await t.testCapability('generation', tg)).capabilities.generation.state).toBe('verified');
    expect(JSON.parse(m.seen.find((x) => x.url === '/api/chat')!.body)).toMatchObject({ stream: false, options: { num_predict: GENERATION_CHECK_MAX_TOKENS } });
    expect((await t.testCapability('embedding', tg, 'nomic')).capabilities.embedding).toMatchObject({ state: 'verified', dimension: 4 });
    const missing = await t.testCapability('embedding', tg, 'nope');
    expect(missing.capabilities.embedding).toMatchObject({ state: 'failed', errorCode: 'NOT_FOUND' });
    expect(m.seen.some((x) => x.url.includes('pull'))).toBe(false); // never pulls
  });

  it('results are per connection revision: an edit makes generation and embedding untested again', async () => {
    const m = await openAiServer();
    const t = new ConnectionTester();
    const tg = target('openai-compatible', m.url + '/v1');
    await t.testCapability('generation', tg);
    expect(t.status({ id: 'c1', revision: 1, modelId: 'chat-m' }).capabilities.generation.state).toBe('verified');
    expect(t.status({ id: 'c1', revision: 2, modelId: 'chat-m' }).capabilities.generation.state).toBe('untested');
    t.invalidate('c1');
    expect(t.status({ id: 'c1', revision: 1, modelId: 'chat-m' }).capabilities.generation.state).toBe('untested');
  });

  it('a generation check can be cancelled and leaves no result', async () => {
    const m = await openAiServer({ chat: () => { /* never answers */ } });
    const t = new ConnectionTester({ minimalRequestTimeoutMs: 5000 });
    const tg = target('openai-compatible', m.url + '/v1');
    const running = t.testCapability('generation', tg);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.status(tg).capabilities.generation.state).toBe('testing');
    t.cancel(tg);
    const s = await running;
    expect(s.capabilities.generation.state).toBe('untested');
    expect(s.errorCode).toBe('CANCELLED');
  });

  it('a server without a model list that answers one minimal request counts as generation-verified and discovery-unsupported', async () => {
    const m = await mock((req, res, s) => (s.url === '/v1/models' ? json(res, 404, {}) : json(res, 200, { choices: [{ message: { content: 'x' } }] })));
    const s = await new ConnectionTester().test(target('openai-compatible', m.url + '/v1'));
    expect(s.state).toBe('available');
    expect(s.capabilities.discovery.state).toBe('unsupported');
    expect(s.capabilities.generation.state).toBe('verified');
  });

  it('never puts the API key into a capability result', async () => {
    const key = ['sk', 'cap', 'Zx9Cv8Bn7Mq6We5Rt4Yu3Io2'].join('-');
    const m = await openAiServer({ chat: (res) => json(res, 401, { error: { message: `Incorrect API key provided: ${key}` } }) });
    const s = await new ConnectionTester().testCapability('generation', target('openai-compatible', m.url + '/v1', { apiKey: key }));
    expect(s.capabilities.generation).toMatchObject({ state: 'failed', errorCode: 'AUTH' });
    expect(JSON.stringify(s)).not.toContain(key);
  });
});

describe('validateVectors', () => {
  it('accepts consistent vectors and names the problem otherwise', () => {
    expect(validateVectors([[1, 2], [3, 4]], 2)).toEqual([[1, 2], [3, 4]]);
    expect(() => validateVectors([[1, 2]], 2)).toThrow(AppError);
    expect(() => validateVectors('x', 1)).toThrow(/not usable/);
    expect(() => validateVectors([[Number.NaN]], 1)).toThrow(/not a number/);
  });
});
