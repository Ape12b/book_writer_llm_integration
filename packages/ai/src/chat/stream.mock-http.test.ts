// Streaming chat against MOCK servers: real HTTP on 127.0.0.1 (node:http), scripted answers. They prove the parser, the real abort of the
// HTTP request, the timeouts, the bounds and the typed, redacted errors. They say nothing about how a real model behaves; the opt-in live
// test (tests/live/assistant.live.test.ts) does that.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@nocturne/domain';
import { streamChat, type StreamEvent } from './stream';

interface Seen { method: string; url: string; headers: IncomingMessage['headers']; body: string; closedEarly: boolean }
interface Mock { url: string; seen: Seen[]; server: Server; close(): Promise<void> }

const open: Mock[] = [];
afterEach(async () => { for (const m of open.splice(0)) await m.close(); });

async function mock(handler: (req: IncomingMessage, res: ServerResponse, seen: Seen) => void): Promise<Mock> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: '', closedEarly: false };
    seen.push(s);
    res.on('close', () => { if (!res.writableEnded) s.closedEarly = true; });
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => { s.body = Buffer.concat(chunks).toString('utf8'); handler(req, res, s); });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const m: Mock = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, server, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
  open.push(m);
  return m;
}

const sse = (res: ServerResponse): void => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); };
const delta = (content: string, extra: Record<string, unknown> = {}): string => `data: ${JSON.stringify({ choices: [{ delta: { content, ...extra }, finish_reason: null }] })}\n\n`;
const fin = (reason = 'stop'): string => `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function collect(it: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const text = (ev: StreamEvent[]): string => ev.filter((e): e is Extract<StreamEvent, { kind: 'content' }> => e.kind === 'content').map((e) => e.text).join('');
const MSGS = [{ role: 'system' as const, content: 'S' }, { role: 'user' as const, content: 'Q' }];
const cfg = (url: string, apiKey: string | null = null) => ({ endpoint: url + '/v1', modelId: 'm1', apiKey });
const OPTS = { temperature: null, maxTokens: null } as const;

async function failure(p: Promise<unknown>): Promise<AppError> {
  try { await p; } catch (e) { return e as AppError; }
  throw new Error('expected an error');
}

describe('OpenAI-compatible streaming (SSE) against a MOCK server', () => {
  it('parses chunks split anywhere, including inside a line and inside a multi-byte character', async () => {
    const m = await mock((_req, res) => {
      sse(res);
      const whole = Buffer.from(delta('Hel') + delta('lo wörld ✓') + fin('stop'), 'utf8');
      // 7-byte slices cut lines, JSON and the two-byte "ö" / three-byte "✓" in the middle.
      let i = 0;
      const tick = (): void => { if (i >= whole.length) return void res.end(); res.write(whole.subarray(i, i + 7)); i += 7; setTimeout(tick, 1); };
      tick();
    });
    const ev = await collect(streamChat('openai-compatible', cfg(m.url), MSGS, OPTS));
    expect(text(ev)).toBe('Hello wörld ✓');
    expect(ev.at(-1)).toEqual({ kind: 'finish', reason: 'stop', clean: true });
    expect(JSON.parse(m.seen[0]!.body)).toMatchObject({ model: 'm1', stream: true, messages: MSGS });
    expect(m.seen[0]!.url).toBe('/v1/chat/completions');
  });

  it('delivers increments while the server is still sending (not only at the end)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const m = await mock((_req, res) => { sse(res); res.write(delta('first ')); void gate.then(() => { res.write(delta('second') + fin()); res.end(); }); });
    const it = streamChat('openai-compatible', cfg(m.url), MSGS, OPTS);
    const first = await it.next();
    expect(first.value).toEqual({ kind: 'content', text: 'first ' }); // arrived while the response is still open
    release();
    const rest = await collect(it);
    expect(text(rest)).toBe('second');
  });

  it('reports reasoning only by size, ignores tool calls, and never sends tools', async () => {
    const m = await mock((_req, res) => {
      sse(res);
      res.write(delta('', { reasoning_content: 'thinking hard' }));
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { name: 'delete_everything' } }] } }] })}\n\n`);
      res.write(delta('answer') + fin());
      res.end();
    });
    const ev = await collect(streamChat('openai-compatible', cfg(m.url), MSGS, OPTS));
    expect(ev).toContainEqual({ kind: 'reasoning', chars: 13 });
    expect(ev).toContainEqual({ kind: 'tool_ignored' });
    expect(text(ev)).toBe('answer');
    expect(JSON.parse(m.seen[0]!.body)).not.toHaveProperty('tools');
    expect(JSON.parse(m.seen[0]!.body)).not.toHaveProperty('functions');
  });

  it('flags a stream that ends without the server saying it is finished', async () => {
    const m = await mock((_req, res) => { sse(res); res.write(delta('cut off')); res.end(); });
    const ev = await collect(streamChat('openai-compatible', cfg(m.url), MSGS, OPTS));
    expect(text(ev)).toBe('cut off');
    expect(ev.at(-1)).toEqual({ kind: 'finish', reason: '', clean: false });
  });

  it('accepts a server that ignores stream:true and sends one JSON answer', async () => {
    const m = await mock((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'whole' }, finish_reason: 'stop' }] })); });
    const ev = await collect(streamChat('openai-compatible', cfg(m.url), MSGS, OPTS));
    expect(text(ev)).toBe('whole');
    expect(ev.at(-1)).toMatchObject({ kind: 'finish', clean: true });
  });

  it('passes the key only as a bearer header and never puts it in an error', async () => {
    const KEY = 'sk-test-secret-key-value-1234567890';
    const m = await mock((_req, res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: `bad key ${KEY}` } })); });
    const err = await failure(collect(streamChat('openai-compatible', cfg(m.url, KEY), MSGS, OPTS)));
    expect(err.code).toBe('AUTH');
    expect(err.message).not.toContain(KEY);
    expect(JSON.stringify(err.details)).not.toContain(KEY);
    expect(m.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(m.seen[0]!.body).not.toContain(KEY);
  });

  it('types the server errors: rate limit, missing model, context limit, server error', async () => {
    const respond = (status: number, body: unknown) => mock((_q, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); });
    expect((await failure(collect(streamChat('openai-compatible', cfg((await respond(429, { error: { message: 'slow down' } })).url), MSGS, OPTS)))).code).toBe('RATE_LIMIT');
    const missing = await failure(collect(streamChat('openai-compatible', cfg((await respond(404, { error: { message: 'model "m1" not found' } })).url), MSGS, OPTS)));
    expect(missing).toMatchObject({ code: 'NOT_FOUND' });
    expect(missing.details.kind).toBe('model_missing');
    const ctx = await failure(collect(streamChat('openai-compatible', cfg((await respond(400, { error: { message: 'This model\'s maximum context length is 4096 tokens' } })).url), MSGS, OPTS)));
    expect(ctx.code).toBe('CONTEXT_LIMIT');
    expect((await failure(collect(streamChat('openai-compatible', cfg((await respond(500, { error: 'boom' })).url), MSGS, OPTS)))).code).toBe('PROVIDER_UNAVAILABLE');
  });

  it('does not follow a redirect (the other server receives nothing, the key does not travel)', async () => {
    const target = await mock((_q, res) => { res.writeHead(200); res.end('{}'); });
    const m = await mock((_q, res) => { res.writeHead(302, { Location: target.url + '/steal' }); res.end(); });
    const err = await failure(collect(streamChat('openai-compatible', cfg(m.url, 'sk-redirect-test-key-0000000000'), MSGS, OPTS)));
    expect(err.details.kind).toBe('redirect');
    expect(target.seen).toHaveLength(0);
  });

  it('turns a malformed stream and a mid-stream error object into typed errors, keeping what arrived', async () => {
    const got: StreamEvent[] = [];
    const m1 = await mock((_q, res) => { sse(res); res.write(delta('partial ')); res.write('data: {not json}\n\n'); res.end(); });
    const e1 = await failure((async () => { for await (const e of streamChat('openai-compatible', cfg(m1.url), MSGS, OPTS)) got.push(e); })());
    expect(e1.details.kind).toBe('unexpected_response');
    expect(text(got)).toBe('partial '); // the text before the problem was already delivered
    const m2 = await mock((_q, res) => { sse(res); res.write(delta('x')); res.write(`data: ${JSON.stringify({ error: { message: 'out of memory sk-leaky-key-000000000000000000' } })}\n\n`); res.end(); });
    const e2 = await failure(collect(streamChat('openai-compatible', cfg(m2.url), MSGS, OPTS)));
    expect(e2.details.kind).toBe('stream_error');
    expect(e2.message).not.toContain('sk-leaky-key');
  });

  it('refuses a line longer than the bound instead of buffering without limit', async () => {
    const m = await mock((_q, res) => { sse(res); res.write('data: ' + 'a'.repeat(5000)); setTimeout(() => res.end(), 50); });
    const err = await failure(collect(streamChat('openai-compatible', cfg(m.url), MSGS, { ...OPTS, maxLineChars: 1000 })));
    expect(err.details.kind).toBe('too_large');
  });

  it('reports a connection that drops mid-answer as a typed error after delivering the text so far', async () => {
    const got: StreamEvent[] = [];
    const m = await mock((_q, res) => { sse(res); res.write(delta('so far')); setTimeout(() => res.destroy(), 30); });
    const err = await failure((async () => { for await (const e of streamChat('openai-compatible', cfg(m.url), MSGS, OPTS)) got.push(e); })());
    expect(err.code).toBe('PROVIDER_UNAVAILABLE');
    expect(text(got)).toBe('so far');
  });
});

describe('Ollama streaming (NDJSON) against a MOCK server', () => {
  const nd = (o: unknown): string => JSON.stringify(o) + '\n';
  it('parses lines, thinking and the final done record', async () => {
    const m = await mock((_q, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(nd({ message: { role: 'assistant', content: '', thinking: 'hmm' }, done: false }));
      res.write(nd({ message: { role: 'assistant', content: 'Hi ' }, done: false }) + nd({ message: { role: 'assistant', content: 'there' }, done: false }));
      res.write(nd({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }));
      res.end();
    });
    const ev = await collect(streamChat('ollama', { endpoint: m.url, modelId: 'llama3', apiKey: null }, MSGS, { temperature: 0.3, maxTokens: 50 }));
    expect(text(ev)).toBe('Hi there');
    expect(ev).toContainEqual({ kind: 'reasoning', chars: 3 });
    expect(ev.at(-1)).toEqual({ kind: 'finish', reason: 'stop', clean: true });
    expect(m.seen[0]!.url).toBe('/api/chat');
    expect(JSON.parse(m.seen[0]!.body)).toMatchObject({ model: 'llama3', stream: true, options: { temperature: 0.3, num_predict: 50 } });
  });

  it('turns an error line into a typed error', async () => {
    const m = await mock((_q, res) => { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.end(nd({ error: 'model requires more system memory' })); });
    const err = await failure(collect(streamChat('ollama', { endpoint: m.url, modelId: 'llama3', apiKey: null }, MSGS, OPTS)));
    expect(err.details.kind).toBe('stream_error');
  });
});

describe('cancellation and timeouts abort the real HTTP request', () => {
  it('an AbortSignal fired mid-stream ends the request: the server sees the connection close, the text so far was delivered', async () => {
    const m = await mock((_q, res) => { sse(res); res.write(delta('one ')); /* never ends by itself */ });
    const ctrl = new AbortController();
    const got: string[] = [];
    const run = (async () => { for await (const e of streamChat('openai-compatible', cfg(m.url), MSGS, { ...OPTS, signal: ctrl.signal })) { if (e.kind === 'content') { got.push(e.text); ctrl.abort(); } } })();
    const err = await failure(run);
    expect(err.code).toBe('CANCELLED');
    expect(got).toEqual(['one ']);
    for (let i = 0; i < 50 && !m.seen[0]!.closedEarly; i++) await sleep(20);
    expect(m.seen[0]!.closedEarly).toBe(true); // the server saw the client hang up: the request really ended
  });

  it('a signal that is already aborted never makes a request', async () => {
    const m = await mock((_q, res) => { res.end(); });
    const ctrl = new AbortController();
    ctrl.abort();
    expect((await failure(collect(streamChat('openai-compatible', cfg(m.url), MSGS, { ...OPTS, signal: ctrl.signal })))).code).toBe('CANCELLED');
    expect(m.seen).toHaveLength(0);
  });

  it('a consumer that stops iterating also ends the request', async () => {
    const m = await mock((_q, res) => { sse(res); res.write(delta('a')); });
    for await (const e of streamChat('openai-compatible', cfg(m.url), MSGS, OPTS)) { if (e.kind === 'content') break; }
    for (let i = 0; i < 50 && !m.seen[0]!.closedEarly; i++) await sleep(20);
    expect(m.seen[0]!.closedEarly).toBe(true);
  });

  it('times out when no answer starts, and when the answer goes silent', async () => {
    const silent = await mock(() => { /* never answers */ });
    const e1 = await failure(collect(streamChat('openai-compatible', cfg(silent.url), MSGS, { ...OPTS, firstByteTimeoutMs: 80 })));
    expect(e1).toMatchObject({ code: 'TIMEOUT' });
    expect(e1.details.phase).toBe('first');
    const stalls = await mock((_q, res) => { sse(res); res.write(delta('begin')); });
    const e2 = await failure(collect(streamChat('openai-compatible', cfg(stalls.url), MSGS, { ...OPTS, idleTimeoutMs: 80 })));
    expect(e2).toMatchObject({ code: 'TIMEOUT' });
    expect(e2.details.phase).toBe('idle');
    const slow = await mock((_q, res) => { sse(res); const t = setInterval(() => res.write(delta('.')), 20); res.on('close', () => clearInterval(t)); });
    const e3 = await failure(collect(streamChat('openai-compatible', cfg(slow.url), MSGS, { ...OPTS, totalTimeoutMs: 150 })));
    expect(e3.details.phase).toBe('total');
  });

  it('reports a refused connection as a typed error', async () => {
    const m = await mock((_q, res) => res.end());
    const url = m.url;
    await m.close();
    open.splice(0);
    const err = await failure(collect(streamChat('openai-compatible', cfg(url), MSGS, OPTS)));
    expect(err).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(err.details.kind).toBe('refused');
  });
});
