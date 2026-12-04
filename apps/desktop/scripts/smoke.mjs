import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const cwd = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'nocturne-smoke-'));
const dirs = { ipc: join(root, 'ipc'), ui: join(root, 'ui'), noart: join(root, 'noart'), ms: join(root, 'ms'), lore: join(root, 'lore'), imp: join(root, 'imp'), rd: join(root, 'rd'), cor: join(root, 'cor'), pdf: join(root, 'pdf'), docx: join(root, 'docx'), grove: join(root, 'grove'), know: join(root, 'know'), assist: join(root, 'assist'), stage: join(root, 'stage'), cap: join(root, 'cap'), tower: join(root, 'tower') };
const shotDir = join(cwd, 'out', 'smoke-shots');
// Marker the app checks before it agrees to run smoke phases: only directories made here are allowed.
writeFileSync(join(root, '.nocturne-smoke-root'), 'created by apps/desktop/scripts/smoke.mjs\n');
// Failure reports of earlier runs are MOVED to out/smoke-failures/<time of this run>/ rather than deleted (an earlier
// version deleted them here, which destroyed the evidence of a failed run the moment the next run started). A report left
// in out/smoke-shots therefore always belongs to the latest run. Every run also writes its PASS/FAIL lines and
// SMOKE_DIAG/SMOKE_NOTE lines to out/smoke-logs/smoke-<time>.log.
mkdirSync(shotDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const failuresDir = join(cwd, 'out', 'smoke-failures', stamp);
for (const f of readdirSync(shotDir)) {
  if (!/-FAILURE\.(json|png)$/.test(f)) continue;
  mkdirSync(failuresDir, { recursive: true });
  renameSync(join(shotDir, f), join(failuresDir, f));
}
const logDir = join(cwd, 'out', 'smoke-logs');
mkdirSync(logDir, { recursive: true });
const packaged = process.argv.includes('--packaged');
const logFile = join(logDir, `smoke-${packaged ? 'packaged-' : ''}${stamp}.log`);
const origLog = console.log, origError = console.error;
const tee = (orig) => (...a) => { const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); try { appendFileSync(logFile, line + '\n'); } catch { /* the log is best effort */ } orig(...a); };
console.log = tee(origLog);
console.error = tee(origError);

// --packaged: run the same phases against the PACKAGED executable (release/win-unpacked, built by `npm run package`). The app is copied into the
// temp root so the smoke can read `tests/fixtures` where it expects them (two folders above app.asar), and every process gets its own
// APPDATA/LOCALAPPDATA/USERPROFILE inside the temp root, so nothing touches the real user's profile.
// SMOKE_ELECTRON_ARGS (opt-in, task 20): extra Chromium switches for every phase, e.g. `--force-device-scale-factor=2` to run at 200% display scaling.
const extraArgs = (process.env.SMOKE_ELECTRON_ARGS ?? '').split(' ').filter((a) => /^--[a-z-]+(=[\w.]+)?$/.test(a));
let exe = electronPath, exeArgs = ['.', '--nocturne-smoke-entry'], exeCwd = cwd, profileEnv = {};
if (packaged) {
  // Packaged folder under test: release/win-unpacked by default; SMOKE_RELEASE_DIR=<folder inside release/> selects another (for example plunder-prose-candidate-1).
  const src = join(cwd, '..', '..', 'release', process.env.SMOKE_RELEASE_DIR ?? '', 'win-unpacked');
  const dst = join(root, 'pkg');
  cpSync(src, dst, { recursive: true });
  cpSync(join(cwd, '..', '..', 'tests', 'fixtures'), join(dst, 'tests', 'fixtures'), { recursive: true });
  exe = join(dst, existsSync(join(dst, 'ProseAndPlunder.exe')) ? 'ProseAndPlunder.exe' : 'Nocturne.exe'); exeArgs = ['--nocturne-smoke-entry']; exeCwd = dst;
  const profile = join(root, 'profile');
  profileEnv = { USERPROFILE: profile, APPDATA: join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: join(profile, 'AppData', 'Local') };
  for (const d of Object.values(profileEnv)) mkdirSync(d, { recursive: true });
  console.log('PACKAGED smoke against ' + exe);
}

function runPhase(phase, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [...extraArgs, ...exeArgs], {
      cwd: exeCwd,
      env: { ...process.env, ...profileEnv, ELECTRON_RENDERER_URL: '', NOCTURNE_SMOKE: '1', NOCTURNE_SMOKE_PHASE: phase, NOCTURNE_DATA_DIR: dataDir, NOCTURNE_SHOT_DIR: shotDir },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout\n' + out)); }, 180000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      for (const l of out.split(/\r?\n/)) if (l.includes('SMOKE_JS_ERROR') || l.startsWith('SMOKE_DIAG ') || l.startsWith('SMOKE_NOTE ') || l.includes('NOCTURNE_SMOKE_REFUSED') || l.includes('[nocturne] pdf timeout')) console.log(l);
      const line = out.split(/\r?\n/).find((l) => l.startsWith('NOCTURNE_SMOKE_RESULT '));
      if (code !== 0 || !line) return reject(new Error(`exit ${code}\n${out}`));
      const res = JSON.parse(line.slice('NOCTURNE_SMOKE_RESULT '.length));
      // Regression check (refinement task 20): `--packaged` once ran the DEVELOPMENT Electron against out/ and still reported a pass. The app says whether it is packaged.
      if (res.packaged !== packaged) return reject(new Error(`phase ${phase}: the app reports packaged=${res.packaged} but this run expected packaged=${packaged} (wrong executable started)`));
      resolve(res);
    });
  });
}

const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); };
const only = process.env.SMOKE_PHASES ? process.env.SMOKE_PHASES.split(',') : null;
try {
  if (only) {
    // Debug aid: run only the listed phases (m*, l*, i*, r*, c*, p* and t* phases each share one data directory per group), then stop.
    for (const phase of only) {
      const res = await runPhase(phase, phase.startsWith('m') ? dirs.ms : phase.startsWith('l') ? dirs.lore : phase.startsWith('i') ? dirs.imp : /^r[12]$/.test(phase) ? dirs.rd : /^c[123]$/.test(phase) ? dirs.cor : /^p[12]$/.test(phase) ? dirs.pdf : /^d[12]$/.test(phase) ? dirs.docx : /^g[12]$/.test(phase) ? dirs.grove : phase === 'g3' ? dirs.know : /^s[12]$/.test(phase) ? dirs.assist : /^n[12]$/.test(phase) ? dirs.stage : /^k[12]$/.test(phase) ? dirs.cap : /^t[12]$/.test(phase) ? dirs.tower : dirs.ui);
      for (const c of res.checks) { console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.ok ? '' : ' :: ' + JSON.stringify(c.detail))); check(c.ok, c.name); }
    }
    throw new Error('only');
  }
  const w = await runPhase('write', dirs.ipc);
  const r = await runPhase('read', dirs.ipc);
  const wr = w.renderer, rr = r.renderer;
  check(w.sqlite.foreignKeys && w.sqlite.transactionRolledBack, 'sqlite probe');
  check(wr.heading === 'Plunder & Prose' && wr.nodeLeak === 'undefinedundefined', 'renderer is sandboxed');
  check(wr.created.ok && wr.createdAgain.ok && wr.created.data.project.id === wr.createdAgain.data.project.id, 'idempotent create over IPC');
  check(wr.projects.data.length === 1, 'one project after double create');
  check(wr.badSetting.ok === false && wr.badSetting.error.code === 'VALIDATION', 'invalid setting rejected over IPC');
  check(rr.projects.data.length === 1 && rr.projects.data[0].id === wr.created.data.project.id, 'project survived app restart');
  check(rr.settings.data['ui.reducedMotion'] === 'on', 'setting survived app restart');
  for (const [phase, dir] of [['a', dirs.ui], ['b', dirs.ui], ['c', dirs.ui], ['noart', dirs.noart], ['m1', dirs.ms], ['m2', dirs.ms], ['m3', dirs.ms], ['m4', dirs.ms], ['m5', dirs.ms], ['m6', dirs.ms], ['m7', dirs.ms], ['m8', dirs.ms], ['m9', dirs.ms], ['m10', dirs.ms], ['m11', dirs.ms], ['l1', dirs.lore], ['l2', dirs.lore], ['l3', dirs.lore], ['l4', dirs.lore], ['i1', dirs.imp], ['i2', dirs.imp], ['r1', dirs.rd], ['r2', dirs.rd], ['c1', dirs.cor], ['c2', dirs.cor], ['c3', dirs.cor], ['p1', dirs.pdf], ['p2', dirs.pdf], ['d1', dirs.docx], ['d2', dirs.docx], ['g1', dirs.grove], ['g2', dirs.grove], ['g3', dirs.know], ['s1', dirs.assist], ['s2', dirs.assist], ['n1', dirs.stage], ['n2', dirs.stage], ['k1', dirs.cap], ['k2', dirs.cap], ['t1', dirs.tower], ['t2', dirs.tower]]) {
    const res = await runPhase(phase, dir);
    for (const c of res.checks) {
      console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.ok ? '' : ' :: ' + JSON.stringify(c.detail)));
      check(c.ok, c.name);
    }
  }
} catch (e) {
  if (String(e) !== 'Error: only') failures.push(String(e));
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failures.length) { console.error('SMOKE FAILED:\n - ' + failures.join('\n - ')); process.exit(1); }
console.log('SMOKE PASSED');
