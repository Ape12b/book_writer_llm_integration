// View logic for the model picker (refinement NF-05, task 4). Pure functions: wording, states and the "never overwrite silently" rule.
// A discovery proves ONLY that the server answered and named models (and, where the runtime says so, which are loaded).
// It never shows a model as working; generation and embedding results come from their own tests (see testOutcome).
import type { AdapterType, CapabilityResult, DiscoveredModel, DiscoveryError, DiscoveryResult, ModelKindHint, ModelLoadedState } from '@nocturne/domain';

/** Exactly three labels. 'Unknown' is shown whenever the runtime did not report the state; it never means "not loaded". */
export const loadedLabel = (s: ModelLoadedState): 'Loaded' | 'Not loaded' | 'Unknown' => (s === true ? 'Loaded' : s === false ? 'Not loaded' : 'Unknown');

/** Shown only when the runtime reported a type for the model. Never derived from a name. */
export const KIND_LABELS: Record<ModelKindHint, string> = { llm: 'Language model', vlm: 'Vision language model', embedding: 'Embedding model', decision: 'Decision model' };
export const kindLabel = (m: DiscoveredModel): string => (m.kindHint ? `${KIND_LABELS[m.kindHint]} (reported by the server)` : 'Not reported');

/** Identifies what a result was asked about; a result for a different address, server type, preset or connection is stale. */
export const discoverySignature = (adapterType: AdapterType, endpoint: string, presetId: string, connectionId: string | null): string =>
  [adapterType, endpoint.trim(), presetId, connectionId ?? ''].join('|');

/** Plain-language outcome of one error kind: what happened, and what the user can do. Prose & Plunder never starts or fixes the server. */
export function discoveryProblem(error: DiscoveryError, endpoint: string): { heading: string; text: string } {
  const where = endpoint === '' ? 'the server' : endpoint;
  const detail = error.message ? ` Details: ${error.message}` : '';
  switch (error.kind) {
    case 'unreachable':
      return { heading: 'The server is offline or unreachable', text: `Nothing answered at ${where}. The server may not be running, or the address or port may be wrong. Prose & Plunder never starts a server: start it yourself, then press Refresh.${detail}` };
    case 'timeout':
      return { heading: 'The server did not answer in time', text: `${where} did not respond before the time limit. It may be busy or starting up. Try Refresh again, or enter the model name by hand.${detail}` };
    case 'auth_failed':
      return { heading: 'Sign-in failed', text: `The server rejected the request, so it needs a valid API key (or this one is wrong). Check the API key field above. Nothing about the key was stored by this check.${detail}` };
    case 'not_found':
      return { heading: 'The model list was not found at this address', text: `The server answered, but not with a model list at this address. Check the address (many servers end in /v1) and the server type.${detail}` };
    case 'unsupported':
      return { heading: 'This server does not offer a model list', text: `You can still type the model name in the fields below.${detail}` };
    case 'rate_limited':
      return { heading: 'The server asked to slow down', text: `Wait a moment and press Refresh again, or type the model name by hand.${detail}` };
    case 'bad_response':
      return { heading: 'The answer was not a model list', text: `The server answered, but not like the selected server type. Check that the server type and address match the server.${detail}` };
    case 'cancelled':
      return { heading: 'Detection cancelled', text: 'Nothing changed. Press Detect models to try again.' };
  }
}

export const EMPTY_LIST_TEXT = 'The server answered but lists no models. Nothing may be installed or loaded, or the server may not list them. Prose & Plunder does not download or load models: add or load one in LM Studio or Ollama yourself and press Refresh, or type a model name by hand.';

/** The not-loaded explanation. Never shown for unknown. */
export const notLoadedText = (id: string): string =>
  `“${id}” is listed but not loaded. Prose & Plunder will not load it for you. Load it yourself in LM Studio (or run it in Ollama), then press Refresh models.`;
export const unknownLoadedText = (id: string, note: string | null): string =>
  `Whether “${id}” is loaded is unknown: ${note ?? 'the server did not report it'}. Unknown does not mean not loaded.`;

/** Loaded state for the whole result, in words. Honest about when the runtime did not say. */
export function loadedSourceText(result: DiscoveryResult, ctx: { adapterType: AdapterType; presetId: string }): string {
  if (result.loadedStateSource !== 'none') {
    return `Reported by the server (${result.loadedStateSource}). ${result.loadedStateNote ?? ''}`.trim();
  }
  const base = result.loadedStateNote ?? 'The loaded state was not reported, so it is unknown for every model.';
  // The provider is saved with the connection and never guessed. Only an unassigned or Custom OpenAI-compatible server gets the hint.
  const hint = ctx.adapterType === 'openai-compatible' && (ctx.presetId === '' || ctx.presetId === 'custom')
    ? ' If this is LM Studio, choose LM Studio as the provider above and Refresh to ask it. Press Save to remember the provider for this connection.'
    : '';
  return `${base}${hint}`;
}

/** The line announced politely when a detection finishes. */
export function summarizeDiscovery(result: DiscoveryResult): string {
  if (result.error) return `${discoveryProblem(result.error, result.endpoint).heading}.`;
  const n = result.models.length;
  if (n === 0) return 'The server answered and lists no models.';
  const loaded = result.models.filter((m) => m.loaded === true).length;
  const known = result.loadedStateSource !== 'none';
  return `${n} model${n === 1 ? '' : 's'} listed${result.modelsTruncated ? ' (first 200)' : ''}. ${known ? `${loaded} reported as loaded.` : 'Loaded state is unknown.'} Listing does not show that a model works.`;
}

/**
 * Result of the existing capability tests for one model. A test belongs to the model it used: any other model is "not tested".
 * Detection never feeds this.
 */
export function testOutcome(cap: CapabilityResult | undefined, modelId: string): 'passed' | 'failed' | 'not tested' {
  if (!cap || cap.model !== modelId) return 'not tested';
  return cap.state === 'verified' ? 'passed' : cap.state === 'failed' ? 'failed' : 'not tested';
}

/** Choosing a detected model: fill an empty field, accept the same value, but ask before replacing something typed. */
export function pickAction(current: string, picked: string): 'fill' | 'same' | 'confirm' {
  const c = current.trim();
  if (c === '') return 'fill';
  return c === picked ? 'same' : 'confirm';
}

/** What the picker knows about a typed or chosen model name, compared with the last result. Null when nothing was detected. */
export function stateOfName(result: DiscoveryResult | null, name: string): DiscoveredModel | 'absent' | null {
  if (!result || result.error || name.trim() === '') return null;
  return result.models.find((m) => m.id === name.trim()) ?? 'absent';
}
