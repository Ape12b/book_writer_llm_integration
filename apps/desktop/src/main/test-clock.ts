import { readFileSync } from 'node:fs';
/** Test-only clock for the haunting model: in an unpackaged run, NOCTURNE_TEST_CLOCK_FILE names a file holding epoch milliseconds or a UTC ISO time,
 *  read on every call so a QA script can move time. Returns null (use the real clock) when packaged, unset, unreadable or invalid. */
export function testClock(isPackaged: boolean, env: Record<string, string | undefined>, read: (file: string) => string = (f) => readFileSync(f, 'utf8')): (() => number) | null {
  const file = isPackaged ? undefined : env.NOCTURNE_TEST_CLOCK_FILE;
  if (!file) return null;
  return () => {
    try {
      const text = read(file).trim();
      const ms = /^\d+$/.test(text) ? Number(text) : Date.parse(text);
      return Number.isFinite(ms) ? ms : Date.now();
    } catch { return Date.now(); }
  };
}
