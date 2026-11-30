// QA session 10: live cited answers asked from the EPUB and the PDF reader; open each citation; use the way back.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const dataDir = join(tmpdir(), 'nqa-main');
const log = (...a) => console.log(...a);
const app = await launch({ dataDir, netlog: join(dataDir, 'net.jsonl') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
await app.clickText('Library', 'nav[aria-label="Sections"] button'); await sleep(800);
await app.clickText('Back to Library').catch(() => undefined); await sleep(800);
const books = await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => ({ id: e.id ?? e.item?.id, title: e.title ?? e.item?.title })))`);
const where = () => app.eval(`JSON.stringify({ hash: location.hash, frameText: (() => { try { const f = document.querySelector('iframe'); return f?.contentDocument?.body?.innerText.slice(0, 80) ?? null; } catch { return 'cross-origin frame'; } })(), progress: document.querySelector('.reader-status, .reader-foot, [data-testid=reader-progress]')?.innerText.slice(0, 120), flash: !!document.querySelector('.cited-flash'), back: [...document.querySelectorAll('button')].filter(b => /Back to|Back$/.test(b.textContent.trim())).map(b => b.textContent.trim()) })`);
for (const [needle, q] of [['Marrow', 'How long should quince leather dry in the oven?'], ['Greyfell', 'What did the team recommend doing about the overhang?']]) {
  const b = books.find((x) => x.title.includes(needle));
  await app.eval(`location.hash = '#/library/read/${b.id}'`); await sleep(2500);
  await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
  await app.waitFor(`!!document.querySelector('[data-testid=assistant-input]')`);
  await app.eval(`(() => { const e = document.querySelector('select[id^=asst-select]'); const o = [...e.options].find(o => o.textContent.includes('Library helper')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, o.value); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(400);
  log(needle, 'start:', await where());
  await app.click('textarea[data-testid=assistant-input]'); await app.paste(q); await app.key('Enter', { ctrl: true });
  await app.waitFor(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m && ['complete','incomplete','failed','no_sources','cancelled'].includes(m.dataset.status); })()`, 90000, 'answer');
  log(needle, 'answer:', await app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m.dataset.status + ' | ' + (m.querySelector('.safe-text')?.innerText ?? '') + ' | cites: ' + [...m.querySelectorAll('.assistant-cites li')].map(l => l.innerText.split('\\n')[0]).join(' ; '); })()`));
  const has = await app.eval(`!![...document.querySelectorAll('.msg-assistant')].pop().querySelector('[data-action=open-passage]')`);
  if (has) {
    await app.eval(`[...document.querySelectorAll('.msg-assistant')].pop().querySelector('[data-action=open-passage]').setAttribute('data-qa-open','1')`);
    await app.click('[data-qa-open]'); await sleep(2500);
    log(needle, 'after open:', await where());
    await app.shot('s10-cite-' + needle);
    const backBtn = await app.eval(`(() => { const b = [...document.querySelectorAll('button')].find(b => /^← Back to|^Back to (where|the)/.test(b.textContent.trim())); if (!b) return null; b.setAttribute('data-qa-back','1'); return b.textContent.trim(); })()`);
    log(needle, 'back button:', backBtn);
    if (backBtn) { await app.click('[data-qa-back]'); await sleep(1500); log(needle, 'after back:', await where()); }
  }
}
log('errors', JSON.stringify(app.consoleErrors));
await app.quit();

