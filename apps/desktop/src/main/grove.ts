// Glue between the stored connections/assistants and the real network tests. Runs in the main process only.
import { randomUUID } from 'node:crypto';
import { ConnectionTester, DEFAULT_DISCOVERY_TIMEOUT_MS, discoverModels, isProviderId, providerOf, type KnowledgeService, type ProviderId } from '@nocturne/ai';
import {
  AppError, assertEndpoint, cleanApiKey, isAdapterType, isUuid,
  type AdapterType, type AssistantView, type ConnectionStatus, type ConnectionView, type CredentialStoreInfo, type DiscoverRequest, type DiscoveryResult
} from '@nocturne/domain';
import type { ConnectionSaveInput, Store } from '@nocturne/storage';

const MAX_CONCURRENT_DISCOVERIES = 3;

/** Used by the command handlers. Nothing here sends manuscript or library content anywhere; the only requests are user-started connection checks with fixed text. */
export class GroveRuntime {
  /** Set once the knowledge service exists. Changes to connections tell it, so requests in flight are re-checked and stopped at once. */
  knowledge: Pick<KnowledgeService, 'reassess' | 'sweep'> | null = null;

  private readonly discoveries = new Map<string, { controller: AbortController; connectionId: string | null }>();

  constructor(private readonly store: Store, readonly tester: ConnectionTester, private readonly discoveryTimeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS) {}

  credentialStore(): Promise<CredentialStoreInfo> {
    return this.store.credentials.info();
  }

  private view(id: string): ConnectionView {
    const connection = this.store.connections.get(id);
    return { connection, status: this.tester.status(connection) };
  }

  listConnections(): ConnectionView[] {
    return this.store.connections.list().map((connection) => ({ connection, status: this.tester.status(connection) }));
  }

  async saveConnection(input: ConnectionSaveInput): Promise<ConnectionView> {
    const saved = await this.store.connections.save(input);
    // Any saved change makes an earlier result untrue: stop a running test and forget the result.
    this.tester.invalidate(saved.id);
    this.abortDiscoveries(saved.id);
    // A request in flight to this connection (indexing, embedding, retrieval) is stopped and its result discarded.
    this.knowledge?.reassess();
    return this.view(saved.id);
  }

  async deleteConnection(id: string): Promise<{ assistantsUpdated: number }> {
    const r = await this.store.connections.delete(id);
    this.tester.forget(id);
    this.abortDiscoveries(id);
    this.knowledge?.reassess();
    return r;
  }

  /** The API key for a request, or the failed status to show when it cannot be read. No request is made in that case. */
  private async keyFor(id: string): Promise<{ c: ReturnType<Store['connections']['get']>; apiKey: string | null } | { failed: ConnectionStatus }> {
    const c = this.store.connections.get(id);
    const missing = 'The API key for this connection is missing. Open the connection and enter the key again.';
    if (c.credential === 'missing') return { failed: this.tester.report(c, 'error', missing, 'STORAGE') };
    if (c.credential !== 'stored') return { c, apiKey: null };
    let apiKey: string | null;
    try {
      apiKey = await this.store.connections.apiKey(id);
    } catch (err) {
      return { failed: this.tester.report(c, 'error', err instanceof AppError ? err.message : 'The stored API key could not be read. Enter it again.', 'STORAGE') };
    }
    return apiKey === null ? { failed: this.tester.report(c, 'error', missing, 'STORAGE') } : { c, apiKey };
  }

  /** A real request to the configured address (model list). Returns the outcome, including failures. It proves discovery only. */
  async testConnection(id: string): Promise<ConnectionStatus> {
    const k = await this.keyFor(id);
    if ('failed' in k) return k.failed;
    const { c, apiKey } = k;
    return this.tester.test({ id: c.id, revision: c.revision, adapterType: c.adapterType, endpoint: c.endpoint, modelId: c.modelId, apiKey });
  }

  /** User-started: one real, tiny generation request with fixed text. */
  async testGeneration(id: string): Promise<ConnectionStatus> {
    const k = await this.keyFor(id);
    if ('failed' in k) return k.failed;
    const { c, apiKey } = k;
    if (c.modelId === '') throw new AppError('VALIDATION', 'Choose a model for this connection and save it first.', { field: 'modelId' });
    return this.tester.testCapability('generation', { id: c.id, revision: c.revision, adapterType: c.adapterType, endpoint: c.endpoint, modelId: c.modelId, apiKey });
  }

  /** User-started: one real embedding request with two fixed phrases to `modelId`. */
  async testEmbedding(id: string, modelId: string): Promise<ConnectionStatus> {
    const m = typeof modelId === 'string' ? modelId.trim() : '';
    if (m === '' || m.length > 200) throw new AppError('VALIDATION', 'Enter the embedding model name to test.', { field: 'modelId' });
    const k = await this.keyFor(id);
    if ('failed' in k) return k.failed;
    const { c, apiKey } = k;
    return this.tester.testCapability('embedding', { id: c.id, revision: c.revision, adapterType: c.adapterType, endpoint: c.endpoint, modelId: c.modelId, apiKey }, m);
  }

  cancelTest(id: string): ConnectionStatus {
    return this.tester.cancel(this.store.connections.get(id));
  }

  // Discovery (NF-05) ---------------------------------------------------------------------------------------------------

  /**
   * Explicit Detect/Refresh. Either a saved connection (its stored key is read here, in the main process) or an unsaved draft (its key is
   * used for this request only: not stored, not logged, not returned). The address goes through the same validation as saving, so a key
   * is never sent over plain http beyond this computer. Only GET requests to that one address; nothing is started, loaded or scanned.
   */
  async discover(req: DiscoverRequest): Promise<DiscoveryResult> {
    const hasSaved = req.connectionId !== undefined;
    if (hasSaved === (req.draft !== undefined)) throw new AppError('VALIDATION', 'Give either a saved connection or the address to check.', { field: 'connectionId' });
    if (req.presetId !== undefined && !isProviderId(req.presetId)) throw new AppError('VALIDATION', 'Unknown provider preset.', { field: 'presetId' });
    // For a draft the form's provider is used. For a saved connection it is IGNORED: the stored provider decides (R1.8), so a reopened
    // or restarted connection asks the same questions as before. Unassigned, custom and openai ask for no loaded state.
    let presetId = req.presetId as ProviderId | undefined;
    const requestId = req.requestId ?? randomUUID();
    if (this.discoveries.has(requestId)) throw new AppError('CONFLICT', 'This discovery is already running. Wait for it or cancel it.', { kind: 'already_running' });
    if (this.discoveries.size >= MAX_CONCURRENT_DISCOVERIES) throw new AppError('CONFLICT', 'Other model lookups are still running. Wait for one to finish.', { kind: 'too_many' });

    const run: { controller: AbortController; connectionId: string | null } = { controller: new AbortController(), connectionId: null };
    this.discoveries.set(requestId, run); // registered before any await so a second call with the same id is refused
    try {
      let adapterType: AdapterType;
      let endpoint: string;
      let apiKey: string | null;
      if (req.connectionId !== undefined) {
        const c = this.store.connections.get(req.connectionId);
        adapterType = c.adapterType; endpoint = c.endpoint; run.connectionId = c.id;
        presetId = providerOf(c.provider) || undefined;
        if (c.credential === 'missing') throw new AppError('STORAGE', 'The API key for this connection is missing. Open the connection and enter the key again.');
        apiKey = c.credential === 'stored' ? await this.store.connections.apiKey(c.id) : null;
        if (c.credential === 'stored' && apiKey === null) throw new AppError('STORAGE', 'The API key for this connection is missing. Open the connection and enter the key again.');
      } else {
        const d = req.draft as { adapterType?: unknown; endpoint?: unknown; apiKey?: unknown };
        if (!isAdapterType(d.adapterType)) throw new AppError('VALIDATION', 'Choose Ollama or an OpenAI-compatible server.', { field: 'adapterType' });
        adapterType = d.adapterType;
        endpoint = assertEndpoint(adapterType, d.endpoint).endpoint;
        apiKey = d.apiKey === undefined || d.apiKey === '' ? null : cleanApiKey(d.apiKey);
      }
      if (presetId === 'lm-studio' && adapterType !== 'openai-compatible') throw new AppError('VALIDATION', 'LM Studio uses the OpenAI-compatible server type.', { field: 'presetId' });

      return await discoverModels({ adapterType, endpoint, apiKey, presetId }, { signal: run.controller.signal, timeoutMs: this.discoveryTimeoutMs });
    } finally {
      this.discoveries.delete(requestId);
    }
  }

  cancelDiscover(requestId: string): { cancelled: boolean } {
    const run = this.discoveries.get(requestId);
    if (!run) return { cancelled: false };
    run.controller.abort();
    return { cancelled: true };
  }

  /** A saved change or deletion makes a running lookup for that connection stale (its key or address may be different now). */
  private abortDiscoveries(connectionId: string): void {
    for (const run of this.discoveries.values()) if (run.connectionId === connectionId) run.controller.abort();
  }

  // Assistants ----------------------------------------------------------------------------------------------------------

  listAssistants(): AssistantView[] {
    return this.store.assistants.listViews();
  }

  assistant(id: string): AssistantView {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid assistant id');
    return this.store.assistants.viewById(id);
  }
}
