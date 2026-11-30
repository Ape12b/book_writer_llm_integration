// QA session 11: export the manuscript as DOCX and EPUB through the REAL native Save dialog; files are validated by other tools afterwards.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdirSync, existsSync, rmSync } from 'node:fs';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const outDir = join(tmpdir(), 'nqa-tools', 'exports'); mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(...a);
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Writing Hall', 'nav[aria-label="Sections"] button'); await sleep(1500);
const chapters = await app.eval(`[...document.querySelectorAll('.outline li, [data-testid=outline] li')].length`);
if (chapters < 2) {
  // Second chapter with a heading, italic and a list, so structure can be checked.
  await app.clickText('Add chapter'); await sleep(1200);
  await app.click('.ProseMirror');
  await app.type('The tide clock'); await app.key('Enter');
  await app.key('i', { ctrl: true }); await app.type('Below the archive'); await app.key('i', { ctrl: true }); await app.type(' a clock counted the tides.'); await app.key('Enter');
  await app.type('- first bell'); await app.key('Enter'); await app.type('second bell'); await sleep(1500);
}
log('outline:', await app.eval(`[...document.querySelectorAll('.outline li, [data-testid=outline] li')].map(l => l.innerText.split('\\n')[0]).join(' | ')`));
for (const [fmt, label, title] of [['docx', 'Export as Word (DOCX)', 'Word'], ['epub', 'Export as EPUB', 'EPUB']]) {
  const target = join(outDir, `saltmarsh.${fmt}`); if (existsSync(target)) rmSync(target);
  await app.clickText(label); await sleep(800);
  log(fmt, 'dialog:', app.dialog(title, target));
  await sleep(4000);
  log(fmt, 'file exists:', existsSync(target), '| UI:', await app.eval(`(document.querySelector('[data-testid=export-status], .export-status')?.innerText ?? document.body.innerText.match(/[^\\n]*(xport|saved to)[^\\n]*/gi)?.slice(0, 4).join(' / ') ?? '').slice(0, 300)`));
}
await app.clickText('Export as EPUB'); await sleep(800); log('cancel:', app.dialog('EPUB', '', 'cancel')); await sleep(800);
log('after cancel UI:', await app.eval(`document.body.innerText.match(/[^\\n]*(xport|cancel)[^\\n]*/gi)?.slice(0, 6).join(' / ')`));
await app.shot('s11-export');
await app.quit();
