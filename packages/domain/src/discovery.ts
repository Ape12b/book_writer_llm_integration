// Model discovery (refinement NF-05): what an explicit Detect/Refresh against a configured address can report.
// Pure types. Discovery proves ONLY that the server answered and named models (and, where the runtime says so, which are loaded).
// It never proves that a model can generate text or embed; those stay separate capability checks (ConnectionCapabilities).
import type { AdapterType, Destination } from './grove';

/**
 * Loaded state of one listed model. `true` / `false` only when the runtime explicitly reported it. `'unknown'` whenever the runtime
 * does not provide the information, the request for it failed, or the model could not be matched: never read this as "not loaded".
 */
export type ModelLoadedState = boolean | 'unknown';

/** The model kind exactly as the runtime reported it (LM Studio `type`), normalized to one spelling. Never derived from a model name. */
export const MODEL_KIND_HINTS = ['llm', 'vlm', 'embedding', 'decision'] as const;
export type ModelKindHint = (typeof MODEL_KIND_HINTS)[number];

export interface DiscoveredModel {
  /** The identifier to use in requests (as listed by the server's own model list; secrets redacted). */
  id: string;
  loaded: ModelLoadedState;
  /** Present only when the runtime explicitly reported a type for this model. */
  kindHint?: ModelKindHint;
}

/** Which documented endpoint supplied the loaded state. `none`: nothing did, so every `loaded` is `'unknown'`. */
export const LOADED_STATE_SOURCES = ['none', '/api/v1/models', '/api/v0/models', '/api/ps'] as const;
export type LoadedStateSource = (typeof LOADED_STATE_SOURCES)[number];

export const DISCOVERY_ERROR_KINDS = ['unreachable', 'timeout', 'auth_failed', 'not_found', 'unsupported', 'rate_limited', 'bad_response', 'cancelled'] as const;
export type DiscoveryErrorKind = (typeof DISCOVERY_ERROR_KINDS)[number];

export interface DiscoveryError {
  kind: DiscoveryErrorKind;
  /** Plain-language explanation with secrets redacted. */
  message: string;
  httpStatus: number | null;
}

export interface DiscoveryResult {
  /** True when something answered over HTTP (even with an error status). False for refused, DNS, timeout and cancelled. */
  reachable: boolean;
  /** The address that was contacted (normalized, no credentials), so a result can be matched to the form that asked. */
  endpoint: string;
  destination: Destination;
  adapterType: AdapterType;
  models: DiscoveredModel[];
  modelsTruncated: boolean;
  loadedStateSource: LoadedStateSource;
  /** Why loaded state is unknown, when it is. Null when every model has a reported state. */
  loadedStateNote: string | null;
  checkedAt: string;
  durationMs: number;
  /** Null when the model list was read. A list can be empty without an error (nothing installed or loaded). */
  error: DiscoveryError | null;
}

/** Either a saved connection or an unsaved form. A draft key is used for this one request only and is never stored or logged. */
export interface DiscoverRequest {
  /** Lets the caller cancel with `connection:cancelDiscover`. A fresh id is made when absent (then it cannot be cancelled by id). */
  requestId?: string;
  connectionId?: string;
  draft?: { adapterType: AdapterType; endpoint: string; apiKey?: string };
  /**
   * The provider the form has chosen, used ONLY with an unsaved `draft`. Only `lm-studio` changes behavior: it enables LM Studio's
   * documented loaded-state endpoints. With a saved `connectionId` this field is ignored: the STORED provider is used (R1.8).
   */
  presetId?: string;
}
