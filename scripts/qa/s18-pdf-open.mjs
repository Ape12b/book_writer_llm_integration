// QA session 18 (root cause of the Task 8 p1 "This PDF took too long to open"): how long does the FIRST pdf:open of a fresh
// process take, i.e. worker thread start + loading PDF.js + reading the file, compared with the 5 s "first message" limit?
// Runs N fresh launches; optional CPU load (busy child processes) to imitate a full smoke run.
import { tmpdir, cpus } from 'node:os'; import { join } from 'node:path'; import { spawn } from 'node:child_process';
import { launch, sleep } from './lib.mjs';
const runs = +(process.argv[2] ?? 3), load = process.argv[3] === 'load';
const hogs = load ? Array.from({ length: cpus().length }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' })) : [];
try {
  for (let i = 0; i < runs; i++) {
    const app = await launch({ dataDir: join(tmpdir(), 'nqa-main'), port: 9370 + i });
    await app.waitFor(`!!document.querySelector('.stage')`, 60000);
    const r = await app.eval(`(async () => { const l = await window.nocturne.invoke('library:list'); const e = l.data.find(e => (e.format ?? e.item?.format) === 'pdf'); const id = e.id ?? e.item.id; const t0 = performance.now(); const a = await window.nocturne.invoke('pdf:open', { itemId: id }); const t1 = performance.now(); const b = await window.nocturne.invoke('pdf:open', { itemId: id }); const t2 = performance.now(); return { first: Math.round(t1 - t0), ok: a.ok, err: a.ok ? null : a.error, second: Math.round(t2 - t1) }; })()`);
    console.log(`run ${i + 1}${load ? ' (CPU loaded)' : ''}:`, JSON.stringify(r));
    await app.quit();
  }
} finally { for (const h of hogs) h.kill(); }
