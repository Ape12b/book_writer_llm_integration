// QA session 13: animation observed over time from real screenshots; reduced motion; repeated Academy visits (loop count).
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, writeFileSync } from 'node:fs';
import { launch, sleep, shotDir } from './lib.mjs';
const log = (...a) => console.log(...a);
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-anim-'));
const app = await launch({ dataDir });
await app.waitFor(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready'`, 20000, 'scene ready');
// Count animation callbacks without changing behaviour.
await app.eval(`(() => { const raf = window.requestAnimationFrame.bind(window); window.__raf = 0; window.requestAnimationFrame = (cb) => raf((t) => { window.__raf++; cb(t); }); })()`);
// Region diff: grab frames as PNG via CDP and compare inside the page with canvas (same-origin data URLs).
async function frames(tag, n, gap) {
  const out = [];
  for (let i = 0; i < n; i++) { const { data } = await app.send('Page.captureScreenshot', { format: 'png' }); out.push(data); if (i === 0 || i === n - 1) writeFileSync(join(shotDir, `s13-${tag}-${i}.png`), Buffer.from(data, 'base64')); await sleep(gap); }
  return out;
}
async function diff(a, b) {
  return app.eval(`(async () => {
    const load = (d) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + d; });
    const [A, B] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
    const c = document.createElement('canvas'); c.width = A.width; c.height = A.height; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(A, 0, 0); const da = x.getImageData(0, 0, c.width, c.height).data; x.drawImage(B, 0, 0); const db = x.getImageData(0, 0, c.width, c.height).data;
    const st = document.querySelector('.stage').getBoundingClientRect(); const k = A.width / innerWidth;
    const R = { sky: [0, 0, 1, 0.35], water: [0.25, 0.75, 0.75, 1], owl: [0.5, 0.35, 0.7, 0.6], cat: [0.15, 0.7, 0.35, 0.9] };
    const res = {};
    for (const [n, [x0, y0, x1, y1]] of Object.entries(R)) {
      let ch = 0, tot = 0;
      for (let y = Math.round((st.y + st.height * y0) * k); y < (st.y + st.height * y1) * k; y += 3) for (let xx = Math.round((st.x + st.width * x0) * k); xx < (st.x + st.width * x1) * k; xx += 3) {
        const i = (y * c.width + xx) * 4; tot++; if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 24) ch++;
      }
      res[n] = +(100 * ch / tot).toFixed(2);
    }
    return res;
  })()`);
}
const r0 = await app.eval('window.__raf'); await sleep(1000); const r1 = await app.eval('window.__raf');
log('rAF callbacks per second while the scene runs:', r1 - r0);
const f = await frames('running', 6, 1000);
for (let i = 1; i < f.length; i++) log(`running frame 0 -> ${i}s changed %:`, JSON.stringify(await diff(f[0], f[i])));
// Reduced motion through Preferences (real UI).
await app.clickText('Preferences'); await sleep(500);
log('prefs dialog:', await app.ui());
await app.eval(`(() => { const s = [...document.querySelectorAll('dialog[open] select')].find(s => /motion/i.test(s.id + s.name + (s.closest('label,div')?.textContent ?? ''))); if (!s) return 'no motion select'; const o = [...s.options].find(o => /on|reduce/i.test(o.value + o.textContent) && !/system|off/i.test(o.value)); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })); return 'set ' + o.value; })()`).then(log);
await sleep(300); await app.key('Escape'); await sleep(800);
log('status bar:', await app.eval(`document.querySelector('.statusbar').innerText`));
const q0 = await app.eval('window.__raf'); await sleep(1000); const q1 = await app.eval('window.__raf');
log('rAF callbacks per second with reduced motion:', q1 - q0);
const g = await frames('reduced', 4, 1000);
for (let i = 1; i < g.length; i++) log(`reduced frame 0 -> ${i}s changed %:`, JSON.stringify(await diff(g[0], g[i])));
// Hover glow under reduced motion: should be instant
// Back to normal motion and repeated visits.
await app.clickText('Preferences'); await sleep(400);
await app.eval(`(() => { const s = [...document.querySelectorAll('dialog[open] select')].find(s => /motion/i.test(s.id + s.name + (s.closest('label,div')?.textContent ?? ''))); const o = [...s.options].find(o => /off/i.test(o.value)); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await app.key('Escape'); await sleep(800);
for (let i = 0; i < 10; i++) { await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(250); await app.clickText('Academy'); await sleep(350); }
await sleep(1500);
const v0 = await app.eval('window.__raf'); await sleep(1000); const v1 = await app.eval('window.__raf');
log('rAF callbacks per second after 10 round trips:', v1 - v0, '| canvases/sprites in DOM:', await app.eval(`document.querySelectorAll('.stage canvas, .stage .layer > *').length`));
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(1500);
const w0 = await app.eval('window.__raf'); await sleep(1000); const w1 = await app.eval('window.__raf');
log('rAF callbacks per second while in the Library (scene unmounted):', w1 - w0);
await app.quit();
