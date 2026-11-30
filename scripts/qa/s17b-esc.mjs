// QA session 17b: Escape order with a Windows-level Escape (WM_KEYDOWN posted to the app's own render window, not SendKeys):
// full screen + focus mode -> Esc -> Esc; then focus mode only -> Esc; then Paged mode arrow keys on the page surface.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const log = (...a) => console.log(...a);
const app = await launch({ dataDir: join(tmpdir(), 'nqa-main') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
const books = await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => ({ id: e.id ?? e.item?.id, title: e.title ?? e.item?.title })))`);
await app.eval(`location.hash = '#/library/read/${books.find((b) => b.title.includes('Greyfell')).id}'`); await sleep(2500);
const st = async () => `win ${JSON.parse(app.win32('bounds')).w} fs=${await app.eval('!!document.fullscreenElement')} focus=${await app.eval(`!!document.querySelector('[data-focus=true]')`)} hash=${(await app.eval('location.hash')).slice(0, 16)}`;
await app.clickText('Full screen'); await sleep(1000); await app.clickText('Focus mode'); await sleep(800);
app.win32('foreground'); await sleep(300);
log('start:', await st());
app.win32('esc'); await sleep(1000); log('after OS Esc 1:', await st());
app.win32('esc'); await sleep(1000); log('after OS Esc 2:', await st());
app.win32('esc'); await sleep(1000); log('after OS Esc 3:', await st());
await app.clickText('Focus mode').catch(() => undefined); await sleep(600);
log('focus only:', await st());
await app.key('Escape'); await sleep(600); log('after CDP Esc:', await st());
await app.clickText('Pages'); await sleep(800);
await app.eval(`document.querySelector('[data-testid=pdf-scroller]').focus()`);
const pg = () => app.eval(`document.querySelector('[data-testid=pdf-scroller]').dataset.page`);
const a = await pg(); await app.key('ArrowRight'); await sleep(600); const b = await pg(); await app.key('ArrowLeft'); await sleep(600); const c = await pg();
log('paged arrows on surface:', a, '->', b, '->', c);
await app.eval(`document.getElementById('pdf-page-input').focus()`); await app.key('ArrowRight'); await sleep(500); log('arrow inside page box keeps page:', await pg());
await app.clickText('Scroll'); await sleep(500);
await app.quit();
