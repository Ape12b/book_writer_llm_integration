// Provider adapters: what each kind of server needs to be checked (G01). Chat and streaming arrive with Task 13.
import { AppError, INDEX_LIMITS, redactSecrets, type AdapterType } from '@nocturne/domain';
import { httpRequest, statusError, type FetchLike, type HttpResponse } from './http';

export interface AdapterConfig {
  /** Normalized address from `checkEndpoint`: scheme, host, port, optional path prefix, no trailing slash. */
  endpoint: string;
  modelId: string;
  apiKey: string | null;
}
export interface AdapterRunOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /** Timeout for the one minimal request used when a server has no model list (a model may need to load first). */
  minimalRequestTimeoutMs: number;
  fetch?: FetchLike;
}
export interface AdapterProbe {
  /** Model names the server reported (at most MAX_LISTED_MODELS). */
  models: string[];
  modelsTruncated: boolean;
  /** True only when the configured model was confirmed by the server. False when no model is configured. */
  modelFound: boolean;
  checkedVia: 'list' | 'minimal-request';
  httpStatus: number;
}
export interface GenerationProbe {
  /** Length of the reply text. A small token limit can legitimately produce an empty or cut-off reply; the well-formed answer is what counts. */
  replyChars: number;
  finishReason: string;
  httpStatus: number;
}
export interface EmbedRunOptions extends AdapterRunOptions {
  /** Largest answer body that is read. Embedding answers are large (numbers). */
  maxBytes?: number;
}
export interface ProviderAdapter {
  readonly type: AdapterType;
  /** Contacts the server for real. Never fetches or starts a model. Throws a typed AppError when there is no usable answer. */
  probe(cfg: AdapterConfig, opts: AdapterRunOptions): Promise<AdapterProbe>;
  /** One real, tiny generation request (fixed text, small token limit, not streamed). Proves the model answers; nothing else. */
  generate(cfg: AdapterConfig, opts: AdapterRunOptions): Promise<GenerationProbe>;
  /** A real embedding request for inputs. Returns one validated vector per input, all of the same length. */
  embed(cfg: AdapterConfig, inputs: readonly string[], opts: EmbedRunOptions): Promise<number[][]>;
}

/** The fixed text of a generation check. Never user content. */
export const GENERATION_CHECK_PROMPT = 'Reply with the single word: ok';
export const GENERATION_CHECK_MAX_TOKENS = 8;
/** The fixed phrases of an embedding check. Never user content. */
export const EMBEDDING_CHECK_INPUTS: readonly string[] = ['Nocturne embedding check one.', 'A second, different short phrase.'];

export const MAX_LISTED_MODELS = 200;

function headers(cfg: AdapterConfig, extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json', ...extra };
  if (cfg.apiKey) h.Authorization = `Bearer ${cfg.apiKey}`;
  return h;
}
const secretsOf = (cfg: AdapterConfig): string[] => (cfg.apiKey ? [cfg.apiKey] : []);
const ctxOf = (cfg: AdapterConfig, opts: AdapterRunOptions, timeoutMs = opts.timeoutMs) => ({
  fetch: opts.fetch, signal: opts.signal, timeoutMs, secrets: secretsOf(cfg), sentKey: cfg.apiKey !== null
});
const unexpected = (what: string): AppError =>
  new AppError('PROVIDER_UNAVAILABLE', `The server answered, but not like ${what}. Check that the adapter type and address match the server.`, { kind: 'unexpected_response' });

function clip(names: string[], cfg: AdapterConfig): { models: string[]; truncated: boolean } {
  const secrets = secretsOf(cfg);
  const models = names.slice(0, MAX_LISTED_MODELS).map((n) => redactSecrets(n.slice(0, 200), secrets));
  return { models, truncated: names.length > MAX_LISTED_MODELS };
}

/** "llama3" and "llama3:latest" name the same Ollama model. */
export function ollamaModelMatches(listed: readonly string[], wanted: string): boolean {
  if (wanted === '') return false;
  const w = wanted.includes(':') ? wanted : `${wanted}:latest`;
  return listed.some((n) => n === wanted || n === w);
}

/** Checks the numbers of an embedding answer: right count, non-empty, finite, one length, within the supported size. */
export function validateVectors(raw: unknown, expected: number): number[][] {
  const bad = (why: string): AppError => new AppError('PROVIDER_UNAVAILABLE', `The server answered, but its embedding result is not usable: ${why}. Check that this is an embedding model.`, { kind: 'bad_embedding' });
  if (!Array.isArray(raw)) throw bad('no list of vectors');
  if (raw.length !== expected) throw bad(`expected ${expected} vectors, got ${raw.length}`);
  let dim = -1;
  const out: number[][] = [];
  for (const v of raw) {
    if (!Array.isArray(v) || v.length === 0) throw bad('an empty vector');
    if (v.length > INDEX_LIMITS.maxDimension) throw bad('a vector is longer than Nocturne supports');
    if (dim === -1) dim = v.length;
    else if (v.length !== dim) throw bad('vectors of different lengths');
    for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) throw bad('a value that is not a number');
    out.push(v as number[]);
  }
  return out;
}

export const modelMissing = (cfg: AdapterConfig, status: number): AppError =>
  new AppError('NOT_FOUND', `The server does not know the model "${redactSecrets(cfg.modelId, secretsOf(cfg))}".`, { kind: 'model_missing', status });

const POST_JSON = { method: 'POST' } as const;
const body = (v: unknown): string => JSON.stringify(v);

/** Pulls the reply text out of the three shapes servers use. */
function replyOf(j: unknown): { text: string; finish: string } | null {
  if (!j || typeof j !== 'object') return null;
  const o = j as { message?: { content?: unknown }; choices?: unknown; response?: unknown; done_reason?: unknown };
  if (o.message && typeof o.message === 'object') {
    return { text: typeof o.message.content === 'string' ? o.message.content : '', finish: typeof o.done_reason === 'string' ? o.done_reason : '' };
  }
  if (Array.isArray(o.choices) && o.choices.length > 0 && o.choices[0] && typeof o.choices[0] === 'object') {
    const c = o.choices[0] as { message?: { content?: unknown }; text?: unknown; finish_reason?: unknown };
    const text = typeof c.message?.content === 'string' ? c.message.content : typeof c.text === 'string' ? c.text : '';
    if (c.message === undefined && c.text === undefined) return null;
    return { text, finish: typeof c.finish_reason === 'string' ? c.finish_reason : '' };
  }
  return null;
}

export const ollamaAdapter: ProviderAdapter = {
  type: 'ollama',
  async probe(cfg, opts) {
    const res = await httpRequest(`${cfg.endpoint}/api/tags`, { headers: headers(cfg) }, ctxOf(cfg, opts));
    if (res.status < 200 || res.status >= 300) throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
    const body = res.json as { models?: unknown } | undefined;
    if (!body || typeof body !== 'object' || !Array.isArray(body.models)) throw unexpected('an Ollama server');
    const names = body.models
      .map((m) => (m && typeof m === 'object' ? ((m as { name?: unknown }).name ?? (m as { model?: unknown }).model) : undefined))
      .filter((n): n is string => typeof n === 'string' && n !== '');
    const { models, truncated } = clip(names, cfg);
    return { models, modelsTruncated: truncated, modelFound: ollamaModelMatches(names, cfg.modelId), checkedVia: 'list', httpStatus: res.status };
  },
  async generate(cfg, opts) {
    if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose a model for this connection first.', { kind: 'model_required' });
    const payload = body({ model: cfg.modelId, messages: [{ role: 'user', content: GENERATION_CHECK_PROMPT }], stream: false, options: { num_predict: GENERATION_CHECK_MAX_TOKENS, temperature: 0 } });
    const res = await httpRequest(`${cfg.endpoint}/api/chat`, { ...POST_JSON, headers: headers(cfg, { 'Content-Type': 'application/json' }), body: payload }, ctxOf(cfg, opts, opts.minimalRequestTimeoutMs));
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 404 || looksLikeMissingModel(res)) throw modelMissing(cfg, res.status);
      throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
    }
    const r = replyOf(res.json);
    if (!r) throw unexpected('an Ollama chat answer');
    return { replyChars: r.text.length, finishReason: r.finish, httpStatus: res.status };
  },
  async embed(cfg, inputs, opts) {
    if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose an embedding model first.', { kind: 'model_required' });
    const res = await httpRequest(`${cfg.endpoint}/api/embed`, { ...POST_JSON, headers: headers(cfg, { 'Content-Type': 'application/json' }), body: body({ model: cfg.modelId, input: inputs }) },
      { ...ctxOf(cfg, opts, opts.minimalRequestTimeoutMs), maxBytes: opts.maxBytes ?? 16 * 1024 * 1024 });
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 404 || looksLikeMissingModel(res)) throw modelMissing(cfg, res.status);
      throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
    }
    const j = res.json as { embeddings?: unknown } | undefined;
    if (!j || typeof j !== 'object') throw unexpected('an Ollama embedding answer');
    return validateVectors(j.embeddings, inputs.length);
  }
};

const MISSING_MODEL = /(model[^.]{0,80}(not found|does not exist|unknown|not exist|invalid|not available|no such))|((not found|does not exist|unknown|invalid|no such)[^.]{0,40}model)/i;

export function looksLikeMissingModel(res: HttpResponse): boolean {
  if (![400, 404, 422].includes(res.status)) return false;
  const j = res.json as { error?: { code?: unknown; message?: unknown; type?: unknown } | string } | undefined;
  const code = j && typeof j === 'object' && j.error && typeof j.error === 'object' ? String(j.error.code ?? j.error.type ?? '') : '';
  return /model_not_found|model_not_exist/i.test(code) || MISSING_MODEL.test(res.text.slice(0, 2000));
}

export const openAiCompatibleAdapter: ProviderAdapter = {
  type: 'openai-compatible',
  async probe(cfg, opts) {
    const list = await httpRequest(`${cfg.endpoint}/models`, { headers: headers(cfg) }, ctxOf(cfg, opts));
    if (list.status >= 200 && list.status < 300) {
      const j = list.json as { data?: unknown } | unknown[] | undefined;
      const data = Array.isArray(j) ? j : j && typeof j === 'object' ? (j as { data?: unknown }).data : undefined;
      if (!Array.isArray(data)) throw unexpected('an OpenAI-compatible server');
      const names = data
        .map((m) => (m && typeof m === 'object' ? (m as { id?: unknown }).id : undefined))
        .filter((n): n is string => typeof n === 'string' && n !== '');
      const { models, truncated } = clip(names, cfg);
      return { models, modelsTruncated: truncated, modelFound: cfg.modelId !== '' && names.includes(cfg.modelId), checkedVia: 'list', httpStatus: list.status };
    }
    // A server without a model list (404, 405 or 501 on /models): fall back to ONE minimal chat request, which also proves the model name works.
    if (![404, 405, 501].includes(list.status)) throw statusError(list.status, list.text, list.json, ctxOf(cfg, opts), cfg.endpoint);
    if (cfg.modelId === '') {
      throw new AppError('VALIDATION', 'This server does not list its models. Enter the model name and test again.', { kind: 'model_required' });
    }
    const body = JSON.stringify({ model: cfg.modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false });
    const res = await httpRequest(`${cfg.endpoint}/chat/completions`, { method: 'POST', headers: headers(cfg, { 'Content-Type': 'application/json' }), body }, ctxOf(cfg, opts, opts.minimalRequestTimeoutMs));
    if (res.status >= 200 && res.status < 300) {
      return { models: [], modelsTruncated: false, modelFound: true, checkedVia: 'minimal-request', httpStatus: res.status };
    }
    if (looksLikeMissingModel(res)) {
      throw new AppError('NOT_FOUND', `The server does not know the model "${cfg.modelId}".`, { kind: 'model_missing', status: res.status });
    }
    throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
  },
  async generate(cfg, opts) {
    if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose a model for this connection first.', { kind: 'model_required' });
    const payload = body({ model: cfg.modelId, messages: [{ role: 'user', content: GENERATION_CHECK_PROMPT }], max_tokens: GENERATION_CHECK_MAX_TOKENS, temperature: 0, stream: false });
    const res = await httpRequest(`${cfg.endpoint}/chat/completions`, { ...POST_JSON, headers: headers(cfg, { 'Content-Type': 'application/json' }), body: payload }, ctxOf(cfg, opts, opts.minimalRequestTimeoutMs));
    if (res.status < 200 || res.status >= 300) {
      if (looksLikeMissingModel(res)) throw modelMissing(cfg, res.status);
      throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
    }
    const r = replyOf(res.json);
    if (!r) throw unexpected('an OpenAI-compatible chat answer');
    return { replyChars: r.text.length, finishReason: r.finish, httpStatus: res.status };
  },
  async embed(cfg, inputs, opts) {
    if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose an embedding model first.', { kind: 'model_required' });
    const res = await httpRequest(`${cfg.endpoint}/embeddings`, { ...POST_JSON, headers: headers(cfg, { 'Content-Type': 'application/json' }), body: body({ model: cfg.modelId, input: inputs, encoding_format: 'float' }) },
      { ...ctxOf(cfg, opts, opts.minimalRequestTimeoutMs), maxBytes: opts.maxBytes ?? 16 * 1024 * 1024 });
    if (res.status < 200 || res.status >= 300) {
      if (looksLikeMissingModel(res)) throw modelMissing(cfg, res.status);
      throw statusError(res.status, res.text, res.json, ctxOf(cfg, opts), cfg.endpoint);
    }
    const j = res.json as { data?: unknown } | undefined;
    if (!j || typeof j !== 'object' || !Array.isArray(j.data)) throw unexpected('an OpenAI-compatible embedding answer');
    // The answer may be out of order; `index` says which input a vector belongs to.
    const items = j.data as { index?: unknown; embedding?: unknown }[];
    const ordered: unknown[] = new Array(items.length).fill(undefined);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const at = it && typeof it === 'object' && typeof it.index === 'number' && Number.isInteger(it.index) && it.index >= 0 && it.index < items.length ? it.index : i;
      if (ordered[at] !== undefined) throw unexpected('an OpenAI-compatible embedding answer');
      ordered[at] = it && typeof it === 'object' ? it.embedding : undefined;
    }
    return validateVectors(ordered, inputs.length);
  }
};

export const ADAPTERS: Record<AdapterType, ProviderAdapter> = { ollama: ollamaAdapter, 'openai-compatible': openAiCompatibleAdapter };
