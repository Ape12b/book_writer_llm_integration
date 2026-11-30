// User-started connection tests and the honest status they produce (G01, G02). Results live in memory only.
import {
  AppError, safeDetail, untestedCapabilities, untestedCapability,
  type AdapterType, type CapabilityKind, type CapabilityResult, type ConnectionCapabilities, type ConnectionStatus, type ErrorCode
} from '@nocturne/domain';
import { ADAPTERS, EMBEDDING_CHECK_INPUTS, type AdapterProbe, type ProviderAdapter } from './adapters';
import type { FetchLike } from './http';

export interface TestTarget {
  id: string;
  revision: number;
  adapterType: AdapterType;
  endpoint: string;
  modelId: string;
  apiKey: string | null;
}

export interface TesterOptions {
  fetch?: FetchLike;
  /** Time allowed for contacting the server and reading its model list. */
  timeoutMs?: number;
  /** Time allowed for the one minimal request used when a server has no model list. */
  minimalRequestTimeoutMs?: number;
  /** At most this many tests run at once (G10). */
  maxConcurrent?: number;
  adapters?: Record<AdapterType, ProviderAdapter>;
}

export const DEFAULT_TEST_TIMEOUT_MS = 10_000;
export const DEFAULT_MINIMAL_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_CONCURRENT_TESTS = 3;

interface Run { controller: AbortController; reason: 'cancel' | 'invalidate' | null; revision: number }

const base = (t: { id: string; revision: number }): Pick<ConnectionStatus, 'connectionId' | 'connectionRevision' | 'httpStatus' | 'models' | 'modelsTruncated' | 'checkedVia' | 'durationMs' | 'errorCode' | 'testedAt' | 'capabilities'> => ({
  connectionId: t.id, connectionRevision: t.revision, httpStatus: null, models: [], modelsTruncated: false, checkedVia: null, durationMs: null, errorCode: null, testedAt: null,
  capabilities: untestedCapabilities()
});

/** What the model-list request alone established. It says nothing about generation or embeddings. */
function discoveryOf(s: Omit<ConnectionStatus, 'capabilities'>): CapabilityResult {
  const common = { kind: 'discovery' as const, testedAt: s.testedAt, durationMs: s.durationMs, errorCode: s.errorCode, model: '', dimension: null };
  if (s.state === 'testing') return { ...common, state: 'testing', detail: 'Asking the server for its models…' };
  if (s.testedAt === null) return untestedCapability('discovery');
  if (s.checkedVia === 'minimal-request') return { ...common, state: 'unsupported', detail: 'This server has no model list, so models cannot be discovered. The generation check below used one real request instead.' };
  if (s.state === 'available' || s.state === 'model_missing' || (s.state === 'unconfigured' && s.errorCode === null)) {
    return { ...common, state: 'verified', detail: s.detail };
  }
  return { ...common, state: 'failed', detail: s.detail };
}

/** What a saved connection shows before any test in this session. */
export function defaultStatus(c: { id: string; revision: number; modelId: string }): ConnectionStatus {
  return c.modelId === ''
    ? { ...base(c), state: 'unconfigured', detail: 'No model is chosen yet. Test the connection to see which models the server offers, then pick one.' }
    : { ...base(c), state: 'untested', detail: 'Not tested in this session. Press Test connection to check it.' };
}

export class ConnectionTester {
  private readonly statuses = new Map<string, ConnectionStatus>();
  private readonly runs = new Map<string, Run>();
  /** Generation and embedding results (memory only), valid for one connection revision. */
  private readonly caps = new Map<string, { revision: number; generation?: CapabilityResult; embedding?: CapabilityResult }>();
  private readonly capRuns = new Map<string, Run>();
  private readonly opts: Required<Omit<TesterOptions, 'fetch'>> & { fetch?: FetchLike };

  constructor(opts: TesterOptions = {}) {
    this.opts = {
      fetch: opts.fetch,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
      minimalRequestTimeoutMs: opts.minimalRequestTimeoutMs ?? DEFAULT_MINIMAL_REQUEST_TIMEOUT_MS,
      maxConcurrent: opts.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_TESTS,
      adapters: opts.adapters ?? ADAPTERS
    };
  }

  /** The current status of a saved connection. A result for an older revision is ignored: a changed connection is untested again. */
  status(c: { id: string; revision: number; modelId: string }): ConnectionStatus {
    const s = this.statuses.get(c.id);
    const cur = s && s.connectionRevision === c.revision ? s : defaultStatus(c);
    return { ...cur, capabilities: this.capabilitiesOf(c, cur) };
  }

  private capabilitiesOf(c: { id: string; revision: number }, s: ConnectionStatus): ConnectionCapabilities {
    const stored = this.caps.get(c.id);
    const mine = stored && stored.revision === c.revision ? stored : null;
    const pick = (k: 'generation' | 'embedding'): CapabilityResult => (this.capRuns.has(`${c.id}:${k}`)
      ? { ...untestedCapability(k), state: 'testing', detail: k === 'generation' ? 'Sending one tiny request to the model…' : 'Asking the embedding model for two vectors…' }
      : mine?.[k] ?? untestedCapability(k));
    return { discovery: discoveryOf(s), generation: pick('generation'), embedding: pick('embedding') };
  }

  isTesting(id: string): boolean {
    return this.runs.has(id) || this.capRuns.has(`${id}:generation`) || this.capRuns.has(`${id}:embedding`);
  }

  /** Stops a running test and forgets the result. Used when the connection was edited or deleted. */
  invalidate(id: string): void {
    const run = this.runs.get(id);
    if (run) { run.reason = 'invalidate'; run.controller.abort(); }
    for (const k of ['generation', 'embedding'] as const) {
      const r = this.capRuns.get(`${id}:${k}`);
      if (r) { r.reason = 'invalidate'; r.controller.abort(); }
    }
    this.statuses.delete(id);
    this.caps.delete(id);
  }

  /** Records a failure found before any request was made (for example a stored key that cannot be read). No network call happens. */
  report(c: { id: string; revision: number; modelId: string }, state: ConnectionStatus['state'], detail: string, errorCode: ErrorCode | null, secrets: readonly string[] = []): ConnectionStatus {
    const s: ConnectionStatus = { ...base(c), state, detail: safeDetail(detail, secrets, 500), errorCode, testedAt: new Date().toISOString() };
    this.statuses.set(c.id, s);
    return s;
  }

  /** Forgets the stored result of a deleted connection. */
  forget(id: string): void {
    this.invalidate(id);
  }

  /** Cancels a running test. The connection goes back to "Not tested". */
  cancel(c: { id: string; revision: number; modelId: string }): ConnectionStatus {
    const run = this.runs.get(c.id);
    if (run) { run.reason = 'cancel'; run.controller.abort(); }
    for (const k of ['generation', 'embedding'] as const) {
      const r = this.capRuns.get(`${c.id}:${k}`);
      if (r) { r.reason = 'cancel'; r.controller.abort(); }
    }
    return this.status(c);
  }

  /** Runs a real test. Resolves with the outcome, including failures; rejects only when a test cannot be started. */
  async test(t: TestTarget): Promise<ConnectionStatus> {
    if (this.runs.has(t.id)) throw new AppError('CONFLICT', 'A test of this connection is already running. Wait for it or cancel it.', { kind: 'already_testing' });
    if (this.runs.size >= this.opts.maxConcurrent) throw new AppError('CONFLICT', 'Other connection tests are still running. Wait for one to finish.', { kind: 'too_many_tests' });
    const run: Run = { controller: new AbortController(), reason: null, revision: t.revision };
    this.runs.set(t.id, run);
    const started = Date.now();
    this.statuses.set(t.id, { ...base(t), state: 'testing', detail: 'Contacting the server…' });
    const secrets = t.apiKey ? [t.apiKey] : [];
    let result: ConnectionStatus;
    try {
      const probe = await this.opts.adapters[t.adapterType].probe(
        { endpoint: t.endpoint, modelId: t.modelId, apiKey: t.apiKey },
        { signal: run.controller.signal, timeoutMs: this.opts.timeoutMs, minimalRequestTimeoutMs: this.opts.minimalRequestTimeoutMs, fetch: this.opts.fetch }
      );
      result = this.fromProbe(t, probe, Date.now() - started);
    } catch (err) {
      result = this.fromError(t, err, Date.now() - started, secrets);
    } finally {
      if (this.runs.get(t.id) === run) this.runs.delete(t.id);
    }
    if (run.reason === 'invalidate') {
      // The connection changed while the test ran: the answer belongs to an older configuration and is dropped.
      return defaultStatus(t);
    }
    if (run.reason === 'cancel') {
      result = { ...defaultStatus(t), detail: 'The test was cancelled. Nothing was changed.', errorCode: 'CANCELLED' };
    }
    this.statuses.set(t.id, result);
    // A server without a model list was checked with one real generation request, which is a generation result too.
    if (result.state === 'available' && result.checkedVia === 'minimal-request') {
      this.setCap(t, 'generation', {
        kind: 'generation', state: 'verified', model: t.modelId, dimension: null, errorCode: null, testedAt: result.testedAt, durationMs: result.durationMs,
        detail: 'The one minimal request used instead of a model list was answered by the model.'
      });
    }
    return this.status(t);
  }

  private setCap(t: { id: string; revision: number }, kind: 'generation' | 'embedding', r: CapabilityResult): void {
    const cur = this.caps.get(t.id);
    const keep = cur && cur.revision === t.revision ? cur : { revision: t.revision };
    this.caps.set(t.id, { ...keep, [kind]: r });
  }

  /**
   * A user-started check that goes beyond discovery. `generation` sends one tiny fixed request to the chosen model. `embedding` sends
   * two short fixed phrases to `embeddingModelId` and checks that vectors of one consistent length come back. Only fixed text is sent,
   * never book or manuscript content. Cancellable with `cancel`; the result is dropped if the connection changes meanwhile.
   */
  async testCapability(kind: 'generation' | 'embedding', t: TestTarget, embeddingModelId = ''): Promise<ConnectionStatus> {
    const key = `${t.id}:${kind}`;
    if (this.capRuns.has(key)) throw new AppError('CONFLICT', 'This check is already running. Wait for it or cancel it.', { kind: 'already_testing' });
    if (this.runs.size + this.capRuns.size >= this.opts.maxConcurrent) throw new AppError('CONFLICT', 'Other connection tests are still running. Wait for one to finish.', { kind: 'too_many_tests' });
    const model = kind === 'embedding' ? embeddingModelId : t.modelId;
    const run: Run = { controller: new AbortController(), reason: null, revision: t.revision };
    this.capRuns.set(key, run);
    const started = Date.now();
    const secrets = t.apiKey ? [t.apiKey] : [];
    const cfg = { endpoint: t.endpoint, modelId: model, apiKey: t.apiKey };
    const ropts = { signal: run.controller.signal, timeoutMs: this.opts.timeoutMs, minimalRequestTimeoutMs: this.opts.minimalRequestTimeoutMs, fetch: this.opts.fetch };
    const shownModel = safeDetail(model, secrets, 120);
    let result: CapabilityResult;
    try {
      const adapter = this.opts.adapters[t.adapterType];
      if (kind === 'generation') {
        const g = await adapter.generate(cfg, ropts);
        const finish = g.finishReason ? `, finish reason: ${safeDetail(g.finishReason, secrets, 40)}` : '';
        result = {
          kind, state: 'verified', model, dimension: null, errorCode: null, testedAt: new Date().toISOString(), durationMs: Date.now() - started,
          detail: `The model "${shownModel}" answered one real request (HTTP ${g.httpStatus}, ${g.replyChars} characters${finish}).`
        };
      } else {
        const v = await adapter.embed(cfg, EMBEDDING_CHECK_INPUTS, ropts);
        result = {
          kind, state: 'verified', model, dimension: v[0]!.length, errorCode: null, testedAt: new Date().toISOString(), durationMs: Date.now() - started,
          detail: `The model "${shownModel}" returned ${v.length} vectors of ${v[0]!.length} numbers each.`
        };
      }
    } catch (err) {
      const e = err instanceof AppError ? err : null;
      result = {
        kind, state: 'failed', model, dimension: null, errorCode: e?.code ?? 'PROVIDER_UNAVAILABLE', testedAt: new Date().toISOString(), durationMs: Date.now() - started,
        detail: e ? safeDetail(e.message, secrets, 500) : 'The check failed for an unexpected reason: ' + safeDetail(err, secrets, 200)
      };
    } finally {
      if (this.capRuns.get(key) === run) this.capRuns.delete(key);
    }
    if (run.reason === 'invalidate') return this.status(t);
    if (run.reason === 'cancel') {
      const cur = this.caps.get(t.id);
      if (cur && cur.revision === t.revision) delete cur[kind]; // a cancelled check leaves no result
      return { ...this.status(t), errorCode: 'CANCELLED' };
    }
    this.setCap(t, kind, result);
    return this.status(t);
  }

  private fromProbe(t: TestTarget, p: AdapterProbe, durationMs: number): ConnectionStatus {
    const common = { ...base(t), testedAt: new Date().toISOString(), durationMs, httpStatus: p.httpStatus, models: p.models, modelsTruncated: p.modelsTruncated, checkedVia: p.checkedVia };
    const count = p.models.length + (p.modelsTruncated ? '+' : '');
    if (t.modelId === '') {
      return { ...common, state: 'unconfigured', detail: p.models.length > 0 ? `The server answered and offers ${count} model${p.models.length === 1 ? '' : 's'}. Choose one, save, and test again.` : 'The server answered but reported no models. Load or install a model in the runtime, then test again.' };
    }
    if (p.modelFound) {
      return {
        ...common, state: 'available',
        detail: p.checkedVia === 'list'
          ? `The server answered and lists the model "${safeDetail(t.modelId, t.apiKey ? [t.apiKey] : [], 120)}".`
          : `This server has no model list. One minimal request with the model "${safeDetail(t.modelId, t.apiKey ? [t.apiKey] : [], 120)}" succeeded.`
      };
    }
    return {
      ...common, state: 'model_missing',
      detail: `The server answered, but it does not list the model "${safeDetail(t.modelId, t.apiKey ? [t.apiKey] : [], 120)}". It offers ${count} model${p.models.length === 1 ? '' : 's'}. Nocturne never fetches models; choose a listed one or add the model in the runtime.`
    };
  }

  private fromError(t: TestTarget, err: unknown, durationMs: number, secrets: readonly string[]): ConnectionStatus {
    const common = { ...base(t), testedAt: new Date().toISOString(), durationMs };
    if (!(err instanceof AppError)) {
      return { ...common, state: 'error', errorCode: 'PROVIDER_UNAVAILABLE', detail: 'The test failed for an unexpected reason: ' + safeDetail(err, secrets, 200) };
    }
    const detail = safeDetail(err.message, secrets, 500);
    const kind = typeof err.details.kind === 'string' ? err.details.kind : '';
    const httpStatus = typeof err.details.status === 'number' ? err.details.status : null;
    const errorCode: ErrorCode = err.code;
    const make = (state: ConnectionStatus['state']): ConnectionStatus => ({ ...common, state, errorCode, httpStatus, detail });
    switch (err.code) {
      case 'AUTH': return make('auth_failed');
      case 'TIMEOUT': return make('unreachable');
      case 'CANCELLED': return make('untested');
      case 'VALIDATION': return { ...common, state: 'unconfigured', errorCode, detail };
      case 'NOT_FOUND': return make(kind === 'model_missing' ? 'model_missing' : 'error');
      case 'PROVIDER_UNAVAILABLE': return make(['refused', 'dns', 'network', 'closed'].includes(kind) ? 'unreachable' : 'error');
      default: return make('error');
    }
  }
}
