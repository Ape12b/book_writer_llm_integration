// LIVE model discovery (opt-in, NF-05). Read-only GET requests only: the model list and the runtime's own loaded-state report. It never
// loads, pulls, starts or chats with a model. If a prerequisite is unmet (variable unset, endpoint unreachable) the test is reported as
// SKIPPED with the reason printed; it is never counted as a pass.
//   PowerShell:  $env:NOCTURNE_LIVE_ADAPTER='openai-compatible'; $env:NOCTURNE_LIVE_ENDPOINT='http://127.0.0.1:1234/v1'; npx vitest run tests/live/discovery.live.test.ts
//   Optional:    NOCTURNE_LIVE_PRESET (lm-studio | ollama | openai | custom; default lm-studio for openai-compatible, none for ollama), NOCTURNE_LIVE_API_KEY.
import { describe, expect, it } from 'vitest';
import { checkEndpoint, type DiscoveredModel } from '@nocturne/domain';
import { discoverModels, isProviderId, type ProviderId } from '@nocturne/ai';
import { checkPrereqs, env, skipUnmet } from './support';

const pre = await checkPrereqs({ reachableOnly: true });
const presetEnv = process.env.NOCTURNE_LIVE_PRESET;
const presetId: ProviderId | undefined = presetEnv !== undefined ? (isProviderId(presetEnv) ? presetEnv : undefined) : env.adapter === 'openai-compatible' ? 'lm-studio' : undefined;

describe('live model discovery', () => {
  it('lists models from the real server with honest loaded states (read-only)', async (ctx) => {
    skipUnmet(ctx, pre);
    const c = checkEndpoint(env.adapter, env.endpoint);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const r = await discoverModels({ adapterType: env.adapter, endpoint: c.endpoint, apiKey: env.apiKey, presetId }, { timeoutMs: 15_000 });
    console.log(`LIVE discovery ${env.adapter} preset=${presetId ?? 'none'} ${c.destination} reachable=${r.reachable} source=${r.loadedStateSource} models=${r.models.length} ${r.durationMs}ms`);
    for (const m of r.models) console.log(`LIVE   ${m.id} loaded=${String(m.loaded)} kind=${m.kindHint ?? '-'}`);
    if (r.loadedStateNote) console.log(`LIVE   note: ${r.loadedStateNote}`);
    expect(r.error).toBeNull();
    expect(r.reachable).toBe(true);
    expect(r.models.length).toBeGreaterThan(0);
    expect(new Set(r.models.map((m) => m.id)).size).toBe(r.models.length);
    for (const m of r.models) expect([true, false, 'unknown']).toContain(m.loaded);
    if (env.apiKey) expect(JSON.stringify(r)).not.toContain(env.apiKey);
    // Discovery returns no capability claims: nothing in the result says a model generates or embeds.
    expect(JSON.stringify(r)).not.toMatch(/"(generation|embedding)"\s*:/);

    if (presetId === 'lm-studio') {
      expect(r.loadedStateSource).not.toBe('none');
      // Independent cross-check against the raw legacy endpoint (a different code path in this file), where it exists.
      const raw = await fetch(`${new URL(c.endpoint).origin}/api/v0/models`, { signal: AbortSignal.timeout(5000), redirect: 'manual', headers: env.apiKey ? { Authorization: `Bearer ${env.apiKey}` } : {} }).catch(() => null);
      if (raw?.ok) {
        const j = (await raw.json()) as { data?: { id: string; state?: string; type?: string }[] };
        let compared = 0;
        for (const x of j.data ?? []) {
          const m: DiscoveredModel | undefined = r.models.find((y) => y.id === x.id);
          if (!m || (x.state !== 'loaded' && x.state !== 'not-loaded')) continue;
          expect(m.loaded, `${x.id} state ${x.state}`).toBe(x.state === 'loaded');
          compared++;
        }
        console.log(`LIVE   cross-checked ${compared} model(s) against /api/v0/models`);
        expect(compared).toBeGreaterThan(0);
      } else {
        console.log('LIVE   /api/v0/models not available for cross-check (not a failure)');
      }
    }
    if (env.adapter === 'ollama') expect(r.loadedStateSource).toBe('/api/ps');
  });

  it('reports a wrong port as unreachable without scanning anything else', async (ctx) => {
    skipUnmet(ctx, pre);
    // Port 1 on this computer: nothing listens there. Only that one address is contacted.
    const r = await discoverModels({ adapterType: env.adapter, endpoint: env.adapter === 'ollama' ? 'http://127.0.0.1:1' : 'http://127.0.0.1:1/v1', apiKey: null, presetId }, { timeoutMs: 5000 });
    expect(r.reachable).toBe(false);
    expect(r.error?.kind).toMatch(/unreachable|timeout/);
  });
});
