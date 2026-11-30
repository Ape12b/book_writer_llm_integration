import { useCallback, useSyncExternalStore } from 'react';
import { parseRoute, type Route } from '@nocturne/domain';
import { requestNavigation } from './navGuard';

const currentPath = (): string => window.location.hash.replace(/^#/, '') || '/academy';
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

/** Navigates, unless a form has unsaved edits: then the Save / Discard / Stay question is shown first (see navGuard.ts). */
export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  requestNavigation(path, opts);
}

/** Hash routing keeps navigation inside one page: no reload, history works, file:// safe. */
export function useRoute(): { path: string; route: Route | null; go: typeof navigate } {
  const path = useSyncExternalStore(subscribe, currentPath);
  const go = useCallback(navigate, []);
  return { path, route: parseRoute(path), go };
}
