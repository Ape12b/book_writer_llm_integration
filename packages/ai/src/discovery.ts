// Model discovery (refinement NF-05). One explicit, read-only look at a configured address: GET requests only.
// It lists models and, where the runtime EXPLICITLY reports it, which are loaded. It never starts a runtime, fetches or loads a model,
// scans a port or network, or claims that generation or embeddings work. Documentation checked 2026-11-25 (docs/TECH_DECISIONS.md,
// "Model discovery"):
//   OpenAI-compatible list      GET {endpoint}/models                          no loaded state (OpenAI, custom servers, LM Studio's own /v1/models)
//   LM Studio REST v1           GET {origin}/api/v1/models                     `loaded_instances` (array) per model; `type` llm|embedding|decision
//   LM Studio REST v0 (legacy)  GET {origin}/api/v0/models                     `state` loaded|not-loaded per model; `type` llm|vlm|embeddings
//   Ollama                      GET {endpoint}/api/tags   and   GET /api/ps    /api/ps lists the models currently loaded into memory
import {
  AppError, checkEndpoint, credentialProblem, redactSecrets, safeDetail,
  type AdapterType, type DiscoveredModel, type DiscoveryError, type DiscoveryErrorKind, type DiscoveryResult, type LoadedStateSource, type ModelKindHint, type ModelLoadedState
} from '@nocturne/domain';
import { MAX_LISTED_MODELS } from './adapters';
import { httpRequest, statusError, type FetchLike, type HttpResponse } from './http';
import type { ProviderId } from './providers/registry';

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;

export interface DiscoveryTarget {
  adapterType: AdapterType;
  /** Address as typed or stored; it is validated again here. */
  endpoint: string;
  apiKey: string | null;
  /** Only `lm-studio` changes what is asked: it enables LM Studio's documented loaded-state endpoints. */
  presetId?: ProviderId;
}
export interface DiscoveryOptions {
  signal?: AbortSignal;
  /** Total time allowed for the whole discovery (all requests together). */
  timeoutMs?: number;
  fetch?: FetchLike;
}

const KIND_OF: Record<string, ModelKindHint> = { llm: 'llm', vlm: 'vlm', embedding: 'embedding', embeddings: 'embedding', decision: 'decision' };
const kindOf = (v: unknown): ModelKindHint | undefined => (typeof v === 'string' ? KIND_OF[v] : undefined);

interface Reported { loaded: ModelLoadedState; kind?: ModelKindHint }
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** "llama3" and "llama3:latest" are the same Ollama model. Used only to match names between /api/tags and /api/ps. */
const ollamaKey = (n: string): string => (n.includes(':') ? n : `${n}:latest`);

/** Maps a failure to the typed discovery error and says whether something answered. */
export function toDiscoveryError(err: unknown, secrets: readonly string[]): { error: DiscoveryError; reachable: boolean } {
  const e = err instanceof AppError ? err : null;
  const message = safeDetail(e ? e.message : 'The check failed for an unexpected reason.', secrets, 400);
  const status = e && typeof e.details.status === 'number' ? e.details.status : null;
  const sub = e && typeof e.details.kind === 'string' ? e.details.kind : '';
  const make = (kind: DiscoveryErrorKind, reachable: boolean): { error: DiscoveryError; reachable: boolean } => ({ error: { kind, message, httpStatus: status }, reachable });
  switch (e?.code) {
    case 'AUTH': return make('auth_failed', true);
    case 'TIMEOUT': return make('timeout', false);
    case 'CANCELLED': return make('cancelled', false);
    case 'RATE_LIMIT': return make('rate_limited', true);
    case 'PROVIDER_UNAVAILABLE':
      if (['refused', 'dns', 'network', 'closed', 'tls'].includes(sub)) return make('unreachable', false);
      if (sub === 'not_found') return make('not_found', true);
      if (status === 405 || status === 501) return make('unsupported', true); // "method/feature not implemented": this server has no such list
      return make('bad_response', true); // server_error, redirect, too_large, unexpected_response, other statuses
    default: return make('bad_response', false);
  }
}

function openAiIds(json: unknown): string[] | null {
  const data = Array.isArray(json) ? json : isObj(json) ? json.data : undefined;
  if (!Array.isArray(data)) return null;
  const ids = data.map((m) => (isObj(m) ? m.id : undefined)).filter((n): n is string => typeof n === 'string' && n !== '');
  return data.length > 0 && ids.length === 0 ? null : ids;
}
function ollamaNames(json: unknown): string[] | null {
  if (!isObj(json) || !Array.isArray(json.models)) return null;
  return json.models
    .map((m) => (isObj(m) ? (m.name ?? m.model) : undefined))
    .filter((n): n is string => typeof n === 'string' && n !== '');
}

/** LM Studio REST v1: loaded when `loaded_instances` is a non-empty array; the instance ids are also loaded names. Null when the shape is wrong. */
function parseLmStudioV1(json: unknown): Map<string, Reported> | null {
  if (!isObj(json) || !Array.isArray(json.models)) return null;
  const out = new Map<string, Reported>();
  const instanceIds: [string, Reported][] = [];
  for (const m of json.models) {
    if (!isObj(m) || typeof m.key !== 'string' || m.key === '') continue;
    const kind = kindOf(m.type);
    const loaded: ModelLoadedState = Array.isArray(m.loaded_instances) ? m.loaded_instances.length > 0 : 'unknown';
    out.set(m.key, { loaded, ...(kind ? { kind } : {}) });
    if (Array.isArray(m.loaded_instances)) {
      for (const li of m.loaded_instances) if (isObj(li) && typeof li.id === 'string' && li.id !== '') instanceIds.push([li.id, { loaded: true, ...(kind ? { kind } : {}) }]);
    }
  }
  for (const [id, r] of instanceIds) if (!out.has(id)) out.set(id, r);
  return out;
}

/** LM Studio REST v0: `state` loaded | not-loaded. Any other value stays unknown. Null when the shape is wrong. */
function parseLmStudioV0(json: unknown): Map<string, Reported> | null {
  if (!isObj(json) || !Array.isArray(json.data)) return null;
  const out = new Map<string, Reported>();
  for (const m of json.data) {
    if (!isObj(m) || typeof m.id !== 'string' || m.id === '') continue;
    const kind = kindOf(m.type);
    const loaded: ModelLoadedState = m.state === 'loaded' ? true : m.state === 'not-loaded' ? false : 'unknown';
    out.set(m.id, { loaded, ...(kind ? { kind } : {}) });
  }
  return out;
}

const NO_LOADED_STATE_NOTE = 'This kind of server does not say which models are loaded, so the loaded state is unknown. That does not mean a model is not loaded.';

/**
 * Runs one discovery. Never throws for server or network problems: they come back in `error`. Throws a VALIDATION AppError before any
 * request when the address is unusable or a key would travel over plain http beyond this computer.
 */
export async function discoverModels(target: DiscoveryTarget, opts: DiscoveryOptions = {}): Promise<DiscoveryResult> {
  const info = checkEndpoint(target.adapterType, target.endpoint);
  if (!info.ok) throw new AppError('VALIDATION', info.message, { field: 'endpoint' });
  if (target.apiKey) {
    const problem = credentialProblem(info);
    if (problem) throw new AppError('VALIDATION', problem, { field: 'apiKey' });
  }
  const secrets = target.apiKey ? [target.apiKey] : [];
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const deadline = started + timeoutMs;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;
  const get = (url: string): Promise<HttpResponse> =>
    httpRequest(url, { headers }, { fetch: opts.fetch, signal: opts.signal, timeoutMs: Math.max(1, deadline - Date.now()), secrets, sentKey: target.apiKey !== null });
  const ctx = { secrets, sentKey: target.apiKey !== null };
  const finish = (r: Omit<DiscoveryResult, 'endpoint' | 'destination' | 'adapterType' | 'checkedAt' | 'durationMs'>): DiscoveryResult => ({
    ...r, endpoint: info.endpoint, destination: info.destination, adapterType: target.adapterType, checkedAt: new Date().toISOString(), durationMs: Date.now() - started
  });
  const failed = (err: unknown): DiscoveryResult => {
    const { error, reachable } = toDiscoveryError(err, secrets);
    return finish({ reachable, models: [], modelsTruncated: false, loadedStateSource: 'none', loadedStateNote: null, error });
  };
  const clip = (ids: string[]): { ids: string[]; truncated: boolean } => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of ids) {
      const id = redactSecrets(raw.slice(0, 200), secrets);
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
    return { ids: out.slice(0, MAX_LISTED_MODELS), truncated: out.length > MAX_LISTED_MODELS };
  };
  const bad = (what: string): AppError => new AppError('PROVIDER_UNAVAILABLE', `The server answered, but not like ${what}. Check that the server type and address match the server.`, { kind: 'unexpected_response' });

  // 1. The model list: the server's own list, which is what requests use as the model name.
  let ids: string[];
  try {
    const listUrl = target.adapterType === 'ollama' ? `${info.endpoint}/api/tags` : `${info.endpoint}/models`;
    const res = await get(listUrl);
    if (res.status < 200 || res.status >= 300) throw statusError(res.status, res.text, res.json, ctx, info.endpoint);
    const names = target.adapterType === 'ollama' ? ollamaNames(res.json) : openAiIds(res.json);
    if (names === null) throw bad(target.adapterType === 'ollama' ? 'an Ollama server' : 'an OpenAI-compatible server');
    ids = names;
  } catch (err) {
    return failed(err);
  }
  const listed = clip(ids);

  // 2. Loaded state, only from an endpoint that documents it. A failure here never fails the list: the state stays unknown.
  let source: LoadedStateSource = 'none';
  let note: string | null = null;
  let reported: Map<string, Reported> | null = null;
  let stateOf: (id: string) => ModelLoadedState = () => 'unknown';
  const secondary = async (path: string): Promise<HttpResponse> => {
    if (Date.now() >= deadline) throw new AppError('TIMEOUT', 'Time ran out before the loaded state could be read.', { kind: 'timeout' });
    const res = await get(`${new URL(info.endpoint).origin}${path}`);
    if (res.status < 200 || res.status >= 300) throw statusError(res.status, res.text, res.json, ctx, info.endpoint);
    return res;
  };
  try {
    if (target.adapterType === 'ollama') {
      const res = await secondary('/api/ps');
      const running = ollamaNames(res.json);
      if (running === null) throw bad('an Ollama running-models list');
      const set = new Set(running.map(ollamaKey));
      source = '/api/ps';
      stateOf = (id) => set.has(ollamaKey(id));
    } else if (target.presetId === 'lm-studio') {
      let v1: Map<string, Reported> | null = null;
      let v1Problem: unknown = null;
      try {
        v1 = parseLmStudioV1((await secondary('/api/v1/models')).json);
        if (v1 === null) v1Problem = bad('LM Studio\'s model list');
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        v1Problem = err;
      }
      if (v1) { source = '/api/v1/models'; reported = v1; }
      else {
        const sub = v1Problem instanceof AppError ? toDiscoveryError(v1Problem, secrets).error.kind : 'bad_response';
        // Only an older LM Studio (no v1 REST API) is retried on the legacy v0 endpoint; auth, timeout and network problems would repeat.
        if (!['not_found', 'unsupported', 'bad_response'].includes(sub)) throw v1Problem;
        const v0 = parseLmStudioV0((await secondary('/api/v0/models')).json);
        if (v0 === null) throw bad('LM Studio\'s legacy model list');
        source = '/api/v0/models';
        reported = v0;
      }
      const map = reported;
      stateOf = (id) => map.get(id)?.loaded ?? 'unknown';
    } else {
      note = NO_LOADED_STATE_NOTE;
    }
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof AppError && err.code === 'CANCELLED')) return failed(new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' }));
    const why = toDiscoveryError(err, secrets).error;
    source = 'none'; reported = null; stateOf = () => 'unknown';
    note = `The loaded state could not be read (${why.message}) so it is unknown. That does not mean a model is not loaded.`;
  }

  const models: DiscoveredModel[] = listed.ids.map((id) => {
    const kind = reported?.get(id)?.kind;
    return { id, loaded: stateOf(id), ...(kind ? { kindHint: kind } : {}) };
  });
  if (source !== 'none' && note === null && models.some((m) => m.loaded === 'unknown')) {
    note = 'Some models are not in the runtime\'s loaded-state report, so their loaded state is unknown.';
  }
  return finish({ reachable: true, models, modelsTruncated: listed.truncated, loadedStateSource: source, loadedStateNote: note, error: null });
}
