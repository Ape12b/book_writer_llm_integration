// QA session 6: real typing in the Writing Hall, leave immediately, hard restart, recovery.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const log = (...a) => console.log(...a);
async function boot() {
  const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
  await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
  return app;
}
const status = (app) => app.eval(`document.querySelector('.topbar [role=status], .topbar .save-status, .topbar [data-save]')?.innerText ?? document.querySelector('.topbar').innerText.replace(/\\n/g,' | ')`);
let app = await boot();
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1200);
await app.click('.ProseMirror');
const text1 = 'The ferry left Quillmere Landing at dusk.';
await app.type(text1); await app.key('Enter');
await app.type('Mara counted three copper wrens on the rail, and none of them sang.');
log('status while typing:', await status(app));
await app.key('a', { ctrl: true }); // select all then check Bold works via keyboard
await app.key('b', { ctrl: true }); await app.key('ArrowRight');
// leave IMMEDIATELY (before the debounce) by pressing Academy
await app.clickText('Academy'); await sleep(300);
log('status right after leaving:', await status(app));
await sleep(1500);
await app.shot('s06-after-leave');
// back into the room: content must be there
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1200);
log('reopen text:', JSON.stringify(await app.eval(`document.querySelector('.ProseMirror').innerText`)));
// add another paragraph and kill the window via real WM_CLOSE shortly after typing (flush-on-close path)
await app.click('.ProseMirror'); await app.key('End', { ctrl: true });
await app.key('Enter'); await app.type('The lamp on the north jetty went out at ten.');
await sleep(150);
log('status before close:', await status(app));
await app.quit();
app = await boot();
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
log('after restart text:', JSON.stringify(await app.eval(`document.querySelector('.ProseMirror').innerText`)));
log('recovery dialog open:', await app.eval(`!!document.querySelector('dialog[open]')`), 'status:', await status(app));
await app.shot('s06-after-restart');
await app.quit();
