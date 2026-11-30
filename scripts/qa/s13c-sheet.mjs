// QA session 13c: a 21-second contact sheet of real window screenshots (one per second) for visual review of the owl flight,
// landing, vanish/reappear, the cat and the water. Frames are scaled down and tiled 7 x 3 into one PNG.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, writeFileSync } from 'node:fs';
import { launch, sleep, shotDir } from './lib.mjs';
const app = await launch({ dataDir: mkdtempSync(join(tmpdir(), 'nocturne-qa-anim-')) });
await app.waitFor(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready'`, 20000, 'scene ready');
const st = await app.rect('.stage');
const frames = [];
for (let i = 0; i < 21; i++) {
  const { data } = await app.send('Page.captureScreenshot', { format: 'jpeg', quality: 70, clip: { x: st.x, y: st.y, width: st.w, height: st.h, scale: 0.3 } });
  frames.push(data); await sleep(1000);
}
const png = await app.eval(`(async () => {
  const fr = ${JSON.stringify(frames)};
  const imgs = await Promise.all(fr.map((d) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/jpeg;base64,' + d; })));
  const w = imgs[0].width, h = imgs[0].height, c = document.createElement('canvas'); c.width = w * 7; c.height = h * 3;
  const x = c.getContext('2d'); imgs.forEach((im, i) => { x.drawImage(im, (i % 7) * w, Math.floor(i / 7) * h); x.fillStyle = '#fff'; x.font = 'bold 16px sans-serif'; x.fillText(i + 's', (i % 7) * w + 6, Math.floor(i / 7) * h + 18); });
  return c.toDataURL('image/png').split(',')[1];
})()`);
writeFileSync(join(shotDir, 's13-contact-sheet.png'), Buffer.from(png, 'base64'));
console.log('ok');
await app.quit();
