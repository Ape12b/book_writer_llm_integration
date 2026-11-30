// R1.8: the stored provider identity agrees with the registry, and an unassigned connection gets generic help.
import { describe, expect, it } from 'vitest';
import { PROVIDER_ADAPTER, STORED_PROVIDERS, UNASSIGNED_PROVIDER, providerFitsAdapter } from '@nocturne/domain';
import { PROVIDERS, providerOf, resolveFieldHelp } from './registry';

describe('stored provider identity', () => {
  it('lists exactly the registry providers plus unassigned', () => {
    expect([...STORED_PROVIDERS].sort()).toEqual([UNASSIGNED_PROVIDER, ...PROVIDERS.map((p) => p.id)].sort());
  });

  it('requires, for each provider, the server type the registry gives it (custom and unassigned accept any)', () => {
    for (const p of PROVIDERS) {
      if (p.id === 'custom') { expect(PROVIDER_ADAPTER.custom).toBeNull(); continue; }
      expect(PROVIDER_ADAPTER[p.id], p.id).toBe(p.adapterType);
    }
    expect(providerFitsAdapter('ollama', 'openai-compatible')).toBe(false);
    expect(providerFitsAdapter('lm-studio', 'ollama')).toBe(false);
    expect(providerFitsAdapter('openai', 'ollama')).toBe(false);
    expect(providerFitsAdapter('custom', 'ollama')).toBe(true);
    expect(providerFitsAdapter('unassigned', 'openai-compatible')).toBe(true);
  });

  it('gives unassigned generic help that names no provider, and a stored provider its own help', () => {
    expect(providerOf('unassigned')).toBe('');
    expect(providerOf('lm-studio')).toBe('lm-studio');
    const generic = resolveFieldHelp(providerOf('unassigned'), 'openai-compatible', 'endpoint');
    expect(generic).toMatchObject({ source: 'generic', providerLabel: null });
    expect(JSON.stringify(generic.content)).not.toMatch(/LM Studio/);
    expect(resolveFieldHelp(providerOf('lm-studio'), 'openai-compatible', 'endpoint')).toMatchObject({ source: 'preset', providerLabel: 'LM Studio' });
    expect(resolveFieldHelp(providerOf('custom'), 'openai-compatible', 'endpoint').source).toBe('generic');
  });
});
