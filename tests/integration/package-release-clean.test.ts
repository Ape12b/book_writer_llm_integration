// Regression: `npm run package` must not delete anything in release/ that it did not build (task 20: an earlier version removed a whole release/alpha folder).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

interface Cleaner { cleanRelease(dir: string): { removed: string[]; kept: string[] }; isDistributable(n: string): boolean }
const load = async (): Promise<Cleaner> => (await import(pathToFileURL(resolve(__dirname, '../../apps/desktop/scripts/release-clean.mjs')).href)) as Cleaner;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('release folder cleaning', () => {
  it('removes known build outputs and leaves every unknown file and folder untouched', async () => {
    const { cleanRelease } = await load();
    const dir = mkdtempSync(join(tmpdir(), 'nocturne-release-'));
    dirs.push(dir);
    for (const f of ['Nocturne-Setup-0.1.0-alpha.1-x64.exe', 'Nocturne-Setup-0.1.0-alpha.1-x64.exe.blockmap', 'Nocturne-Portable-0.1.0-alpha.1-x64.zip', 'SHA256SUMS.txt', 'builder-debug.yml']) writeFileSync(join(dir, f), 'build');
    mkdirSync(join(dir, 'win-unpacked', 'resources'), { recursive: true });
    writeFileSync(join(dir, 'win-unpacked', 'resources', 'x.bin'), 'build');
    mkdirSync(join(dir, 'alpha', 'nested'), { recursive: true });
    writeFileSync(join(dir, 'alpha', 'nested', 'keep.txt'), 'not a build output');
    writeFileSync(join(dir, 'notes.txt'), 'keep me');
    writeFileSync(join(dir, 'other-app.zip'), 'keep me too');
    const r = cleanRelease(dir);
    expect(r.removed.sort()).toEqual(['Nocturne-Portable-0.1.0-alpha.1-x64.zip', 'Nocturne-Setup-0.1.0-alpha.1-x64.exe', 'Nocturne-Setup-0.1.0-alpha.1-x64.exe.blockmap', 'SHA256SUMS.txt', 'builder-debug.yml', 'win-unpacked'].sort());
    expect(r.kept.sort()).toEqual(['alpha', 'notes.txt', 'other-app.zip']);
    expect(readFileSync(join(dir, 'alpha', 'nested', 'keep.txt'), 'utf8')).toBe('not a build output');
    expect(readFileSync(join(dir, 'notes.txt'), 'utf8')).toBe('keep me');
    expect(existsSync(join(dir, 'win-unpacked'))).toBe(false);
  });

  it('does nothing when the folder does not exist, and only checksums its own distributables', async () => {
    const { cleanRelease, isDistributable } = await load();
    expect(cleanRelease(join(tmpdir(), 'nocturne-no-such-release-dir'))).toEqual({ removed: [], kept: [] });
    expect(isDistributable('Nocturne-Setup-0.1.0-alpha.1-x64.exe')).toBe(true);
    expect(isDistributable('Nocturne-Portable-0.1.0-alpha.1-x64.zip')).toBe(true);
    expect(isDistributable('other-app.zip')).toBe(false);
    expect(isDistributable('Nocturne-Setup-0.1.0-alpha.1-x64.exe.blockmap')).toBe(false);
  });
});
