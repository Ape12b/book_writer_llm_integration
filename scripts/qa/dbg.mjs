// Step runner for exploratory real-UI driving: node dbg.mjs step... (steps are key=value).
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = process.env.QA_DATA || join(tmpdir(), 'nqa-main');
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl'), port: +(process.env.QA_PORT || 9333), scale: process.env.QA_SCALE });
await app.waitFor(`!!document.querySelector('.stage, .workspace')`); await sleep(1200);
const run = async (s) => {
  const i = s.indexOf('='); const k = i < 0 ? s : s.slice(0, i); const v = i < 0 ? '' : s.slice(i + 1);
  if (k === 'nav') await app.clickText(v, 'nav[aria-label="Sections"] button');
  else if (k === 'click') await app.clickText(v);
  else if (k === 'csel') await app.click(v);
  else if (k === 'tab') await app.clickText(v, '[role=tab]');
  else if (k === 'ui') console.log(await app.ui());
  else if (k === 'shot') await app.shot(v);
  else if (k === 'eval') console.log(await app.eval(v));
  else if (k === 'sleep') await sleep(+v);
  else if (k === 'wait') await app.waitFor(v, 60000, v);
  else if (k === 'key') await app.key(v);
  else if (k === 'size') { const [w, h] = v.split('x').map(Number); await app.setViewport(w, h); }
  else if (k === 'win') app.win32(v);
  else if (k === 'fill') { const [sel, ...t] = v.split('|'); await app.click(sel); await app.key('a', { ctrl: true }); await app.paste(t.join('|')); }
  else if (k === 'select') { const [sel, want] = v.split('|'); console.log(await app.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const o = [...e.options].find(o => o.value === ${JSON.stringify(want)} || o.textContent.includes(${JSON.stringify(want)})); if (!o) return 'NO OPTION ' + [...e.options].map(o => o.textContent); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); return 'selected ' + o.textContent; })()`)); }
  else console.log('unknown step', s);
  await sleep(400);
};
for (const s of process.argv.slice(2)) { try { await run(s); } catch (e) { console.log('STEP FAILED', s, e.message); await app.shot('dbg-fail'); break; } }
console.log('errors:', JSON.stringify(app.consoleErrors));
await app.quit();

