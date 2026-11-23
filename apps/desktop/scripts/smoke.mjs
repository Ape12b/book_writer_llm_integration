import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const cwd = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'nocturne-smoke-'));
const dirs = { ipc: join(root, 'ipc'), ui: join(root, 'ui'), noart: join(root, 'noart'), ms: join(root, 'ms'), lore: join(root, 'lore'), imp: join(root, 'imp'), rd: join(root, 'rd'), cor: join(root, 'cor'), pdf: join(root, 'pdf'), docx: join(root, 'docx') };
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
const logFile = join(logDir, `smoke-${stamp}.log`);
const origLog = console.log, origError = console.error;
const tee = (orig) => (...a) => { const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); try { appendFileSync(logFile, line + '\n'); } catch { /* the log is best effort */ } orig(...a); };
console.log = tee(origLog);
console.error = tee(origError);

function runPhase(phase, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, ['.', '--nocturne-smoke-entry'], {
      cwd,
      env: { ...process.env, ELECTRON_RENDERER_URL: '', NOCTURNE_SMOKE: '1', NOCTURNE_SMOKE_PHASE: phase, NOCTURNE_DATA_DIR: dataDir, NOCTURNE_SHOT_DIR: shotDir },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout\n' + out)); }, 180000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      for (const l of out.split(/\r?\n/)) if (l.includes('SMOKE_JS_ERROR') || l.startsWith('SMOKE_DIAG ') || l.startsWith('SMOKE_NOTE ') || l.includes('NOCTURNE_SMOKE_REFUSED')) console.log(l);
      const line = out.split(/\r?\n/).find((l) => l.startsWith('NOCTURNE_SMOKE_RESULT '));
      if (code !== 0 || !line) return reject(new Error(`exit ${code}\n${out}`));
      resolve(JSON.parse(line.slice('NOCTURNE_SMOKE_RESULT '.length)));
    });
  });
}

const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); };
const only = process.env.SMOKE_PHASES ? process.env.SMOKE_PHASES.split(',') : null;
try {
  if (only) {
    // Debug aid: run only the listed phases (m*, l*, i*, r*, c* and p* phases each share one data directory per group), then stop.
    for (const phase of only) {
      const res = await runPhase(phase, phase.startsWith('m') ? dirs.ms : phase.startsWith('l') ? dirs.lore : phase.startsWith('i') ? dirs.imp : /^r[12]$/.test(phase) ? dirs.rd : /^c[123]$/.test(phase) ? dirs.cor : /^p[12]$/.test(phase) ? dirs.pdf : /^d[12]$/.test(phase) ? dirs.docx : dirs.ui);
      for (const c of res.checks) { console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.ok ? '' : ' :: ' + JSON.stringify(c.detail))); check(c.ok, c.name); }
    }
    throw new Error('only');
  }
  const w = await runPhase('write', dirs.ipc);
  const r = await runPhase('read', dirs.ipc);
  const wr = w.renderer, rr = r.renderer;
  check(w.sqlite.foreignKeys && w.sqlite.transactionRolledBack, 'sqlite probe');
  check(wr.heading === 'Nocturne Academy' && wr.nodeLeak === 'undefinedundefined', 'renderer is sandboxed');
  check(wr.created.ok && wr.createdAgain.ok && wr.created.data.project.id === wr.createdAgain.data.project.id, 'idempotent create over IPC');
  check(wr.projects.data.length === 1, 'one project after double create');
  check(wr.badSetting.ok === false && wr.badSetting.error.code === 'VALIDATION', 'invalid setting rejected over IPC');
  check(rr.projects.data.length === 1 && rr.projects.data[0].id === wr.created.data.project.id, 'project survived app restart');
  check(rr.settings.data['ui.reducedMotion'] === 'on', 'setting survived app restart');
  for (const [phase, dir] of [['a', dirs.ui], ['b', dirs.ui], ['c', dirs.ui], ['noart', dirs.noart], ['m1', dirs.ms], ['m2', dirs.ms], ['m3', dirs.ms], ['m4', dirs.ms], ['l1', dirs.lore], ['l2', dirs.lore], ['l3', dirs.lore], ['l4', dirs.lore], ['i1', dirs.imp], ['i2', dirs.imp], ['r1', dirs.rd], ['r2', dirs.rd], ['c1', dirs.cor], ['c2', dirs.cor], ['c3', dirs.cor], ['p1', dirs.pdf], ['p2', dirs.pdf], ['d1', dirs.docx], ['d2', dirs.docx]]) {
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
