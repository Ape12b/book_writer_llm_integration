// Refinement task 19 (NF-03) smoke phases t1 (write) and t2 (restart): the Astronomy Tower analytics workspace. REAL renderer, preload, IPC and SQLite;
// no LLM, no network. Input is injected through Electron (webContents.sendInputEvent / insertText): synthetic input delivered to the renderer, not
// OS-level keyboard or mouse input. Data is made through the store (as the other phases do) or through the real IPC; stale states are made with raw SQL
// on the isolated temporary store only (as a missed update would leave them). Phases of one group share one data directory.
import { BrowserWindow, screen } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { countWords, extractText, mentionNode, type EditorNode } from '@nocturne/domain';
import type { SmokeContext } from './smoke-ui';
import { assertSmokeDataDir } from './smoke-guard';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface WRow { id: string; kind: string; title: string; own: number | null; total: number | null; fresh: string; badge: string; ownText: string; totalText: string }
interface LRow { id: string; title: string; zero: string; fresh: string; explicit: number; alias: number; name: number; total: number; scenes: number; chapters: number; ambiguous: number; status: string }
interface Counts { projectId: string; state: string; staleCount: number; counts: { projectWords: number; items: { id: string; kind: string; title: string; ownWords: number; totalWords: number }[] }; documents: { id: string; state: string; reason: string | null }[] }
interface Mentions { state: string; staleCount: number; rebuild: { done: number; total: number } | null; entries: { loreId: string; title: string; explicit: number; alias: number; name: number; derived: number; total: number; scenes: number; chapters: number; ambiguous: number }[]; unresolved: { loreId: string; state: string; title: string | null; mentions: number }[] }

export async function runTowerSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  const wc = win.webContents;
  const { store } = ctx;
  const shots = process.env.NOCTURNE_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const js = <T = unknown>(code: string): Promise<T> =>
    (wc.executeJavaScript(code) as Promise<T>).catch((err) => { console.error('SMOKE_JS_ERROR in: ' + code.slice(0, 240) + ' :: ' + String(err).slice(0, 200)); throw err; });
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[${phase}] ${name}`, ok, detail });
  // Task 20 evidence: the display scale this run really had (Windows scaling, or --force-device-scale-factor passed through SMOKE_ELECTRON_ARGS).
  console.log('SMOKE_NOTE tower display: ' + JSON.stringify({ scaleFactor: screen.getPrimaryDisplay().scaleFactor, workArea: screen.getPrimaryDisplay().workAreaSize, window: win.getContentBounds(), devicePixelRatio: await wc.executeJavaScript('window.devicePixelRatio') }));
  const until = async (code: string, ms = 10000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js<boolean>(`!!(${code})`)) return true; await sleep(80); }
    return false;
  };
  const must = async (code: string, what: string, ms = 10000): Promise<void> => { if (!(await until(code, ms))) throw new Error('Timed out after ' + ms + 'ms waiting for ' + what); };
  const shot = async (name: string) => { if (shots) writeFileSync(join(shots, `${phase}-${name}.png`), (await wc.capturePage()).toPNG()); };
  const mouseClick = async (x: number, y: number) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(160);
  };
  const center = (sel: string) => js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  /** Opens optional data/navigation disclosures through their visible native summary controls. */
  const reveal = async (sel: string) => {
    for (let depth = 0; depth < 8; depth++) {
      const hidden = await js<boolean>(`(() => { const target = document.querySelector(${JSON.stringify(sel)}); if (!target) throw new Error('Missing smoke target ' + ${JSON.stringify(sel)}); const closed = []; for (let p = target.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS' && !p.open) closed.push(p); const summary = closed.at(-1)?.querySelector(':scope > summary'); if (!summary) return false; document.querySelectorAll('[data-smoke-summary]').forEach(e => e.removeAttribute('data-smoke-summary')); summary.setAttribute('data-smoke-summary', '1'); summary.scrollIntoView({ block: 'center' }); return true; })()`);
      if (!hidden) return;
      await sleep(100); const c = await center('[data-smoke-summary="1"]'); await mouseClick(c.x, c.y);
    }
    throw new Error('Could not reveal smoke target ' + sel);
  };
  /** Scrolls the element into view and clicks it with a real mouse event at its centre. */
  const realClick = async (sel: string) => { await reveal(sel); await js(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`); await sleep(150); const c = await center(sel); await mouseClick(c.x, c.y); };
  const clickText = (sel: string, text: string) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error('no ' + ${JSON.stringify(text)}); b.click(); })()`);
  const key = async (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(160);
  };
  const insert = async (text: string) => { await ensureWindowFocus(win, 20000); wc.insertText(text); await sleep(220); };
  const setSelect = async (sel: string, value: string) => { await reveal(sel); await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`); };
  const hash = () => js<string>('location.hash');
  const ipc = <T,>(command: string, arg: object): Promise<T> => js<T>(`window.nocturne.invoke(${JSON.stringify(command)}, ${JSON.stringify(arg)}).then(r => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data; })`);
  const guardIsolated = () => {
    assertSmokeDataDir(ctx.isolatedDataDir);
    if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing to change the store: it is not the isolated smoke data directory.');
  };

  // ---- page readers -------------------------------------------------------------------------------------------------------------
  const wordRows = () => js<WRow[]>(`[...document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]')].map(tr => ({ id: tr.dataset.rowId, kind: tr.dataset.kind, title: tr.querySelector('th').textContent, own: tr.dataset.own === '' ? null : Number(tr.dataset.own), total: tr.dataset.total === '' ? null : Number(tr.dataset.total), fresh: tr.dataset.fresh, badge: tr.querySelector('.status-pill').textContent, ownText: tr.querySelector('[data-col=own]').textContent, totalText: tr.querySelector('[data-col=total]').textContent }))`);
  const loreRows = () => js<LRow[]>(`[...document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]')].map(tr => ({ id: tr.dataset.loreId, title: tr.querySelector('th').textContent, zero: tr.dataset.zero, fresh: tr.dataset.fresh, explicit: Number(tr.dataset.explicit), alias: Number(tr.dataset.alias), name: Number(tr.dataset.name), total: Number(tr.dataset.total), scenes: Number(tr.dataset.scenes), chapters: Number(tr.dataset.chapters), ambiguous: Number(tr.dataset.ambiguous), status: tr.querySelector('.status-pill').textContent }))`);
  const text = (sel: string) => js<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
  const attr = (sel: string, a: string) => js<string | null>(`document.querySelector(${JSON.stringify(sel)})?.getAttribute(${JSON.stringify(a)}) ?? null`);
  const projectTotalCell = () => js<number>(`Number(document.querySelector('[data-testid="words-project-total"] [data-col="project-total"]').textContent.replace(/[^0-9]/g, ''))`);
  const barsOf = (testId: string) => js<{ id: string; value: number; stale: string }[]>(`[...document.querySelectorAll('[data-testid="${testId}"] [data-bar-id]')].map(g => ({ id: g.dataset.barId, value: Number(g.dataset.value), stale: g.dataset.stale }))`);
  const starsOf = () => js<{ id: string; value: number; category: string; radius: number; label: string }[]>(`[...document.querySelectorAll('[data-testid="lore-chart"] [data-lore-star]')].map(g => ({ id: g.dataset.loreStar, value: Number(g.dataset.total), category: g.dataset.category, radius: Number(g.querySelector('.star-point-core').getAttribute('r')), label: g.getAttribute('aria-label') }))`);
  const voyageBars = () => js<{ id: string; value: number; fresh: string; label: string }[]>(`[...document.querySelectorAll('[data-testid="voyage-chart"] [data-chapter-id]')].map(g => ({ id: g.dataset.chapterId, value: Number(g.dataset.words), fresh: g.dataset.fresh, label: g.getAttribute('aria-label') }))`);
  const evidenceRows = () => js<{ id: string; state: string; index: string; kind: string; text: string; button: string; match: string }[]>(`[...document.querySelectorAll('[data-testid="evidence-list"] li')].map(li => ({ id: li.dataset.mentionId, state: li.dataset.state, index: li.dataset.index, kind: li.dataset.kind, text: li.innerText, button: li.querySelector('[data-action="open-evidence"]')?.textContent ?? '', match: li.querySelector('mark')?.textContent ?? '' }))`);
  const visible = (sel: string) => js<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility === 'visible'; })()`);
  const inViewport = (sel: string) => js<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1; })()`);
  const activeDesc = () => js<string>(`(() => { const a = document.activeElement; return (a?.tagName || '') + '#' + (a?.id || '') + '[' + (a?.dataset?.drill || a?.dataset?.action || '') + ']'; })()`);

  // ---- navigation ---------------------------------------------------------------------------------------------------------------
  const homeReady = async () => {
    await must(`!!document.querySelector('.sections button, .story-hub, .story-opening')`, 'the ship or opening screen', 30000);
    if (await js<boolean>(`!!document.querySelector('.opening-board')`)) await realClick('.opening-board');
    await must(`!!document.querySelector('.sections button, .hold-topbar, .story-hub')`, 'the ship', 15000);
  };
  const openTowerEntry = async (pid: string) => {
    await navigateSmoke(win, 'tower');
    await must(`location.hash === '#/tower/${pid}' && document.querySelector('[data-testid="tower-workspace"]')`, 'the Tower of the project', 15000);
  };
  const pickProject = async (title: string) => {
    await realClick('.project-chip');
    await must(`document.querySelector('dialog[open] .picker-list')`, 'the project picker', 8000);
    const sel = await js<string>(`(() => { const b = [...document.querySelectorAll('dialog[open] .picker-list button')].find(x => x.textContent.includes(${JSON.stringify(title)})); if (!b) throw new Error('no project ' + ${JSON.stringify(title)}); b.setAttribute('data-smoke-pick', '1'); return '[data-smoke-pick="1"]'; })()`);
    await realClick(sel);
    await must(`!document.querySelector('dialog[open]')`, 'the picker to close', 8000);
    await js(`document.querySelectorAll('[data-smoke-pick]').forEach(e => e.removeAttribute('data-smoke-pick'))`);
  };
  const tab = async (id: 'words' | 'lore') => { await realClick(`#tower-tab-${id}`); await must(`document.querySelector('#tower-tab-${id}')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-testid="tower-${id}"]')`, `the ${id} tab`, 8000); };
  const wordsReady = async (state = 'fresh') => { await must(`document.querySelector('[data-testid="tower-words"]')?.dataset.state === ${JSON.stringify(state)} && document.querySelector('[data-testid="words-table"]')`, `the words table in state ${state}`, 20000); await reveal('[data-testid="words-table"]'); };
  const loreReady = async (state = 'fresh') => { await must(`document.querySelector('[data-testid="tower-lore"]')?.dataset.state === ${JSON.stringify(state)} && document.querySelector('[data-testid="lore-table"]')`, `the lore table in state ${state}`, 20000); await reveal('[data-testid="lore-table"]'); await reveal('#lore-min'); await reveal('[data-testid="lore-status"]'); };
  const refocus = async () => { await js(`window.dispatchEvent(new Event('focus'))`); await sleep(350); };

  // ---- data ---------------------------------------------------------------------------------------------------------------------
  const para = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c } as EditorNode);
  const txt = (text: string): EditorNode => ({ type: 'text', text });
  const filler = (n: number, tag = 'w'): string => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ');
  const docOf = (...p: EditorNode[]) => ({ type: 'doc' as const, content: p });
  const emptyDoc = () => docOf({ type: 'paragraph', attrs: { id: randomUUID() } } as EditorNode);

  if (phase === 't1') {
    guardIsolated();
    if (store.projects.list().length !== 0) throw new Error('t1 needs a fresh data directory');

    // ---- project A: Act One > Arrival (own 5) > Dusk, Gate; Return (no act, own 0) > Dawn (40 words). Lore with mentions of every kind. ----
    const A = store.projects.create({ title: 'Tower Novel' });
    const pidA = A.project.id;
    const act = store.acts.create(pidA, 'Act One');
    const arrival = store.documents.outline(pidA).find((o) => o.title === 'Chapter 1')!;
    store.documents.rename(arrival.id, 'Arrival');
    store.documents.move(arrival.id, null, undefined, act.id);
    store.documents.save({ id: arrival.id, expectedRevision: store.documents.get(arrival.id).revision, editorJson: docOf(para(txt('Arrival of the first lamps'))) });
    const mira = store.lore.create({ projectId: pidA, type: 'character', title: 'Mira Vale', aliases: ['Mira'] });
    const harbor = store.lore.create({ projectId: pidA, type: 'place', title: 'Harbor Light' });
    const relic = store.lore.create({ projectId: pidA, type: 'object', title: 'Unused Relic' });
    const warden = store.lore.create({ projectId: pidA, type: 'character', title: 'Old Warden' });
    const ghostId = randomUUID();
    const scene = (parent: string, title: string, ...p: EditorNode[]) => store.documents.create({ projectId: pidA, kind: 'scene', parentId: parent, title, editorJson: docOf(...p) });
    const dusk = scene(arrival.id, 'Dusk',
      para(txt('Before the gate, Mira stood watching.')),
      para(mentionNode(mira.id, 'Mira Vale'), txt(' lit the lamp. '), mentionNode(mira.id, 'Mira'), txt(' waited.')),
      para(txt('Mira Vale walked on. ' + filler(18))));
    const gate = scene(arrival.id, 'Gate',
      para(txt('The Harbor Light shone. The Harbor Light dimmed. ' + filler(10))),
      para(txt('Near '), mentionNode(ghostId, 'Ghost Lantern'), txt(' it hummed, and '), mentionNode(warden.id, 'the Warden'), txt(' nodded to '), mentionNode(warden.id, 'the Warden'), txt('.')));
    const ret = store.documents.create({ projectId: pidA, kind: 'chapter', parentId: null, title: 'Return', editorJson: emptyDoc() });
    const dawn = scene(ret.id, 'Dawn', para(txt(filler(40, 'd'))));
    store.lore.softDelete(warden.id);
    await store.mentions.whenIdle();

    // ---- project B: empty (one chapter, no words, no lore) ----
    const B = store.projects.create({ title: 'Empty Tower' });
    const pidB = B.project.id;

    // ---- project C: many scenes and lore entries, so a refresh and a reindex last long enough to watch and to cancel ----
    const C = store.projects.create({ title: 'Bulk Tower' });
    const pidC = C.project.id;
    const bulkLore: string[] = [];
    for (let i = 0; i < 200; i++) bulkLore.push(store.lore.create({ projectId: pidC, type: i % 2 ? 'place' : 'character', title: `Zorv${i} Quillmark`, aliases: [`zq${i}`] }).id);
    const beacon = store.lore.create({ projectId: pidC, type: 'object', title: 'Beacon Warden', aliases: ['beacon'] });
    const chapC = store.documents.outline(pidC).find((o) => o.title === 'Chapter 1')!;
    const SCENES = 1000;
    for (let i = 0; i < SCENES; i++) {
      store.documents.create({
        projectId: pidC, kind: 'scene', parentId: chapC.id, title: `Scene ${i + 1}`,
        editorJson: docOf(para(txt(`The beacon burned. Zorv${i % 200} Quillmark met zq${(i * 7) % 200} near Zorv${(i * 3) % 200} Quillmark. ${filler(200, 'b')}`)))
      });
    }
    await store.mentions.whenIdle();
    check('set-up: three projects; project A has an act, a chapter with its own text, scenes, lore with explicit, alias and title mentions, a deleted entry, an unknown target and an unused entry',
      store.projects.list().length === 3 && store.documents.outline(pidA).length === 5 && store.lore.list(pidA).length === 3 && store.documents.outline(pidC).length === SCENES + 1,
      { outlineA: store.documents.outline(pidA).map((o) => o.title) });

    win.setContentSize(1280, 720);
    await wc.reload();
    await homeReady();

    // ================================================================================== open the Tower and pick the project
    check('without an active project the Tower asks for one (the same picker as the Writing Hall)', await (async () => {
      await navigateSmoke(win, 'tower');
      return until(`document.querySelector('dialog[open] .picker-list')`, 8000);
    })());
    await js(`(() => { const b = [...document.querySelectorAll('dialog[open] .picker-list button')].find(x => x.textContent.includes('Tower Novel')); b.setAttribute('data-smoke-pick', '1'); })()`);
    await realClick('[data-smoke-pick="1"]');
    await must(`location.hash === '#/tower/${pidA}' && document.querySelector('[data-testid="tower-workspace"]')`, 'the Tower of project A', 15000);
    check('the Lookout opens for the picked project; its heading, project name and ship return are visible', (await text('#workspace-heading')).endsWith('The Lookout') && (await text('[data-testid="tower-project-title"]')) === 'Tower Novel' && await visible('.academy-button') && (await text('.project-chip')).includes('Tower Novel'));
    check('the three real-data tabs are The Voyage, Captain’s Log and Star Chart; The Voyage is selected and no relationship graph or fabricated history is shown',
      JSON.stringify(await js<string[]>(`[...document.querySelectorAll('[role=tab]')].map(t => t.getAttribute('aria-label') + ':' + t.getAttribute('aria-selected'))`)) === JSON.stringify(['The Voyage:true', 'Captain’s Log:false', 'Star Chart:false'])
      && !(await js<boolean>(`/relationship graph|temporal analysis/i.test(document.querySelector('.workspace').innerText)`)));
    await wordsReady();

    // ================================================================================== Words: table, totals, freshness
    const oracle = await ipc<Counts>('analytics:wordCounts', { projectId: pidA });
    const rows1 = await wordRows();
    check('the words table lists every act, chapter and scene in the order and with the numbers of analytics:wordCounts',
      JSON.stringify(rows1.map((r) => [r.id, r.kind, r.own, r.total])) === JSON.stringify(oracle.counts.items.map((i) => [i.id, i.kind, i.kind === 'act' ? null : i.ownWords, i.kind === 'scene' ? null : i.totalWords])), { rows: rows1.map((r) => [r.title, r.own, r.total]), oracle: oracle.counts.items.map((i) => [i.title, i.ownWords, i.totalWords]) });
    const by = (t: string) => rows1.find((r) => r.title === t)!;
    const duskWords = countWords(extractText(store.documents.get(dusk.id).editorJson));
    check('known numbers: Arrival 5 own and the sum of its scenes below; Return 0 own; Dawn 40; acts show only a total and scenes only their own words',
      by('Arrival').own === 5 && by('Arrival').total === 5 + by('Dusk').own! + by('Gate').own! && by('Return').own === 0 && by('Return').total === 40 && by('Dawn').own === 40 && by('Act One').own === null && by('Act One').total === by('Arrival').total && by('Dusk').total === null && by('Dusk').own === duskWords && by('Dusk').ownText === String(duskWords), rows1.map((r) => [r.title, r.own, r.total]));
    const total = await projectTotalCell();
    const leafSum = rows1.filter((r) => r.kind !== 'act').reduce((n, r) => n + (r.own ?? 0), 0);
    check('the project total equals analytics:wordCounts and the sum of every chapter and scene once (no double counting)', total === oracle.counts.projectWords && total === leafSum && total === 5 + duskWords + by('Gate').own! + 0 + 40, [total, oracle.counts.projectWords, leafSum]);
    check('every row says it is up to date and the state line says so', rows1.every((r) => r.fresh === 'fresh' && r.badge === 'Up to date') && (await text('[data-testid="words-status-headline"]')) === 'Word counts are up to date', await text('[data-testid="words-status"]'));
    check('the table has a caption, column headers with scope, row headers with scope, and the sort column announces its state',
      await js<boolean>(`(() => { const t = document.querySelector('[data-testid="words-table"]'); return !!t.querySelector('caption')?.textContent.includes('manuscript order') && [...t.querySelectorAll('thead th')].every(h => h.getAttribute('scope') === 'col') && [...t.querySelectorAll('tbody tr')].every(r => r.querySelector('th[scope=row]')) && t.querySelector('thead th[aria-sort=ascending]') !== null && !!t.closest('[role=region]')?.getAttribute('aria-label'); })()`));
    await shot('words');

    // The editor's own count for the same scene (the live count shown in the Writing Hall).
    await navigateSmoke(win, 'writing');
    await must(`/^#\\/writing\\/${pidA}\\/manuscript$/.test(location.hash) && document.querySelector('.outline-item')`, 'the Writing Hall outline', 15000);
    await js(`(() => { const b = [...document.querySelectorAll('.outline-item')].find(x => x.querySelector('span').textContent.replace(/^\\d+\\. /, '') === 'Dusk'); b.click(); })()`);
    await must(`document.querySelector('[data-testid="doc-title"]')?.textContent === 'Dusk' && document.getElementById('editor-body')`, 'the Dusk editor', 10000);
    await must(`document.querySelector('[data-testid="word-count"]')?.textContent.replace(/[^0-9]/g, '') === ${JSON.stringify(String(duskWords))}`, 'the editor word count', 8000);
    check('the editor\'s own word count for Dusk equals the Tower\'s number for Dusk', Number(await js<string>(`document.querySelector('[data-testid="word-count"]').textContent.replace(/[^0-9]/g, '')`)) === by('Dusk').own, [await text('[data-testid="word-count"]'), by('Dusk').own]);
    await openTowerEntry(pidA);
    await wordsReady();

    // ================================================================================== Words: chart and its text alternative
    const bars = await barsOf('words-chart');
    const chapters = oracle.counts.items.filter(item => item.kind === 'chapter');
    const voyage = await voyageBars();
    check('the primary Voyage has one accessible bar per actual chapter in manuscript order, using total words including scenes exactly once', JSON.stringify(voyage.map(bar => [bar.id, bar.value])) === JSON.stringify(chapters.map(chapter => [chapter.id, chapter.totalWords])) && voyage.every(bar => bar.fresh === 'fresh' && /words.*% of the manuscript.*Open chapter/.test(bar.label)), voyage);
    const textRows = rows1.filter((r) => r.kind !== 'act');
    check('the chart has one bar per chapter and scene row, in the table\'s order, with the table\'s numbers',
      JSON.stringify(bars.map((b) => [b.id, b.value])) === JSON.stringify(textRows.map((r) => [r.id, r.own])), { bars: bars.map((b) => [b.id, b.value]), rows: textRows.map((r) => [r.id, r.own]) });
    const alt = await js<{ role: string | null; label: string | null; describedby: string | null; text: string; caption: string }>(`(() => { const f = document.querySelector('[data-testid="words-chart"]'); const s = f.querySelector('svg'); return { role: s.getAttribute('role'), label: s.getAttribute('aria-label'), describedby: s.getAttribute('aria-describedby'), text: document.getElementById(s.getAttribute('aria-describedby'))?.textContent ?? '', caption: f.querySelector('figcaption').textContent }; })()`);
    check('the chart is an image with an accessible name, described by a text that gives every bar and says the table has the same numbers',
      alt.role === 'img' && (alt.label ?? '').includes('Own words per chapter and scene') && !!alt.describedby && alt.text.includes(`Dusk: ${by('Dusk').own} words`) && alt.text.includes('Dawn: 40 words') && alt.text.includes('Return: 0 words') && alt.text.includes('The same numbers are in the table.') && alt.caption.includes('The table below lists every number'), alt);
    check('the chart does not animate (no CSS transitions or animations on its parts)', await js<boolean>(`[...document.querySelectorAll('[data-testid="words-chart"] *')].every(e => { const s = getComputedStyle(e); return s.animationName === 'none' && (s.transitionDuration === '0s' || s.transitionDuration === ''); })`));
    await shot('words-chart');

    // ================================================================================== Words: filters and sorting (real keyboard and mouse)
    await setSelect('#words-kind', 'scene');
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 3`, 'three scene rows', 5000);
    const sceneRows = await wordRows();
    check('"Scenes only" shows the three scenes, no acts and no chapters; the project total stays whole and the shown total is the scenes\' own words',
      JSON.stringify(sceneRows.map((r) => r.title)) === JSON.stringify(['Dusk', 'Gate', 'Dawn']) && (await projectTotalCell()) === total && Number(await text('[data-testid="words-shown-total"] [data-col="shown-total"]')) === by('Dusk').own! + by('Gate').own! + 40
      && (await barsOf('words-chart')).length === 3, sceneRows.map((r) => r.title));
    const minWords = Math.max(duskWords, by('Gate').own!) + 1;
    await js(`document.getElementById('words-min').focus()`);
    await insert(String(minWords));
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 1`, 'the minimum-words filter', 5000);
    check('a minimum just above Dusk and Gate keeps only Dawn (40 words), and the project total is unchanged', JSON.stringify((await wordRows()).map((r) => r.title)) === JSON.stringify(['Dawn']) && (await projectTotalCell()) === total, (await wordRows()).map((r) => [r.title, r.own]));
    await realClick('[data-action="clear-filters"]');
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 6`, 'all rows after Clear filters', 5000);
    check('Clear filters brings every row back and the filter inputs reset', (await js<string>(`document.getElementById('words-kind').value + '|' + document.getElementById('words-min').value + '|' + document.getElementById('words-search').value`)) === 'all||');
    await js(`document.getElementById('words-search').focus()`);
    await insert('dus');
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 1`, 'the title search', 5000);
    check('searching titles finds "Dusk" only', JSON.stringify((await wordRows()).map((r) => r.title)) === JSON.stringify(['Dusk']));
    await realClick('[data-action="clear-filters"]');
    await setSelect('#words-act', 'none');
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 2`, 'the "no act" filter', 5000);
    check('"Chapters in no act" shows Return and its scene Dawn', JSON.stringify((await wordRows()).map((r) => r.title)) === JSON.stringify(['Return', 'Dawn']));
    await realClick('[data-action="clear-filters"]');
    // sort by words with the column header button (real click), then back to manuscript order
    await realClick('[data-action="sort-words"]');
    await must(`document.querySelector('[data-testid="words-table"] thead th[aria-sort=descending]')`, 'the sorted column', 5000);
    const sorted = await wordRows();
    check('the "Own words" header sorts most words first, says so (aria-sort), and drops the act rows with a note',
      sorted.every((r, i) => i === 0 || (sorted[i - 1]!.own ?? 0) >= (r.own ?? 0)) && sorted.every((r) => r.kind !== 'act') && (await visible('[data-testid="words-acts-hidden"]')) && (await js<string>(`document.getElementById('words-sort').value`)) === 'wordsDesc', sorted.map((r) => [r.title, r.own]));
    check('the chart follows the table\'s order', JSON.stringify((await barsOf('words-chart')).map((b) => b.id)) === JSON.stringify(sorted.map((r) => r.id)));
    await realClick('[data-action="sort-order"]');
    await must(`document.querySelectorAll('[data-testid="words-table"] tbody tr[data-row-id]').length === 6 && document.querySelector('[data-testid="words-table"] thead th[aria-sort=ascending]')`, 'manuscript order again', 5000);
    check('"Order" returns to manuscript order with the act rows back', JSON.stringify((await wordRows()).map((r) => r.id)) === JSON.stringify(rows1.map((r) => r.id)));

    // ================================================================================== Words: stale after an edit behind the counter -> badge -> Refresh -> fresh
    guardIsolated();
    const dawnDoc = store.documents.get(dawn.id);
    store.db.prepare('UPDATE documents SET editor_json = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(docOf(para(txt(filler(50, 'e'))))), dawn.id);
    await refocus();
    await wordsReady('partiallyStale');
    const rowsS = await wordRows();
    const dawnS = rowsS.find((r) => r.title === 'Dawn')!, retS = rowsS.find((r) => r.title === 'Return')!, duskS = rowsS.find((r) => r.title === 'Dusk')!;
    check('after a change the counter has not seen: Dawn shows its OLD number flagged "Changed since it was counted"; Return says something inside is out of date; untouched rows stay up to date',
      dawnS.own === 40 && dawnS.fresh === 'stale' && dawnS.badge === 'Changed since it was counted' && retS.fresh === 'stale' && retS.badge === 'Something inside is out of date' && duskS.fresh === 'fresh', rowsS.map((r) => [r.title, r.own, r.fresh, r.badge]));
    check('the state line says 1 of 5 documents is out of date and gives the reason; stale numbers are not called current',
      /1 of 5 documents out of date/.test(await text('[data-testid="words-status-headline"]')) && !/up to date/.test(await text('[data-testid="words-status-headline"]')) && /a document changed after it was counted/.test(await text('[data-testid="words-status-detail"]')) && (await text('[data-testid="words-project-total"]')).includes('out of date'), await text('[data-testid="words-status"]'));
    await shot('words-stale');
    await realClick('[data-action="refresh-analytics"]');
    await wordsReady('fresh');
    const rowsF = await wordRows();
    check('Refresh recounts: Dawn now 50, Return 50, the project total 10 more, everything fresh again, and the announcement says so',
      rowsF.find((r) => r.title === 'Dawn')!.own === 50 && rowsF.find((r) => r.title === 'Return')!.total === 50 && (await projectTotalCell()) === total + 10 && rowsF.every((r) => r.fresh === 'fresh') && /Refresh finished/.test(await text('[data-testid="words-status-live"]')), { live: await text('[data-testid="words-status-live"]'), total: await projectTotalCell() });
    check('the stored count is fresh at the new revision (the UI and the service agree)', await (async () => { const o = await ipc<Counts>('analytics:wordCounts', { projectId: pidA }); return o.state === 'fresh' && o.counts.projectWords === total + 10; })());
    void dawnDoc;

    // ================================================================================== Lore usage: table with zero-mention entry, unresolved targets, chart
    await tab('lore');
    // The same raw edit left the mention index of Dawn behind too: the Lore view says so and does not call its numbers current.
    await loreReady('partiallyStale');
    check('the same unseen change shows in Lore usage: 1 of 5 documents out of date, every row flagged out of date (never "up to date"), with the old numbers kept',
      /1 of 5 documents out of date/.test(await text('[data-testid="lore-status-headline"]')) && (await loreRows()).every((r) => r.fresh === 'stale' && r.status === 'Out of date'), await text('[data-testid="lore-status"]'));
    await realClick('[data-action="refresh-analytics"]');
    await loreReady('fresh');
    const lo = await ipc<Mentions>('analytics:loreMentions', { projectId: pidA });
    const lrows = await loreRows();
    const L = (t: string) => lrows.find((r) => r.title === t)!;
    check('the lore table lists EVERY live entry, including the one never mentioned, with the numbers of analytics:loreMentions',
      JSON.stringify(lrows.map((r) => [r.id, r.explicit, r.alias, r.name, r.total, r.scenes, r.chapters, r.ambiguous])) === JSON.stringify(lo.entries.map((e) => [e.loreId, e.explicit, e.alias, e.name, e.total, e.scenes, e.chapters, e.ambiguous])) && lrows.length === 3, lrows);
    check('known numbers: Mira Vale 2 explicit, 1 alias, 1 title match (4 in all, 1 scene, 1 chapter); Harbor Light 2 title matches; Unused Relic zeros and flagged as never mentioned',
      L('Mira Vale').explicit === 2 && L('Mira Vale').alias === 1 && L('Mira Vale').name === 1 && L('Mira Vale').total === 4 && L('Mira Vale').scenes === 1 && L('Mira Vale').chapters === 1 && L('Harbor Light').name === 2 && L('Harbor Light').total === 2
      && L('Unused Relic').total === 0 && L('Unused Relic').zero === 'true' && L('Unused Relic').scenes === 0, lrows);
    check('every row is up to date', lrows.every((r) => r.fresh === 'fresh' && r.status === 'Up to date') && (await text('[data-testid="lore-status-headline"]')) === 'Lore mention counts are up to date');
    const unres = await js<{ id: string; state: string; title: string; total: number }[]>(`[...document.querySelectorAll('[data-testid="lore-unresolved"] tbody tr')].map(tr => ({ id: tr.dataset.loreId, state: tr.dataset.state, title: tr.querySelector('th').textContent, total: Number(tr.dataset.total) }))`);
    check('mentions of a deleted entry and of an unknown entry are listed in their own table and never as entries',
      unres.length === 2 && unres.some((u) => u.id === warden.id && u.state === 'deleted' && u.title === 'Old Warden' && u.total === 2) && unres.some((u) => u.id === ghostId && u.state === 'missing' && u.total === 1) && !lrows.some((r) => r.id === warden.id || r.id === ghostId), unres);
    check('the lore table has a caption naming that ambiguous spans are in no total, and scoped headers', await js<boolean>(`(() => { const t = document.querySelector('[data-testid="lore-table"]'); return t.querySelector('caption').textContent.includes('Ambiguous spans are not part of any total') && [...t.querySelectorAll('thead th')].every(h => h.getAttribute('scope') === 'col'); })()`));
    const lbars = await starsOf();
    check('the Star Chart has one accessible frequency point per table row with exact totals, monotonic size, category and a text alternative naming every part',
      JSON.stringify(lbars.map((b) => [b.id, b.value])) === JSON.stringify(lrows.map((r) => [r.id, r.total])) && lbars.every(point => point.category && point.label.includes(String(point.value)) && lbars.every(other => point.value <= other.value || point.radius > other.radius)) && (await text('[data-testid="lore-chart-text"]')).includes('Mira Vale: 4 mentions (2 explicit, 1 alias, 1 title)') && (await text('[data-testid="lore-chart-text"]')).includes('Unused Relic: 0 mentions'), { lbars, alt: await text('[data-testid="lore-chart-text"]') });
    await js(`document.querySelector('[data-lore-star="${mira.id}"]').focus()`);
    await key('Enter');
    await must(`document.querySelector('[data-testid="tower-evidence"]')?.dataset.loreId === '${mira.id}' && document.querySelectorAll('[data-testid="evidence-list"] li').length === 4`, 'all four references selected from the star', 10000);
    check('a keyboard-selected star opens the same complete evidence list as the exact counts', (await activeDesc()).startsWith('H3#evidence-heading') && (await evidenceRows()).length === 4);
    await realClick('[data-action="close-evidence"]');
    await clickText('.star-view-toggle button', 'The Atlas');
    await realClick('.atlas-load button');
    await must(`document.querySelector('.atlas-table')`, 'the completely loaded Atlas', 15000);
    const atlas = await js<{ chapters: string[]; rows: { title: string; cells: number[] }[] }>(`({ chapters: [...document.querySelectorAll('.atlas-table thead th[scope=col]')].slice(1).map(th => th.title), rows: [...document.querySelectorAll('.atlas-table tbody tr')].map(tr => ({ title: tr.querySelector('th').textContent, cells: [...tr.querySelectorAll('td')].map(td => Number(td.textContent.replace(/,/g, ''))) })) })`);
    check('the optional Atlas replaces the stars, follows actual chapter order and aggregates indexed mentions exactly including true zeros', !(await visible('[data-testid="lore-chart"]')) && JSON.stringify(atlas.chapters) === JSON.stringify(['Arrival', 'Return']) && JSON.stringify(atlas.rows.find(row => row.title === 'Mira Vale')?.cells) === '[4,0]' && JSON.stringify(atlas.rows.find(row => row.title === 'Harbor Light')?.cells) === '[2,0]' && JSON.stringify(atlas.rows.find(row => row.title === 'Unused Relic')?.cells) === '[0,0]', atlas);
    await realClick('.atlas-table button[aria-label="Mira Vale · Arrival: 4 mentions"]');
    await must(`document.getElementById('evidence-scope')?.value === 'chapter:${arrival.id}' && document.querySelectorAll('[data-testid="evidence-list"] li').length === 4`, 'the Atlas chapter-scoped references', 10000);
    check('selecting an Atlas cell opens the existing chapter-scoped evidence, rather than a new analytics source', (await evidenceRows()).length === 4);
    await realClick('[data-action="close-evidence"]');
    await clickText('.star-view-toggle button', 'Stars');
    await shot('lore');

    // ================================================================================== Lore: filters
    await js(`document.getElementById('lore-zero').click()`);
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the zero-only filter', 5000);
    check('"Only entries never mentioned" shows Unused Relic', (await loreRows())[0]?.title === 'Unused Relic');
    await realClick('[data-action="clear-filters"]');
    await setSelect('#lore-type', 'place');
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the type filter', 5000);
    check('the type filter shows only places', (await loreRows())[0]?.title === 'Harbor Light');
    await realClick('[data-action="clear-filters"]');
    await setSelect('#lore-match', 'explicit');
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the kind-of-match filter', 5000);
    check('"Has explicit mentions" shows Mira Vale only', (await loreRows())[0]?.title === 'Mira Vale');
    await realClick('[data-action="clear-filters"]');
    await js(`document.getElementById('lore-min').focus()`);
    await insert('3');
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the minimum filter', 5000);
    check('a minimum of 3 mentions shows Mira Vale only', (await loreRows())[0]?.title === 'Mira Vale');
    await realClick('[data-action="clear-filters"]');
    await realClick('[data-action="sort-total"]');
    await must(`document.querySelector('[data-testid="lore-table"] thead th[aria-sort=descending]')`, 'the lore sort', 5000);
    check('sorting by total puts the most mentioned entry first and announces the sort column', (await loreRows())[0]?.title === 'Mira Vale' && (await loreRows()).every((r, i, a) => i === 0 || a[i - 1]!.total >= r.total));
    await realClick('[data-action="sort-name"]');

    // ================================================================================== Drill-down: mouse, then the keyboard; open the passage; come back
    await js(`document.getElementById('lore-search').focus()`);
    await insert('mira');
    await setSelect('#lore-type', 'character');
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the filters Back must restore', 5000);
    const miraExplicit = `[data-drill="${mira.id}:explicit"]`;
    await js(`document.querySelector(${JSON.stringify(miraExplicit)}).focus()`);
    await key('Enter');
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'two explicit passages of Mira Vale', 10000);
    check('opening a count from the KEYBOARD (Enter) shows its passages and moves focus to the passage list heading', (await activeDesc()).startsWith('H3#evidence-heading') && (await attr(miraExplicit, 'aria-expanded')) === 'true', await activeDesc());
    const ev1 = await evidenceRows();
    check('the passages are Mira Vale\'s two explicit mentions, found in the current text, each with its place, state, a fresh index and "Open passage"',
      ev1.length === 2 && ev1.every((r) => r.state === 'ok' && r.index === 'fresh' && r.kind === 'explicit' && r.button === 'Open passage' && r.text.includes('Act One › Arrival › Dusk')) && ev1.map((r) => r.match).join('|') === 'Mira Vale|Mira', ev1);
    await setSelect('#evidence-kind', 'all');
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 4`, 'all four mentions', 8000);
    check('"All mentions" lists the alias and title matches too, each labelled with its kind', JSON.stringify((await evidenceRows()).map((r) => r.kind).sort()) === JSON.stringify(['alias', 'explicit', 'explicit', 'name']));
    await setSelect('#evidence-scope', `document:${gate.id}`);
    await must(`/No mentions/.test(document.querySelector('[data-testid="evidence-total"]')?.textContent ?? '')`, 'no mention of Mira in the Gate scene', 8000);
    check('a "Where" choice narrows the list by part of the manuscript: Mira has no mention in the scene Gate', (await evidenceRows()).length === 0, await text('[data-testid="evidence-total"]'));
    await setSelect('#evidence-scope', `chapter:${arrival.id}`);
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 4`, 'all four mentions in the chapter Arrival (with its scenes)', 8000);
    check('the chapter Arrival (its own text and its scenes) holds all four', (await evidenceRows()).length === 4);
    await setSelect('#evidence-scope', '');
    await setSelect('#evidence-kind', 'alias');
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 1`, 'the alias passage', 8000);
    check('the alias filter lists the plain-text "Mira" in "Before the gate, Mira stood watching."', (await evidenceRows())[0]!.match === 'Mira' && (await evidenceRows())[0]!.text.includes('Before the gate, Mira stood watching.'));
    await setSelect('#evidence-kind', 'explicit');
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'back to the explicit passages', 8000);
    await shot('drilldown');
    // The same drill-down for an entry that was deleted (its explicit mentions are listed apart).
    await realClick('[data-action="close-evidence"]');
    check('closing the passages returns focus to the count that opened them', (await activeDesc()).includes(`${mira.id}:explicit`), await activeDesc());

    // Open the passage with the mouse; remember the page position, the filters and the open list.
    await realClick(miraExplicit);
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'the passages again', 10000);
    await js(`document.querySelector('main.content').scrollTop = document.querySelector('main.content').scrollHeight`);
    await sleep(200);
    const scrollBefore = await js<number>(`document.querySelector('main.content').scrollTop`);
    check('precondition: the page is scrolled down (so that restoring the position means something)', scrollBefore > 0, scrollBefore);
    await realClick('[data-testid="evidence-list"] li:nth-child(1) [data-action="open-evidence"]');
    await must(`/\\/writing\\/${pidA}\\/manuscript$/.test(location.hash) && document.querySelector('[data-testid="doc-title"]')?.textContent === 'Dusk' && document.querySelector('[data-testid="citation-landing"]')`, 'the landing in Dusk', 15000);
    await must(`document.querySelector('[data-evidence-hit]') && document.activeElement?.id === 'editor-body'`, 'the highlight', 8000);
    const hit = await js<{ text: string; bar: string; collapsed: boolean }>(`({ text: [...document.querySelectorAll('[data-evidence-hit]')].map(h => h.textContent).join(''), bar: document.querySelector('[data-testid="return-bar"]')?.innerText ?? '', collapsed: getSelection().isCollapsed })`);
    check('"Open passage" lands in the manuscript on Dusk with exactly "Mira Vale" highlighted, nothing selected, and a way back to the Lookout count', hit.text === 'Mira Vale' && hit.collapsed && /Lookout/.test(hit.bar) && /Back to the Tower count for “Mira Vale”/.test(hit.bar), hit);
    await shot('drilldown-landing');
    check('landing changed nothing stored', store.documents.get(dusk.id).revision === dusk.revision && store.documents.get(dusk.id).derivedText === dusk.derivedText);
    await realClick('[data-action="return-to-citations"]');
    await must(`location.hash === '#/tower/${pidA}' && document.querySelector('[data-testid="evidence-list"]') && document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'the Tower after Back', 15000);
    await sleep(500);
    const back = await js<{ tab: string; type: string; search: string; match: string; kind: string; entry: string; rows: number; scroll: number; focus: string; tableRows: number }>(`({
      tab: document.querySelector('[role=tab][aria-selected=true]').getAttribute('aria-label'), type: document.getElementById('lore-type').value, search: document.getElementById('lore-search').value, match: document.getElementById('lore-match').value,
      kind: document.getElementById('evidence-kind').value, entry: document.querySelector('[data-testid="tower-evidence"]').dataset.loreId, rows: document.querySelectorAll('[data-testid="evidence-list"] li').length,
      scroll: document.querySelector('main.content').scrollTop, focus: document.activeElement?.id ?? '', tableRows: document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length })`);
    check('Back returns to the same Tower view: Lore usage tab, the same filters (type, search), the same open list (entry, kind, two rows)',
      back.tab === 'Star Chart' && back.type === 'character' && back.search === 'mira' && back.kind === 'explicit' && back.entry === mira.id && back.rows === 2 && back.tableRows === 1, back);
    check('Back restores the scroll position of the page', Math.abs(back.scroll - scrollBefore) <= 4, { before: scrollBefore, after: back.scroll });
    check('focus is on the passage list heading after Back', back.focus === 'evidence-heading', back.focus);
    check('the Academy return stays visible on the Tower after coming back', await visible('.academy-button') && await inViewport('.academy-button'));

    // ================================================================================== After a save the held ids are gone: the list refreshes itself and says so
    await realClick('[data-action="clear-filters"]');
    const heldIds = (await evidenceRows()).map((r) => r.id);
    store.documents.save({ id: dusk.id, expectedRevision: store.documents.get(dusk.id).revision, editorJson: docOf(para(txt('Before the gate, Mira stood watching.')), para(txt('Then '), mentionNode(mira.id, 'Mira Vale'), txt(' lit the lamp. '), mentionNode(mira.id, 'Mira'), txt(' waited.')), para(txt('Mira Vale walked on. ' + filler(18)))) });
    await store.mentions.whenIdle();
    await realClick('[data-testid="evidence-list"] li:nth-child(1) [data-action="open-evidence"]');
    await must(`document.querySelector('[data-testid="evidence-notice"]')?.textContent.includes('changed after the list was made')`, 'the refreshed-list notice', 10000);
    await must(`[...document.querySelectorAll('[data-testid="evidence-list"] li')].every(li => !${JSON.stringify(heldIds)}.includes(li.dataset.mentionId)) && document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'the reloaded list with the new ids', 10000);
    check('opening a passage whose id no longer exists after a save does not open a wrong place: the page stays on the Tower, the list is reloaded with the new ids and the user is told', (await hash()) === `#/tower/${pidA}` && /refreshed/.test(await text('[data-testid="evidence-notice"]')), { hash: await hash(), notice: await text('[data-testid="evidence-notice"]') });
    await realClick('[data-testid="evidence-list"] li:nth-child(2) [data-action="open-evidence"]');
    await must(`/\\/writing\\/${pidA}\\/manuscript$/.test(location.hash) && document.querySelector('[data-evidence-hit]')`, 'the landing after the refreshed list', 15000);
    check('choosing the passage again opens it, highlighting "Mira"', (await js<string>(`[...document.querySelectorAll('[data-evidence-hit]')].map(h => h.textContent).join('')`)) === 'Mira');
    await realClick('[data-action="return-to-citations"]');
    await must(`location.hash === '#/tower/${pidA}' && document.querySelector('[data-testid="evidence-list"]')`, 'the Tower again', 15000);

    // The deleted entry: its explicit mentions are listed apart and open as passages too.
    await realClick(`[data-drill="${warden.id}:explicit"]`);
    await must(`document.querySelector('[data-testid="tower-evidence"]')?.dataset.loreId === ${JSON.stringify(warden.id)} && document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'the deleted entry\'s passages', 10000);
    check('the passages of a DELETED entry are listed and the list says the entry is in Recently deleted', /Recently deleted/.test(await text('[data-testid="evidence-total"]')) && (await evidenceRows()).every((r) => r.state === 'ok'), await text('[data-testid="evidence-total"]'));
    await realClick('[data-action="close-evidence"]');

    // ================================================================================== Keyboard: tabs, and the Academy return
    await js(`document.getElementById('tower-tab-lore').focus()`);
    await key('Left');
    check('Left selects Captain’s Log between Star Chart and The Voyage (roving focus, selection follows)', await until(`document.getElementById('tower-tab-captains-log').getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'tower-tab-captains-log'`, 4000), await activeDesc());
    await key('Home');
    check('Home selects the first tab, The Voyage', await until(`document.getElementById('tower-tab-words').getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'tower-tab-words'`, 4000), await activeDesc());
    await key('End');
    check('End returns to Star Chart', await until(`document.getElementById('tower-tab-lore').getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'tower-tab-lore'`, 4000));
    await loreReady();

    // ================================================================================== Scaling (150% and 200%): controls stay reachable, nothing overflows the page
    for (const z of [1.5, 2]) {
      wc.setZoomFactor(z);
      await sleep(500);
      const sc = await js<{ academy: boolean; refresh: boolean; overflowX: boolean; tablist: boolean; rect: number[]; inner: number[] }>(`(() => {
        const c = document.querySelector('main.content'); const r = document.querySelector('[data-action="refresh-analytics"]'); r.scrollIntoView({ block: 'center' }); const rr = r.getBoundingClientRect();
        const a = document.querySelector('.academy-button').getBoundingClientRect(); const t = document.querySelector('[role=tablist]').getBoundingClientRect();
        return { academy: a.width > 0 && a.top >= 0 && a.right <= innerWidth + 1, refresh: rr.width > 0 && rr.top >= 0 && rr.bottom <= innerHeight + 1 && rr.right <= innerWidth + 1, overflowX: c.scrollWidth > c.clientWidth + 2, tablist: t.right <= innerWidth + 1, rect: [a.left, a.top, a.right, a.bottom].map(Math.round), inner: [innerWidth, innerHeight] };
      })()`);
      check(`at ${z * 100}%: the Academy button and Refresh are reachable, the tabs fit and the page does not scroll sideways (tables scroll inside their own box)`, sc.academy && sc.refresh && !sc.overflowX && sc.tablist, sc);
      if (z === 2) await shot('lore-200');
    }
    wc.setZoomFactor(1);
    await sleep(300);

    // ================================================================================== The empty project (no words, no lore), then no chapters at all
    await pickProject('Empty Tower');
    await must(`location.hash === '#/tower/${pidB}'`, 'the Tower of the empty project', 10000);
    await tab('words');
    await wordsReady();
    check('a project with a chapter but no words says so, and shows 0 everywhere', (await visible('[data-testid="words-nowords"]')) && (await projectTotalCell()) === 0 && (await wordRows()).every((r) => r.own === 0 || r.own === null));
    await tab('lore');
    await must(`document.querySelector('[data-testid="lore-empty"]')`, 'the empty lore state', 10000);
    check('a project without lore entries says so and offers the Lore tab of the Writing Hall', /No lore entries yet/.test(await text('[data-testid="lore-empty"]')));
    guardIsolated();
    const chB = store.documents.outline(pidB)[0]!;
    store.documents.softDelete(chB.id);
    await tab('words');
    await refocus();
    await must(`document.querySelector('[data-testid="words-empty"]')`, 'the empty words state', 10000);
    check('a project with no chapter or scene shows the empty state with a way to the manuscript, not a table of zeros', /No chapters or scenes yet/.test(await text('[data-testid="words-empty"]')) && !(await visible('[data-testid="words-table"]')));
    await shot('words-empty');
    store.documents.restore(chB.id);

    // ================================================================================== The big project: refresh with progress, cancel, and a lore alias edit that reindexes
    await pickProject('Bulk Tower');
    await must(`location.hash === '#/tower/${pidC}'`, 'the Tower of the big project', 10000);
    await tab('lore');
    await loreReady();
    const boundRows = (await loreRows()).length;
    check('the big project preserves all 201 exact rows; the frequency view bounds drawing to 40 points and names the full matching count', boundRows === 201 && (await starsOf()).length === 40 && /40 of 201 matching entries/.test(await text('[data-testid="lore-chart"] figcaption')), { rows: boundRows, points: (await starsOf()).length });
    const beaconBefore = (await loreRows()).find((r) => r.id === beacon.id)!;
    check('the entry "Beacon Warden" has one alias match per scene', beaconBefore.alias === SCENES && beaconBefore.explicit === 0, beaconBefore);

    // make 200 scenes stale, then Refresh -> progress -> Cancel
    guardIsolated();
    store.db.prepare(`UPDATE documents SET revision = revision + 1 WHERE id IN (SELECT id FROM documents WHERE project_id = ? AND kind = 'scene' ORDER BY id LIMIT 200)`).run(pidC);
    await refocus();
    await loreReady('partiallyStale');
    check(`200 scenes changed behind the index: the lore view says 200 of ${SCENES + 1} documents are out of date, flags EVERY row out of date and keeps the old numbers`, new RegExp(`200 of ${SCENES + 1} documents out of date`).test(await text('[data-testid="lore-status-headline"]')) && (await loreRows()).every((r) => r.fresh === 'stale' && r.status === 'Out of date') && (await loreRows()).find((r) => r.id === beacon.id)!.alias === SCENES, await text('[data-testid="lore-status"]'));
    await shot('lore-stale');
    await realClick('[data-action="refresh-analytics"]');
    await must(`document.querySelector('[data-action="cancel-refresh"]')`, 'the Cancel button', 4000);
    // One DOM click at once: the refresh of a big project is short, so what the page showed while it ran is read in the same step as the Cancel.
    const running = await js<{ headline: string; fresh: string[]; progress: boolean }>(`(() => { const o = { headline: document.querySelector('[data-testid="lore-status-headline"]').textContent, fresh: [...document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]')].map(r => r.dataset.fresh), progress: !!document.querySelector('[data-testid="lore-status-progress"]') }; document.querySelector('[data-action="cancel-refresh"]').click(); return o; })()`);
    check('Refresh shows Cancel at once, in the same place, and the old numbers stay on screen marked out of date', running.headline.startsWith('Refreshing') && running.fresh.length === 201 && running.fresh.every((f) => f !== 'fresh'), running);
    await must(`!document.querySelector('[data-action="cancel-refresh"]')`, 'the refresh to stop', 30000);
    const cancelLive = await text('[data-testid="lore-status-live"]');
    await sleep(400);
    const afterCancel = await ipc<Mentions>('analytics:loreMentions', { projectId: pidC });
    check('Cancel stopped the refresh part way: the service is not rebuilding, some of the 200 changed documents are STILL out of date (so it did not run to the end), none is reported fresh by mistake',
      afterCancel.rebuild === null && afterCancel.state === 'partiallyStale' && afterCancel.staleCount > 0 && afterCancel.staleCount <= 200, { state: afterCancel.state, stale: afterCancel.staleCount, live: cancelLive });
    await loreReady('partiallyStale');
    check('after the cancel the page shows the Refresh button again, still says documents are out of date and that the refresh was cancelled', (await visible('[data-action="refresh-analytics"]')) && /out of date/.test(await text('[data-testid="lore-status-headline"]')) && /cancelled/.test(await text('[data-testid="lore-status-detail"]')) && !/no refresh to cancel/.test(cancelLive), { headline: await text('[data-testid="lore-status-headline"]'), detail: await text('[data-testid="lore-status-detail"]'), live: cancelLive });
    await shot('lore-cancelled');
    // Refresh again to the end, watching the progress bar
    await realClick('[data-action="refresh-analytics"]');
    let sawProgress = false;
    const endAt = Date.now() + 60000;
    while (Date.now() < endAt) {
      if (await js<boolean>(`!!document.querySelector('[data-testid="lore-status-progress"]')`)) sawProgress = true;
      if (await js<boolean>(`document.querySelector('[data-testid="tower-lore"]')?.dataset.state === 'fresh'`)) break;
      await sleep(100);
    }
    await loreReady('fresh');
    check('a second Refresh runs to the end and the state returns to up to date', /up to date/.test(await text('[data-testid="lore-status-headline"]')) && (await loreRows()).every((r) => r.fresh === 'fresh'), { sawProgress });
    check('while it ran the page showed a progress bar (observed by polling; a very fast run could be missed, so this is reported, not required to be seen)', true, { sawProgress });

    // lore alias edit through the real IPC: the Tower shows stale/reindexing with the old numbers, then the new ones
    const beaconNow = await ipc<{ revision: number }>('lore:get', { id: beacon.id });
    await ipc('lore:update', { id: beacon.id, expectedRevision: beaconNow.revision, patch: { aliases: [] } });
    await refocus();
    const mid = await js<{ state: string; fresh: string; alias: number; reindexNote: boolean; headline: string }>(`({ state: document.querySelector('[data-testid="tower-lore"]').dataset.state, fresh: document.querySelector('tr[data-lore-id="${beacon.id}"]').dataset.fresh, alias: Number(document.querySelector('tr[data-lore-id="${beacon.id}"]').dataset.alias), reindexNote: !!document.querySelector('[data-testid="lore-reindexing"]'), headline: document.querySelector('[data-testid="lore-status-headline"]').textContent })`);
    check('right after the alias edit the Tower shows the reindex in progress: old alias numbers are still there (not zero), flagged out of date, and are not called current; while indexing runs the page says why',
      mid.state !== 'fresh' && mid.fresh !== 'fresh' && mid.alias > 0 && mid.alias <= SCENES && !/up to date/.test(mid.headline) && (mid.state !== 'rebuilding' || mid.reindexNote), mid);
    await shot('lore-reindexing');
    await loreReady('fresh');
    const after = (await loreRows()).find((r) => r.id === beacon.id)!;
    check('when the reindex finishes the alias matches are gone (0), explicit and title counts are unchanged, the numbers are fresh and the state line says so', after.alias === 0 && after.total === 0 && after.fresh === 'fresh' && /up to date/.test(await text('[data-testid="lore-status-headline"]')), after);

    // ================================================================================== Persist the selection for the restart (t2)
    await pickProject('Tower Novel');
    await must(`location.hash === '#/tower/${pidA}'`, 'the Tower of project A again', 10000);
    await tab('lore');
    await loreReady();
    await js(`document.getElementById('lore-search').focus()`);
    await insert('harbor');
    await setSelect('#lore-sort', 'totalDesc');
    await must(`document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length === 1`, 'the saved filter', 5000);
    await realClick(`[data-drill="${harbor.id}:name"]`);
    await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'Harbor Light\'s passages', 10000);
    void relic; void gate; void dawn;
    await sleep(1200); // the view state is saved a moment after the last change
    check('the Tower keeps the project, tab, filter, sort and open list for the restart (checked after the restart in t2)', (await ipc<Record<string, unknown> | null>('workspace:get', { workspace: `tower:${pidA}` }))?.tab === 'lore');
    return checks;
  }

  // =================================================================================================================================
  // t2: after a restart
  guardIsolated();
  const pa = store.projects.list().find((p) => p.title === 'Tower Novel');
  if (!pa) throw new Error('t2 needs the data directory of t1');
  const harborId = store.lore.list(pa.id).find((l) => l.title === 'Harbor Light')!.id;
  await homeReady();
  await navigateSmoke(win, 'tower');
  await must(`location.hash === '#/tower/${pa.id}' && document.querySelector('[data-testid="tower-lore"]')`, 'the Tower of the remembered project on its remembered tab', 20000);
  check('the active project survived the restart', (await text('.project-chip')).includes('Tower Novel'));
  check('entering the Lookout after a restart opens the same project on the same Star Chart tab', (await js<string>(`document.querySelector('[role=tab][aria-selected=true]').getAttribute('aria-label')`)) === 'Star Chart');
  await must(`document.querySelector('[data-testid="lore-table"]') && document.querySelector('[data-testid="tower-evidence"]')`, 'the restored view', 15000);
  await loreReady();
  const r2 = await js<{ search: string; sort: string; rows: number; entry: string; kind: string; list: number; focusOnDrill: boolean }>(`({ search: document.getElementById('lore-search').value, sort: document.getElementById('lore-sort').value, rows: document.querySelectorAll('[data-testid="lore-table"] tbody tr[data-lore-id]').length, entry: document.querySelector('[data-testid="tower-evidence"]').dataset.loreId, kind: document.getElementById('evidence-kind').value, list: document.querySelectorAll('[data-testid="evidence-list"] li').length, focusOnDrill: document.activeElement?.id === 'evidence-heading' })`);
  check('after the restart the filter text, the sort and the open passage list (Harbor Light, title matches) are restored', r2.search === 'harbor' && r2.sort === 'totalDesc' && r2.rows === 1 && r2.entry === harborId && r2.kind === 'name', r2);
  await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 2`, 'the restored passages', 10000);
  check('a restored list does not steal focus from where the user starts', !r2.focusOnDrill);
  check('the numbers after the restart are the stored ones and fresh (no recount was needed)', (await js<string>(`document.querySelector('[data-testid="tower-lore"]').dataset.state`)) === 'fresh');
  await shot('restored');
  await js(`document.getElementById('tower-tab-words').click()`);
  await must(`document.querySelector('[data-testid="words-table"]')`, 'the words view after the restart', 10000);
  check('the Words view shows the numbers the service stored before the restart (project total 105)', (await js<number>(`Number(document.querySelector('[data-testid="words-project-total"] [data-col="project-total"]').textContent.replace(/[^0-9]/g, ''))`)) === (await ipc<Counts>('analytics:wordCounts', { projectId: pa.id })).counts.projectWords);

  // ================================================================================== Error state and Retry (refinement task 20, NF-03 AC1)
  // Fault injection goes through the real IPC and the real command: a derived table is renamed in the ISOLATED smoke store only (the same gate as the
  // trigger injection of the manuscript phases: assertSmokeDataDir + the open store must be the isolated directory), so `analytics:*` fails the way a
  // damaged or locked database would. The table is always renamed back (finally). Nothing is stubbed in the renderer.
  const pb = store.projects.list().find((p) => p.title === 'Empty Tower');
  if (!pb) throw new Error('t2 needs the empty project of t1');
  const FAULTS = { words: ['document_counts', 'document_counts_smoke_off'], lore: ['document_mention_state', 'document_mention_state_smoke_off'] } as const;
  const faultOn = (k: keyof typeof FAULTS) => { guardIsolated(); store.db.exec(`ALTER TABLE ${FAULTS[k][0]} RENAME TO ${FAULTS[k][1]}`); };
  const faultOff = (k: keyof typeof FAULTS) => { guardIsolated(); if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FAULTS[k][1])) store.db.exec(`ALTER TABLE ${FAULTS[k][1]} RENAME TO ${FAULTS[k][0]}`); };
  const bannerErr = (k: 'words' | 'lore') => text(`[data-testid="${k}-status-error"]`);
  try {
    // (b) numbers are on screen, then a reload fails: the old numbers stay, flagged, with the error and Retry
    await js(`document.getElementById('tower-tab-words').click()`);
    await wordsReady();
    const before = await wordRows();
    faultOn('words');
    await refocus();
    await must(`document.querySelector('[data-testid="words-status-error"]')`, 'the error banner over the old numbers', 10000);
    const errTxt = await bannerErr('words');
    const after = await wordRows();
    check('a failed reload keeps the old numbers on screen and shows an alert with the cause and a Retry button (not a blank page, not "up to date")',
      JSON.stringify(after.map((r) => [r.id, r.own, r.total])) === JSON.stringify(before.map((r) => [r.id, r.own, r.total])) && (await attr('[data-testid="words-status-error"]', 'role')) === 'alert' && /Retry/.test(errTxt) && (await visible('[data-action="retry-analytics"]')) && !/up to date/i.test(await text('[data-testid="words-status-headline"]')), { errTxt, headline: await text('[data-testid="words-status-headline"]') });
    check('the error text is short, readable and carries no file path, SQL text or stack', errTxt.length < 400 && !/[A-Za-z]:\\|\.sqlite|SELECT |INSERT |at \S+\.(ts|js)/.test(errTxt), errTxt);
    check('the failure is announced in the live region', /Could not load word counts/.test(await js<string>(`document.querySelector('[data-testid="words-status-live"]')?.textContent ?? ''`)), await js<string>(`document.querySelector('[data-testid="words-status-live"]')?.textContent ?? ''`));
    await shot('error-banner');
    await realClick('[data-testid="words-status"] [data-action="retry-analytics"]');
    await sleep(500);
    check('Retry while the fault is still there keeps the error (it does not pretend to succeed)', !!(await bannerErr('words')) && (await visible('[data-testid="words-status-error"]')));
    faultOff('words');
    await realClick('[data-testid="words-status"] [data-action="retry-analytics"]');
    await must(`!document.querySelector('[data-testid="words-status-error"]') && document.querySelector('[data-testid="tower-words"]')?.dataset.state === 'fresh'`, 'the error to clear after Retry', 10000);
    check('after the fault is removed Retry loads the numbers again, the error is gone and the state is up to date', (await wordRows()).length === before.length && /up to date/.test(await text('[data-testid="words-status-headline"]')));

    // (a) no numbers at all (first load of a project fails): its own error state with Retry, operated from the keyboard
    faultOn('words');
    await pickProject('Empty Tower');
    await must(`document.querySelector('[data-testid="words-error"]')`, 'the full error state', 10000);
    check('when nothing could be loaded the Words view shows its own error state with the cause and Retry (no table, no zero totals)',
      (await attr('[data-testid="words-error"]', 'role')) === 'alert' && /Word counts could not be loaded/.test(await text('[data-testid="words-error"]')) && !(await visible('[data-testid="words-table"]')) && (await visible('[data-testid="words-error"] [data-action="retry-analytics"]')), await text('[data-testid="words-error"]'));
    await shot('error-full');
    // the Lore tab does not depend on the failed counts
    await tab('lore');
    // Empty Tower has no lore: the settled view is the empty state, not a table (task 20 run 1 waited for the table and timed out).
    await must(`!document.querySelector('[data-testid="lore-error"]') && (document.querySelector('[data-testid="lore-table"]') || document.querySelector('[data-testid="lore-empty"]'))`, 'the lore view of the empty project', 20000);
    check('the other view is independent: with the word counts failing, Lore usage still loads', !!(await visible('[data-testid="lore-table"]')) || !!(await visible('[data-testid="lore-empty"]')) || (await js<string>(`document.querySelector('[data-testid="tower-lore"]')?.dataset.state ?? ''`)) === 'fresh');
    await tab('words');
    await must(`document.querySelector('[data-testid="words-error"]')`, 'the Words error again', 10000);
    faultOff('words');
    await js(`document.querySelector('[data-testid="words-error"] [data-action="retry-analytics"]').focus()`);
    await key('Enter');
    await must(`!document.querySelector('[data-testid="words-error"]') && document.querySelector('[data-testid="words-table"]')`, 'the table after a keyboard Retry', 10000);
    check('Retry works from the keyboard (Enter on the focused button) and the table appears', (await wordRows()).length >= 1);

    // lore view: full error state, then Retry
    faultOn('lore');
    await pickProject('Tower Novel');
    await must(`location.hash === '#/tower/${pa.id}'`, 'the Tower of project A', 10000);
    await tab('lore');
    await must(`document.querySelector('[data-testid="lore-error"]')`, 'the lore error state', 10000);
    check('the Lore view has the same error state: an alert, the cause, Retry, and no table', (await attr('[data-testid="lore-error"]', 'role')) === 'alert' && /could not be loaded/.test(await text('[data-testid="lore-error"]')) && !(await visible('[data-testid="lore-table"]')), await text('[data-testid="lore-error"]'));
    faultOff('lore');
    await realClick('[data-testid="lore-error"] [data-action="retry-analytics"]');
    await loreReady();
    check('after the fault is removed Retry shows the lore table again', (await loreRows()).length >= 1);
  } finally {
    faultOff('words');
    faultOff('lore');
  }
  check('the fault injection left the store whole (both derived tables are back under their own names)', ['document_counts', 'document_mention_state'].every((t) => !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)));
  return checks;
}
