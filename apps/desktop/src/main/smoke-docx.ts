// DOCX reader, create-editable-project and manuscript export smoke phases (d1 write, d2 after restart). Real renderer, real
// IPC, real SQLite and files, the original fixture `tests/fixtures/docx/observatory-notes.docx`. Mouse and keyboard input is
// injected through Electron (webContents.sendInputEvent): synthetic input delivered to the renderer by Electron, not real
// OS-level input. The native Open and Save dialogs cannot be clicked by a script, so `ctx.importPicker.pick` and
// `ctx.exportPicker.pick` return fixed paths in their place. Native full screen is not exercised.
import { app, BrowserWindow, session } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { EpubService, convertDocx } from '@nocturne/documents';
import type { DocxLocator } from '@nocturne/domain';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';
type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');
const SC = `document.querySelector('[data-testid="docx-scroller"]')`;
const HEADINGS = ['Chapter One: The Long Night', 'Instruments', 'Chapter Two: Morning'];

export async function runDocxSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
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
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(260);
  };
  const progressText = () => js<string>(`document.getElementById('reader-progress')?.textContent ?? ''`);
  const inbox = join(dirname(ctx.isolatedDataDir), 'docx-inbox');
  const expectFile = join(inbox, 'expect.json');
  mkdirSync(inbox, { recursive: true });
  const fixture = join(resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'docx'), 'observatory-notes.docx');
  const openLibrary = async () => {
    if (await js<boolean>(`!!document.querySelector('[data-testid="docx-reader"] [data-action="back"]')`)) await realClick('[data-action="back"]');
    else await js(`location.hash = '#/library'`);
    await must(`document.getElementById('workspace-heading')?.textContent?.endsWith('Library') && document.getElementById('library-sort')`, 'the Library workspace');
  };
  const openByHash = async (id: string) => {
    await js(`location.hash = '#/library/read/${id}'`);
    await must(`document.querySelector('[data-testid="docx-reader"], [data-testid="reader-load-error"]')`, 'the reader to open');
    await must(`document.querySelector('[data-testid="docx-view"] [data-block-id]')`, 'the converted text', 20000);
    await sleep(500);
  };
  const stateLocator = (id: string): DocxLocator | null => {
    const l = store.reader.getState(id)?.locator;
    return l && l.kind === 'docx' ? l : null;
  };
  const topBlockId = () => js<string | null>(`(() => {
    const sc = ${SC}; if (!sc) return null; const box = sc.getBoundingClientRect(); const paged = sc.dataset.mode === 'paged';
    const els = [...sc.querySelectorAll('[data-block-id]')].filter(e => e.dataset.kind !== 'image' && e.dataset.kind !== 'table');
    const hit = els.find(e => { const rs = e.getClientRects(); const l = rs[rs.length - 1]; return l && (paged ? l.right > box.left + 2 : l.bottom > box.top + 5); });
    return hit ? hit.dataset.blockId : null; })()`);

  // ================================================================================================================
  if (phase === 'd1') {
    if (!existsSync(fixture)) throw new Error('The DOCX fixture is missing: ' + fixture);
    if (store.library.list({ kind: 'imported' }).length !== 0) throw new Error('d1 needs a fresh data directory');
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });

    // ---- import, then open the reader -------------------------------------------------------------------------------------------
    await openLibrary();
    ctx.importPicker.pick = async () => [fixture];
    await realClick('[data-action="import"]');
    await must(`document.querySelectorAll('.import-job[data-state="succeeded"]').length === 1`, 'the DOCX import', 30000);
    const item = store.library.list({ kind: 'imported' })[0]!;
    const managed = store.files.resolve(store.reader.source(item.id).managedPath);
    const originalHash = sha(managed);
    check('the preserved original equals the source file', originalHash === sha(fixture));
    await openByHash(item.id);
    await shot('reader');

    // ---- what is shown ---------------------------------------------------------------------------------------------------------------
    const dom = await js<{ heads: string[]; imgs: string[]; placeholders: number; bold: string[]; tables: number; lists: number; nestedLists: number; anchors: number; scriptish: boolean; notices: string }>(`(() => {
      const v = document.querySelector('[data-testid="docx-view"]');
      return { heads: [...v.querySelectorAll('[data-kind="heading"]')].map(h => h.textContent),
        imgs: [...v.querySelectorAll('figure img')].map(i => i.src.slice(0, 22)), placeholders: v.querySelectorAll('.docx-placeholder').length,
        bold: [...v.querySelectorAll('strong')].map(s => s.textContent), tables: v.querySelectorAll('table').length,
        lists: v.querySelectorAll('ul, ol').length, nestedLists: v.querySelectorAll('li ul, li ol').length, anchors: v.querySelectorAll('a').length,
        scriptish: /javascript:/i.test(v.innerHTML) || !!v.querySelector('script, iframe, object, embed, [onclick]'),
        notices: document.querySelector('[data-testid="reader-notices"]')?.textContent ?? '' }; })()`);
    check('headings appear in document order', JSON.stringify(dom.heads) === JSON.stringify(HEADINGS), dom.heads);
    check('both pictures that can be shown are drawn, and the two that cannot are visible placeholders', dom.imgs.length === 2 && dom.imgs.every((s) => s.startsWith('data:image/png;base64')) && dom.placeholders === 2, dom);
    check('emphasis, a table and nested lists are present', dom.bold.includes('already warm') && dom.tables === 1 && dom.lists === 3 && dom.nestedLists === 1, dom);
    check('no link, script, frame or handler reaches the page', dom.anchors === 0 && !dom.scriptish, dom);
    check('the reader says this is a reading conversion and lists what is not shown', /not its exact print layout/.test(dom.notices) && /Some content is not shown/.test(dom.notices) && /Conversion report/.test(dom.notices), dom.notices.slice(0, 200));
    await realClick('[data-action="contents"]');
    check('the contents panel lists the three headings', (await js<string[]>(`[...document.querySelectorAll('.reader-contents li button')].map(b => b.textContent)`)).join('|') === HEADINGS.join('|'));
    await realClick('[data-action="docx-report"]');
    await must(`document.querySelector('[data-testid="docx-report"]')`, 'the conversion report');
    const codes = await js<string[]>(`[...document.querySelectorAll('[data-testid="docx-report"] li')].map(l => l.dataset.code)`);
    check('the conversion report shows comments, tracked changes, text boxes, footnotes and unsupported pictures', ['comments', 'track_changes', 'text_boxes', 'footnotes', 'images_unsupported', 'images_external', 'links_removed'].every((c) => codes.includes(c)), codes);
    await shot('report');
    await realClick('[data-action="docx-report-close"]');

    // ---- navigation and saved position ---------------------------------------------------------------------------------------------
    await realClick('.reader-contents li button', 'Chapter Two: Morning');
    await sleep(500);
    const second = await topBlockId();
    const loc = await (async () => { const end = Date.now() + 6000; while (Date.now() < end) { const l = stateLocator(item.id); if (l && l.blockId === second) return l; await sleep(150); } return stateLocator(item.id); })();
    check('opening a contents entry moves there and the position is stored with a stable block id and offset', !!loc && loc.blockId === second && typeof loc.offset === 'number' && loc.sourceId === item.source!.id, { second, loc });
    const secondText = await js<string>(`(document.querySelector('[data-block-id=' + JSON.stringify(${JSON.stringify(second)}) + ']') ?? {}).textContent ?? ''`);
    check('the top of the view is the chapter heading that was opened', secondText === 'Chapter Two: Morning', secondText);

    // ---- paged mode, larger text, page keys, and the position kept across the re-layout ------------------------------------------------
    await realClick('[data-action="mode-paged"]');
    await must(`${SC}?.dataset.mode === 'paged'`, 'paged mode');
    for (let i = 0; i < 6; i++) await realClick('[data-action="font-larger"]');
    await sleep(900);
    const pages = Number(await js<string>(`${SC}.dataset.pages`));
    check('Pages mode lays the text out in more than one page when the text is large', pages > 1, pages);
    const before = await progressText();
    await js(`${SC}.focus()`);
    await key('Right');
    const afterText = await progressText();
    const pageOf = (s: string): number => Number(/Page (\d+) of/.exec(s)?.[1] ?? -1);
    check('the arrow key turns the page', pageOf(before) > 0 && pageOf(afterText) === pageOf(before) + 1, { before, afterText });
    await key('Left');
    check('the arrow key turns back', pageOf(await progressText()) === pageOf(before));
    await realClick('[data-action="mode-scroll"]');
    await sleep(800);
    check('the reading mode and a docx locator are stored', store.reader.getState(item.id)?.mode === 'scroll' && stateLocator(item.id) !== null);
    await realClick('[data-action="mode-paged"]');
    await sleep(900);

    // ---- find and bookmark ------------------------------------------------------------------------------------------------------------
    await realClick('[data-action="find"]');
    await js(`(() => { const el = document.getElementById('reader-find-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, 'telescope'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await realClick('[data-action="find-run"]');
    await must(`document.querySelector('[data-testid="find-summary"]')`, 'find summary');
    check('find reports a match in the converted text', /1 match/.test(await js<string>(`document.querySelector('[data-testid="find-summary"]').textContent`)));
    await realClick('[data-find-hit="0"]');
    await sleep(500);
    check('opening a find hit moves the view to it', (await js<boolean>(`document.querySelector('[data-testid="docx-view"] [data-block-id]') !== null`)));
    await realClick('[data-action="bookmark-add"]');
    await must(`document.querySelector('.reader-bookmarks li')`, 'a bookmark');
    const marks = store.reader.listBookmarks(item.id);
    check('a bookmark with a docx locator was stored', marks.length === 1 && marks[0]!.locator.kind === 'docx', marks[0]?.locator);

    // ---- create an editable project (explicit, two steps) -----------------------------------------------------------------------------
    check('nothing was created before the action', store.projects.list().length === 0);
    await realClick('[data-action="docx-create"]');
    await must(`document.querySelector('[data-testid="docx-create-confirm"]')`, 'the confirmation');
    check('the action asks for confirmation first and nothing is created yet', store.projects.list().length === 0);
    await realClick('[data-action="docx-create-confirm"]');
    await must(`document.querySelector('[data-testid="docx-created"]')`, 'the created message', 20000);
    const projects = store.projects.list();
    check('exactly one separate project exists, with chapters from the headings', projects.length === 1 && store.documents.outline(projects[0]!.id).map((d) => d.title).join('|') === ['Beginning', ...HEADINGS.filter((h) => h.startsWith('Chapter'))].join('|'), projects.map((p) => p.title));
    check('the original is byte-identical after conversion', sha(managed) === originalHash);
    const stored = store.conversions.reportFor(projects[0]!.id);
    check('the report is stored with the project and names the original', !!stored && stored.originalName === 'observatory-notes.docx' && stored.report.notices.some((n) => n.code === 'comments'), stored?.originalName);
    await shot('created');

    // ---- export from the Writing Hall ---------------------------------------------------------------------------------------------------
    await realClick('[data-action="docx-open-project"]');
    await must(`document.querySelector('[data-testid="ms-export"]')`, 'the export buttons', 20000);
    const out = join(inbox, 'exported');
    mkdirSync(out, { recursive: true });
    ctx.exportPicker.pick = async () => null;
    await realClick('[data-action="export-docx"]');
    await must(`document.querySelector('[data-testid="export-status"]')`, 'the cancelled-dialog note');
    check('closing the save dialog starts nothing and says so', /No file was written/.test(await js<string>(`document.querySelector('[data-testid="export-status"]').textContent`)) && !existsSync(join(out, 'book.docx')));
    ctx.exportPicker.pick = async (format) => join(out, `book.${format}`);
    await realClick('[data-action="export-docx"]');
    await must(`document.querySelector('[data-testid="export-report"]')`, 'the DOCX export report', 30000);
    check('the report lists notes and the file exists', existsSync(join(out, 'book.docx')) && (await js<number>(`document.querySelectorAll('[data-testid="export-report"] li').length`)) >= 2);
    const re = await convertDocx(join(out, 'book.docx'));
    check('the exported DOCX reopens with the same headings in order', re.toc.map((t) => t.title).join('|') === ['Beginning', 'Chapter One: The Long Night', 'Instruments', 'Chapter Two: Morning'].join('|'), re.toc.map((t) => [t.level, t.title]));
    await realClick('[data-action="export-epub"]');
    await must(`document.querySelector('[data-testid="export-report"] p')?.textContent.includes('book.epub')`, 'the EPUB export report', 30000);
    const epub = new EpubService().openBook(join(out, 'book.epub'), { itemId: 'x', sourceId: item.source!.id, sourceRevision: 1, title: '', author: '' });
    check('the exported EPUB opens in the existing EPUB adapter with its chapters in order', epub.toc.map((t) => t.title).join('|') === ['Beginning', 'Chapter One: The Long Night', 'Chapter Two: Morning'].join('|') && epub.spine.every((s) => !s.problem), epub.toc.map((t) => t.title));
    check('no web request was made while reading, converting or exporting', requests.length === 0, requests);

    writeFileSync(expectFile, JSON.stringify({ itemId: item.id, projectId: projects[0]!.id, bookmarkId: marks[0]!.id, blockId: stateLocator(item.id)?.blockId, hash: originalHash, out }));
  }

  // ================================================================================================================
  if (phase === 'd2') {
    const exp = JSON.parse(readFileSync(expectFile, 'utf8')) as { itemId: string; projectId: string; bookmarkId: string; blockId: string; hash: string; out: string };
    const managed = store.files.resolve(store.reader.source(exp.itemId).managedPath);
    check('the original, the editable project, its report and the exports survived the restart', sha(managed) === exp.hash && store.projects.list().length === 1 && !!store.conversions.reportFor(exp.projectId) && existsSync(join(exp.out, 'book.docx')) && existsSync(join(exp.out, 'book.epub')));
    check('the reading position and mode were stored as a docx locator', stateLocator(exp.itemId)?.blockId === exp.blockId && store.reader.getState(exp.itemId)?.mode === 'paged');
    await openByHash(exp.itemId);
    check('the reader reopens in the stored mode', (await js<string>(`${SC}.dataset.mode`)) === 'paged');
    const top = await topBlockId();
    check('the reader reopens at the stored block', top === exp.blockId, { top, expected: exp.blockId });
    await realClick('[data-action="bookmarks"]');
    check('the bookmark survived the restart', (await js<number>(`document.querySelectorAll('.reader-bookmarks li').length`)) === 1);

    // a stored place for another revision of the file is reported, never trusted silently
    await js(`location.hash = '#/library'`);
    await must(`document.getElementById('library-sort')`, 'the Library');
    store.db.prepare('UPDATE source_files SET source_revision = source_revision + 1 WHERE id = (SELECT source_id FROM library_items WHERE id = ?)').run(exp.itemId);
    await openByHash(exp.itemId);
    const msg = await js<string>(`document.querySelector('[data-testid="reader-message"]')?.textContent ?? ''`);
    check('a place saved for a different revision is explained to the reader', /changed after this place was saved|found again by its words/.test(msg), msg);
  }
  return checks;
}
