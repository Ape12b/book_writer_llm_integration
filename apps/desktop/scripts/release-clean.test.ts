// Safety of `npm run package`: it may only ever touch its own output folder, and never a sibling release folder (an earlier version deleted release/alpha).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
interface Mod { cleanRelease(dir: string): { removed: string[]; kept: string[] }; resolveOutputDir(repo: string, argv?: string[], env?: Record<string, string>): string }
const load = async (): Promise<Mod> => (await import(pathToFileURL(resolve(__dirname, 'release-clean.mjs')).href)) as Mod;
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
function fakeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'nocturne-rel-'));
  made.push(repo);
  for (const sibling of ['storysutra-version-3', 'storysutra-whale-game-v9', 'alpha']) { mkdirSync(join(repo, 'release', sibling), { recursive: true }); writeFileSync(join(repo, 'release', sibling, 'keep.txt'), 'x'); }
  mkdirSync(join(repo, 'release', 'win-unpacked'), { recursive: true });
  writeFileSync(join(repo, 'release', 'SHA256SUMS.txt'), 'old');
  return repo;
}
describe('package output folder', () => {
  it('defaults to <repo>/release and accepts a folder inside it', async () => {
    const { resolveOutputDir } = await load();
    const repo = fakeRepo();
    expect(resolveOutputDir(repo)).toBe(join(repo, 'release'));
    expect(resolveOutputDir(repo, ['--out=plunder-prose-candidate-1'])).toBe(join(repo, 'release', 'plunder-prose-candidate-1'));
    expect(resolveOutputDir(repo, [], { NOCTURNE_RELEASE_DIR: 'candidate-x' })).toBe(join(repo, 'release', 'candidate-x'));
  });
  it('refuses folders outside release/ (repo root, parents, other drives, traversal)', async () => {
    const { resolveOutputDir } = await load();
    const repo = fakeRepo();
    for (const bad of ['..', '../src', '../../elsewhere', repo, resolve(repo, '..'), 'C:\\Windows']) expect(() => resolveOutputDir(repo, [`--out=${bad}`]), bad).toThrow(/inside/);
  });
  it('cleaning a candidate folder removes only its own build outputs and never touches sibling folders', async () => {
    const { cleanRelease, resolveOutputDir } = await load();
    const repo = fakeRepo();
    const out = resolveOutputDir(repo, ['--out=plunder-prose-candidate-1']);
    mkdirSync(join(out, 'win-unpacked'), { recursive: true });
    writeFileSync(join(out, 'SHA256SUMS.txt'), 'old');
    writeFileSync(join(out, 'README.txt'), 'mine');
    const brandedOutputs = ['Prose-and-Plunder-Setup-0.1.0-alpha.1-x64.exe', 'Prose-and-Plunder-Setup-0.1.0-alpha.1-x64.exe.blockmap', 'Prose-and-Plunder-Portable-0.1.0-alpha.1-x64.zip'];
    for (const name of brandedOutputs) writeFileSync(join(out, name), 'old release artifact');
    const before = readdirSync(join(repo, 'release')).sort();
    const r = cleanRelease(out);
    expect(r.removed.sort()).toEqual([...brandedOutputs, 'SHA256SUMS.txt', 'win-unpacked'].sort());
    expect(r.kept).toEqual(['README.txt']);
    expect(readdirSync(join(repo, 'release')).sort()).toEqual(before); // the candidate folder itself and every sibling are still there
    for (const s of ['storysutra-version-3', 'storysutra-whale-game-v9', 'alpha']) expect(existsSync(join(repo, 'release', s, 'keep.txt'))).toBe(true);
    expect(existsSync(join(repo, 'release', 'SHA256SUMS.txt'))).toBe(true);
    expect(existsSync(join(repo, 'release', 'win-unpacked'))).toBe(true);
  });
});
