import { describe, expect, it } from 'vitest';
import { DISCOVERY_ERROR_KINDS, untestedCapability, type DiscoveryResult } from '@nocturne/domain';
import { discoveryProblem, loadedLabel, loadedSourceText, notLoadedText, pickAction, stateOfName, summarizeDiscovery, testOutcome, unknownLoadedText } from './modelPickerLogic';

const result = (over: Partial<DiscoveryResult> = {}): DiscoveryResult => ({
  reachable: true, endpoint: 'http://127.0.0.1:1234/v1', destination: 'this-computer', adapterType: 'openai-compatible', models: [], modelsTruncated: false,
  loadedStateSource: 'none', loadedStateNote: null, checkedAt: '2026-11-24T00:00:00.000Z', durationMs: 5, error: null, ...over
} as DiscoveryResult);

describe('model picker wording and rules', () => {
  it('shows exactly Loaded / Not loaded / Unknown, and unknown is never "not loaded"', () => {
    expect([true, false, 'unknown' as const].map(loadedLabel)).toEqual(['Loaded', 'Not loaded', 'Unknown']);
    expect(unknownLoadedText('m', null)).toMatch(/does not mean not loaded/i);
    expect(unknownLoadedText('m', null)).not.toMatch(/is listed but not loaded/);
  });

  it('explains that Prose & Plunder will not load a model that is not loaded', () => {
    const t = notLoadedText('qwen');
    expect(t).toMatch(/will not load it/);
    expect(t).toMatch(/LM Studio/);
  });

  it('has a message for every error kind, and none claims that anything works', () => {
    for (const kind of DISCOVERY_ERROR_KINDS) {
      const p = discoveryProblem({ kind, message: 'x', httpStatus: null }, 'http://h');
      expect(p.heading.length).toBeGreaterThan(5);
      expect(p.text.length).toBeGreaterThan(10);
      expect(`${p.heading} ${p.text}`).not.toMatch(/\bworks\b|verified/i);
    }
    expect(discoveryProblem({ kind: 'unreachable', message: '', httpStatus: null }, 'http://h').text).toMatch(/never starts a server/);
    expect(discoveryProblem({ kind: 'auth_failed', message: '', httpStatus: 401 }, 'http://h').heading).toBe('Sign-in failed');
  });

  it('never overwrites a typed value without asking', () => {
    expect(pickAction('', 'a')).toBe('fill');
    expect(pickAction('   ', 'a')).toBe('fill');
    expect(pickAction('a', 'a')).toBe('same');
    expect(pickAction('typed', 'a')).toBe('confirm');
  });

  it('assigns a test result only to the model it used', () => {
    const verified = { ...untestedCapability('generation'), state: 'verified' as const, model: 'a' };
    const failed = { ...verified, state: 'failed' as const };
    expect(testOutcome(verified, 'a')).toBe('passed');
    expect(testOutcome(failed, 'a')).toBe('failed');
    expect(testOutcome(verified, 'b')).toBe('not tested');
    expect(testOutcome(untestedCapability('embedding'), 'a')).toBe('not tested');
    expect(testOutcome(undefined, 'a')).toBe('not tested');
  });

  it('says loaded state is unknown, with the LM Studio provider hint only for an unassigned or Custom OpenAI-compatible server', () => {
    const r = result({ loadedStateNote: 'This kind of server does not say which models are loaded, so the loaded state is unknown.' });
    expect(loadedSourceText(r, { adapterType: 'openai-compatible', presetId: '' })).toMatch(/choose LM Studio as the provider/);
    expect(loadedSourceText(r, { adapterType: 'openai-compatible', presetId: 'custom' })).toMatch(/choose LM Studio as the provider/);
    expect(loadedSourceText(r, { adapterType: 'openai-compatible', presetId: 'lm-studio' })).not.toMatch(/choose LM Studio as the provider/);
    expect(loadedSourceText(r, { adapterType: 'openai-compatible', presetId: 'openai' })).not.toMatch(/LM Studio/);
    expect(loadedSourceText(r, { adapterType: 'openai-compatible', presetId: '' })).not.toMatch(/do not remember|needs it chosen again/);
    expect(loadedSourceText(result({ loadedStateSource: '/api/ps' }), { adapterType: 'ollama', presetId: '' })).toMatch(/Reported by the server/);
  });

  it('summarizes without claiming the models work', () => {
    const models = [{ id: 'a', loaded: true as const }, { id: 'b', loaded: 'unknown' as const }];
    expect(summarizeDiscovery(result({ models, loadedStateSource: '/api/v1/models' }))).toMatch(/2 models listed\. 1 reported as loaded\./);
    expect(summarizeDiscovery(result({ models }))).toMatch(/Loaded state is unknown/);
    expect(summarizeDiscovery(result())).toMatch(/lists no models/);
    expect(summarizeDiscovery(result({ models, loadedStateSource: '/api/ps' }))).toMatch(/does not show that a model works/);
  });

  it('looks up a typed name in the last result', () => {
    const r = result({ models: [{ id: 'a', loaded: false }] });
    expect(stateOfName(r, 'a')).toEqual({ id: 'a', loaded: false });
    expect(stateOfName(r, 'zzz')).toBe('absent');
    expect(stateOfName(r, '')).toBeNull();
    expect(stateOfName(null, 'a')).toBeNull();
    expect(stateOfName(result({ error: { kind: 'timeout', message: '', httpStatus: null } }), 'a')).toBeNull();
  });
});
