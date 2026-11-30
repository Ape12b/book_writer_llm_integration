// Provider registry (refinement NF-04). Provider knowledge is DATA: the connection form reads these definitions and holds no
// provider logic of its own. This module is pure (no network, no storage, no Node APIs) so the renderer can import it through
// the `@nocturne/ai/providers` subpath without pulling in the main-process code of `@nocturne/ai`.
//
// Facts below were checked against official documentation on 2026-11-25; see docs/TECH_DECISIONS.md ("Provider presets").
// A preset only pre-fills editable fields. It never starts a runtime, fetches or loads a model, or sends a request.
import { ADAPTER_TYPES, PROVIDER_IDS, UNASSIGNED_PROVIDER, checkEndpoint, isProviderId, type AdapterType, type ProviderId, type StoredProvider } from '@nocturne/domain';
import { GENERIC_HELP, LINKS, LM_STUDIO_HELP, OLLAMA_HELP, OPENAI_HELP, allHelpLinks, type FieldHelpContent, type FieldHelpSet, type HelpField, type ProviderHelpLink } from './help';
export * from './help';

// The identifiers live in the domain package because saved connections store them (R1.8); they are re-exported here unchanged.
export { PROVIDER_IDS, isProviderId, type ProviderId };

/** Preset value for a stored provider: `unassigned` has no provider (empty), so its help and discovery are generic. */
export const providerOf = (stored: StoredProvider): ProviderId | '' => (stored === UNASSIGNED_PROVIDER ? '' : stored);

/** `none`: no key is expected. `optional`: works without a key, accepts one. `required`: the service rejects requests without a key. */
export type ProviderAuth = 'none' | 'optional' | 'required';
export type ProviderField = 'name' | 'endpoint' | 'modelId' | 'apiKey';

export interface ProviderDefinition {
  id: ProviderId;
  /** Shown in the preset selector. */
  label: string;
  /** One sentence for the selector hint. */
  summary: string;
  adapterType: AdapterType;
  /** Null for Custom: nothing is pre-filled. */
  defaultEndpoint: string | null;
  /** Suggested connection name; null for Custom. */
  defaultName: string | null;
  auth: ProviderAuth;
  /** Fields the user has to fill in before a connection of this kind can be saved and used. */
  requiredFields: readonly ProviderField[];
  /** What the adapter can ask this kind of server. Model IDs always come from discovery or manual entry, never from a built-in list. */
  discovery: { listModels: boolean };
  /** Official documentation, verified 2026-11-25. */
  helpLinks: readonly ProviderHelpLink[];
  /** Per-field help (NF-06). Null for Custom: its help is generic and depends only on the server type. */
  fieldHelp: FieldHelpSet | null;
  /** Plain-language note shown with the preset. */
  note: string;
}

export const PROVIDERS: readonly ProviderDefinition[] = [
  {
    id: 'lm-studio',
    label: 'LM Studio',
    summary: 'A local LM Studio server (OpenAI-compatible API).',
    adapterType: 'openai-compatible',
    defaultEndpoint: 'http://127.0.0.1:1234/v1',
    defaultName: 'LM Studio',
    auth: 'optional',
    requiredFields: ['name', 'endpoint'],
    discovery: { listModels: true },
    helpLinks: [LINKS.lmOpenAi, LINKS.lmAuth],
    fieldHelp: LM_STUDIO_HELP,
    note: 'Start the LM Studio server yourself and load a model there. Nocturne does not start it or load models. By default LM Studio needs no API key; enter one only if you turned token authentication on.'
  },
  {
    id: 'ollama',
    label: 'Ollama',
    summary: 'A local Ollama server (native API).',
    adapterType: 'ollama',
    defaultEndpoint: 'http://127.0.0.1:11434',
    defaultName: 'Ollama',
    auth: 'none',
    requiredFields: ['name', 'endpoint'],
    discovery: { listModels: true },
    helpLinks: [LINKS.ollamaIntro, LINKS.ollamaAuth],
    fieldHelp: OLLAMA_HELP,
    note: 'Start Ollama yourself and pull a model with Ollama. Nocturne does not start it or download models. The local server needs no API key.'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    summary: 'The hosted OpenAI API. Needs an API key. Requests leave this computer.',
    adapterType: 'openai-compatible',
    defaultEndpoint: 'https://api.openai.com/v1',
    defaultName: 'OpenAI',
    auth: 'required',
    requiredFields: ['name', 'endpoint', 'apiKey'],
    discovery: { listModels: true },
    helpLinks: [LINKS.openAiAuth],
    fieldHelp: OPENAI_HELP,
    note: 'Requests go over the internet to OpenAI and may be billed to your account. Nothing from your library is sent unless you approve sources for an assistant that uses this connection.'
  },
  {
    id: 'custom',
    label: 'Custom',
    summary: 'Any Ollama or OpenAI-compatible server you configure yourself.',
    adapterType: 'openai-compatible',
    defaultEndpoint: null,
    defaultName: null,
    auth: 'optional',
    requiredFields: ['name', 'endpoint'],
    discovery: { listModels: true },
    helpLinks: [],
    fieldHelp: null,
    note: 'Nothing is filled in. Choose the server type and enter the address yourself.'
  }
];

export function getProvider(id: ProviderId): ProviderDefinition {
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown provider preset: ${String(id)}`);
  return p;
}

export interface ResolvedFieldHelp {
  content: FieldHelpContent;
  /** 'preset': written for the chosen provider. 'generic': depends only on the server type and names no provider. */
  source: 'preset' | 'generic';
  /** The provider label when `source` is 'preset'. */
  providerLabel: string | null;
}

/**
 * Chooses the help for one field. The provider is the one chosen in the form, which starts from the connection's saved provider
 * (R1.8) and is never guessed from the address. If the server type does not match the provider, or no provider (or Custom or
 * unassigned) is chosen, the generic help for that server type is returned.
 */
export function resolveFieldHelp(presetId: ProviderId | '' | null, adapterType: AdapterType, field: HelpField): ResolvedFieldHelp {
  if (presetId) {
    const def = getProvider(presetId);
    if (def.fieldHelp !== null && def.adapterType === adapterType) return { content: def.fieldHelp[field], source: 'preset', providerLabel: def.label };
  }
  return { content: GENERIC_HELP[adapterType][field], source: 'generic', providerLabel: null };
}

/** Test and tooling aid: every help link the app can show, with duplicates removed. */
export const listHelpLinks = (): ProviderHelpLink[] => allHelpLinks();

// ---------------------------------------------------------------------------------------------------------------------
// Fill planning: "fill empty fields, ask before replacing populated ones".

export type PresetField = 'name' | 'adapterType' | 'endpoint';
export const PRESET_FIELD_LABELS: Record<PresetField, string> = { name: 'Name', adapterType: 'Server type', endpoint: 'Server address' };

/** What the form holds right now. `adapterPopulated` is false while the server type is still the untouched default of a new form. */
export interface PresetFormState {
  name: string;
  adapterType: AdapterType;
  adapterPopulated: boolean;
  endpoint: string;
  /** Not changed by presets; carried so callers can pass the whole form. */
  modelId?: string;
}
export interface PresetChange { field: PresetField; from: string; to: string }
export interface PresetPlan {
  /** Empty fields that the preset fills without asking. */
  fills: PresetChange[];
  /** Populated fields that differ from the preset. These are only changed after the user confirms. */
  replaces: PresetChange[];
  /** Populated fields that already equal the preset value. */
  same: PresetField[];
}

const norm = (s: string): string => s.trim();

/** Pure: decides, per field, whether a preset may fill it silently, needs confirmation, or already matches. Model and key are never touched. */
export function planPresetFill(def: ProviderDefinition, form: PresetFormState): PresetPlan {
  const plan: PresetPlan = { fills: [], replaces: [], same: [] };
  const consider = (field: PresetField, from: string, to: string | null, populated: boolean): void => {
    if (to === null) return; // Custom has no value for this field
    if (!populated) plan.fills.push({ field, from, to });
    else if (norm(from) === norm(to)) plan.same.push(field);
    else plan.replaces.push({ field, from, to });
  };
  consider('name', form.name, def.defaultName, norm(form.name) !== '');
  consider('adapterType', form.adapterType, def.id === 'custom' ? null : def.adapterType, form.adapterPopulated);
  consider('endpoint', form.endpoint, def.defaultEndpoint, norm(form.endpoint) !== '');
  return plan;
}

/** Applies a plan: the silent fills, plus the replacements when `includeReplaces` is true (the user confirmed). */
export function applyPresetPlan<T extends { name: string; adapterType: AdapterType; endpoint: string }>(form: T, plan: PresetPlan, includeReplaces: boolean): T {
  const out = { ...form };
  for (const c of [...plan.fills, ...(includeReplaces ? plan.replaces : [])]) {
    if (c.field === 'adapterType') out.adapterType = c.to as AdapterType;
    else out[c.field] = c.to;
  }
  return out;
}

/** Display text for a field value in a confirmation list. */
export function describePresetValue(field: PresetField, value: string): string {
  if (field === 'adapterType') return value === 'ollama' ? 'Ollama (native API)' : 'OpenAI-compatible API';
  return value === '' ? '(empty)' : value;
}

/**
 * True when the address still points at the preset's own service, that service rejects requests without a key, and no key is
 * present (typed now or already stored). Once the user edits the address to something else the preset no longer decides.
 */
export function presetNeedsKey(def: ProviderDefinition, endpoint: string, hasKey: boolean): boolean {
  if (def.auth !== 'required' || hasKey || def.defaultEndpoint === null) return false;
  const c = checkEndpoint(def.adapterType, endpoint);
  return c.ok && c.endpoint === def.defaultEndpoint;
}
/** Self-check used by tests: every definition is internally consistent and its default address passes the app's own endpoint validation. */
export function validateProviderDefinitions(defs: readonly ProviderDefinition[] = PROVIDERS): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const d of defs) {
    if (ids.has(d.id)) problems.push(`${d.id}: duplicate id`);
    ids.add(d.id);
    if (!(ADAPTER_TYPES as readonly string[]).includes(d.adapterType)) problems.push(`${d.id}: unknown adapter ${d.adapterType}`);
    if (d.defaultEndpoint !== null) {
      const c = checkEndpoint(d.adapterType, d.defaultEndpoint);
      if (!c.ok) problems.push(`${d.id}: default endpoint rejected: ${c.message}`);
      else if (c.endpoint !== d.defaultEndpoint) problems.push(`${d.id}: default endpoint is not normalized (${c.endpoint})`);
    }
    if (d.auth === 'required' && !d.requiredFields.includes('apiKey')) problems.push(`${d.id}: key required but apiKey not listed`);
    if (d.auth !== 'required' && d.requiredFields.includes('apiKey')) problems.push(`${d.id}: apiKey listed but auth is ${d.auth}`);
    for (const l of d.helpLinks) if (!/^https:\/\//.test(l.url)) problems.push(`${d.id}: help link is not https: ${l.url}`);
  }
  return problems;
}
