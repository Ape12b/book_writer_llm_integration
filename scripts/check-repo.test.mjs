import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./check-repo.mjs', import.meta.url));

async function withFixture(action) {
  const root = await mkdtemp(join(tmpdir(), 'prose-hygiene-fixture-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(join(root, 'package-lock.json'), '{}');
    await writeFile(join(root, 'LICENSE'), 'fixture license');
    await action(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

function runCheck(root) {
  return spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
}

test('rejects staged private database variants and permits only environment examples', async () => {
  await withFixture(async (root) => {
    const names = ['private catalog.DB', 'notes.sqlite3-wal', 'draft.db-journal', '.env.local', '.env.example'];
    for (const name of names) await writeFile(join(root, name), 'synthetic fixture');
    execFileSync('git', ['add', '--', ...names], { cwd: root });
    const result = runCheck(root);
    assert.equal(result.status, 1);
    for (const name of names.slice(0, -1)) assert.ok(result.stderr.includes(name), name);
    assert.doesNotMatch(result.stderr, /tracked private file: \.env\.example/);
  });
});

test('a clean new repository works without a pre-existing commit', async () => {
  await withFixture(async (root) => {
    await writeFile(join(root, '.env.example'), 'fixture');
    execFileSync('git', ['add', '--', '.env.example'], { cwd: root });
    assert.equal(runCheck(root).status, 0);
  });
});

test('does not follow source directory symlinks', { skip: process.platform === 'win32' }, async () => {
  await withFixture(async (root) => {
    await mkdir(join(root, 'apps'));
    await symlink('..', join(root, 'apps', 'loop'));
    const result = runCheck(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /symbolic link in source scan/);
  });
});
