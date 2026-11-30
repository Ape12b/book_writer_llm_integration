// One bounded HTTP request to a user-configured model server. Real network I/O: timeouts, cancellation, no redirects, typed errors.
import { AppError, safeDetail } from '@nocturne/domain';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpContext {
  fetch?: FetchLike;
  signal?: AbortSignal;
  timeoutMs: number;
  /** Values that must never appear in an error message (the API key in use). */
  secrets: readonly string[];
  /** The caller sent credentials, so a 401 means "wrong key" and not "a key is needed". */
  sentKey: boolean;
  /** Largest answer body that is read. */
  maxBytes?: number;
}

export interface HttpResponse {
  status: number;
  text: string;
  /** Parsed body when it is valid JSON, else undefined. */
  json: unknown;
}

export const DEFAULT_MAX_BODY = 2 * 1024 * 1024;

const codeOf = (e: unknown): string => {
  if (!e || typeof e !== 'object') return '';
  const o = e as { code?: unknown; errors?: unknown; cause?: unknown };
  if (typeof o.code === 'string' && o.code !== '') return o.code;
  if (Array.isArray(o.errors)) for (const x of o.errors) { const c = codeOf(x); if (c) return c; }
  return o.cause ? codeOf(o.cause) : '';
};

const TLS_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER'
]);

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return 'the server';
  }
}

/** Maps a failed fetch (no HTTP answer) to a typed error that says what the user can do. Never includes the original message verbatim. */
export function networkError(err: unknown, url: string): AppError {
  const code = codeOf(err);
  const host = hostOf(url);
  if (code === 'ECONNREFUSED') return new AppError('PROVIDER_UNAVAILABLE', `Nothing is listening at ${host}. Start the model runtime there, or check the address and port.`, { kind: 'refused', code });
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new AppError('PROVIDER_UNAVAILABLE', `The host name ${host} could not be found. Check the address and your network connection.`, { kind: 'dns', code });
  if (['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN'].includes(code)) {
    return new AppError('PROVIDER_UNAVAILABLE', `Could not reach ${host}. The network or the machine may be offline.`, { kind: 'network', code });
  }
  if (['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE', 'UND_ERR_CLOSED', 'UND_ERR_ABORTED'].includes(code)) {
    return new AppError('PROVIDER_UNAVAILABLE', `${host} closed the connection before answering.`, { kind: 'closed', code });
  }
  if (TLS_CODES.has(code) || code.startsWith('ERR_SSL') || code.startsWith('CERT_')) {
    return new AppError('PROVIDER_UNAVAILABLE', `${host} presented a TLS certificate that was not accepted (${code}). Nocturne does not bypass certificate checks.`, { kind: 'tls', code });
  }
  return new AppError('PROVIDER_UNAVAILABLE', `The request to ${host} failed${code ? ` (${code})` : ''}.`, { kind: 'network', code });
}

/** The error text a server sent, when it follows the usual JSON shapes. Short, redacted, one line. */
function serverMessage(text: string, json: unknown, secrets: readonly string[]): string {
  let m = '';
  if (json && typeof json === 'object') {
    const o = json as { error?: unknown; message?: unknown; detail?: unknown };
    if (typeof o.error === 'string') m = o.error;
    else if (o.error && typeof o.error === 'object' && typeof (o.error as { message?: unknown }).message === 'string') m = (o.error as { message: string }).message;
    else if (typeof o.message === 'string') m = o.message;
    else if (typeof o.detail === 'string') m = o.detail;
  } else if (text && !/^\s*</.test(text)) {
    m = text;
  }
  return m ? safeDetail(m, secrets, 200) : '';
}

/** Turns a non-success HTTP status into a typed error. */
export function statusError(status: number, text: string, json: unknown, ctx: Pick<HttpContext, 'secrets' | 'sentKey'>, url: string): AppError {
  const said = serverMessage(text, json, ctx.secrets);
  const suffix = said ? ` The server said: ${said}` : '';
  const base = { status };
  if (status === 401 || status === 403) {
    const msg = ctx.sentKey
      ? `The server rejected the API key (HTTP ${status}). Check the key and that it may use this server.`
      : `The server requires an API key (HTTP ${status}). Add one to this connection.`;
    return new AppError('AUTH', msg + suffix, { ...base, kind: 'auth' });
  }
  if (status === 429) return new AppError('RATE_LIMIT', `The server is limiting requests (HTTP 429). Wait a moment and test again.${suffix}`, { ...base, kind: 'rate_limit' });
  if (status === 408 || status === 504) return new AppError('TIMEOUT', `The server timed out while answering (HTTP ${status}).${suffix}`, { ...base, kind: 'gateway' });
  if (status === 404) return new AppError('PROVIDER_UNAVAILABLE', `The server at ${hostOf(url)} answered "not found" (HTTP 404) for this path. Check that the address is the right kind of server and its path (for example /v1).${suffix}`, { ...base, kind: 'not_found' });
  if (status >= 500) return new AppError('PROVIDER_UNAVAILABLE', `The server reported an internal error (HTTP ${status}).${suffix}`, { ...base, kind: 'server_error' });
  return new AppError('PROVIDER_UNAVAILABLE', `The server answered with HTTP ${status}.${suffix}`, { ...base, kind: 'http_status' });
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new AppError('PROVIDER_UNAVAILABLE', 'The server\'s answer is larger than Nocturne reads (2 MB), so it was ignored.', { kind: 'too_large' });
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/**
 * Sends one request. Resolves with every HTTP answer (the caller decides what a status means); rejects with a typed AppError when
 * there is no usable answer: TIMEOUT, CANCELLED, PROVIDER_UNAVAILABLE (refused, dns, network, closed, tls, redirect, too_large).
 * Redirects are never followed, so a request cannot be moved to another origin (and an API key cannot follow it).
 */
export async function httpRequest(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, ctx: HttpContext): Promise<HttpResponse> {
  if (ctx.signal?.aborted) throw new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' });
  const f: FetchLike = ctx.fetch ?? ((u, i) => fetch(u, i));
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ctx.timeoutMs);
  const onAbort = (): void => ctrl.abort();
  ctx.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await f(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body, redirect: 'manual', signal: ctrl.signal });
    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => undefined);
      let where = 'another address';
      try {
        const loc = res.headers.get('location');
        if (loc) where = new URL(loc, url).origin;
      } catch { /* an unreadable Location header is simply not shown */ }
      throw new AppError('PROVIDER_UNAVAILABLE', `The server redirected the request to ${safeDetail(where, ctx.secrets, 120)}. Nocturne does not follow redirects. Change the address to the final one if you trust it.`, { kind: 'redirect', status: res.status });
    }
    const text = await readCapped(res, ctx.maxBytes ?? DEFAULT_MAX_BODY);
    let json: unknown;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { status: res.status, text, json };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
      if (timedOut) throw new AppError('TIMEOUT', `No answer from ${hostOf(url)} within ${Math.round(ctx.timeoutMs / 1000)} seconds.`, { kind: 'timeout', timeoutMs: ctx.timeoutMs });
      throw new AppError('CANCELLED', 'The request was cancelled.', { kind: 'cancelled' });
    }
    throw networkError(err, url);
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener('abort', onAbort);
  }
}
