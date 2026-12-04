// EPUB reader smoke phases (r1 write, r2 after restart). Real renderer, real IPC, real SQLite and real files, an original
// fixture book and in-memory hostile and broken books. Mouse and keyboard input is injected through Electron
// (webContents.sendInputEvent / insertText): synthetic input delivered to the renderer by Electron, not real OS-level input.
// The native file picker cannot be clicked by a script, so `ctx.importPicker.pick` returns fixed paths in its place.
// Native full screen and the native close dialog are not exercised here (see the manual checklist in docs/VALIDATION_LOG.md).
import { app, BrowserWindow, session } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { EpubService, buildBrokenSpineEpub, buildHostileEpub } from '@nocturne/documents';
import { FIXED_LAYOUT_NOTICE, SCROLL_MODE_NOTE, type Bookmark, type EpubLocator, type LibraryEntry, type ReaderState } from '@nocturne/domain';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';

type Check = { name: string; ok: boolean; detail?: unknown };
/** These phases only open EPUBs, so their stored locators are EPUB locators. */
type EpubState = Omit<ReaderState, 'locator'> & { locator: EpubLocator | null };
type EpubMark = Omit<Bookmark, 'locator'> & { locator: EpubLocator };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FRAME = `document.querySelector('[data-testid="reader-frame"]')`;

export async function runReaderSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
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
  /** Runs `body` with `f` (the reader frame element) and `d` (its document). Returns null when there is no frame. */
  const F = <T = unknown>(body: string): Promise<T | null> =>
    js<T | null>(`(() => { const f = ${FRAME}; if (!f || !f.contentDocument) return null; const d = f.contentDocument; ${body} })()`);
  const mouseClick = async (x: number, y: number) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(160);
  };
  const realClick = async (sel: string, text?: string):Promise<void> => {
    // Contents is an optional drawer now. A chapter target is not mounted until its visible toggle is used.
    if(sel.includes('.reader-contents')&&!(await js<boolean>(`!!document.querySelector('.reader-side[data-panel="contents"]')`))){
      await realClick('[data-action="contents"]');
      await must(`document.querySelector('.reader-side[data-panel="contents"]')`, 'the contents drawer before choosing a chapter');
    }
    await ensureDisclosures(sel, text);
    const c = await js<{ x: number; y: number } | null>(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(sel)})];
      const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)})`};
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
        const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)})`};
        const closed=[];for(let p=el?.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS'&&!p.open&&!(el.tagName==='SUMMARY'&&el.parentElement===p))closed.push(p);
        const summary = closed.at(-1)?.querySelector(':scope > summary');
        if (!summary) return null;
        summary.scrollIntoView({ block: 'nearest' }); const r = summary.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      if (!c) return;
      await mouseClick(c.x, c.y);
    }
  };
  /** Clicks an element inside the book frame (scroll mode only: it scrolls the element into view first). */
  const frameClick = async (sel: string, text?: string) => {
    if (await js<boolean>(`!!document.querySelector('.reader-panel-close')`)) await realClick('.reader-panel-close');
    const c = await F<{ x: number; y: number }>(`
      const els = [...d.querySelectorAll(${JSON.stringify(sel)})];
      const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim().startsWith(${JSON.stringify(text)}))`};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect(); const fr = f.getBoundingClientRect();
      return { x: fr.x + r.x + r.width / 2, y: fr.y + r.y + r.height / 2 };`);
    if (!c) throw new Error('Nothing to click in the book for ' + sel + (text ? ' "' + text + '"' : ''));
    await mouseClick(c.x, c.y);
  };
  const key = async (keyCode: string) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(220);
  };
  const insert = async (text: string) => { await ensureWindowFocus(win, 20000); wc.insertText(text); await sleep(200); };
  const setSelect = async (id: string, value: string) => {await ensureDisclosures('#'+id);return js(`(() => { const s = document.getElementById(${JSON.stringify(id)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);};
  const hash = () => js<string>('location.hash');
  const focusFrame = () => js(`${FRAME}.focus()`);
  const progressText = () => js<string>(`document.getElementById('reader-progress')?.textContent ?? ''`);
  const sectionOf = () => js<number>(`Number(document.querySelector('[data-testid="reader-stage"]')?.dataset.section ?? -1)`);
  const modeOf = () => js<string>(`document.querySelector('[data-testid="epub-reader"]')?.dataset.mode ?? ''`);
  const frameText = () => F<string>(`return d.body.innerText`).then((t) => t ?? '');
  /** The book frame has finished loading section `n` and the reader had time to apply its pending position. */
  const readySection = async (n: number, ms = 12000) => {
    await must(`(() => { const f = ${FRAME}; const d = f && f.contentDocument; return d && d.readyState === 'complete' && d.querySelector('.nct-book')?.dataset.section === '${n}' && d.querySelector('.nct-book').children.length > 0; })()`, `section ${n} to be shown`, ms);
    await sleep(450);
  };
  /** True when the first 14 characters of `quote` appear on screen (inside the frame's visible area). */
  const visible = (quote: string) => F<{ left: number; top: number; w: number; h: number } | null>(`
    const q = ${JSON.stringify(quote.slice(0, 14))};
    const w = d.createTreeWalker(d.body, 4); let n;
    while ((n = w.nextNode())) { const i = n.data.indexOf(q); if (i >= 0) { const r = d.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { left: b.left, top: b.top, w: f.contentWindow.innerWidth, h: f.contentWindow.innerHeight }; } }
    return null;`).then((r) => !!r && r.left >= -1 && r.left < r.w && r.top >= -1 && r.top < r.h);
  const stateOf = (id: string): EpubState | null => store.reader.getState(id) as EpubState | null;
  const marksOf = (id: string): EpubMark[] => store.reader.listBookmarks(id) as EpubMark[];
  const waitState = async (id: string, pred: (s: EpubState) => boolean, ms = 6000): Promise<EpubState | null> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const s = stateOf(id);
      if (s && pred(s)) return s;
      await sleep(120);
    }
    return stateOf(id);
  };
  const entryOf = (title: string): LibraryEntry => {
    const e = store.library.list({ kind: 'imported' }).find((x) => x.title === title);
    if (!e) throw new Error('No imported book titled ' + title);
    return e;
  };
  const inbox = join(dirname(ctx.isolatedDataDir), 'rd-inbox');
  const expectFile = join(inbox, 'expect.json');
  mkdirSync(inbox, { recursive: true });
  const openLibrary = async (viaButton = false) => {
    if (viaButton) await navigateSmoke(win, 'library');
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
  const openReaderByHash = async (id: string) => {
    await js(`location.hash = '#/library/read/${id}'`);
    await must(`document.querySelector('[data-testid="epub-reader"], [data-testid="reader-load-error"]')`, 'the reader to open');
  };
  /** Opens a side panel (contents, bookmarks or find) through its toolbar button unless it is already shown. */
  const showPanel = async (name: string) => {
    if (!(await js<boolean>(`!!document.querySelector('.reader-side[data-panel="${name}"]')`))) await realClick(`[data-action="${name}"]`);
    await must(`document.querySelector('.reader-side[data-panel="${name}"]')`, name + ' panel');
  };
  const hidePanel = async (name: string) => {
    if (await js<boolean>(`!!document.querySelector('.reader-side[data-panel="${name}"]')`)) await realClick(`[data-action="${name}"]`);
    await must(`!document.querySelector('.reader-side[data-panel="${name}"]')`, name + ' panel to close');
  };
  const rgb = (hex: string): string => { const n = parseInt(hex.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };

  // ================================================================================================================
  if (phase === 'r1') {
    const fixturePath = resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'epub', 'the-lantern-orchard.epub');
    if (!existsSync(fixturePath)) throw new Error('The EPUB fixture is missing: ' + fixturePath);
    if (store.library.list({ kind: 'imported' }).length !== 0) throw new Error('r1 needs a fresh data directory');
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });

    // ---- import: the original fixture plus a hostile and a broken book ------------------------------------------------
    const hostilePath = join(inbox, 'hostile.epub'); writeFileSync(hostilePath, buildHostileEpub());
    const brokenPath = join(inbox, 'broken-spine.epub'); writeFileSync(brokenPath, buildBrokenSpineEpub());
    await openLibrary(true);
    ctx.importPicker.pick = async () => [fixturePath, hostilePath, brokenPath];
    await realClick('[data-action="import"]');
    await must(`document.querySelectorAll('.import-job[data-state="succeeded"]').length === 3`, 'three EPUB imports', 20000);
    check('the original fixture and two test books import', store.library.list({ kind: 'imported' }).length === 3 && store.library.list({ kind: 'imported' }).every((e) => e.format === 'epub'));
    for (let i = 0; i < 3; i++) await realClick('.import-job [data-action="dismiss-import"]');
    const lantern = entryOf('The Lantern Orchard');
    const originalBytes = readFileSync(resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'epub', 'the-lantern-orchard.epub'));

    // ---- open it from the Library ----------------------------------------------------------------------------------
    await selectItem('The Lantern Orchard');
    await realClick('[data-action="details-read"]');
    await must(`document.querySelector('[data-testid="epub-reader"]')`, 'the EPUB reader');
    check('Read opens the real EPUB reader on the reader route', (await hash()) === `#/library/read/${lantern.id}` && !(await js<boolean>(`!!document.querySelector('[data-testid="reader-unavailable"]')`)), await hash());
    await readySection(0);
    check('the reader starts at the first section (the cover) and says what it is', (await js<string>(`document.querySelector('.reader-book').textContent`)).includes('The Lantern Orchard') && (await sectionOf()) === 0, await progressText());
    check('the Academy return control and Back to Library are visible', await js<boolean>(`(() => { const a = document.querySelector('.academy-button').getBoundingClientRect(), b = document.querySelector('[data-action="back"]').getBoundingClientRect(); return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0; })()`));
    const safe = await F<{ sandbox: string | null; scripts: number; csp: string | null; img: number; imgLoaded: boolean }>(
      `const i = d.querySelector('img'); return { sandbox: f.getAttribute('sandbox'), scripts: d.querySelectorAll('script').length, csp: d.querySelector('meta[http-equiv]')?.getAttribute('content') ?? null, img: d.querySelectorAll('img').length, imgLoaded: !!i && i.naturalWidth > 0 };`);
    check('the book frame is sandboxed without scripts, has its own restrictive CSP and holds no script elements', safe?.sandbox === 'allow-same-origin' && safe.scripts === 0 && /default-src 'none'/.test(safe.csp ?? '') && /img-src data:/.test(safe.csp ?? ''), safe);
    check('the SVG-wrapped cover shows as a loaded picture', safe?.img === 1 && safe.imgLoaded, safe);
    await shot('cover');

    // ---- contents -------------------------------------------------------------------------------------------------------
    await showPanel('contents');
    const toc = await js<{ buttons: number; headings: string[]; first: string }>(`({ buttons: document.querySelectorAll('.reader-contents button').length, headings: [...document.querySelectorAll('.reader-contents .toc-heading')].map(x => x.textContent), first: document.querySelector('.reader-contents button[aria-current="location"]')?.textContent ?? '' })`);
    check('contents lists the nested navigation document, with part headings that are not links and the current section marked', toc.buttons === 7 && JSON.stringify(toc.headings) === JSON.stringify(['Part One: Keeping', 'Part Two: Borrowing']) && toc.first === 'Cover', toc);
    await realClick('.reader-contents button', 'Chapter One: The Gate Beneath the Trees');
    await readySection(1);
    check('choosing a contents entry shows that chapter (spine order)', (await sectionOf()) === 1 && (await frameText()).includes('Wren Aldous came to the orchard') && /Section 2 of 5/.test(await progressText()), await progressText());
    check('the contents mark moves to the chapter', (await js<string>(`document.querySelector('.reader-contents button[aria-current="location"]')?.textContent ?? ''`)) === 'Chapter One: The Gate Beneath the Trees');
    const img = await F<{ n: number; loaded: boolean; alt: string }>(`const i = d.querySelector('figure img'); return { n: d.querySelectorAll('img').length, loaded: !!i && i.naturalWidth === 480, alt: i?.alt ?? '' };`);
    check('chapter images are shown from the archive (480-pixel PNG, alt text kept)', img?.n === 1 && img.loaded && /night orchard/.test(img.alt), img);
    const css = await F<{ font: string; color: string; bg: string; indent: string }>(`const p = d.querySelector('p.first'); const q = d.querySelectorAll('p')[1]; const cs = getComputedStyle(q); return { font: cs.fontFamily, color: cs.color, bg: getComputedStyle(d.body).backgroundColor, indent: cs.textIndent };`);
    check("the book's own font, colour and background rules do not apply, but its indent does", !/Palatino|Papyrus/.test(css?.font ?? '') && css?.color === rgb('#f1ead8') && css?.bg === rgb('#08171b') && css?.indent !== '0px', css);
    await shot('chapter-1-scroll');

    // ---- text settings, persisted and applied in place ------------------------------------------------------------------
    for (let i = 0; i < 3; i++) await realClick('[data-action="font-larger"]');
    await must(`getComputedStyle(${FRAME}.contentDocument.body).fontSize === '24px'`, 'the frame to show 24px text');
    check('A+ three times makes the text 24px and stores the setting', store.settings.get('reader.prefs').fontSize === 24, store.settings.get('reader.prefs'));
    await ensureDisclosures('#reader-theme');
    await must(`document.getElementById('reader-theme')`, 'text settings menu');
    await setSelect('reader-theme', 'sepia');
    await setSelect('reader-font-family', 'sans');
    await setSelect('reader-width', 'wide');
    await js(`(() => { const s = document.getElementById('reader-line-height'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '2'); s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await must(`getComputedStyle(${FRAME}.contentDocument.body).backgroundColor === '${rgb('#f1e6cc')}'`, 'the sepia theme in the frame');
    const look = await F<{ ff: string; lh: string; max: string; bg: string; color: string }>(`const cs = getComputedStyle(d.body); return { ff: cs.fontFamily, lh: cs.lineHeight, max: cs.maxWidth, bg: cs.backgroundColor, color: cs.color };`);
    check('font family, line spacing, width and theme apply to the book in place', /Segoe UI/.test(look?.ff ?? '') && look?.lh === '48px' && look?.max === '936px' && look?.color === rgb('#3b2f1d'), look);
    await sleep(400);
    check('all text settings are stored as application settings', JSON.stringify(store.settings.get('reader.prefs')) === JSON.stringify({ fontFamily: 'sans', fontSize: 24, lineHeight: 2, width: 'wide', theme: 'sepia' }), store.settings.get('reader.prefs'));
    await shot('sepia-sans-24');
    await realClick('[data-action="text-settings"]'); // close the menu
    // back to a comfortable setting for the rest of the checks
    await ensureDisclosures('#reader-theme');
    await setSelect('reader-theme', 'dark'); await setSelect('reader-font-family', 'serif'); await setSelect('reader-width', 'medium');
    await js(`(() => { const s = document.getElementById('reader-line-height'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '1.7'); s.dispatchEvent(new Event('input', { bubbles: true })); const f = document.getElementById('reader-font-size'); set.call(f, '20'); f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await must(`getComputedStyle(${FRAME}.contentDocument.body).fontSize === '20px'`, '20px text');
    await realClick('[data-action="text-settings"]');

    // ---- paged mode, keys, reflow keeps the logical place -----------------------------------------------------------------
    await realClick('[data-action="mode-paged"]');
    await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'paged' && /page 1 of [2-9]/.test(document.getElementById('reader-progress').textContent)`, 'paged mode with several pages');
    await sleep(500);
    const pages0 = Number(/page 1 of (\d+)/.exec(await progressText())?.[1] ?? 0);
    check('paged mode shows one column per page and counts pages', pages0 >= 3, await progressText());
    check('the mode choice is stored with the reading state', (await waitState(lantern.id, (s) => s.mode === 'paged'))?.mode === 'paged');
    await focusFrame();
    await key('Right'); await key('Right');
    check('Right turns pages when the reading surface has focus (injected key events)', /page 3 of/.test(await progressText()), await progressText());
    const scrollLeft = await F<{ l: number; w: number }>(`return { l: d.scrollingElement.scrollLeft, w: d.documentElement.clientWidth };`);
    check('a page turn moves exactly one page width per page', scrollLeft?.l === 2 * (scrollLeft?.w ?? -1), scrollLeft);
    await key('Left');
    check('Left turns back a page', /page 2 of/.test(await progressText()), await progressText());
    await key('Right'); await key('Right').catch(() => undefined);
    await shot('paged');
    // keys must not be taken from a text field
    await showPanel('find');
    await js(`document.getElementById('reader-find-input').focus()`);
    const before = await progressText();
    await key('Right'); await key('Left');
    check('arrow keys in a text field do not turn pages', (await progressText()) === before, { before, after: await progressText() });
    await hidePanel('find');
    // find where we are, then reflow with bigger text and a different mode
    const at = await waitState(lantern.id, (s) => !!s.locator && s.locator.spineIndex === 1 && s.mode === 'paged');
    const quote = at?.locator?.quote ?? '';
    check('the saved location is a logical place (section, element anchor, offset, words) and not a screen page', !!at?.locator && at.locator.kind === 'epub' && at.locator.anchor !== null && quote.length > 10 && at.locator.spineId === 'ch01' && !('page' in at.locator), at?.locator);
    check('the first words of the saved place are on screen', await visible(quote), quote);
    await realClick('[data-action="font-larger"]'); await realClick('[data-action="font-larger"]'); await realClick('[data-action="font-larger"]');
    await must(`getComputedStyle(${FRAME}.contentDocument.body).fontSize === '26px'`, '26px text');
    await sleep(700);
    const pages1 = Number(/of (\d+)/.exec((await progressText()).split('page')[1] ?? '')?.[1] ?? 0);
    check('bigger text reflows to more pages', pages1 > pages0, { pages0, pages1 });
    check('after the reflow the same words are still on screen (location kept across a font change)', await visible(quote), { quote, progress: await progressText() });
    await realClick('[data-action="mode-scroll"]');
    await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'scroll'`, 'scroll mode');
    await sleep(700);
    check('switching to scrolling keeps the place and scrolls the document', (await visible(quote)) && (await F<number>(`return d.scrollingElement.scrollTop`)) !== 0, await progressText());
    for (let i = 0; i < 3; i++) await realClick('[data-action="font-smaller"]');
    await must(`getComputedStyle(${FRAME}.contentDocument.body).fontSize === '20px'`, '20px text again');
    await sleep(700);
    check('smaller text keeps the place too', await visible(quote), quote);
    await shot('scroll-20');

    // ---- bookmarks ---------------------------------------------------------------------------------------------------------
    await focusFrame();
    await realClick('[data-action="bookmark-add"]');
    await must(`document.querySelector('.reader-bookmarks [data-bookmark-id]')`, 'the first bookmark in the list');
    const marks1 = marksOf(lantern.id);
    check('Bookmark this place stores a bookmark with a stable UUID and the logical place', marks1.length === 1 && /^[0-9a-f-]{36}$/.test(marks1[0]!.id) && marks1[0]!.locator.spineIndex === 1 && marks1[0]!.locator.anchor !== null && marks1[0]!.sourceId === lantern.source!.id, marks1);
    check('the new bookmark is listed with the words at the place', (await js<string>(`document.querySelector('.reader-bookmarks [data-bookmark-id]').textContent`)).includes(marks1[0]!.locator.quote.slice(0, 12)));
    await showPanel('contents');
    await realClick('.reader-contents button', 'Chapter Two: Counting Lanterns');
    await readySection(2);
    check('Chapter Two shows its list, quote, table and verse', await F<boolean>(`return d.querySelectorAll('li').length === 4 && !!d.querySelector('blockquote') && !!d.querySelector('table caption') && !!d.querySelector('pre')`) === true);
    await shot('chapter-2');
    await frameClick('table');
    await realClick('[data-action="bookmark-add"]');
    await must(`document.querySelectorAll('.reader-bookmarks [data-bookmark-id]').length === 2`, 'second bookmark');
    const marks2 = marksOf(lantern.id);
    check('bookmarks are listed in book order', marks2.length === 2 && marks2[0]!.locator.spineIndex === 1 && marks2[1]!.locator.spineIndex === 2 && marks2[0]!.progress < marks2[1]!.progress, marks2.map((m) => [m.locator.spineIndex, m.progress]));
    // rename
    await realClick('[data-bookmark-id] [data-action="bookmark-rename"]');
    await must(`document.querySelector('.reader-bookmarks form input')`, 'rename field');
    await js(`(() => { const i = document.querySelector('.reader-bookmarks form input'); i.focus(); i.select(); })()`);
    await insert('The gate scene');
    await key('Enter');
    await must(`document.querySelector('.reader-bookmarks [data-bookmark-id] strong')?.textContent === 'The gate scene'`, 'renamed bookmark');
    check('an optional label can be given and is stored', marksOf(lantern.id)[0]!.label === 'The gate scene');
    // jump
    await realClick('[data-bookmark-id] [data-action="bookmark-open"]');
    await readySection(1);
    check('jumping to a bookmark returns to its section and its words are on screen', (await sectionOf()) === 1 && (await visible(marks1[0]!.locator.quote)), { section: await sectionOf(), quote: marks1[0]!.locator.quote });
    // remove and undo
    await realClick('[data-bookmark-id]:nth-child(2) [data-action="bookmark-remove"]');
    await must(`document.querySelector('[data-testid="bookmark-removed"]')`, 'removal notice');
    check('removing a bookmark hides it, keeps the row for undo and offers Undo', marksOf(lantern.id).length === 1 && (store.db.prepare('SELECT count(*) AS n FROM bookmarks WHERE deleted_at IS NOT NULL').get() as { n: number }).n === 1);
    await realClick('[data-action="bookmark-undo"]');
    await must(`document.querySelectorAll('.reader-bookmarks [data-bookmark-id]').length === 2`, 'undo');
    check('Undo brings the bookmark back', marksOf(lantern.id).length === 2);

    // ---- links ----------------------------------------------------------------------------------------------------------------
    await showPanel('contents');
    await realClick('.reader-contents button', 'Chapter One: The Gate Beneath the Trees');
    await readySection(1);
    await frameClick('a[data-nct-external]');
    await must(`document.querySelector('[data-testid="reader-message"]')`, 'the external link message');
    check('an external link is not opened; the reader says where it points', /goes to the web \(https:\/\/example\.org\/lanterns\)/.test(await js<string>(`document.querySelector('[data-testid="reader-message"]').textContent`)) && (await sectionOf()) === 1 && requests.length === 0, requests);
    await realClick('[data-action="dismiss-message"]');
    await frameClick('a#ref1');
    await sleep(400);
    check('a footnote link scrolls within the chapter', (await sectionOf()) === 1 && (await F<boolean>(`const r = d.getElementById('note1').getBoundingClientRect(); return r.top >= -2 && r.top < f.contentWindow.innerHeight;`)) === true);
    await frameClick('a[data-nct-spine="3"]');
    await readySection(3);
    check('a link to another chapter\'s fragment opens that chapter at the fragment', (await sectionOf()) === 3 && (await F<boolean>(`const r = d.getElementById('lamp-rule').getBoundingClientRect(); return r.top >= -2 && r.top < 120;`)) === true, await progressText());
    await shot('link-target');

    // ---- find ---------------------------------------------------------------------------------------------------------------
    await showPanel('find');
    await js(`document.getElementById('reader-find-input').focus()`);
    await insert('second gate');
    await key('Enter');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'find results');
    const found = await js<{ summary: string; hits: number }>(`({ summary: document.querySelector('[data-testid="find-summary"]').textContent, hits: document.querySelectorAll('[data-find-hit]').length })`);
    check('Find searches the whole book and lists matches with their section', found.hits >= 3 && /in [23] sections?/.test(found.summary), found);
    await realClick('[data-find-hit]');
    await readySection(1);
    const hit = await F<{ marks: number; visible: boolean; text: string }>(`const m = d.querySelector('mark.nct-hit.nct-current'); if (!m) return { marks: d.querySelectorAll('mark.nct-hit').length, visible: false, text: '' }; const r = m.getBoundingClientRect(); return { marks: d.querySelectorAll('mark.nct-hit').length, visible: r.top >= -2 && r.top < f.contentWindow.innerHeight, text: m.textContent };`);
    check('choosing a match opens its section, highlights the words and scrolls to the match', (await sectionOf()) === 1 && !!hit && hit.marks >= 1 && hit.visible && hit.text.toLowerCase() === 'second gate', hit);
    await hidePanel('find');

    // ---- focus mode ----------------------------------------------------------------------------------------------------------
    await realClick('[data-action="focus"]');
    await must(`document.querySelector('[data-testid="epub-reader"]').dataset.focus === 'true'`, 'focus mode');
    check('focus mode hides the reader toolbar and side panel and keeps the Academy button', await js<boolean>(`(() => { const t = document.querySelector('.reader-toolbar'); const a = document.querySelector('.academy-button').getBoundingClientRect(); return t.hidden && !document.querySelector('.reader-side') && a.width > 0; })()`));
    await shot('focus-mode');
    await js(`document.querySelector('.reader-focus-bar button').focus()`);
    await key('Escape');
    check('Escape leaves focus mode', await until(`document.querySelector('[data-testid="epub-reader"]').dataset.focus === 'false'`));
    check('full screen is offered (the native full-screen toggle itself is a manual check)', await js<boolean>(`!!document.querySelector('[data-action="fullscreen"]')`));

    // ---- reading status is independent of the view ---------------------------------------------------------------------
    check('reading a book moved it from unread to reading', store.library.getEntry(lantern.id).readingStatus === 'reading');
    await realClick('[data-action="finished"]');
    await must(`document.querySelector('[data-testid="epub-reader"]').dataset.status === 'finished'`, 'finished status');
    check('Mark as finished is stored; switching the view mode does not change it', store.library.getEntry(lantern.id).readingStatus === 'finished');
    await realClick('[data-action="mode-paged"]');
    await sleep(500);
    check('finished stays finished in paged mode', store.library.getEntry(lantern.id).readingStatus === 'finished' && (await js<string>(`document.querySelector('[data-testid="epub-reader"]').dataset.status`)) === 'finished');

    // ---- leave the book at a known place for the restart phase ---------------------------------------------------------
    await showPanel('contents');
    await realClick('.reader-contents button', 'Chapter Three: The Lamp Rule');
    await readySection(3);
    await focusFrame();
    await key('Right'); await key('Right');
    await sleep(300);
    const finalState = await waitState(lantern.id, (s) => s.locator?.spineIndex === 3 && s.mode === 'paged' && s.locator.progression > 0.2 && s.progress > 0.55);
    const finalQuote = finalState?.locator?.quote ?? '';
    check('the reading position was saved with section, anchor, quote and overall progress', !!finalState?.locator && finalState.locator.spineIndex === 3 && finalState.locator.anchor !== null && finalQuote.length > 8 && finalState.progress > 0.55 && finalState.progress < 0.85, finalState);
    check('the first words of the saved place are on screen', await visible(finalQuote), { finalQuote, progress: await progressText(), mode: await modeOf(), state: finalState?.locator });
    writeFileSync(expectFile, JSON.stringify({ itemId: lantern.id, quote: finalQuote, spineIndex: 3, progress: finalState?.progress, bookmarks: marksOf(lantern.id).map((b) => ({ id: b.id, label: b.label, quote: b.locator.quote, spineIndex: b.locator.spineIndex })), hostileId: entryOf('Hostile Test Book').id, brokenId: entryOf('Broken Spine Book').id }));
    await shot('final-position');

    // ---- route change saves and restores the place without a restart ---------------------------------------------------
    await realClick('[data-action="back"]');
    check('Back to Library returns to the Library', await until(`location.hash === '#/library'`));
    await selectItem('The Lantern Orchard');
    await realClick('[data-action="details-read"]');
    await readySection(3);
    check('reopening the book restores the saved place, mode and section after a route change', (await modeOf()) === 'paged' && (await visible(finalQuote)), { mode: await modeOf(), quote: finalQuote });
    check('the original file in managed storage is untouched', readFileSync(join(store.dataDir, store.reader.source(lantern.id).managedPath)).equals(originalBytes));

    // ---- a hostile book: only readable words survive -----------------------------------------------------------------------
    const hostile = entryOf('Hostile Test Book');
    await openReaderByHash(hostile.id);
    await readySection(0);
    const hs = await F<{ bad: number; readable: boolean; styled: boolean; imgs: number; positions: string[]; notes: number; links: number; scripts: number }>(`
      return { bad: d.querySelectorAll('script, iframe, object, embed, form, input, button, svg, [onerror], [onclick], link, style[src]').length,
        readable: d.body.innerText.includes('Readable words survive.'), styled: d.body.innerText.includes('Styled paragraph.'),
        imgs: d.querySelectorAll('img').length, notes: d.querySelectorAll('.nct-note').length,
        links: d.querySelectorAll('a[href]:not([href="#"])').length, scripts: d.querySelectorAll('script').length,
        positions: [...d.querySelectorAll('p, div')].map((e) => getComputedStyle(e).position).filter((p) => p !== 'static') };`);
    check('hostile book: no scripts, frames, objects, forms, handlers or non-inert links reach the document', hs?.bad === 0 && hs.links === 0 && hs.scripts === 0, hs);
    check('hostile book: the readable words and the allowed style survive, the picture inside the book shows, outside pictures become notes', hs?.readable === true && hs.styled && hs.imgs === 1 && hs.notes >= 4, hs);
    check('hostile book: no positioned (fixed or absolute) element and nothing from the page pwned', (hs?.positions.length ?? 1) === 0 && (await js<string>(`typeof window.__pwned`)) === 'undefined', hs?.positions);
    check('hostile book: the reader reports what it removed and blocked', /Safety:.*removed/.test(await js<string>(`document.querySelector('[data-testid="reader-safety"]')?.textContent ?? ''`)), await js<string>(`document.querySelector('[data-testid="reader-safety"]')?.textContent ?? ''`));
    check('hostile book: no network request was made while it was open', requests.length === 0, requests);
    await frameClick('a[data-nct-spine="1"]');
    await readySection(1);
    check('hostile book: its internal link still works', (await sectionOf()) === 1 && (await frameText()).includes('Still readable.'));
    await shot('hostile');

    // ---- a book with a damaged reading order -------------------------------------------------------------------------------
    const broken = entryOf('Broken Spine Book');
    await openReaderByHash(broken.id);
    await readySection(0);
    await showPanel('contents');
    const brokenToc = await js<{ notices: string; rows: string[] }>(`({ notices: document.querySelector('[data-testid="reader-notices"]')?.textContent ?? '', rows: [...document.querySelectorAll('.reader-contents button')].map(b => b.textContent) })`);
    check('a damaged reading order is reported up front and in the contents, without refusing the book', /2 sections are listed in the book but cannot be shown/.test(brokenToc.notices) && /no table of contents/.test(brokenToc.notices) && brokenToc.rows.length === 4, brokenToc);
    await realClick('[data-action="next"]');
    await must(`document.querySelector('[data-testid="reader-problem"]')`, 'the problem panel');
    const prob = await js<{ kind: string; text: string }>(`({ kind: document.querySelector('[data-testid="reader-problem"]').dataset.problem, text: document.querySelector('[data-testid="reader-problem"]').textContent })`);
    check('a section missing from the manifest shows an actionable message, not a crash', prob.kind === 'missing_spine_item' && /Continue with the next section/.test(prob.text), prob);
    await realClick('[data-testid="reader-problem"] button', 'Next section');
    await must(`document.querySelector('[data-testid="reader-problem"]')?.dataset.problem === 'missing_file'`, 'missing file problem');
    await realClick('[data-testid="reader-problem"] button', 'Next section');
    await readySection(3);
    check('the reader continues past the damaged sections to the last good one', (await frameText()).includes('The last section is fine too.'));
    check('the Academy button still works while a book has problems', await js<boolean>(`(() => { const b = document.querySelector('.academy-button').getBoundingClientRect(); return b.width > 0; })()`));

    // ---- a stored original that was damaged outside the app ---------------------------------------------------------------
    const dmg = store.reader.source(broken.id);
    const dmgPath = join(store.dataDir, dmg.managedPath);
    const keep = readFileSync(dmgPath);
    writeFileSync(dmgPath, Buffer.from('this is no longer an EPUB'));
    await openReaderByHash(hostile.id); // switch away so the broken book mounts fresh
    await openReaderByHash(broken.id);
    await must(`document.querySelector('[data-testid="reader-load-error"], [data-testid="epub-reader"]')`, 'the damaged book result');
    const errText = await js<string>(`document.querySelector('[data-testid="reader-load-error"]')?.textContent ?? ''`);
    check('a damaged stored original gives a clear message with a next step and does not crash the shell', /could not be opened/.test(errText) && /unchanged|import/.test(errText) && (await js<boolean>(`!!document.querySelector('.academy-button')`)), errText);
    writeFileSync(dmgPath, keep);
    await shot('damaged-original');
    // a stored original that vanished
    const hostilePathStored = join(store.dataDir, store.reader.source(hostile.id).managedPath);
    const hostileBytes = readFileSync(hostilePathStored);
    const { rmSync } = await import('node:fs');
    rmSync(hostilePathStored);
    await openReaderByHash(broken.id);
    await openReaderByHash(hostile.id);
    check('a missing stored original says so and offers to import again', /import it again|missing/i.test(await js<string>(`document.querySelector('[data-testid="reader-load-error"]')?.textContent ?? ''`)));
    writeFileSync(hostilePathStored, hostileBytes);
    return checks;
  }

  // ================================================================================================================
  if (phase === 'r2') {
    const exp = JSON.parse(readFileSync(expectFile, 'utf8')) as { itemId: string; quote: string; spineIndex: number; progress: number; bookmarks: { id: string; label: string; quote: string; spineIndex: number }[]; hostileId: string };
    const lantern = entryOf('The Lantern Orchard');
    check('the stored reading state survived the restart', stateOf(lantern.id)?.locator?.spineIndex === exp.spineIndex && stateOf(lantern.id)?.mode === 'paged', stateOf(lantern.id));
    check('bookmarks survived the restart with the same ids and labels', JSON.stringify(marksOf(lantern.id).map((b) => b.id)) === JSON.stringify(exp.bookmarks.map((b) => b.id)) && marksOf(lantern.id)[0]!.label === 'The gate scene');
    check('text settings survived the restart', store.settings.get('reader.prefs').fontSize === 20 && store.settings.get('reader.prefs').theme === 'dark', store.settings.get('reader.prefs'));
    check('"finished" survived the restart', store.library.getEntry(lantern.id).readingStatus === 'finished');

    // The Library button restores the last Library context, which was the hostile book's reader page (A05 across a restart).
    await navigateSmoke(win, 'library');
    await must(`document.querySelector('[data-testid="epub-reader"]')`, 'the reader that was open before the restart');
    check('after a restart the Library button returns to the reader page that was open', (await hash()) === `#/library/read/${exp.hostileId}`, await hash());
    // r1 left the hostile book in its second section (it followed the book's internal link), so that is where it reopens.
    const hostileSection = stateOf(exp.hostileId)?.locator?.spineIndex ?? 0;
    await readySection(hostileSection);
    check('the hostile book reopens in the section where it was left', hostileSection === 1, stateOf(exp.hostileId)?.locator);
    check('the hostile book is still inert after a restart', (await F<number>(`return d.querySelectorAll('script, iframe, object, form, [onerror], [onclick]').length`)) === 0 && (await js<string>(`typeof window.__pwned`)) === 'undefined');
    await openLibrary();
    await selectItem('The Lantern Orchard');
    await realClick('[data-action="details-read"]');
    await must(`document.querySelector('[data-testid="epub-reader"]')`, 'the reader after restart');
    await readySection(exp.spineIndex);
    check('after a restart the book opens in the saved mode, section and place', (await modeOf()) === 'paged' && (await sectionOf()) === exp.spineIndex && (await visible(exp.quote)), { mode: await modeOf(), section: await sectionOf(), quote: exp.quote });
    await showPanel('contents');
    const toc = await js<string>(`document.querySelector('.reader-contents button[aria-current="location"]')?.textContent ?? ''`);
    check('the contents mark the restored section', toc === 'Chapter Three: The Lamp Rule', toc);
    check('the saved text settings are applied to the restored page', await F<boolean>(`const cs = getComputedStyle(d.body); return cs.fontSize === '20px' && cs.backgroundColor === ${JSON.stringify(rgb('#08171b'))};`) === true);
    check('status and progress are shown after the restart', (await js<string>(`document.querySelector('[data-testid="reader-status"]').textContent`)).startsWith('Finished') && /Section 4 of 5 · page \d+ of \d+/.test(await progressText()), await progressText());
    await shot('restored');

    await showPanel('bookmarks');
    await must(`document.querySelectorAll('.reader-bookmarks [data-bookmark-id]').length === 2`, 'bookmarks listed after restart');
    await realClick('[data-bookmark-id] [data-action="bookmark-open"]');
    await readySection(exp.bookmarks[0]!.spineIndex);
    check('a bookmark made before the restart still jumps to its place', (await sectionOf()) === exp.bookmarks[0]!.spineIndex && (await visible(exp.bookmarks[0]!.quote)), exp.bookmarks[0]);

    // scrolling mode survives a restart too: switch, move, and the place is stored for the next check
    await realClick('[data-action="mode-scroll"]');
    await sleep(600);
    check('switching to scrolling keeps the bookmarked place', await visible(exp.bookmarks[0]!.quote));

    // ---- a stored anchor that no longer exists: honest fallback with a message ------------------------------------------
    await waitState(lantern.id, (s) => s.mode === 'scroll');
    store.db.prepare("UPDATE reader_state SET locator_json = json_set(locator_json, '$.anchor', 987654) WHERE library_item_id = ?").run(lantern.id);
    await realClick('[data-action="back"]');
    await selectItem('The Lantern Orchard');
    await realClick('[data-action="details-read"]');
    await readySection(exp.bookmarks[0]!.spineIndex);
    const msg = await js<string>(`document.querySelector('[data-testid="reader-message"]')?.textContent ?? ''`);
    check('when the saved element no longer exists the reader says so and opens the same part of the section', /exact spot could not be found/.test(msg), msg);
    await realClick('[data-action="dismiss-message"]');

    // ---- the stored original changed: stale location and bookmarks explain why and offer the nearest section ---------------
    await realClick('[data-action="back"]');
    store.db.prepare('UPDATE source_files SET source_revision = 2 WHERE id = ?').run(lantern.source!.id);
    await selectItem('The Lantern Orchard');
    await realClick('[data-action="details-read"]');
    await must(`document.querySelector('[data-testid="reader-message"]')`, 'stale location message');
    const stale = await js<string>(`document.querySelector('[data-testid="reader-message"]').textContent`);
    check('a changed original is reported instead of a made-up place', /stored book changed after this place was saved/.test(stale), stale);
    await showPanel('bookmarks');
    await must(`document.querySelector('.reader-bookmarks [data-bookmark-id]')`, 'bookmarks after change');
    const warn = await js<string>(`document.querySelector('.bookmark-warning')?.textContent ?? ''`);
    check('each stale bookmark carries the reason', /changed after this place was saved/.test(warn), warn);
    await realClick('[data-bookmark-id] [data-action="bookmark-open"]');
    await sleep(600);
    check('opening a stale bookmark goes to the nearest section and says so', /Opened the nearest section/.test(await js<string>(`document.querySelector('[data-testid="reader-message"]')?.textContent ?? ''`)));
    store.db.prepare('UPDATE source_files SET source_revision = 1 WHERE id = ?').run(lantern.source!.id);

    return checks;
  }
  // ================================================================================================================
  // Third-party EPUB corpus (Task 7 follow-up): c1 imports and walks every book (contents, images, links, notices),
  // c2 paginates, reflows and checks that the place is kept, and measures the search worker, c3 runs after a restart.
  if (phase === 'c1' || phase === 'c2' || phase === 'c3') return runCorpusPhase();
  throw new Error('unknown reader phase ' + phase);

  async function runCorpusPhase(): Promise<Check[]> {
    const corpusDir = resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'epub', 'corpus');
    interface CorpusEntry { file: string; expect: { spine: number; images: number; layout: string; textless?: boolean; internalLinks?: boolean } }
    const manifest = (JSON.parse(readFileSync(join(corpusDir, 'manifest.json'), 'utf8')) as { files: CorpusEntry[] }).files;
    const mapFile = join(inbox, 'corpus-map.json');
    const placesFile = join(inbox, 'corpus-places.json');
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });
    const fontSize = () => js<number>(`parseInt(getComputedStyle(${FRAME}.contentDocument.body).fontSize)`);
    const pagesOf = async (): Promise<{ page: number; pages: number }> => {
      const m = /page (\d+) of (\d+)/.exec(await progressText());
      return { page: Number(m?.[1] ?? 0), pages: Number(m?.[2] ?? 0) };
    };
    const changeFont = async (button: 'font-larger' | 'font-smaller', times: number) => {
      const start = await fontSize();
      for (let i = 0; i < times; i++) await realClick(`[data-action="${button}"]`);
      await must(`parseInt(getComputedStyle(${FRAME}.contentDocument.body).fontSize) ${button === 'font-larger' ? '>' : '<'} ${start}`, 'the text size to change');
      await sleep(700);
    };

    if (phase === 'c1') {
      if (store.library.list({ kind: 'imported' }).length !== 0) throw new Error('c1 needs a fresh data directory');
      await openLibrary(true);
      const map: Record<string, string> = {};
      for (const f of manifest) {
        const before = new Set(store.library.list({ kind: 'imported' }).map((e) => e.id));
        ctx.importPicker.pick = async () => [join(corpusDir, f.file)];
        await realClick('[data-action="import"]');
        await must(`document.querySelectorAll('.import-job[data-state="succeeded"]').length === 1`, 'the import of ' + f.file, 30000);
        const added = store.library.list({ kind: 'imported' }).filter((e) => !before.has(e.id));
        check(`${f.file}: imports as one EPUB book`, added.length === 1 && added[0]!.format === 'epub', added.map((e) => e.format));
        map[f.file] = added[0]!.id;
        await realClick('.import-job [data-action="dismiss-import"]');
      }
      writeFileSync(mapFile, JSON.stringify(map));

      for (const f of manifest) {
        const id = map[f.file]!;
        const n = f.expect.spine;
        await openReaderByHash(id);
        await readySection(0);
        await showPanel('contents');
        const head = await js<{ buttons: number; notices: string; note: string; mode: string; heading: string }>(`({
          buttons: document.querySelectorAll('.reader-contents button').length,
          notices: [...document.querySelectorAll('[data-testid="reader-notices"] li')].map(x => x.textContent).join('\\n'),
          note: document.querySelector('[data-testid="scroll-note"]')?.textContent ?? '',
          mode: document.querySelector('[data-testid="epub-reader"]').dataset.mode, heading: document.querySelector('.reader-book')?.textContent ?? '' })`);
        check(`${f.file}: the contents list is shown and the book opens in Scroll mode`, head.buttons > 0 && head.mode === 'scroll', head);
        check(`${f.file}: Scroll mode says it shows one section at a time (exact shared text)`, head.note === SCROLL_MODE_NOTE, head.note);
        const notified = head.notices.split('\n').includes(FIXED_LAYOUT_NOTICE);
        check(`${f.file}: the fixed-layout notice appears exactly when the book is fixed-layout`, notified === (f.expect.layout === 'fixed') && (f.expect.layout !== 'fixed' || !/fixed-layout/i.test(head.notices.replace(FIXED_LAYOUT_NOTICE, ''))), head.notices);

        // Walk every section in reading order (Scroll mode shows one at a time), counting pictures and checking safety.
        let images = 0, loaded = 0, unsafe = 0, textChars = 0;
        const linkDone = { spine: false, frag: false };
        for (let s = 0; s < n; s++) {
          if (s > 0) { await realClick('[data-action="next"]'); await readySection(s); }
          const m = await F<{ img: number; ok: number; bad: number; chars: number }>(`
            const imgs = [...d.querySelectorAll('img')];
            return { img: imgs.length, ok: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
              bad: d.querySelectorAll('script, iframe, object, embed, form, [onclick], [onerror]').length, chars: d.body.innerText.trim().length };`);
          images += m?.img ?? 0; loaded += m?.ok ?? 0; unsafe += m?.bad ?? 0; textChars += m?.chars ?? 0;
          for (const kind of ['spine', 'frag'] as const) {
            if (linkDone[kind]) continue;
            const sel = kind === 'spine' ? 'a[data-nct-spine]' : 'a[data-nct-frag]:not([data-nct-spine])';
            const link = await F<{ x: number; y: number; spine: number | null; frag: string | null } | null>(`
              const a = [...d.querySelectorAll(${JSON.stringify(sel)})].find(x => x.getClientRects().length > 0 && !x.closest('[hidden]'));
              if (!a) return null;
              a.scrollIntoView({ block: 'center' });
              const r = a.getBoundingClientRect(); const fr = f.getBoundingClientRect();
              return { x: fr.x + r.x + Math.min(r.width / 2, 6), y: fr.y + r.y + r.height / 2, spine: a.dataset.nctSpine === undefined ? null : Number(a.dataset.nctSpine), frag: a.dataset.nctFrag ?? null };`);
            if (!link) continue;
            linkDone[kind] = true;
            await mouseClick(link.x, link.y);
            const target = link.spine ?? s;
            await readySection(target);
            const where = await F<boolean>(`
              ${link.frag ? `const el = d.getElementById(${JSON.stringify(link.frag)}); if (!el) return false; const r = el.getBoundingClientRect(); return r.top < f.contentWindow.innerHeight && r.bottom > -2;` : 'return true;'}`);
            check(`${f.file}: an internal ${kind === 'spine' ? 'link to another section' : 'link within a section'} (from section ${s}) goes to ${link.spine !== null ? 'section ' + link.spine : 'its own section'}${link.frag ? ' and brings #' + link.frag + ' into view' : ''}`, (await sectionOf()) === target && where === true, { target, now: await sectionOf(), frag: link.frag });
            while ((await sectionOf()) !== s) {
              const dir = (await sectionOf()) > s ? 'prev' : 'next';
              const at = await sectionOf();
              await realClick(`[data-action="${dir}"]`);
              await readySection(dir === 'prev' ? at - 1 : at + 1);
            }
          }
        }
        check(`${f.file}: all ${n} sections were shown in reading order`, (await sectionOf()) === n - 1 && /Section \d+ of \d+/.test(await progressText()) && (await progressText()).includes(`Section ${n} of ${n}`), await progressText());
        check(`${f.file}: pictures from the archive load (${images} shown, at least ${f.expect.images} expected)`, images >= f.expect.images && loaded === images, { images, loaded });
        check(`${f.file}: no script, frame, object, form or handler reached the page`, unsafe === 0, unsafe);
        check(`${f.file}: ${f.expect.textless ? 'the page pictures have no text, as expected' : 'the sections have readable text'}`, f.expect.textless ? textChars < 200 : textChars > 20, textChars);
        // A contents entry opens its section.
        await showPanel('contents');
        const entry = await js<string | null>(`(() => { const bs = [...document.querySelectorAll('.reader-contents button:not([disabled])')]; const b = bs[bs.length - 1]; return b ? b.textContent : null; })()`);
        if (entry) {
          await realClick('.reader-contents button:not([disabled])', entry);
          await sleep(600);
          await readySection(await sectionOf());
          // Several contents entries can point into one section and the reader marks the section's main entry, so only "one entry is marked" is checked.
          check(`${f.file}: choosing the last contents entry (${JSON.stringify(entry)}) opens a section and the contents mark exactly one current entry`, (await js<number>(`document.querySelectorAll('.reader-contents button[aria-current="location"]').length`)) === 1 && (await sectionOf()) >= 0, entry);
        }
        check(`${f.file}: no network request was made`, requests.length === 0, requests);
        if (f.file === 'idpf-page-blanche.epub') await shot('page-blanche-fixed-layout');
      }
      return checks;
    }

    const map = JSON.parse(readFileSync(mapFile, 'utf8')) as Record<string, string>;
    if (phase === 'c2') {
      const places: Record<string, { itemId: string; spineIndex: number; quote: string; textless: boolean }> = {};
      for (const f of manifest) {
        const id = map[f.file]!;
        const src = store.reader.source(id);
        const ref = { itemId: id, sourceId: src.sourceId, sourceRevision: src.sourceRevision, title: src.title, author: src.author };
        const info = new EpubService().openBook(store.files.resolve(src.managedPath), ref);
        const mid = Math.floor(f.expect.spine / 2);
        // Start from a stored place in the middle of the book, in Pages mode, the way a returning reader would find it.
        await js(`location.hash = '#/library'`);
        await must(`document.getElementById('library-sort')`, 'the Library');
        store.reader.saveState(id, { sourceId: src.sourceId, locator: { v: 1, kind: 'epub', sourceId: src.sourceId, sourceRevision: src.sourceRevision, spineIndex: mid, spineId: info.spine[mid]!.id, anchor: null, offset: 0, progression: 0, quote: '' }, mode: 'paged', progress: mid / f.expect.spine });
        await openReaderByHash(id);
        await readySection(mid);
        check(`${f.file}: opens in Pages mode at the stored section`, (await modeOf()) === 'paged' && (await sectionOf()) === mid && (await js<number>(`document.querySelectorAll('[data-testid="scroll-note"]').length`)) === 0, { mode: await modeOf(), section: await sectionOf() });
        await must(`/page 1 of \\d+/.test(document.getElementById('reader-progress').textContent)`, 'a page count');
        const first = await pagesOf();
        check(`${f.file}: pagination counts at least one page (${first.pages})`, first.pages >= 1 && first.page === 1, first);
        const turns = Math.min(first.pages - 1, 4);
        if (turns > 0) {
          await focusFrame();
          for (let i = 0; i < turns; i++) await key('Right');
          const now = await pagesOf();
          check(`${f.file}: Right turns ${turns} page(s) to page ${turns + 1} of ${first.pages}`, now.page === turns + 1 && now.pages === first.pages, now);
          await key('Left');
          check(`${f.file}: Left turns back one page`, (await pagesOf()).page === turns, await pagesOf());
          await key('Right');
        }
        // The reader saves a place when the reader moves or changes the view. A one-page section that was only opened keeps the stored
        // place (start of the section), so a mode change is made first to have the words at the top of the page recorded.
        // A section that fits on one page and was only opened keeps its stored place, which is "the start of the section" (anchor null):
        // the reader never moved, and a reflow keeps the place that was asked for. The words at the top are then read from the page itself.
        const startOnly = first.pages === 1 && !f.expect.textless;
        const hasWords = (s: EpubState) => s.mode === 'paged' && s.locator?.spineIndex === mid && (f.expect.textless || startOnly || (s.locator?.anchor !== null && (s.locator?.quote.length ?? 0) > 0));
        let st = await waitState(id, hasWords, 2500);
        if (!st || !hasWords(st)) {
          await realClick('[data-action="mode-scroll"]');
          await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'scroll'`, 'scroll mode');
          await sleep(500);
          await realClick('[data-action="mode-paged"]');
          await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'paged'`, 'paged mode');
          await sleep(500);
          st = await waitState(id, hasWords);
        }
        const quote = startOnly ? ((await frameText()).split(/\n+/).map((s) => s.trim()).find(Boolean) ?? '').slice(0, 30) : (st?.locator?.quote ?? '');
        if (startOnly) {
          check(`${f.file}: a one-page section keeps its stored place (the start of the section)`, !!st?.locator && st.locator.spineIndex === mid && !('page' in st.locator) && quote.length > 0, st?.locator);
          check(`${f.file}: the words at the top of the page are on screen`, await visible(quote), quote);
        } else if (f.expect.textless) {
          check(`${f.file}: a picture-only page saves its section and progress`, !!st?.locator && st.locator.spineIndex === mid && st.locator.anchor === null, st?.locator);
        } else {
          check(`${f.file}: the saved place is logical (section, element, words), not a page number`, !!st?.locator && st.locator.anchor !== null && quote.length > 0 && !('page' in st.locator), st?.locator);
          check(`${f.file}: the saved words are on screen`, await visible(quote), quote);
        }
        // Reflow: bigger text, then another mode and back. The same words must stay on screen.
        await changeFont('font-larger', 2);
        const big = await pagesOf();
        if (!f.expect.textless) check(`${f.file}: after bigger text the same words are still on screen (${first.pages} -> ${big.pages} pages)`, await visible(quote), { quote, first, big });
        await realClick('[data-action="mode-scroll"]');
        await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'scroll'`, 'scroll mode');
        await sleep(700);
        if (!f.expect.textless) check(`${f.file}: switching to Scroll keeps the place`, await visible(quote), quote);
        else check(`${f.file}: switching to Scroll keeps the section and shows its picture`, (await sectionOf()) === mid && (await F<boolean>(`const i = d.querySelector('img'); return !!i && i.naturalWidth > 0;`)) === true);
        await realClick('[data-action="mode-paged"]');
        await must(`document.querySelector('[data-testid="epub-reader"]').dataset.mode === 'paged'`, 'paged mode');
        await sleep(700);
        if (!f.expect.textless) check(`${f.file}: and back to Pages keeps it too`, await visible(quote), quote);
        await changeFont('font-smaller', 2);
        const final = await waitState(id, hasWords);
        places[f.file] = { itemId: id, spineIndex: mid, quote: startOnly ? quote : (final?.locator?.quote ?? ''), textless: !!f.expect.textless };
        if (f.expect.layout === 'fixed') await shot('page-blanche-paged');
      }
      writeFileSync(placesFile, JSON.stringify(places));

      // ---- the search worker: main thread stays responsive, results carry provenance, newer searches replace older ones ----
      const seId = map['se-the-lady-of-the-barge.epub']!;
      let last = Date.now(), worst = 0, ticks = 0;
      const timer = setInterval(() => { const t = Date.now(); worst = Math.max(worst, t - last); last = t; ticks++; }, 10);
      // One search of this small book takes tens of milliseconds, so run many in a row to keep the worker busy for a few seconds.
      const found = await js<{ ok: boolean; data?: { hits: { spineId: string; spineIndex: number }[]; sourceRevision: number; truncated: boolean }; error?: { code: string } }>(`(async () => {
        let r; for (const q of ['the', 'and', 'barge', 'lady', 'the', 'was', 'with', 'captain', 'the', 'and', 'that', 'said', 'the', 'and', 'man', 'the', 'his', 'her', 'the', 'for']) r = await window.nocturne.invoke('epub:find', { itemId: ${JSON.stringify(seId)}, query: q });
        return await window.nocturne.invoke('epub:find', { itemId: ${JSON.stringify(seId)}, query: 'the' });
      })()`);
      clearInterval(timer);
      check('the search finds matches in a real book and every match names its section id and the source revision', found.ok && (found.data?.hits.length ?? 0) > 20 && found.data!.hits.every((h) => typeof h.spineId === 'string' && h.spineId.length > 0) && found.data!.sourceRevision === 1, found.ok ? found.data?.hits.length : found.error);
      check('the main process kept running while the worker searched (longest gap between 10 ms timer ticks)', ticks > 50 && worst < 250, { worst, ticks });
      console.log(`SMOKE_NOTE corpus search: longest main-thread gap ${worst} ms over ${ticks} ticks`);
      const pair = await js<[{ ok: boolean; error?: { code: string; details: { reason?: string } } }, { ok: boolean; data?: { query: string } }]>(`(async () => {
        const a = window.nocturne.invoke('epub:find', { itemId: ${JSON.stringify(seId)}, query: 'barge' });
        const b = window.nocturne.invoke('epub:find', { itemId: ${JSON.stringify(seId)}, query: 'lady' });
        return [await a, await b];
      })()`);
      check('a newer search cancels the older one, which reports CANCELLED (superseded), and the newer one completes', !pair[0].ok && pair[0].error?.code === 'CANCELLED' && pair[0].error.details.reason === 'superseded' && pair[1].ok && pair[1].data?.query === 'lady', pair);
      const idle = await js<{ ok: boolean }>(`window.nocturne.invoke('epub:findCancel')`);
      check('cancelling when nothing is running is harmless', idle.ok === true);
      return checks;
    }

    // ---- c3: after a restart ----------------------------------------------------------------------------------------
    const places = JSON.parse(readFileSync(placesFile, 'utf8')) as Record<string, { itemId: string; spineIndex: number; quote: string; textless: boolean }>;
    for (const f of manifest) {
      const p = places[f.file]!;
      check(`${f.file}: the stored place survived the restart`, stateOf(p.itemId)?.locator?.spineIndex === p.spineIndex && stateOf(p.itemId)?.mode === 'paged', stateOf(p.itemId)?.locator);
      await js(`location.hash = '#/library'`);
      await must(`document.getElementById('library-sort')`, 'the Library');
      await openReaderByHash(p.itemId);
      await readySection(p.spineIndex);
      const same = p.textless ? await F<boolean>(`const i = d.querySelector('img'); return !!i && i.naturalWidth > 0;`) === true : await visible(p.quote);
      check(`${f.file}: after a restart it opens in Pages mode at the same section and the same ${p.textless ? 'picture' : 'words'}`, (await modeOf()) === 'paged' && (await sectionOf()) === p.spineIndex && same, { mode: await modeOf(), section: await sectionOf(), quote: p.quote });
      if (f.expect.layout === 'fixed') check(`${f.file}: the fixed-layout notice is still shown after the restart`, (await js<string>(`document.querySelector('[data-testid="reader-notices"]')?.textContent ?? ''`)).includes(FIXED_LAYOUT_NOTICE));
    }
    return checks;
  }
}
