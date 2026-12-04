// What `npm run package` may delete from the git-ignored release/ folder: only the outputs electron-builder and package.mjs create themselves.
// Anything else in release/ (a folder or file someone put there) is left untouched and reported. Task 20 (an earlier version deleted all of release/).
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const KNOWN = [
  /^win-unpacked$/,
  /^builder-debug\.yml$/,
  /^builder-effective-config\.ya?ml$/,
  /^SHA256SUMS\.txt$/,
  /^Nocturne-Setup-[0-9A-Za-z.+-]+-x64\.exe(\.blockmap)?$/,
  /^Nocturne-Portable-[0-9A-Za-z.+-]+-x64\.zip$/,
  /^Prose-and-Plunder-Setup-[0-9A-Za-z.+-]+-x64\.exe(\.blockmap)?$/,
  /^Prose-and-Plunder-Portable-[0-9A-Za-z.+-]+-x64\.zip$/
];

export const isKnownBuildOutput = (name) => KNOWN.some((re) => re.test(name));
/** Names of the checksummed distributables (never win-unpacked or unknown files). */
export const isDistributable = (name) => /^(Nocturne|Prose-and-Plunder)-(Setup|Portable)-[0-9A-Za-z.+-]+-x64\.(exe|zip)$/.test(name);

/** Removes only known build outputs from `dir`. Returns { removed, kept } (names). Never recurses into or removes anything unknown. */
export function cleanRelease(dir) {
  const removed = [], kept = [];
  if (!existsSync(dir)) return { removed, kept };
  for (const name of readdirSync(dir)) {
    if (isKnownBuildOutput(name)) { rmSync(join(dir, name), { recursive: true, force: true }); removed.push(name); } else kept.push(name);
  }
  return { removed, kept };
}
/**
 * The folder a package run writes to. Default: <repo>/release (unchanged). `--out=<dir>` or NOCTURNE_RELEASE_DIR picks another folder, which must be
 * <repo>/release itself or a folder INSIDE it (so a run can never clean or write over a sibling release folder, the repository or anything else).
 * Relative values are resolved against <repo>/release.
 */
export function resolveOutputDir(repo, argv = [], env = {}) {
  const root = resolve(repo, 'release');
  const arg = argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  const want = arg || env.NOCTURNE_RELEASE_DIR;
  if (!want) return root;
  const dir = isAbsolute(want) ? resolve(want) : resolve(root, want);
  const rel = relative(root, dir);
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return dir;
  throw new Error(`The output folder must be inside ${root} (got ${dir}).`);
}
