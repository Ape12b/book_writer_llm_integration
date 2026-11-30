// Collects the third-party code that actually ships inside the Nocturne package: the packages bundled into the renderer
// (React, TipTap/ProseMirror, ...) and the runtime dependencies loaded from node_modules (pdfjs-dist, @napi-rs/canvas).
// Starting points are the dependencies the app imports; the closure follows dependencies, optionalDependencies and
// peerDependencies through node_modules. Dev tooling (Vite, Electron Builder, Vitest, TypeScript) is not shipped and is not listed.
// Usage: node scripts/licenses.mjs            -> writes out/THIRD_PARTY_LICENSES.txt
//        node scripts/licenses.mjs --notices  -> also refreshes the generated block in ../../THIRD_PARTY_NOTICES.md
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repo = resolve(desktop, '..', '..');
const BEGIN = '<!-- BEGIN GENERATED: production dependencies (apps/desktop/scripts/licenses.mjs) -->';
const END = '<!-- END GENERATED -->';

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
function locate(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const p = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(p)) return p;
    if (dirname(dir) === dir) return null;
  }
}

export function collect() {
  const appPkg = readJson(join(desktop, 'package.json'));
  // Imported by the renderer bundle or loaded at run time. Everything else in devDependencies is tooling.
  const roots = ['react', 'react-dom', '@tiptap/react', '@tiptap/starter-kit', '@tiptap/pm', '@tiptap/extension-unique-id', ...Object.keys(appPkg.dependencies ?? {})];
  const seen = new Map();
  const missing = [];
  const queue = roots.map((n) => ({ name: n, from: desktop, optional: false }));
  while (queue.length) {
    const { name, from, optional } = queue.shift();
    const p = locate(name, from);
    if (!p) { if (!optional) missing.push(name); continue; }
    const pkg = readJson(p);
    const key = `${pkg.name}@${pkg.version}`;
    if (seen.has(key)) continue;
    const dir = dirname(p);
    seen.set(key, { name: pkg.name, version: pkg.version, license: typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? JSON.stringify(pkg.licenses ?? 'UNKNOWN'), repository: typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? '', dir });
    for (const d of Object.keys(pkg.dependencies ?? {})) queue.push({ name: d, from: dir, optional: false });
    for (const d of Object.keys(pkg.peerDependencies ?? {})) queue.push({ name: d, from: dir, optional: !!pkg.peerDependenciesMeta?.[d]?.optional });
    // Platform binaries are optional and only the one for this machine is installed; list what is present.
    for (const d of Object.keys(pkg.optionalDependencies ?? {})) queue.push({ name: d, from: dir, optional: true });
  }
  // Packages the legacy pdf.js build never loads but that installers might pull (other platforms) are not present, so nothing to filter.
  // Type-only packages (pulled in as peers of react) are not part of any shipped file.
  for (const k of [...seen.keys()]) if (/^(@types\/|csstype@)/.test(k)) seen.delete(k);
  const list = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { list, missing };
}

function licenseFiles(dir) {
  const pick = (d, prefix = '') => readdirSync(d).filter((f) => /^(licen[sc]e|copying|notice)([-_.].*)?(\.(txt|md))?$/i.test(f) || /^LICENSE_/.test(f)).map((f) => ({ file: prefix + f, text: readFileSync(join(d, f), 'utf8') }));
  const found = pick(dir);
  // pdf.js ships the licenses of its decoders and fonts next to the files, in wasm/ and standard_fonts/.
  for (const sub of ['wasm', 'standard_fonts']) if (existsSync(join(dir, sub))) found.push(...pick(join(dir, sub), sub + '/'));
  return found;
}

export function render() {
  const { list, missing } = collect();
  if (missing.length) throw new Error('Licence collection could not find: ' + missing.join(', '));
  const out = ['Nocturne: third-party software that is part of this package', '='.repeat(60), '',
    'Nocturne itself is MIT licensed (LICENSE.nocturne.txt). Electron, Chromium and Node.js license texts ship in the application folder as LICENSE and LICENSES.chromium.html.',
    'Artwork provenance is described in THIRD_PARTY_NOTICES.md. The packages below are generated from the installed dependency tree.', ''];
  const noText = [];
  for (const p of list) {
    out.push('-'.repeat(60), `${p.name} ${p.version}  (${p.license})`, p.repository ? p.repository : '', '');
    const files = licenseFiles(p.dir);
    if (!files.length) noText.push(`${p.name}@${p.version}`);
    for (const f of files) out.push(`[${f.file}]`, f.text.trim(), '');
  }
  return { text: out.join('\n'), list, noText };
}

export function table(list) {
  const rows = list.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`);
  return [BEGIN, '', 'Generated from the installed dependency tree; do not edit by hand. Includes everything bundled into the renderer or loaded at run time (not dev tooling).', '', '| Package | Version | License |', '| --- | --- | --- |', ...rows, '', END].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { text, list, noText } = render();
  mkdirSync(join(desktop, 'out'), { recursive: true });
  writeFileSync(join(desktop, 'out', 'THIRD_PARTY_LICENSES.txt'), text);
  console.log(`THIRD_PARTY_LICENSES.txt: ${list.length} packages; without a license file in the package: ${noText.join(', ') || 'none'}`);
  if (process.argv.includes('--notices')) {
    const file = join(repo, 'THIRD_PARTY_NOTICES.md');
    let md = readFileSync(file, 'utf8');
    const block = table(list);
    md = md.includes(BEGIN) ? md.replace(new RegExp(`${BEGIN.replace(/[()]/g, '\\$&')}[\\s\\S]*?${END}`), block) : md.trimEnd() + '\n\n## Production dependency inventory (generated)\n\n' + block + '\n';
    writeFileSync(file, md);
    console.log('THIRD_PARTY_NOTICES.md refreshed');
  }
}
