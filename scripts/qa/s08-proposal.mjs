// QA session 8: act on the pending live proposal: Edit first -> Accept -> Ctrl+Z (editor) -> Undo button; then stale handling.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const log = (...a) => console.log(...a);
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
const doc = () => app.eval(`document.querySelector('.ProseMirror').innerText`);
const panel = () => app.eval(`(document.querySelector('.proposal-panel, [data-testid=proposals]') ?? [...document.querySelectorAll('section,aside,div')].find(e => e.innerText?.startsWith('Suggestions for this scene')))?.innerText.slice(0, 900)`);
log('pending after restart:', await panel());
await app.clickText('Edit first'); await sleep(600);
log(await app.ui());
const ta = await app.eval(`(() => { const t = [...document.querySelectorAll('textarea')].find(t => t.value.includes('Mara')); if (!t) return null; t.id = t.id || 'qa-edit'; return '#' + CSS.escape(t.id); })()`);
log('edit box:', ta);
if (ta) { await app.click(ta); await app.key('a', { ctrl: true }); await app.paste('Mara counted three copper wrens on the rail; not one of them sang.'); }
await app.shot('s08-edit');
await app.clickText('Accept'); await sleep(1500);
log('after accept doc:', JSON.stringify(await doc()));
log('panel:', await panel());
await app.shot('s08-accepted');
// Ctrl+Z inside the editor
await app.click('.ProseMirror'); await app.key('z', { ctrl: true }); await sleep(800);
log('after Ctrl+Z doc:', JSON.stringify(await doc()));
log(await app.ui());
await app.quit();
