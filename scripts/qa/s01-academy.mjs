// QA session 1: launch the real app on an empty data dir with NO providers; Academy hover, keyboard, text navigation, return, network.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, readJsonl, sleep } from './lib.mjs';
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-'));
const netlog = join(dataDir, 'net.jsonl');
console.log('dataDir', dataDir);
const app = await launch({ dataDir, netlog });
const out = {};
await app.waitFor(`!!document.querySelector('.stage')`);
await sleep(2500);
out.title = await app.eval('document.title');
out.bounds = await app.windowBounds();
await app.shot('s01-academy-initial');
out.status = await app.eval(`document.querySelector('.statusbar')?.textContent`);
// hover each building via real mouse at the polygon probe points
const stage = await app.rect('.stage');
out.stage = stage;
const POINTS = { library: [0.15, 0.55], writing: [0.48, 0.58], tower: [0.84, 0.3], grove: [0.83, 0.76] };
out.hover = {};
for (const [id, [nx, ny]] of Object.entries(POINTS)) {
  await app.moveTo(stage.x + stage.w * nx, stage.y + stage.h * ny);
  await sleep(450);
  out.hover[id] = await app.eval(`({ glows: [...document.querySelectorAll('.glow.active')].map(g => g.dataset.room), card: document.querySelector('.role-card')?.textContent, url: location.hash })`);
  await app.shot('s01-hover-' + id);
}
await app.moveTo(5, 5); await sleep(400);
out.afterLeave = await app.eval(`({ glows: [...document.querySelectorAll('.glow.active')].length, card: !!document.querySelector('.role-card'), url: location.hash })`);
// keyboard
await app.eval(`document.getElementById('academy-heading').focus()`);
out.tabs = [];
for (let i = 0; i < 14; i++) { await app.key('Tab'); await sleep(120); out.tabs.push(await app.active()); }
await app.shot('s01-tab-state');
// activate library via keyboard: focus hotspot and press Enter
await app.eval(`document.querySelector('.hotspot[data-destination="library"]').focus()`);
await sleep(300);
out.focusGlow = await app.eval(`({ glows: [...document.querySelectorAll('.glow.active')].map(g => g.dataset.room), card: document.querySelector('.role-card')?.textContent, hash: location.hash })`);
await app.key('Enter'); await sleep(900);
out.afterEnter = { hash: await app.eval('location.hash'), active: await app.active() };
await app.shot('s01-library-empty');
// Academy return
await app.clickText('Academy'); await sleep(900);
out.afterReturn = { hash: await app.eval('location.hash'), active: await app.active() };
// text navigation to each section
out.text = {};
for (const name of ['Library', 'Writing Hall', 'Astronomy Tower', 'Grove']) {
  await app.clickText(name, 'nav[aria-label="Sections"] button'); await sleep(700);
  out.text[name] = { hash: await app.eval('location.hash'), heading: await app.eval(`document.getElementById('workspace-heading')?.textContent ?? document.querySelector('h1')?.textContent`), focus: await app.active(), picker: await app.eval(`!!document.querySelector('dialog[open]')`) };
  await app.shot('s01-text-' + name.replace(/\s/g, ''));
  if (out.text[name].picker) { await app.key('Escape'); await sleep(500); out.text[name].afterEscape = await app.eval('location.hash'); }
  await app.clickText('Academy'); await sleep(600);
}
out.requestsRenderer = app.requests.map((r) => r.url).filter((u) => !u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:'));
out.consoleErrors = app.consoleErrors;
await app.quit();
out.netlog = readJsonl(netlog);
console.log(JSON.stringify(out, null, 1));

