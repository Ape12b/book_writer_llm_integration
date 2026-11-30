// QA session 15: import failures through the real native Open dialog: damaged/encrypted/fake PDFs (repo fixtures), a renamed text
// file, an EPUB with a path-traversal entry and script, an empty file; then a REAL storage failure (write denied on the managed
// originals folder of a throw-away profile with icacls, restored afterwards).
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { mkdtempSync, writeFileSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { launch, sleep, repo } from './lib.mjs';
const log = (...a) => console.log(...a);
const work = mkdtempSync(join(tmpdir(), 'nocturne-qa-bad-'));
const fx = join(repo, 'tests', 'fixtures', 'pdf');
for (const f of ['truncated.pdf', 'encrypted-marker.pdf', 'not-a-pdf.pdf']) copyFileSync(join(fx, f), join(work, f));
writeFileSync(join(work, 'notes.docx'), 'This is plain text pretending to be a Word file.');
writeFileSync(join(work, 'empty.epub'), '');
writeFileSync(join(work, 'readme.txt'), 'plain text');
// A small hostile EPUB built by hand: traversal entry, script, remote image.
{
  const { execFileSync: ex } = await import('node:child_process');
  const py = `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr(zipfile.ZipInfo('mimetype'),'application/epub+zip')\nz.writestr('META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')\nz.writestr('OEBPS/c.opf','<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">x-qa-hostile</dc:identifier><dc:title>Hostile QA book</dc:title><dc:language>en</dc:language></metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>')\nz.writestr('OEBPS/nav.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li></ol></nav></body></html>')\nz.writestr('OEBPS/a.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>A</title><script>window.parent.__pwned=1;</script></head><body><h1>Hostile chapter</h1><p onclick="alert(1)">Text.</p><img src="https://example.invalid/beacon.png"/><a href="javascript:alert(1)">link</a></body></html>')\nz.writestr('../../escape.txt','escaped')\nz.close()`;
  writeFileSync(join(work, 'mk.py'), py);
  ex(join(tmpdir(), 'nqa-tools', 'venv', 'Scripts', 'python.exe'), [join(work, 'mk.py'), join(work, 'hostile.epub')]);
}
const dataDir = mkdtempSync(join(tmpdir(), 'nocturne-qa-imp-'));
const app = await launch({ dataDir, port: 9355 });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(1000);
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(800);
const files = ['truncated.pdf', 'encrypted-marker.pdf', 'not-a-pdf.pdf', 'notes.docx', 'empty.epub', 'readme.txt', 'hostile.epub'];
await app.clickText('Import books'); log(app.dialog('Import', files.map((f) => `"${join(work, f)}"`).join(' ')));
await sleep(8000);
log(await app.eval(`[...document.querySelectorAll('.import-list li, [data-testid=import-job], .imports li, .import-job')].map(l => l.innerText.replace(/\\n+/g, ' | ')).join('\\n') || document.body.innerText.split('Imports')[1]?.slice(0, 2500)`));
log('catalog:', await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => (e.title ?? e.item?.title) + ' [' + (e.format ?? e.item?.format) + ']').join(', '))`));
await app.shot('s15-import-failures');
// Open the hostile EPUB if it was accepted
const hostile = await app.eval(`window.nocturne.invoke('library:list').then(r => { const e = r.data.find(e => (e.title ?? e.item?.title) === 'Hostile QA book'); return e ? (e.id ?? e.item.id) : null; })`);
if (hostile) {
  await app.eval(`location.hash = '#/library/read/${hostile}'`); await sleep(3000);
  log('hostile open:', await app.eval(`JSON.stringify({ pwned: window.__pwned ?? null, frames: [...document.querySelectorAll('iframe')].map(f => ({ sandbox: f.getAttribute('sandbox'), srcdocHasScript: (f.srcdoc || '').includes('<script'), hasOnclick: (f.srcdoc || '').includes('onclick'), remoteImg: (f.srcdoc || '').includes('example.invalid') })), notice: document.querySelector('[data-testid=reader-notices]')?.innerText.slice(0, 300) })`));
  log('escape file outside data dir exists:', existsSync(join(dataDir, '..', 'escape.txt')), existsSync(join(tmpdir(), 'escape.txt')));
  log('renderer requests to example.invalid:', JSON.stringify(app.requests.filter((r) => r.url.includes('example.invalid'))));
  await app.shot('s15-hostile');
  await app.clickText('Back to Library').catch(() => undefined); await sleep(800);
}
// Real storage failure
const orig = join(dataDir, 'originals');
log('originals exists:', existsSync(orig));
const deny = () => execFileSync('icacls', [orig, '/deny', `${process.env.USERNAME}:(OI)(CI)(W,AD,WD)`], { encoding: 'utf8' });
const restore = () => execFileSync('icacls', [orig, '/remove:d', process.env.USERNAME], { encoding: 'utf8' });
try {
  log(deny().trim().split('\n').pop());
  const good = join(tmpdir(), 'nqa-tools', 'files', 'qa-marrow-island-kitchen.epub');
  await app.clickText('Import books'); log(app.dialog('Import', `"${good}"`)); await sleep(5000);
  log('storage failure UI:', await app.eval(`document.body.innerText.split('Imports')[1]?.slice(0, 1200)`));
  log('catalog after:', await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => e.title ?? e.item?.title).join(', '))`));
  await app.shot('s15-storage-failure');
} finally { log(restore().trim().split('\n').pop()); }
// Retry after restoring
const retry = await app.eval(`!![...document.querySelectorAll('button')].find(b => /^Try again|^Retry/.test(b.textContent.trim()))`);
if (retry) { await app.clickText(await app.eval(`[...document.querySelectorAll('button')].find(b => /^Try again|^Retry/.test(b.textContent.trim())).textContent.trim()`)); await sleep(4000); }
log('after retry:', await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => e.title ?? e.item?.title).join(', '))`), '| originals now:', readdirSync(orig).length);
log('errors', JSON.stringify(app.consoleErrors));
await app.quit();
