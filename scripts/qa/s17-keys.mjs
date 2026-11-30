// QA session 17: keyboard-only use. Tab order and visible focus in the reader and the Writing Hall; full screen + focus mode and
// Escape order (A09); arrow keys turn pages only when the reader surface has focus; Academy reachable in focus mode.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const log = (...a) => console.log(...a);
const app = await launch({ dataDir: join(tmpdir(), 'nqa-main') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
const focusInfo = () => app.eval(`(() => { const a = document.activeElement; if (!a || a === document.body) return 'BODY'; const cs = getComputedStyle(a); const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none'; return (a.getAttribute('aria-label') || a.textContent || a.id || a.tagName).trim().slice(0, 28) + (ring ? '' : ' [NO RING]'); })()`);
async function tabs(n) { const out = []; for (let i = 0; i < n; i++) { await app.key('Tab'); await sleep(60); out.push(await focusInfo()); } return out; }
// Reader (PDF), keyboard only from the heading
const books = await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => ({ id: e.id ?? e.item?.id, title: e.title ?? e.item?.title })))`);
const pdf = books.find((b) => b.title.includes('Greyfell'));
await app.eval(`location.hash = '#/library/read/${pdf.id}'`); await sleep(2500);
await app.eval(`document.getElementById('workspace-heading').focus()`);
log('reader tab order:', JSON.stringify(await tabs(28)));
// Arrow keys: in the page box (input) must NOT turn the page; on the surface they do
const page = () => app.eval(`document.querySelector('[data-testid=reader-progress], .reader-status')?.innerText.match(/Page (\\d+)/)?.[1] ?? document.body.innerText.match(/Page (\\d+) of/)?.[1]`);
await app.eval(`(document.querySelector('input[aria-label*=age], #pdf-page-input, .pdf-pagebox input') ?? document.querySelector('input[inputmode=numeric]'))?.focus()`);
const p0 = await page(); await app.key('ArrowRight'); await sleep(400); const p1 = await page();
await app.eval(`(document.querySelector('[data-testid=pdf-scroller], .pdf-scroller'))?.focus()`);
await app.key('ArrowRight'); await sleep(600); const p2 = await page();
log('arrow in page box:', p0, '->', p1, '| arrow on surface:', p1, '->', p2);
// Full screen, then focus mode, then Escape twice
const winState = async () => { const b = JSON.parse(app.win32('bounds')); return `${b.w}x${b.h}`; };
log('window before:', await winState());
await app.clickText('Full screen'); await sleep(1200);
log('after Full screen:', await winState(), 'doc.fullscreen=', await app.eval('!!document.fullscreenElement'));
await app.clickText('Focus mode'); await sleep(800);
log('focus mode on; Academy reachable?', await app.eval(`JSON.stringify({ academyVisible: (() => { const b = document.querySelector('.academy-button'); const r = b?.getBoundingClientRect(); return !!r && r.width > 0; })(), exitButtons: [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0 && /Exit|Show controls|Leave focus/i.test(b.textContent)).map(b => b.textContent.trim()) })`));
await app.shot('s17-focus-fullscreen');
await app.key('Escape'); await sleep(800);
log('after Escape 1:', await winState(), 'focus mode still?', await app.eval(`!!document.querySelector('[data-focus=true]')`));
await app.key('Escape'); await sleep(1200);
log('after Escape 2:', await winState(), 'focus mode still?', await app.eval(`!!document.querySelector('[data-focus=true]')`), 'hash', await app.eval('location.hash'));
// Writing Hall tab order
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
await app.eval(`document.getElementById('workspace-heading').focus()`);
log('writing tab order:', JSON.stringify(await tabs(30)));
await app.quit();
