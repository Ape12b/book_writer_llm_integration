// QA session 9: Undo of the accepted live suggestion, then a live stale suggestion (edit the paragraph before accepting).
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const log = (...a) => console.log(...a);
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
const doc = () => app.eval(`document.querySelector('.ProseMirror').innerText`);
const visibleUndo = await app.eval(`!!document.querySelector('[data-action=proposal-undo]')`);
log('Undo button visible without expanding:', visibleUndo);
if (!visibleUndo) { await app.clickText('Show earlier suggestions'); await sleep(400); }
await app.click('[data-action=proposal-undo]'); await sleep(1500);
log('after Undo doc:', JSON.stringify(await doc()));
log('notice:', await app.eval(`document.querySelector('[data-testid=proposal-notice]')?.innerText`));
// Stale: new suggestion on paragraph 2, then edit paragraph 2 by typing, then try to accept.
await app.eval(`(() => { const e = document.querySelector('select[id^=asst-select]'); const o = [...e.options].find(o => o.textContent.includes('Library helper')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const r = await app.eval(`(() => { const p = document.querySelectorAll('.ProseMirror p')[1]; p.scrollIntoView({block:'center'}); const b = p.getBoundingClientRect(); return { x: b.x + 40, y: b.y + b.height / 2, x2: b.right - 4 }; })()`);
for (const n of [1, 2, 3]) { await app.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: n }); await app.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', buttons: 0, clickCount: n }); }
await sleep(300);
await app.clickText('Suggest a rewrite');
await app.click('textarea[data-testid=assistant-input]'); await app.paste('Shorter, please.');
await app.key('Enter', { ctrl: true });
await app.waitFor(`!!document.querySelector('[data-proposal-state=pending]')`, 90000, 'pending proposal');
log('pending proposal text:', await app.eval(`document.querySelector('[data-proposal-state=pending] .diff-new').innerText`));
// the writer keeps typing in that paragraph
await app.clickAt(r.x2, r.y); await app.key('End'); await app.type(' The rain began.');
await sleep(2500);
log('doc now:', JSON.stringify(await doc()));
const st = await app.eval(`(() => { const li = [...document.querySelectorAll('[data-proposal]')][0]; return li ? li.dataset.proposalState + ' | accept disabled=' + li.querySelector('[data-action=proposal-accept]')?.disabled + ' | ' + (li.querySelector('[data-testid=proposal-stale]')?.innerText ?? '') : 'none'; })()`);
log('proposal after edit:', st);
const can = await app.eval(`!!document.querySelector('[data-action=proposal-accept]:not([disabled])')`);
if (can) { await app.click('[data-action=proposal-accept]:not([disabled])'); await sleep(1500); log('accept clicked; error:', await app.eval(`document.querySelector('[data-testid=proposal-error]')?.innerText`), 'state:', await app.eval(`[...document.querySelectorAll('[data-proposal]')].map(l=>l.dataset.proposalState).join(',')`)); }
log('doc final:', JSON.stringify(await doc()));
await app.shot('s09-stale');
await app.quit();
