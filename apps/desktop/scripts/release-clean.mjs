// What `npm run package` may delete from the git-ignored release/ folder: only the outputs electron-builder and package.mjs create themselves.
// Anything else in release/ (a folder or file someone put there) is left untouched and reported. Task 20 (an earlier version deleted all of release/).
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const KNOWN = [
  /^win-unpacked$/,
  /^builder-debug\.yml$/,
  /^builder-effective-config\.ya?ml$/,
  /^SHA256SUMS\.txt$/,
  /^Nocturne-Setup-[0-9A-Za-z.+-]+-x64\.exe(\.blockmap)?$/,
  /^Nocturne-Portable-[0-9A-Za-z.+-]+-x64\.zip$/
];

export const isKnownBuildOutput = (name) => KNOWN.some((re) => re.test(name));
/** Names of the checksummed distributables (never win-unpacked or unknown files). */
export const isDistributable = (name) => /^Nocturne-(Setup|Portable)-[0-9A-Za-z.+-]+-x64\.(exe|zip)$/.test(name);

/** Removes only known build outputs from `dir`. Returns { removed, kept } (names). Never recurses into or removes anything unknown. */
export function cleanRelease(dir) {
  const removed = [], kept = [];
  if (!existsSync(dir)) return { removed, kept };
  for (const name of readdirSync(dir)) {
    if (isKnownBuildOutput(name)) { rmSync(join(dir, name), { recursive: true, force: true }); removed.push(name); } else kept.push(name);
  }
  return { removed, kept };
}
