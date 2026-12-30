import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseChecksums, verifyRelease } from './verify-release.mjs';

const digest = createHash('sha256').update('example bytes').digest('hex');

test('reject malformed, duplicate and path-traversing checksum entries', () => {
  for (const entry of ['', 'garbage', `${digest}  ../sample.zip`, `${digest}  C:\\sample.zip`, `${digest}  a.zip\n${digest}  A.zip`]) {
    assert.throws(() => parseChecksums(entry));
  }
  assert.deepEqual(parseChecksums(`${digest}  Example Build.zip\r\n`), [{ name: 'Example Build.zip', digest }]);
});

test('verify an intact artifact, reject modified and absent artifacts', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prose-release-verification-'));
  try {
    const manifest = join(folder, 'SHA256SUMS.txt');
    const artifact = join(folder, 'Example Build.zip');
    await writeFile(manifest, `${digest}  Example Build.zip\n`);
    await writeFile(artifact, 'example bytes');
    assert.equal((await verifyRelease(manifest))[0].ok, true);
    await writeFile(artifact, 'modified');
    assert.equal((await verifyRelease(manifest))[0].reason, 'SHA-256 mismatch');
    await rm(artifact);
    assert.equal((await verifyRelease(manifest))[0].reason, 'Missing file');
    if (process.platform !== 'win32') {
      await symlink(manifest, artifact);
      assert.equal((await verifyRelease(manifest))[0].reason, 'Not a regular file');
    }
  } finally { await rm(folder, { recursive: true, force: true }); }
});
