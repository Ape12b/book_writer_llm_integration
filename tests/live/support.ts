// Shared prerequisites for the opt-in LIVE tests. A live test whose prerequisites are not met must be reported as SKIPPED with a
// visible reason, never as a pass. `skipUnmet(ctx, pre)` does that (vitest ctx.skip) and also prints the reason to the console.
//
// This file only ever sends GET requests that list models. It never loads, pulls or starts a model: for LM Studio it reads
// GET /api/v0/models and refuses to continue unless each needed model is reported as "loaded" (a request to an unloaded model can
// make LM Studio load it just-in-time, which Nocturne must not trigger).
import type { TestContext } from 'vitest';
import { checkEndpoint, type AdapterType } from '@nocturne/domain';

export const env = {
  endpoint: process.env.NOCTURNE_LIVE_ENDPOINT,
  adapter: (process.env.NOCTURNE_LIVE_ADAPTER ?? 'openai-compatible') as AdapterType,
  genModel: process.env.NOCTURNE_LIVE_GENERATION_MODEL,
  embModel: process.env.NOCTURNE_LIVE_EMBEDDING_MODEL,
  apiKey: process.env.NOCTURNE_LIVE_API_KEY ?? null,
  allowUnknown: process.env.NOCTURNE_LIVE_ALLOW_UNKNOWN_STATE === '1'
};

export interface Prereq { ok: boolean; reason: string; endpoint: string }

type LoadState = 'loaded' | 'not-loaded' | 'unknown';

async function listState(origin: string, models: readonly string[]): Promise<{ states: Map<string, LoadState>; error: string | null }> {
  const states = new Map<string, LoadState>();
  try {
    const res = await fetch(`${origin}/api/v0/models`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    if (!res.ok) {
      for (const m of models) states.set(m, 'unknown');
      return { states, error: `GET /api/v0/models answered HTTP ${res.status} (the server cannot report load state)` };
    }
    const j = (await res.json()) as { data?: { id: string; state?: string }[] };
    for (const m of models) {
      const found = j.data?.find((x) => x.id === m);
      states.set(m, found === undefined ? 'unknown' : found.state === 'loaded' ? 'loaded' : found.state === 'not-loaded' ? 'not-loaded' : 'unknown');
    }
    return { states, error: null };
  } catch (e) {
    return { states, error: `endpoint unreachable (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** Decides whether a live test may run. `need` lists what it uses: models must be loaded already. */
export async function checkPrereqs(need: { generation?: boolean; embedding?: boolean; reachableOnly?: boolean }): Promise<Prereq> {
  const no = (reason: string): Prereq => ({ ok: false, reason, endpoint: env.endpoint ?? '' });
  if (!env.endpoint) return no('NOCTURNE_LIVE_ENDPOINT is not set (live tests are opt-in)');
  const c = checkEndpoint(env.adapter, env.endpoint);
  if (!c.ok) return no(`NOCTURNE_LIVE_ENDPOINT is not a usable address: ${c.message}`);
  const models: string[] = [];
  if (need.generation) {
    if (!env.genModel) return no('NOCTURNE_LIVE_GENERATION_MODEL is not set');
    models.push(env.genModel);
  }
  if (need.embedding) {
    if (!env.embModel) return no('NOCTURNE_LIVE_EMBEDDING_MODEL is not set');
    models.push(env.embModel);
  }
  const origin = new URL(c.endpoint).origin;
  if (models.length === 0) {
    // Reachability only: ask for the model list.
    try {
      const url = env.adapter === 'ollama' ? `${c.endpoint}/api/tags` : `${c.endpoint}/models`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual', headers: env.apiKey ? { Authorization: `Bearer ${env.apiKey}` } : {} });
      if (!res.ok) return no(`the server answered HTTP ${res.status} to its model list`);
      return { ok: true, reason: '', endpoint: c.endpoint };
    } catch (e) { return no(`endpoint unreachable (${e instanceof Error ? e.message : String(e)})`); }
  }
  const { states, error } = await listState(origin, models);
  if (error && !env.allowUnknown) return no(error);
  for (const m of models) {
    const s = states.get(m) ?? 'unknown';
    if (s === 'loaded') continue;
    if (s === 'unknown' && env.allowUnknown) continue;
    return no(`model "${m}" is not reported as loaded (state: ${s}). Load it yourself in the server; Nocturne never loads models`);
  }
  return { ok: true, reason: '', endpoint: c.endpoint };
}

const announced = new Set<string>();
/** Call first in every live test: reports "skipped" with the reason when a prerequisite is unmet. Never returns quietly. */
export function skipUnmet(ctx: TestContext, pre: Prereq): void {
  if (pre.ok) return;
  const line = `LIVE SKIPPED (not performed, not a pass): ${pre.reason}`;
  if (!announced.has(line)) { announced.add(line); console.warn(line); }
  ctx.skip(line);
}
