import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SMOKE_ENTRY_FLAG, SMOKE_ROOT_MARKER, resolveSmokeMode } from './smoke-guard';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
function smokeRoot(marker = true): string {
  const root = mkdtempSync(join(tmpdir(), 'nocturne-guardtest-'));
  made.push(root);
  if (marker) writeFileSync(join(root, SMOKE_ROOT_MARKER), '');
  return join(root, 'ui');
}

describe('smoke guard', () => {
  it('a leftover smoke environment without the entry flag starts a normal app', () => {
    const mode = resolveSmokeMode(['electron', '.'], { NOCTURNE_SMOKE: '1', NOCTURNE_SMOKE_PHASE: 'm1', NOCTURNE_DATA_DIR: smokeRoot() });
    expect(mode.smoke).toBe(false);
    expect((mode as { warning?: string }).warning).toMatch(/ignoring/);
  });
  it('a plain dev start is not smoke and has no warning', () => {
    expect(resolveSmokeMode(['electron', '.'], {})).toEqual({ smoke: false });
  });
  it('accepts the entry flag with a marked temp directory', () => {
    const dir = smokeRoot();
    mkdirSync(dir);
    const mode = resolveSmokeMode(['electron', '.', SMOKE_ENTRY_FLAG], { NOCTURNE_SMOKE: '1', NOCTURNE_DATA_DIR: dir });
    expect(mode.smoke).toBe(true);
  });
  it('refuses a missing data directory (would fall back to real app data)', () => {
    expect(() => resolveSmokeMode(['x', SMOKE_ENTRY_FLAG], { NOCTURNE_SMOKE: '1' })).toThrow(/not set/);
  });
  it('refuses a directory outside the temp folder', () => {
    expect(() => resolveSmokeMode(['x', SMOKE_ENTRY_FLAG], { NOCTURNE_SMOKE: '1', NOCTURNE_DATA_DIR: join(process.cwd(), 'NocturneData') })).toThrow(/not inside the temp folder/);
  });
  it('refuses a temp directory that smoke.mjs did not create', () => {
    expect(() => resolveSmokeMode(['x', SMOKE_ENTRY_FLAG], { NOCTURNE_SMOKE: '1', NOCTURNE_DATA_DIR: smokeRoot(false) })).toThrow(/marker/);
  });
  it('refuses to run against a dev server', () => {
    expect(() => resolveSmokeMode(['x', SMOKE_ENTRY_FLAG], { NOCTURNE_SMOKE: '1', ELECTRON_RENDERER_URL: 'http://localhost:5173', NOCTURNE_DATA_DIR: smokeRoot() })).toThrow(/dev server/);
  });
});
