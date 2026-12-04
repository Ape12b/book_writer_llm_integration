import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOOKS_SEARCH_PROBE_TIMEOUT_MS, BOOKS_SEARCH_PROBE_URL, createBooksSearchProbe } from './books-search-connection';

afterEach(() => vi.useRealTimers());

describe('library search reachability probe', () => {
  it('requests only the fixed, query-free host with no stored credentials', async () => {
    const fetcher = vi.fn(async () => ({ ok: true }));
    expect(await createBooksSearchProbe(fetcher)()).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(BOOKS_SEARCH_PROBE_URL, expect.objectContaining({
      method: 'HEAD', redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal)
    }));
    expect(new URL(BOOKS_SEARCH_PROBE_URL).search).toBe('');
  });
  it('fails closed on an HTTP failure or transport exception', async () => {
    expect(await createBooksSearchProbe(async () => ({ ok: false }))()).toBe(false);
    expect(await createBooksSearchProbe(async () => { throw new Error('transport'); })()).toBe(false);
  });
  it('aborts and resolves after the deadline even if the transport ignores abort', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const check = createBooksSearchProbe(async (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    });
    const pending = check();
    await vi.advanceTimersByTimeAsync(BOOKS_SEARCH_PROBE_TIMEOUT_MS);
    expect(await pending).toBe(false);
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
