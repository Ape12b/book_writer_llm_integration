// Repository hygiene checks (Task 1). Run: npm run check:repo
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, extname } from 'node:path';

const failures = [];
const fail = (m) => failures.push(m);

// 1. .kiro must be trackable (not git-ignored).
for (const p of ['.kiro/steering/product.md', '.kiro/specs/nocturne/tasks.md']) {
  try {
    execFileSync('git', ['check-ignore', '-q', p]);
    fail(`${p} is git-ignored; .kiro must stay trackable`);
  } catch (e) {
    if (e.status !== 1) fail(`git check-ignore failed for ${p}: ${e.message}`);
  }
}

// 2. Lockfile and license present.
for (const f of ['package-lock.json', 'LICENSE']) if (!existsSync(f)) fail(`missing ${f}`);

// 3. Production code must not depend on forbidden locations or absolute author paths.
const forbidden = [/Downloads/i, /\.codex/i, /C:\\Users\\/i, /C:\/Users\//i, /\bcat_model\b/, /\bfrog_(2d|scene)\b/];
// Match a complete access-key identifier, not a coincidental substring inside
// the pinned OCR runtime's embedded WASM/base64. Real quoted or assigned keys
// still match; vendored source is not excluded from the credential scan.
const secretPatterns = [/sk-[A-Za-z0-9]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
const textExt = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.md']);
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', 'out', '.git'].includes(name)) continue;
    const p = join(dir, name);
    const info = lstatSync(p);
    if (info.isSymbolicLink()) {
      fail(`${p}: symbolic link in source scan (not followed)`);
    } else if (info.isDirectory()) {
      walk(p, out);
    } else if (info.isFile()) {
      out.push(p);
    }
  }
  return out;
}
for (const root of ['apps', 'packages', 'tests', 'scripts']) {
  if (!existsSync(root)) continue;
  for (const f of walk(root)) {
    if (!textExt.has(extname(f)) || f.endsWith('check-repo.mjs')) continue;
    const text = readFileSync(f, 'utf8');
    // Web addresses are not local paths (the EPUB fixture manifest cites download URLs), so they are removed before the path checks.
    const withoutUrls = text.replace(/https?:\/\/\S+/g, '');
    for (const re of forbidden) if (re.test(withoutUrls)) fail(`${f}: forbidden reference ${re}`);
    // Authoring/QA scripts may use ignored scratch folders. Application and
    // shared package code must never depend on those development-only files.
    if ((root === 'apps' || root === 'packages') && /\.preview-tools/i.test(withoutUrls)) fail(`${f}: production dependency on development-only scratch files`);
    for (const re of secretPatterns) if (re.test(text)) fail(`${f}: possible secret ${re}`);
  }
}

// 4. No databases or env files tracked.
try {
  // NUL delimiters keep paths containing spaces, newlines or non-ASCII text intact.
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const f of tracked) {
    const database = /\.(?:sqlite3?|db)(?:-wal|-shm|-journal)?$/i.test(f);
    const envFile = /(^|\/)\.env(\.|$)/i.test(f) && !f.toLowerCase().endsWith('.example');
    if (database || envFile) fail(`tracked private file: ${f}`);
  }
} catch (error) { fail(`git ls-files failed: ${error.message}`); }

if (failures.length) {
  console.error('Repo check FAILED:\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('Repo check passed.');
