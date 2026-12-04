// Grove: model connections, assistant profiles and source scope (G01 to G04, G08 to G10).
// Pure types, validation and rules. No network, no storage, no secrets.
import { AppError, type ErrorCode } from './errors';
import { isUuid } from './settings';

// ---------------------------------------------------------------------------------------------------------------------
// Connections

/** `ollama`: Ollama's native HTTP API. `openai-compatible`: any server that speaks the OpenAI REST shape (OpenAI, LM Studio, llama.cpp server, OpenRouter, ...). */
export const ADAPTER_TYPES = ['ollama', 'openai-compatible'] as const;
export type AdapterType = (typeof ADAPTER_TYPES)[number];
export const isAdapterType = (v: unknown): v is AdapterType => (ADAPTER_TYPES as readonly unknown[]).includes(v);

/** Provider identities a user can assign (refinement R1.8). Provider knowledge (labels, presets, help) lives in `@nocturne/ai/providers`. */
export const PROVIDER_IDS = ['lm-studio', 'ollama', 'openai', 'custom'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export const isProviderId = (v: unknown): v is ProviderId => (PROVIDER_IDS as readonly unknown[]).includes(v);

/**
 * What a saved connection stores. `unassigned` is the value every connection made before provider identity existed gets from the
 * migration, and the default for a new connection nobody assigned. It is shown as "Custom / unknown" and is never inferred from the
 * address or the server type; only an explicit, saved choice replaces it.
 */
export const UNASSIGNED_PROVIDER = 'unassigned' as const;
export const STORED_PROVIDERS = [UNASSIGNED_PROVIDER, ...PROVIDER_IDS] as const;
export type StoredProvider = (typeof STORED_PROVIDERS)[number];
export const isStoredProvider = (v: unknown): v is StoredProvider => (STORED_PROVIDERS as readonly unknown[]).includes(v);

/** The server type each provider speaks. `custom` and `unassigned` can be any. */
export const PROVIDER_ADAPTER: Record<StoredProvider, AdapterType | null> = {
  unassigned: null, custom: null, 'lm-studio': 'openai-compatible', openai: 'openai-compatible', ollama: 'ollama'
};
/** True when the provider can be used with this server type. */
export const providerFitsAdapter = (provider: StoredProvider, adapterType: AdapterType): boolean => PROVIDER_ADAPTER[provider] === null || PROVIDER_ADAPTER[provider] === adapterType;

export const ADAPTER_INFO: Record<AdapterType, { label: string; endpointExample: string; endpointHelp: string }> = {
  ollama: {
    label: 'Ollama (native API)',
    endpointExample: 'http://127.0.0.1:11434',
    endpointHelp: 'The address of a running Ollama server, without /api. Nocturne does not start Ollama or fetch models.'
  },
  'openai-compatible': {
    label: 'OpenAI-compatible API',
    endpointExample: 'http://127.0.0.1:1234/v1',
    endpointHelp: 'The base address of a server that offers /models and /chat/completions, usually ending in /v1. Works with OpenAI, LM Studio, llama.cpp server, OpenRouter and similar.'
  }
};

export const MAX_CONNECTION_NAME = 80;
export const MAX_ENDPOINT = 300;
export const MAX_MODEL_ID = 200;
export const MAX_API_KEY = 1024;
export const MAX_CONNECTIONS = 50;

/** Where a request would go. Derived from the address, never chosen by the user. */
export const DESTINATIONS = ['loopback', 'lan', 'online'] as const;
export type Destination = (typeof DESTINATIONS)[number];
export const DESTINATION_RANK: Record<Destination, number> = { loopback: 0, lan: 1, online: 2 };
export const isDestination = (v: unknown): v is Destination => (DESTINATIONS as readonly unknown[]).includes(v);

export const DESTINATION_LABELS: Record<Destination, string> = {
  loopback: 'This computer',
  lan: 'Local network',
  online: 'Online'
};
export const DESTINATION_EXPLANATIONS: Record<Destination, string> = {
  loopback: 'Stays on this computer.',
  lan: 'Leaves this computer and goes to another device on your network.',
  online: 'Leaves this computer and goes over the internet to a hosted service.'
};
/** Anything that is not this computer needs an explicit confirmation before sources can be attached. */
export const leavesThisComputer = (d: Destination): boolean => d !== 'loopback';

function parseIPv4(h: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

function classifyIPv4(p: number[]): Destination | 'invalid' {
  const [a, b] = p as [number, number, number, number];
  if (a === 0 || a >= 224) return 'invalid'; // unspecified, multicast, reserved, broadcast
  if (a === 127) return 'loopback';
  if (a === 10) return 'lan';
  if (a === 172 && b >= 16 && b <= 31) return 'lan';
  if (a === 192 && b === 168) return 'lan';
  if (a === 169 && b === 254) return 'lan'; // link-local
  if (a === 100 && b >= 64 && b <= 127) return 'lan'; // carrier-grade NAT range, also used by VPN overlays
  return 'online';
}

/** Expands an IPv6 literal (no brackets, no zone) into 8 hextets, or null when it is malformed. */
function parseIPv6(h: string): number[] | null {
  if (!/^[0-9a-f:.]+$/i.test(h) || h.includes(':::')) return null;
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const toGroups = (s: string): number[] | null => {
    if (s === '') return [];
    const out: number[] = [];
    const items = s.split(':');
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.includes('.')) {
        const v4 = i === items.length - 1 ? parseIPv4(item) : null;
        if (!v4) return null;
        out.push(v4[0]! * 256 + v4[1]!, v4[2]! * 256 + v4[3]!);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(item)) return null;
        out.push(parseInt(item, 16));
      }
    }
    return out;
  };
  const head = toGroups(halves[0]!);
  const tail = halves.length === 2 ? toGroups(halves[1]!) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** Classifies a host name or IP literal as this computer, the local network or the internet. Returns 'invalid' for addresses nothing can be sent to. */
export function classifyHost(hostname: string): Destination | 'invalid' {
  let h = hostname.trim().toLowerCase();
  if (h === '') return 'invalid';
  if (h.startsWith('[') && h.endsWith(']')) {
    const g = parseIPv6(h.slice(1, -1));
    if (!g) return 'invalid';
    if (g.every((x) => x === 0)) return 'invalid';
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return 'loopback';
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
      return classifyIPv4([g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255]); // IPv4-mapped
    }
    if ((g[0]! & 0xff00) === 0xff00) return 'invalid'; // multicast
    if ((g[0]! & 0xffc0) === 0xfe80) return 'lan'; // link-local
    if ((g[0]! & 0xfe00) === 0xfc00) return 'lan'; // unique local
    return 'online';
  }
  if (h.endsWith('.')) h = h.slice(0, -1);
  const v4 = parseIPv4(h);
  if (v4) return classifyIPv4(v4);
  if (/^[0-9.]+$/.test(h)) return 'invalid'; // looks numeric but is not a valid dotted address
  if (h === 'localhost' || h.endsWith('.localhost')) return 'loopback';
  if (!h.includes('.')) return 'lan'; // single-label names resolve through the local network
  if (/\.(local|lan|home\.arpa|internal|localdomain)$/.test(h)) return 'lan';
  return 'online';
}

export interface EndpointInfo {
  /** The address as it will be used: scheme, host, port and path, no trailing slash, no query, no credentials. */
  endpoint: string;
  destination: Destination;
  host: string;
  port: number;
  secure: boolean;
  /** Things the user should know but that do not make the address unusable. */
  warnings: string[];
}
export type EndpointCheck = ({ ok: true } & EndpointInfo) | { ok: false; message: string };

/** Checks an address typed by the user (scheme, host, credentials, query) and classifies where it points. Never makes a network request. */
export function checkEndpoint(adapterType: AdapterType, raw: unknown): EndpointCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'Enter the address of the server.' };
  const text = raw.trim();
  if (text === '') return { ok: false, message: 'Enter the address of the server.' };
  if (text.length > MAX_ENDPOINT) return { ok: false, message: `The address is longer than ${MAX_ENDPOINT} characters.` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\s]/.test(text)) return { ok: false, message: 'The address cannot contain spaces or control characters.' };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, message: 'This is not a valid address. Start with http:// or https://, for example ' + ADAPTER_INFO[adapterType].endpointExample + '.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, message: 'Only http:// and https:// addresses are supported.' };
  if (u.username !== '' || u.password !== '') return { ok: false, message: 'Do not put a user name or password in the address. Use the API key field instead.' };
  if (u.search !== '' || u.hash !== '') return { ok: false, message: 'Leave out anything after ? or #. Keys in addresses are not supported; use the API key field.' };
  const destination = classifyHost(u.hostname);
  if (destination === 'invalid') return { ok: false, message: 'This host address cannot be used. Enter a server name or a normal IP address.' };
  const secure = u.protocol === 'https:';
  if (destination === 'online' && !secure) {
    return { ok: false, message: 'Online servers must use https://. Nocturne will not send requests to an internet host without encryption.' };
  }
  let path = u.pathname.replace(/\/+$/, '');
  if (adapterType === 'ollama' && /\/api(\/.*)?$/i.test(path)) {
    return { ok: false, message: 'Enter the Ollama address without /api, for example ' + ADAPTER_INFO.ollama.endpointExample + '.' };
  }
  const warnings: string[] = [];
  if (!secure && destination === 'lan') warnings.push('This address is not encrypted. Anyone on the network can read what is sent. An API key cannot be stored for it.');
  if (adapterType === 'openai-compatible' && path === '') warnings.push('Most OpenAI-compatible servers expect an address ending in /v1.');
  const port = u.port ? Number(u.port) : secure ? 443 : 80;
  if (path === '/') path = '';
  const endpoint = `${u.protocol}//${u.host}${path}`;
  return { ok: true, endpoint, destination, host: u.hostname.replace(/^\[|\]$/g, ''), port, secure, warnings };
}

/** Throws a VALIDATION error naming the field when the address is not acceptable. */
export function assertEndpoint(adapterType: AdapterType, raw: unknown): EndpointInfo {
  const c = checkEndpoint(adapterType, raw);
  if (!c.ok) throw new AppError('VALIDATION', c.message, { field: 'endpoint' });
  return c;
}

/** An API key is only ever sent over an encrypted connection, or to a server on this computer. */
export function credentialProblem(info: Pick<EndpointInfo, 'destination' | 'secure'>): string | null {
  if (info.destination === 'loopback' || info.secure) return null;
  return 'An API key is only sent over https:// or to a server on this computer. Change the address to https:// or remove the key.';
}

export const CONNECTION_STATES = ['unconfigured', 'untested', 'testing', 'available', 'unreachable', 'auth_failed', 'model_missing', 'error'] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];
/**
 * vailable means ONLY that the server answered and (when a model is chosen) lists that model. It does not prove that the model
 * can generate text or embed anything; those are separate capabilities (ConnectionCapabilities) that need their own real request.
 */
export const CONNECTION_STATE_LABELS: Record<ConnectionState, string> = {
  unconfigured: 'Not configured',
  untested: 'Not tested',
  testing: 'Testing…',
  available: 'Model listed',
  unreachable: 'Unreachable',
  auth_failed: 'Sign-in failed',
  model_missing: 'Model not found',
  error: 'Error'
};

/** What a connection can be shown to do. Each needs its own real request; one never implies another. */
export const CAPABILITY_KINDS = ['discovery', 'generation', 'embedding'] as const;
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number];
export const CAPABILITY_STATES = ['untested', 'testing', 'verified', 'failed', 'unsupported'] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];
export const CAPABILITY_TITLES: Record<CapabilityKind, string> = { discovery: 'Model discovery', generation: 'Text generation', embedding: 'Embeddings' };
export const CAPABILITY_EXPLANATIONS: Record<CapabilityKind, string> = {
  discovery: 'The server answered and reported its models. This does NOT show that any model can generate text or embed.',
  generation: 'A real, tiny generation request was answered with a well-formed reply.',
  embedding: 'A real embedding request returned vectors of one consistent length.'
};
export interface CapabilityResult {
  kind: CapabilityKind;
  state: CapabilityState;
  /** Plain-language outcome. Secrets are redacted. */
  detail: string;
  errorCode: ErrorCode | null;
  testedAt: string | null;
  durationMs: number | null;
  /** The model the request used (generation, embedding). Empty for discovery. */
  model: string;
  /** Embedding: the length of the returned vectors. */
  dimension: number | null;
}
export type ConnectionCapabilities = Record<CapabilityKind, CapabilityResult>;
export const CAPABILITY_STATE_LABELS: Record<CapabilityKind, Record<CapabilityState, string>> = {
  discovery: { untested: 'Not tested', testing: 'Testing…', verified: 'Models listed', failed: 'Failed', unsupported: 'No model list' },
  generation: { untested: 'Not tested', testing: 'Testing…', verified: 'Generation verified', failed: 'Generation failed', unsupported: 'Not supported' },
  embedding: { untested: 'Not tested', testing: 'Testing…', verified: 'Embedding verified', failed: 'Embedding failed', unsupported: 'Not supported' }
};
export const untestedCapability = (kind: CapabilityKind, detail?: string): CapabilityResult => ({
  kind, state: 'untested', errorCode: null, testedAt: null, durationMs: null, model: '', dimension: null,
  detail: detail ?? (kind === 'discovery' ? 'Press Test connection to ask the server which models it offers.'
    : kind === 'generation' ? 'Not tested. Press Test generation to send one tiny real request to the chosen model.'
      : 'Not tested. Press Test embedding to send two short fixed phrases to an embedding model.')
});
export const untestedCapabilities = (): ConnectionCapabilities => ({
  discovery: untestedCapability('discovery'), generation: untestedCapability('generation'), embedding: untestedCapability('embedding')
});

/** What a connection test established. Held in memory only: after a restart every connection reads "Not tested". */
export interface ConnectionStatus {
  /** Discovery, generation and embedding, each from its own request (memory only). */
  capabilities: ConnectionCapabilities;
  connectionId: string;
  /** The connection revision this result belongs to. A saved change makes older results stale. */
  connectionRevision: number;
  state: ConnectionState;
  /** Plain-language explanation. Secrets are redacted. */
  detail: string;
  errorCode: ErrorCode | null;
  testedAt: string | null;
  durationMs: number | null;
  httpStatus: number | null;
  /** Model names the server reported (at most 200), when it listed them. */
  models: string[];
  modelsTruncated: boolean;
  /** How the model was checked: by reading the server's model list, or by one minimal request when the server has no list. */
  checkedVia: 'list' | 'minimal-request' | null;
}

export type CredentialState = 'none' | 'stored' | 'missing';

export interface Connection {
  id: string;
  name: string;
  adapterType: AdapterType;
  /** Saved provider identity; `unassigned` (shown as Custom / unknown) until the user assigns one. Never inferred. */
  provider: StoredProvider;
  endpoint: string;
  destination: Destination;
  modelId: string;
  credential: CredentialState;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface ConnectionView {
  connection: Connection;
  status: ConnectionStatus;
}

export interface CredentialStoreInfo {
  /** True when the operating system can protect API keys for this user. When false no key is ever stored. */
  available: boolean;
  description: string;
}

export interface ConnectionInput {
  name: string;
  adapterType: AdapterType;
  /** Null when the caller sent none: the store then keeps the saved value (or `unassigned` for a new connection). */
  provider: StoredProvider | null;
  endpoint: string;
  modelId: string;
}

const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f]/.test(s); // eslint-disable-line no-control-regex

export function cleanName(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string') throw new AppError('VALIDATION', `Enter a ${what}.`, { field: 'name' });
  const n = v.trim().replace(/\s+/g, ' ');
  if (n.length < 1) throw new AppError('VALIDATION', `Enter a ${what}.`, { field: 'name' });
  if (n.length > max) throw new AppError('VALIDATION', `The ${what} can have at most ${max} characters.`, { field: 'name' });
  if (!noControl(n)) throw new AppError('VALIDATION', `The ${what} contains characters that are not allowed.`, { field: 'name' });
  return n;
}

export function cleanModelId(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new AppError('VALIDATION', 'The model name is not valid.', { field: 'modelId' });
  const m = v.trim();
  if (m.length > MAX_MODEL_ID || !noControl(m)) throw new AppError('VALIDATION', `The model name can have at most ${MAX_MODEL_ID} characters and no control characters.`, { field: 'modelId' });
  return m;
}

/** An API key as typed or pasted: trimmed, one line, no spaces. The value is never echoed in an error. */
export function cleanApiKey(v: unknown): string {
  if (typeof v !== 'string') throw new AppError('VALIDATION', 'The API key is not valid.', { field: 'apiKey' });
  const k = v.trim();
  if (k === '') throw new AppError('VALIDATION', 'The API key is empty.', { field: 'apiKey' });
  if (k.length > MAX_API_KEY) throw new AppError('VALIDATION', `The API key is longer than ${MAX_API_KEY} characters.`, { field: 'apiKey' });
  if (/[\s\u0000-\u001f\u007f]/.test(k)) throw new AppError('VALIDATION', 'The API key cannot contain spaces or line breaks.', { field: 'apiKey' }); // eslint-disable-line no-control-regex
  return k;
}

export function validateConnectionInput(raw: Record<string, unknown>): ConnectionInput & { info: EndpointInfo } {
  if (!isAdapterType(raw.adapterType)) throw new AppError('VALIDATION', 'Choose Ollama or an OpenAI-compatible server.', { field: 'adapterType' });
  let provider: StoredProvider | null = null;
  if (raw.provider !== undefined) {
    if (!isStoredProvider(raw.provider)) throw new AppError('VALIDATION', 'Choose LM Studio, Ollama, OpenAI or Custom.', { field: 'provider' });
    if (!providerFitsAdapter(raw.provider, raw.adapterType)) {
      throw new AppError('VALIDATION', 'The provider does not match the server type. Choose a matching provider or Custom.', { field: 'provider', kind: 'provider_mismatch' });
    }
    provider = raw.provider;
  }
  const info = assertEndpoint(raw.adapterType, raw.endpoint);
  return {
    name: cleanName(raw.name, 'connection name', MAX_CONNECTION_NAME),
    adapterType: raw.adapterType,
    provider,
    endpoint: info.endpoint,
    modelId: cleanModelId(raw.modelId),
    info
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Redaction (G02). Used on every message that can reach the screen, a log or a diagnostic report.

const REDACTED = '[redacted]';
const PATTERNS: [RegExp, string | ((...m: string[]) => string)][] = [
  [/(https?:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, `$1${REDACTED}@`],
  [/\b(authorization|proxy-authorization)\s*[:=]\s*[^\r\n"',;]+/gi, `$1: ${REDACTED}`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, `Bearer ${REDACTED}`],
  [/\b(x-api-key|x-goog-api-key|api[-_]?key|apikey|access[-_]?token|auth[-_]?token|client[-_]?secret|secret|password|passwd|token)\s*["']?\s*[:=]\s*["']?[^\s"',;&]+/gi, `$1=${REDACTED}`],
  [/([?&](?:key|api[-_]?key|apikey|token|access_token|auth|secret|signature|sig)=)[^&\s"']+/gi, `$1${REDACTED}`],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED],
  [/\b[A-Za-z0-9]{40,}\b/g, REDACTED]
];

/** Removes every known secret (also in URL-encoded and JSON-escaped form) and anything shaped like a credential. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = String(text);
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length < 4) continue;
    const forms = new Set([s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]);
    for (const f of forms) if (f.length >= 4) out = out.split(f).join(REDACTED);
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep as string);
  return out;
}

/** Redacts, collapses whitespace and shortens a message that came from a server or a library. */
export function safeDetail(text: unknown, secrets: readonly string[] = [], max = 300): string {
  const s = redactSecrets(typeof text === 'string' ? text : text instanceof Error ? text.message : String(text ?? ''), secrets).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// ---------------------------------------------------------------------------------------------------------------------
// Assistant profiles and source scope

export const MAX_PROFILE_NAME = 80;
export const MAX_ROLE = 200;
export const MAX_INSTRUCTIONS = 8000;
export const MAX_PROFILES = 100;
export const MAX_GRANTS_PER_PROFILE = 200;
export const TEMPERATURE_RANGE = { min: 0, max: 2 } as const;
export const MAX_OUTPUT_TOKENS_RANGE = { min: 1, max: 131072 } as const;

export const GRANT_KINDS = ['project', 'libraryItem'] as const;
export type GrantKind = (typeof GRANT_KINDS)[number];
/** What parts of a written project a grant covers. Imported books are granted whole. */
export const GRANT_PARTS = ['manuscript', 'lore', 'notes'] as const;
export type GrantPart = (typeof GRANT_PARTS)[number];
export const GRANT_PART_LABELS: Record<GrantPart, string> = { manuscript: 'Manuscript', lore: 'Lore', notes: 'Brainstorming notes' };
export const isGrantKind = (v: unknown): v is GrantKind => (GRANT_KINDS as readonly unknown[]).includes(v);

/**
 * A durable approval for one assistant to use one source. `confirmedDestination` records how far the user confirmed the data may
 * travel when approving; a connection that is further away than that does not inherit the approval (G04).
 */
export interface SourceGrant {
  id: string;
  profileId: string;
  kind: GrantKind;
  targetId: string;
  /** Title of the project or book, or null when it no longer exists or was removed. */
  targetTitle: string | null;
  parts: GrantPart[];
  allowed: boolean;
  confirmedDestination: Destination;
  /**
   * How far the user confirmed that this source's TEXT may travel to the EMBEDDING service (Task 12). It starts at `loopback` and
   * only the explicit embedding confirmation raises it, so approving a source for a local chat model never sends text to an
   * online embedding service.
   */
  embeddingConfirmedDestination: Destination;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** Stable app assistant. Saved instruction presets remain separate, optional profiles. */
export const DEFAULT_ASSISTANT_ID = 'f18a7f35-54ea-5ec1-8f36-79ca90691974';

export interface AssistantProfile {
  id: string;
  name: string;
  role: string;
  instructions: string;
  connectionId: string | null;
  /** Overrides the connection's model when not empty. */
  modelId: string;
  temperature: number | null;
  maxOutputTokens: number | null;
  grants: SourceGrant[];
  createdAt: string;
  updatedAt: string;
  revision: number;
}

/** A profile as the UI shows it: with the destination of its connection and what it would be allowed to send there. */
export interface AssistantView {
  profile: AssistantProfile;
  /** Null when the profile has no connection (or the connection was deleted). */
  connection: { id: string; name: string; adapterType: AdapterType; destination: Destination; endpoint: string; modelId: string } | null;
  /** The model a request would use: the profile's own, else the connection's, else empty. */
  effectiveModelId: string;
  scope: ScopeResolution;
}

export interface ProfileInput {
  name: string;
  role: string;
  instructions: string;
  connectionId: string | null;
  modelId: string;
  temperature: number | null;
  maxOutputTokens: number | null;
}

export function validateProfileInput(raw: Record<string, unknown>): ProfileInput {
  const role = raw.role === undefined ? '' : raw.role;
  const instructions = raw.instructions === undefined ? '' : raw.instructions;
  if (typeof role !== 'string' || role.length > MAX_ROLE) throw new AppError('VALIDATION', `The role can have at most ${MAX_ROLE} characters.`, { field: 'role' });
  if (typeof instructions !== 'string' || instructions.length > MAX_INSTRUCTIONS) throw new AppError('VALIDATION', `The instructions can have at most ${MAX_INSTRUCTIONS} characters.`, { field: 'instructions' });
  const connectionId = raw.connectionId === undefined || raw.connectionId === null ? null : raw.connectionId;
  if (connectionId !== null && !isUuid(connectionId)) throw new AppError('VALIDATION', 'Choose one of the saved connections.', { field: 'connectionId' });
  const temperature = raw.temperature === undefined || raw.temperature === null ? null : raw.temperature;
  if (temperature !== null && (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < TEMPERATURE_RANGE.min || temperature > TEMPERATURE_RANGE.max)) {
    throw new AppError('VALIDATION', `Temperature must be between ${TEMPERATURE_RANGE.min} and ${TEMPERATURE_RANGE.max}.`, { field: 'temperature' });
  }
  const maxTokens = raw.maxOutputTokens === undefined || raw.maxOutputTokens === null ? null : raw.maxOutputTokens;
  if (maxTokens !== null && (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < MAX_OUTPUT_TOKENS_RANGE.min || maxTokens > MAX_OUTPUT_TOKENS_RANGE.max)) {
    throw new AppError('VALIDATION', `Maximum output length must be a whole number from ${MAX_OUTPUT_TOKENS_RANGE.min} to ${MAX_OUTPUT_TOKENS_RANGE.max}.`, { field: 'maxOutputTokens' });
  }
  return {
    name: cleanName(raw.name, 'assistant name', MAX_PROFILE_NAME),
    role: role.trim(),
    instructions,
    connectionId: connectionId as string | null,
    modelId: cleanModelId(raw.modelId),
    temperature: temperature as number | null,
    maxOutputTokens: maxTokens as number | null
  };
}

/** Validates the parts list of a grant. A project needs at least one part; a book has none. */
export function cleanGrantParts(kind: GrantKind, raw: unknown): GrantPart[] {
  if (kind === 'libraryItem') return [];
  if (!Array.isArray(raw) || raw.length === 0) throw new AppError('VALIDATION', 'Choose at least one part of the project to approve.', { field: 'parts' });
  const out: GrantPart[] = [];
  for (const p of raw) {
    if (!(GRANT_PARTS as readonly unknown[]).includes(p)) throw new AppError('VALIDATION', 'Unknown project part.', { field: 'parts' });
    if (!out.includes(p as GrantPart)) out.push(p as GrantPart);
  }
  return GRANT_PARTS.filter((p) => out.includes(p));
}

export interface ScopeResolution {
  /** Where requests of this profile would go, or null when it has no usable connection. */
  destination: Destination | null;
  /** Grants a request may use right now. */
  effective: SourceGrant[];
  /** Approved, but the connection is further away than the approval covers: nothing is sent until the user confirms. */
  needsConfirmation: SourceGrant[];
  /** Approvals the user withdrew. */
  revoked: SourceGrant[];
  /** Approved but the project or book no longer exists or was removed. */
  unavailable: SourceGrant[];
}

/**
 * The single rule that decides which sources a profile may use with a connection. Called by services before retrieval and before
 * sending (G04); the UI only displays its result. With no connection nothing is effective.
 */
export function resolveScope(grants: readonly SourceGrant[], destination: Destination | null): ScopeResolution {
  const out: ScopeResolution = { destination, effective: [], needsConfirmation: [], revoked: [], unavailable: [] };
  for (const g of grants) {
    if (!g.allowed) out.revoked.push(g);
    else if (g.targetTitle === null) out.unavailable.push(g);
    else if (destination === null) continue;
    else if (DESTINATION_RANK[destination] <= DESTINATION_RANK[g.confirmedDestination]) out.effective.push(g);
    else out.needsConfirmation.push(g);
  }
  return out;
}

/** One sentence for the UI and for tests: what would be sent where. */
export function describeScope(scope: ScopeResolution): string {
  const where = scope.destination === null ? 'nowhere (no connection selected)' : `${DESTINATION_LABELS[scope.destination].toLowerCase()} (${DESTINATION_EXPLANATIONS[scope.destination].replace(/\.$/, '').toLowerCase()})`;
  if (scope.effective.length === 0) return `No source material would be sent. Destination: ${where}.`;
  const names = scope.effective.map((g) => g.targetTitle ?? 'unavailable').join(', ');
  return `Could send: ${names}. Destination: ${where}.`;
}

export interface StarterProfile { name: string; role: string; instructions: string }
/** Optional starting points (G03). They are created only when the user asks, with no connection and no source access. */
export const STARTER_PROFILES: readonly StarterProfile[] = [
  {
    name: 'Line editor',
    role: 'Suggests clearer wording and smoother rhythm for passages you choose.',
    instructions: 'You help an author improve their own prose. Offer concrete rewording as suggestions the author can accept or ignore. Keep the author\'s voice and meaning. Never claim that you changed anything.'
  },
  {
    name: 'Brainstorming partner',
    role: 'Explores ideas, what-ifs and alternatives for plot, characters and settings.',
    instructions: 'You help an author brainstorm. Offer several distinct options with short reasons. Mark clearly what is a new idea and what comes from the author\'s own material. Do not present ideas as established story facts.'
  },
  {
    name: 'Continuity checker',
    role: 'Compares what you ask about with the approved sources and points out contradictions.',
    instructions: 'You check continuity using only the sources the author approved. Quote or cite where each claim comes from. If the approved sources do not answer the question, say so instead of guessing.'
  }
];

/** A summary of all connection states for the Academy and Grove headers. It never says a model works unless generation was verified. */
export function summarizeConnections(statuses: readonly (Pick<ConnectionStatus, 'state'> & { capabilities?: Partial<ConnectionCapabilities> })[]): string {
  if (statuses.length === 0) return 'not configured';
  const plural = statuses.length === 1 ? '' : 's';
  const verified = statuses.filter((s) => s.capabilities?.generation?.state === 'verified').length;
  if (verified > 0) return `${verified} of ${statuses.length} connection${plural} verified for generation`;
  const available = statuses.filter((s) => s.state === 'available').length;
  if (available > 0) return `${available} of ${statuses.length} connection${plural} reachable (generation not verified)`;
  const failed = statuses.filter((s) => ['unreachable', 'auth_failed', 'model_missing', 'error'].includes(s.state)).length;
  if (failed === statuses.length) return 'offline or failing';
  return 'configured, not tested';
}
