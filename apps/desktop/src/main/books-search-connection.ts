/** A fixed, query-free request used only after the library's online-search opt-in.
 * The browser's connectivity signal alone does not establish reachability. */
export const BOOKS_SEARCH_PROBE_URL = 'https://www.google.com/';
export const BOOKS_SEARCH_PROBE_TIMEOUT_MS = 3000;

type ProbeFetch = (url: string, init: {
  method: 'HEAD'; redirect: 'follow'; credentials: 'omit'; cache: 'no-store'; signal: AbortSignal;
}) => Promise<{ ok: boolean }>;

/** Bounded even if a transport fails to honour abort; no query or library data is sent. */
export function createBooksSearchProbe(fetcher: ProbeFetch, timeoutMs = BOOKS_SEARCH_PROBE_TIMEOUT_MS): () => Promise<boolean> {
  return async () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs);
    });
    const request = Promise.resolve().then(() => fetcher(BOOKS_SEARCH_PROBE_URL, {
      method: 'HEAD', redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: controller.signal
    })).then(response => response.ok, () => false);
    try { return await Promise.race([request, deadline]); }
    finally { clearTimeout(timer); }
  };
}
