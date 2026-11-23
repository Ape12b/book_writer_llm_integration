// Decides whether this process may run as a smoke test. Smoke phases type into the UI and inject
// database failures, so they must never run against real user data or from a normal `npm run dev`.
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';

/** Explicit command-line flag that only scripts/smoke.mjs passes. `npm run dev` never sets it. */
export const SMOKE_ENTRY_FLAG = '--nocturne-smoke-entry';
/** File that scripts/smoke.mjs creates in the temporary root that holds every smoke data directory. */
export const SMOKE_ROOT_MARKER = '.nocturne-smoke-root';

export type SmokeMode =
  | { smoke: false; warning?: string }
  | { smoke: true; dataDir: string };

const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };

/** Throws when `dataDir` is not a smoke data directory inside the OS temp folder. */
export function assertSmokeDataDir(dataDir: string | undefined, tmp: string = tmpdir()): string {
  if (!dataDir) throw new Error('Smoke refused: NOCTURNE_DATA_DIR is not set, so it would use the real app data.');
  const dir = real(dataDir);
  const base = real(tmp) + sep;
  if (!dir.toLowerCase().startsWith(base.toLowerCase())) throw new Error(`Smoke refused: ${dir} is not inside the temp folder ${base}.`);
  if (!existsSync(resolve(dirname(dir), SMOKE_ROOT_MARKER)) && !existsSync(resolve(dir, SMOKE_ROOT_MARKER))) {
    throw new Error(`Smoke refused: ${dir} was not created by scripts/smoke.mjs (no ${SMOKE_ROOT_MARKER} marker).`);
  }
  return dir;
}

export function resolveSmokeMode(argv: readonly string[], env: Record<string, string | undefined>, tmp: string = tmpdir()): SmokeMode {
  const flagged = argv.includes(SMOKE_ENTRY_FLAG);
  const envWanted = env.NOCTURNE_SMOKE === '1' || !!env.NOCTURNE_SMOKE_PHASE;
  if (!flagged) {
    return envWanted
      ? { smoke: false, warning: 'NOCTURNE_SMOKE variables are set but the smoke entry flag is missing: starting as a normal app and ignoring them.' }
      : { smoke: false };
  }
  if (env.NOCTURNE_SMOKE !== '1') throw new Error('Smoke refused: entry flag without NOCTURNE_SMOKE=1.');
  if (env.ELECTRON_RENDERER_URL) throw new Error('Smoke refused: running against a dev server.');
  return { smoke: true, dataDir: assertSmokeDataDir(env.NOCTURNE_DATA_DIR, tmp) };
}
