// Library catalog and import smoke phases (i1 write, i2 after restart). Real renderer, real IPC, real SQLite and real
// files. Mouse and keyboard input is injected through Electron (webContents.sendInputEvent / insertText): synthetic
// input delivered to the renderer by Electron, not real OS-level input. The native file picker cannot be clicked by
// a script, so `ctx.importPicker.pick` returns fixed paths in its place; everything after the picker is the real path.
// Failure injection uses a SQL trigger on the isolated temp database, not a full disk.
import { BrowserWindow } from 'electron';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildDocx, buildEpub, buildPdf } from '@nocturne/documents';
import type { SmokeContext } from './smoke-ui';
import { assertSmokeDataDir } from './smoke-guard';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STORAGE_TRIGGER = "CREATE TRIGGER smoke_fail_src BEFORE INSERT ON source_files BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END";

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...walk(join(dir, e.name)));
    else out.push(join(dir, e.name));
  }
  return out;
}

export async function runLibrarySmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  const wc = win.webContents;
  const { store, imports } = ctx;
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
  const shot = async (name: string) => {
    if (shots) writeFileSync(join(shots, `${phase}-${name}.png`), (await wc.capturePage()).toPNG());
  };
  const mouseClick = async (x: number, y: number) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(140);
  };
  /** Scrolls the element into view and clicks its centre with injected mouse events. */
  const clickVisible = async (sel: string, text?: string) => {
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
  const realClick = async (sel: string, text?: string) => {
    await prepareSurface(sel);
    await ensureBookDetails(sel);
    await clickVisible(sel, text);
  };
  /** Drawers are temporary: leave the previous one through its close control before using the catalogue. */
  const prepareSurface = async (sel: string) => {
    const owner = await js<{ id: string | null; confirmation: boolean; shelf: boolean }>(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      return { id: el?.closest('dialog.pp-drawer, #hold-quartermaster-sidebar')?.id ?? null, confirmation: !!el?.closest('dialog[open]:not(.pp-drawer)'), shelf: !!el?.closest('.library-rail') };
    })()`);
    if (!owner.confirmation) {
      const blocking = await js<string[]>(`[...document.querySelectorAll('dialog.pp-drawer[open]')].filter(d => d.id !== ${JSON.stringify(owner.id)}).map(d => d.id)`);
      for (const id of blocking) await clickVisible(`#${id} .pp-drawer-header button`);
    }
    if (owner.id === 'hold-quartermaster-sidebar' && !(await js<boolean>(`!!document.querySelector('#hold-quartermaster-sidebar[data-open="true"]')`))) {
      await clickVisible('.hold-quartermaster-launcher');
      await must(`document.querySelector('#hold-quartermaster-sidebar[data-open="true"]')`, 'the Quartermaster sidebar');
    }
    const needsBook = /library-details|library-tags|library-status|collection-membership|data-action="(?:details-read|details-edit|save-details|remove)"/.test(sel);
    if (needsBook && !(await js<boolean>(`!!document.querySelector('#hold-book-details[open]')`))) {
      await clickVisible('.library-item[aria-current="true"] [data-action="select"]');
      await must(`document.querySelector('#hold-book-details[open]')`, 'the book-details drawer');
    }
    if (owner.shelf && !(await js<boolean>(`document.querySelector('.hold-shelves-toggle')?.getAttribute('aria-expanded') === 'true'`))) {
      await clickVisible('.hold-shelves-toggle');
      await must(`document.querySelector('.library-rail')?.getClientRects().length > 0`, 'the open shelves');
    }
  };
  /** Secondary facts and editing controls live behind the native disclosure. Open it with input before using them. */
  const ensureBookDetails = async (sel: string) => {
    const folded = await js<boolean>(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const details = el?.closest('details.hold-secondary-details'); return !!details && !details.open && el.tagName !== 'SUMMARY'; })()`);
    if (folded) await realClick('details.hold-secondary-details > summary');
  };
  const insert = async (text: string) => { await ensureWindowFocus(win); wc.insertText(text); await sleep(200); };
  const focusSelect = async (sel: string) => { await prepareSurface(sel); await ensureBookDetails(sel); return js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.select(); })()`); };
  const key = async (keyCode: string) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(140);
  };
  const setSelect = async (sel: string, value: string) => { await prepareSurface(sel); await ensureBookDetails(sel); return js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); };
  const titles = () => js<string[]>(`[...document.querySelectorAll('.library-item .library-item-text strong')].map(x => x.textContent)`);
  const pointedTitle = () => js<string | null>(`document.querySelector('.library-item[data-librarian-pointed="true"] .library-item-text strong')?.textContent ?? null`);
  const askLibrarian = async (query: string) => {
    if(!(await js<boolean>(`!!document.querySelector('#hold-quartermaster-sidebar[data-open="true"]')`))){
      await realClick('.hold-quartermaster-launcher');
      await must(`document.querySelector('#hold-quartermaster-sidebar[data-open="true"] #pp-librarian-input')`,'the local Banshee library search');
    }
    await focusSelect('#pp-librarian-input');
    await insert(query);
    await realClick('[data-action="ask-librarian"]');
  };
  const jobStates = () => js<{ name: string; state: string; failure: string; text: string }[]>(`[...document.querySelectorAll('.import-job')].map(j => ({ name: j.querySelector('strong')?.textContent ?? '', state: j.dataset.state, failure: j.dataset.failure, text: j.textContent }))`);
  const hash = () => js<string>('location.hash');
  const imported = () => store.library.list({ kind: 'imported' });
  const originals = () => walk(join(store.dataDir, 'originals'));
  const inbox = join(dirname(ctx.isolatedDataDir), 'imp-inbox');
  mkdirSync(inbox, { recursive: true });
  const make = (name: string, bytes: Buffer | string): string => { const p = join(inbox, name); writeFileSync(p, bytes); return p; };
  const pick = (paths: string[]) => { ctx.importPicker.pick = async () => paths; };
  /** The first entry uses the real top-bar button; later calls set the route (re-entry would restore the last reader page). */
  const openLibrary = async (viaButton = false) => {
    if (viaButton) await navigateSmoke(win, 'library');
    else await js(`location.hash = '#/library'`);
    await must(`document.getElementById('workspace-heading')?.textContent?.endsWith('Library') && document.getElementById('library-sort')`, 'the Library workspace');
  };
  const academy = async () => { await js(`document.querySelector('.academy-button').click()`); await must(`location.hash === '#/academy'`, 'the Academy'); };
  const clickImport = async () => realClick('[data-action="import"]');
  const waitJobs = (state: string, n: number, ms = 15000) => must(`document.querySelectorAll('.import-job[data-state="${state}"]').length === ${n}`, `${n} import job(s) in state ${state}`, ms);
  const ensureShelves = async () => {
    if (!(await js<boolean>(`document.querySelector('.hold-shelves-toggle')?.getAttribute('aria-expanded') === 'true'`))) await realClick('.hold-shelves-toggle');
    await must(`document.querySelector('.library-rail')?.getClientRects().length > 0`, 'the open Library shelves');
  };
  const rail = async (section: string) => { await ensureShelves(); await realClick(`.library-rail [data-section="${section}"]`); };
  const selectItem = async (title: string, itemId?: string) => {
    await prepareSurface('.library-item');
    const match = itemId ? `x.dataset.itemId === ${JSON.stringify(itemId)}` : `x.querySelector('.library-item-text strong')?.textContent === ${JSON.stringify(title)}`;
    await js(`(() => { const li = [...document.querySelectorAll('.library-item')].find(x => ${match}); if (!li) throw new Error('no item ' + ${JSON.stringify(title)}); li.querySelector('[data-action="select"]').scrollIntoView({ block: 'center' }); })()`);
    const c = await js<{ x: number; y: number }>(`(() => { const li = [...document.querySelectorAll('.library-item')].find(x => ${match}); const r = li.querySelector('[data-action="select"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouseClick(c.x, c.y);
    await must(`document.querySelector('#hold-book-details[open] .details-title')?.textContent === ${JSON.stringify(title)}`, 'details of ' + title);
  };
  const injectStorageFailure = () => {
    assertSmokeDataDir(ctx.isolatedDataDir);
    if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing failure injection: the open store is not the isolated smoke data directory.');
    store.db.exec(STORAGE_TRIGGER);
  };

  if (phase === 'i1') {
    const start = { items: imported().length, projects: store.projects.list().length, route: await hash() };
    if (start.items !== 0 || start.projects !== 0) throw new Error('i1 needs a fresh data directory, found ' + JSON.stringify(start));

    // ---- empty state ----
    await openLibrary(true);
    check('empty Library explains itself and offers Import', await js<boolean>(`document.querySelector('.empty h2')?.textContent === 'Your Library is empty' && !!document.querySelector('.empty [data-action="import"]')`));
    await shot('empty');

    // ---- import three formats through the real button ----
    const epubBytes = buildEpub({ title: 'Lantern Orchard', author: 'Mira Vale', language: 'en' });
    const epub = make('lantern-orchard.epub', epubBytes);
    const pdf = make('orbit-almanac.pdf', buildPdf({ title: 'Orbit Almanac', author: 'Tomas Wren', pages: 3 }));
    const docx = make('observatory-notes.docx', buildDocx({ title: 'Observatory Notes', author: 'Ines Marrow', comments: true }));
    pick([epub, pdf, docx]);
    await clickImport();
    await waitJobs('succeeded', 3);
    check('three formats import with progress panel and no failures', (await jobStates()).every((j) => j.state === 'succeeded'), await jobStates());
    await must(`document.querySelectorAll('.library-item').length === 3`, 'three Library items');
    const t0 = (await titles()).slice().sort();
    check('Library lists the imported titles', JSON.stringify(t0) === JSON.stringify(['Lantern Orchard', 'Observatory Notes', 'Orbit Almanac']), t0);
    const body = await js<string>(`document.querySelector('.library-grid')?.textContent ?? ''`);
    check('rows say what each item is (EPUB, PDF, Word) and who wrote it', body.includes('EPUB') && body.includes('PDF') && body.includes('Word (DOCX)') && body.includes('Mira Vale'), body);
    const lantern = imported().find((i) => i.title === 'Lantern Orchard')!;
    check('catalog row came from a managed copy with the original bytes and name', lantern.source!.originalName === 'lantern-orchard.epub' && lantern.source!.byteSize === epubBytes.length && originals().some((f) => f.endsWith('lantern-orchard.epub')), lantern.source);
    check('importing for reading created no project', store.projects.list().length === 0);
    await shot('imported-grid');
    for (let i = 0; i < 3; i++) await realClick('.import-job [data-action="dismiss-import"]');
    check('dismissing finished imports clears the panel', await until(`document.querySelectorAll('.import-job').length === 0`));

    // ---- search, sort, layout ----
    await askLibrarian('orbit');
    await must(`document.querySelector('.pp-librarian-choice strong')?.textContent === 'Orbit Almanac' && document.querySelector('.library-item[data-librarian-pointed="true"] .library-item-text strong')?.textContent === 'Orbit Almanac'`, 'Banshee identifying the local title match');
    check('local Banshee search highlights the title match without filtering the catalogue or requiring a model', (await pointedTitle()) === 'Orbit Almanac' && (await titles()).length === 3 && store.connections.list().length === 0 && store.assistants.list().every(profile=>profile.grants.length===0), await titles());
    check('finding a book leaves it on the shelf until explicitly opened', (await hash()) === '#/library' && await js<boolean>(`!!document.querySelector('[data-action="librarian-open-selected"]')`), await hash());
    await askLibrarian('mira');
    await must(`document.querySelector('.library-item[data-librarian-pointed="true"] .library-item-text strong')?.textContent === 'Lantern Orchard'`, 'author search');
    check('local Banshee search matches by author', (await pointedTitle()) === 'Lantern Orchard' && (await titles()).length === 3, await pointedTitle());
    await askLibrarian('zzzz-nothing');
    await must(`document.querySelector('[data-testid="spectral-doorway"]') && document.querySelector('[data-testid="librarian-status"]')?.textContent.includes('Not on my shelves')`, 'the honest local no-match result');
    check('a missing book shows the lightweight Banshee guide and clear result without claiming video playback', await js<boolean>(`!!document.querySelector('.hold-quartermaster[data-video="false"] .banshee-orb') && !document.querySelector('.quartermaster-video-stage') && !document.querySelector('.library-item[data-librarian-pointed="true"]') && document.querySelector('[data-testid="spectral-doorway"]').textContent.includes('zzzz-nothing')`));
    check('online search stays absent while permission is off', (await hash()) === '#/library' && await js<boolean>(`document.querySelector('[aria-label="Allow online book search"]')?.checked === false && !document.querySelector('[data-action="doorway-google"]') && !document.querySelector('[data-testid="spectral-doorway"]')?.textContent.includes('Would you like to search the internet?')`));
    await realClick('[data-testid="spectral-doorway"] button','Try another search');
    await must(`!document.querySelector('[data-testid="spectral-doorway"]') && !document.querySelector('.library-item[data-librarian-pointed="true"]')`, 'Try another search clearing the local result');
    check('clearing local search leaves all three catalogue items available', (await titles()).length === 3, await titles());
    await askLibrarian('orbit');
    await must(`document.querySelector('.library-item[data-librarian-pointed="true"]')`, 'the next title match');
    await focusSelect('#pp-librarian-input');
    await key('Escape');
    await must(`document.querySelector('#hold-quartermaster-sidebar[data-open="false"]') && !document.querySelector('.library-item[data-librarian-pointed="true"]')`, 'Escape closing Banshee and clearing its local highlight');
    check('Escape closes the guide, clears the highlighted result and stays on the Library', (await titles()).length === 3 && (await hash()) === '#/library', await hash());
    await setSelect('#library-sort', 'title');
    await must(`document.querySelector('.library-item .library-item-text strong')?.textContent === 'Lantern Orchard'`, 'title sort');
    check('sort by title orders alphabetically', JSON.stringify(await titles()) === '["Lantern Orchard","Observatory Notes","Orbit Almanac"]', await titles());
    await realClick('.view-toggle [data-view="list"]');
    check('list layout switches the container', await until(`document.querySelector('ul.library-list[aria-label="Library items"]')`));
    await shot('imported-list');

    // ---- details, tags, last opened ----
    await selectItem('Lantern Orchard');
    await ensureBookDetails('.library-details .facts');
    const facts = await js<string>(`document.querySelector('.library-details .facts').textContent`);
    check('details show the preserved original name, size and hash', facts.includes('lantern-orchard.epub') && facts.includes('KB') && /[0-9a-f]{16}…/.test(facts), facts);
    await focusSelect('#library-tags');
    await insert('fantasy, classics');
    await realClick('[data-action="save-details"]');
    await must(`document.querySelector('.library-item[data-item-id="${lantern.id}"]')?.textContent.includes('fantasy, classics')`, 'tags shown on the item');
    check('tags are stored', JSON.stringify(store.library.getEntry(lantern.id).tags) === '["fantasy","classics"]', store.library.getEntry(lantern.id).tags);
    await askLibrarian('classics');
    await must(`document.querySelector('.library-item[data-librarian-pointed="true"] .library-item-text strong')?.textContent === 'Lantern Orchard'`, 'tag search');
    check('local Banshee search matches by tag without filtering the catalogue', (await pointedTitle()) === 'Lantern Orchard' && (await titles()).length === 3, await pointedTitle());
    await focusSelect('#pp-librarian-input');
    await key('Escape');
    await must(`document.querySelector('#hold-quartermaster-sidebar[data-open="false"]') && !document.querySelector('.library-item[data-librarian-pointed="true"]')`, 'closed guide after tag search');
    await shot('details');
    await selectItem('Observatory Notes');
    await ensureBookDetails('.library-details .notices');
    check('DOCX comments produce a visible notice', (await js<string>(`document.querySelector('.library-details .notices')?.textContent ?? ''`)).includes('comments'));
    await selectItem('Lantern Orchard');
    await realClick('[data-action="details-read"]');
    check('opening an imported EPUB opens the real reader with its text (Task 7)', await until(`document.querySelector('[data-testid="epub-reader"]') && document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.body?.innerText.includes('Lantern light on the orchard path.')`) && !(await js<boolean>(`!!document.querySelector('[data-testid="reader-unavailable"]')`)), await hash());
    check('opening records last opened', store.library.getEntry(lantern.id).lastOpenedAt !== null);
    await openLibrary();
    await setSelect('#library-sort', 'lastOpened');
    await must(`document.querySelector('.library-item .library-item-text strong')?.textContent === 'Lantern Orchard'`, 'last-opened sort');
    check('sort by last opened puts the opened book first', (await titles())[0] === 'Lantern Orchard', await titles());
    await setSelect('#library-sort', 'title');

    // ---- collections ----
    await ensureShelves();
    await realClick('[data-action="new-collection"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) #collection-name')`, 'collection dialog');
    await js(`document.getElementById('collection-name').focus()`);
    await insert('To read');
    await realClick('dialog[open]:not(.pp-drawer) button[type="submit"]');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`, 'dialog closing');
    check('new collection is created and opened, empty with guidance', await until(`document.querySelector('.collection-bar h2')?.textContent === 'To read' && document.querySelector('.empty h2')?.textContent === 'This collection is empty'`));
    await rail('all');
    await must(`document.querySelectorAll('.library-item').length === 3`, 'All items');
    await selectItem('Lantern Orchard');
    await realClick('.collection-membership input[type="checkbox"]');
    await must(`document.querySelector('.collection-membership input')?.checked`, 'membership checkbox');
    check('item is added to the collection in the database', store.collections.list()[0]!.itemCount === 1);
    await realClick('.library-rail [data-section^="c:"]');
    await must(`document.querySelectorAll('.library-item').length === 1`, 'collection contents');
    check('collection shows only its members', JSON.stringify(await titles()) === '["Lantern Orchard"]', await titles());
    await selectItem('Lantern Orchard');
    await realClick('.collection-membership input[type="checkbox"]');
    await must(`!document.querySelector('.library-item')`, 'item leaving the collection');
    check('removing from a collection keeps the book in the Library and its file on disk', imported().some((i) => i.title === 'Lantern Orchard') && originals().some((f) => f.endsWith('lantern-orchard.epub')));
    await rail('all');
    await selectItem('Lantern Orchard');
    await realClick('.collection-membership input[type="checkbox"]'); // back in, for the restart check

    // ---- duplicates ----
    pick([make('lantern-orchard-copy.epub', epubBytes)]);
    await clickImport();
    await waitJobs('duplicate', 1);
    const dupText = await js<string>(`document.querySelector('.import-job[data-state="duplicate"]').textContent`);
    check('duplicate is reported, names the existing book and offers both choices', dupText.includes('Lantern Orchard') && dupText.includes('Open existing') && dupText.includes('Import another copy'), dupText);
    check('a duplicate adds nothing yet', imported().length === 3 && originals().length === 3, originals().length);
    await realClick('[data-action="open-existing"]');
    check('Open existing opens the original item', await until(`location.hash === '#/library/read/${lantern.id}'`), await hash());
    await openLibrary();
    check('the duplicate decision survives leaving the Library', await until(`document.querySelector('.import-job[data-state="duplicate"]')`));
    await realClick('[data-action="import-copy"]');
    await waitJobs('succeeded', 1);
    await must(`document.querySelectorAll('.library-item').length === 4`, 'the second copy');
    const paths = (store.db.prepare('SELECT managed_path FROM source_files').all() as { managed_path: string }[]).map((r) => r.managed_path);
    check('another copy is stored separately with identical bytes', imported().length === 4 && new Set(paths).size === 4 && originals().length === 4, paths);
    await realClick('.import-job [data-action="dismiss-import"]');

    // ---- failures, each distinct, nothing added ----
    const missing = join(inbox, 'late.epub');
    const failFiles = [
      make('notes.txt', 'plain text is not a supported book'),
      make('locked.pdf', buildPdf({ encrypted: true })),
      make('cut.pdf', buildPdf({ truncated: true })),
      missing,
      make('drm.epub', buildEpub({ drm: true })),
      make('zipslip.epub', buildEpub({ extra: [{ name: '../../evil.txt', data: 'x' }] }))
    ];
    const before = { items: imported().length, files: originals().length };
    pick(failFiles);
    await clickImport();
    await waitJobs('failed', 6);
    const failed = await jobStates();
    const kinds = failed.map((j) => j.failure);
    check('each failure has its own kind', JSON.stringify(kinds) === JSON.stringify(['unsupported_format', 'encrypted', 'parse_error', 'missing_file', 'encrypted', 'unsafe_archive']), kinds);
    check('messages are actionable', failed[0]!.text.includes('EPUB, PDF and DOCX') && failed[1]!.text.includes('DRM') && failed[2]!.text.includes('damaged') && failed[3]!.text.includes('still exists') && failed[5]!.text.includes('different copy'), failed.map((f) => f.text));
    check('failures are announced as alerts', (await js<number>(`document.querySelectorAll('.import-job[data-state="failed"] [role="alert"]').length`)) === 6);
    check('failed imports add no item, file or temp file', imported().length === before.items && originals().length === before.files && originals().every((f) => !f.endsWith('.tmp')), originals());
    await shot('import-failures');
    // Retry the missing file once it exists: one item results, not two.
    writeFileSync(missing, buildEpub({ title: 'Late Arrival', author: 'Wen Ito' }));
    await realClick('.import-job[data-failure="missing_file"] [data-action="retry-import"]');
    await must(`document.querySelector('.import-job[data-state="succeeded"]')`, 'the retried import');
    check('retry after the file appears imports it exactly once', imported().filter((i) => i.title === 'Late Arrival').length === 1 && imported().length === before.items + 1);
    for (let i = 0; i < 8 && (await js<number>(`document.querySelectorAll('.import-job').length`)) > 0; i++) await realClick('.import-job [data-action="dismiss-import"]');
    check('all job records can be dismissed', await until(`document.querySelectorAll('.import-job').length === 0`));

    // ---- progress and cancellation ----
    const basePdf = buildPdf({ title: 'Big Atlas', author: 'Sol Park' });
    const nl = basePdf.indexOf(10);
    const bigPdf = Buffer.concat([basePdf.subarray(0, nl + 1), Buffer.alloc(6 * 1024 * 1024, 0x25), Buffer.from('\n'), basePdf.subarray(nl + 1)]);
    const big = make('big-atlas.pdf', bigPdf);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    imports.hooks.beforeChunk = async (_id, done) => { if (done >= 1024 * 1024) await gate; };
    const countBefore = imported().length;
    pick([big]);
    await clickImport();
    await must(`(() => { const p = document.querySelector('.import-job[data-state="running"] progress'); return p && p.value > 0 && p.value < p.max; })()`, 'visible import progress');
    check('progress bar shows bytes copied so far', await js<boolean>(`document.querySelector('.import-job[data-state="running"]').textContent.includes('MB')`));
    await shot('import-progress');
    await realClick('.import-job [data-action="cancel-import"]');
    release();
    await waitJobs('cancelled', 1);
    imports.hooks.beforeChunk = undefined;
    check('cancel stops the import and says nothing was added', (await jobStates())[0]!.text.includes('Nothing was added') && imported().length === countBefore);
    check('cancel leaves no partial file behind', originals().every((f) => !f.endsWith('.tmp') && !f.endsWith('big-atlas.pdf')), originals());
    await realClick('.import-job [data-action="retry-import"]');
    await waitJobs('succeeded', 1);
    check('retry after cancel imports it once', imported().filter((i) => i.title === 'Big Atlas').length === 1 && imported().length === countBefore + 1);
    await realClick('.import-job [data-action="dismiss-import"]');

    // ---- storage failure ----
    injectStorageFailure();
    const countStorage = imported().length;
    const filesStorage = originals().length;
    pick([make('storage-probe.epub', buildEpub({ title: 'Storage Probe' }))]);
    await clickImport();
    await waitJobs('failed', 1);
    const sf = (await jobStates())[0]!;
    check('storage failure is reported as its own kind with a clear message', sf.failure === 'storage_failure' && sf.text.includes('Nothing was added'), sf);
    check('storage failure leaves no catalog row, no managed file and no temp file', imported().length === countStorage && originals().length === filesStorage);
    store.db.exec('DROP TRIGGER IF EXISTS smoke_fail_src');
    await realClick('.import-job [data-action="retry-import"]');
    await waitJobs('succeeded', 1);
    check('retry after the storage problem is fixed gives exactly one item', imported().filter((i) => i.title === 'Storage Probe').length === 1 && originals().length === filesStorage + 1);
    await realClick('.import-job [data-action="dismiss-import"]');

    // ---- removal: three different things, all recoverable ----
    const observatory=imported().find(item=>item.title==='Observatory Notes')!;
    const originalDocx=readFileSync(docx),beforeDeleteCount=imported().length;
    await realClick(`.library-item[data-item-id="${observatory.id}"] [data-action="delete-book"]`);
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) input[value="catalog"]')`,'the book-card Delete confirmation');
    check('the book card exposes Delete with a recoverable library-only default',await js<boolean>(`document.querySelector('dialog[open]:not(.pp-drawer) input[value="catalog"]').checked && document.querySelector('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]').textContent==='Delete book'`));
    await shot('book-delete-confirmation');
    await realClick('dialog[open]:not(.pp-drawer) button','Cancel');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`,'Cancel closing the Delete confirmation');
    check('cancelling Delete keeps the catalogue, managed copy and outside source file intact',imported().length===beforeDeleteCount&&originals().some(path=>path.endsWith('observatory-notes.docx'))&&readFileSync(docx).equals(originalDocx));
    await realClick(`.library-item[data-item-id="${observatory.id}"] [data-action="delete-book"]`);
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]')`,'book-card confirmation again');
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]');
    await must(`document.querySelector('[data-action="undo-delete-book"]') && !document.querySelector('.library-item[data-item-id="${observatory.id}"]')`,'the recoverable book deletion notice');
    await realClick('[data-action="undo-delete-book"]');
    await must(`document.querySelector('.library-item[data-item-id="${observatory.id}"]')`,'Undo restoring the same book');
    check('Undo restores the same library item without changing its source or creating a writing project',imported().length===beforeDeleteCount&&store.library.getEntry(observatory.id).title==='Observatory Notes'&&readFileSync(docx).equals(originalDocx)&&store.projects.list().length===0);
    await selectItem('Observatory Notes');
    await realClick('[data-action="remove"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) input[name="remove-mode"]')`, 'remove dialog');
    const dlg = await js<string>(`document.querySelector('dialog[open]:not(.pp-drawer)').textContent`);
    check('remove dialog separates catalog removal from original deletion and promises recoverability', dlg.includes('Delete from the Library only') && dlg.includes('Also move the stored copy to trash') && dlg.includes('Restore the book from Removed') && dlg.includes('Restore both from Removed') && dlg.includes('never changed or deleted'), dlg);
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`, 'dialog closed');
    check('catalog removal hides the item but keeps the stored file', !(await titles()).includes('Observatory Notes') && originals().some((f) => f.endsWith('observatory-notes.docx')));
    await rail('removed');
    await must(`document.querySelector('.removed-item')`, 'Removed list');
    check('Removed list says the original was kept', (await js<string>(`document.querySelector('.removed-item').textContent`)).includes('original kept'));
    await realClick('[data-action="restore"]');
    await must(`document.querySelector('[data-empty="removed"]')`, 'empty Removed after restore');
    await rail('all');
    check('restore brings the item back', await until(`[...document.querySelectorAll('.library-item .library-item-text strong')].some(x => x.textContent === 'Observatory Notes')`));
    await selectItem('Observatory Notes');
    await realClick('[data-action="remove"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) input[value="original"]')`, 'remove dialog');
    await realClick('dialog[open]:not(.pp-drawer) input[value="original"]');
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`, 'dialog closed');
    check('original deletion moves the stored file to the trash (recoverable)', !originals().some((f) => f.endsWith('observatory-notes.docx')) && walk(join(store.dataDir, 'trash')).some((f) => f.endsWith('observatory-notes.docx')));
    await rail('removed');
    await must(`document.querySelector('.removed-item[data-removed-kind="original"]')`, 'removed original');
    await realClick('[data-action="restore"]');
    await rail('all');
    await must(`[...document.querySelectorAll('.library-item .library-item-text strong')].some(x => x.textContent === 'Observatory Notes')`, 'restored');
    check('restoring an original puts the file back', originals().some((f) => f.endsWith('observatory-notes.docx')) && walk(join(store.dataDir, 'trash')).length === 0);
    await selectItem('Observatory Notes');
    await realClick('[data-action="remove"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) input[value="original"]')`, 'remove dialog');
    await realClick('dialog[open]:not(.pp-drawer) input[value="original"]');
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`, 'dialog closed');
    await rail('removed');
    await realClick('[data-action="purge"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) [data-action="confirm-purge"]')`, 'purge dialog');
    check('permanent deletion warns that it cannot be undone', (await js<string>(`document.querySelector('dialog[open]:not(.pp-drawer)').textContent`)).includes('cannot be undone'));
    await key('Escape');
    check('Escape cancels the purge dialog without deleting', (await until(`!document.querySelector('dialog[open]:not(.pp-drawer)')`)) && walk(join(store.dataDir, 'trash')).length === 1 && (await hash()) === '#/library', await hash());
    await realClick('[data-action="purge"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) [data-action="confirm-purge"]')`, 'purge dialog');
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-purge"]');
    await must(`document.querySelector('[data-empty="removed"]')`, 'purged');
    check('after explicit confirmation the file, catalog row and trash entry are gone', walk(join(store.dataDir, 'trash')).length === 0 && !originals().some((f) => f.endsWith('observatory-notes.docx')) && !imported().some((i) => i.title === 'Observatory Notes'));
    check('even explicit permanent deletion of the managed copy never changes the outside imported file',readFileSync(docx).equals(originalDocx));
    await shot('removed-empty');

    // ---- authored work: status and project removal ----
    const created = await js<{ ok: boolean }>(`window.nocturne.invoke('project:create', { title: 'Smoke Saga', clientRequestId: 'i1-saga' })`);
    check('a written work can be created', created.ok);
    await academy();
    await openLibrary();
    await rail('authored');
    await must(`document.querySelector('.library-item[data-kind="authored"]')`, 'authored item');
    await selectItem('Smoke Saga');
    await setSelect('#library-status', 'inProgress');
    await must(`document.querySelector('.library-item[data-kind="authored"]')?.textContent.includes('In progress')`, 'status shown');
    await setSelect('#library-status', 'completed');
    await must(`document.querySelector('.library-item[data-kind="authored"]')?.textContent.includes('Completed')`, 'completed status');
    check('authored status is stored and says completion does not lock the work', store.projects.list()[0]!.status === 'completed' && (await js<string>(`document.querySelector('.library-details').textContent`)).includes('does not lock'));
    await realClick('[data-action="details-edit"]');
    check('Edit still opens the Captain’s Quarters for a completed work', await until(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash)`), await hash());
    await must(`document.querySelector('.captain-project-picker') && document.querySelector('.ProseMirror') && document.querySelector('[data-save-state="saved"]')`,'the saved manuscript and Manage projects control');
    const saga=store.projects.list().find(project=>project.title==='Smoke Saga')!;
    const keptNote=store.notes.create({projectId:saga.id,title:'A kept journal idea',body:'This survives project deletion and restoration.'});
    const keptLore=store.lore.create({projectId:saga.id,type:'character',title:'The keeper',body:'An established character survives with the story.'});
    const manuscriptBefore=JSON.stringify(store.documents.listByProject(saga.id));
    const storyIntact=()=>JSON.stringify(store.documents.listByProject(saga.id))===manuscriptBefore&&store.notes.get(keptNote.id).body===keptNote.body&&store.lore.get(keptLore.id).body===keptLore.body;
    await realClick('.captain-project-picker');
    await must(`document.querySelector('dialog.project-picker[open] [data-delete-project="${saga.id}"]')`,'the writing-project Delete action');
    await realClick(`[data-delete-project="${saga.id}"]`);
    await must(`document.querySelector('.picker-delete-confirmation [data-action="confirm-remove"]')`,'the inline project deletion confirmation');
    check('Manage projects exposes Delete project and keeps its confirmation inside one modal',await js<boolean>(`document.querySelectorAll('dialog[open]').length===1 && document.querySelector('.picker-delete-confirmation').textContent.includes('Chapters, scenes, lore, journal entries')`));
    await shot('writing-delete-confirmation');
    await realClick('.picker-delete-confirmation button','Cancel');
    await must(`document.querySelector('[data-delete-project="${saga.id}"]') && !document.querySelector('.picker-delete-confirmation')`,'Cancel returning to the project list');
    check('cancelling project deletion keeps its manuscript, journal and established lore',store.projects.list().some(project=>project.id===saga.id)&&storyIntact());
    await realClick(`[data-delete-project="${saga.id}"]`);
    await must(`document.querySelector('.picker-delete-confirmation [data-action="confirm-remove"]')`,'project deletion confirmation again');
    await realClick('.picker-delete-confirmation [data-action="confirm-remove"]');
    await must(`document.querySelector('[data-action="undo-delete-project"]') && !document.querySelector('[data-delete-project="${saga.id}"]')`,'the deleted project notice');
    check('deleting in the writing menu hides the project and authored library book while preserving its content',!store.projects.list().some(project=>project.id===saga.id)&&!store.library.list({kind:'authored'}).some(book=>book.projectId===saga.id)&&storyIntact());
    await realClick('[data-action="undo-delete-project"]');
    await must(`document.querySelector('[data-delete-project="${saga.id}"]')`,'Undo restoring the writing project');
    check('writing-menu Undo restores the same project and its authored book with manuscript, journal and lore intact',store.projects.list().some(project=>project.id===saga.id)&&store.library.list({kind:'authored'}).some(book=>book.projectId===saga.id)&&storyIntact());
    await realClick(`[data-delete-project="${saga.id}"]`);
    await must(`document.querySelector('.picker-delete-confirmation [data-action="confirm-remove"]')`,'project deletion before Recently deleted restore');
    await realClick('.picker-delete-confirmation [data-action="confirm-remove"]');
    await must(`document.querySelector('.picker-removed-projects [data-action="restore-project"]')`,'Recently deleted project');
    await realClick('.picker-removed-projects > summary');
    await realClick('.picker-removed-projects [data-action="restore-project"]');
    await must(`document.querySelector('[data-delete-project="${saga.id}"]')`,'Recently deleted restoring the project');
    check('Recently deleted restores the project without duplicating its book or disturbing imported files',store.library.list({kind:'authored'}).filter(book=>book.projectId===saga.id).length===1&&storyIntact()&&readFileSync(docx).equals(originalDocx));
    await key('Escape');
    await must(`!document.querySelector('dialog.project-picker[open]')`,'closing Manage projects after restoration');
    await openLibrary();
    await rail('authored');
    await selectItem('Smoke Saga');
    await realClick('[data-action="remove"]');
    await must(`document.querySelector('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]')`, 'remove dialog');
    check('authored removal says its manuscript, lore and journal stay recoverable together', (await js<string>(`document.querySelector('dialog[open]:not(.pp-drawer)').textContent`)).includes('project and its book') && (await js<string>(`document.querySelector('dialog[open]:not(.pp-drawer)').textContent`)).includes('journal entries and their references stay together'));
    await realClick('dialog[open]:not(.pp-drawer) [data-action="confirm-remove"]');
    await must(`!document.querySelector('dialog[open]:not(.pp-drawer)')`, 'dialog closed');
    check('removed project disappears from the project list but its documents remain stored', (await js<number>(`window.nocturne.invoke('project:list').then(r => r.data.length)`)) === 0 && store.documents.outline((store.db.prepare("SELECT id FROM projects WHERE title='Smoke Saga'").get() as { id: string }).id).length > 0);
    await rail('removed');
    await must(`document.querySelector('.removed-item[data-removed-kind="project"]')`, 'removed project');
    check('authored items offer Restore but no permanent delete', await js<boolean>(`!!document.querySelector('.removed-item [data-action="restore"]') && !document.querySelector('.removed-item [data-action="purge"]')`));
    await realClick('[data-action="restore"]');
    check('restoring the written work brings the project back', await until(`document.querySelector('[data-empty="removed"]')`) && (await js<number>(`window.nocturne.invoke('project:list').then(r => r.data.length)`)) === 1);

    // ---- NF-10 capture commands through the real preload/IPC path (task 13: backend only, no UI yet) ----
    {
      const proj = store.projects.list()[0]!;
      const book = imported().find((i) => i.title === 'Lantern Orchard')!;
      const src = store.reader.source(book.id);
      const payload = {
        projectId: proj.id, title: 'Smoke idea', body: 'Saved from a selection.', tags: ['smoke'], idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        source: {
          kind: 'reading', bookId: book.id, bookRevision: src.sourceRevision, quote: 'A line worth keeping.', prefix: '', suffix: '',
          locator: { v: 1, kind: 'epub', sourceId: src.sourceId, sourceRevision: src.sourceRevision, spineIndex: 0, spineId: 'x', anchor: null, offset: 0, progression: 0, quote: 'A line' }
        }
      };
      const notesBefore = store.notes.list(proj.id).length;
      const two = await js<{ a: { ok: boolean; data?: { created: boolean; note: { id: string } } }; b: { ok: boolean; data?: { created: boolean; note: { id: string } } }; bad: { ok: boolean; error?: { code: string } } }>(`(async () => {
        const p = ${JSON.stringify(payload)};
        const a = await window.nocturne.invoke('capture:saveIdea', p);
        const b = await window.nocturne.invoke('capture:saveIdea', p);
        const bad = await window.nocturne.invoke('capture:saveIdea', { ...p, idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae8', title: '' });
        return { a, b, bad };
      })()`);
      check('capture:saveIdea over IPC saves one note and a repeat returns it without a second', two.a.ok && two.a.data?.created === true && two.b.ok && two.b.data?.created === false && two.b.data.note.id === two.a.data.note.id && store.notes.list(proj.id).length === notesBefore + 1, two);
      check('capture:saveIdea over IPC rejects an invalid request with VALIDATION and saves nothing', !two.bad.ok && two.bad.error?.code === 'VALIDATION' && store.notes.list(proj.id).length === notesBefore + 1, two.bad);
      const prov = await js<{ ok: boolean; data?: { reading: { state: string; open: { to: string } } } }>(`window.nocturne.invoke('capture:provenance', { noteId: ${JSON.stringify(two.a.data?.note.id ?? '')} })`);
      check('capture:provenance over IPC resolves the book (state ok, opens the reader)', prov.ok && prov.data?.reading.state === 'ok' && prov.data.reading.open.to === 'reader', prov);
      await js(`window.nocturne.invoke('note:delete', { id: ${JSON.stringify(two.a.data?.note.id ?? '')} })`);
    }

    // ---- leave state for the restart phase: preferences and an interrupted import ----
    await rail('all');
    await realClick('.view-toggle [data-view="list"]');
    await setSelect('#library-sort', 'title');
    await sleep(500);
    store.importJobs.create('33333333-3333-4333-8333-333333333333', make('interrupted.epub', buildEpub({ title: 'Interrupted' })), 'interrupted.epub');
    store.importJobs.update('33333333-3333-4333-8333-333333333333', { managedPath: 'originals/deadbeef/interrupted.epub', stage: 'saving' });
    mkdirSync(join(store.dataDir, 'originals', 'deadbeef'), { recursive: true });
    writeFileSync(join(store.dataDir, 'originals', 'deadbeef', 'interrupted.epub'), 'renamed but never committed');
    writeFileSync(join(store.dataDir, 'originals', '.import-ffff.tmp'), 'half copied');
    check('the interrupted-import state for the next phase was written', existsSync(join(store.dataDir, 'originals', 'deadbeef', 'interrupted.epub')));
    return checks;
  }

  if (phase === 'i2') {
    // The app restarted. The startup path recovered the interrupted import before this phase began.
    check('startup removed the temp copy and the uncommitted managed file', !existsSync(join(store.dataDir, 'originals', '.import-ffff.tmp')) && !existsSync(join(store.dataDir, 'originals', 'deadbeef')), originals());
    await openLibrary();
    await must(`document.querySelectorAll('.library-item').length > 0`, 'items after restart');
    const expected = store.library.list({ sort: 'title' }).map((e) => e.title);
    check('every item survived the restart', expected.length === 7 && ['Lantern Orchard', 'Orbit Almanac', 'Late Arrival', 'Big Atlas', 'Storage Probe', 'Smoke Saga'].every((t) => expected.includes(t)), expected);
    check('purged item stayed gone, removed-and-restored items stayed', !expected.includes('Observatory Notes'), expected);
    check('layout and sort were restored', (await js<string>(`document.getElementById('library-sort').value`)) === 'title' && (await js<boolean>(`!!document.querySelector('ul.library-list[aria-label="Library items"]')`)), await titles());
    check('list order follows the stored sort', JSON.stringify(await titles()) === JSON.stringify(expected), { ui: await titles(), db: expected });
    check('the interrupted import is shown as failed with a retry', await until(`document.querySelector('.import-job[data-state="failed"][data-failure="interrupted"] [data-action="retry-import"]')`) && (await js<string>(`document.querySelector('.import-job').textContent`)).includes('Nothing was added'));
    await shot('after-restart');
    check('the interrupted import created nothing', !store.library.list().some((e) => e.title === 'Interrupted'));
    await realClick('.import-job [data-action="dismiss-import"]');
    await rail(`c:${store.collections.list()[0]!.id}`);
    await must(`document.querySelectorAll('.library-item').length === 1`, 'collection after restart');
    check('collection membership survived the restart', JSON.stringify(await titles()) === '["Lantern Orchard"]', await titles());
    await rail('all');
    const member = store.library.list({ collectionId: store.collections.list()[0]!.id })[0]!;
    await selectItem('Lantern Orchard', member.id);
    await ensureBookDetails('.library-details .facts');
    const facts = await js<string>(`document.querySelector('.library-details .facts').textContent`);
    check('stored original details survived the restart', facts.includes('lantern-orchard.epub'), facts);
    await setSelect('#library-sort', 'lastOpened');
    const byOpen = store.library.list({ sort: 'lastOpened' }).map((e) => e.title);
    await must(`document.querySelector('.library-item .library-item-text strong')?.textContent === ${JSON.stringify(byOpen[0])}`, 'last-opened order');
    check('last opened order survived the restart', JSON.stringify(await titles()) === JSON.stringify(byOpen), { ui: await titles(), db: byOpen });
    await realClick('[data-action="details-read"]');
    check('an imported EPUB still opens in the reader after restart', await until(`document.querySelector('[data-testid="epub-reader"]') && document.querySelector('[data-testid="reader-frame"]')?.contentDocument?.body?.innerText.includes('Lantern light on the orchard path.')`));
    return checks;
  }
  throw new Error('unknown library phase ' + phase);
}
