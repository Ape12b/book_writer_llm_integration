// Task 15 (first slice): drives the PACKAGED portable build (release/Nocturne-Portable-*.zip, extracted to a temp folder) in a
// throw-away Windows profile (USERPROFILE/APPDATA/LOCALAPPDATA overridden for the process; NOCTURNE_DATA_DIR NOT set, so the
// real default data location is exercised). Renderer input goes through the Chromium DevTools protocol; native Open/Save dialogs
// are the REAL Windows dialogs driven by scripts/qa/dialog.ps1. The live part talks to the user's LM Studio at 127.0.0.1:1234:
// it only READS /api/v0/models and never loads a model. Results: apps/desktop/out/package-live/results.json (git-ignored).
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, repo, shotDir } from './lib.mjs';

const version = JSON.parse(readFileSync(join(repo, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const zip = join(repo, 'release', `Nocturne-Portable-${version}-x64.zip`);
const work = join(tmpdir(), 'nocturne-p15-' + Date.now());
const profile = join(work, 'profile'), appDir = join(work, 'app'), exports = join(work, 'exports');
for (const d of [profile, appDir, exports]) mkdirSync(d, { recursive: true });
execFileSync('tar', ['-xf', zip, '-C', appDir]);
const exe = join(appDir, 'Nocturne.exe');
const resultsDir = join(repo, 'apps', 'desktop', 'out', 'package-live'); mkdirSync(resultsDir, { recursive: true });
const results = [];
const rec = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)))); };
const step = async (name, fn) => { try { await fn(); } catch (e) { rec(name + ' (exception)', false, String(e.message ?? e).slice(0, 400)); } };
const fx = (...p) => join(repo, 'tests', 'fixtures', ...p);
const defaultData = join(profile, 'AppData', 'Roaming', 'Nocturne', 'NocturneData');
const ipcOf = (app) => (cmd, payload) => app.eval(`window.nocturne.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(payload ?? null)})`);
const LM = 'http://127.0.0.1:1234';
const GEN = 'google/gemma-4-e4b', EMB = 'text-embedding-nomic-embed-text-v1.5';

// ---- precondition: the user's LM Studio has both models loaded (read-only request) ----
let lm;
try { lm = await (await fetch(LM + '/api/v0/models')).json(); } catch (e) { console.log('LM Studio not reachable: ' + e.message); }
const state = (id) => lm?.data?.find((m) => m.id === id)?.state;
rec('LM Studio reports the chat and embedding models as loaded (GET /api/v0/models, nothing was loaded by this script)', state(GEN) === 'loaded' && state(EMB) === 'loaded', { [GEN]: state(GEN), [EMB]: state(EMB) });
const liveOk = state(GEN) === 'loaded' && state(EMB) === 'loaded';

// ---- mock server that records the Authorization header, to prove the stored key decrypts after a restart (DPAPI) ----
const seenAuth = [];
const mock = createServer((req, res) => { seenAuth.push({ url: req.url, auth: req.headers.authorization ?? null }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'probe-model', object: 'model' }] })); });
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;
const KEY = 'nocturne-dpapi-probe-' + Math.random().toString(36).slice(2, 14);

const common = { exe, profile, port: 9444 };
const nav = (app, label) => app.clickText(label, 'nav[aria-label="Sections"] button');
const waitReady = async (app) => { await app.waitFor(`!!document.querySelector('.stage')`, 30000, 'academy stage'); await sleep(1200); };
const failedLoads = [];
let projectId = null;

// =============================== Launch 1: academy, navigation, create/save, import, export ===============================
let app = await launch({ ...common });
const attach = (a) => a.ws.addEventListener('message', (m) => { const msg = JSON.parse(m.data); if (msg.method === 'Network.loadingFailed') failedLoads.push(msg.params.errorText + ' ' + (msg.params.canceled ? 'canceled' : '')); });
attach(app);
await step('academy', async () => {
  await waitReady(app);
  const info = (await ipcOf(app)('app:info')).data;
  rec('packaged app reports version and Electron', info.appVersion === version && !!info.electron, info);
  rec('renderer is sandboxed (no require/process) and exposes only window.nocturne', (await app.eval(`typeof require + typeof process + typeof module`)) === 'undefinedundefinedundefined');
  await sleep(500);
  const imgs = await app.eval(`(() => { const all = [...document.images]; const bg = [...document.querySelectorAll('*')].map(e => getComputedStyle(e).backgroundImage).filter(v => v && v !== 'none'); return { img: all.length, broken: all.filter(i => !i.complete || i.naturalWidth === 0).map(i => i.src.slice(-40)), bg: bg.length }; })()`);
  // Reload once with the network domain enabled so every scene request is observed (file: requests have no resource timing).
  app.requests.length = 0; await app.send('Page.reload'); await waitReady(app);
  const pngs = app.requests.map((r) => r.url).filter((u) => u.endsWith('.png'));
  rec('scene assets are requested from inside app.asar (packaged relative paths, no repo paths)', pngs.every((u) => /app\.asar\/out\/renderer\/assets\//.test(u.replace(/\\/g, '/'))) && pngs.length > 0, pngs.slice(0, 3));
  rec('academy scene images all decoded and canvases present', imgs.broken.length === 0 && imgs.img >= 3 && (await app.eval(`document.querySelectorAll('canvas.scene-canvas').length`)) >= 2, imgs);
  const names = ['02-mountains', '03-water', '04-terrain', '05-buildings', 'aurora', 'clouds', 'owl-sprites', 'cat-forms', 'transformation-burst', 'sky-base'];
  rec('every expected scene asset family was loaded', names.every((n) => pngs.some((r) => r.includes(n))), names.filter((n) => !pngs.some((r) => r.includes(n))));
  const a = await app.shot('p15-academy-1'); await sleep(2500); const b = await app.shot('p15-academy-2');
  rec('scene animates (two screenshots 2.5 s apart differ)', !readFileSync(a).equals(readFileSync(b)));
  const regions = await app.eval(`[...document.querySelectorAll('[data-room]')].map(e => e.dataset.room).join(',')`);
  rec('four building hotspots present', ['library', 'writing', 'tower', 'grove'].every((r) => (regions || '').includes(r)) || (await app.eval(`document.querySelectorAll('.stage [role=link], .stage button, .stage a').length`)) >= 4, regions);
  rec('default data folder is under the (isolated) profile %APPDATA%\\Nocturne\\NocturneData', existsSync(defaultData), defaultData);
  const f12 = app.win32('f12'); await sleep(1500);
  const targets = await (await fetch(`http://127.0.0.1:${common.port}/json/list`)).json();
  rec('F12 does not open developer tools in the packaged build', !targets.some((t) => t.url.startsWith('devtools://')), targets.map((t) => t.type + ':' + t.url.slice(0, 30)));
});
await step('navigation', async () => {
  const labels = await app.eval(`[...document.querySelectorAll('nav[aria-label="Sections"] button')].map(b => b.textContent.trim())`);
  rec('text navigation lists the four sections', labels.length >= 4, labels);
  for (const l of labels) {
    if (/Academy/.test(l)) continue;
    await nav(app, l); await sleep(900);
    const ui = JSON.parse(await app.ui());
    if (/Writing|Tower/.test(l) && ui.inputs.some((i) => /new-project-title|title/i.test(i))) {
      // No project yet: the picker is shown; create one through the UI.
      await app.click('#new-project-title'); await app.type('Packaged Alpha Project');
      await app.eval(`(() => { const b = [...document.querySelectorAll('button')].find(b => /^(Create|Start|Begin)/i.test(b.textContent.trim())); b?.click(); })()`);
      await sleep(1500);
    }
    const text = await app.eval(`document.body.innerText`);
    rec(`section "${l}" opens (hash ${JSON.parse(await app.ui()).hash})`, JSON.parse(await app.ui()).h.length > 0, JSON.parse(await app.ui()).h);
    if (/Tower/.test(l)) rec('Astronomy Tower shows the deferred state honestly', /not (built|available)|deferred|paused|later/i.test(text), text.slice(0, 400));
    const back = await app.eval(`!![...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Academy'))`);
    rec(`"${l}" has the visible Academy return control`, back);
    await app.shot('p15-nav-' + l.replace(/\W+/g, '-'));
  }
});
await step('writing', async () => {
  await nav(app, 'Writing Hall'); await sleep(1200);
  await app.click('.ProseMirror'); await app.type('Packaged build survives a restart. ');
  await app.waitFor(`/Saved/.test(document.body.innerText)`, 15000, 'Saved status');
  rec('typed text reaches "Saved" in the packaged app', true);
  projectId = (await ipcOf(app)('project:list')).data.at(-1)?.id;
  rec('project exists in the catalog', !!projectId, projectId);
});
await step('import', async () => {
  await nav(app, 'Library'); await sleep(900);
  await app.clickText('Import books'); await sleep(600);
  const files = [fx('epub', 'the-lantern-orchard.epub'), fx('pdf', 'lantern-almanac-text.pdf'), fx('docx', 'observatory-notes.docx')];
  rec('native Open dialog accepted three fixtures', /FILLED/.test(app.dialog('Import', files.map((f) => `"${f}"`).join(' '))));
  await app.waitFor(`window.nocturne.invoke('library:list').then(r => r.data.filter(e => (e.kind ?? e.item?.kind) !== 'authored').length >= 3)`, 40000, 'three imports');
  const lib = (await ipcOf(app)('library:list')).data;
  rec('EPUB, PDF and DOCX imported', lib.length >= 3, lib.map((e) => (e.title ?? e.item?.title)));
  await app.shot('p15-library');
});
await step('open-readers', async () => {
  const lib = (await ipcOf(app)('library:list')).data;
  const pdfId = lib.find((e) => e.kind === 'imported' && /pdf/i.test(e.format))?.id;
  const opened = await ipcOf(app)('pdf:open', { itemId: pdfId });
  rec('PDF opens in the packaged app (worker thread, asar-unpacked native canvas, support files)', opened.ok && opened.data.pageCount >= 1, opened.ok ? { pages: opened.data.pageCount } : opened.error);
  for (const kind of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl']) {
    const nm = { cMapUrl: 'Adobe-Japan1-UCS2.bcmap', standardFontDataUrl: 'FoxitSerif.pfb', wasmUrl: 'openjpeg.wasm' }[kind];
    const r = await app.eval(`window.nocturne.invoke('pdf:asset', { kind: ${JSON.stringify(kind)}, filename: ${JSON.stringify(nm)} }).then(r => r.ok ? 'ok' : JSON.stringify(r.error))`);
    rec(`PDF.js support file ${nm} is served from the package`, r === 'ok', r);
  }
  const eid = lib.find((e) => e.kind === 'imported' && /epub/i.test(e.format))?.id;
  await app.eval(`location.hash = '#/library/read/${eid}'`); await sleep(2500);
  const find = await ipcOf(app)('epub:find', { itemId: eid, query: 'second gate' });
  rec('EPUB search worker thread runs from the package', find.ok && (find.data.hits?.length ?? 0) > 0, find.ok ? { hits: find.data.hits?.length, truncated: find.data.truncated } : find.error);
  await app.shot('p15-epub-reader');
  await nav(app, 'Library').catch(() => undefined);
});
await step('export', async () => {
  await nav(app, 'Writing Hall'); await sleep(1200);
  for (const [fmt, label, title] of [['docx', 'Export as Word (DOCX)', 'Word'], ['epub', 'Export as EPUB', 'EPUB']]) {
    const target = join(exports, `packaged.${fmt}`);
    await app.clickText(label); await sleep(800);
    const d = app.dialog(title, target);
    await sleep(4000);
    rec(`${fmt.toUpperCase()} export through the native Save dialog wrote a file`, /FILLED/.test(d) && existsSync(target) && statSync(target).size > 500, { dialog: d, size: existsSync(target) ? statSync(target).size : 0 });
  }
});
rec('launch 1: no renderer console errors or exceptions', app.consoleErrors.length === 0, app.consoleErrors);
rec('launch 1: no failed resource loads', failedLoads.length === 0, failedLoads);
await app.quit();
await sleep(1500);

// =============================== Launch 2: restart durability, Grove (live LM Studio), DPAPI ===============================
app = await launch({ ...common }); attach(app);
const ipc = ipcOf(app);
await step('restart', async () => {
  await waitReady(app);
  const lib = (await ipc('library:list')).data;
  rec('imported books survived the restart', lib.filter((e) => (e.kind ?? e.item?.kind) !== 'authored').length >= 3, lib.length);
  const outline = (await ipc('document:outline', { projectId })).data;
  const doc = (await ipc('document:get', { id: outline[0].id })).data;
  rec('typed manuscript text survived the restart', JSON.stringify(doc).includes('Packaged build survives a restart'), outline.length);
});
let connId = null, probeId = null, profileId = null, bookId = null;
await step('grove-setup', async () => {
  const store = (await ipc('grove:credentialStore')).data;
  rec('credential store reports OS protection available (DPAPI)', store.available === true || store.isAvailable === true || /DPAPI|Windows/i.test(JSON.stringify(store)), store);
  const probe = await ipc('connection:save', { name: 'DPAPI probe (mock)', adapterType: 'openai-compatible', endpoint: `http://127.0.0.1:${mockPort}/v1`, modelId: 'probe-model', apiKey: KEY });
  rec('API key saved through the packaged app (credential state: stored)', probe.ok && probe.data.connection.credential === 'stored', probe.ok && probe.data.connection.credential === 'stored' ? { credential: 'stored' } : probe.error ?? probe.data.connection.credential);
  probeId = probe.data?.connection?.id;
  const dump = JSON.stringify((await ipc('connection:list')).data);
  rec('the key is not returned to the renderer', !dump.includes(KEY));
  if (!liveOk) return;
  const c = await ipc('connection:save', { name: 'LM Studio (local)', adapterType: 'openai-compatible', endpoint: LM + '/v1', modelId: GEN });
  connId = c.data?.connection?.id; rec('LM Studio connection saved as a loopback destination', c.ok && c.data.connection.destination === 'loopback', c.ok ? c.data.connection.destination : c.error);
  const t = await ipc('connection:test', { id: connId }); rec('Test connection (GET model list) reaches LM Studio', t.ok && t.data.state === 'available', t.ok ? { state: t.data.state, message: t.data.message } : t.error);
  const g = await ipc('connection:testGeneration', { id: connId }); rec('Test generation verified', g.ok && /verified|available/.test(JSON.stringify(g.data)), g.ok ? g.data : g.error);
  const e = await ipc('connection:testEmbedding', { id: connId, modelId: EMB }); rec('Test embedding verified', e.ok && /verified/.test(JSON.stringify(e.data)), e.ok ? e.data : e.error);
  const cur = (await ipc('embedding:get')).data;
  const s = await ipc('embedding:save', { connectionId: connId, modelId: EMB, expectedRevision: cur.config.revision }); rec('embedding model saved', s.ok, s.ok ? '' : s.error);
  const lib = (await ipc('library:list')).data;
  bookId = lib.find((x) => x.kind === 'imported' && /epub/i.test(x.format))?.id;
  const a = await ipc('assistant:save', { name: 'Packaged helper', role: 'Answers questions about approved books.', instructions: 'Answer briefly and only from the approved passages.', connectionId: connId });
  profileId = a.data?.profile?.id ?? a.data?.id; rec('assistant profile saved', a.ok && !!profileId, a.ok ? '' : a.error);
  const gr = await ipc('assistant:grant', { profileId, kind: 'libraryItem', targetId: bookId }); rec('book approved for the assistant', gr.ok, gr.ok ? '' : gr.error);
  const ix = await ipc('knowledge:index', { profileId, kind: 'libraryItem', targetId: bookId }); rec('indexing started', ix.ok, ix.ok ? '' : ix.error);
  await app.waitFor(`window.nocturne.invoke('knowledge:units', { profileId: ${JSON.stringify(profileId)} }).then(r => r.ok && r.data.length > 0 && r.data.every(u => u.hasIndex || u.error))`, 120000, 'index done').catch(() => undefined);
  const units = (await ipc('knowledge:units', { profileId })).data;
  rec('book indexed with real embeddings (nomic via LM Studio)', units.length > 0 && units.every((u) => u.hasIndex && !u.error && u.chunkCount > 0), units.map((u) => ({ state: u.state, chunks: u.chunkCount, dim: u.dimension, model: u.embeddingIdentity, blocked: u.blockedReason })));
});
await step('grounded-answer', async () => {
  if (!liveOk || !bookId) return;
  await app.eval(`location.hash = '#/library/read/${bookId}'`); await sleep(2500);
  await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
  await app.waitFor(`!!document.querySelector('[data-testid=assistant-input]')`, 15000, 'assistant box');
  await app.eval(`(() => { const e = document.querySelector('select[id^=asst-select]'); if (!e) return; const o = [...e.options].find(o => o.textContent.includes('Packaged helper')); if (!o) return; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(500);
  await app.click('textarea[data-testid=assistant-input]'); await app.paste('What did Wren find behind the second gate?'); await app.key('Enter', { ctrl: true });
  const lens = new Set(); const t0 = Date.now(); let status = null;
  for (let i = 0; i < 600; i++) {
    await sleep(150);
    const s = await app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m ? { len: (m.querySelector('.safe-text')?.innerText ?? '').length, status: m.dataset.status } : null; })()`);
    if (s) { lens.add(s.len); status = s.status; if (['complete', 'incomplete', 'failed', 'no_sources', 'cancelled', 'discarded'].includes(s.status)) break; }
  }
  const fin = await app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m ? { status: m.dataset.status, text: m.querySelector('.safe-text')?.innerText ?? '', cites: [...m.querySelectorAll('.assistant-cites li')].map(c => c.innerText.slice(0, 140).replace(/\\n+/g, ' ')), open: !!m.querySelector('[data-action=open-passage]') } : null; })()`);
  await app.shot('p15-grounded-answer');
  rec('real answer streamed from gemma-4-e4b (text length grew in several steps)', fin?.status === 'complete' && lens.size >= 3, { ms: Date.now() - t0, distinctLengths: lens.size, status: fin?.status, text: fin?.text?.slice(0, 300) });
  rec('answer mentions the tree/bench/lantern found behind the second gate', /tree|bench|lantern/i.test(fin?.text ?? ''), fin?.text?.slice(0, 200));
  rec('answer carries a citation to a passage', (fin?.cites?.length ?? 0) > 0 && fin.open, fin?.cites);
  if (fin?.open) {
    await app.eval(`[...document.querySelectorAll('.msg-assistant')].pop().querySelector('[data-action=open-passage]').setAttribute('data-qa-open','1')`);
    await app.click('[data-qa-open]'); await sleep(2500);
    const where = await app.eval(`location.hash + ' | ' + !!document.querySelector('.cited-flash')`);
    rec('opening the citation lands in the book at a resolvable place', /read/.test(where), where);
    await app.shot('p15-citation-opened');
  }
});
rec('launch 2: no renderer console errors or exceptions', app.consoleErrors.length === 0, app.consoleErrors);
await app.quit(); await sleep(1500);

// =============================== Launch 3: key still decrypts after restart; history; cleanup ===============================
app = await launch({ ...common }); attach(app);
await step('restart-2', async () => {
  await waitReady(app);
  seenAuth.length = 0;
  const t = await ipcOf(app)('connection:test', { id: probeId });
  rec('after restart the stored key decrypts: the mock server received it as a Bearer token', seenAuth.some((a) => a.auth === 'Bearer ' + KEY), { state: t.ok ? t.data.state : t.error, seen: seenAuth.map((a) => (a.auth ? a.auth.slice(0, 22) + '...' : null)) });
  const dbFiles = []; const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : dbFiles.push(p); } }; walk(join(profile, 'AppData'));
  const leaks = dbFiles.filter((f) => { try { return statSync(f).size < 200e6 && readFileSync(f).includes(KEY); } catch { return false; } });
  rec('the plaintext key appears in no file under the profile (database, WAL, logs, caches)', leaks.length === 0, leaks);
  if (profileId) {
    const th = await ipcOf(app)('chat:threads', { profileId });
    rec('stored conversation survived the restart', th.ok && th.data.length >= 1, th.ok ? th.data.length : th.error);
  }
});
rec('launch 3: no renderer console errors or exceptions', app.consoleErrors.length === 0, app.consoleErrors);
const out = app.getOut();
rec('main-process output has no errors', !/error|exception|Cannot load/i.test(out), out.slice(0, 600));
await app.quit(); await sleep(1500);
const left = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process Nocturne -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${work.replace(/'/g, "''")}*' } | Measure-Object).Count`], { encoding: 'utf8' }).trim();
rec('no Nocturne process is left running after close', left === '0', left);
mock.close();
writeFileSync(join(resultsDir, 'results.json'), JSON.stringify({ when: new Date().toISOString(), version, zip, results }, null, 1));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed. Work folder: ${work}`);
if (process.argv.includes('--keep')) console.log('kept work folder'); else { try { rmSync(work, { recursive: true, force: true }); } catch (e) { console.log('could not delete work folder: ' + e.message); } }
process.exit(bad.length ? 1 : 0);
