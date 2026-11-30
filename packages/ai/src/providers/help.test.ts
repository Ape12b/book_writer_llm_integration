import { describe, expect, it } from 'vitest';
import { ADAPTER_TYPES } from '@nocturne/domain';
import {
  GENERIC_HELP, HELP_FIELDS, HELP_FIELD_LABELS, HELP_LINK_HOSTS, PROVIDERS, listHelpLinks, matchHelpUrl, resolveFieldHelp,
  type FieldHelpSet
} from './registry';

const sets = (): { name: string; set: FieldHelpSet }[] => [
  ...PROVIDERS.filter((p) => p.fieldHelp !== null).map((p) => ({ name: p.id, set: p.fieldHelp! })),
  ...ADAPTER_TYPES.map((a) => ({ name: `generic ${a}`, set: GENERIC_HELP[a] }))
];

describe('field help data (NF-06)', () => {
  it('has content for all four fields for every provider with help and for every server type', () => {
    for (const { name, set } of sets()) {
      for (const f of HELP_FIELDS) {
        expect(set[f].summary.length, `${name}.${f} summary`).toBeGreaterThan(20);
        expect(set[f].steps.length + set[f].links.length, `${name}.${f} has something beyond the summary`).toBeGreaterThan(0);
      }
    }
    expect(PROVIDERS.filter((p) => p.fieldHelp === null).map((p) => p.id)).toEqual(['custom']);
  });

  it('every link is https, on an official documentation host, with no query string, credentials or port', () => {
    const all = listHelpLinks();
    expect(all.length).toBeGreaterThanOrEqual(10);
    for (const l of all) {
      const u = new URL(l.url);
      expect(u.protocol, l.url).toBe('https:');
      expect(HELP_LINK_HOSTS, l.url).toContain(u.hostname);
      expect([u.search, u.username, u.password, u.port], l.url).toEqual(['', '', '', '']);
      expect(l.label.length).toBeGreaterThan(5);
    }
    expect(new Set(all.map((l) => l.url)).size).toBe(all.length);
  });

  it('provider helpLinks are all part of the registered help links', () => {
    const urls = new Set(listHelpLinks().map((l) => l.url));
    for (const p of PROVIDERS) for (const l of p.helpLinks) expect(urls.has(l.url), l.url).toBe(true);
  });

  it('has no placeholders, angle-bracket tokens, example keys or real-looking secrets in any text', () => {
    const bad = /TODO|TBD|FIXME|lorem|xxx|your[_-](api[_-])?key|<[^>]+>|\bsk-[A-Za-z0-9]|\{\{|Bearer\s/i;
    for (const { name, set } of sets()) {
      for (const f of HELP_FIELDS) {
        for (const s of [set[f].summary, ...set[f].steps, ...set[f].links.map((l) => l.label)]) expect(s, `${name}.${f}`).not.toMatch(bad);
      }
    }
  });

  it('local provider help says Nocturne never starts servers or loads models, and gives the start command', () => {
    const lm = PROVIDERS.find((p) => p.id === 'lm-studio')!.fieldHelp!;
    const ol = PROVIDERS.find((p) => p.id === 'ollama')!.fieldHelp!;
    const flat = (s: FieldHelpSet) => HELP_FIELDS.map((f) => [s[f].summary, ...s[f].steps].join(' ')).join(' ');
    expect(flat(lm)).toMatch(/never starts a server or loads a model/);
    expect(lm.endpoint.steps.join(' ')).toContain('Developer tab');
    expect(lm.endpoint.steps.join(' ')).toContain('lms server start');
    expect(flat(ol)).toMatch(/never starts a server or loads a model/);
    expect(ol.endpoint.steps.join(' ')).toContain('ollama serve');
    expect(PROVIDERS.find((p) => p.id === 'openai')!.fieldHelp!.apiKey.summary).toMatch(/requires a secret API key/);
  });

  it('labels give each help button the accessible name pattern "Help: <field>"', () => {
    expect(HELP_FIELDS.map((f) => `Help: ${HELP_FIELD_LABELS[f]}`)).toEqual(['Help: Endpoint', 'Help: API key', 'Help: Chat model ID', 'Help: Embedding model']);
  });
});

describe('resolveFieldHelp', () => {
  it('uses the preset help when the preset and server type agree', () => {
    const r = resolveFieldHelp('lm-studio', 'openai-compatible', 'endpoint');
    expect(r.source).toBe('preset');
    expect(r.providerLabel).toBe('LM Studio');
    expect(resolveFieldHelp('ollama', 'ollama', 'apiKey').providerLabel).toBe('Ollama');
  });

  it('falls back to generic help with no preset, with Custom, or when the server type was changed away from the preset', () => {
    for (const r of [resolveFieldHelp('', 'ollama', 'endpoint'), resolveFieldHelp(null, 'openai-compatible', 'endpoint'), resolveFieldHelp('custom', 'openai-compatible', 'endpoint'), resolveFieldHelp('ollama', 'openai-compatible', 'endpoint')]) {
      expect(r.source).toBe('generic');
      expect(r.providerLabel).toBeNull();
    }
  });

  it('generic help names no provider and carries no links', () => {
    for (const a of ADAPTER_TYPES) {
      for (const f of HELP_FIELDS) {
        const c = resolveFieldHelp('', a, f).content;
        expect(c.links).toEqual([]);
        expect([c.summary, ...c.steps].join(' ')).not.toMatch(/LM Studio|OpenAI-compatible endpoint at|lms server|ollama serve/);
      }
    }
  });
});

describe('matchHelpUrl (the allowlist behind "open in browser")', () => {
  it('accepts every registered page, with or without its fragment, and returns the registered address', () => {
    for (const l of listHelpLinks()) {
      expect(matchHelpUrl(l.url)).toBe(l.url);
      expect(matchHelpUrl(l.url.split('#')[0])).toBe(l.url);
    }
  });

  it('refuses everything else', () => {
    const first = listHelpLinks()[0]!;
    const origin = new URL(first.url).origin;
    const refused: unknown[] = [
      undefined, null, 42, '', 'not a url', 'https://example.com/', 'http://lmstudio.ai/docs/developer/core/server',
      'https://lmstudio.ai/docs/developer/core/server?token=abc', 'https://user:pw@lmstudio.ai/docs/developer/core/server',
      'https://lmstudio.ai:8443/docs/developer/core/server', 'https://lmstudio.ai.example.com/docs/developer/core/server',
      'https://lmstudio.ai/docs/developer/core/unregistered', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)',
      origin + '/' + 'a'.repeat(400)
    ];
    for (const u of refused) expect(matchHelpUrl(u), String(u)).toBeNull();
  });
});
