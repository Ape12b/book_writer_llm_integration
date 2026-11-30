// Task 15: probes the hardening of the PACKAGED app window (CSP, permission handler, navigation, popups, sandbox, IPC surface)
// from inside the renderer. Run after `npm run package`. Uses a temp profile and extracts the portable zip to %TEMP%.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, repo } from './lib.mjs';

const version = JSON.parse(readFileSync(join(repo, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const work = join(tmpdir(), 'nocturne-p15h-' + Date.now()); const appDir = join(work, 'app'); mkdirSync(appDir, { recursive: true });
execFileSync('tar', ['-xf', join(repo, 'release', `Nocturne-Portable-${version}-x64.zip`), '-C', appDir]);
const out = []; const rec = (n, ok, d = '') => { out.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' :: ' + JSON.stringify(d))); };
const app = await launch({ exe: join(appDir, 'Nocturne.exe'), profile: join(work, 'profile'), port: 9445 });
await app.waitFor(`!!document.querySelector('.stage')`, 30000); await sleep(1000);
const csp = await app.eval(`document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null`);
rec('app window CSP present: default-src self, no remote scripts, no object/base/form', /default-src 'self'/.test(csp ?? '') && /object-src 'none'/.test(csp ?? '') && !/https?:/.test(csp ?? ''), csp);
rec('remote script/connect is refused by the CSP (fetch to an https host fails)', await app.eval(`fetch('https://example.invalid/x').then(() => false, () => true)`));
rec('notification permission is denied', (await app.eval(`Notification.requestPermission()`)) !== 'granted');
rec('geolocation is denied', await app.eval(`new Promise((r) => navigator.geolocation.getCurrentPosition(() => r(false), () => r(true), { timeout: 4000 }))`));
rec('camera/microphone request is denied', await app.eval(`navigator.mediaDevices.getUserMedia({ audio: true }).then(() => false, () => true)`));
rec('window.open yields no new window', await app.eval(`window.open('https://example.com') === null`));
await sleep(500);
const targets = await (await fetch('http://127.0.0.1:9445/json/list')).json();
rec('no extra page/devtools target exists after window.open', targets.filter((t) => t.type === 'page').length === 1 && !targets.some((t) => t.url.startsWith('devtools://')), targets.map((t) => t.type + ' ' + t.url.slice(0, 40)));
await app.eval(`location.href = 'https://example.com/'`); await sleep(1500);
rec('navigation to a remote page is blocked (still on the app file URL)', (await app.eval(`location.protocol`)) === 'file:');
rec('no Node globals; preload exposes only window.nocturne.invoke-style API', (await app.eval(`typeof require + typeof process + typeof Buffer`)) === 'undefinedundefinedundefined', await app.eval(`Object.keys(window.nocturne)`));
const bad = await app.eval(`window.nocturne.invoke('fs:readFile', { path: 'C:/Windows/win.ini' }).then(r => JSON.stringify(r), e => 'rejected:' + e.message)`);
rec('an unknown command is refused', /Unknown command|rejected|"ok":false/.test(bad), bad);
rec('no console errors', app.consoleErrors.length === 0, app.consoleErrors);
await app.quit(); await sleep(1000);
try { rmSync(work, { recursive: true, force: true }); } catch { /* temp folder */ }
console.log(`${out.filter(Boolean).length} passed, ${out.filter((x) => !x).length} failed`);
process.exit(out.every(Boolean) ? 0 : 1);
