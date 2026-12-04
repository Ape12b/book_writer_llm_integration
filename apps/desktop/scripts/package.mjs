// Builds the Windows alpha package: NSIS per-user installer + portable zip, in the git-ignored ../../release folder.
// Usage: npm run package   (from the repository root or apps/desktop)
// Steps: electron-vite build -> build-info.json -> third-party licence text -> electron-builder (unsigned, no publish) -> SHA-256 sums.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanRelease, isDistributable, resolveOutputDir } from './release-clean.mjs';

const require = createRequire(import.meta.url);
const desktop = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repo = resolve(desktop, '..', '..');
// Output folder: <repo>/release by default; --out=<name> (or NOCTURNE_RELEASE_DIR) selects a folder INSIDE release/, e.g. --out=plunder-prose-candidate-1.
// Only that folder's own known build outputs are ever removed; sibling folders in release/ are never touched. --targets=zip skips the installer (default: nsis zip).
const release = resolveOutputDir(repo, process.argv.slice(2), process.env);
const targets = (process.argv.find((a) => a.startsWith('--targets='))?.slice('--targets='.length) ?? 'nsis zip').split(/[ ,]+/).filter((t) => /^(nsis|zip|dir)$/.test(t));
const label = process.env.NOCTURNE_BUILD_LABEL ?? undefined;
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: desktop, ...opts });
  if (r.status !== 0) { console.error(`FAILED: ${cmd} ${args.join(' ')} (exit ${r.status})`); process.exit(r.status ?? 1); }
};
const git = (...a) => { try { return execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim(); } catch { return ''; } };

if (process.platform !== 'win32') { console.error('The Nocturne package is Windows only.'); process.exit(1); }
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));

// 1. Fresh production bundles. out/ is cleaned of smoke/QA output only by builder's file list, never shipped.
run('npm run build', [], { shell: true });

// 2. Build info shipped next to the app (resources/build-info.json). Uncommitted changes are recorded, not hidden.
const dirty = git('status', '--porcelain').length > 0;
const info = {
  product: 'Prose & Plunder', version: pkg.version, channel: 'alpha', ...(label ? { label } : {}), builtAt: new Date().toISOString(),
  gitCommit: git('rev-parse', 'HEAD') || 'unknown', gitDirty: dirty,
  electron: require('electron/package.json').version, node: process.versions.node, platform: 'win32-x64', signed: false, autoUpdate: false
};
mkdirSync(join(desktop, 'out'), { recursive: true });
writeFileSync(join(desktop, 'out', 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
console.log('build-info:', JSON.stringify(info));

// 3. Third-party licence text for what ships.
run(process.execPath, [join(desktop, 'scripts', 'licenses.mjs')]);

// 4. Package. Only the known build outputs of an earlier build are removed from release/; anything else there is left alone.
const cleaned = cleanRelease(release);
if (cleaned.kept.length) console.warn('release/ contains files this script did not create; they were left untouched: ' + cleaned.kept.join(', '));
run(process.execPath, [join(repo, 'node_modules', 'electron-builder', 'cli.js'), '--config', 'electron-builder.yml', `--config.directories.output=${release}`, '--win', ...targets, '--x64', '--publish', 'never'], {
  env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
});

// 5. Checksums of the distributable files (not of win-unpacked).
const artifacts = readdirSync(release).filter(isDistributable).sort();
const sums = [];
for (const f of artifacts) {
  const h = createHash('sha256');
  await new Promise((res, rej) => createReadStream(join(release, f)).on('data', (d) => h.update(d)).on('end', res).on('error', rej));
  sums.push(`${h.digest('hex')}  ${f}`);
}
writeFileSync(join(release, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
console.log('\nArtifacts in ' + release + ':\n' + sums.join('\n'));
