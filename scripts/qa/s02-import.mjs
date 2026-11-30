// QA session 2: import real EPUB/PDF/DOCX through the native Open dialog (driven by UI Automation), duplicates, cancel.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const files = join(tmpdir(), 'nqa-tools', 'files'), dataDir = join(tmpdir(), 'nqa-main');
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1500);
const log = (...a) => console.log(...a);
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(800);
// 1. cancel in the native dialog
await app.clickText('Import books'); log('cancel:', app.dialog('Import', '', 'cancel')); await sleep(800);
log('after cancel', await app.eval(`document.body.innerText.includes('Your Library is empty')`));
// 2. import three real files
await app.clickText('Import books');
log(app.dialog('Import', ['qa-eel-guild-handbook.docx', 'qa-marrow-island-kitchen.epub', 'qa-greyfell-lichen-notes.pdf'].map((f) => `"${join(files, f)}"`).join(' ')));
await app.waitFor(`document.body.innerText.includes('Eel-Keepers') && document.body.innerText.includes('Marrow Island')`, 30000, 'books appear').catch((e) => log('WAIT', e.message));
await sleep(1500);
log(await app.ui());
await app.shot('s02-library-3books');
// 3. duplicate import
await app.clickText('Import books'); log(app.dialog('Import', `"${join(files, 'qa-eel-guild-handbook.docx')}"`)); await sleep(2500);
log(await app.ui()); log(await app.eval(`document.body.innerText.slice(0,1500)`));
await app.shot('s02-duplicate');
await app.quit();
