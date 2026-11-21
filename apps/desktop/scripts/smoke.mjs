import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const cwd = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'nocturne-smoke-'));
const dirs = { ipc: join(root, 'ipc'), ui: join(root, 'ui'), noart: join(root, 'noart') };
const shotDir = join(cwd, 'out', 'smoke-shots');

function runPhase(phase, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, ['.'], {
      cwd,
      env: { ...process.env, NOCTURNE_SMOKE: '1', NOCTURNE_SMOKE_PHASE: phase, NOCTURNE_DATA_DIR: dataDir, NOCTURNE_SHOT_DIR: shotDir },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout\n' + out)); }, 60000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      const line = out.split(/\r?\n/).find((l) => l.startsWith('NOCTURNE_SMOKE_RESULT '));
      if (code !== 0 || !line) return reject(new Error(`exit ${code}\n${out}`));
      resolve(JSON.parse(line.slice('NOCTURNE_SMOKE_RESULT '.length)));
    });
  });
}

const failures = [];
const check = (cond, msg) => { if (!cond) failures.push(msg); };
try {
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
  for (const [phase, dir] of [['a', dirs.ui], ['b', dirs.ui], ['c', dirs.ui], ['noart', dirs.noart]]) {
    const res = await runPhase(phase, dir);
    for (const c of res.checks) {
      console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.ok ? '' : ' :: ' + JSON.stringify(c.detail)));
      check(c.ok, c.name);
    }
  }
} catch (e) {
  failures.push(String(e));
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failures.length) { console.error('SMOKE FAILED:\n - ' + failures.join('\n - ')); process.exit(1); }
console.log('SMOKE PASSED');
