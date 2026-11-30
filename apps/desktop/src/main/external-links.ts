// The one path by which the app opens a web page in the user's browser (setWindowOpenHandler in index.ts calls handle()).
// Only the official documentation pages registered for field help (packages/ai/src/providers/help.ts) pass. Every other address
// is refused silently: nothing from the page, the user's data, or the refused address is logged or passed on, so a compromised
// renderer cannot use this path to open arbitrary sites or to carry data out inside a URL. The opener receives the REGISTERED
// address (never the renderer's string), and a failure to open is swallowed because the help text works without the link.
import { matchHelpUrl } from '@nocturne/ai';

export type ExternalOpener = (url: string) => Promise<void> | void;

export interface ExternalLinkGate {
  /** Replaced only by the smoke test, which records instead of opening a browser. */
  opener: ExternalOpener;
  /** Returns true when the address is a registered help page and the opener was called. */
  handle(url: unknown): boolean;
}

export function createExternalLinkGate(opener: ExternalOpener): ExternalLinkGate {
  const gate: ExternalLinkGate = {
    opener,
    handle(url) {
      const registered = matchHelpUrl(url);
      if (registered === null) return false;
      try { void Promise.resolve(gate.opener(registered)).catch(() => undefined); } catch { /* the link is a convenience */ }
      return true;
    }
  };
  return gate;
}
