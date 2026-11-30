// QA session 12: display scale factors (forced 1, 1.25, 1.5 = this machine's native, 2) and window sizes; hotspot hit-testing with
// real mouse events at points inside each building's art, role card inside the viewport, screenshots for visual review.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const POINTS = { library: [0.15, 0.55], writing: [0.48, 0.58], tower: [0.84, 0.3], grove: [0.83, 0.76] };
const results = [];
for (const scale of ['1', '1.25', '1.5', '2']) {
  const app = await launch({ dataDir, scale, port: 9340 + Math.round(+scale * 4) });
  await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1500);
  for (const [w, h] of [[1440, 900], [960, 600], ['max', 'max']]) {
    if (w === 'max') app.win32('maximize'); else await app.setViewport(Math.round(w * +scale), Math.round(h * +scale));
    await sleep(1200);
    const vp = await app.eval(`({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })`);
    const st = await app.rect('.stage');
    const r = { scale, win: `${w}x${h}`, vp, stage: { w: Math.round(st.w), h: Math.round(st.h), ratio: +(st.w / st.h).toFixed(3) }, rooms: {} };
    for (const [id, [nx, ny]] of Object.entries(POINTS)) {
      const x = st.x + st.w * nx, y = st.y + st.h * ny;
      await app.moveTo(x, y); await sleep(350);
      const s = await app.eval(`(() => { const el = document.elementFromPoint(${x}, ${y}); const c = document.querySelector('.role-card'); const cr = c?.getBoundingClientRect(); return { hit: el?.dataset?.destination ?? el?.className, glow: [...document.querySelectorAll('.glow.active')].map(g => g.dataset.room).join(','), cardInView: !!cr && cr.left >= 0 && cr.top >= 0 && cr.right <= innerWidth + 1 && cr.bottom <= innerHeight + 1, cardFont: c ? getComputedStyle(c.querySelector('span')).fontSize : null }; })()`);
      r.rooms[id] = s;
    }
    await app.moveTo(st.x + st.w * 0.83, st.y + st.h * 0.76); await sleep(300);
    await app.shot(`s12-academy-x${scale}-${w}x${h}`);
    results.push(r);
    if (w === 'max') app.win32('restore');
  }
  // one workspace at 960x600 (minimum window) to check collapse/legibility
  await app.setViewport(Math.round(960 * +scale), Math.round(600 * +scale)); await sleep(800);
  await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
  results.push({ scale, win: '960x600 writing', overflowX: await app.eval(`document.documentElement.scrollWidth > innerWidth + 1`), editorW: Math.round((await app.rect('.ProseMirror'))?.w ?? 0), bodyFont: await app.eval(`getComputedStyle(document.querySelector('.ProseMirror')).fontSize`) });
  await app.shot(`s12-writing-x${scale}-960x600`);
  await app.quit();
}
for (const r of results) console.log(JSON.stringify(r));
