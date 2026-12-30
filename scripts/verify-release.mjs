/** Verify downloaded artifacts without opening or executing them. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseChecksums(text) {
  const entries = new Map();
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([\da-f]{64})  (.+)$/i.exec(line);
    if (!match) throw new Error('Invalid checksum line');
    const [, digest, name] = match;
    // Only plain filenames are allowed; a manifest must not reference files elsewhere.
    if (basename(name) !== name || /[\\/:\x00-\x1f\x7f]/.test(name) || name === '.' || name === '..' || name.trim() !== name) {
      throw new Error('Invalid artifact filename');
    }
    if (entries.has(name.toLowerCase())) throw new Error('Duplicate artifact filename');
    entries.set(name.toLowerCase(), { name, digest: digest.toLowerCase() });
  }
  if (!entries.size) throw new Error('Empty checksum manifest');
  return [...entries.values()];
}

export async function verifyRelease(manifestPath) {
  const manifest = resolve(manifestPath);
  const entries = parseChecksums(await readFile(manifest, 'utf8'));
  const results = [];
  for (const { name, digest } of entries) {
    const path = join(dirname(manifest), name);
    try {
      const stat = await lstat(path);
      if (!stat.isFile()) throw new Error('Not a regular file');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      const matches = hash.digest('hex') === digest;
      results.push({ name, ok: matches, reason: matches ? '' : 'SHA-256 mismatch' });
    } catch (error) {
      results.push({ name, ok: false, reason: error.code === 'ENOENT' ? 'Missing file' : error.message });
    }
  }
  return results;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/verify-release.mjs <path-to-SHA256SUMS.txt>');
    process.exitCode = 2;
  } else {
    try {
      const results = await verifyRelease(process.argv[2]);
      for (const { name, ok, reason } of results) console.log(`${ok ? 'OK' : 'FAIL'}  ${name}${reason ? ': ' + reason : ''}`);
      if (results.some(({ ok }) => !ok)) process.exitCode = 1;
    } catch (error) {
      console.error('Verification failed: ' + error.message);
      process.exitCode = 1;
    }
  }
}
