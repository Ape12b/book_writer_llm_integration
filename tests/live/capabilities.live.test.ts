// LIVE capability verification (opt-in): ONE real generation request and TWO real embedding requests to a server the user runs, sent
// through the app's own ConnectionTester and provider adapter. Unmet prerequisites (variable unset, endpoint unreachable, model not
// loaded) make the test SKIPPED with the reason printed, never a pass. See docs/VALIDATION_LOG.md ("Task 12 live validation").
//
//   $env:NOCTURNE_LIVE_ENDPOINT='http://127.0.0.1:1234/v1'
//   $env:NOCTURNE_LIVE_GENERATION_MODEL='<a chat model that is ALREADY LOADED>'
//   $env:NOCTURNE_LIVE_EMBEDDING_MODEL='<an embedding model that is ALREADY LOADED>'
//   npx vitest run tests/live/capabilities.live.test.ts
//
// Safety: only fixed tiny text is sent (no books, no manuscript), to the address you give (use your own local server). It never loads
// or fetches a model: it asks GET /api/v0/models first and skips unless each model is reported "loaded".
import { describe, expect, it } from 'vitest';
import { checkEndpoint } from '@nocturne/domain';
import { ADAPTERS, ConnectionTester } from '@nocturne/ai';
import { checkPrereqs, env, skipUnmet } from './support';

const genPre = await checkPrereqs({ generation: true });
const embPre = await checkPrereqs({ embedding: true });

function target(model: string) {
  const c = checkEndpoint(env.adapter, env.endpoint);
  if (!c.ok) throw new Error(c.message);
  return { id: 'live', revision: 1, adapterType: env.adapter, endpoint: c.endpoint, modelId: model, apiKey: env.apiKey };
}

describe('live capability checks', () => {
  it('one real tiny generation request is answered', async (ctx) => {
    skipUnmet(ctx, genPre);
    const t = new ConnectionTester({ minimalRequestTimeoutMs: 120_000 });
    const s = await t.testCapability('generation', target(env.genModel!));
    const g = s.capabilities.generation;
    console.log(`LIVE generation model=${env.genModel}: state=${g.state} ${g.durationMs}ms :: ${g.detail}`);
    // The app only needs a well-formed answer. An empty reply (for example a reasoning model that spends its 8 tokens thinking) is
    // recorded as a warning, not hidden.
    if (/, 0 characters/.test(g.detail)) console.warn('LIVE WARNING: the model answered with an EMPTY reply text under the tiny token limit.');
    expect(g.state).toBe('verified');
  });

  it('real embedding requests return vectors of one consistent length, also across two calls', async (ctx) => {
    skipUnmet(ctx, embPre);
    const t = new ConnectionTester({ minimalRequestTimeoutMs: 120_000 });
    const s = await t.testCapability('embedding', target(''), env.embModel!);
    const e = s.capabilities.embedding;
    console.log(`LIVE embedding (ConnectionTester, 2 phrases) model=${env.embModel}: state=${e.state} dim=${e.dimension} ${e.durationMs}ms`);
    expect(e.state).toBe('verified');
    expect(e.dimension).toBeGreaterThan(0);

    // Second, separate call through the same adapter with different fixed text: the length must match the first call.
    const adapter = ADAPTERS[env.adapter];
    const c = target(env.embModel!);
    const started = Date.now();
    const vecs = await adapter.embed({ endpoint: c.endpoint, modelId: env.embModel!, apiKey: env.apiKey }, ['The ferry crosses the lake at dawn.', 'Bees sleep on the archive roof.'],
      { timeoutMs: 60_000, minimalRequestTimeoutMs: 120_000 });
    const ms = Date.now() - started;
    console.log(`LIVE embedding (adapter, 2nd call, 2 phrases): vectors=${vecs.length} dim=${vecs[0]!.length} ${ms}ms`);
    expect(vecs).toHaveLength(2);
    expect(vecs[0]!.length).toBe(e.dimension);
    expect(vecs[1]!.length).toBe(e.dimension);
  });
});
