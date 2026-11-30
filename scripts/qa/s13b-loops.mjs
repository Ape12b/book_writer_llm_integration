// QA session 13b: is there an extra animation loop after repeated Academy visits? Counts rAF callbacks per second and which
// callback sources are registered (by function source prefix), over several seconds.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync } from 'node:fs';
import { launch, sleep } from './lib.mjs';
const log = (...a) => console.log(...a);
const app = await launch({ dataDir: mkdtempSync(join(tmpdir(), 'nocturne-qa-anim-')) });
await app.waitFor(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready'`, 20000, 'scene ready');
await app.eval(`(() => { const raf = window.requestAnimationFrame.bind(window); window.__raf = 0; window.__src = {}; window.requestAnimationFrame = (cb) => { const k = String(cb).slice(0, 60); window.__src[k] = (window.__src[k] ?? 0) + 1; return raf((t) => { window.__raf++; cb(t); }); }; })()`);
const rate = async (label) => { const per = []; for (let i = 0; i < 4; i++) { await app.eval('window.__src = {}'); const a = await app.eval('window.__raf'); await sleep(1000); per.push((await app.eval('window.__raf')) - a); } log(label, JSON.stringify(per), JSON.stringify(await app.eval('window.__src'))); };
await rate('fresh:');
for (let i = 0; i < 10; i++) { await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(250); await app.clickText('Academy'); await sleep(350); }
await rate('after 10 trips (mouse left on Academy button):');
await app.moveTo(5, 300); await sleep(500);
await rate('after moving the mouse off:');
await app.quit();
