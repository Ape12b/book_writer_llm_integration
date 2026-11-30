// Grove storage: connections, the credential vault and assistant profiles with source grants.
// The cipher here is a MOCK (reversible byte scrambling that stands in for operating-system encryption). It proves the
// storage protocol (what is written where, refusal when encryption is unavailable). Real Windows DPAPI is exercised by
// the Electron smoke phase g1, not here.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, createBackup, openStore, type SecretCipher, type Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, tempDir } from './helpers';

afterEach(cleanupTempDirs);

const fakeKey = (tag = 'one'): string => ['sk', 'mock', tag, 'Zq81Lw0Xe5Rt7Yu3'].join('-');

class MockCipher implements SecretCipher {
  available = true;
  failEncrypt = false;
  async isAvailable() { return this.available; }
  async encrypt(plain: string) {
    if (this.failEncrypt) throw new Error(`mock failure containing ${plain}`);
    return Buffer.from(plain, 'utf8').map((b) => b ^ 0x5a);
  }
  async decrypt(data: Uint8Array) { return { text: Buffer.from(Buffer.from(data).map((b) => b ^ 0x5a)).toString('utf8'), reEncrypt: false }; }
  describe() { return 'MOCK cipher for tests'; }
}

const opened: Store[] = [];
function setup(cipher: SecretCipher = new MockCipher()) {
  const dir = join(tempDir(), 'data');
  const store = openStore(dir, { cipher });
  opened.push(store);
  return { store, dir, cipher };
}
afterEach(() => { for (const s of opened.splice(0)) { try { s.close(); } catch { /* already closed */ } } });

const local = { name: 'Local LM', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:1234/v1', modelId: 'm1' } as const;
const online = { name: 'Hosted', adapterType: 'openai-compatible', endpoint: 'https://api.example.com/v1', modelId: 'big' } as const;

function addBook(store: Store, title = 'A Book'): string {
  const itemId = randomUUID();
  store.files.writeAtomic('originals/x/a.epub', 'not a real book; the catalog row is what matters here');
  store.library.createImported({
    itemId, sourceId: randomUUID(), title, author: '', format: 'epub', contentHash: randomUUID(), originalName: 'a.epub', managedPath: 'originals/x/a.epub',
    mediaType: 'application/epub+zip', byteSize: 1, originalModifiedAt: null, metadata: { notices: [] }
  });
  return itemId;
}
const secretFiles = (dir: string): string[] => (existsSync(join(dir, 'secrets')) ? readdirSync(join(dir, 'secrets')) : []);

describe('connections', () => {
  it('saves a connection without a key and persists it across a restart', async () => {
    const { store, dir, cipher } = setup();
    const c = await store.connections.save({ ...local });
    expect(c).toMatchObject({ name: 'Local LM', destination: 'loopback', credential: 'none', revision: 1, modelId: 'm1' });
    store.close();
    const again = openStore(dir, { cipher });
    opened.push(again);
    expect(again.connections.list().map((x) => x.id)).toEqual([c.id]);
    expect(again.connections.get(c.id)).toMatchObject({ endpoint: 'http://127.0.0.1:1234/v1', destination: 'loopback' });
  });

  it('stores a key only as operating-system-encrypted bytes outside the database, and reads it back in the main process', async () => {
    const { store, dir } = setup();
    const key = fakeKey();
    const c = await store.connections.save({ ...local, apiKey: key });
    expect(c.credential).toBe('stored');
    expect(secretFiles(dir)).toEqual([`${c.id}.bin`]);
    const bytes = readFileSync(join(dir, 'secrets', `${c.id}.bin`));
    expect(bytes.includes(Buffer.from(key))).toBe(false);
    expect(await store.connections.apiKey(c.id)).toBe(key);
    // The key is nowhere in the catalog files (database, write-ahead log), nor in any returned record.
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const f of readdirSync(dir)) {
      if (/^catalog\.sqlite/.test(f)) expect(readFileSync(join(dir, f)).includes(Buffer.from(key)), f).toBe(false);
    }
    expect(JSON.stringify(store.connections.list())).not.toContain(key);
    expect(JSON.stringify(store.db.prepare('SELECT * FROM connections').all())).not.toContain(key);
  });

  it('survives a restart with its key', async () => {
    const { store, dir, cipher } = setup();
    const c = await store.connections.save({ ...local, apiKey: fakeKey() });
    store.close();
    const again = openStore(dir, { cipher });
    opened.push(again);
    expect(again.connections.get(c.id).credential).toBe('stored');
    expect(await again.connections.apiKey(c.id)).toBe(fakeKey());
  });

  it('refuses to store a key when encryption is unavailable, saves nothing, and says why', async () => {
    const cipher = new MockCipher();
    cipher.available = false;
    const { store, dir } = setup(cipher);
    await expect(store.connections.save({ ...local, apiKey: fakeKey() })).rejects.toMatchObject({ code: 'STORAGE', details: { kind: 'credential_store_unavailable' } });
    expect(store.connections.list()).toEqual([]);
    expect(secretFiles(dir)).toEqual([]);
    expect((await store.credentials.info()).available).toBe(false);
    // A connection that needs no key still saves.
    expect((await store.connections.save({ ...local })).credential).toBe('none');
    // The default store (no cipher at all) behaves the same way.
    const bare = openStore(join(tempDir(), 'bare'));
    opened.push(bare);
    await expect(bare.connections.save({ ...local, apiKey: fakeKey() })).rejects.toThrow(/cannot protect API keys/);
  });

  it('does not leak the key when the cipher fails', async () => {
    const cipher = new MockCipher();
    cipher.failEncrypt = true;
    const { store } = setup(cipher);
    const err = await store.connections.save({ ...local, apiKey: fakeKey() }).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(JSON.stringify([err!.message, (err as { details?: unknown }).details])).not.toContain('Zq81Lw0Xe5Rt7Yu3');
    expect(store.connections.list()).toEqual([]);
  });

  it('rolls back the staged key when the catalog write fails and keeps the old key on update', async () => {
    const { store, dir } = setup();
    const a = await store.connections.save({ ...local, apiKey: fakeKey('a') });
    // Name clash on create: the staged key file must not survive.
    await expect(store.connections.save({ ...online, name: 'local lm', apiKey: fakeKey('b') })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(secretFiles(dir)).toEqual([`${a.id}.bin`]);
    // Revision conflict on update: the old key is untouched.
    await expect(store.connections.save({ ...local, id: a.id, expectedRevision: 99, apiKey: fakeKey('c') })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await store.connections.apiKey(a.id)).toBe(fakeKey('a'));
    expect(secretFiles(dir)).toEqual([`${a.id}.bin`]);
  });

  it('applies the address rules: https for online, no key over plain http beyond this computer', async () => {
    const { store } = setup();
    await expectRejects(store.connections.save({ ...online, endpoint: 'http://api.example.com/v1' }), 'VALIDATION');
    await expectRejects(store.connections.save({ name: 'Lan', adapterType: 'openai-compatible', endpoint: 'http://192.168.1.5:8000/v1', modelId: '', apiKey: fakeKey() }), 'VALIDATION');
    const lan = await store.connections.save({ name: 'Lan', adapterType: 'openai-compatible', endpoint: 'http://192.168.1.5:8000/v1' });
    expect(lan.destination).toBe('lan');
    expect((await store.connections.save({ ...online })).destination).toBe('online');
  });

  it('does not let a stored key follow a changed server address', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...online, apiKey: fakeKey() });
    await expect(store.connections.save({ ...online, id: c.id, expectedRevision: c.revision, endpoint: 'https://other.example.org/v1' }))
      .rejects.toMatchObject({ code: 'VALIDATION', details: { kind: 'origin_changed' } });
    // Same server, other path or model: fine, key kept.
    const same = await store.connections.save({ ...online, id: c.id, expectedRevision: c.revision, endpoint: 'https://api.example.com/v2', modelId: 'other' });
    expect(same).toMatchObject({ credential: 'stored', revision: 2 });
    // Entering a new key for the new address is fine.
    const moved = await store.connections.save({ ...online, id: c.id, expectedRevision: 2, endpoint: 'https://other.example.org/v1', apiKey: fakeKey('n') });
    expect(await store.connections.apiKey(moved.id)).toBe(fakeKey('n'));
    // Removing the key works and deletes the file.
    const bare = await store.connections.save({ ...online, id: c.id, expectedRevision: moved.revision, endpoint: 'https://other.example.org/v1', removeCredential: true });
    expect(bare.credential).toBe('none');
    expect(await store.connections.apiKey(c.id)).toBeNull();
  });

  it('reports a key file that went missing or cannot be read, honestly', async () => {
    const { store, dir } = setup();
    const c = await store.connections.save({ ...local, apiKey: fakeKey() });
    writeFileSync(join(dir, 'secrets', `${c.id}.bin`), Buffer.from('garbage'));
    await expect(store.connections.apiKey(c.id)).rejects.toMatchObject({ code: 'STORAGE', details: { kind: 'credential_unreadable' } });
    const { rmSync } = await import('node:fs');
    rmSync(join(dir, 'secrets', `${c.id}.bin`));
    expect(store.connections.get(c.id).credential).toBe('missing');
    expect(await store.connections.apiKey(c.id)).toBeNull();
  });

  it('deletes the key with the connection and keeps assistants without a connection', async () => {
    const { store, dir } = setup();
    const c = await store.connections.save({ ...local, apiKey: fakeKey() });
    const p = store.assistants.create({ name: 'Helper', connectionId: c.id });
    const r = await store.connections.delete(c.id);
    expect(r.assistantsUpdated).toBe(1);
    expect(secretFiles(dir)).toEqual([]);
    expect(store.connections.list()).toEqual([]);
    const after = store.assistants.get(p.id);
    expect(after.connectionId).toBeNull();
    expect(after.revision).toBe(p.revision + 1);
  });

  it('cleans up orphan and half-written key files at startup', async () => {
    const { store, dir, cipher } = setup();
    const c = await store.connections.save({ ...local, apiKey: fakeKey() });
    store.close();
    mkdirSync(join(dir, 'secrets'), { recursive: true });
    writeFileSync(join(dir, 'secrets', `${randomUUID()}.bin`), 'orphan');
    writeFileSync(join(dir, 'secrets', `${randomUUID()}.pending`), 'half');
    writeFileSync(join(dir, 'secrets', 'notes.txt'), 'not ours');
    const again = openStore(dir, { cipher });
    opened.push(again);
    expect(secretFiles(dir).sort()).toEqual([`${c.id}.bin`, 'notes.txt'].sort());
  });

  it('leaves credentials out of backups', async () => {
    const { store, dir } = setup();
    const c = await store.connections.save({ ...local, apiKey: fakeKey() });
    const dest = join(tempDir(), 'backup');
    const manifest = createBackup(store.db, store.files, dest);
    expect(manifest.files.some((f) => f.path.includes('secrets'))).toBe(false);
    expect(existsSync(join(dest, 'secrets'))).toBe(false);
    expect(existsSync(join(dir, 'secrets', `${c.id}.bin`))).toBe(true);
  });
});

async function expectRejects(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(() => null, (e: { code?: string }) => e);
  expect(err?.code).toBe(code);
}

describe('migration 6', () => {
  it('upgrades a version 5 database in place', async () => {
    const { store, dir, cipher } = setup();
    store.db.exec('DROP TABLE index_chunks; DROP TABLE index_units; DROP TABLE embedding_settings; DROP TABLE source_grants; DROP TABLE assistant_profiles; DROP TABLE connections; PRAGMA user_version = 5');
    store.close();
    const upgraded = openStore(dir, { cipher });
    opened.push(upgraded);
    expect(upgraded.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect((await upgraded.connections.save({ ...local })).name).toBe('Local LM');
  });
  it('rolls back a failing version 6 migration and leaves version 5 untouched', async () => {
    const { openDb, migrate } = await import('@nocturne/storage');
    const db = openDb(join(tempDir(), 'm.sqlite'));
    migrate(db, undefined, MIGRATIONS.slice(0, 5));
    const broken = { ...MIGRATIONS[5]!, sql: MIGRATIONS[5]!.sql + '\nCREATE TABLE connections (id TEXT);' };
    await expectAppError(() => migrate(db, undefined, [...MIGRATIONS.slice(0, 5), broken]), 'STORAGE');
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(5);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('connections','assistant_profiles','source_grants')").all()).toEqual([]);
    db.close();
  });
});

// Refinement R1.8 (task 5.2): provider identity stored on saved connections.
describe('migration 9: provider identity', () => {
  const OLD_ID = '6f1b0c52-3c3e-4a53-9a7e-2a8f5d1c9b11';
  const insertOld = (db: import('@nocturne/storage').Db, id: string, name: string, adapter: string, endpoint: string) =>
    db.prepare('INSERT INTO connections (id,name,adapter_type,endpoint,model_id,has_credential,created_at,updated_at,revision) VALUES (?,?,?,?,?,0,?,?,3)')
      .run(id, name, adapter, endpoint, 'old-model', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');

  it('upgrades a version 8 database: existing connections become unassigned, nothing else changes, and nothing is inferred from the address', async () => {
    const { openDb, migrate } = await import('@nocturne/storage');
    const db = openDb(join(tempDir(), 'm9.sqlite'));
    migrate(db, undefined, MIGRATIONS.slice(0, 8));
    expect((db.prepare('PRAGMA table_info(connections)').all() as { name: string }[]).some((c) => c.name === 'provider')).toBe(false);
    // These addresses are the ones a guess would pick: LM Studio's default port and Ollama's native API.
    insertOld(db, OLD_ID, 'Old LM Studio', 'openai-compatible', 'http://127.0.0.1:1234/v1');
    insertOld(db, '7a2c1d63-4d4f-4b64-8b8f-3b9a6e2d0c22', 'Old Ollama', 'ollama', 'http://127.0.0.1:11434');
    expect(migrate(db)).toBe(MIGRATIONS.at(-1)!.version);
    const rows = db.prepare('SELECT name, provider, adapter_type, endpoint, model_id, revision FROM connections ORDER BY name').all();
    expect(rows).toEqual([
      { name: 'Old LM Studio', provider: 'unassigned', adapter_type: 'openai-compatible', endpoint: 'http://127.0.0.1:1234/v1', model_id: 'old-model', revision: 3 },
      { name: 'Old Ollama', provider: 'unassigned', adapter_type: 'ollama', endpoint: 'http://127.0.0.1:11434', model_id: 'old-model', revision: 3 }
    ]);
    // The column refuses values outside the known set.
    expect(() => db.prepare("UPDATE connections SET provider = 'guess'").run()).toThrow();
    db.close();
  });

  it('rolls back a failing version 9 migration and leaves version 8 and the connections untouched', async () => {
    const { openDb, migrate } = await import('@nocturne/storage');
    const db = openDb(join(tempDir(), 'm9b.sqlite'));
    migrate(db, undefined, MIGRATIONS.slice(0, 8));
    insertOld(db, OLD_ID, 'Old', 'openai-compatible', 'http://127.0.0.1:1234/v1');
    const broken = { ...MIGRATIONS[8]!, sql: MIGRATIONS[8]!.sql + "\nINSERT INTO connections (id) VALUES ('missing required columns');" };
    await expectAppError(() => migrate(db, undefined, [...MIGRATIONS.slice(0, 8), broken]), 'STORAGE');
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(8);
    expect((db.prepare('PRAGMA table_info(connections)').all() as { name: string }[]).some((c) => c.name === 'provider')).toBe(false);
    expect(db.prepare('SELECT name FROM connections').all()).toEqual([{ name: 'Old' }]);
    db.close();
  });

  it('reads an upgraded connection as unassigned through the repository, and only an explicit save assigns a provider', async () => {
    const { store, dir, cipher } = setup();
    const c = await store.connections.save({ ...local });
    store.db.exec('ALTER TABLE connections DROP COLUMN provider; PRAGMA user_version = 8');
    store.close();
    const upgraded = openStore(dir, { cipher });
    opened.push(upgraded);
    expect(upgraded.connections.get(c.id)).toMatchObject({ provider: 'unassigned', endpoint: 'http://127.0.0.1:1234/v1' });
    // A save that does not mention the provider (an older caller) keeps it unassigned.
    const same = await upgraded.connections.save({ ...local, id: c.id, expectedRevision: c.revision, modelId: 'm2' });
    expect(same.provider).toBe('unassigned');
    const assigned = await upgraded.connections.save({ ...local, id: c.id, expectedRevision: same.revision, provider: 'lm-studio' });
    expect(assigned.provider).toBe('lm-studio');
    upgraded.close();
    const again = openStore(dir, { cipher });
    opened.push(again);
    expect(again.connections.get(c.id).provider).toBe('lm-studio');
  });

  it('restores a version 8 backup, then upgrades it with every connection unassigned', async () => {
    const { restoreBackup } = await import('@nocturne/storage');
    const { store, cipher } = setup();
    const c = await store.connections.save({ ...local });
    store.db.exec('ALTER TABLE connections DROP COLUMN provider; PRAGMA user_version = 8');
    const dest = join(tempDir(), 'bk8');
    const manifest = createBackup(store.db, store.files, dest);
    expect(manifest.schemaVersion).toBe(8);
    store.close();
    const target = join(tempDir(), 'restored8');
    expect(restoreBackup(dest, target).schemaVersion).toBe(8);
    const restored = openStore(target, { cipher });
    opened.push(restored);
    expect(restored.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(restored.connections.get(c.id)).toMatchObject({ name: 'Local LM', provider: 'unassigned' });
  });

  it('backs up and restores a saved provider unchanged', async () => {
    const { restoreBackup } = await import('@nocturne/storage');
    const { store, cipher } = setup();
    const c = await store.connections.save({ ...local, provider: 'openai' });
    const dest = join(tempDir(), 'bk9');
    createBackup(store.db, store.files, dest);
    store.close();
    const target = join(tempDir(), 'restored9');
    restoreBackup(dest, target);
    const restored = openStore(target, { cipher });
    opened.push(restored);
    expect(restored.connections.get(c.id).provider).toBe('openai');
  });
});

describe('connection provider (R1.8)', () => {
  it('defaults a new connection to unassigned and round-trips every provider across a restart', async () => {
    const { store, dir, cipher } = setup();
    const fresh = await store.connections.save({ ...local });
    expect(fresh.provider).toBe('unassigned');
    const made = [
      await store.connections.save({ name: 'LM', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:1234/v1', provider: 'lm-studio' }),
      await store.connections.save({ name: 'Oll', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434', provider: 'ollama' }),
      await store.connections.save({ name: 'OAI', adapterType: 'openai-compatible', endpoint: 'http://127.0.0.1:9/v1', provider: 'openai' }),
      await store.connections.save({ name: 'Cus', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11435', provider: 'custom' })
    ];
    store.close();
    const again = openStore(dir, { cipher });
    opened.push(again);
    expect(Object.fromEntries(again.connections.list().map((c) => [c.name, c.provider]))).toEqual({
      'Local LM': 'unassigned', LM: 'lm-studio', Oll: 'ollama', OAI: 'openai', Cus: 'custom'
    });
    expect(made.map((c) => c.provider)).toEqual(['lm-studio', 'ollama', 'openai', 'custom']);
  });

  it('keeps the saved provider when a save omits it, and changing the provider is a saved edit that bumps the revision', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...local, provider: 'lm-studio' });
    const renamed = await store.connections.save({ ...local, id: c.id, expectedRevision: 1, name: 'Renamed' });
    expect(renamed).toMatchObject({ provider: 'lm-studio', revision: 2 });
    const changed = await store.connections.save({ ...local, name: 'Renamed', id: c.id, expectedRevision: 2, provider: 'custom' });
    expect(changed).toMatchObject({ provider: 'custom', revision: 3 });
  });

  it('rejects a provider that does not match the server type, or is unknown, with a typed error and saves nothing', async () => {
    const { store } = setup();
    for (const bad of [
      { ...local, provider: 'ollama' }, // ollama needs the native server type
      { name: 'x', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434', provider: 'lm-studio' },
      { name: 'x', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434', provider: 'openai' },
      { ...local, provider: 'guess' },
      { ...local, provider: null },
      { ...local, provider: 5 }
    ]) {
      await expectRejects(store.connections.save(bad), 'VALIDATION');
    }
    expect(store.connections.list()).toEqual([]);
    await expect(store.connections.save({ ...local, provider: 'ollama' })).rejects.toMatchObject({ code: 'VALIDATION', details: { field: 'provider', kind: 'provider_mismatch' } });
    // Editing the server type of a saved LM Studio connection without changing the provider is also refused.
    const c = await store.connections.save({ ...local, provider: 'lm-studio' });
    await expectRejects(store.connections.save({ name: 'Local LM', id: c.id, expectedRevision: 1, adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434' }), 'VALIDATION');
    expect(store.connections.get(c.id)).toMatchObject({ adapterType: 'openai-compatible', provider: 'lm-studio', revision: 1 });
  });
});

describe('assistant profiles', () => {
  it('creates, edits with revision checks, duplicates (without approvals) and deletes', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...local });
    const p = store.assistants.create({ name: 'Editor', role: 'Edits', instructions: 'Be brief.', connectionId: c.id, modelId: 'm2', temperature: 0.4, maxOutputTokens: 512 });
    expect(p).toMatchObject({ name: 'Editor', connectionId: c.id, modelId: 'm2', temperature: 0.4, maxOutputTokens: 512, revision: 1, grants: [] });
    const u = store.assistants.update(p.id, 1, { name: 'Editor 2', role: '', instructions: '', connectionId: null, modelId: '', temperature: null, maxOutputTokens: null });
    expect(u).toMatchObject({ name: 'Editor 2', revision: 2, connectionId: null, temperature: null });
    expect(() => store.assistants.update(p.id, 1, { name: 'x' })).toThrow(/changed/);
    store.assistants.update(p.id, 2, { name: 'Editor', connectionId: c.id });
    const project = store.projects.create({ title: 'Novel' }).project;
    store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript'] });
    const copy = store.assistants.duplicate(p.id);
    expect(copy.name).toBe('Copy of Editor');
    expect(copy.grants).toEqual([]);
    expect(copy.connectionId).toBe(c.id);
    store.assistants.delete(p.id);
    expect(store.assistants.list().map((x) => x.id)).toEqual([copy.id]);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM source_grants').get()).toEqual({ n: 0 });
    expect(() => store.assistants.get(p.id)).toThrow(/not found/);
    expect(() => store.assistants.create({ name: 'x', connectionId: randomUUID() })).toThrow(/no longer exists/);
  });

  it('persists profiles and grants across a restart', async () => {
    const { store, dir, cipher } = setup();
    const p = store.assistants.create({ name: 'Keeper' });
    const project = store.projects.create({ title: 'Novel' }).project;
    store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['lore', 'manuscript'] });
    store.close();
    const again = openStore(dir, { cipher });
    opened.push(again);
    const got = again.assistants.get(p.id);
    expect(got.grants).toHaveLength(1);
    expect(got.grants[0]).toMatchObject({ kind: 'project', targetId: project.id, targetTitle: 'Novel', parts: ['manuscript', 'lore'], allowed: true, confirmedDestination: 'loopback' });
  });

  it('adds the starter assistants once, with no connection and no source access', () => {
    const { store } = setup();
    const made = store.assistants.addStarters();
    expect(made.map((m) => m.name)).toEqual(['Line editor', 'Brainstorming partner', 'Continuity checker']);
    for (const m of made) expect(m).toMatchObject({ connectionId: null, grants: [] });
    expect(store.assistants.addStarters()).toEqual([]);
    expect(store.assistants.list()).toHaveLength(3);
  });

  it('has no source access by default and approves only what exists', () => {
    const { store } = setup();
    const p = store.assistants.create({ name: 'A' });
    expect(store.assistants.effectiveScope(p.id).effective).toEqual([]);
    expect(() => store.assistants.grant({ profileId: p.id, kind: 'project', targetId: randomUUID(), parts: ['notes'] })).toThrow(/does not exist/);
    expect(() => store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: randomUUID() })).toThrow(/not in the Library/);
    const project = store.projects.create({ title: 'Novel' }).project;
    expect(() => store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: [] })).toThrow(/at least one part/);
    expect(() => store.assistants.grant({ profileId: p.id, kind: 'everything', targetId: project.id })).toThrow();
    const authored = store.library.list({ kind: 'authored' })[0]!;
    expect(() => store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: authored.id })).toThrow(/approved as a project/);
  });

  it('keeps imported books out until approved, and honours revocation immediately', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...local });
    const p = store.assistants.create({ name: 'A', connectionId: c.id });
    const book = addBook(store, 'Lanterns');
    expect(() => store.assistants.authorize(p.id, { kind: 'libraryItem', targetId: book })).toThrow(/not been approved/);
    const g = store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: book }).grants[0]!;
    expect(store.assistants.authorize(p.id, { kind: 'libraryItem', targetId: book }).id).toBe(g.id);
    store.assistants.revoke(g.id);
    expect(store.assistants.effectiveScope(p.id).effective).toEqual([]);
    expect(store.assistants.effectiveScope(p.id).revoked).toHaveLength(1);
    await expect(Promise.resolve().then(() => store.assistants.authorize(p.id, { kind: 'libraryItem', targetId: book }))).rejects.toMatchObject({ code: 'PERMISSION', details: { kind: 'not_approved' } });
    // Approving again restores access; forgetting deletes the record.
    const again = store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: book });
    expect(again.grants).toHaveLength(1);
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
    expect(store.assistants.forgetGrant(g.id).grants).toEqual([]);
  });

  it('limits a project approval to the chosen parts', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...local });
    const p = store.assistants.create({ name: 'A', connectionId: c.id });
    const project = store.projects.create({ title: 'Novel' }).project;
    store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['lore'] });
    expect(store.assistants.authorize(p.id, { kind: 'project', targetId: project.id, part: 'lore' })).toBeTruthy();
    expect(() => store.assistants.authorize(p.id, { kind: 'project', targetId: project.id, part: 'manuscript' })).toThrow(/this part/);
    expect(() => store.assistants.authorize(p.id, { kind: 'project', targetId: project.id, part: 'notes' })).toThrow();
  });

  it('requires explicit confirmation to approve sources for a connection that leaves this computer', async () => {
    const { store } = setup();
    const hosted = await store.connections.save({ ...online });
    const p = store.assistants.create({ name: 'Cloud helper', connectionId: hosted.id });
    const project = store.projects.create({ title: 'Novel' }).project;
    const details = await expectAppError(() => store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript'] }), 'PERMISSION');
    expect(details).toMatchObject({ kind: 'confirmation_required', destination: 'online' });
    await expectAppError(() => store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript'], confirmDestination: 'loopback' }), 'PERMISSION');
    expect(store.assistants.get(p.id).grants).toEqual([]);
    const ok = store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript'], confirmDestination: 'online' });
    expect(ok.grants[0]!.confirmedDestination).toBe('online');
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
    expect(store.assistants.view(ok).connection?.destination).toBe('online');
  });

  it('does not let an approval for this computer follow the assistant to an online connection', async () => {
    const { store } = setup();
    const lm = await store.connections.save({ ...local });
    const hosted = await store.connections.save({ ...online });
    const p = store.assistants.create({ name: 'A', connectionId: lm.id });
    const project = store.projects.create({ title: 'Novel' }).project;
    store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript', 'lore', 'notes'] });
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
    // Switch the assistant to the online connection: nothing may be sent until the user confirms.
    store.assistants.update(p.id, store.assistants.get(p.id).revision, { name: 'A', connectionId: hosted.id });
    const scope = store.assistants.effectiveScope(p.id);
    expect(scope.destination).toBe('online');
    expect(scope.effective).toEqual([]);
    expect(scope.needsConfirmation).toHaveLength(1);
    expect(() => store.assistants.authorize(p.id, { kind: 'project', targetId: project.id })).toThrow(/Confirm the assistant's current destination/);
    // Confirming the wrong destination is refused; the right one activates the approval.
    await expectAppError(() => store.assistants.confirmScope(p.id, 'lan'), 'CONFLICT');
    expect(store.assistants.effectiveScope(p.id).effective).toEqual([]);
    store.assistants.confirmScope(p.id, 'online');
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
    // Moving back to this computer keeps working (nearer is always covered).
    store.assistants.update(p.id, store.assistants.get(p.id).revision, { name: 'A', connectionId: lm.id });
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
  });

  it('also withholds approvals when the connection itself is edited to a farther address', async () => {
    const { store } = setup();
    const lm = await store.connections.save({ ...local });
    const p = store.assistants.create({ name: 'A', connectionId: lm.id });
    const project = store.projects.create({ title: 'Novel' }).project;
    store.assistants.grant({ profileId: p.id, kind: 'project', targetId: project.id, parts: ['manuscript'] });
    await store.connections.save({ ...online, id: lm.id, expectedRevision: lm.revision, name: lm.name });
    const scope = store.assistants.effectiveScope(p.id);
    expect(scope.destination).toBe('online');
    expect(scope.effective).toEqual([]);
    expect(scope.needsConfirmation).toHaveLength(1);
  });

  it('marks approvals unavailable when the book is removed from the Library', async () => {
    const { store } = setup();
    const c = await store.connections.save({ ...local });
    const p = store.assistants.create({ name: 'A', connectionId: c.id });
    const book = addBook(store);
    store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: book });
    store.library.remove(book, 'catalog');
    const scope = store.assistants.effectiveScope(p.id);
    expect(scope.effective).toEqual([]);
    expect(scope.unavailable).toHaveLength(1);
    store.library.restore(book);
    expect(store.assistants.effectiveScope(p.id).effective).toHaveLength(1);
  });

  it('treats an assistant without a connection as sending nowhere', () => {
    const { store } = setup();
    const p = store.assistants.create({ name: 'A' });
    const book = addBook(store);
    store.assistants.grant({ profileId: p.id, kind: 'libraryItem', targetId: book });
    const scope = store.assistants.effectiveScope(p.id);
    expect(scope.destination).toBeNull();
    expect(scope.effective).toEqual([]);
  });
});
