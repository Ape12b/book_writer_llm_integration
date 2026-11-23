// Manuscript (m1..m4) and lore/brainstorming (l1..l2) smoke phases. Real renderer, real IPC, real SQLite. Input is
// injected through Electron (webContents.sendInputEvent for keys and the mouse, webContents.insertText for text):
// synthetic input delivered to the renderer by Electron, not real OS-level keyboard or mouse input.
// Each phase is a separate Electron process; phases of one group share one temporary data directory.
import { BrowserWindow } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SmokeContext } from './smoke-ui';
import { assertSmokeDataDir } from './smoke-guard';
import { ensureWindowFocus } from './smoke-diag';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LORE_TRIGGER = 'CREATE TRIGGER smoke_fail_lore BEFORE UPDATE ON lore_entries BEGIN SELECT RAISE(ABORT, \'disk full (simulated)\'); END';
const TRIGGER = 'CREATE TRIGGER smoke_fail_rev BEFORE INSERT ON document_revisions BEGIN SELECT RAISE(ABORT, \'disk full (simulated)\'); END';

export async function runManuscriptSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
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
  /** Like `until`, but a timeout is a loud failure with the given explanation instead of a silent `false`. */
  const must = async (code: string, what: string, ms = 10000): Promise<void> => {
    if (!(await until(code, ms))) throw new Error('Timed out after ' + ms + 'ms waiting for ' + what);
  };
  const shot = async (name: string) => {
    if (!shots) return;
    writeFileSync(join(shots, `${phase}-${name}.png`), (await wc.capturePage()).toPNG());
  };
  const mouseClick = async (x: number, y: number) => {
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const center = (sel: string) => js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const realClick = async (sel: string) => { const c = await center(sel); await mouseClick(c.x, c.y); };
  const clickText = (sel: string, text: string) =>
    js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error('no ' + ${JSON.stringify(text)}); b.click(); })()`);
  const realClickText = async (sel: string, text: string) => {
    const c = await js<{ x: number; y: number }>(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)}); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouseClick(c.x, c.y);
  };
  const key = async (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(120);
  };
  /** Real key events: keyDown, char, keyUp for each character. */
  const typeKeys = async (text: string) => {
    await ensureWindowFocus(win);
    for (const ch of text) {
      const code = ch === ' ' ? 'Space' : ch;
      wc.sendInputEvent({ type: 'keyDown', keyCode: code });
      wc.sendInputEvent({ type: 'char', keyCode: ch });
      wc.sendInputEvent({ type: 'keyUp', keyCode: code });
    }
    await sleep(150);
  };
  const insert = async (text: string) => { await ensureWindowFocus(win); wc.insertText(text); await sleep(220); };
  const focusEnd = () => js(`(() => { const el = document.getElementById('editor-body'); el.focus(); const s = getSelection(); s.selectAllChildren(el); s.collapseToEnd(); })()`);
  const editorText = () => js<string>(`document.getElementById('editor-body')?.innerText ?? ''`);
  const saveState = () => js<string>(`document.getElementById('topbar-save-state')?.dataset.saveState ?? 'none'`);
  const hash = () => js<string>('location.hash');
  const projects = () => store.projects.list();
  const project = () => projects().find((p) => p.title === 'Typing Novel')!;
  const outlineTitles = () => js<string[]>(`[...document.querySelectorAll('.outline-item')].map(b => b.querySelector('span').textContent)`);
  const dbOutline = () => store.documents.outline(project().id).map((o) => o.title);
  const docByTitle = (title: string) => store.documents.outline(project().id).find((o) => o.title === title)!;
  const dbText = (title: string) => store.documents.get(docByTitle(title).id).derivedText;
  const openWriting = async () => {
    await clickText('.sections button', 'Writing Hall');
    return until(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash) && document.getElementById('editor-body')`, 15000);
  };
  const academy = async () => { await js(`document.querySelector('.academy-button').click()`); await must(`location.hash === '#/academy'`, 'the Academy route after clicking the Academy button'); };
  const waitDoc = (title: string) => must(`document.querySelector('[data-testid=\"doc-title\"]')?.textContent === ${JSON.stringify(title)} && document.getElementById('editor-body')`, 'document "' + title + '" to open in the editor', 10000);
  const selectDoc = async (title: string) => {
    await js(`(() => { const b = [...document.querySelectorAll('.outline-item')].find(x => x.querySelector('span').textContent.replace(/^\\d+\\. /, '') === ${JSON.stringify(title)}); if (!b) throw new Error('no outline item'); b.click(); })()`);
    await waitDoc(title);
  };
  const dropTrigger = () => store.db.exec('DROP TRIGGER IF EXISTS smoke_fail_rev');
  const dropLoreTrigger = () => store.db.exec('DROP TRIGGER IF EXISTS smoke_fail_lore');
  /** Same isolation rule as injectFailure: only on the validated temporary smoke data directory. */
  const injectLoreFailure = () => {
    assertSmokeDataDir(ctx.isolatedDataDir);
    if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing failure injection: the open store is not the isolated smoke data directory.');
    store.db.exec(LORE_TRIGGER);
  };
  /** Failure injection is only allowed on the validated temporary smoke data directory. */
  const injectFailure = () => {
    assertSmokeDataDir(ctx.isolatedDataDir);
    if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing failure injection: the open store is not the isolated smoke data directory.');
    store.db.exec(TRIGGER);
  };
  // The picker's own input inside an open dialog; a recovery or preferences dialog does not satisfy this.
  const PICKER_INPUT = `(() => { const i = document.querySelector('dialog[open] #new-project-title'); if (!i) return false; const r = i.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !i.disabled && !i.readOnly && getComputedStyle(i).visibility === 'visible'; })()`;
  /** Clicks the trigger, waits for the visible, enabled title input of the project picker, focuses it and checks it has focus. */
  const openPicker = async (clickCode: string, label: string) => {
    await js(clickCode);
    await must(PICKER_INPUT, 'the project picker title input (#new-project-title) to be visible and enabled after ' + label);
    await js(`document.getElementById('new-project-title').focus()`);
    if (!(await js<boolean>(`document.activeElement?.id === 'new-project-title'`))) throw new Error('#new-project-title did not take focus after ' + label);
  };
  const typeIntoPicker = async (text: string) => {
    await insert(text);
    const v = await js<string>(`document.getElementById('new-project-title').value`);
    if (v !== text) throw new Error('picker title input holds ' + JSON.stringify(v) + ', expected ' + JSON.stringify(text));
  };

  if (phase === 'm1') {
    // ---- create a project and type with real key events ----
    // Required starting state: a fresh data directory on the Academy with no dialog open. Anything else is a broken precondition, not a picker problem.
    const startState = { projects: projects().map((p) => p.title), route: await hash(), openDialogs: await js<number>(`document.querySelectorAll('dialog[open]').length`), drafts: store.journal.list().length };
    if (startState.projects.length !== 0 || startState.openDialogs !== 0 || startState.drafts !== 0 || !['', '#', '#/academy'].includes(startState.route)) {
      throw new Error('m1 needs a fresh data directory on the Academy with no dialog open, found ' + JSON.stringify(startState));
    }
    await openPicker(`[...document.querySelectorAll('.sections button')].find(b => b.textContent.trim() === 'Writing Hall').click()`, 'clicking Writing Hall');
    await typeIntoPicker('Typing Novel');
    await realClick('dialog[open] button[type="submit"]');
    check('project creation opens the manuscript', await until(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash) && document.getElementById('editor-body')`, 15000), await hash());
    check('outline lists the first chapter', (await outlineTitles()).join('|') === '1. Chapter 1', await outlineTitles());
    check('outline, editor and inspector panes are visible', await js<boolean>(`!!document.querySelector('.outline') && !!document.getElementById('editor-body') && !!document.querySelector('.inspector')`));
    await shot('manuscript-empty');

    await focusEnd();
    await typeKeys('Hello');
    await insert(' lantern world.');
    await sleep(100);
    check('typed text appears in the editor', (await editorText()).includes('Hello lantern world.'), await editorText());
    check('state is unsaved or saving right after typing', ['dirty', 'saving'].includes(await saveState()), await saveState());
    check('word count updates live', (await js<string>(`document.querySelector('[data-testid="word-count"]').textContent`)).startsWith('3 '), await js<string>(`document.querySelector('[data-testid="word-count"]').textContent`));
    const ch1 = docByTitle('Chapter 1');
    check('Saved appears within about a second of idle', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 4000), await saveState());
    check('Saved means the database holds the text', dbText('Chapter 1') === 'Hello lantern world.', dbText('Chapter 1'));
    check('save created a revision', store.documents.get(ch1.id).revision >= 2);

    // ---- formatting and undo ----
    await focusEnd();
    await key('Enter');
    await clickText('.toolbar button', 'Bulleted list');
    await insert('first item');
    await key('Enter');
    await insert('second item');
    await sleep(100);
    await clickText('.toolbar button', 'Bold');
    await insert(' bold');
    await must(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 'condition: document.getElementById(topbar-save-state)?.dataset.saveState === save', 4000);
    const json = JSON.stringify(store.documents.get(ch1.id).editorJson);
    check('bulleted list and bold are stored', json.includes('"bulletList"') && json.includes('"bold"'), JSON.stringify(store.documents.get(ch1.id).editorJson.content.map((n) => n.type + ':' + JSON.stringify(n.content ?? '').slice(0, 120))));
    check('block ids are stable and present', /"attrs":\{"id":"[0-9a-f-]{36}"/.test(json));
    await clickText('.toolbar button', 'Undo');
    await sleep(150);
    check('undo removes the last typed text', !(await editorText()).includes('bold'), await editorText());
    await clickText('.toolbar button', 'Redo');
    await must(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 'condition: document.getElementById(topbar-save-state)?.dataset.saveState === save', 4000);

    // ---- type, then change room immediately (before the debounce can fire) ----
    await focusEnd();
    await key('Enter');
    await insert('Last words before leaving.');
    await academy();
    let persisted = false;
    for (let i = 0; i < 40 && !persisted; i++) { persisted = dbText('Chapter 1').includes('Last words before leaving.'); if (!persisted) await sleep(100); }
    check('text typed just before leaving is in the database', persisted, dbText('Chapter 1'));
    check('top bar settles on Saved', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 4000), await saveState());

    // ---- Library: authored entry and read/edit routing from the same data ----
    await clickText('.sections button', 'Library');
    check('Library lists the authored work', await until(`document.querySelector('.library-item')`), await js<string>('document.body.innerText.slice(0, 200)'));
    const libText = await js<string>(`document.querySelector('.library-item').textContent`);
    check('Library entry shows title, authored label and word count from the project', libText.includes('Typing Novel') && libText.includes('Your writing') && libText.includes(`${store.library.list()[0]!.wordCount.toLocaleString()} words`), libText);
    await shot('library-authored');
    await js(`document.querySelector('.library-item [data-action="read"]').click()`);
    check('Read opens the reader route', await until(`/^#\\/library\\/read\\/[0-9a-f-]{36}$/.test(location.hash)`), await hash());
    check('reader shows the saved text', await until(`document.querySelector('.reader')?.innerText.includes('Last words before leaving.')`), await js<string>(`document.querySelector('.reader')?.innerText ?? 'none'`));
    check('reader says it reads the saved project', await js<boolean>(`document.querySelector('.reader').innerText.includes('read from the saved project')`));
    await shot('reader');
    await js(`document.querySelector('.reader [data-action="edit"]').click()`);
    check('Edit opens the same project in the Writing Hall', await until(`/^#\\/writing\\/${project().id}\\/manuscript$/.test(location.hash) && document.getElementById('editor-body')?.innerText.includes('Last words')`, 10000), await hash());

    // ---- structure: scenes, rename, reorder, delete/restore, search ----
    await clickText('.outline-actions button', 'Add scene');
    check('Add scene nests a scene in the chapter', await until(`document.querySelectorAll('.outline-list li.scene').length === 1`), await outlineTitles());
    await waitDoc('Scene 1');
    await focusEnd();
    await insert('A scene about the owl.');
    await clickText('.outline-actions button', 'Add chapter');
    check('Add chapter creates Chapter 2', await until(`document.querySelectorAll('.outline-list li.chapter').length === 2`), await outlineTitles());
    await waitDoc('Chapter 2');
    await focusEnd();
    await insert('Second chapter text.');
    await must(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 'condition: document.getElementById(topbar-save-state)?.dataset.saveState === save', 4000);
    const idsBefore = Object.fromEntries(store.documents.outline(project().id).map((o) => [o.title, o.id]));
    await clickText('.outline-tools button', 'Rename');
    await js(`document.getElementById('rename-title').select()`);
    await insert('The Second');
    await clickText('.rename button', 'Save title');
    check('rename updates the outline', await until(`[...document.querySelectorAll('.outline-item span')].some(s => s.textContent.includes('The Second'))`), await outlineTitles());
    await clickText('.outline-tools button', 'Move up');
    check('Move up reorders the chapters', await until(`document.querySelector('.outline-item span').textContent.includes('The Second')`), await outlineTitles());
    const after = store.documents.outline(project().id);
    check('database order is The Second, Chapter 1, Scene 1', after.map((o) => o.title).join('|') === 'The Second|Chapter 1|Scene 1', after.map((o) => o.title));
    check('rename and reorder keep document ids', after.every((o) => idsBefore[o.title === 'The Second' ? 'Chapter 2' : o.title] === o.id));
    check('editor still shows the renamed chapter text and saves afterwards', (await editorText()).includes('Second chapter text.'));
    await selectDoc('Scene 1');
    await must(`document.getElementById('editor-body')?.innerText.includes('owl')`, 'condition: document.getElementById(editor-body)?.innerText.includes(owl)');
    await js(`(() => { const s = document.getElementById('move-to'); const o = [...s.options].find(o => o.textContent.includes('The Second')); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    check('Move to chapter moves the scene under another chapter', await until(`(() => { const lis = [...document.querySelectorAll('.outline-list li')]; return lis[1]?.classList.contains('scene'); })()`), await outlineTitles());
    check('scene parent changed in the database', store.documents.get(docByTitle('Scene 1').id).parentId === docByTitle('The Second').id);
    await clickText('.outline-tools button', 'Delete');
    check('delete removes the scene from the outline and lists it as recently deleted', await until(`!document.querySelector('.outline-list li.scene') && document.querySelector('.deleted summary')?.textContent.includes('(1)')`), await outlineTitles());
    await js(`document.querySelector('.deleted summary').click()`);
    await clickText('.deleted button', 'Restore');
    check('restore brings the scene back with its text', await until(`document.querySelector('.outline-list li.scene') && document.getElementById('editor-body')?.innerText.includes('owl')`));
    await js(`(() => { const i = document.getElementById('ms-search'); i.focus(); })()`);
    await insert('owl');
    check('project text search finds the scene', await until(`document.querySelector('[aria-label="Search results"]')?.innerText.includes('Scene 1')`), await js<string>(`document.querySelector('[aria-label="Search results"]')?.innerText ?? 'none'`));
    await key('Escape');
    check('Escape clears the search and does not leave the Writing Hall', await until(`!document.querySelector('[aria-label="Search results"]')`) && /\/manuscript$/.test(await hash()), await hash());
    await shot('manuscript-structure');

    // ---- focus mode and full screen ----
    await js(`document.getElementById('focus-toggle').click()`);
    check('focus mode hides outline and inspector', await until(`!document.querySelector('.outline') && !document.querySelector('.inspector')`));
    check('exit control stays visible in focus mode', await js<boolean>(`document.getElementById('focus-toggle').textContent === 'Exit focus mode' && document.getElementById('focus-toggle').getBoundingClientRect().width > 0`));
    await shot('focus-mode');
    await js(`document.getElementById('editor-body').focus()`);
    await key('Escape');
    await js(`window.__keys = []; window.addEventListener('keydown', (e) => window.__keys.push(e.key + ':' + e.defaultPrevented), true)`);
    await key('Escape');
    check('Escape leaves focus mode', await until(`document.querySelector('.outline') && document.querySelector('.inspector')`), { keys: await js(`window.__keys`), active: await js(`document.activeElement?.id + '|' + document.activeElement?.tagName`), focus: await js(`document.querySelector('.ms')?.dataset.focus`) });
    await js(`document.getElementById('focus-toggle').click()`);
    await must(`!document.querySelector('.outline')`, 'condition: !document.querySelector(.outline)');
    await realClickText('.ms-bar button', 'Full screen');
    const fs = await until(`document.fullscreenElement`, 3000);
    check('Full screen enters browser fullscreen', fs, await js(`document.querySelector('.ms-error')?.textContent ?? 'no error shown'`));
    await realClickText('.ms-bar button', 'Full screen');
    await until(`!document.fullscreenElement`, 3000);
    await js(`document.getElementById('focus-toggle').click()`);
    await must(`document.querySelector('.outline')`, 'condition: document.querySelector(.outline)');
    // Pane preference that must survive restart: inspector closed.
    await clickText('.ms-bar button', 'Inspector');
    check('Inspector can be collapsed', await until(`!document.querySelector('.inspector')`));

    // ---- project switching without losing or racing a save (W08) ----
    await selectDoc('Chapter 1');
    await must(`document.getElementById('editor-body')?.innerText.includes('Last words')`, 'condition: document.getElementById(editor-body)?.innerText.includes(Last words)');
    await focusEnd();
    await insert(' SwitchMarker.');
    await openPicker(`document.querySelector('.project-chip').click()`, 'clicking the project chip');
    await typeIntoPicker('Second Book');
    const submit = await center('dialog[open] button[type="submit"]');
    await mouseClick(submit.x, submit.y);
    check('project switch lands on the new project', await until(`document.querySelector('.project-chip')?.textContent.includes('Second Book') && document.getElementById('editor-body')`, 10000));
    check('the previous project text was saved by the switch', store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('SwitchMarker.'));
    check('exactly one extra project exists', projects().length === 2, projects().map((p) => p.title));
    await js(`document.querySelector('.project-chip').click()`);
    await must(`document.querySelector('dialog[open] .picker-list button')`, 'the project picker list');
    await clickText('dialog[open] .picker-list button', 'Typing Novel · draft');
    check('switching back shows the saved text', await until(`document.querySelector('.project-chip')?.textContent.includes('Typing Novel') && document.getElementById('editor-body')?.innerText.includes('SwitchMarker.')`, 10000), await editorText());

    // ---- failed commit: no false Saved, retry works ----
    const target = docByTitle('Chapter 1');
    injectFailure();
    await focusEnd();
    await insert(' FAIL-ONE.');
    check('save failure is reported as Save failed', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'failed'`, 5000), await saveState());
    check('failed state is never labelled Saved', (await js<string>(`document.getElementById('topbar-save-state').textContent`)).startsWith('Save failed'));
    check('database does not contain the unsaved text', !store.documents.get(target.id).derivedText.includes('FAIL-ONE'));
    check('recovery journal holds the unsaved text', JSON.stringify(store.journal.read(target.id)?.editorJson ?? {}).includes('FAIL-ONE'));
    check('alert offers retry and export', await js<boolean>(`!!document.querySelector('.save-alert') && document.querySelector('.save-alert').innerText.includes('Retry save') && document.querySelector('.save-alert').innerText.includes('Export unsaved text')`));
    await shot('save-failed');
    dropTrigger();
    await clickText('.save-alert button', 'Retry save');
    check('retry after the problem is fixed saves', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 5000), await saveState());
    check('retried text is in the database and the draft is gone', store.documents.get(target.id).derivedText.includes('FAIL-ONE') && store.journal.read(target.id) === null);

    // ---- failure that survives the end of the process ----
    injectFailure();
    await focusEnd();
    await insert(' RECOVER-ME.');
    check('second failure is reported', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'failed'`, 5000), await saveState());
    dropTrigger(); // the database works again, but the app "dies" before anybody retries
    check('draft with the unsaved text is on disk', JSON.stringify(store.journal.read(target.id)?.editorJson ?? {}).includes('RECOVER-ME'));
  }

  if (phase === 'm2') {
    check('recovery dialog appears at startup', await until(`document.querySelector('dialog.recovery[open]')`, 10000));
    const txt = await js<string>(`document.querySelector('dialog.recovery')?.innerText ?? ''`);
    check('dialog shows the unsaved text and the document', txt.includes('RECOVER-ME') && txt.includes('Chapter 1'), txt.slice(0, 300));
    check('nothing was applied before the user chose', !store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('RECOVER-ME'));
    await shot('recovery-dialog');
    await js(`document.querySelector('dialog.recovery [data-action="restore"]').click()`);
    check('Restore closes the dialog', await until(`!document.querySelector('dialog.recovery[open]')`, 6000));
    check('restored text is committed to the database', store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('RECOVER-ME'));
    check('draft removed after restore', store.journal.list().length === 0);
    check('open Writing Hall restores selection and order', await openWriting());
    await must(`document.querySelector('.outline-item')`, 'condition: document.querySelector(.outline-item)');
    check('outline order survived restart', (await outlineTitles()).join('|') === '1. The Second|Scene 1|2. Chapter 1', await outlineTitles());
    check('inspector collapse survived restart', await js<boolean>(`!document.querySelector('.inspector') && !!document.querySelector('.outline')`));
    await selectDoc('Chapter 1');
    check('chapter text including recovered text is shown', await until(`document.getElementById('editor-body')?.innerText.includes('RECOVER-ME') && document.getElementById('editor-body').innerText.includes('SwitchMarker')`), await editorText());
    check('bulleted list survived restart', await js<boolean>(`!!document.querySelector('#editor-body ul li')`));
    await shot('manuscript-after-restart');
    // Plant a draft based on an old revision (1) so m3 can exercise the stale-draft path.
    store.journal.write({ documentId: docByTitle('Chapter 1').id, projectId: project().id, baseRevision: 1, title: 'Chapter 1', editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'x' }, content: [{ type: 'text', text: 'STALE-DRAFT' }] }] } });
  }

  if (phase === 'm3') {
    check('stale draft is offered (document changed since)', await until(`document.querySelector('dialog.recovery[open]')`, 8000));
    const t = await js<string>(`document.querySelector('dialog.recovery').innerText`);
    check('stale draft cannot be restored over the document', await js<boolean>(`document.querySelector('dialog.recovery [data-action="restore"]').disabled`) && t.includes('changed after'), t.slice(0, 300));
    await js(`document.querySelector('dialog.recovery [data-action="copy"]').click()`);
    check('keep as a new chapter works', await until(`!document.querySelector('dialog.recovery[open]')`, 6000) && !!docByTitleSafe(store, project().id, 'Recovered: Chapter 1'));
    check('draft removed', store.journal.list().length === 0);
    check('Writing Hall opens', await openWriting());
    await must(`document.querySelectorAll('.outline-item').length >= 4`, 'condition: document.querySelectorAll(.outline-item).length >= 4');
    check('recovered chapter appears in the outline', (await outlineTitles()).some((x) => x.includes('Recovered: Chapter 1')), await outlineTitles());

    // Closing with an unresolved failure asks; closing after a successful flush does not.
    await selectDoc('Chapter 1');
    await must(`document.getElementById('editor-body')?.innerText.includes('RECOVER-ME')`, 'condition: document.getElementById(editor-body)?.innerText.includes(RECOVER-ME)');
    injectFailure();
    await focusEnd();
    await insert(' CLOSE-ME.');
    check('failure before close is reported', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'failed'`, 5000), await saveState());
    let asked = 0;
    ctx.closeGuard.setAsk(async () => { asked++; return 'keep-editing'; });
    win.close();
    await sleep(2500);
    check('closing with a failed save asks and the window stays open', asked === 1 && !win.isDestroyed(), { asked });
    check('the unsaved text is still shown as failed', (await saveState()) === 'failed');
    dropTrigger();
    ctx.closeGuard.setAsk(async () => { asked += 100; return 'keep-editing'; });
    const closed = new Promise<boolean>((resolve) => { win.once('closed', () => resolve(true)); setTimeout(() => resolve(false), 12000); });
    win.close();
    const didClose = await closed;
    // The window is gone; the store is still open in this process.
    check('after the problem is fixed, close retries the save, asks nothing and closes', didClose && asked === 1, { didClose, asked });
    check('the text typed before closing is in the database', store.documents.get(docByTitleSafe(store, project().id, 'Chapter 1')!.id).derivedText.includes('CLOSE-ME'));
    check('no draft is left behind', store.journal.list().length === 0);
    console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify({ phase, checks }));
  }

  if (phase === 'm4') {
    await sleep(1500);
    check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
    check('Writing Hall opens', await openWriting());
    await selectDoc('Chapter 1');
    check('text saved by the close flush is shown', await until(`document.getElementById('editor-body')?.innerText.includes('CLOSE-ME')`), await editorText());
    await academy();
    await clickText('.sections button', 'Library');
    // Re-entering the Library restores the last Library context, which was the reader (A05).
    check('Library re-entry restores the reader for the authored work', await until(`/^#\\/library\\/read\\/[0-9a-f-]{36}$/.test(location.hash)`), await hash());
    await shot('reader-after-restart');
    check('reader shows all saved chapters in order', await until(`(() => { const t = document.querySelector('.reader')?.innerText ?? ''; const a = t.indexOf('The Second'), b = t.indexOf('Chapter 1'); return a >= 0 && b > a && t.includes('CLOSE-ME') && t.includes('owl'); })()`), await js<string>(`document.querySelector('.reader')?.innerText.slice(0, 300) ?? 'none'`));
  }
  if (phase === 'l1' || phase === 'l2' || phase === 'l3' || phase === 'l4') await runLoreSmoke();
  return checks;

  // ------------------------------------------------------------------------------------------------------------
  // Task 5: lore, brainstorming, links, scene notes, promotions. l1 writes through the real UI; l2 restarts and verifies.
  // ------------------------------------------------------------------------------------------------------------
  async function runLoreSmoke(): Promise<void> {
    const lproject = () => projects().find((p) => p.title === 'Lore Novel')!;
    const pid = () => lproject().id;
    const ldoc = (title: string) => store.documents.outline(pid()).find((o) => o.title === title)!;
    const loreOf = (title: string) => store.lore.list(pid()).find((e) => e.title === title);
    const noteOf = (title: string) => store.notes.list(pid()).find((n) => n.title === title);
    const rowCount = (table: string) => Number((store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    const sel = (s: string) => JSON.stringify(s);
    const topSave = () => js<string>(`document.getElementById('topbar-save-state')?.dataset.saveState ?? 'none'`);
    const waitSaved = (what: string) => must(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 'the top bar to show Saved after ' + what, 8000);
    const focusEl = async (s: string) => {
      await js(`(() => { const e = document.querySelector(${sel(s)}); if (!e) throw new Error('no element ${s}'); e.focus(); })()`);
      if (!(await js<boolean>(`document.activeElement === document.querySelector(${sel(s)})`))) throw new Error(s + ' did not take focus');
    };
    /** Selects the field's current text and replaces it with injected text insertion; verifies what the field now holds. */
    const replaceText = async (s: string, text: string) => {
      await focusEl(s);
      await js(`document.querySelector(${sel(s)}).select()`);
      await insert(text);
      const v = await js<string>(`document.querySelector(${sel(s)}).value`);
      if (v !== text) throw new Error(s + ' holds ' + JSON.stringify(v) + ', expected ' + JSON.stringify(text));
    };
    const appendText = async (s: string, text: string) => {
      await focusEl(s);
      await js(`(() => { const e = document.querySelector(${sel(s)}); e.setSelectionRange(e.value.length, e.value.length); })()`);
      await insert(text);
    };
    const choose = (s: string, value: string) =>
      js(`(() => { const e = document.querySelector(${sel(s)}); if (!e) throw new Error('no select ${s}'); if (![...e.options].some(o => o.value === ${sel(value)})) throw new Error('no option ' + ${sel(value)} + ' in ${s}'); e.value = ${sel(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const fieldValue = (s: string) => js<string>(`document.querySelector(${sel(s)})?.value ?? '(none)'`);
    const goTab = async (name: 'manuscript' | 'lore' | 'brainstorm') => {
      await uiClick(`#tab-${name}`);
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/${name}$/.test(location.hash) && document.querySelector('[role="tabpanel"]')`, `the ${name} tab to open`, 8000);
      const view = name === 'manuscript' ? '#editor-body, .ms .empty' : name === 'lore' ? '[data-testid="lore-view"]' : '[data-testid="brainstorm-view"]';
      await must(`document.querySelector(${sel(view)})`, `the ${name} view to render`, 8000);
    };
    /** Scrolls the target into view, then clicks it with an injected Electron mouse event (coordinates must be inside the viewport). */
    const uiClick = async (s: string) => {
      await js(`document.querySelector(${sel(s)}).scrollIntoView({ block: 'center' })`);
      await sleep(80);
      await realClick(s);
    };
    const uiClickText = async (s: string, text: string) => {
      await js(`[...document.querySelectorAll(${sel(s)})].find(x => x.textContent.trim() === ${sel(text)}).scrollIntoView({ block: 'center' })`);
      await sleep(80);
      await realClickText(s, text);
    };
    const loreTitles = () => js<string[]>(`[...document.querySelectorAll('.lore-item strong')].map(e => e.textContent)`);
    const hasLoreTrigger = () => !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='smoke_fail_lore'").get();
    const startState = async () => ({
      projects: projects().map((p) => p.title), route: await hash(), openDialogs: await js<number>(`document.querySelectorAll('dialog[open]').length`),
      drafts: store.journal.list().length, lore: rowCount('lore_entries'), notes: rowCount('brainstorm_notes'), links: rowCount('entity_links'),
      promotions: rowCount('promotions'), sceneNotes: rowCount('scene_notes'), trigger: hasLoreTrigger()
    });

    if (phase === 'l1') {
      // Required starting state: a fresh isolated data directory on the Academy, no dialog, no lore of any kind.
      const s0 = await startState();
      if (s0.projects.length !== 0 || s0.openDialogs !== 0 || s0.drafts !== 0 || s0.lore + s0.notes + s0.links + s0.promotions + s0.sceneNotes !== 0 || s0.trigger || !['', '#', '#/academy'].includes(s0.route)) {
        throw new Error('l1 needs a fresh data directory on the Academy with no dialog and no lore records, found ' + JSON.stringify(s0));
      }
      assertSmokeDataDir(ctx.isolatedDataDir);

      // ---- project and a scene to link to ----
      await openPicker(`[...document.querySelectorAll('.sections button')].find(b => b.textContent.trim() === 'Writing Hall').click()`, 'clicking Writing Hall');
      await typeIntoPicker('Lore Novel');
      await uiClick('dialog[open] button[type="submit"]');
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash) && document.getElementById('editor-body')`, 'the manuscript to open after creating the project', 15000);
      await clickText('.outline-actions button', 'Add scene');
      await waitDoc('Scene 1');
      await focusEnd();
      await insert('Mira climbs the tower.');
      await waitSaved('typing the scene');
      check('the project has Chapter 1 and Scene 1', store.documents.outline(pid()).map((o) => o.title).join('|') === 'Chapter 1|Scene 1', store.documents.outline(pid()).map((o) => o.title));

      // ---- internal tabs ----
      await goTab('lore');
      check('Lore tab is selected and owns the tab panel', await js<boolean>(`document.getElementById('tab-lore').getAttribute('aria-selected') === 'true' && document.getElementById('tab-manuscript').getAttribute('aria-selected') === 'false' && document.getElementById('workspace-panel').getAttribute('aria-labelledby') === 'tab-lore'`));
      check('empty lore shows an empty state, not an error', await js<boolean>(`document.querySelector('[data-testid="lore-view"]').innerText.includes('No lore yet') && document.querySelector('[data-testid="lore-count"]').textContent.startsWith('0 ')`));
      await shot('lore-empty');

      // ---- create typed entries and edit every field ----
      await choose('#lore-new-type', 'character');
      await focusEl('#lore-new-title');
      await insert('Mira Vale');
      await uiClick('.lore-new button[type="submit"]');
      await must(`document.querySelector('.lore-item[aria-current="true"] strong')?.textContent === 'Mira Vale' && document.getElementById('lore-title')?.value === 'Mira Vale'`, 'the new entry Mira Vale to be listed, selected and open in the editor', 8000);
      check('new entry is stored with its type', loreOf('Mira Vale')?.type === 'character', loreOf('Mira Vale'));
      check('the new entry\'s title field takes focus', await js<boolean>(`document.activeElement?.id === 'lore-title'`), await js<string>(`document.activeElement?.id ?? ''`));
      await replaceText('#lore-aliases', 'The Owl Keeper, Mira');
      await replaceText('#lore-tags', 'protagonist, keeper');
      await focusEl('#lore-body');
      await typeKeys('Keeper of the lantern tower.');
      check('editing shows an unsaved or saving state first', ['dirty', 'saving'].includes(await js<string>(`document.querySelector('.lore-save-state').dataset.saveState`)), await js<string>(`document.querySelector('.lore-save-state').dataset.saveState`));
      await waitSaved('editing Mira Vale');
      const mira = loreOf('Mira Vale')!;
      check('Saved means the database holds aliases, tags and body', JSON.stringify([mira.aliases, mira.tags, mira.body]) === JSON.stringify([['The Owl Keeper', 'Mira'], ['protagonist', 'keeper'], 'Keeper of the lantern tower.']), mira);
      check('every save raised the revision', mira.revision >= 2, mira.revision);

      await choose('#lore-new-type', 'place');
      await focusEl('#lore-new-title');
      await insert('Lantern Tower');
      await uiClick('.lore-new button[type="submit"]');
      await must(`document.getElementById('lore-title')?.value === 'Lantern Tower'`, 'the second entry to open', 8000);
      await replaceText('#lore-tags', 'setting');
      await focusEl('#lore-body');
      await insert('Where the owl sleeps.');
      await waitSaved('editing Lantern Tower');
      check('second entry has type place and its body', loreOf('Lantern Tower')?.type === 'place' && loreOf('Lantern Tower')?.body === 'Where the owl sleeps.', loreOf('Lantern Tower'));
      await shot('lore-two-entries');

      // ---- search and filters ----
      await focusEl('#lore-search');
      await insert('owl keeper');
      check('search finds the entry by alias', await until(`(() => { const t = [...document.querySelectorAll('.lore-item strong')].map(e => e.textContent); return t.length === 1 && t[0] === 'Mira Vale'; })()`, 6000), await loreTitles());
      await key('Escape');
      check('Escape clears the search and shows both entries again', await until(`document.querySelectorAll('.lore-item').length === 2 && document.getElementById('lore-search').value === ''`, 6000), await loreTitles());
      await focusEl('#lore-search');
      await insert('owl');
      check('search matches alias and body text', await until(`document.querySelectorAll('.lore-item').length === 2`, 6000), await loreTitles());
      await js(`document.getElementById('lore-search').select()`);
      await insert('zzzz-no-match');
      check('a search with no match says so and keeps data', await until(`document.querySelector('[data-testid="lore-count"]').textContent.startsWith('0 ') && document.querySelector('[data-testid="lore-view"]').innerText.includes('No entries match')`, 6000) && loreOf('Mira Vale') !== undefined);
      await uiClickText('.lore-filters button', 'Clear filters');
      check('Clear filters restores the list', await until(`document.querySelectorAll('.lore-item').length === 2`, 6000), await loreTitles());
      await choose('#lore-type-filter', 'place');
      check('type filter shows only places', await until(`(() => { const t = [...document.querySelectorAll('.lore-item strong')].map(e => e.textContent); return t.length === 1 && t[0] === 'Lantern Tower'; })()`, 6000), await loreTitles());
      await choose('#lore-type-filter', '');
      await choose('#lore-tag-filter', 'keeper');
      check('tag filter shows only entries with that tag', await until(`(() => { const t = [...document.querySelectorAll('.lore-item strong')].map(e => e.textContent); return t.length === 1 && t[0] === 'Mira Vale'; })()`, 6000), await loreTitles());
      await uiClickText('.lore-filters button', 'Clear filters');
      await must(`document.querySelectorAll('.lore-item').length === 2`, 'both entries after clearing the tag filter');

      // ---- links: lore <-> lore, lore <-> scene (evidence), backlinks ----
      const miraId = mira.id, towerId = loreOf('Lantern Tower')!.id, sceneId = ldoc('Scene 1').id;
      await uiClick(`.lore-item[data-lore-id="${miraId}"]`);
      await must(`document.getElementById('lore-title')?.value === 'Mira Vale' && document.querySelector('#link-target-lore')`, 'Mira Vale and its link panel to open', 8000);
      await choose('#link-target-lore', 'lore:' + towerId);
      await replaceText('#link-target-lore-label', 'lives in');
      await uiClick('.link-add-button');
      check('adding a lore link lists it', await until(`document.querySelectorAll('.lore-detail .link-item').length === 1 && document.querySelector('.lore-detail .link-item').textContent.includes('Lantern Tower') && document.querySelector('.lore-detail .link-item').textContent.includes('lives in')`, 6000));
      await choose('#link-target-lore', 'document:' + sceneId);
      await uiClick('.link-add-button');
      check('linking to a scene lists it under evidence', await until(`(() => { const h = [...document.querySelectorAll('.links-panel h4')].map(x => x.textContent); return h.includes('Appears in (evidence)') && document.querySelectorAll('.lore-detail .link-item').length === 2; })()`, 6000));
      check('the database holds exactly two link rows, one per pair', rowCount('entity_links') === 2, rowCount('entity_links'));
      check('linked items cannot be linked twice from the picker', await js<boolean>(`![...document.querySelectorAll('#link-target-lore option')].some(o => o.value === ${sel('lore:' + towerId)} || o.value === ${sel('document:' + sceneId)})`));
      await uiClick(`.lore-item[data-lore-id="${towerId}"]`);
      check('the other entry shows the backlink to Mira Vale', await until(`document.getElementById('lore-title')?.value === 'Lantern Tower' && document.querySelectorAll('.lore-detail .link-item').length === 1 && document.querySelector('.lore-detail .link-item').textContent.includes('Mira Vale')`, 6000));
      await shot('lore-links');

      // ---- manuscript inspector: scene note and linked entities ----
      await goTab('manuscript');
      await selectDoc('Scene 1');
      check('the inspector lists the linked entity for the scene', await until(`document.querySelector('.inspector .link-item')?.textContent.includes('Mira Vale')`, 6000), await js<string>(`document.querySelector('.inspector')?.innerText.slice(0, 300) ?? 'none'`));
      await focusEl('#scene-note-body');
      await typeKeys('Mira first appears here.');
      await waitSaved('the scene note');
      check('the scene note is stored for that scene', store.sceneNotes.get(ldoc('Scene 1').id).body === 'Mira first appears here.', store.sceneNotes.get(ldoc('Scene 1').id));
      await selectDoc('Chapter 1');
      check('another document has its own, empty scene note', await until(`document.getElementById('scene-note-body')?.value === ''`, 6000), { value: await fieldValue('#scene-note-body'), doc: await js<string>(`document.querySelector('[data-testid=\"doc-title\"]')?.textContent ?? ''`), textareas: await js<number>(`document.querySelectorAll('#scene-note-body').length`), label: await js<string>(`document.querySelector('label[for=\"scene-note-body\"]')?.textContent ?? ''`) });
      await selectDoc('Scene 1');
      check('switching back shows the scene note again', await until(`document.getElementById('scene-note-body')?.value === 'Mira first appears here.'`, 6000), await fieldValue('#scene-note-body'));
      await shot('inspector-scene-note');
      await uiClickText('.inspector .link-open', 'Mira Vale');
      check('opening the linked entity from the inspector lands on it in the Lore tab', await until(`/\\/lore$/.test(location.hash) && document.getElementById('lore-title')?.value === 'Mira Vale'`, 8000), { hash: await hash(), title: await fieldValue('#lore-title') });

      // ---- navigation without content loss: leave a tab with the edit still pending ----
      await appendText('#lore-body', ' EDIT-BEFORE-TAB.');
      const pendingState = await topSave();
      check('the edit is still pending when the tab is left', ['dirty', 'saving'].includes(pendingState), pendingState);
      await goTab('brainstorm');
      let landed = false;
      for (let i = 0; i < 50 && !landed; i++) { landed = loreOf('Mira Vale')!.body.includes('EDIT-BEFORE-TAB.'); if (!landed) await sleep(100); }
      check('the pending lore edit was saved after leaving the tab', landed, loreOf('Mira Vale')!.body);
      await goTab('lore');
      check('coming back shows the edit', await until(`document.getElementById('lore-body')?.value.includes('EDIT-BEFORE-TAB.')`, 6000), await fieldValue('#lore-body'));
      await waitSaved('returning to lore');

      // ---- brainstorming notes ----
      await goTab('brainstorm');
      check('empty brainstorming shows an empty state', await js<boolean>(`document.querySelector('[data-testid="brainstorm-view"]').innerText.includes('No notes yet')`));
      await focusEl('#note-new-title');
      await insert('The owl lies');
      await uiClick('.lore-new button[type="submit"]');
      await must(`document.getElementById('note-title')?.value === 'The owl lies'`, 'the new note to open', 8000);
      await replaceText('#note-tags', 'twist, act-two');
      await focusEl('#note-body');
      await insert('Mira learns the owl lied.');
      await key('Enter');
      await key('Enter');
      await insert('The lantern was never lit.');
      await waitSaved('editing the note');
      const note0 = noteOf('The owl lies')!;
      check('the note is stored with tags and a two paragraph body', JSON.stringify([note0.tags, note0.body]) === JSON.stringify([['twist', 'act-two'], 'Mira learns the owl lied.\n\nThe lantern was never lit.']), note0);
      await focusEl('#note-new-title');
      await insert('Names to reuse');
      await uiClick('.lore-new button[type="submit"]');
      await must(`document.getElementById('note-title')?.value === 'Names to reuse'`, 'the second note to open', 8000);
      await focusEl('#note-search');
      await insert('lantern');
      check('note search finds text in the body', await until(`(() => { const t = [...document.querySelectorAll('.note-item strong')].map(e => e.textContent); return t.length === 1 && t[0] === 'The owl lies'; })()`, 6000));
      await key('Escape');
      await must(`document.querySelectorAll('.note-item').length === 2`, 'both notes after clearing the note search');
      await uiClick(`.note-item[data-note-id="${note0.id}"]`);
      await must(`document.getElementById('note-title')?.value === 'The owl lies' && document.getElementById('promote-lore')`, 'the first note and its promote panel', 8000);
      await shot('brainstorm-note');

      // ---- explicit promotion to lore: provenance, source kept, no duplicate ----
      const before = { lore: rowCount('lore_entries'), docs: rowCount('documents'), promotions: rowCount('promotions') };
      check('nothing was promoted automatically', before.promotions === 0 && loreOf('The owl lies') === undefined, before);
      await choose('#promote-lore-type', 'concept');
      await uiClick('#promote-lore');
      await must(`document.querySelector('.promote-status')?.textContent.includes('Created lore entry')`, 'the lore promotion to report success', 8000);
      const promoted = loreOf('The owl lies');
      check('the lore entry has the note content and the chosen type', promoted?.type === 'concept' && promoted.body === note0.body && JSON.stringify(promoted.tags) === JSON.stringify(['twist', 'act-two']), promoted);
      check('the source note is still there, unchanged', JSON.stringify(store.notes.get(note0.id)) === JSON.stringify(note0));
      check('provenance row records note and revision', store.promotions.forNote(note0.id).length === 1 && store.promotions.forNote(note0.id)[0]!.noteRevision === note0.revision, store.promotions.forNote(note0.id));
      check('the earlier promotions list shows the new entry', await until(`document.querySelectorAll('.promotions li[data-target-kind="lore"]').length === 1`, 6000));
      await uiClick('#promote-lore');
      await must(`document.querySelector('.promote-status')?.dataset.created === 'false'`, 'the repeated lore promotion to be reported as already done', 8000);
      check('repeating the promotion says so and creates nothing', (await js<string>(`document.querySelector('.promote-status').textContent`)).includes('already promoted') && rowCount('lore_entries') === before.lore + 1 && rowCount('promotions') === before.promotions + 1, { lore: rowCount('lore_entries'), promotions: rowCount('promotions') });

      // ---- explicit promotion to a scene ----
      await choose('#promote-chapter', ldoc('Chapter 1').id);
      await uiClick('#promote-scene');
      await must(`document.querySelector('.promote-status')?.textContent.includes('Created scene')`, 'the scene promotion to report success', 8000);
      const newScene = ldoc('The owl lies');
      check('a scene exists in the chosen chapter with the note text', !!newScene && newScene.kind === 'scene' && newScene.parentId === ldoc('Chapter 1').id && store.documents.get(newScene.id).derivedText === 'Mira learns the owl lied.\nThe lantern was never lit.', newScene);
      check('promoting to a scene added one document and one provenance row', rowCount('documents') === before.docs + 1 && rowCount('promotions') === before.promotions + 2, { docs: rowCount('documents'), promotions: rowCount('promotions') });
      await uiClick('#promote-scene');
      await must(`document.querySelector('.promote-status')?.dataset.created === 'false'`, 'the repeated scene promotion to be reported as already done', 8000);
      check('repeating the scene promotion creates nothing', rowCount('documents') === before.docs + 1 && rowCount('promotions') === before.promotions + 2 && (await js<string>(`document.querySelector('.promote-status').textContent`)).includes('already promoted'));
      check('the note survived both promotions', store.notes.list(pid()).length === 2 && JSON.stringify(store.notes.get(note0.id)) === JSON.stringify(note0));

      // ---- provenance is visible and resolvable from the new records ----
      await goTab('lore');
      await uiClick(`.lore-item[data-lore-id="${promoted!.id}"]`);
      check('the promoted lore entry shows where it came from', await until(`document.querySelector('.provenance')?.innerText.includes('Promoted from note') && document.querySelector('.provenance .link-open')?.textContent.includes('The owl lies')`, 8000), await js<string>(`document.querySelector('.provenance')?.innerText ?? 'no provenance panel'`));
      await uiClick('.provenance .link-open');
      check('the provenance link opens the source note', await until(`/\\/brainstorm$/.test(location.hash) && document.getElementById('note-title')?.value === 'The owl lies'`, 8000), { hash: await hash(), title: await fieldValue('#note-title') });
      await goTab('manuscript');
      await selectDoc('The owl lies');
      check('the promoted scene shows its provenance in the inspector', await until(`document.querySelector('.inspector .provenance')?.innerText.includes('Promoted from note')`, 6000));

      // ---- note edit then straight to the Academy (flush on navigation) ----
      await goTab('brainstorm');
      await uiClick(`.note-item[data-note-id="${note0.id}"]`);
      await must(`document.getElementById('note-title')?.value === 'The owl lies'`, 'the first note to reopen');
      await appendText('#note-body', ' ACADEMY-LEAVE.');
      await academy();
      let leftSaved = false;
      for (let i = 0; i < 50 && !leftSaved; i++) { leftSaved = store.notes.get(note0.id).body.includes('ACADEMY-LEAVE.'); if (!leftSaved) await sleep(100); }
      check('a note edit followed at once by the Academy is saved', leftSaved, store.notes.get(note0.id).body);
      check('the top bar settles on Saved', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 6000), await topSave());
      check('the promotion kept the old note revision as provenance (the note changed after promoting)', store.promotions.forNote(note0.id)[0]!.noteRevision === note0.revision && store.notes.get(note0.id).revision > note0.revision);
      await clickText('.sections button', 'Writing Hall');
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/brainstorm$/.test(location.hash) && document.getElementById('note-body')`, 'Writing Hall to reopen on the brainstorm tab', 10000);
      check('re-entering the Writing Hall restores the tab and the note', (await fieldValue('#note-body')).includes('ACADEMY-LEAVE.'), await fieldValue('#note-body'));

      // ---- failed save: no false Saved, text kept across navigation, close asks, retry works ----
      await goTab('lore');
      await uiClick(`.lore-item[data-lore-id="${miraId}"]`);
      await must(`document.getElementById('lore-title')?.value === 'Mira Vale'`, 'Mira Vale to reopen');
      injectLoreFailure();
      await appendText('#lore-body', ' FAIL-ONE.');
      check('a failed lore save is reported as Save failed', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'failed' && document.querySelector('.lore-save-state')?.dataset.saveState === 'failed'`, 6000), { top: await topSave() });
      check('the failed state is never labelled Saved', (await js<string>(`document.getElementById('topbar-save-state').textContent`)).startsWith('Save failed'));
      check('the database does not contain the unsaved text', !loreOf('Mira Vale')!.body.includes('FAIL-ONE'));
      check('the alert offers retry and export', await js<boolean>(`!!document.querySelector('.lore-detail .save-alert') && document.querySelector('.lore-detail .save-alert').innerText.includes('Retry save') && document.querySelector('.lore-detail .save-alert').innerText.includes('Export unsaved text')`));
      await shot('lore-save-failed');
      await goTab('brainstorm');
      await goTab('lore');
      check('after leaving and returning the unsaved text is still shown and still failed', await until(`document.getElementById('lore-body')?.value.includes('FAIL-ONE.') && document.getElementById('topbar-save-state')?.dataset.saveState === 'failed'`, 8000), { body: await fieldValue('#lore-body'), top: await topSave() });
      let asked = 0;
      ctx.closeGuard.setAsk(async () => { asked++; return 'keep-editing'; });
      win.close();
      await sleep(2500);
      check('closing the window with an unsaved lore edit asks and the window stays open', asked === 1 && !win.isDestroyed(), { asked });
      check('the database still lacks the text after the close attempt', !loreOf('Mira Vale')!.body.includes('FAIL-ONE'));
      dropLoreTrigger();
      await uiClickText('.lore-detail .save-alert button', 'Retry save');
      check('retry after the problem is fixed saves', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 6000), await topSave());
      check('the retried text is in the database', loreOf('Mira Vale')!.body.endsWith('EDIT-BEFORE-TAB. FAIL-ONE.'), loreOf('Mira Vale')!.body);
      check('no failure trigger is left behind', !hasLoreTrigger());
    }

    if (phase === 'l2') {
      // Required starting state: the data written by l1, nothing pending, no dialog.
      const s0 = await startState();
      if (s0.projects.join('|') !== 'Lore Novel' || s0.openDialogs !== 0 || s0.drafts !== 0 || s0.lore !== 3 || s0.notes !== 2 || s0.links !== 2 || s0.promotions !== 2 || s0.sceneNotes !== 1 || s0.trigger) {
        throw new Error('l2 needs the data written by l1, found ' + JSON.stringify(s0));
      }
      check('no recovery dialog appears after a normal end of the previous run', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
      await clickText('.sections button', 'Writing Hall');
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/(manuscript|lore|brainstorm)$/.test(location.hash)`, 'the Writing Hall to open on a remembered tab', 15000);
      check('Writing Hall re-entry restores the tab used last (Lore)', /\/lore$/.test(await hash()), await hash());
      await must(`document.querySelector('[data-testid="lore-view"]') && document.getElementById('lore-title')`, 'the lore view to render with a selected entry', 10000);
      check('all three entries survived the restart, sorted by title', (await loreTitles()).join('|') === 'Lantern Tower|Mira Vale|The owl lies', await loreTitles());
      check('the selected entry survived the restart with every field', await until(`document.getElementById('lore-title')?.value === 'Mira Vale' && document.getElementById('lore-aliases')?.value === 'The Owl Keeper, Mira' && document.getElementById('lore-tags')?.value === 'protagonist, keeper' && document.getElementById('lore-body')?.value === 'Keeper of the lantern tower. EDIT-BEFORE-TAB. FAIL-ONE.'`, 8000), { title: await fieldValue('#lore-title'), body: await fieldValue('#lore-body') });
      check('its links survived: the tower and the scene', await until(`(() => { const t = [...document.querySelectorAll('.lore-detail .link-item')].map(e => e.textContent); return t.length === 2 && t.some(x => x.includes('Lantern Tower') && x.includes('lives in')) && t.some(x => x.includes('Scene 1')); })()`, 8000), await js<string[]>(`[...document.querySelectorAll('.lore-detail .link-item')].map(e => e.textContent)`));
      await uiClick(`.lore-item[data-lore-id="${loreOf('The owl lies')!.id}"]`);
      check('provenance of the promoted entry survived the restart', await until(`document.getElementById('lore-title')?.value === 'The owl lies' && document.querySelector('.provenance')?.innerText.includes('Promoted from note')`, 8000));
      await shot('lore-after-restart');

      // ---- keyboard operation of the internal tabs ----
      await focusEl('#tab-lore');
      await key('Right');
      check('ArrowRight moves to Brainstorming and focuses its tab', await until(`/\\/brainstorm$/.test(location.hash) && document.activeElement?.id === 'tab-brainstorm' && document.querySelector('[data-testid="brainstorm-view"]')`, 8000), { hash: await hash(), active: await js<string>(`document.activeElement?.id ?? ''`) });
      check('both notes and the promotion list survived the restart', await until(`document.querySelectorAll('.note-item').length === 2 && document.querySelectorAll('.promotions li').length === 2`, 8000), await js<string>(`document.querySelector('[data-testid="brainstorm-view"]')?.innerText.slice(0, 200) ?? 'none'`));
      await uiClick(`.note-item[data-note-id="${noteOf('The owl lies')!.id}"]`);
      await must(`document.getElementById('note-title')?.value === 'The owl lies' && document.getElementById('promote-lore')`, 'the promoted note to open');
      const before = { lore: rowCount('lore_entries'), docs: rowCount('documents'), promotions: rowCount('promotions') };
      await uiClick('#promote-lore');
      await must(`document.querySelector('.promote-status')?.dataset.created === 'false'`, 'the post-restart lore promotion to be reported as already done', 8000);
      await uiClick('#promote-scene');
      await must(`document.querySelector('.promote-status')?.textContent.includes('already promoted to a scene')`, 'the post-restart scene promotion to be reported as already done', 8000);
      check('promoting again after a restart still creates nothing', rowCount('lore_entries') === before.lore && rowCount('documents') === before.docs && rowCount('promotions') === before.promotions, { before, lore: rowCount('lore_entries'), docs: rowCount('documents'), promotions: rowCount('promotions') });
      check('the note body kept its last edit', (await fieldValue('#note-body')).endsWith('ACADEMY-LEAVE.'), await fieldValue('#note-body'));
      await focusEl('#tab-brainstorm');
      await key('Left');
      await key('Left');
      check('ArrowLeft twice returns to the Manuscript tab', await until(`/\\/manuscript$/.test(location.hash) && document.activeElement?.id === 'tab-manuscript'`, 8000), { hash: await hash(), active: await js<string>(`document.activeElement?.id ?? ''`) });
      await must(`document.getElementById('editor-body')`, 'the manuscript editor', 10000);
      await selectDoc('Scene 1');
      check('the scene note survived the restart', await until(`document.getElementById('scene-note-body')?.value === 'Mira first appears here.'`, 8000), await fieldValue('#scene-note-body'));
      check('the inspector still lists the linked entity', await until(`document.querySelector('.inspector .link-item')?.textContent.includes('Mira Vale')`, 8000));
      await shot('manuscript-inspector-after-restart');
      await academy();
      check('the Academy return control works from the Writing Hall', (await hash()) === '#/academy');
    }

    // ---- Task 5/6 durability follow-up: failed saves of lore, notes and scene notes survive a process end (l3) and are offered back (l4) ----
    const failTriggers: Record<string, string> = {
      smoke_fail_lore: LORE_TRIGGER,
      smoke_fail_note: "CREATE TRIGGER smoke_fail_note BEFORE UPDATE ON brainstorm_notes BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END",
      smoke_fail_scene_note: "CREATE TRIGGER smoke_fail_scene_note BEFORE UPDATE ON scene_notes BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END"
    };
    const guardIsolated = () => {
      assertSmokeDataDir(ctx.isolatedDataDir);
      if (resolve(store.dataDir).toLowerCase() !== resolve(ctx.isolatedDataDir).toLowerCase()) throw new Error('Refusing failure injection: the open store is not the isolated smoke data directory.');
    };
    const triggerNames = () => (store.db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'smoke_fail_%'").all() as { name: string }[]).map((r) => r.name).sort();
    const draftFiles = () => store.recordJournal.list();
    const draftOf = (kind: 'lore' | 'note' | 'sceneNote', id: string) => store.recordJournal.read(kind, id);

    if (phase === 'l3') {
      const s0 = await startState();
      if (s0.projects.join('|') !== 'Lore Novel' || s0.openDialogs !== 0 || s0.trigger || triggerNames().length !== 0 || draftFiles().drafts.length !== 0 || draftFiles().corrupt.length !== 0 || s0.lore !== 3 || s0.notes !== 2) {
        throw new Error('l3 needs the data written by l1 and l2 with no recovery files, found ' + JSON.stringify({ ...s0, triggers: triggerNames(), files: draftFiles() }));
      }
      guardIsolated();
      const failedState = (cls: string) => must(`document.querySelector(${sel(cls)})?.dataset.saveState === 'failed'`, 'the save state ' + cls + ' to show failed', 8000);
      const miraId = loreOf('Mira Vale')!.id, towerId = loreOf('Lantern Tower')!.id;
      const namesId = noteOf('Names to reuse')!.id, owlNoteId = noteOf('The owl lies')!.id;
      const scene1Id = ldoc('Scene 1').id;
      const towerBefore = store.lore.get(towerId), namesBefore = store.notes.get(namesId), owlBefore = store.notes.get(owlNoteId), miraBefore = store.lore.get(miraId);
      const sceneNoteBefore = store.sceneNotes.get(scene1Id);

      await clickText('.sections button', 'Writing Hall');
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/(manuscript|lore|brainstorm)$/.test(location.hash)`, 'the Writing Hall to open', 15000);
      await goTab('lore');

      // 1) A record that changed behind the open editor: the save is refused (conflict) and the text must still be kept.
      await uiClick(`.lore-item[data-lore-id="${towerId}"]`);
      await must(`document.getElementById('lore-title')?.value === 'Lantern Tower'`, 'Lantern Tower to open');
      store.lore.update(towerId, towerBefore.revision, { body: towerBefore.body + ' (changed elsewhere)' });
      await appendText('#lore-body', ' L3-CONFLICT.');
      await failedState('.lore-save-state');
      check('a conflicting save is reported as failed with the recovery-file wording', await js<boolean>(`document.querySelector('.lore-detail .save-alert')?.innerText.includes('recovery file') ?? false`), await js<string>(`document.querySelector('.lore-detail .save-alert')?.innerText ?? 'no alert'`));
      const towerDraft = draftOf('lore', towerId);
      check('the conflicting edit is in a recovery file with its base revision, project and every field', !!towerDraft && towerDraft.baseRevision === towerBefore.revision && towerDraft.projectId === pid() && towerDraft.kind === 'lore'
        && (towerDraft.fields as { body: string; tags: string[]; type: string; title: string }).body.endsWith('L3-CONFLICT.') && (towerDraft.fields as { tags: string[] }).tags.join() === 'setting' && (towerDraft.fields as { type: string }).type === 'place' && (towerDraft.fields as { title: string }).title === 'Lantern Tower', towerDraft);
      check('the stored entry holds the other change, not the draft', store.lore.get(towerId).body.endsWith('(changed elsewhere)'), store.lore.get(towerId).body);

      // 2) A disk-full style failure of a lore save.
      await uiClick(`.lore-item[data-lore-id="${miraId}"]`);
      await must(`document.getElementById('lore-title')?.value === 'Mira Vale'`, 'Mira Vale to open');
      store.db.exec(failTriggers.smoke_fail_lore!);
      await replaceText('#lore-aliases', 'The Owl Keeper, Mira, L3-ALIAS');
      await appendText('#lore-body', ' L3-LORE.');
      await failedState('.lore-save-state');
      const miraDraft = draftOf('lore', miraId);
      check('the lore edit is in a recovery file with all editable fields and the base revision', !!miraDraft && miraDraft.baseRevision === miraBefore.revision
        && JSON.stringify((miraDraft.fields as { aliases: string[] }).aliases) === JSON.stringify(['The Owl Keeper', 'Mira', 'L3-ALIAS']) && (miraDraft.fields as { body: string }).body.endsWith('L3-LORE.')
        && (miraDraft.fields as { type: string }).type === 'character' && JSON.stringify((miraDraft.fields as { tags: string[] }).tags) === JSON.stringify(['protagonist', 'keeper']), miraDraft);
      check('the database does not hold the unsaved lore text', !store.lore.get(miraId).body.includes('L3-LORE') && store.lore.get(miraId).revision === miraBefore.revision);
      await shot('lore-failed-with-recovery-file');

      // 3) A note deleted behind the open editor, then a second note with a failing save.
      await goTab('brainstorm');
      await uiClick(`.note-item[data-note-id="${namesId}"]`);
      await must(`document.getElementById('note-title')?.value === 'Names to reuse'`, 'Names to reuse to open');
      store.notes.softDelete(namesId); // deleted behind the open editor (the note trigger is not installed yet)
      await appendText('#note-body', ' L3-DELETED.');
      await failedState('.note-save-state');
      check('the edit of a deleted note is kept in a recovery file', !!draftOf('note', namesId) && (draftOf('note', namesId)!.fields as { body: string }).body.endsWith('L3-DELETED.'), draftOf('note', namesId));
      await uiClick(`.note-item[data-note-id="${owlNoteId}"]`);
      await must(`document.getElementById('note-title')?.value === 'The owl lies'`, 'The owl lies to open');
      store.db.exec(failTriggers.smoke_fail_note!);
      await appendText('#note-body', ' L3-DISCARD.');
      await failedState('.note-save-state');
      check('the note edit is in a recovery file with title, body and tags', (() => { const d = draftOf('note', owlNoteId); const f = d?.fields as { title: string; body: string; tags: string[] } | undefined; return !!d && d.baseRevision === owlBefore.revision && f?.title === 'The owl lies' && !!f.body.endsWith('L3-DISCARD.') && f.tags.join() === 'twist,act-two'; })(), draftOf('note', owlNoteId));

      // 4) A scene note.
      await goTab('manuscript');
      await selectDoc('Scene 1');
      await must(`document.getElementById('scene-note-body')?.value === ${JSON.stringify(sceneNoteBefore.body)}`, 'the scene note to load');
      store.db.exec(failTriggers.smoke_fail_scene_note!);
      await appendText('#scene-note-body', ' L3-SCENE.');
      await failedState('.scene-note-state');
      const sceneDraft = draftOf('sceneNote', scene1Id);
      check('the scene note edit is in a recovery file with its revision', !!sceneDraft && sceneDraft.baseRevision === sceneNoteBefore.revision && (sceneDraft.fields as { body: string }).body === sceneNoteBefore.body + ' L3-SCENE.', sceneDraft);

      // 5) A recovery file that is damaged. It must be reported, not trusted and not deleted.
      writeFileSync(join(store.dataDir, 'recovery', 'records', 'note-99999999-9999-4999-8999-999999999999.json'), '{"version":1,"kind":"note","truncated');
      const files = draftFiles();
      check('exactly five recovery drafts exist, one damaged file is reported, and the three injected failures are still installed', files.drafts.length === 5 && files.corrupt.length === 1 && triggerNames().length === 3, { drafts: files.drafts.map((d) => d.kind + ':' + d.recordId), corrupt: files.corrupt, triggers: triggerNames() });
      check('the top bar shows failed (never Saved) at the end of l3', (await topSave()) === 'failed', await topSave());
      check('stored values are all still the pre-edit values (nothing slipped through)', store.lore.get(miraId).body === miraBefore.body && store.notes.get(owlNoteId).body === owlBefore.body && store.sceneNotes.get(scene1Id).body === sceneNoteBefore.body && store.notes.get(namesId, { includeDeleted: true }).body === namesBefore.body);
      await shot('failed-saves-before-restart');
      // The process now ends with these edits unsaved in the window, as in a crash or "Close anyway".
    }

    if (phase === 'l4') {
      guardIsolated();
      const miraId = loreOf('Mira Vale')!.id, towerId = loreOf('Lantern Tower')!.id;
      const namesId = store.notes.listDeleted(pid()).find((n) => n.title === 'Names to reuse')?.id ?? '';
      const owlNoteId = noteOf('The owl lies')!.id;
      const scene1Id = ldoc('Scene 1').id;
      const s0 = await startState();
      if (s0.projects.join('|') !== 'Lore Novel' || triggerNames().length !== 3 || draftFiles().drafts.length !== 5 || !namesId) {
        throw new Error('l4 needs the state left by l3, found ' + JSON.stringify({ ...s0, triggers: triggerNames(), files: draftFiles(), namesId }));
      }
      check('the failed saves survived the process end as recovery files', draftFiles().drafts.length === 5 && draftFiles().corrupt.length === 1);
      for (const n of Object.keys(failTriggers)) store.db.exec(`DROP TRIGGER IF EXISTS ${n}`); // the "disk problem" is gone after the restart

      await must(`document.querySelector('dialog.record-recovery[open]')`, 'the lore and notes recovery dialog to open at startup', 15000);
      const dlg = 'dialog.record-recovery';
      const row = (kind: string, id: string) => `${dlg} li[data-record-kind="${kind}"][data-record-id="${id}"]`;
      const states = await js<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll('${dlg} li[data-record-id]')].map(li => [li.dataset.recordKind + ':' + li.dataset.recordId, li.dataset.state]))`);
      check('the dialog offers all five drafts with the right state for each', Object.keys(states).length === 5 && states['lore:' + towerId] === 'conflict' && states['lore:' + miraId] === 'pending'
        && states['note:' + namesId] === 'deleted' && states['note:' + owlNoteId] === 'pending' && states['sceneNote:' + scene1Id] === 'pending', states);
      check('the damaged file is reported with a reason and still on disk', await js<boolean>(`document.querySelector('${dlg} [data-corrupt-file="note-99999999-9999-4999-8999-999999999999.json"]')?.innerText.length > 20`) && existsSync(join(store.dataDir, 'recovery', 'records', 'note-99999999-9999-4999-8999-999999999999.json')));
      check('the manuscript recovery dialog is not shown (nothing for it)', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
      check('nothing was applied before the user chose', !store.lore.get(miraId).body.includes('L3-LORE') && !store.lore.get(towerId).body.includes('L3-CONFLICT') && store.notes.listDeleted(pid()).length === 1 && !store.sceneNotes.get(scene1Id).body.includes('L3-SCENE'));
      check('a conflicting draft offers no direct apply and shows the stored text', await js<boolean>(`!document.querySelector('${row('lore', towerId)} [data-action="apply"]') && !!document.querySelector('${row('lore', towerId)} [data-action="overwrite"]') && document.querySelector('${row('lore', towerId)}').innerText.includes('changed elsewhere')`));
      await shot('record-recovery-dialog');

      // pending lore: apply
      await uiClick(`${row('lore', miraId)} [data-action="apply"]`);
      await must(`!document.querySelector('${row('lore', miraId)}')`, 'the applied lore draft to leave the list', 8000);
      const mira = store.lore.get(miraId);
      check('Apply commits every edited field as a new revision', mira.body.endsWith('L3-LORE.') && mira.aliases.join() === 'The Owl Keeper,Mira,L3-ALIAS' && mira.revision >= 3, mira);
      check('the applied draft file is gone', draftOf('lore', miraId) === null);

      // pending scene note: apply
      await uiClick(`${row('sceneNote', scene1Id)} [data-action="apply"]`);
      await must(`!document.querySelector('${row('sceneNote', scene1Id)}')`, 'the applied scene note draft to leave the list', 8000);
      check('the scene note was applied and its file removed', store.sceneNotes.get(scene1Id).body.endsWith('L3-SCENE.') && draftOf('sceneNote', scene1Id) === null, store.sceneNotes.get(scene1Id));

      // conflict: keep the stored text, save the draft as a new entry
      const towerStored = store.lore.get(towerId);
      await uiClick(`${row('lore', towerId)} [data-action="save-new"]`);
      await must(`!document.querySelector('${row('lore', towerId)}')`, 'the conflicting draft to leave the list', 8000);
      const recovered = store.lore.list(pid()).find((e) => e.title === 'Recovered: Lantern Tower');
      check('Save as new keeps the draft text in a new entry and leaves the stored record untouched', !!recovered && recovered.body.endsWith('L3-CONFLICT.') && recovered.id !== towerId && JSON.stringify(store.lore.get(towerId)) === JSON.stringify(towerStored), recovered);
      check('the conflict draft file is gone', draftOf('lore', towerId) === null);

      // deleted note: restore and apply
      check('the deleted note is still deleted before the choice', store.notes.listDeleted(pid()).some((n) => n.id === namesId));
      await uiClick(`${row('note', namesId)} [data-action="restore-apply"]`);
      await must(`!document.querySelector('${row('note', namesId)}')`, 'the deleted-note draft to leave the list', 8000);
      check('Restore and apply brought the note back with the draft text', store.notes.get(namesId).body.endsWith('L3-DELETED.') && store.notes.listDeleted(pid()).length === 0, store.notes.get(namesId).body);

      // pending note: discard needs a confirmation, then leaves the record untouched
      const owlBefore = store.notes.get(owlNoteId);
      await uiClick(`${row('note', owlNoteId)} [data-action="discard"]`);
      await must(`document.querySelector('${row('note', owlNoteId)} [data-action="confirm-discard"]')`, 'the discard confirmation');
      check('Discard asks first and has not removed anything yet', draftOf('note', owlNoteId) !== null);
      await uiClick(`${row('note', owlNoteId)} [data-action="confirm-discard"]`);
      await must(`!document.querySelector('${row('note', owlNoteId)}')`, 'the discarded draft to leave the list', 8000);
      check('after confirming, the draft is gone and the note is unchanged', draftOf('note', owlNoteId) === null && JSON.stringify(store.notes.get(owlNoteId)) === JSON.stringify(owlBefore) && !owlBefore.body.includes('L3-DISCARD'));

      // damaged file: remove explicitly
      await uiClick(`${dlg} [data-action="remove-corrupt"]`);
      await must(`!document.querySelector('dialog.record-recovery[open]')`, 'the dialog to close once every item is handled', 8000);
      check('removing the damaged file deleted only that file', draftFiles().corrupt.length === 0 && draftFiles().drafts.length === 0 && !existsSync(join(store.dataDir, 'recovery', 'records', 'note-99999999-9999-4999-8999-999999999999.json')));

      // the UI shows the recovered data
      await clickText('.sections button', 'Writing Hall');
      await must(`/^#\\/writing\\/[0-9a-f-]{36}\\/(manuscript|lore|brainstorm)$/.test(location.hash)`, 'the Writing Hall to open', 15000);
      await goTab('lore');
      await uiClick(`.lore-item[data-lore-id="${miraId}"]`);
      check('the lore editor shows the recovered text', await until(`document.getElementById('lore-body')?.value.endsWith('L3-LORE.') && document.getElementById('lore-aliases')?.value.includes('L3-ALIAS')`, 8000), await fieldValue('#lore-body'));
      check('the new recovered entry is listed', (await loreTitles()).includes('Recovered: Lantern Tower'), await loreTitles());
      check('no failure triggers are left behind', triggerNames().length === 0);
      await shot('after-recovery');
    }
  }
}

function docByTitleSafe(store: SmokeContext['store'], projectId: string, title: string) {
  return store.documents.outline(projectId).find((o) => o.title === title);
}