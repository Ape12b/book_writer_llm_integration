// Import staging smoke phases (n1 write, n2 after restart): build -> correct -> apply -> restart, the cancel and discard paths, and
// two failure paths (a source file changed after the preview, and a storage failure during apply). Real renderer, real IPC, real
// SQLite and files, the original fixture folder `tests/fixtures/staging/novel` copied into a temp inbox (so the smoke can change a
// source file). Mouse and keyboard input is injected through Electron (webContents.sendInputEvent / insertText): synthetic input
// delivered to the renderer by Electron, not real OS-level input. The native folder dialog cannot be clicked by a script, so
// `ctx.stagingPicker.pick` returns fixed paths in its place (the renderer still never supplies a path). Native dialogs are not exercised.
import { app, BrowserWindow, session } from 'electron';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { SmokeContext } from './smoke-ui';
import { ensureWindowFocus } from './smoke-diag';
import { assertSmokeDataDir } from './smoke-guard';
type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else out.push(`${relative(dir, p)}|${statSync(p).size}|${sha(p)}`);
    }
  };
  walk(dir);
  return out.sort();
}
const PATH = {
  guild: 'Lore/Guild Rules.md', copy: 'Old copies/Arrival copy.md', unsorted: 'Unsorted thoughts.txt', ideas: 'Notes/ideas.txt', rain: 'Notes/Rain scene.md',
  morning: 'Manuscript/02_Morning.md', night: 'Manuscript/01 The Long Night', arrival: 'Manuscript/01 The Long Night/01 Arrival.md', manuscript: 'Manuscript'
};

export async function runStagingSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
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
    const c = await js<{ x: number; y: number } | null>(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((x) => x.getClientRects().length > 0);
      const el = ${text === undefined ? 'els[0]' : `els.find(x => x.textContent.trim().includes(${JSON.stringify(text)}))`};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!c) throw new Error('Nothing visible to click for ' + sel + (text ? ' "' + text + '"' : ''));
    await mouseClick(c.x, c.y);
  };
  const key = async (keyCode: string) => {
    await ensureWindowFocus(win, 20000);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(200);
  };
  const type = async (sel: string, text: string) => {
    await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); })()`);
    await ensureWindowFocus(win, 20000);
    wc.insertText(text);
    await sleep(200);
  };
  const setSelect = (sel: string, value: string) => js(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); if (!s) throw new Error('no select ${sel}'); if (![...s.options].some(o => o.value === ${JSON.stringify(value)})) throw new Error('no option ' + ${JSON.stringify(value)} + ' in ${sel}'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const text = (sel: string) => js<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
  const row = (path: string) => `.staging-row[data-path=${JSON.stringify(path)}]`;
  const phaseIs = (p: string) => `document.querySelector('[data-testid="staging-view"]')?.dataset.phase === '${p}'`;
  const n = (sql: string): number => Number((store.db.prepare(sql).get() as { n: number }).n);
  const select = async (path: string) => { await realClick(row(path)); await must(`document.querySelector('[data-testid="staging-detail"] [data-testid="staging-path"]')?.textContent === ${JSON.stringify(path)}`, `details of ${path}`); };
  const problems = () => js<string[]>(`[...document.querySelectorAll('[data-testid="staging-issues"] li')].map(l => l.dataset.code)`);
  const applyEnabled = () => js<boolean>(`document.querySelector('[data-action="staging-apply"]')?.disabled === false`);
  const live = () => text('[data-testid="staging-live"]');

  const inbox = join(dirname(ctx.isolatedDataDir), 'staging-inbox');
  const novel = join(inbox, 'novel');
  const fixture = join(resolve(app.getAppPath(), '..', '..', 'tests', 'fixtures', 'staging', 'novel'));
  const expectFile = join(inbox, 'expect.json');
  const openImport = async (projectId: string) => {
    await js(`location.hash = '#/writing/${projectId}/import'`);
    await must(`document.getElementById('workspace-heading')?.textContent === 'Writing Hall' && ${phaseIs('choose')}`, 'the Import tab');
  };
  /** Chooses the folder (the picker seam returns it) and waits for the preview. */
  const buildPreview = async (target: 'existing' | 'new', title?: string) => {
    ctx.stagingPicker.pick = async () => novel;
    await realClick(`[data-action="staging-target-${target}"]`);
    if (target === 'new') { await must(`document.getElementById('staging-new-title')`, 'the title field'); await type('#staging-new-title', title ?? ''); }
    await realClick('[data-action="staging-choose-folder"]');
    await must(phaseIs('preview'), 'the preview', 20000);
  };
  /** The corrections every run of the novel fixture needs: a type for the lore entry without one. */
  const fixRequired = async () => {
    await select(PATH.guild);
    await setSelect('#staging-loretype', 'custom');
    await sleep(150);
  };

  // ================================================================================================================
  if (phase === 'n1') {
    if (!existsSync(fixture)) throw new Error('The staging fixture is missing: ' + fixture);
    if (store.projects.list().length !== 0) throw new Error('n1 needs a fresh data directory');
    mkdirSync(inbox, { recursive: true });
    cpSync(fixture, novel, { recursive: true });
    const sourceTree = tree(novel);
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ftp://*/*'] }, (d, cb) => { requests.push(d.url); cb({}); });

    // ---- a project through the real picker, then the Import tab ------------------------------------------------------------------------
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Writing Hall').click()`);
    await must(`document.querySelector('dialog[open] #new-project-title')`, 'the project picker');
    await type('#new-project-title', 'Staging smoke');
    await realClick('dialog[open] button[type="submit"]');
    await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash)`, 'the Writing Hall');
    const targetProject = store.projects.list()[0]!.id;
    check('the Writing Hall has an Import tab', await js<boolean>(`!!document.getElementById('tab-import') && document.getElementById('tab-import').textContent === 'Import'`));
    await realClick('#tab-import');
    await must(phaseIs('choose'), 'the Import tab', 8000);
    check('the Import tab opens at /writing/<project>/import with the Academy button visible', /\/import$/.test(await js<string>('location.hash')) && await js<boolean>(`(() => { const r = document.querySelector('.academy-button').getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`));
    check('the choose step says nothing is saved until Import and that files are only read', /nothing is saved until you press/.test(await text('[data-testid="staging-view"]')) && /only read, never changed/.test(await text('[data-testid="staging-view"]')));

    // ---- closing the picker starts nothing; a new project needs a title ---------------------------------------------------------------
    ctx.stagingPicker.pick = async () => null;
    await realClick('[data-action="staging-choose-folder"]');
    await must(`document.querySelector('[data-testid="staging-live"]')?.textContent.includes('No folder or file was chosen')`, 'the cancelled picker note');
    check('closing the picker starts nothing and says so', n('SELECT COUNT(*) AS n FROM staging_runs') === 0 && ctx.staging.heldCount === 0);
    await realClick('[data-action="staging-target-new"]');
    await realClick('[data-action="staging-choose-folder"]');
    await must(`document.querySelector('[data-testid="staging-error"]')`, 'the title error');
    check('a new project without a title is refused before anything is read', /title first/.test(await text('[data-testid="staging-error"]')) && ctx.staging.heldCount === 0);

    // ---- build the preview --------------------------------------------------------------------------------------------------------------
    await buildPreview('new', 'Imported by smoke');
    check('the build wrote nothing: no project, record or managed file yet', store.projects.list().length === 1 && n('SELECT COUNT(*) AS n FROM lore_entries') === 0 && n('SELECT COUNT(*) AS n FROM source_files') === 0 && JSON.stringify(tree(novel)) === JSON.stringify(sourceTree));
    check('exactly one preview run is held, as "ready"', ctx.staging.heldCount === 1 && n("SELECT COUNT(*) AS n FROM staging_runs WHERE state = 'ready'") === 1);
    const rows = await js<{ path: string; level: string; label: string; expanded: string | null; target: string }[]>(`[...document.querySelectorAll('[role="tree"] [role="treeitem"]')].map(e => ({ path: e.dataset.path, level: e.getAttribute('aria-level'), label: e.getAttribute('aria-label'), expanded: e.getAttribute('aria-expanded'), target: e.dataset.target }))`);
    check('the tree lists every file and folder as a treeitem with its level', rows.length === 21 && (await js<boolean>(`document.querySelector('[role="tree"]').getAttribute('aria-label') === 'Import preview'`)), rows.length);
    const night = rows.find((r) => r.path === PATH.night);
    check('the folder with two manuscript files is a chapter at level 2, expanded', night?.level === '2' && night.expanded === 'true' && night.target === 'chapter', night);
    check('a row says what it will become in words, with warnings and duplicates', /Arrival copy|Arrival/.test(rows.find((r) => r.path === PATH.copy)?.label ?? '') && /possible duplicate/.test(rows.find((r) => r.path === PATH.copy)?.label ?? '') && /please check/.test(rows.find((r) => r.path === PATH.unsorted)?.label ?? '') && /1 warning/.test(rows.find((r) => r.path === PATH.guild)?.label ?? ''), rows.filter((r) => r.path === PATH.copy || r.path === PATH.guild));
    const found = await problems();
    check('Import is off and the two blocking problems are listed', !(await applyEnabled()) && JSON.stringify([...found].sort()) === JSON.stringify(['duplicate_undecided', 'lore_type_missing']) && /2 problems/.test(await text('[data-testid="staging-apply-hint"]')), { found, hint: await text('[data-testid="staging-apply-hint"]') });
    await shot('problems');

    // ---- details: why, confidence, warnings ---------------------------------------------------------------------------------------------
    await select(PATH.unsorted);
    const why = await text('[data-testid="staging-why"]');
    check('the details give the rule, the sentence and the confidence', /classify\.fallback_note/.test(why) && /Confidence: Low/.test(why) && /Nothing pointed to a kind/.test(why), why);
    await select(PATH.guild);
    check('conversion/classification warnings are shown for the item', /front matter type/.test(await text('[data-testid="staging-warnings"]')));
    await select(PATH.copy);
    check('a duplicate is explained and nothing is chosen for the user', /earlier in this import/.test(await text('[data-testid="staging-duplicates"]')) && (await js<number>(`document.querySelectorAll('input[name="staging-dup"]:checked').length`)) === 0);

    // ---- keyboard: the tree ---------------------------------------------------------------------------------------------------------------
    await js(`document.querySelector(${JSON.stringify(row(PATH.manuscript))}).focus()`);
    const active = () => js<string>('document.activeElement?.dataset?.path ?? ""');
    check('the focused row is the selected row', await js<boolean>(`document.activeElement.getAttribute('aria-selected') === 'true'`));
    await key('Left');
    check('Left closes a folder and hides what is inside it', await js<boolean>(`document.activeElement.getAttribute('aria-expanded') === 'false' && !document.querySelector(${JSON.stringify(row(PATH.morning))})`));
    await key('Right');
    check('Right opens it again', await js<boolean>(`document.activeElement.getAttribute('aria-expanded') === 'true' && !!document.querySelector(${JSON.stringify(row(PATH.morning))})`));
    await key('Right');
    check('Right on an open folder moves to its first child', (await active()) === PATH.night, await active());
    await key('Down');
    check('Down moves to the next visible row', (await active()) === PATH.arrival, await active());
    await key('Left');
    check('Left on a leaf moves to the parent', (await active()) === PATH.night, await active());
    await key('End');
    const last = await active();
    await key('Home');
    check('Home and End jump to the first and last row', (await active()) === 'Characters' && last === PATH.unsorted, { last, first: await active() });
    check('the tree has one tab stop', (await js<number>(`document.querySelectorAll('[role="treeitem"][tabindex="0"]').length`)) === 1);

    // ---- corrections (reclassify, re-nest, rename, exclude, duplicates) -----------------------------------------------------------------
    await fixRequired();
    check('choosing a lore type clears that problem', !(await problems()).includes('lore_type_missing'));
    await select(PATH.copy);
    await realClick('[data-testid="staging-duplicates"] label', 'Skip it');
    check('skipping the duplicate clears the last problem and turns Import on', (await js<number>(`document.querySelectorAll('[data-testid="staging-issues"]').length`)) === 0 && (await applyEnabled()));
    await select(PATH.unsorted);
    await type('#staging-title', 'Loose thoughts');
    check('renaming changes the row', await until(`document.querySelector(${JSON.stringify(row(PATH.unsorted))}).textContent.includes('Loose thoughts')`));
    await select(PATH.ideas);
    await realClick('[data-action="staging-exclude-toggle"]');
    check('excluding says so in words and the row shows it', /will not be imported/.test(await live()) && (await js<string>(`document.querySelector(${JSON.stringify(row(PATH.ideas))}).dataset.target`)) === 'excluded');
    await select(PATH.rain);
    await setSelect('#staging-target', 'lore');
    await setSelect('#staging-loretype', 'event');
    await select(PATH.morning);
    await setSelect('#staging-target', 'scene');
    check('a scene outside a chapter is a blocking problem that names it', (await problems()).includes('scene_without_chapter') && !(await applyEnabled()));
    const nightId = await js<string>(`document.querySelector(${JSON.stringify(row(PATH.night))}).dataset.itemId`);
    await setSelect('#staging-parent', nightId);
    check('re-nesting it under the chapter fixes that and is announced', !(await problems()).includes('scene_without_chapter') && /Moved .*Morning.* inside The Long Night/.test(await live()), await live());
    check('Import is on again with the corrected counts in the summary', (await applyEnabled()) && /2\s*chapters,\s*3\s*scenes,\s*6\s*lore entries,\s*1\s*note;\s*1\s*not imported, 1\s*skipped as duplicates/.test((await text('[data-testid="staging-summary"]')).replace(/\s+/g, ' ')), await text('[data-testid="staging-summary"]'));
    await shot('corrected');

    // ---- a corrected preview is not saved: leaving asks to discard it, with no Save ---------------------------------------------------------
    await realClick('.academy-button');
    await must(`document.querySelector('[data-testid="unsaved-dialog"][data-kind="preview-only"]')`, 'the discard question');
    check('leaving a corrected preview asks Discard or Stay and offers no Save', (await js<boolean>(`!document.querySelector('[data-action="unsaved-save"]') && !!document.querySelector('[data-action="unsaved-discard"]') && !!document.querySelector('[data-action="unsaved-stay"]')`)) && /Nothing has been imported yet/.test(await text('[data-testid="unsaved-dialog"]')));
    await shot('discard-question');
    await realClick('[data-action="unsaved-stay"]');
    await must(`!document.querySelector('dialog[open]')`, 'the question to close');
    check('Stay keeps the preview, the corrections and the page', /\/import$/.test(await js<string>('location.hash')) && (await applyEnabled()) && /1\s*skipped as duplicates/.test(await text('[data-testid="staging-summary"]')));
    let seen: string[] | null = null;
    ctx.closeGuard.setAsk(async (_w, _n, forms) => { seen = forms; return 'keep-editing'; });
    win.close();
    const t0 = Date.now();
    while (seen === null && Date.now() - t0 < 8000) await sleep(100);
    check('closing the window with a corrected preview asks, naming it, and the window stays open', Array.isArray(seen) && (seen as string[]).includes('Import preview (not applied)') && !win.isDestroyed(), seen);

    // ---- apply -----------------------------------------------------------------------------------------------------------------------------
    await realClick('[data-action="staging-apply"]');
    await must(phaseIs('done'), 'the import to finish', 30000);
    const result = await text('[data-testid="staging-result"]');
    check('the result says what was created and that files were not changed', /Imported 12 records into a new project/.test(await text('[data-testid="staging-view"]')) && /11 source files are kept as originals/.test(result) && /1 item was skipped as duplicates/.test(result), result);
    await shot('done');
    const imported = store.projects.list().find((p) => p.title === 'Imported by smoke')!;
    check('the new project exists and is the active project', !!imported && (await js<string>(`document.querySelector('.project-chip').textContent`)).includes('Imported by smoke'));
    const outline = store.documents.outline(imported.id);
    check('the outline keeps the plan order, with the re-nested scene inside its chapter', outline.map((d) => `${d.kind}:${d.title}`).join('|') === 'chapter:The Long Night|scene:Arrival|scene:The Lamp|scene:Morning|chapter:Chapter 3 - Departure', outline.map((d) => d.title));
    const lore = store.lore.list(imported.id);
    check('lore entries have the chosen types and the renamed note exists', lore.length === 6 && lore.find((l) => l.title === 'Guild Rules')!.type === 'custom' && lore.find((l) => l.title === 'Rain scene')!.type === 'event' && store.notes.list(imported.id).map((x) => x.title).join() === 'Loose thoughts');
    const prov = store.staging.provenanceOfProject(imported.id);
    check('every record has provenance with its file, hash, plan and rule', prov.length === 12 && prov.every((p) => p.runId && p.ruleId && p.importedAt) && prov.filter((p) => p.sourceHash).every((p) => p.sourceHash === sha(join(novel, ...p.sourcePath.split('/')))), prov.length);
    const originals = store.db.prepare('SELECT managed_path, content_hash FROM source_files').all() as { managed_path: string; content_hash: string }[];
    check('each source file was kept as a byte-identical managed original', originals.length === 11 && originals.every((o) => sha(store.files.resolve(o.managed_path)) === o.content_hash));
    check('the source folder is byte-identical afterwards', JSON.stringify(tree(novel)) === JSON.stringify(sourceTree));
    check('the finished run is no longer held in memory, but recorded as applied', ctx.staging.heldCount === 0 && n("SELECT COUNT(*) AS n FROM staging_runs WHERE state = 'applied'") === 1);
    await realClick('[data-action="staging-open-manuscript"]');
    await must(`/\\/manuscript$/.test(location.hash) && document.body.innerText.includes('The Long Night') && document.body.innerText.includes('Arrival')`, 'the manuscript outline of the imported project', 15000);
    check('the imported chapters appear in the Writing Hall outline', true);

    // ---- failure 1: a source file changed after the preview -----------------------------------------------------------------------------------
    await openImport(targetProject);
    await buildPreview('existing');
    await fixRequired();
    await realClick('[data-action="staging-skip-all"]');
    check('the bulk action skips only the undecided duplicates, visibly', await until(`!document.querySelector('[data-testid="staging-issues"]')`) && (await applyEnabled()), await problems());
    const morningPath = join(novel, 'Manuscript', '02_Morning.md');
    writeFileSync(morningPath, '# Morning\n\nSomeone edited this after the preview was built.\n');
    const before = { projects: n('SELECT COUNT(*) AS n FROM projects'), docs: n('SELECT COUNT(*) AS n FROM documents'), lore: n('SELECT COUNT(*) AS n FROM lore_entries'), src: n('SELECT COUNT(*) AS n FROM source_files'), prov: n('SELECT COUNT(*) AS n FROM import_provenance') };
    const managedBefore = tree(join(store.dataDir, 'originals'));
    await realClick('[data-action="staging-apply"]');
    await must(`document.querySelector('[data-testid="staging-error"]')`, 'the error', 20000);
    const err1 = await text('[data-testid="staging-error"]');
    check('a changed source aborts with a message naming the file, and nothing is imported', /02_Morning\.md/.test(err1) && /changed since the preview/.test(err1) && /Nothing was imported/.test(err1), err1);
    check('the app is back at the choose step with the error still visible', await js<boolean>(phaseIs('choose')));
    check('nothing was written: no records, provenance, source rows or managed files', JSON.stringify({ projects: n('SELECT COUNT(*) AS n FROM projects'), docs: n('SELECT COUNT(*) AS n FROM documents'), lore: n('SELECT COUNT(*) AS n FROM lore_entries'), src: n('SELECT COUNT(*) AS n FROM source_files'), prov: n('SELECT COUNT(*) AS n FROM import_provenance') }) === JSON.stringify(before) && JSON.stringify(tree(join(store.dataDir, 'originals'))) === JSON.stringify(managedBefore) && ctx.staging.heldCount === 0 && n('SELECT COUNT(*) AS n FROM staging_runs WHERE state <> \'applied\'') === 0, before);
    await shot('failure-changed');
    cpSync(join(fixture, 'Manuscript', '02_Morning.md'), morningPath); // restore for the next steps

    // ---- failure 2: the storage refuses a write during apply -------------------------------------------------------------------------------------------
    assertSmokeDataDir(ctx.isolatedDataDir);
    await buildPreview('existing');
    await fixRequired();
    await realClick('[data-action="staging-skip-all"]');
    await must(`!document.querySelector('[data-testid="staging-issues"]')`, 'the problems to clear');
    store.db.exec("CREATE TRIGGER smoke_fail_prov BEFORE INSERT ON import_provenance WHEN (SELECT COUNT(*) FROM import_provenance) >= 15 BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END");
    await realClick('[data-action="staging-apply"]');
    await must(`document.querySelector('[data-testid="staging-error"]')`, 'the storage error', 20000);
    const err2 = await text('[data-testid="staging-error"]');
    check('a storage failure says nothing was imported and your files were not changed', /nothing was imported/i.test(err2) && /not changed/.test(err2), err2);
    check('the failed apply left no partial records and no orphan managed files', JSON.stringify({ projects: n('SELECT COUNT(*) AS n FROM projects'), docs: n('SELECT COUNT(*) AS n FROM documents'), lore: n('SELECT COUNT(*) AS n FROM lore_entries'), src: n('SELECT COUNT(*) AS n FROM source_files'), prov: n('SELECT COUNT(*) AS n FROM import_provenance') }) === JSON.stringify(before) && JSON.stringify(tree(join(store.dataDir, 'originals'))) === JSON.stringify(managedBefore) && ctx.staging.heldCount === 0);
    await shot('failure-storage');
    store.db.exec('DROP TRIGGER smoke_fail_prov');

    // ---- cancel: discarding a preview ----------------------------------------------------------------------------------------------------------------
    await buildPreview('existing');
    check('a second preview is held', ctx.staging.heldCount === 1);
    await realClick('[data-action="staging-discard"]');
    await must(phaseIs('choose'), 'the choose step after discarding');
    check('Cancel discards the preview: nothing held, no run row, nothing written', ctx.staging.heldCount === 0 && n("SELECT COUNT(*) AS n FROM staging_runs WHERE state <> 'applied'") === 0 && n('SELECT COUNT(*) AS n FROM import_provenance') === before.prov && /discarded/.test(await live()));

    // ---- success after the failures: into the existing (still empty) project -----------------------------------------------------------------------------
    await buildPreview('existing');
    await fixRequired();
    await realClick('[data-action="staging-skip-all"]');
    await must(`!document.querySelector('[data-testid="staging-issues"]')`, 'the problems to clear');
    await realClick('[data-action="staging-apply"]');
    await must(phaseIs('done'), 'the second import to finish', 30000);
    check('after the failures the same import succeeds into the existing project, after its first chapter', store.documents.outline(targetProject).map((d) => d.title).join('|') === 'Chapter 1|The Long Night|Arrival|The Lamp|Morning|Chapter 3 - Departure' && !/new project/.test(await text('[data-testid="staging-result"]')));

    // ---- leave a corrected preview open when the app stops (restart discards it) ------------------------------------------------------------------------
    await openImport(imported.id);
    await buildPreview('existing');
    await select(PATH.unsorted);
    await type('#staging-title', 'Never applied');
    check('a corrected preview is open as the app stops', ctx.staging.heldCount === 1 && n("SELECT COUNT(*) AS n FROM staging_runs WHERE state = 'ready'") === 1);
    check('no web request was made while building, correcting or applying', requests.length === 0, requests);
    // A rollback whose cleanup did not finish: a pending-cleanup record naming a leftover original no row owns. Startup in n2 must remove it.
    const leftover = store.files.storeOriginal(Buffer.from('leftover of a rolled-back import'), 'leftover.md');
    store.staging.createRun('smoke-pending-cleanup', 'folder', 'novel', null);
    store.staging.setState('smoke-pending-cleanup', 'failed', { pendingPaths: [leftover.managedPath], message: 'cleanup pending' });
    check('a pending-cleanup record and its leftover original are in place for the restart', store.staging.getRun('smoke-pending-cleanup')?.pendingPaths.length === 1 && existsSync(store.files.resolve(leftover.managedPath)));
    writeFileSync(expectFile, JSON.stringify({ leftover: leftover.managedPath, importedId: imported.id, targetProject, originals: originals.map((o) => [o.managed_path, o.content_hash]), outline: outline.map((d) => d.title) }));
  }

  // ================================================================================================================
  if (phase === 'n2') {
    const exp = JSON.parse(readFileSync(expectFile, 'utf8')) as { leftover: string; importedId: string; targetProject: string; originals: [string, string][]; outline: string[] };
    const runs = store.staging.listRuns();
    check('startup retried the pending cleanup: the leftover original is gone and its record forgotten', !existsSync(store.files.resolve(exp.leftover)) && store.staging.getRun('smoke-pending-cleanup') === null);
    check('after the restart the open preview was discarded and only applied runs remain', runs.length === 2 && runs.every((r) => r.state === 'applied') && ctx.staging.heldCount === 0, runs.map((r) => r.state));
    check('the imported records, provenance and managed originals survived the restart', store.documents.outline(exp.importedId).map((d) => d.title).join('|') === exp.outline.join('|') && store.staging.provenanceOfProject(exp.importedId).length === 12 && exp.originals.every(([p, h]) => existsSync(store.files.resolve(p)) && sha(store.files.resolve(p)) === h));
    check('no partial run, temp file or orphan original is left', n('SELECT COUNT(*) AS n FROM source_files') === 23 && readdirSync(join(store.dataDir, 'originals')).every((d) => !d.startsWith('.')) && n('SELECT COUNT(*) AS n FROM import_provenance') === 12 + 13);

    await openImport(exp.importedId);
    check('the Import tab starts clean (no stale preview) after the restart', await js<boolean>(phaseIs('choose')));
    await js(`document.getElementById('tab-lore').click()`);
    await must(`document.body.innerText.includes('Tomas') && document.body.innerText.includes('Guild Rules')`, 'the imported lore', 15000);
    check('the imported lore is listed in the Lore tab', true);

    // importing the same folder again into the project: found by hash, skipped or reattached only by the user's choices
    await openImport(exp.importedId);
    const novel = join(inbox, 'novel');
    check('the inbox copy of the fixture is still there', existsSync(novel));
    ctx.stagingPicker.pick = async () => novel;
    await realClick('[data-action="staging-choose-folder"]');
    await must(phaseIs('preview'), 'the preview', 20000);
    await select(PATH.arrival);
    check('the earlier import is recognised by file contents, not only by title', /already imported into this project/.test(await text('[data-testid="staging-duplicates"]')), await text('[data-testid="staging-duplicates"]'));
    check('Import is off until each duplicate is decided', !(await applyEnabled()) && (await problems()).includes('duplicate_undecided'));
    await realClick('[data-action="staging-skip-all"]');
    // Everything the earlier import created is now skipped; only the note that was excluded the first time (ideas.txt) is new.
    check('after skipping them all only the file that was not imported before is left', (await applyEnabled()) && /Import 1 item/.test(await text('[data-action="staging-apply"]')), await text('[data-action="staging-apply"]'));
    // keep one scene of a skipped chapter: the app must ask what to do with it
    await select(PATH.arrival);
    await realClick('[data-testid="staging-duplicates"] label', 'Keep both');
    check('a kept scene inside a skipped chapter blocks Import until the user decides', (await problems()).includes('scenes_of_skipped_chapter') && !(await applyEnabled()), await problems());
    await realClick('[data-action="staging-goto"]');
    await must(`document.querySelector('[data-testid="staging-scenes"]')`, 'the scene question');
    check('the question offers skipping the scene or adding it to the existing chapter by name', /Skip the scenes too/.test(await text('[data-testid="staging-scenes"]')) && /existing chapter “The Long Night”/.test(await text('[data-testid="staging-scenes"]')));
    await shot('scenes-question');
    await realClick('[data-testid="staging-scenes"] label', 'Add the scenes to the existing chapter');
    check('choosing to add them clears the problem and turns Import on', !(await problems()).length && (await applyEnabled()));
    await realClick('[data-action="staging-apply"]');
    await must(phaseIs('done'), 'the apply', 30000);
    check('the result reports the scene added to the existing chapter', /1 scene was added to an existing chapter/.test(await text('[data-testid="staging-result"]')), await text('[data-testid="staging-result"]'));
    const chapters = store.documents.outline(exp.importedId).filter((d) => d.kind === 'chapter' && d.title === 'The Long Night');
    const kids = store.documents.outline(exp.importedId).filter((d) => d.parentId === chapters[0]!.id).map((d) => d.title);
    check('the scene went under the one existing chapter (no second chapter)', chapters.length === 1 && kids.join('|') === 'Arrival|The Lamp|Morning|Arrival', { chapters: chapters.length, kids });
  }
  return checks;
}
