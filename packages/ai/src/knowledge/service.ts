// KnowledgeService: indexing jobs, retrieval, citations and the send-time gates (G04 to G07, G10).
//
// The rules this file enforces, in one place:
// - Nothing is sent to an embedding service unless one is configured (default: none), the assistant's approval covers the source
//   and part with its current chat connection, and the user confirmed that the source may travel as far as the embedding service.
//   `AssistantRepository.authorizeSend` decides, reading stored state every time.
// - The check runs BEFORE extraction/retrieval, IMMEDIATELY BEFORE every network send, and again when the answer arrives (a result
//   that arrives after a revocation or a changed model/endpoint is discarded, not stored or used). `SendGuard` does this and aborts
//   the in-flight request when something it depends on changed.
// - Vectors of different embedding models or lengths are never compared: an index records the embedding identity and dimension, and a
//   changed model marks it "needs rebuild".
// - Retrieved text is data. It reaches a model only through `buildGroundedPrompt` (see prompt.ts), after `gateContext` re-checked it.
import {
  AppError, INDEX_LIMITS, RUNNING_STATES, embeddingIdentity, untestedCapability, limitationMessage, locatorLabel, partLabel, safeDetail, unitKeyOf,
  type AdapterType, type AssistantView, type Citation, type CitationTarget, type CitationResolution, type Destination, type EmbeddingView, type ExtractionLimitation,
  type GrantPart, type IndexDisplayState, type IndexSourceRef, type IndexUnitView, type RetrievalResult, type RetrievedPassage, type SkipReason, type SourceLocator
} from '@nocturne/domain';
import type { IndexUnitRow, Store } from '@nocturne/storage';
import { ADAPTERS, type ProviderAdapter } from '../adapters';
import type { FetchLike } from '../http';
import type { ConnectionTester } from '../tester';
import { chunkBlocks } from './chunker';
import { extractSource, type ExtractorDeps } from './extract';
import { buildGroundedPrompt, type GroundedPrompt } from './prompt';
import { TopK, cosine, decodeVector, encodeVector, normalizeVector } from './vectors';

export interface KnowledgeDeps {
  store: Store;
  epub: ExtractorDeps['epub'];
  docx: ExtractorDeps['docx'];
  pdf: ExtractorDeps['pdf'];
  /** Used only to show the embedding capability the user verified. Never makes a request. */
  tester?: Pick<ConnectionTester, 'status'>;
  fetch?: FetchLike;
  adapters?: Record<AdapterType, ProviderAdapter>;
  /** Time for one embedding request. */
  timeoutMs?: number;
  /** Pause before retry number `attempt` (1-based). Tests pass 0. */
  retryDelayMs?: (attempt: number) => number;
  batchSize?: number;
  maxRetries?: number;
  /** Overrides INDEX_LIMITS.maxChunksPerUnit (tests). */
  maxChunks?: number;
  /** Passages scoring below this are not offered (cosine of normalized vectors; a heuristic, not tuned per model). */
  minScore?: number;
}

/** The embedding service as it is right now, resolved from stored settings. */
export interface EmbeddingTarget {
  connectionId: string;
  connectionRevision: number;
  configRevision: number;
  adapterType: AdapterType;
  endpoint: string;
  modelId: string;
  apiKey: string | null;
  destination: Destination;
  identity: string;
}

const reqOf = (r: IndexSourceRef) => ({ kind: r.kind, targetId: r.targetId, ...(r.part ? { part: r.part } : {}) });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Everything one request depends on, captured when it started. `check()` is called right before each send and when an answer
 * arrives; it throws (and aborts the in-flight request) when the embedding choice, its connection, the destination or any of the
 * request's source approvals changed. Reads stored state each time, so it cannot be fooled by stale UI.
 */
export class SendGuard {
  invalid: AppError | null = null;
  readonly controller = new AbortController();
  constructor(private readonly svc: KnowledgeService, private readonly profileId: string, readonly refs: readonly IndexSourceRef[], private readonly captured: EmbeddingTarget) {}

  get signal(): AbortSignal { return this.controller.signal; }

  check(): void {
    if (this.invalid) throw this.invalid;
    try {
      this.svc.verifyTarget(this.captured);
      for (const r of this.refs) this.svc.deps.store.assistants.authorizeSend(this.profileId, reqOf(r), this.captured.destination);
    } catch (e) {
      this.invalid = e instanceof AppError ? e : new AppError('STORAGE', 'The permission check failed.', {});
      this.controller.abort();
      throw this.invalid;
    }
  }
}

interface Job {
  key: string;
  ref: IndexSourceRef;
  profileId: string;
  controller: AbortController;
  guard: SendGuard | null;
  userCancelled: boolean;
  promise: Promise<void>;
  /** Resolves promise. */
  settle: () => void;
  start: () => void;
}

export interface RetrieveOptions { topK?: number; signal?: AbortSignal }

export class KnowledgeService {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: Job[] = [];
  private active = 0;
  private readonly retrievals = new Set<SendGuard>();
  private readonly adapters: Record<AdapterType, ProviderAdapter>;

  constructor(readonly deps: KnowledgeDeps) {
    this.adapters = deps.adapters ?? ADAPTERS;
  }

  private get store(): Store { return this.deps.store; }
  private get maxChunks(): number { return this.deps.maxChunks ?? INDEX_LIMITS.maxChunksPerUnit; }

  /** Startup: jobs that were running when the app stopped are marked failed, with their staged work kept for resuming. */
  recover(): number { return this.store.knowledge.recoverInterrupted(); }

  /** Abort everything in flight (app shutdown). */
  dispose(): void {
    for (const j of this.jobs.values()) j.controller.abort();
    for (const g of this.retrievals) g.controller.abort();
  }

  // ---- embedding service --------------------------------------------------------------------------------------------------

  /** The embedding service, or null when none is configured (nothing may be sent). Throws when it is configured but unusable. */
  async target(): Promise<EmbeddingTarget | null> {
    const cfg = this.store.knowledge.embeddingConfig();
    if (cfg.connectionId === null) return null;
    let c;
    try { c = this.store.connections.get(cfg.connectionId); } catch { throw new AppError('NOT_FOUND', 'The embedding connection no longer exists. Choose another in the Knowledge tab.', { kind: 'embedding_connection_missing' }); }
    if (cfg.modelId === '') throw new AppError('VALIDATION', 'Choose an embedding model in the Knowledge tab.', { kind: 'embedding_model_missing' });
    let apiKey: string | null = null;
    if (c.credential === 'missing') throw new AppError('AUTH', 'The API key of the embedding connection is missing. Open the connection and enter it again.', { kind: 'credential_missing' });
    if (c.credential === 'stored') apiKey = await this.store.connections.apiKey(c.id);
    return {
      connectionId: c.id, connectionRevision: c.revision, configRevision: cfg.revision, adapterType: c.adapterType, endpoint: c.endpoint, modelId: cfg.modelId,
      apiKey, destination: c.destination, identity: embeddingIdentity(c.adapterType, c.endpoint, cfg.modelId)
    };
  }

  /** Throws when the embedding choice or its connection is not what `t` captured. Synchronous: stored state only. */
  verifyTarget(t: EmbeddingTarget): void {
    const cfg = this.store.knowledge.embeddingConfig();
    if (cfg.revision !== t.configRevision || cfg.connectionId !== t.connectionId || cfg.modelId !== t.modelId) {
      throw new AppError('CONFLICT', 'The embedding model was changed, so this request was stopped and its result discarded. Nothing more was sent.', { kind: 'request_invalidated', reason: 'embedding_changed' });
    }
    let c;
    try { c = this.store.connections.get(t.connectionId); } catch {
      throw new AppError('CONFLICT', 'The embedding connection was deleted, so this request was stopped and its result discarded.', { kind: 'request_invalidated', reason: 'connection_gone' });
    }
    if (c.revision !== t.connectionRevision || embeddingIdentity(c.adapterType, c.endpoint, cfg.modelId) !== t.identity || c.destination !== t.destination) {
      throw new AppError('CONFLICT', 'The embedding connection was changed (address, server type or key), so this request was stopped and its result discarded. Nothing more was sent.', { kind: 'request_invalidated', reason: 'connection_changed' });
    }
  }

  async embeddingView(): Promise<EmbeddingView> {
    const config = this.store.knowledge.embeddingConfig();
    let connection: EmbeddingView['connection'] = null;
    let missing = false;
    let capability: EmbeddingView['capability'] = untestedCapability('embedding');
    if (config.connectionId !== null) {
      try {
        const c = this.store.connections.get(config.connectionId);
        connection = { id: c.id, name: c.name, adapterType: c.adapterType, endpoint: c.endpoint, destination: c.destination };
        const cap = this.deps.tester?.status(c).capabilities.embedding;
        if (cap && cap.model === config.modelId) capability = cap;
      } catch { missing = true; }
    }
    return { config, connection, identity: connection ? embeddingIdentity(connection.adapterType, connection.endpoint, config.modelId) : null, capability, connectionMissing: missing };
  }

  /** Called after anything that could change what a pending request may do. Aborts requests whose guard no longer passes. */
  reassess(): void {
    for (const j of this.jobs.values()) { try { j.guard?.check(); } catch { /* the job's own handler reports it */ } }
    for (const g of this.retrievals) { try { g.check(); } catch { /* the retrieval's own handler reports it */ } }
  }

  // ---- listing ----------------------------------------------------------------------------------------------------------------

  /** The sources an assistant is approved for, as index units, with their live state. */
  async units(profileId: string): Promise<IndexUnitView[]> {
    const view = this.store.assistants.viewById(profileId);
    let target: EmbeddingTarget | null = null;
    let targetError: AppError | null = null;
    try { target = await this.target(); } catch (e) { targetError = e instanceof AppError ? e : null; }
    const out: IndexUnitView[] = [];
    for (const g of [...view.scope.effective, ...view.scope.needsConfirmation]) {
      const refs: IndexSourceRef[] = g.kind === 'libraryItem' ? [{ kind: 'libraryItem', targetId: g.targetId, part: null }] : g.parts.map((p) => ({ kind: 'project' as const, targetId: g.targetId, part: p }));
      for (const ref of refs) out.push(this.unitView(profileId, view, ref, target, targetError));
    }
    return out;
  }

  private blocked(profileId: string, view: AssistantView, ref: IndexSourceRef, target: EmbeddingTarget | null, targetError: AppError | null): { reason: string | null; confirm: Destination | null } {
    if (view.connection === null) return { reason: 'Choose a model connection for this assistant first. Approvals only apply relative to a connection.', confirm: null };
    if (targetError) return { reason: targetError.message, confirm: null };
    if (target === null) return { reason: 'No embedding service is configured, so nothing is sent. Choose an embedding connection and model above first.', confirm: null };
    try {
      this.store.assistants.authorizeSend(profileId, reqOf(ref), target.destination);
    } catch (e) {
      if (e instanceof AppError) return { reason: e.message, confirm: e.details.kind === 'embedding_confirmation_required' ? (e.details.destination as Destination) : null };
      throw e;
    }
    return { reason: null, confirm: null };
  }

  private unitView(profileId: string, view: AssistantView, ref: IndexSourceRef, target: EmbeddingTarget | null, targetError: AppError | null): IndexUnitView {
    const key = unitKeyOf(ref);
    const row = this.store.knowledge.unit(ref);
    const title = this.store.knowledge.sourceTitle(ref) ?? 'Removed source';
    const live = this.jobs.has(key);
    const now = this.store.knowledge.fingerprint(ref);
    let state: IndexDisplayState = 'not_indexed';
    if (row) {
      if (RUNNING_STATES.includes(row.state) && live) state = row.state as IndexDisplayState;
      else if (row.activeGeneration !== null) {
        if (now === null) state = 'missing';
        else if (target && row.embeddingIdentity !== target.identity) state = 'incompatible';
        else if (row.fingerprint !== now) state = 'stale';
        else state = 'ready';
      } else if (RUNNING_STATES.includes(row.state)) state = 'failed'; // a running state without a live job: stopped unexpectedly
      else state = row.state as IndexDisplayState;
    } else if (now === null) state = 'missing';
    const b = this.blocked(profileId, view, ref, target, targetError);
    const lim = row?.limitation ?? null;
    return {
      key, ref, title, partLabel: partLabel(ref), state, jobState: row?.state ?? null,
      progress: row && RUNNING_STATES.includes(row.state) && live ? { done: row.done, total: row.total } : row && row.total > 0 && row.state !== 'ready' ? { done: row.done, total: row.total } : null,
      chunkCount: row?.chunkCount ?? 0, embeddingIdentity: row?.embeddingIdentity ?? null, dimension: row?.dimension ?? null, indexedAt: row?.indexedAt ?? null,
      limitation: lim, limitationMessage: lim ? limitationMessage(lim, row?.limitationCount ?? undefined) : null,
      error: row?.errorMessage ? { code: row.errorCode ?? 'STORAGE', message: row.errorMessage } : null,
      hasIndex: row?.activeGeneration !== null && row?.activeGeneration !== undefined,
      blockedReason: live ? null : b.reason,
      needsEmbeddingConfirmation: live ? null : b.confirm
    };
  }

  // ---- indexing -----------------------------------------------------------------------------------------------------------------

  /**
   * Starts (or resumes) indexing of one approved source part in the background. Authorization and the embedding service are checked
   * here BEFORE anything is read or sent, and again before every batch. `rebuild` throws away partial work and re-embeds everything.
   */
  async startIndex(profileId: string, ref: IndexSourceRef, o: { rebuild?: boolean } = {}): Promise<IndexUnitView> {
    const view = this.store.assistants.viewById(profileId);
    const target = await this.target();
    if (target === null) throw new AppError('PERMISSION', 'No embedding service is configured, so nothing is sent. Choose an embedding connection and model first.', { kind: 'embedding_not_configured' });
    this.store.assistants.authorizeSend(profileId, reqOf(ref), target.destination); // throws PERMISSION with a reason the UI can act on
    const key = unitKeyOf(ref);
    if (this.jobs.has(key)) return this.unitView(profileId, view, ref, target, null);
    const unit = this.store.knowledge.ensureUnit(ref);
    if (o.rebuild) this.store.knowledge.discardStaging(unit.id);
    this.store.knowledge.patchUnit(unit.id, { state: 'queued', done: 0, total: 0, errorCode: null, errorMessage: null, limitation: null, limitationCount: null });
    const controller = new AbortController();
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    const job: Job = {
      key, ref, profileId, controller, guard: null, userCancelled: false, promise, settle: resolve,
      start: () => { void this.runJob(job, target).finally(() => { this.active--; this.jobs.delete(key); resolve(); this.pump(); }); }
    };
    this.jobs.set(key, job);
    this.queue.push(job);
    this.pump();
    return this.unitView(profileId, this.store.assistants.viewById(profileId), ref, target, null);
  }

  private pump(): void {
    while (this.active < INDEX_LIMITS.maxConcurrentJobs && this.queue.length > 0) {
      const j = this.queue.shift()!;
      this.active++;
      j.start();
    }
  }

  /** Waits until the job for this source part (if any) has ended. For tests and shutdown. */
  async whenIdle(ref?: IndexSourceRef): Promise<void> {
    if (ref) { await this.jobs.get(unitKeyOf(ref))?.promise; return; }
    while (this.jobs.size > 0) await Promise.all([...this.jobs.values()].map((j) => j.promise));
  }

  /** Stops indexing of a source part. Partial work stays and is reused next time unless the source or model changed. */
  cancelIndex(ref: IndexSourceRef): void {
    const key = unitKeyOf(ref);
    const job = this.jobs.get(key);
    if (!job) return;
    job.userCancelled = true;
    const qi = this.queue.indexOf(job);
    if (qi >= 0) {
      this.queue.splice(qi, 1);
      const u = this.store.knowledge.unit(ref);
      if (u) this.store.knowledge.patchUnit(u.id, { state: 'cancelled' });
      this.jobs.delete(key);
      job.settle();
      return;
    }
    job.controller.abort();
  }

  /** Deletes the index of a source part (chunks and vectors). Never touches the source itself. */
  removeIndex(ref: IndexSourceRef): void {
    this.cancelIndex(ref);
    this.store.knowledge.deleteUnit(ref);
  }

  /** After a revoke, forget or delete: indexes nobody is approved for any more are removed. Retrieval already excludes them. */
  sweep(): number { return this.store.knowledge.sweepUnapproved(); }

  private async runJob(job: Job, target: EmbeddingTarget): Promise<void> {
    const kn = this.store.knowledge;
    const unit = kn.unit(job.ref);
    if (!unit) return;
    const guard = new SendGuard(this, job.profileId, [job.ref], target);
    job.guard = guard;
    // Cancelling the job or invalidating the guard aborts the same signal.
    job.controller.signal.addEventListener('abort', () => guard.controller.abort(), { once: true });
    const signal = guard.signal;
    const fail = (code: string, message: string, extra: { limitation?: ExtractionLimitation | null; limitationCount?: number | null } = {}): void =>
      kn.patchUnit(unit.id, { state: 'failed', errorCode: code, errorMessage: safeDetail(message, target.apiKey ? [target.apiKey] : [], 500), ...extra });
    try {
      kn.patchUnit(unit.id, { state: 'extracting', done: 0, total: 0 });
      guard.check();
      let fp = kn.fingerprint(job.ref);
      if (fp === null) { fail('NOT_FOUND', limitationMessage('source_missing'), { limitation: 'source_missing' }); return; }
      let extracted = await extractSource(this.deps, job.ref, signal);
      const fp2 = kn.fingerprint(job.ref);
      if (fp2 !== fp) {
        // The source changed while it was being read: read it once more, then give up rather than index a mix.
        fp = fp2;
        if (fp === null) { fail('NOT_FOUND', limitationMessage('source_missing'), { limitation: 'source_missing' }); return; }
        extracted = await extractSource(this.deps, job.ref, signal);
        if (kn.fingerprint(job.ref) !== fp) { fail('CONFLICT', 'The source kept changing while it was being read, so nothing was indexed. Try again when you are not editing it.'); return; }
      }
      guard.check();
      const chunks = chunkBlocks(extracted.blocks);
      if (chunks.length === 0) {
        const lim: ExtractionLimitation = extracted.limitation && extracted.limitation !== 'some_pages_without_text' ? extracted.limitation : 'empty';
        fail('UNSUPPORTED_FORMAT', limitationMessage(lim, extracted.limitationCount ?? undefined), { limitation: lim, limitationCount: extracted.limitationCount });
        return;
      }
      if (chunks.length > this.maxChunks) {
        fail('CONTEXT_LIMIT', limitationMessage('too_many_chunks'), { limitation: 'too_many_chunks', limitationCount: chunks.length });
        return;
      }
      const staging = kn.beginStaging(unit.id, fp, target.identity);
      kn.trimStaging(unit.id, staging.generation, chunks.length);
      const todo = chunks.filter((c) => staging.done.get(c.ordinal) !== c.textHash);
      let dimension = staging.dimension;
      let doneCount = chunks.length - todo.length;
      kn.patchUnit(unit.id, { state: 'embedding', done: doneCount, total: chunks.length });
      const batch = this.deps.batchSize ?? INDEX_LIMITS.batchSize;
      for (let i = 0; i < todo.length; i += batch) {
        if (signal.aborted) throw new AppError('CANCELLED', 'Indexing was cancelled.', { kind: 'cancelled' });
        const part = todo.slice(i, i + batch);
        const vectors = await this.embed(target, part.map((c) => c.text), guard);
        guard.check(); // the answer arrived: if anything changed meanwhile it is discarded here, never stored
        const dim = vectors[0]!.length;
        if (dimension !== null && dim !== dimension) throw new AppError('PROVIDER_UNAVAILABLE', `The embedding model returned vectors of ${dim} numbers after earlier ones of ${dimension}. Vectors of different lengths are never mixed, so indexing stopped. Use "Rebuild".`, { kind: 'dimension_changed' });
        dimension = dim;
        kn.stageChunks(unit.id, staging.generation, part.map((c, k) => ({ ordinal: c.ordinal, ref: c.ref, sectionTitle: c.sectionTitle, text: c.text, textHash: c.textHash, locator: c.locator, vector: encodeVector(normalizeVector(vectors[k]!)) })));
        doneCount += part.length;
        kn.patchUnit(unit.id, { done: doneCount });
      }
      guard.check(); // last look before the index becomes usable
      kn.commitStaging(unit.id, staging.generation, {
        identity: target.identity, dimension: dimension!, fingerprint: fp, chunkCount: chunks.length,
        limitation: extracted.limitation, limitationCount: extracted.limitationCount
      });
    } catch (err) {
      const g = guard.invalid;
      if (g) {
        // Permission or model changed mid-job. Content of a source that is no longer approved is not kept.
        if (g.code === 'PERMISSION') kn.discardStaging(unit.id);
        fail(g.code, g.message);
      } else if (err instanceof AppError && err.code === 'CANCELLED') {
        kn.patchUnit(unit.id, { state: 'cancelled', errorCode: null, errorMessage: null });
      } else if (err instanceof AppError) {
        fail(err.code, err.message);
      } else {
        fail('STORAGE', 'Indexing failed for an unexpected reason: ' + safeDetail(err, target.apiKey ? [target.apiKey] : [], 200));
      }
    }
  }

  /** One embedding request with bounded retries. The guard is checked before every attempt, so a retry never sends after a change. */
  private async embed(target: EmbeddingTarget, texts: readonly string[], guard: SendGuard): Promise<number[][]> {
    const max = this.deps.maxRetries ?? INDEX_LIMITS.maxRetries;
    const adapter = this.adapters[target.adapterType];
    for (let attempt = 0; ; attempt++) {
      guard.check(); // IMMEDIATELY before the request leaves
      try {
        return await adapter.embed({ endpoint: target.endpoint, modelId: target.modelId, apiKey: target.apiKey }, texts,
          { signal: guard.signal, timeoutMs: this.deps.timeoutMs ?? 60_000, minimalRequestTimeoutMs: this.deps.timeoutMs ?? 120_000, fetch: this.deps.fetch });
      } catch (e) {
        if (guard.invalid) throw guard.invalid;
        const kind = e instanceof AppError && typeof e.details.kind === 'string' ? e.details.kind : '';
        const retryable = e instanceof AppError && (e.code === 'RATE_LIMIT' || e.code === 'TIMEOUT' || (e.code === 'PROVIDER_UNAVAILABLE' && ['closed', 'network', 'server_error'].includes(kind)));
        if (!retryable || attempt >= max) throw e;
        await sleep(this.deps.retryDelayMs ? this.deps.retryDelayMs(attempt + 1) : 500 * 2 ** attempt);
      }
    }
  }

  // ---- retrieval --------------------------------------------------------------------------------------------------------------

  /**
   * Finds passages for `query` among the sources the assistant may use right now. Order: scope check, embedding-service check
   * (BEFORE the query leaves), query embedding, scored search over fresh chunks of compatible indexes, then the scope is checked
   * AGAIN and anything no longer allowed is dropped. Only the query text is sent, and only to the embedding service.
   */
  async retrieve(profileId: string, queryRaw: string, o: RetrieveOptions = {}): Promise<RetrievalResult> {
    const query = typeof queryRaw === 'string' ? queryRaw.replace(/\s+/g, ' ').trim() : '';
    if (query === '') throw new AppError('VALIDATION', 'Type a question first.', { field: 'query' });
    if (query.length > INDEX_LIMITS.maxQueryChars) throw new AppError('VALIDATION', `The question can have at most ${INDEX_LIMITS.maxQueryChars} characters.`, { field: 'query' });
    const topK = Math.min(INDEX_LIMITS.maxTopK, Math.max(1, Math.floor(o.topK ?? INDEX_LIMITS.topK)));
    const base = { query, profileId, retrievedAt: new Date().toISOString() };
    const target = await this.target();
    if (target === null) throw new AppError('PERMISSION', 'No embedding service is configured, so nothing can be searched or sent. Choose an embedding connection and model first.', { kind: 'embedding_not_configured' });

    const view = this.store.assistants.viewById(profileId);
    const skipped: SkipReason[] = [];
    const usable: { ref: IndexSourceRef; unit: IndexUnitRow; title: string }[] = [];
    for (const g of [...view.scope.effective, ...view.scope.needsConfirmation]) {
      const refs: IndexSourceRef[] = g.kind === 'libraryItem' ? [{ kind: 'libraryItem', targetId: g.targetId, part: null }] : g.parts.map((p) => ({ kind: 'project' as const, targetId: g.targetId, part: p as GrantPart }));
      for (const ref of refs) {
        const title = g.targetTitle ?? 'Removed source';
        try {
          this.store.assistants.authorizeSend(profileId, reqOf(ref), target.destination);
        } catch (e) {
          if (e instanceof AppError && e.details.kind === 'embedding_confirmation_required') skipped.push({ kind: 'needs_confirmation', source: ref, title, destination: target.destination });
          else skipped.push({ kind: 'not_approved', source: ref, title });
          continue;
        }
        const unit = this.store.knowledge.unit(ref);
        if (!unit || unit.activeGeneration === null) { skipped.push({ kind: 'not_indexed', source: ref, title }); continue; }
        if (unit.embeddingIdentity !== target.identity) { skipped.push({ kind: 'incompatible', source: ref, title }); continue; }
        usable.push({ ref, unit, title });
      }
    }
    if (usable.length === 0) {
      return { ...base, embeddingIdentity: target.identity, passages: [], skipped, insufficient: true, summary: this.explainNone(skipped) };
    }

    const guard = new SendGuard(this, profileId, usable.map((u) => u.ref), target);
    this.retrievals.add(guard);
    const onAbort = (): void => guard.controller.abort();
    o.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      guard.check();
      const [qv] = await this.embed(target, [query], guard);
      guard.check(); // answer arrived: a revocation or model change meanwhile discards it
      const q = normalizeVector(qv!);
      const top = new TopK<{ chunkId: string; unit: IndexUnitRow; title: string }>(topK);
      const fresh = new Map<string, boolean>();
      const staleCount = new Map<string, number>();
      const minScore = this.deps.minScore ?? 0.1;
      for (const u of usable) {
        if (u.unit.dimension !== q.length) { skipped.push({ kind: 'incompatible', source: u.ref, title: u.title }); continue; }
        for (const c of this.store.knowledge.activeChunks(u.unit.id)) {
          const rk = `${c.ref.kind}:${c.ref.id}:${c.ref.revision}`;
          let ok = fresh.get(rk);
          if (ok === undefined) { ok = this.store.knowledge.refState(c.ref).state === 'ok'; fresh.set(rk, ok); }
          if (!ok) { staleCount.set(unitKeyOf(u.ref), (staleCount.get(unitKeyOf(u.ref)) ?? 0) + 1); continue; }
          if (!c.vector) continue;
          const v = decodeVector(c.vector, u.unit.dimension);
          if (!v) continue;
          const score = cosine(q, v);
          if (score >= minScore) top.push(score, { chunkId: c.id, unit: u.unit, title: u.title });
        }
      }
      for (const u of usable) {
        const n = staleCount.get(unitKeyOf(u.ref));
        if (n) skipped.push({ kind: 'stale_excluded', source: u.ref, title: u.title, chunks: n });
      }
      // Final scope check: whatever was revoked while the search ran is dropped before anything is returned.
      guard.check();
      const passages: RetrievedPassage[] = [];
      for (const { score, item } of top.result()) {
        const hit = this.store.knowledge.activeChunk(item.chunkId);
        if (!hit) continue;
        const ref = hit.unit.ref;
        try { this.store.assistants.authorizeSend(profileId, reqOf(ref), target.destination); } catch { continue; }
        const citation = this.makeCitation(hit.chunk, hit.unit, passages.length + 1);
        if (citation.resolution !== 'resolved') continue;
        passages.push({ citation, score, text: hit.chunk.text });
      }
      const insufficient = passages.length === 0;
      return {
        ...base, embeddingIdentity: target.identity, passages, skipped, insufficient,
        summary: insufficient ? 'No passage in the approved, indexed sources matched this question well enough. The assistant must say so instead of citing anything.' + this.skipNote(skipped)
          : `${passages.length} passage${passages.length === 1 ? '' : 's'} found.${this.skipNote(skipped)}`
      };
    } catch (err) {
      if (guard.invalid) throw guard.invalid;
      throw err;
    } finally {
      this.retrievals.delete(guard);
      o.signal?.removeEventListener('abort', onAbort);
    }
  }

  private skipNote(skipped: readonly SkipReason[]): string {
    const n = skipped.length;
    return n === 0 ? '' : ` ${n} approved source${n === 1 ? ' was' : 's were'} not searched (see the list).`;
  }

  private explainNone(skipped: readonly SkipReason[]): string {
    if (skipped.length === 0) return 'This assistant has no approved sources. Approve a project or book in the Assistants tab first.';
    const c = (k: SkipReason['kind']): number => skipped.filter((s) => s.kind === k).length;
    const parts: string[] = [];
    if (c('not_indexed')) parts.push(`${c('not_indexed')} not indexed yet`);
    if (c('incompatible')) parts.push(`${c('incompatible')} indexed with another embedding model (rebuild needed)`);
    if (c('needs_confirmation')) parts.push(`${c('needs_confirmation')} waiting for your confirmation to send to the embedding service`);
    if (c('not_approved')) parts.push(`${c('not_approved')} not currently allowed`);
    return `Nothing was searched: ${parts.join(', ')}.`;
  }

  // ---- citations ---------------------------------------------------------------------------------------------------------------

  /** Checks a stored chunk against the live source. Nothing is assumed: a changed revision is stale, a gone source is missing. */
  private resolveChunk(ref: { kind: 'document' | 'lore' | 'note' | 'source'; id: string; revision: number }): { resolution: CitationResolution; reason: string | null } {
    const s = this.store.knowledge.refState(ref);
    if (s.state === 'missing') {
      return { resolution: 'missing', reason: ref.kind === 'source' ? 'The book or its stored file is no longer in the Library.' : 'This text was deleted or its project was removed.' };
    }
    if (s.state === 'stale') {
      return { resolution: 'stale', reason: `The source changed after it was indexed (indexed at revision ${ref.revision}, now ${s.revision}). The passage may read differently now; rebuild the index to refresh it.` };
    }
    return { resolution: 'resolved', reason: null };
  }

  private makeCitation(chunk: { id: string; ref: { kind: 'document' | 'lore' | 'note' | 'source'; id: string; revision: number }; sectionTitle: string; text: string; textHash: string; locator: SourceLocator }, unit: IndexUnitRow, n: number): Citation {
    const r = this.resolveChunk(chunk.ref);
    return {
      id: chunk.id, n, source: unit.ref, sourceTitle: this.store.knowledge.sourceTitle(unit.ref) ?? 'Removed source', sourceId: chunk.ref.id, sourceRevision: chunk.ref.revision,
      contentHash: chunk.textHash, sectionTitle: chunk.sectionTitle, locationLabel: locatorLabel(chunk.locator, chunk.sectionTitle),
      excerpt: chunk.text.replace(/\s+/g, ' ').slice(0, INDEX_LIMITS.excerptChars), locator: chunk.locator, resolution: r.resolution, reason: r.reason
    };
  }

  /** Re-checks one cited passage right now and says where to open it. Never invents a location: a gone source returns `none` with the reason. */
  openCitation(chunkId: string): CitationTarget {
    const hit = this.store.knowledge.activeChunk(chunkId);
    if (!hit) throw new AppError('NOT_FOUND', 'This passage is no longer in the index (the source was re-indexed or removed).', { kind: 'chunk_gone' });
    const citation = this.makeCitation(hit.chunk, hit.unit, 1);
    const loc = hit.chunk.locator;
    if (citation.resolution === 'missing') return { citation, open: { to: 'none', why: citation.reason ?? 'The source is missing.' } };
    switch (loc.kind) {
      case 'epub': case 'pdf': case 'docx': {
        const item = this.store.knowledge.itemOfSource(loc.sourceId);
        if (!item) return { citation: { ...citation, resolution: 'missing', reason: 'The book is no longer in the Library.' }, open: { to: 'none', why: 'The book is no longer in the Library.' } };
        return { citation, open: { to: 'reader', itemId: item.itemId, locator: loc } };
      }
      case 'manuscript': return { citation, open: { to: 'writing', projectId: loc.projectId, tab: 'manuscript', recordId: loc.documentId, blockId: loc.blockId === '_' ? null : loc.blockId, quote: loc.quote } };
      case 'lore': return { citation, open: { to: 'writing', projectId: loc.projectId, tab: 'lore', recordId: loc.entryId, blockId: null, quote: loc.quote } };
      case 'note': return { citation, open: { to: 'writing', projectId: loc.projectId, tab: 'brainstorm', recordId: loc.noteId, blockId: null, quote: loc.quote } };
    }
  }

  // ---- the gate before a chat model ----------------------------------------------------------------------------------------------

  /**
   * Run this IMMEDIATELY before passages are put into a prompt for the chat model (Task 13a calls it). It re-checks, from stored
   * state, that the assistant may still use each passage's source with its CURRENT chat connection, and that each passage is still
   * fresh; anything else is withheld. Nothing retrieved earlier is trusted.
   */
  gateContext(profileId: string, passages: readonly RetrievedPassage[]): { allowed: RetrievedPassage[]; withheld: { id: string; reason: string }[] } {
    const allowed: RetrievedPassage[] = [];
    const withheld: { id: string; reason: string }[] = [];
    for (const p of passages) {
      try {
        this.store.assistants.authorize(profileId, reqOf(p.citation.source));
      } catch (e) {
        withheld.push({ id: p.citation.id, reason: e instanceof AppError ? e.message : 'Not allowed.' });
        continue;
      }
      const hit = this.store.knowledge.activeChunk(p.citation.id);
      if (!hit || hit.chunk.textHash !== p.citation.contentHash) { withheld.push({ id: p.citation.id, reason: 'The passage is no longer in the index.' }); continue; }
      const r = this.resolveChunk(hit.chunk.ref);
      if (r.resolution !== 'resolved') { withheld.push({ id: p.citation.id, reason: r.reason ?? 'The source changed.' }); continue; }
      allowed.push(p);
    }
    return { allowed, withheld };
  }

  /** Gate, then build the messages. Retrieved text goes only into the user message as quoted data (see prompt.ts). */
  buildPrompt(profileId: string, question: string, passages: readonly RetrievedPassage[], o: { nonce?: string } = {}): GroundedPrompt & { withheld: { id: string; reason: string }[] } {
    const { allowed, withheld } = this.gateContext(profileId, passages);
    const profile = this.store.assistants.get(profileId);
    const built = buildGroundedPrompt({
      instructions: profile.instructions, role: profile.role, question, nonce: o.nonce,
      passages: allowed.map((p) => ({ n: p.citation.n, id: p.citation.id, sourceTitle: p.citation.sourceTitle, locationLabel: p.citation.locationLabel, text: p.text }))
    });
    return { ...built, withheld };
  }
}
