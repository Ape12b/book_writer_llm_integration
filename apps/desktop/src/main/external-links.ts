// The one path by which the app opens a web page in the user's browser (setWindowOpenHandler in index.ts calls handle()).
// Only the official documentation pages registered for field help (packages/ai/src/providers/help.ts) pass. Every other address
// is refused silently: nothing from the page, the user's data, or the refused address is logged or passed on, so a compromised
// renderer cannot use this path to open arbitrary sites or to carry data out inside a URL. The opener receives the REGISTERED
// address (never the renderer's string), and a failure to open is swallowed because the help text works without the link.
import { matchHelpUrl } from '@nocturne/ai';
import { validateBooksSearchUrl } from '@nocturne/domain';

export type ExternalOpener = (url: string) => Promise<void> | void;

export interface ExternalLinkGate {
  /** Replaced only by the smoke test, which records instead of opening a browser. */
  opener: ExternalOpener;
  /** Returns true when the address is a registered help page and the opener was called. */
  handle(url: unknown): boolean;
  /** Ghost Librarian gate, separate from the help allowlist: opens only a Books search address that passes validateBooksSearchUrl. Resolves false (never throws) when refused or when the browser could not be opened. */
  openBooksSearch(url: unknown): Promise<boolean>;
}

export function createExternalLinkGate(opener: ExternalOpener): ExternalLinkGate {
  const gate: ExternalLinkGate = {
    opener,
    handle(url) {
      const registered = matchHelpUrl(url);
      if (registered === null) return false;
      try { void Promise.resolve(gate.opener(registered)).catch(() => undefined); } catch { /* the link is a convenience */ }
      return true;
    },
    async openBooksSearch(url) {
      let checked: string;
      try { checked = validateBooksSearchUrl(url); } catch { return false; }
      try { await gate.opener(checked); return true; } catch { return false; }
    }
  };
  return gate;
}

/** Test hook for the real-Electron QA: in an unpackaged run, NOCTURNE_TEST_OPENER_LOG records addresses instead of launching a browser (NOCTURNE_TEST_OPENER_FAIL=1 simulates a failed launch). Never active in a packaged build. */
export function testOpener(isPackaged: boolean, env: Record<string, string | undefined>, append: (file: string, line: string) => void): ExternalOpener | null {
  const log = isPackaged ? undefined : env.NOCTURNE_TEST_OPENER_LOG;
  if (!log) return null;
  return (url) => { append(log, url + '\n'); if (env.NOCTURNE_TEST_OPENER_FAIL === '1') throw new Error('simulated offline'); };
}
