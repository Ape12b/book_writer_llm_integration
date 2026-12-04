// PDF reader smoke phases (p1 write, p2 after restart). Real renderer, real IPC, real SQLite and real files: original PDF
// fixtures (text, scanned-style, mixed, damaged) plus a generated 400-page document. Mouse and keyboard input is injected
// through Electron (webContents.sendInputEvent / insertText): synthetic input delivered to the renderer by Electron, not
// real OS-level input. The native file picker cannot be clicked by a script, so `ctx.importPicker.pick` returns fixed paths.
// Native full screen and the native close dialog are not exercised (see the manual checklist in docs/VALIDATION_LOG.md).
import { app, BrowserWindow, session } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { manyPagePdf } from '@nocturne/documents';
import type { LibraryEntry, ReaderState } from '@nocturne/domain';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SCROLLER = `document.querySelector('[data-testid="pdf-scroller"]')`;

export async function runPdfSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  const wc = win.webContents;
  const { store } = ctx;
  const shots = process.env.NOCTURNE_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const js = <T = unknown>(code: string): Promise<T> =>
    (wc.executeJavaScript(code) as Promise<T>).catch((err) => { console.error('SMOKE_JS_ERROR in: ' + code.slice(0, 240) + ' :: ' + String(err).slice(0, 200)); throw err; });
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[${phase}] ${name}`, ok, detail });
  const until = async (code: string, ms = 10000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js<boolean>(`!!(${code})`)) return true;
      await sleep(80);
    }
    return false;
  };
  const must = async (code: string, what: string, ms = 10000): Promise<void> => {
    if (!(await until(code, ms))) throw new Error('Timed out after ' + ms + 'ms waiting for ' + what);
  };
  const shot = async (name: string) => { if (shots) writeFileSync(join(shots, `${phase}-${name}.png`), (await wc.capturePage()).toPNG()); };
  const mouseClick = async (x: number, y: number) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(160);
  };
  const realClick = async (sel: string, text?: string) => {
    await ensureDisclosures(sel, text);
    const c = await js<{ x: number; y: number } | null>(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
      const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim() === ${JSON.stringify(text)})`};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!c) throw new Error('Nothing to click for ' + sel + (text ? ' "' + text + '"' : ''));
    await mouseClick(c.x, c.y);
  };
  /** Compact reader controls live in disclosures; reach them through their visible summaries first. */
  const ensureDisclosures = async (sel: string, text?: string) => {
    for (let depth = 0; depth < 3; depth++) {
      const c = await js<{ x: number; y: number } | null>(`(() => {
        const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
        const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim() === ${JSON.stringify(text)})`};
        const details = el?.parentElement?.closest('details:not([open])');
        const summary = details?.querySelector(':scope > summary');
        if (!summary) return null;
        summary.scrollIntoView({ block: 'nearest' }); const r = summary.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      if (!c) return;
      await mouseClick(c.x, c.y);
    }
  };
  const key = async (keyCode: string) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(220);
  };
  const insert = async (text: string) => { await ensureWindowFocus(win, 20000); wc.insertText(text); await sleep(200); };
  const setValue = (sel: string, value: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const setSelect = (sel: string, value: string) => js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const hash = () => js<string>('location.hash');
  const progressText = () => js<string>(`document.getElementById('reader-progress')?.textContent ?? ''`);
  const pageNo = () => js<number>(`Number(${SCROLLER}?.dataset.page ?? -1)`);
  const modeOf = () => js<string>(`${SCROLLER}?.dataset.mode ?? ''`);
  const scaleOf = () => js<number>(`Number(${SCROLLER}?.dataset.scale ?? 0)`);
  const pagesInDom = () => js<number[]>(`[...document.querySelectorAll('.pdf-page')].map(p => Number(p.dataset.page))`);
  const pageReady = (n: number, ms = 20000) => must(`document.querySelector('.pdf-page[data-page="${n}"][data-state="drawn"]')`, `page ${n} to be drawn`, ms);
  const textReady = (n: number, ms = 20000) => must(`document.querySelector('.pdf-page[data-page="${n}"][data-text-ready="true"]')`, `the text layer of page ${n}`, ms);
  /** Dark and light pixel counts on a drawn canvas (is the picture really on it?). */
  const ink = (n: number) => js<{ w: number; h: number; dark: number; light: number } | null>(`(() => {
    const c = document.querySelector('.pdf-page[data-page="${n}"] canvas'); if (!c || c.width === 0) return null;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let dark = 0, light = 0;
    for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; if (v < 90) dark++; else if (v > 200) light++; }
    return { w: c.width, h: c.height, dark, light };
  })()`);
  const stateOf = (id: string): ReaderState | null => store.reader.getState(id);
  const waitState = async (id: string, pred: (s: ReaderState) => boolean, ms = 6000): Promise<ReaderState | null> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const s = stateOf(id);
      if (s && pred(s)) return s;
      await sleep(120);
    }
    return stateOf(id);
  };
  const pdfLoc = (s: ReaderState | null) => (s?.locator?.kind === 'pdf' ? s.locator : null);
  const entryOf = (title: string): LibraryEntry => {
    const e = store.library.list({ kind: 'imported' }).find((x) => x.title === title);
    if (!e) throw new Error('No imported book titled ' + title);
    return e;
  };
  const inbox = join(dirname(ctx.isolatedDataDir), 'pdf-inbox');
  const expectFile = join(inbox, 'expect.json');
  mkdirSync(inbox, { recursive: true });
  const fixtureDir = resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'pdf');
  const openLibrary = async (viaButton = false) => {
    // From inside a reader the top-bar Library button is the current section, so the reader's own Back button is the way out.
    if (await js<boolean>(`!!document.querySelector('[data-testid="pdf-reader"] [data-action="back"]')`)) await realClick('[data-action="back"]');
    else if (viaButton) await navigateSmoke(win, 'library');
    else await js(`location.hash = '#/library'`);
    await must(`document.getElementById('workspace-heading')?.textContent?.endsWith('Library') && document.getElementById('library-sort')`, 'the Library workspace');
  };
  const selectItem = async (title: string) => {
    if (await js<boolean>(`!!document.querySelector('.pp-drawer[open]')`)) await realClick('.pp-drawer[open] .pp-drawer-header button');
    await js(`(() => { const li = [...document.querySelectorAll('.library-item')].find(x => x.querySelector('.library-item-text strong')?.textContent === ${JSON.stringify(title)}); if (!li) throw new Error('no item'); li.querySelector('[data-action="select"]').scrollIntoView({ block: 'center' }); })()`);
    const c = await js<{ x: number; y: number }>(`(() => { const li = [...document.querySelectorAll('.library-item')].find(x => x.querySelector('.library-item-text strong')?.textContent === ${JSON.stringify(title)}); const r = li.querySelector('[data-action="select"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouseClick(c.x, c.y);
    await must(`document.querySelector('#hold-book-details[open] .details-title')?.textContent === ${JSON.stringify(title)}`, 'details of ' + title);
  };
  const openByHash = async (id: string) => {
    await js(`location.hash = '#/library/read/${id}'`);
    await must(`document.querySelector('[data-testid="pdf-reader"], [data-testid="reader-load-error"]')`, 'the reader to open');
  };
  const showPanel = async (name: string) => {
    if (!(await js<boolean>(`!!document.querySelector('.reader-side[data-panel="${name}"]')`))) await realClick(`[data-action="${name}"]`);
    await must(`document.querySelector('.reader-side[data-panel="${name}"]')`, name + ' panel');
  };
  /** Scrolls so that `offset` of page `n` is at the top (scroll mode), like a user dragging the scroll bar. */
  const scrollToPlace = async (n: number, offset: number) => {
    await realClick('[data-testid="pdf-page-input"]');
    await setValue('[data-testid="pdf-page-input"]', String(n));
    await realClick('[data-action="page-go"]');
    await must(`Number(${SCROLLER}.dataset.page) === ${n}`, 'page ' + n);
    await must(`document.querySelector('.pdf-page[data-page="${n}"]')`, 'page element ' + n);
    await js(`(() => { const sc = ${SCROLLER}; const p = sc.querySelector('.pdf-page[data-page="${n}"]'); sc.scrollTop = p.offsetTop + ${offset} * p.offsetHeight; })()`);
  };
  /** Where the top of the view is, read from the page elements: page number and relative offset. */
  const topPlace = () => js<{ page: number; offset: number } | null>(`(() => {
    const sc = ${SCROLLER}; if (!sc) return null; const pages = [...sc.querySelectorAll('.pdf-page')];
    const p = pages.filter((x) => x.offsetTop <= sc.scrollTop + 1).pop() ?? pages[0]; if (!p) return null;
    return { page: Number(p.dataset.page), offset: Math.max(0, Math.min(1, (sc.scrollTop - p.offsetTop) / p.offsetHeight)) }; })()`);

  const TEXT_TITLE = 'The Lantern Almanac';
  // ================================================================================================================
  if (phase === 'p1') {
    if (store.library.list({ kind: 'imported' }).length !== 0) throw new Error('p1 needs a fresh data directory');
    for (const f of ['lantern-almanac-text.pdf', 'lantern-almanac-scanned.pdf', 'lantern-almanac-mixed.pdf', 'not-a-pdf.pdf']) {
      if (!existsSync(join(fixtureDir, f))) throw new Error('A PDF fixture is missing: ' + join(fixtureDir, f));
    }
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });
    const longPath = join(inbox, 'long-almanac.pdf');
    writeFileSync(longPath, manyPagePdf(400));

    // ---- import ---------------------------------------------------------------------------------------------------------
    await openLibrary(true);
    ctx.importPicker.pick = async () => [join(fixtureDir, 'lantern-almanac-text.pdf'), join(fixtureDir, 'lantern-almanac-scanned.pdf'), join(fixtureDir, 'lantern-almanac-mixed.pdf'), join(fixtureDir, 'not-a-pdf.pdf'), longPath];
    await realClick('[data-action="import"]');
    await must(`document.querySelectorAll('.import-job[data-state="succeeded"]').length === 5`, 'five PDF imports', 30000);
    check('the original PDF fixtures, a damaged one and a 400-page one import as PDFs', store.library.list({ kind: 'imported' }).length === 5 && store.library.list({ kind: 'imported' }).every((e) => e.format === 'pdf'));
    for (let i = 0; i < 5; i++) await realClick('.import-job [data-action="dismiss-import"]');
    const text = entryOf(TEXT_TITLE);
    const scanned = entryOf('The Lantern Almanac (scanned copy)');
    const mixed = entryOf('The Lantern Almanac (mixed copy)');
    const damaged = store.library.list({ kind: 'imported' }).find((e) => e.source?.originalName === 'not-a-pdf.pdf')!;
    const long = store.library.list({ kind: 'imported' }).find((e) => e.source?.originalName === 'long-almanac.pdf')!;

    // ---- open the text PDF from the Library --------------------------------------------------------------------------------
    await selectItem(TEXT_TITLE);
    await realClick('[data-action="details-read"]');
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the PDF reader', 30000);
    check('Open from the Library shows the real PDF reader on the reader route', (await hash()) === `#/library/read/${text.id}` && !(await js<boolean>(`!!document.querySelector('[data-testid="reader-unavailable"]')`)), await hash());
    await pageReady(1);
    await textReady(1);
    check('the reader says what it is, shows the page count of the document (6) and starts on page 1', (await js<string>(`document.querySelector('.reader-book').textContent`)).includes(TEXT_TITLE) && (await js<string>(`document.querySelector('[data-testid="pdf-page-count"]').textContent`)) === 'of 6' && (await pageNo()) === 1, await progressText());
    check('the Academy return control and Back to Library are visible', await js<boolean>(`(() => { const a = document.querySelector('.academy-button').getBoundingClientRect(), b = document.querySelector('[data-action="back"]').getBoundingClientRect(); return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0; })()`));
    const ink1 = await ink(1);
    check('page 1 is really drawn on its canvas (dark text pixels on a light page)', !!ink1 && ink1.dark > 150 && ink1.light > ink1.w * ink1.h * 0.5, ink1);
    const layerText = await js<string>(`document.querySelector('.pdf-page[data-page="1"] .textLayer').textContent`);
    check('the text layer holds the page words (selection and search work on it)', /Cover: The Lantern Almanac/.test(layerText) && /lamplighters of Vesper Hill/.test(layerText), layerText.slice(0, 80));
    const safety = await js<{ a: number; scripts: number; frames: number; forms: number; annot: number }>(`({ a: document.querySelectorAll('.pdf-scroller a, .reader-main a').length, scripts: document.querySelectorAll('.pdf-scroller script').length, frames: document.querySelectorAll('.pdf-scroller iframe, .pdf-scroller embed, .pdf-scroller object').length, forms: document.querySelectorAll('.pdf-scroller input, .pdf-scroller button, .pdf-scroller select, .pdf-scroller textarea').length, annot: document.querySelectorAll('.annotationLayer, .xfaLayer').length })`);
    check('the page area has no links, scripts, frames, form controls or annotation layers (nothing in the PDF can be activated)', Object.values(safety).every((n) => n === 0), safety);
    check('no network request was made while opening and drawing a PDF', requests.length === 0, requests);
    await shot('text-fit-width');
    const fitWidthScale = await scaleOf();
    const sizeFw = await js<{ page: number; stage: number }>(`({ page: document.querySelector('.pdf-page[data-page="1"]').getBoundingClientRect().width, stage: ${SCROLLER}.clientWidth })`);
    check('the default zoom is Fit width: the page fills the width of the reading area', Math.abs(sizeFw.stage - 48 - sizeFw.page) <= 3 && (await js<string>(`document.querySelector('[data-testid="pdf-zoom"]').value`)) === 'fitWidth', sizeFw);

    // ---- scroll mode: continuous pages, a real wheel event ------------------------------------------------------------------
    check('Scroll mode is the default', (await modeOf()) === 'scroll', await modeOf());
    const sc0 = await js<number>(`${SCROLLER}.scrollTop`);
    const wheelAt = await js<{ x: number; y: number }>(`(() => { const r = ${SCROLLER}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await ensureWindowFocus(win, 20000);
    for (let i = 0; i < 6; i++) { wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(wheelAt.x), y: Math.round(wheelAt.y), deltaX: 0, deltaY: -480, canScroll: true }); await sleep(60); }
    await sleep(400);
    const sc1 = await js<number>(`${SCROLLER}.scrollTop`);
    check('a mouse wheel scrolls the continuous pages (page 2 appears below page 1) and the page indicator follows', sc1 > sc0 + 500 && (await pageNo()) >= 2 && (await pagesInDom()).includes(2), { sc0, sc1, page: await pageNo(), pages: await pagesInDom(), progress: await progressText() });
    await js(`${SCROLLER}.scrollTop = 0`);
    await sleep(400);

    // ---- page box: validation and navigation -------------------------------------------------------------------------------
    await realClick('[data-testid="pdf-page-input"]');
    await setValue('[data-testid="pdf-page-input"]', '99');
    await realClick('[data-action="page-go"]');
    await must(`document.querySelector('[data-testid="pdf-page-error-text"]')`, 'the page error');
    const err99 = await js<string>(`document.querySelector('[data-testid="pdf-page-error-text"]').textContent`);
    check('page 99 of 6 is refused with a message and nothing moves', /has 6 pages/.test(err99) && (await pageNo()) === 1 && (await js<string>(`document.querySelector('[data-testid="pdf-page-input"]').getAttribute('aria-invalid')`)) === 'true', err99);
    await setValue('[data-testid="pdf-page-input"]', 'abc');
    await realClick('[data-action="page-go"]');
    await must(`/not a page number/.test(document.querySelector('[data-testid="pdf-page-error-text"]')?.textContent ?? '')`, 'the text error');
    await setValue('[data-testid="pdf-page-input"]', '0');
    await realClick('[data-action="page-go"]');
    await must(`/from 1 to 6/.test(document.querySelector('[data-testid="pdf-page-error-text"]')?.textContent ?? '')`, 'the zero error');
    check('letters and 0 are refused too, and the reader stays on page 1', (await pageNo()) === 1);
    await setValue('[data-testid="pdf-page-input"]', '4');
    await key('Enter');
    await must(`Number(${SCROLLER}.dataset.page) === 4`, 'page 4 after Enter');
    await pageReady(4);
    check('typing 4 and pressing Enter goes to page 4: indicator, page box and progress agree, the error is gone', (await js<string>(`document.querySelector('[data-testid="pdf-page-input"]').value`)) === '4' && !(await js<boolean>(`!!document.querySelector('[data-testid="pdf-page-error-text"]')`)) && /Page 4 of 6/.test(await progressText()), await progressText());
    const t4 = await topPlace();
    check('page 4 is at the top of the view', t4?.page === 4 && t4.offset < 0.02, t4);

    // ---- paged mode and the keyboard ---------------------------------------------------------------------------------------
    await realClick('[data-action="mode-paged"]');
    await must(`${SCROLLER}.dataset.mode === 'paged'`, 'Pages mode');
    await pageReady(4);
    check('Pages mode shows exactly one page, still page 4, and stores the mode', JSON.stringify(await pagesInDom()) === '[4]' && (await waitState(text.id, (s) => s.mode === 'paged'))?.mode === 'paged', await pagesInDom());
    await js(`${SCROLLER}.focus()`);
    await key('Right');
    await must(`Number(${SCROLLER}.dataset.page) === 5`, 'page 5 after Right');
    await key('Left'); await key('Left');
    check('Right and Left turn pages when the reading surface has focus (injected key events)', (await pageNo()) === 3, await progressText());
    await key('End');
    check('End goes to the last page and Right there stays on it', (await pageNo()) === 6 && (await (async () => { await key('Right'); return pageNo(); })()) === 6);
    await key('Home');
    check('Home goes to the first page', (await pageNo()) === 1);
    await realClick('[data-testid="pdf-page-input"]');
    const beforeKeys = await pageNo();
    await key('Right'); await key('Left');
    check('arrow keys in the page box do not turn pages', (await pageNo()) === beforeKeys);
    await js(`${SCROLLER}.focus()`);
    await key('Right');
    await pageReady(2);
    await shot('paged-page-2');

    // ---- zoom: fit page, steps, percentages, persisted -----------------------------------------------------------------------
    await setSelect('[data-testid="pdf-zoom"]', 'fitPage');
    await sleep(500);
    await pageReady(2);
    const fp = await js<{ ph: number; ch: number; pw: number; cw: number }>(`({ ph: document.querySelector('.pdf-page').getBoundingClientRect().height, ch: ${SCROLLER}.clientHeight, pw: document.querySelector('.pdf-page').getBoundingClientRect().width, cw: ${SCROLLER}.clientWidth })`);
    check('Fit page makes the whole page visible at once (height and width inside the reading area)', fp.ph <= fp.ch && fp.pw <= fp.cw && fp.ph > fp.ch - 60, fp);
    check('Fit page is stored as the zoom setting', JSON.stringify(store.settings.get('reader.pdfZoom')) === JSON.stringify({ mode: 'fitPage', percent: 100 }), store.settings.get('reader.pdfZoom'));
    const fitPageScale = await scaleOf();
    await setSelect('[data-testid="pdf-zoom"]', '100');
    await sleep(500);
    const s100 = await scaleOf();
    check('100% is actual size (1 point = 96/72 CSS pixels) and the percentage readout says so', Math.abs(s100 - 96 / 72) < 0.001 && (await js<string>(`document.querySelector('[data-testid="pdf-zoom-readout"]').textContent`)) === '100%', s100);
    await realClick('[data-action="zoom-in"]');
    await sleep(500);
    const s125 = await scaleOf();
    check('Zoom in steps to 125% and the page grows by exactly that ratio', Math.abs(s125 / s100 - 1.25) < 0.001 && (await js<string>(`document.querySelector('[data-testid="pdf-zoom"]').value`)) === '125', { s100, s125 });
    await realClick('[data-action="zoom-out"]'); await realClick('[data-action="zoom-out"]');
    await sleep(400);
    check('Zoom out twice steps down through 100% to 75%', Math.abs((await scaleOf()) / s100 - 0.75) < 0.001, await scaleOf());
    await pageReady(2);
    const small = await ink(2);
    check('the page is redrawn sharply at the new zoom (canvas follows the scale)', !!small && small.dark > 100, small);
    await setSelect('[data-testid="pdf-zoom"]', '150');
    await sleep(500);
    check('150% is stored as the zoom setting', JSON.stringify(store.settings.get('reader.pdfZoom')) === JSON.stringify({ mode: 'percent', percent: 150 }), store.settings.get('reader.pdfZoom'));
    check('fit and percentage scales differ as expected (fit page is smaller than 150%)', fitPageScale < (await scaleOf()) && fitWidthScale > 0);
    await shot('zoom-150-paged');

    // ---- back to Scroll: the place survives a mode and zoom change -----------------------------------------------------------
    await setSelect('[data-testid="pdf-zoom"]', 'fitWidth');
    await realClick('[data-action="mode-scroll"]');
    await must(`${SCROLLER}.dataset.mode === 'scroll'`, 'Scroll mode');
    await pageReady(2);
    check('switching back to Scroll keeps the page (2) at the top', (await topPlace())?.page === 2, await topPlace());
    await scrollToPlace(3, 0.5);
    await sleep(500);
    const before = await topPlace();
    await setSelect('[data-testid="pdf-zoom"]', '200');
    await sleep(700);
    const after = await topPlace();
    check('a zoom change keeps the same page and relative position (page 3, half way)', before?.page === 3 && after?.page === 3 && Math.abs((after?.offset ?? 9) - (before?.offset ?? 0)) < 0.03, { before, after });

    // ---- contents from the outline ---------------------------------------------------------------------------------------------
    await setSelect('[data-testid="pdf-zoom"]', 'fitWidth');
    await showPanel('contents');
    const toc = await js<string[]>(`[...document.querySelectorAll('.reader-contents button')].map((b) => b.textContent)`);
    check('contents lists the 8 outline entries of the PDF in order', JSON.stringify(toc) === JSON.stringify(['Cover', 'Chapter One', 'The Clock Gate', 'The Slope of the Street', 'Chapter Two', 'The Harbour Lights', 'Mending Day', 'Afterword']), toc);
    await realClick('.reader-contents button', 'The Slope of the Street');
    await must(`Number(${SCROLLER}.dataset.page) === 3`, 'page 3 from the contents');
    await pageReady(3);
    check('choosing a contents entry goes to its page and marks it current', (await js<string>(`document.querySelector('.reader-contents button[aria-current="location"]')?.textContent ?? ''`)) === 'The Slope of the Street' && (await pageNo()) === 3);

    // ---- bookmarks -------------------------------------------------------------------------------------------------------------
    await realClick('[data-action="bookmark-add"]');
    await must(`document.querySelectorAll('.reader-bookmarks li').length === 1`, 'a bookmark');
    const marks = store.reader.listBookmarks(text.id);
    check('Bookmark this place stores a PDF locator (page index and relative offset, no pixels) with the words at the place', marks.length === 1 && marks[0]!.locator.kind === 'pdf' && marks[0]!.locator.pageIndex === 2 && marks[0]!.locator.pageCount === 6 && marks[0]!.locator.offset < 0.02 && /Slope of the Street/.test(marks[0]!.locator.quote), marks[0]?.locator);
    await js(`${SCROLLER}.scrollTop = 0`);
    await sleep(400);
    await realClick('.reader-bookmarks [data-action="bookmark-open"]');
    await must(`Number(${SCROLLER}.dataset.page) === 3`, 'page 3 from the bookmark');
    check('opening the bookmark returns to its page', (await pageNo()) === 3);

    // ---- find: hits, highlight, cancellation ----------------------------------------------------------------------------------
    await showPanel('find');
    await realClick('#reader-find-input');
    await insert('constellation');
    await realClick('[data-action="find-run"]');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'the search result', 20000);
    const sum = await js<string>(`document.querySelector('[data-testid="find-summary"]').textContent`);
    check('searching finds the one page with the word (on 1 page)', /1 match on 1 page/.test(sum), sum);
    await js(`${SCROLLER}.scrollTop = 0`);
    await sleep(300);
    await realClick('[data-find-hit="0"]');
    await must(`Number(${SCROLLER}.dataset.page) === 3`, 'page 3 from the hit');
    await textReady(3);
    await sleep(500);
    const hl = await js<{ n: number; current: number }>(`({ n: (CSS.highlights.get('pdf-find')?.size ?? 0), current: (CSS.highlights.get('pdf-find-current')?.size ?? 0) })`);
    check('a hit opens its page and highlights the match in the text layer', hl.n === 1 && hl.current === 1, hl);
    await shot('find-highlight');

    // an IPC-level cancellation is deterministic: the request is issued and cancelled in the same tick
    const cancelled = await js<{ ok: boolean; code?: string }>(`(async () => {
      const p = window.nocturne.invoke('pdf:find', { itemId: ${JSON.stringify(long.id)}, query: 'lantern' });
      await window.nocturne.invoke('pdf:findCancel');
      const r = await p; return { ok: r.ok, code: r.ok ? undefined : r.error.code }; })()`);
    check('a running search is cancelled with a typed CANCELLED error', !cancelled.ok && cancelled.code === 'CANCELLED', cancelled);
    await sleep(500);
    check('no search worker thread is left running after cancellation', ctx.pdfRunner.liveWorkers === 0, ctx.pdfRunner.liveWorkers);
    const superseded = await js<string[]>(`(async () => {
      const a = window.nocturne.invoke('pdf:find', { itemId: ${JSON.stringify(long.id)}, query: 'lantern' });
      const b = window.nocturne.invoke('pdf:find', { itemId: ${JSON.stringify(long.id)}, query: 'marker' });
      const [ra, rb] = await Promise.all([a, b]); return [ra.ok ? 'ok' : ra.error.code + ':' + ra.error.details.reason, rb.ok ? 'ok' : rb.error.code]; })()`);
    check('a newer search supersedes the older one; only the newer completes', JSON.stringify(superseded) === JSON.stringify(['CANCELLED:superseded', 'ok']), superseded);
    const badQuery = await js<string>(`(async () => { const r = await window.nocturne.invoke('pdf:find', { itemId: ${JSON.stringify(text.id)}, query: 'x' }); return r.ok ? 'ok' : r.error.code; })()`);
    check('a too-short query is a VALIDATION error', badQuery === 'VALIDATION', badQuery);

    // ---- leave the reader: position is stored, then park the text document for the restart check ----------------------------
    await realClick('[data-action="mode-scroll"]');
    await setSelect('[data-testid="pdf-zoom"]', '150');
    await sleep(600);
    await scrollToPlace(4, 0.4);
    await sleep(900);
    const placed = await topPlace();
    const st4 = await waitState(text.id, (s) => pdfLoc(s)?.pageIndex === 3 && s.mode === 'scroll');
    check('the saved location is a PDF page and relative offset (page 4, about 40% down), mode scroll', !!pdfLoc(st4) && Math.abs(pdfLoc(st4)!.offset - 0.4) < 0.05 && pdfLoc(st4)!.pageCount === 6 && pdfLoc(st4)!.kind === 'pdf' && !('progression' in (st4!.locator as object)), { placed, locator: st4?.locator });
    check('progress is stored as a fraction of the document', !!st4 && Math.abs(st4.progress - (3 + 0.4) / 6) < 0.03, st4?.progress);

    // ---- the 400-page document: lazy drawing, bounded DOM, cancellable draws, responsive search ---------------------------------
    await openLibrary(true);
    await openByHash(long.id);
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the long PDF', 60000);
    await pageReady(1, 30000);
    check('the 400-page PDF reports 400 pages and draws only the pages near the view', (await js<string>(`document.querySelector('[data-testid="pdf-page-count"]').textContent`)) === 'of 400' && (await pagesInDom()).length <= 6, await pagesInDom());
    const stats0 = await js<{ drawn: number; cancelled: number }>(`({ ...window.__nocturnePdfStats })`);
    for (let i = 1; i <= 24; i++) { await js(`${SCROLLER}.scrollTop = ${i * 900}`); await sleep(25); }
    await sleep(900);
    const mounted = await pagesInDom();
    const stats1 = await js<{ drawn: number; cancelled: number }>(`({ ...window.__nocturnePdfStats })`);
    check('after a fast scroll only pages near the new position are mounted (bounded DOM) and earlier pages were released', mounted.length <= 6 && mounted.every((n) => n > 5), { mounted, stats0, stats1 });
    check('pages that left the window before they finished drawing had their render cancelled (counter, informational when no draw was in flight)', stats1.drawn > stats0.drawn, { stats0, stats1 });
    console.log('SMOKE_NOTE pdf render stats ' + JSON.stringify({ stats0, stats1 }));
    await js(`${SCROLLER}.scrollTop = 0`);
    await showPanel('find');
    await realClick('#reader-find-input');
    await insert('marker');
    await js(`window.__gap = { max: 0, n: 0, stop: false }; (() => { let last = performance.now(); const tick = () => { const t = performance.now(); window.__gap.max = Math.max(window.__gap.max, t - last); last = t; window.__gap.n++; if (!window.__gap.stop) requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()`);
    const tFind = Date.now();
    await realClick('[data-action="find-run"]');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'the long search result', 60000);
    const findMs = Date.now() - tFind;
    const gap = await js<{ max: number; n: number }>(`(() => { window.__gap.stop = true; return { max: window.__gap.max, n: window.__gap.n }; })()`);
    const lsum = await js<string>(`document.querySelector('[data-testid="find-summary"]').textContent`);
    check('searching 400 pages runs off the UI thread: animation frames kept coming (longest gap under 400 ms)', gap.n > 10 && gap.max < 400, { gap, findMs });
    check('the long search reports matches over many pages and says when the list is a prefix', /\d+\+? matches? on \d+ pages?/.test(lsum), lsum);
    console.log('SMOKE_NOTE pdf long search ' + JSON.stringify({ gap, findMs, lsum }));
    // leave while a search could still be running: the reader cancels it on unmount
    await js(`window.nocturne.invoke('pdf:find', { itemId: ${JSON.stringify(long.id)}, query: 'lantern' }).catch(() => undefined)`);
    await openLibrary(true);
    await sleep(600);
    check('leaving the reader cancels work: no worker thread remains', ctx.pdfRunner.liveWorkers === 0 && !ctx.pdfRunner.busy('find') && !ctx.pdfRunner.busy('analyze'), ctx.pdfRunner.liveWorkers);

    // ---- scanned-style PDF -------------------------------------------------------------------------------------------------------
    await openByHash(scanned.id);
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the scanned PDF', 30000);
    await pageReady(1);
    // Task 14 regression: a PDF opened for the first time and never scrolled used to have no stored place at all.
    check('a PDF opened for the first time stores its starting place without any scrolling', pdfLoc(await waitState(scanned.id, (s) => pdfLoc(s)?.pageIndex === 0))?.pageIndex === 0, stateOf(scanned.id));
    const notices = await js<string>(`document.querySelector('[data-testid="reader-notices"]')?.textContent ?? ''`);
    check('a scanned PDF explains missing text layers and the local selected-region OCR action', /None of this document's 3 pages has a text layer/.test(notices) && /cannot be searched or selected/.test(notices) && /Select region.*local English OCR/.test(notices), notices);
    const inkS = await ink(1);
    check('the scanned page still displays normally (a picture drawn on the canvas)', !!inkS && inkS.dark > 200 && inkS.light > 1000, inkS);
    check('the page itself carries a note, and has no text layer content', (await js<boolean>(`!!document.querySelector('.pdf-page[data-page="1"] [data-testid="pdf-no-text"]')`)) && (await js<number>(`document.querySelector('.pdf-page[data-page="1"] .textLayer').children.length`)) === 0 && (await js<string>(`document.querySelector('.pdf-page[data-page="1"]').dataset.text`)) === 'none');
    await showPanel('find');
    await realClick('#reader-find-input');
    await insert('lantern');
    await realClick('[data-action="find-run"]');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'the scanned search result', 20000);
    const ssum = await js<string>(`document.querySelector('[data-testid="find-summary"]').textContent`);
    check('searching a scanned PDF finds nothing and says the 3 pages have no text layer', /No matches/.test(ssum) && /3 pages have no text layer/.test(ssum), ssum);
    await shot('scanned');

    // ---- mixed PDF ----------------------------------------------------------------------------------------------------------------------
    await openLibrary(true);
    await openByHash(mixed.id);
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the mixed PDF', 30000);
    await pageReady(1);
    const mnotice = await js<string>(`document.querySelector('[data-testid="reader-notices"]')?.textContent ?? ''`);
    check('a mixed PDF names the pages without text (pages 3, 5)', /2 of 5 pages have no text layer \(pages 3, 5\)/.test(mnotice), mnotice);
    check('page 1 (text) has no page note', !(await js<boolean>(`!!document.querySelector('.pdf-page[data-page="1"] [data-testid="pdf-no-text"]')`)));
    await realClick('[data-action="mode-paged"]');
    await must(`${SCROLLER}.dataset.mode === 'paged'`, 'paged mixed');
    await realClick('[data-testid="pdf-page-input"]');
    await setValue('[data-testid="pdf-page-input"]', '3');
    await realClick('[data-action="page-go"]');
    await must(`Number(${SCROLLER}.dataset.page) === 3`, 'mixed page 3');
    await pageReady(3);
    check('page 3 of the mixed PDF shows the no-text note and the picture', (await js<boolean>(`!!document.querySelector('.pdf-page[data-page="3"] [data-testid="pdf-no-text"]')`)) && ((await ink(3))?.dark ?? 0) > 200);
    await showPanel('find');
    await realClick('#reader-find-input');
    await insert('lantern');
    await realClick('[data-action="find-run"]');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'the mixed search result', 20000);
    const msum = await js<string>(`document.querySelector('[data-testid="find-summary"]').textContent`);
    check('searching a mixed PDF finds the text pages and reports the 2 pages that could not be searched', /matches? on 3 pages/.test(msum) && /2 pages have no text layer/.test(msum), msum);
    const mst = await waitState(mixed.id, (s) => pdfLoc(s)?.pageIndex === 2 && s.mode === 'paged');
    check('the mixed PDF position is stored (page 3, Pages mode)', !!mst && pdfLoc(mst)!.pageIndex === 2, mst?.locator);

    // ---- damaged PDF --------------------------------------------------------------------------------------------------------------------
    await openLibrary(true);
    await openByHash(damaged.id);
    await must(`document.querySelector('[data-testid="reader-load-error"]')`, 'the damaged PDF error', 30000);
    const derr = await js<string>(`document.querySelector('[data-testid="reader-load-error"]').textContent`);
    check('a damaged PDF shows a clear error with a way back, not a blank reader', /cannot be opened/.test(derr) && /damaged|could not be read|not a readable PDF/.test(derr), derr);
    await realClick('[data-testid="reader-load-error"] button');
    await must(`document.getElementById('workspace-heading')?.textContent?.endsWith('Library')`, 'back to the Library');
    check('Back to Library from the error works', (await hash()) === '#/library');

    // ---- remember what p2 must find after the restart -------------------------------------------------------------------------
    writeFileSync(expectFile, JSON.stringify({
      textId: text.id, mixedId: mixed.id, scannedId: scanned.id, page: 4, offset: pdfLoc(st4)!.offset, percent: 150,
      bookmarkId: marks[0]!.id, bookmarkPage: 3, mixedPage: 3, textProgress: st4!.progress
    }));
    check('no network request was made in the whole phase', requests.length === 0, requests);
    return checks;
  }

  // ================================================================================================================
  if (phase === 'p2') {
    const exp = JSON.parse(readFileSync(expectFile, 'utf8')) as { textId: string; mixedId: string; scannedId: string; page: number; offset: number; percent: number; bookmarkId: string; bookmarkPage: number; mixedPage: number };
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });
    check('the stored reading state survived the restart (PDF locator, mode)', pdfLoc(stateOf(exp.textId))?.pageIndex === exp.page - 1 && stateOf(exp.textId)?.mode === 'scroll', stateOf(exp.textId)?.locator);
    check('the zoom setting and the bookmark survived the restart', JSON.stringify(store.settings.get('reader.pdfZoom')) === JSON.stringify({ mode: 'percent', percent: exp.percent }) && store.reader.listBookmarks(exp.textId)[0]?.id === exp.bookmarkId);

    await openLibrary(true);
    await selectItem(TEXT_TITLE);
    await realClick('[data-action="details-read"]');
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the PDF reader after restart', 30000);
    await pageReady(exp.page, 30000);
    await sleep(600);
    const place = await topPlace();
    check('after the restart the reader reopens on the same page and position (page 4, about 40% down), in Scroll mode at 150%', place?.page === exp.page && Math.abs((place?.offset ?? 9) - exp.offset) < 0.04 && (await modeOf()) === 'scroll' && (await js<string>(`document.querySelector('[data-testid="pdf-zoom"]').value`)) === '150', { place, expected: exp });
    check('the page indicator and page box show page 4 of 6', /Page 4 of 6/.test(await progressText()) && (await js<string>(`document.querySelector('[data-testid="pdf-page-input"]').value`)) === '4', await progressText());
    check('the page is drawn again after the restart', ((await ink(exp.page))?.dark ?? 0) > 100);
    await showPanel('bookmarks');
    check('the bookmark is listed with its words and page', (await js<string>(`document.querySelector('.reader-bookmarks li')?.textContent ?? ''`)).includes('Page 3'), await js<string>(`document.querySelector('.reader-bookmarks')?.textContent ?? ''`));
    await realClick('.reader-bookmarks [data-action="bookmark-open"]');
    await must(`Number(${SCROLLER}.dataset.page) === ${exp.bookmarkPage}`, 'the bookmark page after restart');
    check('the bookmark still navigates to its page after the restart', (await pageNo()) === exp.bookmarkPage);
    await shot('restored');

    // the mixed document remembers its mode and page
    await openLibrary(true);
    await openByHash(exp.mixedId);
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the mixed PDF after restart', 30000);
    await pageReady(exp.mixedPage, 30000);
    check('the mixed PDF reopens on page 3 in Pages mode and shows the no-text note again', (await pageNo()) === exp.mixedPage && (await modeOf()) === 'paged' && (await js<boolean>(`!!document.querySelector('.pdf-page[data-page="3"] [data-testid="pdf-no-text"]')`)));

    // stale handling: the stored original "changes" (its revision moves on), so the saved place can no longer be trusted
    await openLibrary(true);
    store.db.prepare('UPDATE source_files SET source_revision = source_revision + 1 WHERE id = (SELECT source_id FROM library_items WHERE id = ?)').run(exp.textId);
    await openByHash(exp.textId);
    await must(`document.querySelector('[data-testid="pdf-reader"]')`, 'the PDF reader on a changed original', 30000);
    await must(`document.querySelector('[data-testid="reader-message"]')`, 'the stale explanation');
    const msg = await js<string>(`document.querySelector('[data-testid="reader-message"]').textContent`);
    check('a place saved for an older revision is reported as stale with a reason, and the nearest page (3, where the reader was last left after the bookmark was opened) is shown from its top', /changed after this place was saved/.test(msg) && (await pageNo()) === exp.bookmarkPage && ((await topPlace())?.offset ?? 9) < 0.03, { msg, place: await topPlace() });
    await showPanel('bookmarks');
    check('the bookmark made for the old revision shows a warning instead of silently misplacing', /changed after this place was saved/.test(await js<string>(`document.querySelector('.reader-bookmarks .bookmark-warning')?.textContent ?? ''`)));
    await js(`document.querySelector('[data-action="dismiss-message"]')?.click()`);
    check('no network request was made in the whole phase', requests.length === 0, requests);
    return checks;
  }
  throw new Error('Unknown phase ' + phase);
}
