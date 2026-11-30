// Task 20 (NF-03 integrated QA) helpers for the Tower sessions s20-*.mjs. They drive the REAL built Electron app (`npm run build` first) on a throw-away data
// directory seeded by tests/integration/qa-seed-tower.test.ts, through the DevTools protocol of scripts/qa/lib.mjs. Input is injected at the renderer
// (Input.dispatchKeyEvent / Input.dispatchMouseEvent): trusted events, but not OS-level input. Nothing here ships with the app.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo, desktop, sleep } from './lib.mjs';

export const root = join(tmpdir(), 'nqa20');
export const outDir = join(desktop, 'out', 'qa-tower');
mkdirSync(outDir, { recursive: true });
export const save = (name, data) => writeFileSync(join(outDir, name), JSON.stringify(data, null, 2));

/** Seeds a data directory with the real storage API (vitest opt-in seeder). Returns the manifest. */
export function seed(kind, name) {
  const dir = join(root, name);
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir + '.manifest.json', { force: true });
  mkdirSync(root, { recursive: true });
  const env = { ...process.env, NOCTURNE_QA_SEED_DIR: dir, NOCTURNE_QA_SEED_KIND: kind };
  for (const k of Object.keys(env)) if (k.startsWith('NOCTURNE_LIVE_')) delete env[k];
  execFileSync(process.execPath, [join(repo, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/integration/qa-seed-tower.test.ts'], { cwd: repo, env, stdio: 'pipe' });
  return { dir, manifest: JSON.parse(readFileSync(dir + '.manifest.json', 'utf8')) };
}

export function verify(dir, scrapeFile) {
  const env = { ...process.env, NOCTURNE_QA_VERIFY_DIR: dir, NOCTURNE_QA_SCRAPE: join(outDir, scrapeFile) };
  try {
    const out = execFileSync(process.execPath, [join(repo, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/integration/qa-verify-tower.test.ts', '--disable-console-intercept'], { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' });
    return { ok: true, line: (out.match(/QA_VERIFY .*/) ?? [''])[0] };
  } catch (e) { return { ok: false, line: String(e.stdout ?? '') + String(e.stderr ?? '') }; }
}

export const results = [];
export function check(name, ok, detail) { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' :: ' + JSON.stringify(detail))); return !!ok; }
export const finish = (file) => { save(file, results); const bad = results.filter((r) => !r.ok); console.log(`\n${results.length - bad.length} PASS, ${bad.length} FAIL`); return bad.length; };

// ---- page readers (the same data attributes the smoke phases use) ----
export const wordRows = (app) => app.eval(`[...document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]')].map(tr => ({ id: tr.dataset.rowId, kind: tr.dataset.kind, title: tr.querySelector('th').textContent, own: tr.dataset.own === '' ? null : Number(tr.dataset.own), total: tr.dataset.total === '' ? null : Number(tr.dataset.total), fresh: tr.dataset.fresh }))`);
export const loreRows = (app) => app.eval(`[...document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]')].map(tr => ({ id: tr.dataset.loreId, title: tr.querySelector('th').textContent, explicit: Number(tr.dataset.explicit), alias: Number(tr.dataset.alias), name: Number(tr.dataset.name), total: Number(tr.dataset.total), scenes: Number(tr.dataset.scenes), chapters: Number(tr.dataset.chapters), ambiguous: Number(tr.dataset.ambiguous), fresh: tr.dataset.fresh }))`);
export const projectTotal = (app) => app.eval(`Number(document.querySelector('[data-testid="words-project-total"] [data-col="project-total"]').textContent.replace(/[^0-9]/g, ''))`);
export const text = (app, sel) => app.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
export const state = (app, view) => app.eval(`document.querySelector('[data-testid="tower-${view}"]')?.dataset.state ?? null`);
export const hash = (app) => app.eval('location.hash');

/** Replaces a select's value with the native setter and dispatches change (a select cannot be typed into; the keyboard session uses real keys instead). */
export const setSelect = (app, sel, value) => app.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);

export async function waitReady(app, view, st = 'fresh', ms = 60000) {
  await app.waitFor(`document.querySelector('[data-testid="tower-${view}"]')?.dataset.state === ${JSON.stringify(st)} && !!document.querySelector('[data-testid="${view}-table"]')`, ms, `${view} table in state ${st}`);
}
export async function waitAcademy(app) { await app.waitFor(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready' || !!document.querySelector('.sections button')`, 40000, 'academy'); await sleep(800); }

/** Academy -> text navigation "Astronomy Tower" -> project picker (first entry) or straight in when a project is remembered. */
export async function openTower(app, projectTitle) {
  await waitAcademy(app);
  await app.clickText('Astronomy Tower', '.sections button');
  await app.waitFor(`!!document.querySelector('dialog[open] .picker-list') || !!document.querySelector('[data-testid="tower-workspace"]')`, 20000, 'picker or tower');
  if (await app.eval(`!!document.querySelector('dialog[open] .picker-list')`)) await app.clickText(projectTitle, 'dialog[open] .picker-list button');
  await app.waitFor(`/^#\\/tower\\//.test(location.hash) && !!document.querySelector('[data-testid="tower-workspace"]')`, 20000, 'tower workspace');
}

/** Resource use of the app: working set of the whole process tree and the renderer's JS heap. */
export function processTree(pid) {
  const ps = `$all = Get-CimInstance Win32_Process; $ids = @(${pid}); $grow = $true; while ($grow) { $grow = $false; foreach ($p in $all) { if ($ids -contains $p.ParentProcessId -and -not ($ids -contains $p.ProcessId)) { $ids += $p.ProcessId; $grow = $true } } }; $all | ? { $ids -contains $_.ProcessId } | % { [pscustomobject]@{ pid = $_.ProcessId; name = $_.Name; wsMB = [math]::Round($_.WorkingSetSize / 1MB, 1); cmd = ($_.CommandLine -replace '.*--type=([a-z-]+).*', '$1') } } | ConvertTo-Json -Compress`;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  const list = out ? [].concat(JSON.parse(out)) : [];
  return { processes: list.length, totalMB: +list.reduce((n, p) => n + p.wsMB, 0).toFixed(1), top: list.sort((a, b) => b.wsMB - a.wsMB).slice(0, 4).map((p) => `${p.cmd.length > 20 ? 'main' : p.cmd}:${p.wsMB}`) };
}

export { sleep, existsSync };
