// QA session 7: live rewrite proposal in the Writing Hall: select with the mouse, ask, review, then (per argv) accept/undo/stale.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const log = (...a) => console.log(...a);
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1200);
await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
await sleep(600);
await app.eval(`(() => { const e = document.querySelector('select[id^=asst-select]'); const o = [...e.options].find(o => o.textContent.includes('Library helper')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await sleep(500);
const doc = () => app.eval(`document.querySelector('.ProseMirror').innerText`);
log('doc before:', JSON.stringify(await doc()));
const r = await app.eval(`(() => { const p = document.querySelectorAll('.ProseMirror p')[1]; p.scrollIntoView({block:'center'}); const b = p.getBoundingClientRect(); return { x: b.x + 40, y: b.y + b.height / 2 }; })()`);
await app.moveTo(r.x, r.y);
for (const n of [1, 2, 3]) { await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: n }); await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', buttons: 0, clickCount: n }); }
await sleep(500);
log('selection:', JSON.stringify(await app.eval(`window.getSelection().toString()`)));
await app.clickText('Suggest a rewrite');
await app.click('textarea[data-testid=assistant-input]'); await app.paste('Make it slightly more atmospheric but keep every fact.');
await app.key('Enter', { ctrl: true });
await sleep(25000);
await app.shot('s07-proposal');
log(await app.ui());
log(await app.eval(`(document.querySelector('.assistant-col') ?? document.body).innerText.slice(-2500)`));
await app.quit();
