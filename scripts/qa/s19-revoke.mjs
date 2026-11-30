// QA session 19 (live): Stop after text arrived, and revoking the book's approval in the Grove while a live answer streams.
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { launch, sleep } from './lib.mjs';
const log = (...a) => console.log(...a);
const app = await launch({ dataDir: join(tmpdir(), 'nqa-main') });
await app.waitFor(`!!document.querySelector('.stage')`); await sleep(800);
const books = await app.eval(`window.nocturne.invoke('library:list').then(r => r.data.map(e => ({ id: e.id ?? e.item?.id, title: e.title ?? e.item?.title })))`);
const eel = books.find((b) => b.title.includes('Eel'));
const openSidebar = async () => {
  await app.eval(`location.hash = '#/library/read/${eel.id}'`); await sleep(2000);
  await app.eval(`(()=>{ if(!document.querySelector('[data-testid=assistant-input]')) [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Assistant').click(); })()`);
  await app.waitFor(`!!document.querySelector('[data-testid=assistant-input]')`);
};
const last = () => app.eval(`(() => { const m = [...document.querySelectorAll('.msg-assistant')].pop(); return m ? { status: m.dataset.status, text: (m.querySelector('.safe-text')?.innerText ?? m.innerText).slice(0, 220), note: m.querySelector('[data-testid=assistant-note]')?.innerText ?? '' } : null; })()`);
const ask = async (q) => { await app.click('textarea[data-testid=assistant-input]'); await app.key('a', { ctrl: true }); await app.paste(q); await app.key('Enter', { ctrl: true }); };
const liveLen = () => app.eval(`document.querySelector('[data-testid=assistant-live-message] .safe-text')?.innerText.length ?? 0`);
await openSidebar();
// 1. Stop after visible text
await ask('Write a long, detailed explanation of every rule in the handbook, at least 400 words, citing passages.');
await app.waitFor(`(document.querySelector('[data-testid=assistant-live-message] .safe-text')?.innerText.length ?? 0) > 60`, 60000, 'streamed text');
const before = await liveLen();
await app.click('[data-action=assistant-stop]'); await sleep(1500);
log('stop: chars when Stop was pressed', before, '| stored:', JSON.stringify(await last()));
// 2. Revoke while streaming
await ask('Write a long, detailed explanation of every rule in the handbook, at least 400 words, citing passages.');
await app.waitFor(`(document.querySelector('[data-testid=assistant-live-message] .safe-text')?.innerText.length ?? 0) > 30`, 60000, 'streamed text 2');
log('streaming chars before revoke:', await liveLen());
await app.clickText('Grove', 'nav[aria-label="Sections"] button'); await sleep(500);
await app.clickText('Assistants', '[role=tab]'); await sleep(500);
await app.clickText('Library helper'); await sleep(500);
await app.eval(`(() => { const li = [...document.querySelectorAll('.grant-list li')].find(l => l.innerText.includes('Eel-Keepers')); li.querySelector('[data-action=revoke-grant]').setAttribute('data-qa-rv', '1'); })()`);
await app.click('[data-qa-rv]'); await sleep(800);
log('grants now:', await app.eval(`document.querySelector('.grant-list').innerText.replace(/\\n+/g, ' | ')`));
await openSidebar(); await sleep(1500);
log('after revoke, last answer:', JSON.stringify(await last()));
await app.shot('s19-revoked');
// restore the approval through the UI
await app.clickText('Grove', 'nav[aria-label="Sections"] button'); await sleep(500); await app.clickText('Assistants', '[role=tab]'); await sleep(500); await app.clickText('Library helper'); await sleep(500);
await app.eval(`(() => { const s = document.querySelector('#grant-kind'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'libraryItem'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
await app.eval(`(() => { const s = document.querySelector('#grant-target'); const o = [...s.options].find(o => o.textContent.includes('Eel')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, o.value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(300);
await app.click('[data-action=approve-source]'); await sleep(800);
log('re-approved:', await app.eval(`document.querySelector('.grant-list').innerText.includes('Eel-Keepers')`), '| index state:', await app.eval(`window.nocturne.invoke('assistant:list').then(r => r.data.length)`));
await app.quit();
