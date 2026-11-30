// QA session s20-big (task 20, brief item 5): the LARGE project (2,000 scenes in 100 chapters, ~1,000,000 words, 300 lore entries with aliases) in the real
// Electron app. Measures time to first render of Words and Lore, filter/sort responsiveness, scroll frame times and memory, then runs the independent verifier.
// Requires `npm run build`. Throw-away data under %TEMP%\nqa20; never the user's data. Timings are on this machine, one run, not a benchmark suite.
import { launch } from './lib.mjs';
import { seed, verify, save, check, finish, wordRows, loreRows, projectTotal, waitAcademy, waitReady, state, processTree, sleep } from './s20-lib.mjs';

const t0seed = Date.now();
const { dir, manifest } = seed('big', 'big');
console.log(`seeded in ${((Date.now() - t0seed) / 1000).toFixed(0)} s`, dir);
const app = await launch({ dataDir: dir, port: 9374 });
const report = { seededSeconds: +((Date.now() - t0seed) / 1000).toFixed(0) };
const mem = async (label) => { const heap = await app.eval(`performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null`); report['mem_' + label] = { ...processTree(app.child.pid), rendererHeapMB: heap }; console.log('memory', label, JSON.stringify(report['mem_' + label])); };

// in-page timer: runs an action, then waits for two animation frames after the DOM predicate holds. Returns ms until the next frame is painted.
const PAGE = `window.__q = { act: async (fn, pred, limit = 30000) => { const t = performance.now(); await fn(); while (!pred() && performance.now() - t < limit) await new Promise(r => requestAnimationFrame(r)); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return Math.round(performance.now() - t); },
  scrollable: (sel) => { let e = document.querySelector(sel); while (e && e !== document.documentElement) { if (e.scrollHeight > e.clientHeight + 5 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e; e = e.parentElement; } return document.scrollingElement; },
  scroll: async (sel, frames = 120) => { const el = window.__q.scrollable(sel); const max = el.scrollHeight - el.clientHeight; const d = []; let last = performance.now(); for (let i = 1; i <= frames; i++) { el.scrollTop = Math.round(max * i / frames); await new Promise(r => requestAnimationFrame(r)); const n = performance.now(); d.push(n - last); last = n; } d.sort((a, b) => a - b); return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, frames, p50: +d[Math.floor(d.length / 2)].toFixed(1), p95: +d[Math.floor(d.length * 0.95)].toFixed(1), max: +d[d.length - 1].toFixed(1), over50ms: d.filter(x => x > 50).length }; } }; 0`;
let code = 1;
try {
  await waitAcademy(app);
  await mem('academy');
  await app.eval(PAGE);
  // --- Words: first render (Academy -> Tower -> table with data) ---
  const tW = Date.now();
  await app.clickText('Astronomy Tower', '.sections button');
  await app.waitFor(`!!document.querySelector('dialog[open] .picker-list') || !!document.querySelector('[data-testid="tower-workspace"]')`, 20000, 'picker or tower');
  if (await app.eval(`!!document.querySelector('dialog[open] .picker-list')`)) await app.clickText(manifest.projectTitle, 'dialog[open] .picker-list button');
  await app.waitFor(`!!document.querySelector('[data-testid="words-table"] tbody tr[data-row-id]')`, 180000, 'first words row');
  report.wordsFirstRenderMs = Date.now() - tW;
  report.wordsStateOnOpen = await state(app, 'words');
  console.log('Words first render ms:', report.wordsFirstRenderMs, 'state:', report.wordsStateOnOpen);
  if (report.wordsStateOnOpen !== 'fresh') {
    const tr = Date.now(); await app.click('[data-action="refresh-analytics"]'); await waitReady(app, 'words', 'fresh', 600000); report.wordsRefreshMs = Date.now() - tr; console.log('Words refresh to fresh ms:', report.wordsRefreshMs);
  }
  report.wordRowsInDom = await app.eval(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length`);
  await app.shot('s20-big-words');
  await mem('words');

  // --- Words: filter and sort responsiveness ---
  const SEARCH = `#words-search`;
  report.wordsSearch = await app.eval(`window.__q.act(() => { const el = document.querySelector('${SEARCH}'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Scene 7.'); el.dispatchEvent(new Event('input', { bubbles: true })); }, () => document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length < 100)`);
  report.wordsSearchRows = await app.eval(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length`);
  report.wordsSearchClear = await app.eval(`window.__q.act(() => { document.querySelector('[data-action="clear-filters"]')?.click(); }, () => document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length > 1000)`);
  report.wordsSortWords = await app.eval(`window.__q.act(() => { const el = document.querySelector('#words-sort'); const o = [...el.options].find(x => /word/i.test(x.text) && !/least|fewest|low/i.test(x.text)); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, o.value); el.dispatchEvent(new Event('change', { bubbles: true })); }, () => document.querySelector('[data-testid="words-table"]')?.getAttribute('aria-sort') !== null || true)`);
  report.wordsSortOptions = await app.eval(`JSON.stringify([...document.querySelector('#words-sort').options].map(o => o.text))`);
  console.log('Words search ms:', report.wordsSearch, 'rows after:', report.wordsSearchRows, '| clear ms:', report.wordsSearchClear, '| sort ms:', report.wordsSortWords, report.wordsSortOptions);
  report.wordsScroll = await app.eval(`window.__q.scroll('[data-testid="words-table"]')`);
  console.log('Words scroll:', JSON.stringify(report.wordsScroll));
  report.wordsSortFirstRow = await app.eval(`document.querySelector('[data-testid="words-table"] tbody tr[data-row-id]')?.dataset.own`);
  report.wordsSortBack = await app.eval(`window.__q.act(() => { const el = document.querySelector('#words-sort'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'order'); el.dispatchEvent(new Event('change', { bubbles: true })); }, () => document.querySelector('[data-testid="words-table"] tbody tr[data-row-id]')?.dataset.kind === 'chapter')`);
  console.log('first row own words after sort:', report.wordsSortFirstRow, '| back to manuscript order ms:', report.wordsSortBack);
  const words = await wordRows(app);
  const total = await projectTotal(app);

  // --- Lore: first render ---
  const tL = Date.now();
  await app.clickText('Lore usage', '[role="tab"]');
  await app.waitFor(`!!document.querySelector('[data-testid="lore-table"] tbody tr[data-lore-id]')`, 180000, 'first lore row');
  report.loreFirstRenderMs = Date.now() - tL;
  report.loreStateOnOpen = await state(app, 'lore');
  console.log('Lore first render ms:', report.loreFirstRenderMs, 'state:', report.loreStateOnOpen);
  if (report.loreStateOnOpen !== 'fresh') {
    const tr = Date.now(); await app.click('[data-action="refresh-analytics"]'); await waitReady(app, 'lore', 'fresh', 600000); report.loreRefreshMs = Date.now() - tr; console.log('Lore refresh to fresh ms:', report.loreRefreshMs);
  }
  report.loreRowsInDom = await app.eval(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length`);
  await app.shot('s20-big-lore');
  report.loreSearch = await app.eval(`window.__q.act(() => { const el = document.querySelector('#lore-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Mira'); el.dispatchEvent(new Event('input', { bubbles: true })); }, () => document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length < 100)`);
  report.loreSearchRows = await app.eval(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length`);
  report.loreSearchClear = await app.eval(`window.__q.act(() => { document.querySelector('[data-action="clear-filters"]')?.click(); }, () => document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length > 250)`);
  console.log('Lore search ms:', report.loreSearch, 'rows after:', report.loreSearchRows, '| clear ms:', report.loreSearchClear);
  report.loreScroll = await app.eval(`window.__q.scroll('[data-testid="lore-table"]')`);
  console.log('Lore scroll:', JSON.stringify(report.loreScroll));
  const lore = await loreRows(app);
  await mem('lore');
  await sleep(1000);

  const scrape = { projectId: manifest.projectId, words, projectTotal: total, lore };
  save('s20-big-scrape.json', scrape);
  report.wordRows = words.length; report.loreRows = lore.length; report.projectTotalShown = total;
  check('words table lists 2,000 scenes + 100 chapters (+ none else)', words.length === 2100 || words.length === 2101, words.length);
  check('lore table lists 300 entries', lore.length === 300, lore.length);
  const tv = Date.now();
  const v = verify(dir, 's20-big-scrape.json');
  report.verifySeconds = +((Date.now() - tv) / 1000).toFixed(0);
  check('independent recomputation from raw rows equals every number the Tower showed', v.ok, v.line.slice(0, 1500));
  console.log(v.line);
  report.verifyLine = v.line;
  save('s20-big-report.json', report);
  console.log(JSON.stringify(report, null, 2));
} finally {
  code = finish('s20-big-results.json');
  await app.quit();
}
process.exit(code ? 1 : 0);
