import { describe, expect, it } from 'vitest';
import {
  AppError, checkEndpoint, classifyHost, cleanApiKey, cleanGrantParts, credentialProblem, describeScope, redactSecrets, resolveScope, safeDetail,
  summarizeConnections, untestedCapability, validateConnectionInput, validateProfileInput, type SourceGrant
} from './index';

// Fake credentials are assembled at run time so that no secret-shaped literal sits in the repository.
const fakeKey = (): string => ['sk', 'proj', 'abcDEF1234567890ghiJKL0987654321'].join('-');

describe('classifyHost', () => {
  it.each([
    ['127.0.0.1', 'loopback'], ['127.5.6.7', 'loopback'], ['localhost', 'loopback'], ['LOCALHOST.', 'loopback'], ['app.localhost', 'loopback'],
    ['[::1]', 'loopback'], ['[::ffff:127.0.0.1]', 'loopback'], ['[::ffff:7f00:1]', 'loopback'],
    ['10.0.0.5', 'lan'], ['172.16.0.1', 'lan'], ['172.31.255.255', 'lan'], ['192.168.1.20', 'lan'], ['169.254.1.1', 'lan'], ['100.64.0.1', 'lan'],
    ['[fe80::1]', 'lan'], ['[fd12:3456::1]', 'lan'], ['studio', 'lan'], ['gpu-box.local', 'lan'], ['nas.home.arpa', 'lan'],
    ['8.8.8.8', 'online'], ['172.32.0.1', 'online'], ['172.15.0.1', 'online'], ['api.openai.com', 'online'], ['[2001:db8::1]', 'online'], ['100.128.0.1', 'online'],
    ['0.0.0.0', 'invalid'], ['255.255.255.255', 'invalid'], ['224.0.0.1', 'invalid'], ['[::]', 'invalid'], ['[ff02::1]', 'invalid'], ['', 'invalid'], ['300.1.1.1', 'invalid']
  ])('%s is %s', (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });
});

describe('checkEndpoint', () => {
  it('normalizes and labels a loopback Ollama address', () => {
    const r = checkEndpoint('ollama', ' http://LOCALHOST:11434/ ');
    expect(r).toMatchObject({ ok: true, endpoint: 'http://localhost:11434', destination: 'loopback', port: 11434, secure: false });
  });
  it('labels LAN and online destinations and warns about unencrypted LAN', () => {
    const lan = checkEndpoint('openai-compatible', 'http://192.168.1.20:8080/v1');
    expect(lan).toMatchObject({ ok: true, destination: 'lan', endpoint: 'http://192.168.1.20:8080/v1' });
    expect(lan.ok && lan.warnings.join(' ')).toMatch(/not encrypted/);
    const online = checkEndpoint('openai-compatible', 'https://api.example.com/v1/');
    expect(online).toMatchObject({ ok: true, destination: 'online', endpoint: 'https://api.example.com/v1', port: 443, secure: true });
  });
  it('rejects plain http to an internet host', () => {
    const r = checkEndpoint('openai-compatible', 'http://api.example.com/v1');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/https/);
  });
  it.each([
    ['ftp://127.0.0.1/', /http/],
    ['file:///C:/x', /http/],
    ['http://user:pass@127.0.0.1:1234/v1', /user name or password/],
    ['http://127.0.0.1:1234/v1?key=abc', /after \?/],
    ['http://127.0.0.1:1234/v1#frag', /after \?/],
    ['http://0.0.0.0:1234/v1', /cannot be used/],
    ['not a url', /spaces|valid/],
    ['', /Enter/],
    ['127.0.0.1:1234', /valid|http/]
  ])('rejects %s', (raw, msg) => {
    const r = checkEndpoint('openai-compatible', raw);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(msg);
  });
  it('rejects /api in an Ollama address and non-strings', () => {
    expect(checkEndpoint('ollama', 'http://127.0.0.1:11434/api').ok).toBe(false);
    expect(checkEndpoint('ollama', 42).ok).toBe(false);
    expect(checkEndpoint('openai-compatible', 'http://127.0.0.1:1/' + 'a'.repeat(400)).ok).toBe(false);
  });
  it('allows a key only over https or to this computer', () => {
    const lan = checkEndpoint('openai-compatible', 'http://192.168.1.2/v1');
    const local = checkEndpoint('openai-compatible', 'http://127.0.0.1:1234/v1');
    const online = checkEndpoint('openai-compatible', 'https://api.example.com/v1');
    expect(lan.ok && credentialProblem(lan)).toMatch(/https/);
    expect(local.ok && credentialProblem(local)).toBeNull();
    expect(online.ok && credentialProblem(online)).toBeNull();
  });
  it('validateConnectionInput throws a field-tagged VALIDATION error', () => {
    try {
      validateConnectionInput({ name: 'x', adapterType: 'ollama', endpoint: 'ftp://x' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe('VALIDATION');
      expect((e as AppError).details.field).toBe('endpoint');
    }
    expect(() => validateConnectionInput({ name: ' ', adapterType: 'ollama', endpoint: 'http://127.0.0.1:11434' })).toThrow(/connection name/);
    expect(() => validateConnectionInput({ name: 'x', adapterType: 'anthropic', endpoint: 'https://a.example' })).toThrow(/Ollama or an OpenAI/);
  });
});

describe('cleanApiKey', () => {
  it('trims, and never echoes the key in an error', () => {
    expect(cleanApiKey('  abc12345  ')).toBe('abc12345');
    const bad = 'has space ' + fakeKey();
    try { cleanApiKey(bad); expect.unreachable(); } catch (e) { expect((e as Error).message).not.toContain(fakeKey()); expect((e as AppError).details).toEqual({ field: 'apiKey' }); }
    expect(() => cleanApiKey('')).toThrow();
    expect(() => cleanApiKey('x'.repeat(2000))).toThrow();
  });
});

describe('redaction', () => {
  it('removes known secrets in plain, URL-encoded and JSON-escaped form', () => {
    const k = 'p@ss"word/with+chars=123';
    const text = `plain ${k} encoded ${encodeURIComponent(k)} json ${JSON.stringify(k).slice(1, -1)}`;
    const out = redactSecrets(text, [k]);
    expect(out).not.toContain(k);
    expect(out).not.toContain(encodeURIComponent(k));
    expect(out).not.toContain(JSON.stringify(k).slice(1, -1));
  });
  it('removes credential-shaped text without being told the secret', () => {
    const samples = [
      `Authorization: Bearer ${fakeKey()}`,
      `Bearer abcdefghijklmnop`,
      `request to https://me:hunter2@example.com/v1 failed`,
      `GET https://x.example/v1?api_key=SECRETVALUE123&model=a failed`,
      `{"api_key": "SECRETVALUE123"}`,
      `x-api-key: SECRETVALUE123`,
      `token=SECRETVALUE123`,
      `key ${fakeKey()}`,
      `sk-or-v1-0123456789abcdef0123456789abcdef`,
      `ghp_${'a1B2c3D4e5'.repeat(3)}`,
      `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk`,
      `AKIA${'ABCDEFGHIJKLMNOP'}`,
      'A'.repeat(48)
    ];
    for (const s of samples) {
      const out = redactSecrets(s);
      expect(out, s).toContain('[redacted]');
      expect(out, s).not.toMatch(/SECRETVALUE123|hunter2|abcDEF1234567890|abcdefghijklmnop|0123456789abcdef0123456789abcdef/);
    }
  });
  it('keeps ordinary error text readable', () => {
    expect(redactSecrets('Nothing is listening at 127.0.0.1:11434. The API key field is empty.')).toBe('Nothing is listening at 127.0.0.1:11434. The API key field is empty.');
    expect(redactSecrets('model "llama3.1:8b-instruct-q4_K_M" not found')).toContain('llama3.1:8b-instruct-q4_K_M');
  });
  it('safeDetail shortens, collapses whitespace and redacts', () => {
    const out = safeDetail(`line one\n\nline two ${fakeKey()} ` + 'x '.repeat(500), [fakeKey()], 80);
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out).not.toContain(fakeKey());
    expect(out).not.toMatch(/\n/);
    expect(safeDetail(new Error(`boom ${fakeKey()}`))).not.toContain('abcDEF');
  });
});

describe('profiles and scope', () => {
  const grant = (over: Partial<SourceGrant>): SourceGrant => ({
    id: 'g', profileId: 'p', kind: 'project', targetId: 't', targetTitle: 'Novel', parts: ['manuscript'], allowed: true, confirmedDestination: 'loopback', embeddingConfirmedDestination: 'loopback',
    createdAt: '', updatedAt: '', revision: 1, ...over
  });
  it('validates profile input', () => {
    expect(validateProfileInput({ name: '  Line   editor ' }).name).toBe('Line editor');
    expect(() => validateProfileInput({ name: '' })).toThrow();
    expect(() => validateProfileInput({ name: 'x', temperature: 3 })).toThrow(/Temperature/);
    expect(() => validateProfileInput({ name: 'x', maxOutputTokens: 1.5 })).toThrow(/whole number/);
    expect(() => validateProfileInput({ name: 'x', connectionId: 'nope' })).toThrow(/connections/);
    expect(validateProfileInput({ name: 'x' })).toMatchObject({ role: '', instructions: '', connectionId: null, temperature: null, maxOutputTokens: null });
  });
  it('requires parts for a project and none for a book', () => {
    expect(cleanGrantParts('project', ['notes', 'manuscript', 'notes'])).toEqual(['manuscript', 'notes']);
    expect(() => cleanGrantParts('project', [])).toThrow();
    expect(() => cleanGrantParts('project', ['everything'])).toThrow();
    expect(cleanGrantParts('libraryItem', undefined)).toEqual([]);
  });
  it('sends nothing without grants, and nothing to a destination the user did not confirm', () => {
    expect(resolveScope([], 'online').effective).toEqual([]);
    const g = grant({});
    expect(resolveScope([g], 'loopback').effective).toEqual([g]);
    const online = resolveScope([g], 'online');
    expect(online.effective).toEqual([]);
    expect(online.needsConfirmation).toEqual([g]);
    expect(resolveScope([grant({ confirmedDestination: 'online' })], 'loopback').effective).toHaveLength(1);
    expect(resolveScope([g], null).effective).toEqual([]);
  });
  it('excludes revoked and unavailable grants', () => {
    const r = resolveScope([grant({ allowed: false }), grant({ id: 'h', targetTitle: null })], 'loopback');
    expect(r.effective).toEqual([]);
    expect(r.revoked).toHaveLength(1);
    expect(r.unavailable).toHaveLength(1);
    expect(describeScope(r)).toMatch(/No source material would be sent/);
    expect(describeScope(resolveScope([grant({})], 'loopback'))).toMatch(/Could send: Novel/);
  });
  it('summarizes connection states honestly', () => {
    expect(summarizeConnections([])).toBe('not configured');
    expect(summarizeConnections([{ state: 'untested' }])).toBe('configured, not tested');
    expect(summarizeConnections([{ state: 'unreachable' }, { state: 'error' }])).toBe('offline or failing');
    // Discovery alone (the model list) never reads as working.
    expect(summarizeConnections([{ state: 'available' }, { state: 'error' }])).toBe('1 of 2 connections reachable (generation not verified)');
    const verified = { generation: { ...untestedCapability('generation'), state: 'verified' as const } };
    expect(summarizeConnections([{ state: 'available', capabilities: verified }, { state: 'error' }])).toBe('1 of 2 connections verified for generation');
  });
});
