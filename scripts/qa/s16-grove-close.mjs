// QA session 16: unsaved Grove form, then (a) Academy navigation, (b) the window close button (WM_CLOSE). What happens to the text?
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync } from 'node:fs'; import { execFileSync } from 'node:child_process';
import { launch, sleep, repo } from './lib.mjs';
const log = (...a) => console.log(...a);
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-grove-'));
let app = await launch({ dataDir, port: 9357 });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Grove', 'nav[aria-label="Sections"] button'); await sleep(800);
await app.click('[data-action=new-connection]'); await app.click('#conn-name'); await app.paste('Half-typed connection');
await app.clickText('Academy'); await sleep(800);
log('(a) after Academy click:', await app.eval(`JSON.stringify({ hash: location.hash, dialog: document.querySelector('dialog[open]')?.innerText.slice(0, 300) ?? null })`));
await app.shot('s16-guard');
// keep editing
if (await app.eval(`!!document.querySelector('dialog[open]')`)) { await app.key('Escape'); await sleep(400); }
log('form value kept:', await app.eval(`document.querySelector('#conn-name')?.value`));
app.win32('close'); await sleep(2500);
const alive = app.child.exitCode === null;
log('(b) after WM_CLOSE: process alive =', alive);
if (alive) {
  // A native message box may be shown by the main process.
  const t = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(repo, 'scripts/qa/tree.ps1'), String(app.child.pid)], { encoding: 'utf8' }).split('\n').filter((l) => /Button|Text/.test(l)).slice(0, 12).join('\n');
  log('native dialog content:\n' + t);
  log('in-app:', await app.eval(`document.querySelector('dialog[open]')?.innerText.slice(0, 300) ?? 'none'`).catch((e) => 'eval failed ' + e.message));
  app.kill();
}
await sleep(1000);
app = await launch({ dataDir, port: 9358 });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
log('after restart, connections:', await app.eval(`window.nocturne.invoke('connection:list').then(r => r.data.length)`), '| recovery dialog:', await app.eval(`document.querySelector('dialog[open]')?.innerText.slice(0, 200) ?? 'none'`));
await app.quit();
