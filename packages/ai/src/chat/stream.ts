// Streaming chat for the two adapter kinds (Task 13a). One real HTTP request per answer, to the user-configured address only.
//   - Ollama native: NDJSON lines from POST /api/chat.
//   - OpenAI-compatible: Server-Sent Events from POST /chat/completions.
// Guarantees: no redirects are followed; the request is aborted for real when the AbortSignal fires, the consumer stops iterating or a
// timeout hits (first byte, silence between chunks, whole answer); lines and error bodies are size-bounded; errors are typed and
// redacted (the API key never appears in a message); the request carries NO tools, and tool calls a server sends anyway are ignored.
import { AppError, CHAT_LIMITS, safeDetail, type AdapterType } from '@nocturne/domain';
import { looksLikeMissingModel, modelMissing, type AdapterConfig } from '../adapters';
import { hostOf, networkError, statusError, type FetchLike } from '../http';

export interface ChatMessageIn { role: 'system' | 'user' | 'assistant'; content: string }

export type StreamEvent =
  | { kind: 'content'; text: string }
  /** Hidden reasoning text. Only its size is reported; it is never shown as the answer. */
  | { kind: 'reasoning'; chars: number }
  /** The server tried to call a tool. Nocturne offers none and ignores it. */
  | { kind: 'tool_ignored' }
  /** The server said the answer is finished (`clean`), or the connection simply ended (`clean: false`). */
  | { kind: 'finish'; reason: string; clean: boolean };

export interface StreamOptions {
  signal?: AbortSignal;
  fetch?: FetchLike;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxLineChars?: number;
  temperature: number | null;
  maxTokens: number | null;
}

const CONTEXT_LIMIT = /(context[^.]{0,40}(length|window|size|limit)|maximum context|too many tokens|exceeds? the (maximum|context)|n_ctx|prompt is too long|input is too long)/i;
const MAX_ERROR_BODY = 64 * 1024;

function requestOf(type: AdapterType, cfg: AdapterConfig, messages: readonly ChatMessageIn[], o: StreamOptions): { url: string; body: string; headers: Record<string, string> } {
  const headers: Record<string, string> = { Accept: type === 'ollama' ? 'application/x-ndjson, application/json' : 'text/event-stream, application/json', 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  if (type === 'ollama') {
    const options: Record<string, number> = {};
    if (o.temperature !== null) options.temperature = o.temperature;
    if (o.maxTokens !== null) options.num_predict = o.maxTokens;
    return { url: `${cfg.endpoint}/api/chat`, headers, body: JSON.stringify({ model: cfg.modelId, messages, stream: true, ...(Object.keys(options).length ? { options } : {}) }) };
  }
  return {
    url: `${cfg.endpoint}/chat/completions`, headers,
    body: JSON.stringify({ model: cfg.modelId, messages, stream: true, ...(o.temperature !== null ? { temperature: o.temperature } : {}), ...(o.maxTokens !== null ? { max_tokens: o.maxTokens } : {}) })
  };
}

const bad = (what: string): AppError => new AppError('PROVIDER_UNAVAILABLE', `The server answered, but not like ${what}. Check that the adapter type and address match the server.`, { kind: 'unexpected_response' });
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Interprets one decoded JSON object of an OpenAI-style stream. */
export function openAiEvents(j: unknown, secrets: readonly string[]): StreamEvent[] {
  const o = asObj(j);
  if (!o) throw bad('an OpenAI-compatible stream');
  if (o.error !== undefined && o.error !== null) {
    const e = asObj(o.error);
    throw new AppError('PROVIDER_UNAVAILABLE', `The server reported an error while answering: ${safeDetail(e ? str(e.message) : str(o.error), secrets, 200)}`, { kind: 'stream_error' });
  }
  const out: StreamEvent[] = [];
  const choices = Array.isArray(o.choices) ? o.choices : null;
  if (!choices) throw bad('an OpenAI-compatible stream');
  const c = asObj(choices[0]);
  if (!c) return out;
  const delta = asObj(c.delta) ?? asObj(c.message);
  if (delta) {
    const reasoning = str(delta.reasoning_content) + str(delta.reasoning);
    if (reasoning) out.push({ kind: 'reasoning', chars: reasoning.length });
    const content = str(delta.content);
    if (content) out.push({ kind: 'content', text: content });
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) out.push({ kind: 'tool_ignored' });
  } else if (typeof c.text === 'string' && c.text) out.push({ kind: 'content', text: c.text });
  if (typeof c.finish_reason === 'string' && c.finish_reason) out.push({ kind: 'finish', reason: c.finish_reason, clean: true });
  return out;
}

/** Interprets one decoded JSON object of an Ollama stream. */
export function ollamaEvents(j: unknown, secrets: readonly string[]): StreamEvent[] {
  const o = asObj(j);
  if (!o) throw bad('an Ollama stream');
  if (typeof o.error === 'string') throw new AppError('PROVIDER_UNAVAILABLE', `The server reported an error while answering: ${safeDetail(o.error, secrets, 200)}`, { kind: 'stream_error' });
  const out: StreamEvent[] = [];
  const m = asObj(o.message);
  if (m) {
    const thinking = str(m.thinking);
    if (thinking) out.push({ kind: 'reasoning', chars: thinking.length });
    const content = str(m.content);
    if (content) out.push({ kind: 'content', text: content });
    if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) out.push({ kind: 'tool_ignored' });
  } else if (o.done !== true) throw bad('an Ollama stream');
  if (o.done === true) out.push({ kind: 'finish', reason: str(o.done_reason) || 'stop', clean: true });
  return out;
}

/**
 * Streams one answer. Iterate it; stop iterating (or abort `signal`) and the HTTP request is aborted. Throws a typed AppError:
 * CANCELLED, TIMEOUT, AUTH, RATE_LIMIT, CONTEXT_LIMIT, NOT_FOUND (model missing), PROVIDER_UNAVAILABLE (refused, dns, network, closed, tls,
 * redirect, too_large, unexpected_response, stream_error). Content received before an error was already yielded.
 */
export async function* streamChat(type: AdapterType, cfg: AdapterConfig, messages: readonly ChatMessageIn[], o: StreamOptions): AsyncGenerator<StreamEvent> {
  if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose a model for this assistant or its connection first.', { kind: 'model_required' });
  if (o.signal?.aborted) throw new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' });
  const secrets = cfg.apiKey ? [cfg.apiKey] : [];
  const req = requestOf(type, cfg, messages, o);
  const f: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));
  const ctrl = new AbortController();
  type Why = 'cancel' | 'first' | 'idle' | 'total';
  // An object, not a local let: the timers and the abort listener assign it, and TypeScript would otherwise narrow it to null.
  const st: { why: Why | null } = { why: null };
  const stop = (w: Why): void => { if (st.why === null) st.why = w; ctrl.abort(); };
  const onAbort = (): void => stop('cancel');
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const firstMs = o.firstByteTimeoutMs ?? CHAT_LIMITS.firstByteTimeoutMs;
  const idleMs = o.idleTimeoutMs ?? CHAT_LIMITS.idleTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => stop('first'), firstMs);
  const arm = (ms: number, w: 'first' | 'idle'): void => { if (timer) clearTimeout(timer); timer = setTimeout(() => stop(w), ms); };
  const total = setTimeout(() => stop('total'), o.totalTimeoutMs ?? CHAT_LIMITS.totalTimeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const host = hostOf(req.url);
  const timeoutError = (): AppError => {
    const secs = st.why === 'first' ? firstMs : st.why === 'idle' ? idleMs : (o.totalTimeoutMs ?? CHAT_LIMITS.totalTimeoutMs);
    const m = st.why === 'first' ? `No answer started from ${host} within ${Math.round(secs / 1000)} seconds.`
      : st.why === 'idle' ? `${host} stopped sending for ${Math.round(secs / 1000)} seconds in the middle of the answer.`
      : `The answer took longer than ${Math.round(secs / 1000)} seconds in total and was stopped.`;
    return new AppError('TIMEOUT', m, { kind: 'timeout', phase: st.why });
  };
  try {
    let res: Response;
    try {
      res = await f(req.url, { method: 'POST', headers: req.headers, body: req.body, redirect: 'manual', signal: ctrl.signal });
    } catch (e) {
      if (st.why === 'cancel' || (st.why === null && (e as { name?: string })?.name === 'AbortError')) throw new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' });
      if (st.why) throw timeoutError();
      throw networkError(e, req.url);
    }
    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => undefined);
      let where = 'another address';
      try { const loc = res.headers.get('location'); if (loc) where = new URL(loc, req.url).origin; } catch { /* unreadable Location */ }
      throw new AppError('PROVIDER_UNAVAILABLE', `The server redirected the request to ${safeDetail(where, secrets, 120)}. Nocturne does not follow redirects. Change the address to the final one if you trust it.`, { kind: 'redirect', status: res.status });
    }
    if (!res.body) throw bad('a streaming server');
    reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const read = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      try { return await reader!.read(); } catch (e) {
        if (st.why === 'cancel') throw new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' });
        if (st.why) throw timeoutError();
        throw networkError(e, req.url);
      }
    };
    if (res.status < 200 || res.status >= 300) {
      let text = '';
      let n = 0;
      for (;;) {
        const { done, value } = await read();
        if (done || !value) break;
        n += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (n > MAX_ERROR_BODY) break;
      }
      let json: unknown;
      try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
      const asHttp = { status: res.status, text, json };
      if (res.status === 404 || looksLikeMissingModel(asHttp)) throw modelMissing(cfg, res.status);
      const said = text.slice(0, 4000);
      if ([400, 413, 422].includes(res.status) && CONTEXT_LIMIT.test(said)) {
        throw new AppError('CONTEXT_LIMIT', 'The request is longer than the model can take. Select a shorter passage or ask a narrower question.', { kind: 'context_limit', status: res.status });
      }
      throw statusError(res.status, text, json, { secrets, sentKey: cfg.apiKey !== null }, req.url);
    }
    arm(firstMs, 'first');
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    const maxLine = o.maxLineChars ?? CHAT_LIMITS.maxStreamLineChars;
    const interpret = type === 'ollama' ? ollamaEvents : openAiEvents;
    const parse = (payload: string): StreamEvent[] => {
      let j: unknown;
      try { j = JSON.parse(payload); } catch { throw bad(type === 'ollama' ? 'an Ollama stream' : 'an OpenAI-compatible stream'); }
      return interpret(j, secrets);
    };
    let finished = false;
    if (ct.includes('application/json') && !ct.includes('ndjson')) {
      // The server ignored stream:true and sent one JSON answer. Read it (bounded) and report it as one piece.
      let text = '';
      let n = 0;
      for (;;) {
        const { done, value } = await read();
        if (done || !value) break;
        n += value.byteLength;
        if (n > 4 * 1024 * 1024) throw new AppError('PROVIDER_UNAVAILABLE', 'The server\'s answer is larger than Nocturne reads.', { kind: 'too_large' });
        text += decoder.decode(value, { stream: true });
      }
      const j = JSON.parse(text) as unknown;
      const o2 = asObj(j);
      const ev: StreamEvent[] = o2 && Array.isArray(o2.choices) ? openAiEvents(j, secrets) : ollamaEvents(j, secrets);
      for (const e of ev) { if (e.kind === 'finish') finished = true; yield e; }
      if (!finished) yield { kind: 'finish', reason: '', clean: false };
      return;
    }
    let buf = '';
    let dataLines: string[] = [];
    const flushEvent = function* (): Generator<StreamEvent> {
      if (dataLines.length === 0) return;
      const payload = dataLines.join('\n');
      dataLines = [];
      if (payload.trim() === '[DONE]') { if (!finished) { finished = true; yield { kind: 'finish', reason: 'stop', clean: true }; } return; } // a finish_reason seen earlier (for example length) is not overwritten
      for (const e of parse(payload)) { if (e.kind === 'finish') finished = true; yield e; }
    };
    const onLine = function* (line: string): Generator<StreamEvent> {
      if (type === 'ollama') {
        if (line.trim() === '') return;
        for (const e of parse(line)) { if (e.kind === 'finish') finished = true; yield e; }
        return;
      }
      if (line === '') { yield* flushEvent(); return; }
      if (line.startsWith(':')) return; // comment / keep-alive
      const m = /^data:\s?(.*)$/.exec(line);
      if (m) {
        // A server that sends one JSON object per "data:" line without blank lines is also accepted: flush when the line is complete JSON.
        dataLines.push(m[1]!);
        if (dataLines.length === 1 && (m[1]!.trim() === '[DONE]' || /^\{.*\}$/.test(m[1]!.trim()))) yield* flushEvent();
      }
      // other SSE fields (event:, id:, retry:) carry nothing we use
    };
    for (;;) {
      const { done, value } = await read();
      if (done) break;
      arm(idleMs, 'idle');
      buf += decoder.decode(value!, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        yield* onLine(line);
      }
      if (buf.length > maxLine) throw new AppError('PROVIDER_UNAVAILABLE', 'The server sent a line longer than Nocturne accepts, so the answer was stopped.', { kind: 'too_large' });
    }
    buf += decoder.decode();
    if (buf !== '') yield* onLine(buf.replace(/\r$/, ''));
    if (type !== 'ollama') yield* flushEvent();
    if (!finished) yield { kind: 'finish', reason: '', clean: false };
  } finally {
    if (timer) clearTimeout(timer);
    clearTimeout(total);
    o.signal?.removeEventListener('abort', onAbort);
    ctrl.abort(); // really ends the HTTP request when the consumer stops early
    if (reader) void reader.cancel().catch(() => undefined);
  }
}
