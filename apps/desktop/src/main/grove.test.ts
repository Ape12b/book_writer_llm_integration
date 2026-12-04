// Grove commands through the same dispatch path the renderer uses. The HTTP server and the cipher are MOCKS
// (see packages/ai/src/tester.mock-http.test.ts and tests/integration/grove.test.ts for the same labelling).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionTester, KnowledgeService } from '@nocturne/ai';
import { DEFAULT_ASSISTANT_ID,isCommandName,type AssistantView,type CommandName,type ConnectionStatus,type ConnectionView,type DiscoveryResult,type Result } from '@nocturne/domain';
import { openStore, type SecretCipher, type Store } from '@nocturne/storage';
import { createCommands, dispatch, type CommandContext } from './commands';
import { GroveRuntime } from './grove';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); vi.restoreAllMocks(); });

const KEY = ['sk', 'cmd', 'Qw8Er7Ty6Ui5Op4As3Df2Gh1'].join('-');

const cipher: SecretCipher = {
  isAvailable: async () => true,
  encrypt: async (p) => Buffer.from(p, 'utf8').map((b) => b ^ 0x33),
  decrypt: async (d) => ({ text: Buffer.from(Buffer.from(d).map((b) => b ^ 0x33)).toString('utf8'), reEncrypt: false }),
  describe: () => 'MOCK cipher'
};

async function mockServer(handler: (auth: string | undefined, url: string) => { status: number; body: unknown }): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const r = handler(req.headers.authorization, req.url ?? '');
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nocturne-grove-'));
  const store: Store = openStore(join(root, 'data'), { cipher });
  const grove = new GroveRuntime(store, new ConnectionTester({ timeoutMs: 2000 }));
  const knowledge = new KnowledgeService({ store, epub: {} as never, docx: {} as never, pdf: {} as never });
  grove.knowledge = knowledge;
  // Grove handlers use only `store` and `grove`; the other context members belong to other tasks.
  const commands = createCommands({ store, grove, knowledge, appInfo: () => ({ appVersion: 't', electron: '', chrome: '', node: '', platform: 'test' }) } as unknown as CommandContext);
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const call = <T = unknown>(name: CommandName, payload?: unknown) => dispatch(commands, name, payload) as Promise<Result<T>>;
  return { root, store, grove, call };
}
const code = (r: Result<unknown>): string => (r.ok ? 'ok' : r.error.code);
function ok<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}

describe('connection commands', () => {
  it('permits the default-assistant command through the native IPC allowlist and dispatches it without contacting a model',async()=>{
    const t=setup(),server=await mockServer(()=>({status:200,body:{data:[]}}));
    const connection=ok(await t.call<ConnectionView>('connection:save',{name:'Configured mock',adapterType:'openai-compatible',endpoint:server.url+'/v1',modelId:'saved-chat-model'}));
    // Same allowlist gate used by the native ipcMain handler in index.ts.
    const command:unknown='assistant:ensureDefault';
    expect(isCommandName(command)).toBe(true);expect(isCommandName('fs:read')).toBe(false);
    if(!isCommandName(command))throw new Error('Default assistant is unreachable through native IPC');
    const view=ok(await t.call<AssistantView>(command));
    expect(view.profile.id).toBe(DEFAULT_ASSISTANT_ID);expect(view.connection?.id).toBe(connection.connection.id);expect(view.effectiveModelId).toBe('saved-chat-model');expect(view.profile.grants).toEqual([]);expect(server.seen).toEqual([]);
  });
  it('validates untrusted payloads and never echoes the key', async () => {
    const t = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = [
      { name: 'x', adapterType: 'anthropic', endpoint: 'https://a.example', apiKey: KEY },
      { name: 'x', adapterType: 'openai-compatible', endpoint: 'ftp://127.0.0.1', apiKey: KEY },
      { name: 'x', adapterType: 'openai-compatible', endpoint: 'http://user:pw@127.0.0.1:1/v1', apiKey: KEY },
      { name: 'x', adapterType: 'openai-compatible', endpoint: 'http://192.168.0.4/v1', apiKey: KEY }, // key over plain http beyond this computer
      { name: 'x', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:1/v1', apiKey: 'has spaces ' + KEY },
      { name: ' ', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:1/v1', apiKey: KEY }
    ];
    for (const b of bad) {
      const r = await t.call('connection:save', b);
      expect(code(r), JSON.stringify({ ...b, apiKey: '…' })).toBe('VALIDATION');
      expect(JSON.stringify(r)).not.toContain(KEY);
      expect(JSON.stringify(r)).not.toContain('Qw8Er7Ty6Ui5');
    }
    expect(code(await t.call('connection:test', { id: 'nope' }))).toBe('VALIDATION');
    expect(code(await t.call('connection:test', { id: '00000000-0000-4000-8000-000000000000' }))).toBe('NOT_FOUND');
    expect(code(await t.call('connection:save', null))).toBe('VALIDATION');
    expect(ok(await t.call<ConnectionView[]>('connection:list'))).toEqual([]);
    // Logging only ever names the command and the code.
    expect(err.mock.calls.flat().join(' ')).not.toMatch(/Qw8Er7Ty6Ui5|sk-cmd/);
  });

  it('saves, tests for real, resets on edit, and never returns the key', async () => {
    const t = setup();
    const m = await mockServer((auth) => (auth === `Bearer ${KEY}` ? { status: 200, body: { data: [{ id: 'm1' }] } } : { status: 401, body: { error: { message: 'bad' } } }));
    const saved = ok(await t.call<ConnectionView>('connection:save', { name: 'Mock', adapterType: 'openai-compatible', endpoint: m.url + '/v1', modelId: 'm1', apiKey: KEY }));
    expect(saved.connection).toMatchObject({ destination: 'loopback', credential: 'stored', revision: 1 });
    expect(saved.status.state).toBe('untested');
    expect(m.seen).toEqual([]); // saving never contacts the server
    const tested = ok(await t.call<ConnectionStatus>('connection:test', { id: saved.connection.id }));
    expect(tested.state).toBe('available');
    expect(m.seen).toEqual(['GET /v1/models']);
    expect(ok(await t.call<ConnectionView[]>('connection:list'))[0]!.status.state).toBe('available');
    // Editing resets the result: the old test is not true of the new configuration.
    const edited = ok(await t.call<ConnectionView>('connection:save', { id: saved.connection.id, expectedRevision: 1, name: 'Mock', adapterType: 'openai-compatible', endpoint: m.url + '/v1', modelId: 'm2' }));
    expect(edited.status.state).toBe('untested');
    expect(edited.connection.credential).toBe('stored');
    const everything = JSON.stringify([saved, tested, edited, await t.call('connection:list'), await t.call('grove:credentialStore')]);
    expect(everything).not.toContain(KEY);
    expect(ok(await t.call<{ available: boolean }>('grove:credentialStore')).available).toBe(true);
  });

  it('reports a wrong key as "sign-in failed" without leaking it', async () => {
    const t = setup();
    const m = await mockServer((auth) => ({ status: 401, body: { error: { message: `Incorrect API key: ${auth?.slice(7)}` } } }));
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Mock', adapterType: 'openai-compatible', endpoint: m.url + '/v1', modelId: 'm1', apiKey: KEY }));
    const s = ok(await t.call<ConnectionStatus>('connection:test', { id: c.connection.id }));
    expect(s.state).toBe('auth_failed');
    expect(JSON.stringify(s)).not.toContain(KEY);
  });

  it('reports a lost or unreadable key without contacting the server', async () => {
    const t = setup();
    const m = await mockServer(() => ({ status: 200, body: { data: [{ id: 'm1' }] } }));
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Mock', adapterType: 'openai-compatible', endpoint: m.url + '/v1', modelId: 'm1', apiKey: KEY }));
    writeFileSync(join(t.store.dataDir, 'secrets', `${c.connection.id}.bin`), 'garbage');
    const unreadable = ok(await t.call<ConnectionStatus>('connection:test', { id: c.connection.id }));
    expect(unreadable).toMatchObject({ state: 'error', errorCode: 'STORAGE' });
    expect(unreadable.detail).toMatch(/cannot be read/);
    rmSync(join(t.store.dataDir, 'secrets', `${c.connection.id}.bin`));
    const missing = ok(await t.call<ConnectionStatus>('connection:test', { id: c.connection.id }));
    expect(missing.detail).toMatch(/missing/);
    expect(m.seen).toEqual([]);
  });

  it('can cancel a test that is waiting for a silent server, and a second test is refused meanwhile', async () => {
    const t = setup();
    const silent = createServer(() => { /* never answers */ });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => { silent.closeAllConnections(); silent.close(() => r()); }));
    const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1`;
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Silent', adapterType: 'openai-compatible', endpoint: url, modelId: 'm' }));
    const running = t.call<ConnectionStatus>('connection:test', { id: c.connection.id });
    await new Promise((r) => setTimeout(r, 100));
    expect(code(await t.call('connection:test', { id: c.connection.id }))).toBe('CONFLICT');
    ok(await t.call('connection:cancelTest', { id: c.connection.id }));
    expect(ok(await running)).toMatchObject({ state: 'untested', errorCode: 'CANCELLED' });
  });

  it('deletes a connection with its key', async () => {
    const t = setup();
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Gone', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434', apiKey: KEY }));
    const a = ok(await t.call<AssistantView>('assistant:save', { name: 'Uses it', connectionId: c.connection.id }));
    expect(ok(await t.call<{ assistantsUpdated: number }>('connection:delete', { id: c.connection.id })).assistantsUpdated).toBe(1);
    expect(ok(await t.call<AssistantView[]>('assistant:list'))[0]!.connection).toBeNull();
    expect(a.profile.connectionId).toBe(c.connection.id);
  });
});

describe('assistant commands', () => {
  it('creates, merges partial edits, duplicates and deletes', async () => {
    const t = setup();
    const made = ok(await t.call<AssistantView>('assistant:save', { name: 'Helper', role: 'Roles', instructions: 'Do the thing', temperature: 0.5 }));
    expect(made.profile).toMatchObject({ name: 'Helper', temperature: 0.5, revision: 1 });
    expect(made.scope.effective).toEqual([]);
    const renamed = ok(await t.call<AssistantView>('assistant:save', { id: made.profile.id, expectedRevision: 1, name: 'Helper 2' }));
    expect(renamed.profile).toMatchObject({ name: 'Helper 2', role: 'Roles', instructions: 'Do the thing', temperature: 0.5, revision: 2 });
    expect(code(await t.call('assistant:save', { id: made.profile.id, expectedRevision: 1, name: 'Stale' }))).toBe('CONFLICT');
    expect(code(await t.call('assistant:save', { name: '' }))).toBe('VALIDATION');
    expect(code(await t.call('assistant:save', { name: 'x', temperature: 9 }))).toBe('VALIDATION');
    const copy = ok(await t.call<AssistantView>('assistant:duplicate', { id: made.profile.id }));
    expect(copy.profile.name).toBe('Copy of Helper 2');
    expect(ok(await t.call<AssistantView[]>('assistant:addStarters'))).toHaveLength(5);
    expect(ok(await t.call<AssistantView[]>('assistant:addStarters'))).toHaveLength(5);
    ok(await t.call('assistant:delete', { id: copy.profile.id }));
    expect(ok(await t.call<AssistantView[]>('assistant:list'))).toHaveLength(4);
  });

  it('enforces source approvals and destination confirmation in the service, not in the UI', async () => {
    const t = setup();
    const hosted = ok(await t.call<ConnectionView>('connection:save', { name: 'Hosted', adapterType: 'openai-compatible', endpoint: 'https://api.example.com/v1', modelId: 'big' }));
    const a = ok(await t.call<AssistantView>('assistant:save', { name: 'Cloud', connectionId: hosted.connection.id }));
    expect(a.connection).toMatchObject({ destination: 'online' });
    const project = t.store.projects.create({ title: 'Secret novel' }).project;
    const refused = await t.call('assistant:grant', { profileId: a.profile.id, kind: 'project', targetId: project.id, parts: ['manuscript'] });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error).toMatchObject({ code: 'PERMISSION', details: { kind: 'confirmation_required', destination: 'online' } });
    const granted = ok(await t.call<AssistantView>('assistant:grant', { profileId: a.profile.id, kind: 'project', targetId: project.id, parts: ['manuscript'], confirmDestination: 'online' }));
    expect(granted.scope.effective.map((g) => g.targetTitle)).toEqual(['Secret novel']);
    const revoked = ok(await t.call<AssistantView>('assistant:revoke', { grantId: granted.profile.grants[0]!.id }));
    expect(revoked.scope.effective).toEqual([]);
    expect(revoked.scope.revoked).toHaveLength(1);
    expect(code(await t.call('assistant:grant', { profileId: a.profile.id, kind: 'libraryItem', targetId: project.id, confirmDestination: 'online' }))).toBe('NOT_FOUND');
    expect(code(await t.call('assistant:confirmScope', { profileId: a.profile.id, destination: 'sky' }))).toBe('VALIDATION');
  });
});

// Refinement NF-05: `connection:discover` through the same dispatch path. The servers are MOCKS.
describe('connection:discover', () => {
  const RID = '11111111-1111-4111-8111-111111111111';
  it('rejects invalid requests before any request is made, without echoing a key', async () => {
    const t = setup();
    const m = await mockServer(() => ({ status: 200, body: { data: [{ id: 'm1' }] } }));
    const draft = { adapterType: 'openai-compatible', endpoint: m.url + '/v1' };
    const bad: unknown[] = [
      {}, // neither a connection nor a draft
      { connectionId: '00000000-0000-4000-8000-000000000000', draft }, // both
      { draft: { ...draft, adapterType: 'anthropic' } },
      { draft: { ...draft, endpoint: 'ftp://127.0.0.1/v1' } },
      { draft: { ...draft, endpoint: 'http://192.168.0.4/v1', apiKey: KEY } }, // key over plain http beyond this computer
      { draft: { ...draft, apiKey: 'has spaces ' + KEY } },
      { draft, presetId: 'not-a-preset' },
      { draft: { adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434' }, presetId: 'lm-studio' },
      { draft, requestId: 'nope' },
      'text'
    ];
    for (const b of bad) {
      const r = await t.call('connection:discover', b);
      expect(code(r), JSON.stringify(b)).toBe('VALIDATION');
      expect(JSON.stringify(r)).not.toContain(KEY);
      expect(JSON.stringify(r)).not.toContain('Qw8Er7Ty6Ui5');
    }
    expect(code(await t.call('connection:discover', { connectionId: '00000000-0000-4000-8000-000000000000' }))).toBe('NOT_FOUND');
    expect(m.seen).toEqual([]);
  });

  it('discovers with a saved connection using its stored key, and the key never appears in the result', async () => {
    const t = setup();
    const m = await mockServer((auth, url) => (auth !== `Bearer ${KEY}` ? { status: 401, body: {} }
      : url === '/v1/models' ? { status: 200, body: { data: [{ id: 'chat-a' }, { id: 'embed-a' }] } }
        : url === '/api/v1/models' ? { status: 200, body: { models: [{ type: 'llm', key: 'chat-a', loaded_instances: [{ id: 'chat-a' }] }, { type: 'embedding', key: 'embed-a', loaded_instances: [] }] } }
          : { status: 404, body: {} }));
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'LM', adapterType: 'openai-compatible', provider: 'lm-studio', endpoint: m.url + '/v1', apiKey: KEY }));
    const r = ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id }));
    expect(r.models).toEqual([{ id: 'chat-a', loaded: true, kindHint: 'llm' }, { id: 'embed-a', loaded: false, kindHint: 'embedding' }]);
    expect(r).toMatchObject({ reachable: true, loadedStateSource: '/api/v1/models', error: null });
    expect(JSON.stringify(r)).not.toContain(KEY);
    // Discovery does not change what the connection says about itself: no capability was established.
    const after = ok(await t.call<ConnectionView[]>('connection:list'))[0]!.status;
    expect(after.capabilities.discovery.state).toBe('untested');
    expect(after.capabilities.generation.state).toBe('untested');
    expect(after.capabilities.embedding.state).toBe('untested');
    expect(m.seen).toEqual(['GET /v1/models', 'GET /api/v1/models']);
  });

  // R1.8: a saved connection is asked about what it STORES, whatever the request says, and nothing is guessed from the address.
  describe('by id uses the stored provider (MOCK servers)', () => {
    const lmStudioBody = { models: [{ type: 'llm', key: 'chat-a', loaded_instances: [{ id: 'chat-a' }] }, { type: 'embedding', key: 'embed-a', loaded_instances: [] }] };
    const handler = (url: string): { status: number; body: unknown } =>
      url === '/v1/models' ? { status: 200, body: { data: [{ id: 'chat-a' }, { id: 'embed-a' }] } }
        : url === '/api/v1/models' ? { status: 200, body: lmStudioBody }
          : url === '/api/ps' ? { status: 200, body: { models: [{ name: 'chat-a:latest' }] } }
            : url === '/api/tags' ? { status: 200, body: { models: [{ name: 'chat-a:latest' }, { name: 'embed-a:latest' }] } }
              : { status: 404, body: {} };

    it('lm-studio asks LM Studio for the loaded state, even if the request names another provider', async () => {
      const t = setup();
      const m = await mockServer((_a, url) => handler(url));
      const c = ok(await t.call<ConnectionView>('connection:save', { name: 'LM', adapterType: 'openai-compatible', provider: 'lm-studio', endpoint: m.url + '/v1' }));
      const r = ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id, presetId: 'custom' }));
      expect(r).toMatchObject({ loadedStateSource: '/api/v1/models', models: [{ id: 'chat-a', loaded: true }, { id: 'embed-a', loaded: false }] });
      expect(m.seen).toContain('GET /api/v1/models');
    });

    it('openai, custom and unassigned report every model as unknown and never call an LM Studio endpoint, even when the request says lm-studio', async () => {
      const t = setup();
      const m = await mockServer((_a, url) => handler(url));
      for (const provider of ['openai', 'custom', undefined] as const) {
        const c = ok(await t.call<ConnectionView>('connection:save', { name: `P-${provider ?? 'none'}`, adapterType: 'openai-compatible', ...(provider ? { provider } : {}), endpoint: m.url + '/v1' }));
        expect(c.connection.provider).toBe(provider ?? 'unassigned');
        m.seen.length = 0;
        const r = ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id, presetId: 'lm-studio' }));
        expect(r, String(provider)).toMatchObject({ loadedStateSource: 'none', models: [{ id: 'chat-a', loaded: 'unknown' }, { id: 'embed-a', loaded: 'unknown' }] });
        expect(m.seen, String(provider)).toEqual(['GET /v1/models']);
      }
    });

    it('ollama reads /api/ps through the native server type', async () => {
      const t = setup();
      const m = await mockServer((_a, url) => handler(url));
      const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Oll', adapterType: 'ollama', provider: 'ollama', endpoint: m.url }));
      const r = ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id }));
      expect(r).toMatchObject({ loadedStateSource: '/api/ps', models: [{ id: 'chat-a:latest', loaded: true }, { id: 'embed-a:latest', loaded: false }] });
    });

    it('follows the saved value after an edit: assigning lm-studio turns loaded state on, and unsaved form values are not used', async () => {
      const t = setup();
      const m = await mockServer((_a, url) => handler(url));
      const c = ok(await t.call<ConnectionView>('connection:save', { name: 'LM', adapterType: 'openai-compatible', endpoint: m.url + '/v1' }));
      expect(ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id })).loadedStateSource).toBe('none');
      ok(await t.call<ConnectionView>('connection:save', { id: c.connection.id, expectedRevision: 1, name: 'LM', adapterType: 'openai-compatible', provider: 'lm-studio', endpoint: m.url + '/v1' }));
      expect(ok(await t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id })).loadedStateSource).toBe('/api/v1/models');
    });

    it('rejects a provider that does not match the server type with a typed VALIDATION error through the command', async () => {
      const t = setup();
      const bad = await t.call('connection:save', { name: 'Bad', adapterType: 'ollama', provider: 'lm-studio', endpoint: 'http://127.0.0.1:11434' });
      expect(code(bad)).toBe('VALIDATION');
      expect(!bad.ok && bad.error.details).toMatchObject({ field: 'provider', kind: 'provider_mismatch' });
      expect(code(await t.call('connection:save', { name: 'Bad', adapterType: 'openai-compatible', provider: 'nope', endpoint: 'http://127.0.0.1:1234/v1' }))).toBe('VALIDATION');
      expect(ok(await t.call<ConnectionView[]>('connection:list'))).toEqual([]);
    });
  });

  it('discovers with an unsaved draft: the key is used once and never stored or returned', async () => {
    const t = setup();
    const m = await mockServer((auth) => (auth === `Bearer ${KEY}` ? { status: 200, body: { data: [{ id: 'm1' }] } } : { status: 401, body: { error: { message: 'bad' } } }));
    const draft = { adapterType: 'openai-compatible', endpoint: m.url + '/v1/', apiKey: KEY };
    const r = ok(await t.call<DiscoveryResult>('connection:discover', { draft }));
    expect(r).toMatchObject({ reachable: true, endpoint: m.url + '/v1', models: [{ id: 'm1', loaded: 'unknown' }], loadedStateSource: 'none' });
    expect(ok(await t.call<ConnectionView[]>('connection:list'))).toEqual([]); // nothing was saved
    expect(existsSync(join(t.store.dataDir, 'secrets')) ? readdirSync(join(t.store.dataDir, 'secrets')) : []).toEqual([]);
    expect(JSON.stringify(r)).not.toContain(KEY);
    const wrong = ok(await t.call<DiscoveryResult>('connection:discover', { draft: { ...draft, apiKey: 'a-different-key-12345' } }));
    expect(wrong).toMatchObject({ reachable: true, models: [], error: { kind: 'auth_failed' } });
  });

  it('reports a lost stored key as a typed storage error without contacting the server', async () => {
    const t = setup();
    const m = await mockServer(() => ({ status: 200, body: { data: [] } }));
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'LM', adapterType: 'openai-compatible', endpoint: m.url + '/v1', apiKey: KEY }));
    rmSync(join(t.store.dataDir, 'secrets', `${c.connection.id}.bin`));
    expect(code(await t.call('connection:discover', { connectionId: c.connection.id }))).toBe('STORAGE');
    expect(m.seen).toEqual([]);
  });

  it('can be cancelled by request id; a duplicate id is refused while it runs; the id is free again afterwards', async () => {
    const t = setup();
    const silent = createServer(() => { /* never answers */ });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => { silent.closeAllConnections(); silent.close(() => r()); }));
    const draft = { adapterType: 'openai-compatible', endpoint: `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1` };
    const running = t.call<DiscoveryResult>('connection:discover', { requestId: RID, draft });
    await new Promise((r) => setTimeout(r, 100));
    expect(code(await t.call('connection:discover', { requestId: RID, draft }))).toBe('CONFLICT');
    expect(ok(await t.call<{ cancelled: boolean }>('connection:cancelDiscover', { requestId: RID }))).toEqual({ cancelled: true });
    expect(ok(await running)).toMatchObject({ reachable: false, error: { kind: 'cancelled' } });
    expect(ok(await t.call<{ cancelled: boolean }>('connection:cancelDiscover', { requestId: RID }))).toEqual({ cancelled: false });
    expect(code(await t.call('connection:cancelDiscover', { requestId: 'nope' }))).toBe('VALIDATION');
    const again = t.call<DiscoveryResult>('connection:discover', { requestId: RID, draft });
    await new Promise((r) => setTimeout(r, 50));
    ok(await t.call('connection:cancelDiscover', { requestId: RID }));
    expect(ok(await again).error?.kind).toBe('cancelled');
  });

  it('stops a running lookup when the saved connection is edited or deleted', async () => {
    const t = setup();
    const silent = createServer(() => { /* never answers */ });
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    cleanup.push(() => new Promise<void>((r) => { silent.closeAllConnections(); silent.close(() => r()); }));
    const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1`;
    const c = ok(await t.call<ConnectionView>('connection:save', { name: 'Silent', adapterType: 'openai-compatible', endpoint: url }));
    const running = t.call<DiscoveryResult>('connection:discover', { connectionId: c.connection.id });
    await new Promise((r) => setTimeout(r, 100));
    ok(await t.call('connection:delete', { id: c.connection.id }));
    expect(ok(await running).error?.kind).toBe('cancelled');
  });
});
