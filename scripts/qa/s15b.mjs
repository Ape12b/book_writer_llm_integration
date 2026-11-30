// QA session 15b: hostile EPUB (script, inline handler, remote image, javascript: link; no traversal) opened in the real reader;
// then a real storage failure on import (write denied on originals/ of a throw-away profile) and retry after restoring.
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, sleep } from './lib.mjs';
const log = (...a) => console.log(...a);
const work = mkdtempSync(join(tmpdir(), 'nocturne-qa-bad-'));
const py = `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(zipfile.ZipInfo('mimetype'),'application/epub+zip')\nz.writestr('META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')\nz.writestr('OEBPS/c.opf','<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">x-qa-hostile-2</dc:identifier><dc:title>Hostile QA book</dc:title><dc:language>en</dc:language></metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>')\nz.writestr('OEBPS/nav.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li></ol></nav></body></html>')\nz.writestr('OEBPS/a.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>A</title><script>try{window.parent.__pwned=1}catch(e){}; fetch("https://example.invalid/s")</script><link rel="stylesheet" href="https://example.invalid/s.css"/></head><body><h1>Hostile chapter</h1><p onclick="alert(1)">Text.</p><img src="https://example.invalid/beacon.png"/><a href="javascript:alert(1)">js link</a> <a href="https://example.invalid/page">web link</a></body></html>')\nz.close()`;
writeFileSync(join(work, 'mk.py'), py);
execFileSync(join(tmpdir(), 'nqa-tools', 'venv', 'Scripts', 'python.exe'), [join(work, 'mk.py'), join(work, 'hostile2.epub')]);
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-imp-'));
const app = await launch({ dataDir, port: 9356 });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1000);
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(800);
await app.clickText('Import books'); log(app.dialog('Import', `"${join(work, 'hostile2.epub')}"`)); await sleep(4000);
const id = await app.eval(`window.nocturne.invoke('library:list').then(r => { const e = r.data[0]; return e ? (e.id ?? e.item.id) : null; })`);
log('imported id', id);
await app.eval(`location.hash = '#/library/read/${id}'`); await sleep(3500);
log('hostile open:', await app.eval(`JSON.stringify({ pwned: window.__pwned ?? null, frames: [...document.querySelectorAll('iframe')].map(f => ({ sandbox: f.getAttribute('sandbox'), csp: (f.srcdoc.match(/Content-Security-Policy[^>]*/) || [''])[0].slice(0, 160), script: f.srcdoc.includes('<script'), onclick: f.srcdoc.includes('onclick'), remote: f.srcdoc.includes('example.invalid') })), notices: document.querySelector('[data-testid=reader-notices]')?.innerText.slice(0, 400) })`));
// click the javascript: link and the web link inside the frame with the real mouse
for (const txt of ['js link', 'web link']) {
  const r = await app.eval(`(() => { const f = document.querySelector('iframe'); const a = [...f.contentDocument.querySelectorAll('a')].find(a => a.textContent === ${JSON.stringify(txt)}); if (!a) return null; const fr = f.getBoundingClientRect(), b = a.getBoundingClientRect(); return { x: fr.x + b.x + b.width / 2, y: fr.y + b.y + b.height / 2, href: a.getAttribute('href') }; })()`);
  if (r) { await app.clickAt(r.x, r.y); await sleep(800); log('clicked', txt, 'href', r.href, '-> hash', await app.eval('location.hash')); } else log('no link', txt);
}
log('renderer requests to example.invalid:', JSON.stringify(app.requests.filter((r) => r.url.includes('example.invalid'))), 'errors', JSON.stringify(app.consoleErrors.slice(0, 5)));
await app.shot('s15-hostile');
await app.eval(`location.hash = '#/library'`); await sleep(1000);
const orig = join(dataDir, 'originals');
const deny = () => execFileSync('icacls', [orig, '/deny', `${process.env.USERNAME}:(OI)(CI)(W,AD,WD)`], { encoding: 'utf8' });
const restore = () => execFileSync('icacls', [orig, '/remove:d', process.env.USERNAME], { encoding: 'utf8' });
const lastJob = () => app.eval(`(() => { const j = [...document.querySelectorAll('.import-job')].pop(); return j ? j.dataset.state + ' | ' + j.innerText.replace(/\\n+/g, ' | ') : 'no job'; })()`);
try {
  deny();
  await app.clickText('Import books'); log(app.dialog('Import', `"${join(tmpdir(), 'nqa-tools', 'files', 'qa-marrow-island-kitchen.epub')}"`)); await sleep(5000);
  log('storage failure job:', await lastJob());
  log('catalog while denied:', await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.length)`));
  await app.shot('s15-storage-failure');
} finally { restore(); }
await app.eval(`[...document.querySelectorAll('.import-job')].pop().querySelector('[data-action=retry-import], button').setAttribute('data-qa-r', '1')`);
log('retry button:', await app.eval(`document.querySelector('[data-qa-r]').textContent`));
await app.click('[data-qa-r]'); await sleep(5000);
log('after retry job:', await lastJob(), '| catalog:', await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => e.title ?? e.item?.title).join(', '))`), '| originals entries:', readdirSync(orig).length);
await app.quit();
