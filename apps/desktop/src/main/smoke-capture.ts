// Capture smoke phases k1 (write) and k2 (restart): reading references (EPUB, PDF, DOCX), assistant ideas (reader and Writing Hall),
// the confirm dialog, journal References bookmark, keyboard planned-use assignment, immutable provenance, and "Open source" with a way back.
// REAL renderer, preload, IPC, SQLite and the real readers. Input is injected through Electron
// (synthetic, not OS-level). Text selections inside the books are made with the DOM selection API, because a script cannot drag.
//
// The chat server is a local MOCK that streams scripted text. It proves what the APP sends (nothing, during capture) and does with a
// reply; it says nothing about a real model. A live check with a real local model is separate (docs/VALIDATION_LOG.md).
import { app, BrowserWindow, session } from 'electron';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertSmokeDataDir } from './smoke-guard';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke, reloadSmokeApp } from './smoke-navigation';
import { DEFAULT_ASSISTANT_ID, type JournalContext } from '@nocturne/domain';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
interface Seen { url: string; body: string }
type Script = (res: ServerResponse) => void;

const delta = (content: string): string => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`;
const done = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;
const stream = (parts: string[]): Script => (res) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const p of parts) res.write(delta(p)); res.write(done); res.end(); };

async function startChatMock(): Promise<{ url: string; seen: Seen[]; setScript(s: Script): void; close(): Promise<void> }> {
  const seen: Seen[] = [];
  let script: Script = stream(['ok']);
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s: Seen = { url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') };
      seen.push(s);
      if (req.method === 'GET' && s.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'chat-m' }] })); return; }
      if (s.url === '/v1/chat/completions') return script(res);
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
    });
  });
  await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, seen, setScript: (s) => { script = s; }, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

interface NoteRow { id: string; title: string; body: string; tags: string[]; projectId: string; purpose?:'idea'|'reference' }
interface Prov { kind: string; reading: null | { state: string; quote: string; bookTitle: string; reason: string | null; open: { to: string }; locator: { kind: string; pageIndex?: number; blockId?: string } }; assistant: null | { state: string; modelId: string; profileId: string; profileName: string; messageId: string } }

export async function runCaptureSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  const wc = win.webContents;
  const { store } = ctx;
  const shots = process.env.NOCTURNE_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const js = <T = unknown>(code: string): Promise<T> =>
    (wc.executeJavaScript(code) as Promise<T>).catch((err) => { console.error('SMOKE_JS_ERROR in: ' + code.slice(0, 240) + ' :: ' + String(err).slice(0, 200)); throw err; });
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[${phase}] ${name}`, ok, detail });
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
    await sleep(200);
  };
  const where = (sel: string, text?: string) => `(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((x) => {
      if (!x.getClientRects().length || x.disabled || (x.checkVisibility && !x.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))) return false;
      for (let p=x.parentElement;p;p=p.parentElement) if(p.tagName==='DETAILS'&&!p.open&&!p.querySelector(':scope > summary')?.contains(x))return false;
      return true;
    });
    const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim().includes(${JSON.stringify(text)}))`};
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
    // Refuse an occluded control rather than sending a plausible click into the book iframe beneath it.
    return hit&&el.contains(hit)?{x,y}:null;
  })()`;
  /** Menus and optional metadata now use disclosures. Open the real enclosing summary before targeting its control. */
  const reveal = async (sel:string,text?:string) => {
    for(let depth=0;depth<5;depth++){
      const next=await js<{x:number;y:number}|null>(`(() => {
        const els=[...document.querySelectorAll(${JSON.stringify(sel)})];
        const el=${text===undefined?'els[0]':`els.find(x=>x.textContent.trim().includes(${JSON.stringify(text)}))`};if(!el)return null;
        // Closed details may still expose layout rectangles in Chromium. Their open state is authoritative.
        const closed=[];for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS'&&!p.open&&!p.querySelector(':scope > summary')?.contains(el))closed.push(p);
        const details=closed.at(-1),summary=details?.querySelector(':scope > summary');if(!summary)return null;
        summary.scrollIntoView({block:'center'});const r=summary.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`);
      if(!next)return;await mouseClick(next.x,next.y);
    }
  };
  const realClick = async (sel: string, text?: string) => {
    await reveal(sel,text);
    const c = await js<{ x: number; y: number } | null>(where(sel, text));
    if (!c) throw new Error('Nothing enabled and visible to click for ' + sel + (text ? ' "' + text + '"' : ''));
    await mouseClick(c.x, c.y);
  };
  /** Two clicks in the same instant, like an impatient double click: the second must not make a second note. */
  const fastDoubleClick = async (sel: string) => {
    const c = await js<{ x: number; y: number } | null>(where(sel));
    if (!c) throw new Error('Nothing to double click for ' + sel);
    await ensureWindowFocus(win, 20000);
    const x = Math.round(c.x), y = Math.round(c.y);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    for (const n of [1, 2]) {
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: n });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: n });
    }
    await sleep(300);
  };
  const press = async (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(250);
  };
  const insert = async (t: string) => { await ensureWindowFocus(win, 20000); wc.insertText(t); await sleep(160); };
  const type = async (sel: string, t: string) => {
    await reveal(sel);
    await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); })()`);
    await insert(t);
  };
  const setSelect = (sel: string, value: string) => js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const text = (sel: string) => js<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
  const hash = () => js<string>('location.hash');
  const inv = <T = unknown>(cmd: string, req?: unknown) =>
    js<{ ok: boolean; data: T; error?: { code: string; message: string } }>(`window.nocturne.invoke(${JSON.stringify(cmd)}${req === undefined ? '' : ', ' + JSON.stringify(req)})`);
  const notesOf = async (projectId: string): Promise<NoteRow[]> => (await inv<NoteRow[]>('note:list', { projectId })).data;
  const provOf = async (noteId: string): Promise<Prov | null> => (await inv<Prov | null>('capture:provenance', { noteId })).data;
  const dialogOpen = () => js<boolean>(`!!document.querySelector('[data-testid="capture-dialog"][open]')`);
  const focusInDialog = () => js<boolean>(`(() => { const d = document.querySelector('dialog[open]'); return !!d && d.contains(document.activeElement); })()`);
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const captureFocus = `(() => {const active=document.activeElement;return !!active&&active.getClientRects().length>0&&(active.matches('[data-action="capture"]')||active.matches('.reader-actions-menu > summary'));})()`;
  /** Store-side fixture setup needs a fresh AppState, but the opening scene is a valid reload entry point. */
  const reloadToLibrary = async () => {
    await reloadSmokeApp(win);
    // Read navigation intentionally resumes a book. The reader's own Back action is the route to its catalog.
    if(!(await js<boolean>(`!!document.querySelector('.hold-library, .reader-shell [data-action="back"]')`)))await navigateSmoke(win,'library');
    await must(`document.querySelector('.hold-library, .reader-shell [data-action="back"]')`,'the restored reading workspace',20000);
    if(await js<boolean>(`!!document.querySelector('.reader-shell [data-action="back"]')`))await realClick('.reader-shell [data-action="back"]');
    await must(`location.hash==='#/library' && document.querySelector('.hold-library')`,'The Hold after reload',20000);
  };
  /** Journal handoffs may already have opened the requested floating card; otherwise use its References bookmark. */
  const openJournalReference = async (title:string) => {
    await must(`document.querySelector('[data-testid="journal-workspace"]') && !document.querySelector('.journal-opening')`, 'the author’s journal and restored preferences',20000);
    if(await js<boolean>(`!!document.querySelector('.journal-floating-card')`))await must(`document.querySelector('.journal-floating-card #note-title, .journal-floating-card .journal-record-editor [role="alert"]')`,'the restored journal card',15000);
    if(await js<boolean>(`document.querySelector('.journal-floating-card #note-title')?.value===${JSON.stringify(title)}`))return;
    if(await js<boolean>(`!!document.querySelector('.journal-floating-card')`))await realClick('[aria-label="Close journal card"]');
    await realClick('#journal-tab-references');
    await must(`[...document.querySelectorAll('.journal-thread-open h3')].some(el=>el.textContent===${JSON.stringify(title)})`,'the reference card',15000);
    await realClick('.journal-thread-open',title);
    await must(`document.querySelector('.journal-floating-card #note-title')?.value===${JSON.stringify(title)}`,'the selected journal entry',15000);
  };
  const guardIsolated = () => {
    assertSmokeDataDir(ctx.isolatedDataDir);
    if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing to change the store: it is not the isolated smoke data directory.');
  };
  /** Moves a book's stored revision (to make it stale, or to make a dialog that was built for the old one refuse). Isolated smoke store only. */
  const bumpRevision = (itemId: string, by: number) => {
    guardIsolated();
    store.db.prepare('UPDATE source_files SET source_revision = source_revision + ? WHERE id = (SELECT source_id FROM library_items WHERE id = ?)').run(by, itemId);
  };

  if (phase !== 'k1' && phase !== 'k2') throw new Error('unknown phase ' + phase);
  const fixtures = resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures');
  const files = { epub: join(fixtures, 'epub', 'the-lantern-orchard.epub'), pdf: join(fixtures, 'pdf', 'lantern-almanac-text.pdf'), docx: join(fixtures, 'docx', 'observatory-notes.docx') };
  for (const f of Object.values(files)) if (!existsSync(f)) throw new Error('A fixture is missing: ' + f);

  // ================================================================================================================
  if (phase === 'k1') {
    guardIsolated();
    if (store.projects.list().length !== 0 || store.library.list({ kind: 'imported' }).length !== 0) throw new Error('k1 needs a fresh data directory');
    const rendererRequests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { rendererRequests.push(d.url); cb({}); });
    const chat = await startChatMock();
    try {
      ctx.imports.start([files.epub, files.pdf, files.docx]);
      await ctx.imports.whenIdle();
      const books = store.library.list({ kind: 'imported' });
      const epub = books.find((b) => b.format === 'epub')!, pdf = books.find((b) => b.format === 'pdf')!, docx = books.find((b) => b.format === 'docx')!;
      check('the three books are imported (EPUB, PDF, DOCX) without a writing project, configured model or source grants', !!epub && !!pdf && !!docx && store.projects.list().length === 0 && store.connections.list().length === 0 && store.assistants.list().every(profile => profile.id === DEFAULT_ASSISTANT_ID && profile.connectionId === null && profile.grants.length === 0));
      await reloadToLibrary();

      // ---- EPUB: no project, no assistant, nothing configured ----
      await js(`location.hash = '#/library/read/${epub.id}'`);
      await must(`document.querySelector('[data-testid="epub-reader"]') && document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book')?.children.length > 0`, 'the EPUB reader', 20000);
      await realClick('[data-action="contents"]');
      await realClick('.reader-contents button', 'Chapter One: The Gate Beneath the Trees');
      await must(`(document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book')?.innerText ?? '').length > 80`, 'chapter text', 20000);
      check('the reader has an "Add to story" action that names its shortcut, and nothing needs to be configured for it', await js<boolean>(`(() => { const b = document.querySelector('[data-action="capture"]'); return !!b && b.textContent.includes('Add to story') && b.getAttribute('aria-keyshortcuts') === 'Control+Shift+B' && b.title.includes('Ctrl+Shift+B'); })()`));
      await realClick('[data-action="capture"]');
      check('with no text selected it says so instead of opening an empty dialog', (await text('[data-testid="capture-note"]')).includes('Select some text') && !(await dialogOpen()));
      const selectEpub = (nth: number) => js<string>(`(() => { const d = document.querySelector('[data-testid="reader-frame"]').contentDocument; const ps = [...d.querySelectorAll('.nct-book p')].filter((p) => p.textContent.trim().length > 60); const r = d.createRange(); r.selectNodeContents(ps[Math.min(${nth}, ps.length - 1)]); const s = d.getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString().replace(/\\s+/g, ' ').trim(); })()`);
      const quote1 = await selectEpub(0);
      await sleep(600);
      await realClick('[data-action="capture"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the capture dialog');
      await must(`document.querySelector('[data-testid="capture-no-project"]')`, 'the no-project state');
      check('the dialog shows the book, the location and the passage as read-only provenance', (await text('[data-testid="capture-source-book"]')).includes('Lantern') && (await text('[data-testid="capture-source-location"]')).length > 3 && norm(await text('[data-testid="capture-quote"]')) === quote1
        && await js<boolean>(`document.querySelector('[data-testid="capture-quote"]').tagName === 'BLOCKQUOTE' && !document.querySelector('[data-testid="capture-source"] input, [data-testid="capture-source"] textarea')`), await text('[data-testid="capture-source"]'));
      check('with no writing project the dialog says so and offers to create one; Save is disabled; nothing was stored', (await text('[data-testid="capture-no-project"]')).includes('no writing project') && await js<boolean>(`document.querySelector('[data-action="capture-save"]').disabled`) && store.projects.list().length === 0);
      check('focus is inside the dialog, on the first thing to do', await focusInDialog() && (await js<string>(`document.activeElement.id`)) === 'capture-new-project');
      check('the dialog says that saving sends nothing and original sources need their own approval', (await text('[data-testid="capture-privacy"]')).includes('sends nothing anywhere') && (await text('[data-testid="capture-privacy"]')).includes('approval') && (await text('[data-testid="capture-privacy"]')).includes('original passage') && (await text('[data-testid="capture-privacy"]')).includes('source'), await text('[data-testid="capture-privacy"]'));
      await shot('dialog-no-project');
      await press('Escape');
      check('Escape on an untouched dialog closes it and returns focus to the visible capture entry point', !(await dialogOpen()) && await js<boolean>(captureFocus));
      // keyboard path: shortcut from the reader
      await press('B', ['control', 'shift']);
      check('Ctrl+Shift+B opens the same dialog for the selection (keyboard path)', await until(`document.querySelector('[data-testid="capture-dialog"][open]')`, 4000));
      await type('#capture-new-project', 'Capture Notes');
      await realClick('[data-action="capture-create-project"]');
      await must(`document.querySelector('#capture-project')`, 'the project chooser after creating a project');
      const projA = store.projects.list().find((p) => p.title === 'Capture Notes')!;
      check('a project can be created inside the dialog and is chosen; the dialog and the passage are still there', !!projA && (await js<string>(`document.querySelector('#capture-project').value`)) === projA.id && (await dialogOpen()) && norm(await text('[data-testid="capture-quote"]')) === quote1);
      const titleBefore = await js<string>(`document.querySelector('#capture-title').value`);
      check('the title is prefilled from the passage and the body starts empty', titleBefore.length > 3 && quote1.startsWith(titleBefore.replace(/…$/, '').slice(0, 20)) && (await js<string>(`document.querySelector('#capture-body').value`)) === '', titleBefore);

      // edited: Escape asks first
      await type('#capture-body', 'The gate matters because nobody opens it.');
      await type('#capture-tags', 'gate, motif');
      await press('Escape');
      check('Escape on an edited dialog asks before discarding and keeps the dialog open', (await dialogOpen()) && await js<boolean>(`!!document.querySelector('[data-action="capture-keep-editing"]')`) && (await text('[data-testid="capture-dialog"]')).includes('Discard what you typed'));
      await realClick('[data-action="capture-keep-editing"]');
      check('"Keep editing" returns to the form with every typed character intact', (await js<string>(`document.querySelector('#capture-body').value`)) === 'The gate matters because nobody opens it.' && (await js<string>(`document.querySelector('#capture-tags').value`)) === 'gate, motif');

      // validation: an empty title is refused in the dialog
      await type('#capture-title', ' ');
      await realClick('[data-action="capture-save"]');
      check('an empty title is explained next to the field, nothing is saved and the dialog stays open', (await text('#capture-title-err')).includes('title') && (await notesOf(projA.id)).length === 0 && (await dialogOpen()));
      await type('#capture-title', 'Why the gate stays shut');

      // leaving with an edited dialog: the navigation guard asks (Stay)
      await js(`location.hash = '#/library'`);
      await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the unsaved-changes question');
      check('navigating away from an edited dialog asks Save / Discard / Stay and names the dialog', (await text('[data-testid="unsaved-dialog"]')).includes('Add to journal'), await text('[data-testid="unsaved-dialog"]'));
      await realClick('[data-action="unsaved-stay"]');
      check('"Stay" keeps the dialog, the route and the text', (await dialogOpen()) && (await hash()) === `#/library/read/${epub.id}` && (await js<string>(`document.querySelector('#capture-title').value`)) === 'Why the gate stays shut', await hash());

      // CONFLICT: the book changed after the dialog was opened (a real server refusal, not a stub)
      bumpRevision(epub.id, 1);
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-error"]')`, 'the conflict message');
      check('a refusal (the stored book changed) is shown in the dialog, which stays open with every field intact and Save usable again', (await dialogOpen())
        && (await text('[data-testid="capture-error"]')).includes('Your text is still here') && (await js<string>(`document.querySelector('#capture-body').value`)) === 'The gate matters because nobody opens it.'
        && await js<boolean>(`!document.querySelector('[data-action="capture-save"]').disabled`) && (await notesOf(projA.id)).length === 0, await text('[data-testid="capture-error"]'));
      await shot('dialog-conflict');
      bumpRevision(epub.id, -1);

      // double click on Save => one note
      await fastDoubleClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the saved notice');
      await sleep(400);
      const notesA1 = await notesOf(projA.id);
      check('a double click on Save makes exactly one note', notesA1.length === 1, notesA1.map((n) => n.title));
      const n1 = notesA1[0]!;
      const p1 = await provOf(n1.id);
      check('the saved note has the edited title, body and tags, and its provenance (book, EPUB location, passage, state ok)', n1.title === 'Why the gate stays shut' && n1.body === 'The gate matters because nobody opens it.' && n1.tags.join(',') === 'gate,motif'
        && p1?.kind === 'reading' && p1.reading?.locator.kind === 'epub' && norm(p1.reading.quote) === quote1 && p1.reading.state === 'ok' && p1.reading.open.to === 'reader', p1);
      check('the dialog is closed and the notice says it was saved, without a duplicate warning', !(await dialogOpen())
        && (await text('[data-testid="capture-saved"]')).includes('Reference saved') && !(await js<boolean>(`!!document.querySelector('[data-testid="capture-duplicates"]')`)));
      const unassigned=await inv<JournalContext>('journal:context',{projectId:projA.id,target:{kind:'unassigned'}});
      check('a reading capture starts as an unassigned reference, without establishing lore',n1.purpose==='reference'&&unassigned.ok&&unassigned.data.notes.some(note=>note.id===n1.id)&&unassigned.data.lore.length===0&&unassigned.data.assignments.length===0,unassigned);
      check('the last project used is remembered in the workspace state', (store.settings.getWorkspace('capture') as { lastProjectId?: string } | null)?.lastProjectId === projA.id);
      await shot('saved-notice');
      await realClick('[data-action="capture-dismiss"]');

      // ---- same passage again: a second note, with a notice and a link, not a block ----
      await selectEpub(0);
      await sleep(600);
      await realClick('[data-action="capture"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the dialog again');
      await must(`document.querySelector('#capture-project')`, 'the chooser');
      check('the dialog opens on the project used last, with a fresh form', (await js<string>(`document.querySelector('#capture-project').value`)) === projA.id && (await js<string>(`document.querySelector('#capture-body').value`)) === '' && !(await js<boolean>(`!!document.querySelector('[data-action="capture-keep-editing"]')`)));
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the second saved notice');
      const notesA2 = await notesOf(projA.id);
      check('after a normal save focus returns to the visible capture entry point', await until(captureFocus,3000));
      check('saving the same passage again keeps both notes and shows a non-blocking possible-duplicate notice with a link to the earlier one', notesA2.length === 2 && (await text('[data-testid="capture-duplicates"]')).includes('Why the gate stays shut') && await js<boolean>(`!!document.querySelector('[data-action="capture-open-duplicate"]')`), await text('[data-testid="capture-saved"]'));
      await shot('duplicate-notice');
      await realClick('[data-action="capture-open-duplicate"]');
      await must(`document.querySelector('[data-testid="provenance"]')`, 'the note with its provenance', 15000);
      check('the link opens the earlier note as a journal card on the existing brainstorm route', (await hash()) === `#/writing/${projA.id}/brainstorm` && (await js<string>(`document.querySelector('.journal-floating-card #note-title')?.value`)) === 'Why the gate stays shut', await hash());
      check('the note shows book, location and passage, the state, and "Open source"', (await text('[data-testid="provenance-book"]')).includes('Lantern') && norm(await text('[data-testid="provenance-quote"]')) === quote1 && (await text('[data-testid="provenance-state"]')).includes('Source found') && await js<boolean>(`!document.querySelector('[data-action="open-source"]').disabled`));
      await realClick('[aria-label="Close journal card"]');
      await realClick('#journal-tab-references');
      await must(`[...document.querySelectorAll('.journal-thread-open h3')].some(el=>el.textContent==='Why the gate stays shut')`,'the References bookmark');
      check('the References bookmark displays captured material separately from Ideas and Lore',await js<boolean>(`document.querySelector('#journal-tab-references')?.getAttribute('aria-selected')==='true'&&[...document.querySelectorAll('.journal-kind-tag')].some(el=>el.textContent==='Reference')`));
      await realClick('.journal-thread-open','Why the gate stays shut');
      await must(`document.querySelector('.journal-floating-card #note-title')?.value==='Why the gate stays shut'`,'the reference card reopened');
      const firstDocument=store.documents.outline(projA.id).find(doc=>doc.kind==='chapter');
      if(!firstDocument)throw new Error('The capture-created project has no chapter for the planned-use smoke check.');
      const manuscriptBefore=store.documents.get(firstDocument.id).derivedText;
      await js(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{document.querySelector('.journal-floating-card .journal-card-assign')?.focus({preventScroll:true});resolve(null);})))`);
      await must(`document.activeElement?.matches('.journal-floating-card .journal-card-assign') && !document.activeElement.disabled`,'the keyboard assignment control to receive focus');
      await press('Enter');
      await must(`document.querySelector('[data-testid="journal-workspace"]')?.getAttribute('data-assigning')==='true'`,'keyboard assignment mode');
      await realClick('.journal-atlas-row',firstDocument.title);
      await must(`(document.querySelector('.journal-footer [role="status"]')?.textContent??'').includes('assigned to')`,'the planned-use confirmation');
      const planned=await inv<JournalContext>('journal:context',{projectId:projA.id,target:{kind:'all'}});
      check('keyboard assignment saves a planned use without rewriting manuscript text or source evidence',planned.ok&&planned.data.assignments.some(item=>item.subjectType==='note'&&item.subjectId===n1.id&&item.target.kind==='document'&&item.target.id===firstDocument.id)&&store.documents.get(firstDocument.id).derivedText===manuscriptBefore&&norm((await provOf(n1.id))?.reading?.quote??'')===quote1,planned);
      await must(`document.querySelector('[data-testid="provenance-reading"][data-state="ok"]') && !document.querySelector('[data-action="open-source"]')?.disabled`,'the source controls after the journal card refresh');
      await shot('provenance-ok');
      await realClick('[data-action="open-source"]');
      await must(`document.querySelector('[data-testid="epub-reader"] [data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book')?.children.length > 0`, 'the reader opened from the note', 20000);
      await must(`document.querySelector('[data-testid="return-bar"]')`, 'the way back');
      check('"Open source" opens the book at the saved place and the page says it came from a saved note, with a way back', (await hash()) === `#/library/read/${epub.id}` && (await text('[data-testid="return-bar"]')).includes('saved note'), await text('[data-testid="return-bar"]'));
      await realClick('[data-action="return-to-citations"]');
      await must(`document.querySelector('[data-testid="provenance"]')`, 'the note after going back');
      check('the way back returns to the same journal entry', (await hash()) === `#/writing/${projA.id}/brainstorm` && (await js<string>(`document.querySelector('.journal-floating-card #note-title')?.value`)) === 'Why the gate stays shut');

      // ---- Discard through the navigation guard ----
      await js(`location.hash = '#/library/read/${epub.id}'`);
      await must(`document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book p')`, 'the reader');
      await sleep(800);
      await selectEpub(1);
      await sleep(600);
      await press('B', ['control', 'shift']);
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the dialog for the discard test');
      await type('#capture-body', 'A thought I will throw away.');
      await js(`location.hash = '#/library'`);
      await must(`document.querySelector('[data-testid="unsaved-dialog"]')`, 'the question');
      await realClick('[data-action="unsaved-discard"]');
      await must(`!document.querySelector('[data-testid="capture-dialog"]')`, 'the dialog to close after Discard');
      check('"Discard" in the navigation question closes the dialog, leaves the page, and saves nothing', (await hash()) === '#/library' && (await notesOf(projA.id)).length === 2);

      // ---- PDF ----
      await js(`location.hash = '#/library/read/${pdf.id}'`);
      await must(`document.querySelector('.pdf-page[data-page="1"][data-text-ready="true"]')`, 'the PDF text layer', 40000);
      const pdfQuote = await js<string>(`(() => { const layer = document.querySelector('.pdf-page[data-page="1"] .textLayer'); const spans = [...layer.querySelectorAll('span')].filter((s) => s.textContent.trim().length > 3); const r = document.createRange(); r.setStartBefore(spans[0]); r.setEndAfter(spans[Math.min(2, spans.length - 1)]); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString().replace(/\\s+/g, ' ').trim(); })()`);
      await sleep(600);
      await realClick('[data-action="capture"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the PDF capture dialog');
      check('PDF: the dialog names the book and the page and shows the selected words', (await text('[data-testid="capture-source-location"]')).startsWith('Page 1 of') && norm(await text('[data-testid="capture-quote"]')) === pdfQuote && pdfQuote.length > 5, [await text('[data-testid="capture-source-location"]'), pdfQuote]);
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the PDF notice');
      const pdfNote = (await notesOf(projA.id)).find((n) => !notesA2.some((o) => o.id === n.id))!;
      const pdfProv = await provOf(pdfNote.id);
      check('PDF: the note is saved with a PDF location (page index 0), the passage and state ok', pdfProv?.reading?.locator.kind === 'pdf' && pdfProv.reading.locator.pageIndex === 0 && norm(pdfProv.reading.quote) === pdfQuote && pdfProv.reading.state === 'ok', pdfProv);
      await realClick('[data-action="capture-dismiss"]');

      // ---- DOCX ----
      await js(`location.hash = '#/library/read/${docx.id}'`);
      await must(`document.querySelector('[data-testid="docx-view"] [data-block-id]')`, 'the converted DOCX text', 30000);
      await sleep(600);
      const docxQuote = await js<string>(`(() => { const el = [...document.querySelectorAll('[data-testid="docx-view"] [data-block-id]')].find((e) => e.dataset.kind !== 'image' && e.dataset.kind !== 'table' && e.textContent.trim().length > 30); const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString().replace(/\\s+/g, ' ').trim(); })()`);
      await sleep(600);
      await realClick('[data-action="capture"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the DOCX capture dialog');
      check('DOCX: the dialog names the paragraph and shows the selected words', (await text('[data-testid="capture-source-location"]')).includes('paragraph') && norm(await text('[data-testid="capture-quote"]')) === docxQuote, [await text('[data-testid="capture-source-location"]'), docxQuote]);
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the DOCX notice');
      const docxNote = (await notesOf(projA.id)).find((n) => ![...notesA2, pdfNote].some((o) => o.id === n.id))!;
      const docxProv = await provOf(docxNote.id);
      check('DOCX: the note is saved with a DOCX location (paragraph id), the passage and state ok', docxProv?.reading?.locator.kind === 'docx' && !!docxProv.reading.locator.blockId && norm(docxProv.reading.quote) === docxQuote && docxProv.reading.state === 'ok', docxProv);
      await realClick('[data-action="capture-dismiss"]');

      // ---- assistant: set up a real (mock-served) assistant ----
      const projB = store.projects.create({ title: 'Second Project' }).project;
      const helper = store.assistants.create({ name: 'Helper', role: 'Test helper', instructions: 'Answer briefly.' });
      const chatConn = await store.connections.save({ name: 'Chat mock', adapterType: 'openai-compatible', endpoint: chat.url + '/v1', modelId: 'chat-m' });
      store.settings.set('ai.defaultConnectionId', chatConn.id);
      store.assistants.ensureDefault(store.connections.list(), chatConn.id);
      store.assistants.grant({ profileId: DEFAULT_ASSISTANT_ID, kind: 'libraryItem', targetId: epub.id });
      const grantsBefore = JSON.stringify(store.assistants.get(DEFAULT_ASSISTANT_ID).grants);
      await reloadToLibrary();
      await js(`location.hash = '#/library/read/${epub.id}'`);
      await must(`document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book')?.children.length > 0`, 'the EPUB reader', 20000);
      await realClick('[data-action="contents"]');
      await realClick('.reader-contents button', 'Chapter One: The Gate Beneath the Trees');
      await must(`(document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.querySelector('.nct-book')?.innerText ?? '').length > 80`, 'chapter text', 20000);
      await realClick('[data-action="assistant"]');
      await must(`document.querySelector('[data-testid="assistant-preset"]')`, 'the optional instructions selector');
      await setSelect('[data-testid="assistant-preset"]', helper.id);
      await must(`document.querySelector('[data-testid="assistant-state"][data-state="ready"]')`, 'the ready state');
      const quote3 = await selectEpub(0);
      await must(`document.querySelector('[data-testid="assistant-selection"]')`, 'the selection in the sidebar', 5000);
      await realClick('[data-mode="explain"]');
      chat.setScript(stream(['The gate is described ', 'as standing open, which is the odd thing about it. ', 'It hints at a keeper who is no longer there.']));
      await realClick('[data-action="assistant-send"]');
      await must(`document.querySelectorAll('.assistant [data-role="assistant"]:not(.msg-live)').length >= 1 && !document.querySelector('[data-testid="assistant-live-message"]')`, 'the answer', 20000);
      const answer1 = await js<string>(`document.querySelector('.assistant [data-role="assistant"] .safe-text').innerText`);
      const sentBefore = chat.seen.length, rendererBefore = rendererRequests.length;
      check('the explain request was sent to the mock server once (the only thing sent in this scenario)', chat.seen.filter((s) => s.url === '/v1/chat/completions').length === 1);
      await realClick('[data-action="capture-answer"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]')`, 'the dialog for the answer');
      await must(`document.querySelector('#capture-project')`, 'the chooser');
      check('assistant: the answer is the editable body, the assistant and model are named, and the book passage it was about is shown as read-only provenance',
        norm(await js<string>(`document.querySelector('#capture-body').value`)) === norm(answer1) && (await text('[data-testid="capture-source-assistant"]')).includes('Banshee') && (await text('[data-testid="capture-source-assistant"]')).includes('chat-m')
        && norm(await text('[data-testid="capture-quote"]')) === quote3, [await text('[data-testid="capture-source"]'), answer1]);
      check('assistant: the dialog states that saving does not change what an assistant may use', (await text('[data-testid="capture-privacy"]')).includes('does not change what any assistant is approved to use'));
      await type('#capture-body', answer1 + ' (My own addition: who is the keeper?)');
      await shot('dialog-assistant');
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the assistant notice');
      const asstNote = (await notesOf(projA.id)).find((n) => n.body.includes('who is the keeper'))!;
      const asstProv = await provOf(asstNote?.id ?? '');
      check('assistant: the idea keeps the edited text and records the stored answer, model, Banshee identity and the book selection', !!asstNote && asstNote.purpose === 'idea' && asstProv?.kind === 'assistant' && asstProv.assistant?.state === 'ok' && asstProv.assistant.modelId === 'chat-m' && asstProv.assistant.profileId === DEFAULT_ASSISTANT_ID && asstProv.assistant.profileName === 'Banshee'
        && asstProv.reading?.locator.kind === 'epub' && norm(asstProv.reading.quote) === quote3, asstProv);
      check('capturing an answer sent NOTHING: no request reached the model server, none left the renderer, no approval changed and the instruction preset stayed unbound', chat.seen.length === sentBefore && rendererRequests.length === rendererBefore && JSON.stringify(store.assistants.get(DEFAULT_ASSISTANT_ID).grants) === grantsBefore && store.assistants.get(helper.id).connectionId === null && store.assistants.get(helper.id).grants.length === 0 && store.chat.listThreads(helper.id).length === 0, { seen: chat.seen.length, sentBefore, rendererRequests });
      await realClick('[data-action="capture-dismiss"]');

      // ---- Writing Hall: ask without a selection, capture the answer; the dialog opens on the Writing Hall's own project ----
      chat.setScript(stream(['A keeper could be ', 'someone who left on purpose.']));
      await js(`location.hash = '#/writing/${projB.id}/manuscript'`);
      await must(`document.querySelector('#focus-toggle')`, 'the manuscript toolbar', 20000);
      if (!(await js<boolean>(`!!document.querySelector('[data-testid="assistant"][data-host="writer"]')`))) {
        await must(`document.querySelector('.banshee-launcher')`, 'the floating writer assistant launcher');
        await realClick('.banshee-launcher');
      }
      await must(`document.querySelector('[data-testid="assistant-preset"]')`, 'the writer sidebar');
      await setSelect('[data-testid="assistant-preset"]', helper.id);
      await must(`document.querySelector('[data-testid="assistant-state"][data-state="ready"]')`, 'the ready state in the Writing Hall');
      if (await js<boolean>(`!!document.querySelector('[data-mode="ask"]')`)) await realClick('[data-mode="ask"]');
      if (await js<boolean>(`document.querySelector('[data-testid="use-sources"]').checked`)) await realClick('[data-testid="use-sources"]');
      await type('[data-testid="assistant-input"]', 'Who could the keeper be?');
      await realClick('[data-action="assistant-send"]');
      await must(`document.querySelectorAll('.assistant [data-role="assistant"]:not(.msg-live)').length >= 1 && !document.querySelector('[data-testid="assistant-live-message"]')`, 'the Writing Hall answer', 20000);
      const sentBefore2 = chat.seen.length;
      await realClick('[data-action="capture-answer"]');
      await must(`document.querySelector('[data-testid="capture-dialog"][open]') && document.querySelector('#capture-project')`, 'the Writing Hall dialog');
      check('Writing Hall: the dialog opens on this project (not the one used last) and has no book passage', (await js<string>(`document.querySelector('#capture-project').value`)) === projB.id && !(await js<boolean>(`!!document.querySelector('[data-testid="capture-quote"]')`)));
      await realClick('[data-action="capture-save"]');
      await must(`document.querySelector('[data-testid="capture-saved"]')`, 'the Writing Hall notice');
      const wNote = (await notesOf(projB.id))[0];
      const wProv = await provOf(wNote?.id ?? '');
      check('Writing Hall: the idea is saved in this project with Banshee provenance and no book, and nothing was sent', !!wNote && wNote.purpose === 'idea' && wProv?.kind === 'assistant' && wProv.assistant?.profileId === DEFAULT_ASSISTANT_ID && wProv.reading === null && chat.seen.length === sentBefore2);
      await realClick('[data-action="capture-open-note"]');
      await must(`document.querySelector('[data-testid="provenance-assistant"]')`, 'the assistant provenance on the note', 15000);
      check('the note shows Banshee, model and that the answer is still kept', (await text('[data-testid="provenance-assistant"]')).includes('Banshee') && (await text('[data-testid="provenance-assistant"]')).includes('chat-m') && (await text('[data-testid="provenance-assistant"]')).includes('Answer kept'));
      await shot('provenance-assistant');
      // the conversation is deleted: the note keeps its text and says the answer is gone
      const thread = store.chat.listThreads(DEFAULT_ASSISTANT_ID).find((t) => t.placeKind === 'project')!;
      store.chat.deleteThread(thread.id);
      await js(`location.hash = '#/writing/${projB.id}/lore'`);
      await sleep(300);
      await js(`location.hash = '#/writing/${projB.id}/brainstorm'`);
      await must(`document.querySelector('[data-testid="provenance-assistant"][data-state="message-deleted"]')`, 'the message-deleted state', 15000);
      check('after the conversation is deleted the note keeps its text and says the original answer is gone', (await text('[data-testid="provenance-assistant"]')).includes('Original answer is gone') && (await js<string>(`document.querySelector('#note-body').value`)).length > 5);

      // ---- the book is removed from the Library: missing, said honestly, the passage stays ----
      const removed = await inv('library:remove', { itemId: pdf.id, mode: 'catalog' });
      check('a book can be removed from the Library (setup for the missing state)', removed.ok === true, removed);
      await js(`location.hash = '#/writing/${projA.id}/brainstorm'`);
      await openJournalReference(pdfNote.title);
      await must(`document.querySelector('[data-testid="provenance-reading"][data-state="missing"]')`, 'the missing state', 15000);
      check('book removed: the note says the book is not in the Library, keeps the passage, and "Open source" is disabled', (await text('[data-testid="provenance-state"]')).includes('not in the Library') && norm(await text('[data-testid="provenance-quote"]')) === pdfQuote && await js<boolean>(`document.querySelector('[data-action="open-source"]').disabled`) && (await text('[data-testid="provenance-reason"]')).length > 10, await text('[data-testid="provenance"]'));
      await shot('provenance-missing');
      check('the unrelated notes are unaffected', (await provOf(n1.id))?.reading?.state === 'ok');
      check('over the whole run the renderer made no outside network request', rendererRequests.length === 0, rendererRequests);
    } finally {
      await chat.close();
    }
    return checks;
  }

  // ================================================================================================================
  // k2: after a restart
  guardIsolated();
  const projA = store.projects.list().find((p) => p.title === 'Capture Notes');
  const projB = store.projects.list().find((p) => p.title === 'Second Project');
  if (!projA || !projB) throw new Error('k2 needs the data directory of k1');
  await must(`!!document.querySelector('.sections button, .hold-topbar, .story-hub')`, 'the Academy', 30000);
  const aNotes = await notesOf(projA.id);
  check('the captured notes survived the restart (EPUB x2, PDF, DOCX, assistant in the reader)', aNotes.length === 5, aNotes.map((n) => n.title));
  const byTitle = (t: string) => aNotes.find((n) => n.title === t);
  const first = byTitle('Why the gate stays shut');
  const fp = await provOf(first?.id ?? '');
  check('the provenance survived: book, place, passage and state ok', fp?.reading?.state === 'ok' && fp.reading.locator.kind === 'epub' && fp.reading.quote.length > 20 && fp.reading.open.to === 'reader', fp);
  const kinds = (await Promise.all(aNotes.map(async (n) => (await provOf(n.id))?.reading?.locator.kind ?? 'none'))).sort().join(',');
  check('every captured note kept its kind of place (docx, epub x3, pdf)', kinds === 'docx,epub,epub,epub,pdf', kinds);
  const wNote = (await notesOf(projB.id))[0];
  const wProv = await provOf(wNote?.id ?? '');
  check('the Writing Hall idea survived with Banshee provenance, the deleted-answer state and its text', !!wNote && wNote.purpose === 'idea' && wNote.body.length > 5 && wProv?.assistant?.profileId === DEFAULT_ASSISTANT_ID && wProv.assistant.state === 'message-deleted', wProv);
  const lastProject = (store.settings.getWorkspace('capture') as { lastProjectId?: string } | null)?.lastProjectId;
  check('the last project chosen (the Writing Hall project, where the last save went) survived the restart', lastProject === projB.id, lastProject);

  // The note shows its provenance after a restart, and Open source works from it.
  await js(`location.hash = '#/writing/${projA.id}/brainstorm'`);
  await openJournalReference('Why the gate stays shut');
  await must(`document.querySelector('[data-testid="provenance-reading"][data-state="ok"]')`, 'the provenance after restart', 15000);
  check('after the restart the note still shows its book, passage and "Source found"', (await text('[data-testid="provenance-state"]')).includes('Source found') && (await text('[data-testid="provenance-quote"]')).length > 20);
  const restoredJournal=await inv<JournalContext>('journal:context',{projectId:projA.id,target:{kind:'all'}});
  check('the reference purpose and planned manuscript use survive the restart',first?.purpose==='reference'&&restoredJournal.ok&&restoredJournal.data.assignments.some(item=>item.subjectType==='note'&&item.subjectId===first.id&&item.target.kind==='document'),restoredJournal);

  // stale: the stored book changed after the note was saved
  const epubId = store.library.list({ kind: 'imported' }).find((b) => b.format === 'epub')!.id;
  bumpRevision(epubId, 1);
  try {
    await js(`location.hash = '#/writing/${projA.id}/lore'`);
    await sleep(300);
    await js(`location.hash = '#/writing/${projA.id}/brainstorm'`);
    await openJournalReference('Why the gate stays shut');
    await must(`document.querySelector('[data-testid="provenance-reading"][data-state="stale"]')`, 'the stale state', 15000);
    check('book changed: the note says so with a reason, still shows the passage, and the button warns the place may have moved', (await text('[data-testid="provenance-state"]')).includes('changed') && (await text('[data-testid="provenance-reason"]')).length > 10 && (await text('[data-action="open-source"]')).includes('may have moved'), await text('[data-testid="provenance"]'));
    await shot('provenance-stale');
    await realClick('[data-action="open-source"]');
    await must(`document.querySelector('[data-testid="epub-reader"]')`, 'the reader for a stale source', 20000);
    await must(`document.querySelector('[data-testid="reader-message"]') || document.querySelector('[data-testid="return-bar"]')`, 'the reader to explain', 15000);
    check('opening a stale source does not pretend: the reader explains that the exact place could not be used, and the way back is offered', (await js<boolean>(`!!document.querySelector('[data-testid="return-bar"]')`)) && (await text('[data-testid="reader-message"]')).length > 10, await text('[data-testid="reader-message"]'));
    await shot('stale-open');
  } finally {
    bumpRevision(epubId, -1);
  }
  check('the stored revision was put back (the note is ok again)', (await provOf(first!.id))?.reading?.state === 'ok');
  return checks;
}
