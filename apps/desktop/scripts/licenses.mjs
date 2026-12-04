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
// Static browser modules do not appear in npm's dependency tree. Keep their attribution
// alongside the generator so --notices and packaged license text always include them.
const CREW_VENDOR = 'apps/desktop/src/ui/public/crew/vendor/';
const CREW_CODECS = [
  {
    name: 'Three.js Crew Draco loader and static worker', version: 'r187', license: 'MIT',
    source: 'https://github.com/mrdoob/three.js/blob/r187/examples/jsm/loaders/DRACOLoader.js',
    files: ['DRACOLoader.js', 'draco/draco-worker.js'], licenseFile: 'THREE-LICENSE.txt',
    note: 'Three.js authors. The loader import points to the existing local Three runtime; the worker body uses local importScripts instead of a blob wrapper and forwards initialization failures.',
  },
  {
    name: 'Meshopt / meshoptimizer geometry decoder', version: '1.1 (Three.js r187 distribution)', license: 'MIT',
    source: 'https://github.com/mrdoob/three.js/blob/r187/examples/jsm/libs/meshopt_decoder.module.js',
    files: ['meshopt_decoder.module.js'], licenseFile: 'MESHOPT-LICENSE.txt',
    note: 'Copyright (c) 2016-2026 Arseny Kapoulkine. The upstream module is unmodified and used without its optional blob-worker path.',
  },
  {
    name: 'Draco glTF geometry decoder', version: 'glTF build distributed with Three.js r187', license: 'Apache-2.0',
    source: 'https://github.com/mrdoob/three.js/tree/r187/examples/jsm/libs/draco/gltf',
    files: ['draco/draco_wasm_wrapper.js', 'draco/draco_decoder.wasm'], licenseFile: 'draco/LICENSE.txt',
    note: 'Google Draco authors. The JavaScript wrapper and WebAssembly decoder are unmodified. The application adapter uses one same-origin static worker, released after decoding.',
  },
];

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
  out.push('Vendored Crew geometry codecs (outside npm)', '='.repeat(60), '');
  for (const codec of CREW_CODECS) {
    const path = CREW_VENDOR + codec.licenseFile;
    out.push('-'.repeat(60), `${codec.name} ${codec.version}  (${codec.license})`, codec.source,
      codec.note, `Shipped files: ${codec.files.map((f) => CREW_VENDOR + f).join(', ')}`, '',
      `[${path}]`, readFileSync(join(repo, path), 'utf8').trim(), '');
  }
  return { text: out.join('\n'), list, noText };
}

export function table(list) {
  const rows = list.map((p) => `| ${p.name} | ${p.version} | ${p.license} |`);
  const crew = CREW_CODECS.flatMap((codec) => [
    `- **${codec.name} — ${codec.version} (${codec.license}).** [Official source](${codec.source}). ${codec.note}`,
    `  Files: ${codec.files.map((f) => `\`${CREW_VENDOR + f}\``).join(', ')}. Local license: [${codec.licenseFile}](${CREW_VENDOR + codec.licenseFile}).`,
  ]);
  return [BEGIN, '', 'Generated from the installed dependency tree and the explicit vendored Crew-codec inventory; do not edit by hand. Includes everything bundled into the renderer or loaded at run time (not dev tooling).', '', '| Package | Version | License |', '| --- | --- | --- |', ...rows, '',
    '### Vendored Crew geometry codecs', '',
    'These static modules are outside the npm scan. They are bundled locally, loaded only when a GLB declares compression, and require no runtime CDN. Their full license texts are also included in the generated packaged `THIRD_PARTY_LICENSES.txt`.', '',
    ...crew, '', `Additional provenance and the CPU-only test-vector attribution are in [the vendor README](${CREW_VENDOR}README.md).`, '', END].join('\n');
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
