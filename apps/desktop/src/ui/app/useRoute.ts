import { useCallback, useSyncExternalStore } from 'react';
import { parseRoute, type Route } from '@nocturne/domain';

const currentPath = (): string => window.location.hash.replace(/^#/, '') || '/academy';
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) window.location.replace(`#${path}`);
  else window.location.hash = path;
}

/** Hash routing keeps navigation inside one page: no reload, history works, file:// safe. */
export function useRoute(): { path: string; route: Route | null; go: typeof navigate } {
  const path = useSyncExternalStore(subscribe, currentPath);
  const go = useCallback(navigate, []);
  return { path, route: parseRoute(path), go };
}