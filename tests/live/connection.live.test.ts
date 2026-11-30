// LIVE provider verification (opt-in). If a prerequisite is unmet (variable unset, endpoint unreachable) the test is reported as
// SKIPPED with the reason printed; it is never counted as a pass. A normal `npm test` never touches the network.
//   PowerShell:  $env:NOCTURNE_LIVE_ADAPTER='openai-compatible'; $env:NOCTURNE_LIVE_ENDPOINT='http://127.0.0.1:1234/v1'; npx vitest run tests/live
//   Optional:    NOCTURNE_LIVE_MODEL (a model the server lists), NOCTURNE_LIVE_API_KEY (never write a key into a file).
// It only lists models (and never fetches, loads or chats).
import { describe, expect, it } from 'vitest';
import { checkEndpoint } from '@nocturne/domain';
import { ConnectionTester } from '@nocturne/ai';
import { checkPrereqs, env, skipUnmet } from './support';

const pre = await checkPrereqs({ reachableOnly: true });

describe('live provider connection test', () => {
  it('lists models from the real server and reports honest states', async (ctx) => {
    skipUnmet(ctx, pre);
    const c = checkEndpoint(env.adapter, env.endpoint);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const t = new ConnectionTester({ timeoutMs: 15_000 });
    const base = { id: 'live', revision: 1, adapterType: env.adapter, endpoint: c.endpoint, apiKey: env.apiKey };
    const noModel = await t.test({ ...base, modelId: '' });
    console.log(`LIVE ${env.adapter} ${c.destination} state=${noModel.state} models=${noModel.models.length} ${noModel.durationMs}ms`);
    expect(noModel.state).toBe('unconfigured');
    expect(noModel.models.length).toBeGreaterThan(0);
    const wrong = await t.test({ ...base, id: 'live2', modelId: 'definitely-not-a-model-xyz' });
    expect(wrong.state).toBe('model_missing');
    const model = process.env.NOCTURNE_LIVE_MODEL ?? noModel.models[0]!;
    const ok = await t.test({ ...base, id: 'live3', modelId: model });
    console.log(`LIVE model=${model} state=${ok.state}`);
    expect(ok.state).toBe('available');
  });
});
