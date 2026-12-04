// Manuscript (m1..m9) and lore/brainstorming (l1..l2) smoke phases. Real renderer, real IPC, real SQLite. Input is
// injected through Electron (webContents.sendInputEvent for keys and the mouse, webContents.insertText for text):
// synthetic input delivered to the renderer by Electron, not real OS-level keyboard or mouse input.
// Each phase is a separate Electron process; phases of one group share one temporary data directory.
import { BrowserWindow, app } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { countWords, extractText, mentionNode, orderManuscript } from '@nocturne/domain';
import { EpubService, convertDocx } from '@nocturne/documents';
import type { SmokeContext } from './smoke-ui';
import { assertSmokeDataDir } from './smoke-guard';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';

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
  /** Disclosures are real UI: open their summaries before interacting with a field or action inside them. */
  const revealTarget = async (selector: string, text?: string) => {
    for (let i = 0; i < 8; i++) {
      const summary = await js<{ x: number; y: number } | null>(`(() => {
        const candidates = [...document.querySelectorAll(${JSON.stringify(selector)})];
        const target = ${text === undefined ? 'candidates[0]' : `candidates.find(e => e.textContent.trim() === ${JSON.stringify(text)} || e.getAttribute('aria-label') === ${JSON.stringify(text)})`};
        const closed = []; for (let p = target?.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS' && !p.open) closed.push(p);
        const control = closed.at(-1)?.querySelector('summary'); if (!control) return null;
        control.scrollIntoView({ block: 'center' }); const r = control.getBoundingClientRect(); return { x:r.x+r.width/2,y:r.y+r.height/2 };
      })()`);
      if (!summary) return;
      await mouseClick(summary.x, summary.y);
    }
    throw new Error('Could not reveal ' + selector);
  };
  const center = async (sel: string) => { await revealTarget(sel); return js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); };
  const realClick = async (sel: string) => { const c = await center(sel); await mouseClick(c.x, c.y); };
  const clickText = (sel: string, text: string) =>
    js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}); if (!b) throw new Error('no ' + ${JSON.stringify(text)}); b.click(); })()`);
  const realClickText = async (sel: string, text: string) => {
    await revealTarget(sel, text);
    const c = await js<{ x: number; y: number }>(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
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
    await navigateSmoke(win, 'writing');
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
  const openPicker = async (clickCode: string | (() => Promise<void>), label: string) => {
    if (typeof clickCode === 'string') await js(clickCode); else await clickCode();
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
    if (startState.projects.length !== 0 || startState.openDialogs !== 0 || startState.drafts !== 0 || !['', '#', '#/academy', '#/library'].includes(startState.route)) {
      throw new Error('m1 needs a fresh data directory on the Academy with no dialog open, found ' + JSON.stringify(startState));
    }
    await openPicker(() => navigateSmoke(win, 'writing'), 'clicking Captain’s Quarters');
    await typeIntoPicker('Typing Novel');
    await realClick('dialog[open] button[type="submit"]');
    check('project creation opens the manuscript', await until(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash) && document.getElementById('editor-body')`, 15000), await hash());
    check('outline lists the first chapter', (await outlineTitles()).join('|') === '1. Chapter 1', await outlineTitles());
    check('compact workspace shows outline and editor with document details closed', await js<boolean>(`!!document.querySelector('.outline') && !!document.getElementById('editor-body') && !document.querySelector('.inspector') && document.querySelector('.ms-bar [data-action="inspector"]')?.getAttribute('aria-expanded') === 'false'`));
    await shot('manuscript-empty');
    // Document details is optional in the compact workspace. Open it explicitly before the focus/persistence checks below.
    await clickText('.ms-bar button', 'Document details');
    check('Document details opens the optional inspector', await until(`document.querySelector('#manuscript-inspector') && document.querySelector('.ms-bar [data-action="inspector"]')?.getAttribute('aria-expanded') === 'true'`));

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
    check('the save indicator is not showing unsaved or failed (the hub has no top bar, so it may be absent)', await until(`(() => { const e = document.getElementById('topbar-save-state'); return !e || e.dataset.saveState === 'saved'; })()`, 4000), await saveState());

    // ---- Library: authored entry and read/edit routing from the same data ----
    await navigateSmoke(win, 'library');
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
    await clickText('.ms-bar button', 'Document details');
    check('Inspector can be collapsed', await until(`!document.querySelector('.inspector')`));

    // ---- project switching without losing or racing a save (W08) ----
    await selectDoc('Chapter 1');
    await must(`document.getElementById('editor-body')?.innerText.includes('Last words')`, 'condition: document.getElementById(editor-body)?.innerText.includes(Last words)');
    await focusEnd();
    await insert(' SwitchMarker.');
    await openPicker(() => realClick('.captain-project-picker'), 'clicking Manage in the project selector');
    await typeIntoPicker('Second Book');
    const submit = await center('dialog[open] button[type="submit"]');
    await mouseClick(submit.x, submit.y);
    check('project switch lands on the new project', await until(`document.getElementById('captain-project-choice')?.selectedOptions[0]?.textContent.includes('Second Book') && document.getElementById('editor-body')`, 10000));
    check('the previous project text was saved by the switch', store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('SwitchMarker.'));
    check('exactly one extra project exists', projects().length === 2, projects().map((p) => p.title));
    await realClick('.captain-project-picker');
    await must(`document.querySelector('dialog[open] .picker-list button')`, 'the project picker list');
    await realClick(`dialog[open] .picker-list [data-project-id="${project().id}"] .picker-open-project`);
    check('switching back shows the saved text', await until(`document.getElementById('captain-project-choice')?.selectedOptions[0]?.textContent.includes('Typing Novel') && document.getElementById('editor-body')?.innerText.includes('SwitchMarker.')`, 10000), await editorText());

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
    check('document details stays collapsed after restart', await js<boolean>(`!document.querySelector('.inspector') && !!document.querySelector('.outline') && document.querySelector('.ms-bar [data-action="inspector"]')?.getAttribute('aria-expanded') === 'false'`));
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
    // m3 prints its own result (its window is already closed); like every phase it reports whether it ran packaged.
    console.log('NOCTURNE_SMOKE_RESULT ' + JSON.stringify({ phase, packaged: app.isPackaged, checks }));
  }

  if (phase === 'm4') {
    await sleep(1500);
    check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
    check('Writing Hall opens', await openWriting());
    await selectDoc('Chapter 1');
    check('text saved by the close flush is shown', await until(`document.getElementById('editor-body')?.innerText.includes('CLOSE-ME')`), await editorText());
    await academy();
    await navigateSmoke(win, 'library');
    // Re-entering the Library restores the last Library context, which was the reader (A05).
    check('Library re-entry restores the reader for the authored work', await until(`/^#\\/library\\/read\\/[0-9a-f-]{36}$/.test(location.hash)`), await hash());
    await shot('reader-after-restart');
    check('reader shows all saved chapters in order', await until(`(() => { const t = document.querySelector('.reader')?.innerText ?? ''; const a = t.indexOf('The Second'), b = t.indexOf('Chapter 1'); return a >= 0 && b > a && t.includes('CLOSE-ME') && t.includes('owl'); })()`), await js<string>(`document.querySelector('.reader')?.innerText.slice(0, 300) ?? 'none'`));

    // ---- NF-08: acts through the real UI. The project has no acts yet, so it must look and behave as before. ----
    await academy();
    check('Writing Hall opens again for the acts steps', await openWriting());
    await must(`document.querySelector('[data-action="add-act"]')`, 'the Add act button');
    check('a project without acts shows no act group and no "Move to act" menu', await js<boolean>(`!document.querySelector('.act-group') && !document.querySelector('[data-action="move-to-act"]')`));
    check('the outline is unchanged without acts', (await outlineTitles()).join('|') === '1. The Second|Scene 1|2. Chapter 1|3. Recovered: Chapter 1', await outlineTitles());
    await selectDoc('Chapter 1');
    const revBefore = store.documents.get(docByTitle('Chapter 1').id).revision;
    // The Add act button is reached and activated with the keyboard (focus, then Enter).
    await js(`document.querySelector('[data-action="add-act"]').focus()`);
    await key('Enter');
    check('Add act (Enter on the focused button) creates an act and opens its tools', await until(`document.querySelector('[data-testid="act-tools"]') && document.querySelectorAll('.act-group').length === 1`, 8000));
    check('the act is stored at the end of the one top-level order (slot 4 after three chapters)', store.acts.list(project().id).map((a) => `${a.title}@${a.position}`).join('|') === 'Act 1@4', store.acts.list(project().id));
    await realClick('[data-action="rename-act"]');
    await must(`document.getElementById('rename-title')`, 'the act rename field');
    await js(`document.getElementById('rename-title').select()`);
    await insert('First Act');
    await key('Enter');
    check('renaming the act with the keyboard saves it', await until(`document.querySelector('[data-act-heading]')?.textContent.includes('First Act')`, 8000) && store.acts.list(project().id)[0]?.title === 'First Act', store.acts.list(project().id));
    const act = store.acts.list(project().id)[0]!;
    await selectDoc('Chapter 1');
    check('a chapter shows the "Move to act…" menu once an act exists', await js<boolean>(`!!document.getElementById('move-to-act')`));
    // The menu is a native select: choose the act by value and fire the change event (synthetic input; a native popup cannot be driven).
    await js(`(() => { const s = document.getElementById('move-to-act'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(act.id)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    check('the chapter moved into the act in the database, id and revision unchanged', await until(`document.querySelector('.act-group[data-act-id="${act.id}"] [data-doc-id]')`, 8000)
      && store.documents.outline(project().id).find((o) => o.title === 'Chapter 1')?.actId === act.id && store.documents.get(docByTitle('Chapter 1').id).revision === revBefore);
    check('the move is announced in a status region', (await js<string>(`document.querySelector('[data-testid="outline-notice"]')?.textContent ?? ''`)).includes('Moved “Chapter 1” to act “First Act”'));
    check('the outline lists the chapters in no act and the act with its chapter in one order', (await outlineTitles()).join('|') === '1. The Second|Scene 1|2. Recovered: Chapter 1|First Act|3. Chapter 1', await outlineTitles());
    // NF-08 ordering amendment: a chapter in no act can sit after an act (an interlude). Move it there with the keyboard (focus + Enter).
    await selectDoc('Recovered: Chapter 1');
    check('a chapter in no act offers move up/down within the one top-level order (the act is a neighbour)', await js<boolean>(`!!document.querySelector('[data-action="move-top-down"]') && !!document.querySelector('[data-action="move-top-up"]')`));
    await js(`document.querySelector('[data-action="move-top-down"]').focus()`);
    await key('Enter');
    check('Move down puts the chapter in no act after the act (interlude), in the outline and the database', await until(`document.querySelector('[data-testid="outline-notice"]')?.textContent.includes('after act “First Act”')`, 8000)
      && (await outlineTitles()).join('|') === '1. The Second|Scene 1|First Act|2. Chapter 1|3. Recovered: Chapter 1'
      && store.documents.outline(project().id).map((o) => o.title).join('|') === 'The Second|Scene 1|Chapter 1|Recovered: Chapter 1', await outlineTitles());
    check('the act kept its slot order in the database (top level: The Second, First Act, Recovered)', (() => {
      const rows = store.db.prepare(`SELECT 'act' AS t, title AS title, position AS slot FROM acts WHERE project_id = ? AND deleted_at IS NULL UNION ALL SELECT 'chapter', title, CAST(order_key AS INTEGER) FROM documents WHERE project_id = ? AND parent_id IS NULL AND act_id IS NULL AND deleted_at IS NULL ORDER BY slot`).all(project().id, project().id) as { t: string; title: string; slot: number }[];
      return rows.map((r) => `${r.slot}:${r.title}`).join('|') === '1:The Second|2:First Act|3:Recovered: Chapter 1';
    })());
    await selectDoc('Chapter 1');
    // Autosave still works in a chapter that sits inside an act.
    await waitDoc('Chapter 1');
    await focusEnd();
    await insert(' ACT-OK.');
    check('typing in a chapter inside an act still autosaves', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000) && store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('ACT-OK'), await saveState());
    await shot('outline-with-act');
  }

  if (phase === 'm5') {
    // Restart after m4: the act, its chapter and the text typed inside it must all be there.
    await sleep(1500);
    check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
    check('Writing Hall opens', await openWriting());
    await must(`document.querySelector('.act-group')`, 'the act group after the restart');
    const pid = project().id;
    const act = store.acts.list(pid)[0]!;
    check('the act and its chapter survived the restart (database)', store.acts.list(pid).length === 1 && act.title === 'First Act' && store.documents.outline(pid).find((o) => o.title === 'Chapter 1')?.actId === act.id && store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('ACT-OK'));
    check('the act and its chapter are shown as a group', await js<boolean>(`(() => { const g = document.querySelector('.act-group'); return !!g && g.querySelector('[data-act-heading]').textContent.includes('First Act') && [...g.querySelectorAll('.outline-item[data-doc-id]')].some(b => b.textContent.includes('Chapter 1')); })()`));
    await shot('outline-with-acts');

    // Export with an act: DOCX and EPUB are reopened independently of the exporter.
    assertSmokeDataDir(ctx.isolatedDataDir);
    const outDir = join(dirname(resolve(ctx.isolatedDataDir)), 'm5-export');
    mkdirSync(outDir, { recursive: true });
    ctx.exportPicker.pick = async (format) => join(outDir, `acts.${format}`);
    await realClick('[data-action="export-docx"]');
    check('DOCX export with an act succeeds and the report counts the act', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /1 act,/.test(document.querySelector('[data-testid="export-report"]')?.textContent ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
    check('the export report says how acts were written', (await js<string>(`document.querySelector('[data-testid="export-report"]')?.innerText ?? ''`)).includes('1 act is written as heading 1, chapter titles inside an act as heading 2'));
    const conv = await convertDocx(join(outDir, 'acts.docx'));
    const at = (t: string) => conv.toc.findIndex((e) => e.title === t);
    check('the DOCX has the act as heading 1 above its chapter as heading 2, and the chapters in no act as heading 1 before and AFTER the act (the interlude)',
      at('First Act') >= 0 && conv.toc[at('First Act')]!.level === 1 && conv.toc[at('Chapter 1')]!.level === 2 && conv.toc[at('The Second')]!.level === 1 && conv.toc[at('Recovered: Chapter 1')]!.level === 1
      && at('The Second') < at('First Act') && at('First Act') < at('Chapter 1') && at('Chapter 1') < at('Recovered: Chapter 1'), conv.toc.map((e) => `${e.level}:${e.title}`));
    await realClick('[data-action="export-epub"]');
    check('EPUB export with an act succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /acts\\.epub/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
    const epub = new EpubService().openBook(join(outDir, 'acts.epub'), { itemId: 'x', sourceId: 'm5', sourceRevision: 1, title: '', author: '' });
    const ei = epub.toc.findIndex((e) => e.title === 'First Act');
    check('the EPUB contents nest the chapter inside its act', ei >= 0 && epub.toc[ei]!.level === 0 && epub.toc[ei + 1]?.title === 'Chapter 1' && epub.toc[ei + 1]?.level === 1
      && epub.toc[ei + 2]?.title === 'Recovered: Chapter 1' && epub.toc[ei + 2]?.level === 0, epub.toc.map((e) => `${e.level}:${e.title}`));

    // Delete the act with the keyboard-reachable button: the chapter is kept; restore brings the act back with it.
    await realClick('[data-act-heading]');
    await must(`document.querySelector('[data-testid="act-tools"]')`, 'the act tools');
    await js(`document.querySelector('[data-action="delete-act"]').focus()`);
    await key('Enter');
    check('deleting the act keeps its chapter, now in no act', await until(`!document.querySelector('.act-group')`, 8000) && store.documents.outline(pid).find((o) => o.title === 'Chapter 1')?.actId === null && store.acts.list(pid).length === 0 && store.acts.listDeleted(pid).length === 1);
    check('the notice says the chapter was kept', (await js<string>(`document.querySelector('[data-testid="outline-notice"]')?.textContent ?? ''`)).includes('chapter was kept'));
    check('the chapter text is intact', store.documents.get(docByTitle('Chapter 1').id).derivedText.includes('ACT-OK'));
    await js(`document.querySelector('details.deleted').open = true`);
    await realClick('[data-action="restore-act"]');
    check('restoring the act puts it and its chapter back', await until(`document.querySelectorAll('.act-group').length === 1`, 8000) && store.acts.list(pid)[0]?.id === act.id && store.documents.outline(pid).find((o) => o.title === 'Chapter 1')?.actId === act.id);
    check('after restore the act sits before its former chapter and the interlude after it', (await outlineTitles()).join('|') === '1. The Second|Scene 1|First Act|2. Chapter 1|3. Recovered: Chapter 1', await outlineTitles());
    await shot('outline-act-restored');

    // A book shaped Prologue, Act, Interlude, Act, Epilogue, made with the real commands and shown by the real UI (a screenshot to review).
    const mkChapter = (title: string, actId: string | null = null) => store.documents.create({ projectId: pid, kind: 'chapter', parentId: null, actId, title, editorJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${title} text.` }] }] } });
    const prologue = mkChapter('Prologue');
    store.documents.move(prologue.id, null, 0);
    const second = store.acts.create(pid, 'Second Act');
    mkChapter('Final Chapter', second.id);
    mkChapter('Epilogue');
    await academy();
    check('Writing Hall opens for the Prologue/Act/Interlude/Act/Epilogue outline', await openWriting());
    await must(`document.querySelectorAll('.act-group').length === 2`, 'two act groups');
    check('the outline reads Prologue, Act, Interlude, Act, Epilogue', (await outlineTitles()).join('|') === '1. Prologue|2. The Second|Scene 1|First Act|3. Chapter 1|4. Recovered: Chapter 1|Second Act|5. Final Chapter|6. Epilogue', await outlineTitles());
    await shot('outline-prologue-act-interlude-act-epilogue');
  }
  if (phase === 'm6') await runDragSmoke();
  if (phase === 'm7') await runDragRestartSmoke();
  if (phase === 'm8' || phase === 'm9') await runMentionSmoke();
  if (phase === 'm10' || phase === 'm11') await runSelectionSmoke();
  if (phase === 'l1' || phase === 'l2' || phase === 'l3' || phase === 'l4') await runLoreSmoke();
  return checks;

  // ------------------------------------------------------------------------------------------------------------
  // Refinement task 9 (NF-08): drag and keyboard reorder of the outline through the real UI. Pointer input is injected Electron mouse events
  // (webContents.sendInputEvent), delivered to the renderer as pointer events; it is not a real mouse or touchpad.
  // m6 continues the m5 data (Prologue / Act / Interlude / Act / Epilogue); m7 restarts and exports.
  // ------------------------------------------------------------------------------------------------------------
  /** The whole manuscript as one list: acts as "[Title]", scenes indented. Read from the database through the one ordering function. */
  function manuscriptNow(pid: string): string[] {
    return orderManuscript(store.documents.outline(pid), store.acts.list(pid)).map((e) => (e.type === 'act' ? `[${e.act.title}]` : e.doc.kind === 'scene' ? `  ${e.doc.title}` : e.doc.title));
  }

  async function runDragSmoke(): Promise<void> {
    await sleep(1500);
    check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
    const pid = project().id;
    const idOf = (title: string): string => store.documents.outline(pid).find((o) => o.title === title)?.id ?? store.acts.list(pid).find((a) => a.title === title)?.id ?? (() => { throw new Error('no item titled ' + title); })();
    const row = (title: string) => `[data-drop-id="${idOf(title)}"]`;
    const same = (name: string, got: string[], want: string[]) => check(name, JSON.stringify(got) === JSON.stringify(want), got);
    store.documents.create({ projectId: pid, kind: 'chapter', parentId: null, actId: null, title: 'Extra Chapter', editorJson: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Extra Chapter text.' }] }] } });
    same('start: the m5 book plus an Extra Chapter at the end', manuscriptNow(pid), ['Prologue', 'The Second', '  Scene 1', '[First Act]', 'Chapter 1', 'Recovered: Chapter 1', '[Second Act]', 'Final Chapter', 'Epilogue', 'Extra Chapter']);
    check('Writing Hall opens', await openWriting());
    await must(`document.querySelectorAll('.act-group').length === 2`, 'the outline with two acts');
    const reduced = await js<boolean>(`(() => { const l = document.querySelector('.outline-list li'); const s = getComputedStyle(l); const b = getComputedStyle(l.querySelector('button')); return s.transitionDuration.split(',').every(x => parseFloat(x) === 0) && s.animationName === 'none' && b.animationName === 'none' && b.transitionDuration.split(',').every(x => parseFloat(x) === 0); })()`);
    check('outline rows have no transition or animation (the list reflows in one step, so reduced motion needs nothing more)', reduced);
    check('every outline row can take part in a drag (marked and described) and the help text exists', await js<boolean>(`[...document.querySelectorAll('.outline-item')].every(b => b.dataset.dropId && b.getAttribute('aria-describedby') === 'outline-dnd-help') && !!document.getElementById('outline-dnd-help')`));

    // ---- injected pointer input ----
    type Pt = { x: number; y: number };
    /** Scrolls the outline so both rows are visible away from its edges (the outline scrolls itself near an edge while dragging). */
    const reveal = async (from: string, to: string) => {
      const fits = await js<boolean>(`(() => { const nav = document.querySelector('nav.outline'); const q = (s) => document.querySelector(s).getBoundingClientRect(); const m = 44; const n0 = nav.getBoundingClientRect(); const A = q(${JSON.stringify(from)}), B = q(${JSON.stringify(to)}); const top = Math.min(A.top, B.top), bottom = Math.max(A.bottom, B.bottom); if (top < n0.top + m) nav.scrollTop -= n0.top + m - top; else if (bottom > n0.bottom - m) nav.scrollTop += bottom - (n0.bottom - m); const n = nav.getBoundingClientRect(); return [q(${JSON.stringify(from)}), q(${JSON.stringify(to)})].every((r) => r.top >= n.top + m - 2 && r.bottom <= n.bottom - m + 2); })()`);
      if (!fits) throw new Error('The rows ' + from + ' and ' + to + ' cannot both be shown inside the outline pane.');
      await sleep(60);
    };
    const point = (sel: string, f: number): Promise<Pt> =>
      js<Pt>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 90), y: r.y + r.height * ${f} }; })()`);
    const move = (p: Pt) => wc.sendInputEvent({ type: 'mouseMove', x: Math.round(p.x), y: Math.round(p.y), modifiers: ['leftbuttondown'] });
    /** Presses on `from`, moves in steps over `to` (at height fraction f of the target row), runs `hold` while the button is still down, then releases. */
    const dragRow = async (from: string, to: string, f: number, hold?: () => Promise<void>): Promise<void> => {
      await ensureWindowFocus(win);
      await reveal(from, to);
      const a = await point(from, 0.5);
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(a.x), y: Math.round(a.y) });
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(a.x), y: Math.round(a.y), button: 'left', clickCount: 1 });
      const b = await point(to, f);
      for (let i = 1; i <= 5; i++) { move({ x: a.x + ((b.x - a.x) * i) / 5, y: a.y + ((b.y - a.y) * i) / 5 }); await sleep(25); }
      await sleep(90);
      if (hold) await hold();
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(b.x), y: Math.round(b.y), button: 'left', clickCount: 1 });
      await sleep(450);
    };
    const indicators = () => js<{ drop: string; id: string }[]>(`[...document.querySelectorAll('[data-drop]')].map(l => ({ drop: l.dataset.drop, id: l.querySelector(':scope > [data-drop-id]')?.dataset.dropId ?? '' }))`);
    const ghost = () => js<{ text: string; valid: string } | null>(`(() => { const g = document.querySelector('[data-testid="drag-ghost"]'); return g ? { text: g.innerText.replace(/\\s+/g, ' '), valid: g.dataset.valid } : null; })()`);
    const notice = () => js<string>(`document.querySelector('[data-testid="outline-notice"]')?.textContent ?? ''`);
    const live = () => js<string>(`document.querySelector('[data-testid="outline-live"]')?.textContent ?? ''`);
    const outlineIdle = () => until(`!document.querySelector('[data-drop]') && !document.querySelector('[data-testid="drag-ghost"]')`, 4000);

    // a) Reorder an act: it moves with its chapter.
    await dragRow(row('Second Act'), row('First Act'), 0.1, async () => {
      const ind = await indicators();
      const g = await ghost();
      check('mid-drag: a gold "before" indicator sits on the target act and the ghost names the place', ind.length === 1 && ind[0]!.drop === 'before' && ind[0]!.id === idOf('First Act') && /Second Act/.test(g?.text ?? '') && /after The Second, slot 3 of 7/.test(g?.text ?? ''), [ind, g]);
      await shot('drag-act-before-indicator');
    });
    same('a) dragging Second Act before First Act moved the act with its chapter (database order)', manuscriptNow(pid), ['Prologue', 'The Second', '  Scene 1', '[Second Act]', 'Final Chapter', '[First Act]', 'Chapter 1', 'Recovered: Chapter 1', 'Epilogue', 'Extra Chapter']);
    check('a) the outline shows it, the indicator is gone and the result is announced with its place', await outlineIdle() && (await outlineTitles()).join('|') === '1. Prologue|2. The Second|Scene 1|Second Act|3. Final Chapter|First Act|4. Chapter 1|5. Recovered: Chapter 1|6. Epilogue|7. Extra Chapter' && /Moved\. Second Act, after The Second, slot 3 of 7/.test(await notice()), [await outlineTitles(), await notice()]);
    check('a) focus is on the moved item', await js<boolean>(`document.activeElement?.dataset.dropId === ${JSON.stringify(idOf('Second Act'))}`), await js<string>(`document.activeElement?.outerHTML.slice(0, 120) ?? ''`));
    check('a) the drag did not select an act or open its tools', await js<boolean>(`!document.querySelector('[data-testid="act-tools"]')`));

    // b) An interlude chapter between the acts.
    await dragRow(row('Recovered: Chapter 1'), row('First Act'), 0.1);
    same('b) the chapter in no act now sits between the acts', manuscriptNow(pid), ['Prologue', 'The Second', '  Scene 1', '[Second Act]', 'Final Chapter', 'Recovered: Chapter 1', '[First Act]', 'Chapter 1', 'Epilogue', 'Extra Chapter']);
    check('b) it is still in no act', store.documents.outline(pid).find((o) => o.title === 'Recovered: Chapter 1')?.actId === null);

    // c) A chapter into an act (middle of the act heading).
    await dragRow(row('Extra Chapter'), row('First Act'), 0.5, async () => {
      const ind = await indicators();
      check('mid-drag: an "into" indicator is on the act', ind.length === 1 && ind[0]!.drop === 'into' && ind[0]!.id === idOf('First Act'), ind);
    });
    same('c) Extra Chapter went into First Act at the end', manuscriptNow(pid), ['Prologue', 'The Second', '  Scene 1', '[Second Act]', 'Final Chapter', 'Recovered: Chapter 1', '[First Act]', 'Chapter 1', 'Extra Chapter', 'Epilogue']);
    check('c) its act is set', store.documents.outline(pid).find((o) => o.title === 'Extra Chapter')?.actId === idOf('First Act'));

    // d) A scene into another chapter, which sits in an act.
    await dragRow(row('Scene 1'), row('Chapter 1'), 0.5, async () => {
      const ind = await indicators();
      check('mid-drag: the chapter is highlighted "into" for the scene', ind.length === 1 && ind[0]!.drop === 'into' && ind[0]!.id === idOf('Chapter 1'), ind);
    });
    same('d) Scene 1 moved from The Second into Chapter 1', manuscriptNow(pid), ['Prologue', 'The Second', '[Second Act]', 'Final Chapter', 'Recovered: Chapter 1', '[First Act]', 'Chapter 1', '  Scene 1', 'Extra Chapter', 'Epilogue']);
    check('d) the scene kept its id and now belongs to Chapter 1', store.documents.outline(pid).find((o) => o.title === 'Scene 1')?.parentId === idOf('Chapter 1'));
    const afterD = manuscriptNow(pid);

    // e) Invalid targets are refused visibly and change nothing.
    await dragRow(row('First Act'), row('Second Act'), 0.5, async () => {
      const ind = await indicators();
      const g = await ghost();
      check('mid-drag: dropping an act into an act shows a refused (red) indicator and says why', ind.length === 1 && ind[0]!.drop === 'invalid' && g?.valid === 'false' && /An act cannot go inside another act/.test(g.text), [ind, g]);
      await shot('drag-invalid-act-into-act');
    });
    check('e) the refusal is explained in the status line and nothing moved', /Not moved: An act cannot go inside another act/.test(await notice()) && JSON.stringify(manuscriptNow(pid)) === JSON.stringify(afterD), [await notice(), manuscriptNow(pid)]);
    await dragRow(row('Scene 1'), row('Epilogue'), 0.08, async () => {
      const g = await ghost();
      check('mid-drag: a scene over the top edge of a top-level chapter is refused', (await indicators())[0]?.drop === 'invalid' && /stay inside a chapter/.test(g?.text ?? ''), [await indicators(), g]);
    });
    check('e) a scene at the top level was not created', JSON.stringify(manuscriptNow(pid)) === JSON.stringify(afterD) && /Not moved: A scene must stay inside a chapter/.test(await notice()), await notice());

    // f) Escape during a pointer drag cancels with no change, and the release afterwards neither moves nor selects anything.
    const selectedBefore = await js<string>(`document.querySelector('.outline-item[aria-current="true"]')?.dataset.docId ?? ''`);
    await dragRow(row('Epilogue'), row('Second Act'), 0.5, async () => {
      check('before Escape the drag is live (an indicator and the ghost)', (await indicators()).length === 1 && !!(await ghost()));
      await key('Escape');
      check('Escape removes the indicator and the ghost at once', await outlineIdle(), await indicators());
      check('Escape is announced', /Move cancelled\. “Epilogue” stays where it was\. Nothing changed\./.test(await live()), await live());
    });
    check('f) releasing the button after Escape changed nothing and selected nothing', JSON.stringify(manuscriptNow(pid)) === JSON.stringify(afterD) && (await js<string>(`document.querySelector('.outline-item[aria-current="true"]')?.dataset.docId ?? ''`)) === selectedBefore, manuscriptNow(pid));

    // g) A revision conflict (the act changed elsewhere after the outline was drawn): the existing message, then the outline reloads.
    const act2 = store.acts.list(pid).find((a) => a.title === 'Second Act')!;
    await dragRow(row('Second Act'), row('The Second'), 0.08, async () => {
      store.acts.rename(act2.id, act2.revision, 'Act Two'); // another window or command changed the act mid-drag
    });
    await must(`document.querySelector('.ms-error')`, 'the conflict message', 6000);
    const conflict = await js<string>(`document.querySelector('.ms-error')?.textContent ?? ''`);
    check('g) a stale act revision shows the existing conflict message and moves nothing', conflict.length > 0 && JSON.stringify(manuscriptNow(pid)) === JSON.stringify(afterD.map((x) => (x === '[Second Act]' ? '[Act Two]' : x))), [conflict, manuscriptNow(pid)]);
    check('g) the outline reloaded and now shows the new act title', await until(`[...document.querySelectorAll('[data-act-heading]')].some(b => b.textContent.includes('Act Two'))`, 6000));
    await dragRow(row('Act Two'), row('The Second'), 0.08);
    same('g) after the reload the same drag works with the new revision', manuscriptNow(pid), ['Prologue', '[Act Two]', 'Final Chapter', 'The Second', 'Recovered: Chapter 1', '[First Act]', 'Chapter 1', '  Scene 1', 'Extra Chapter', 'Epilogue']);
    check('g) the conflict message is gone after a successful move', await until(`!document.querySelector('.ms-error')`, 4000));

    // h) Unsaved editor text is never lost. Type, then drag before the autosave fires.
    await selectDoc('Chapter 1');
    await waitDoc('Chapter 1');
    await reveal(row('Epilogue'), row('Recovered: Chapter 1'));
    await focusEnd();
    await insert(' DRAG-KEEP-1');
    await dragRow(row('Epilogue'), row('Recovered: Chapter 1'), 0.1, async () => {
      const st = await saveState();
      check('h1) at the moment of the drop the text of the open chapter is NOT saved yet (autosave still pending)', ['dirty', 'saving'].includes(st) && !store.documents.get(idOf('Chapter 1')).derivedText.includes('DRAG-KEEP-1'), [st, store.documents.get(idOf('Chapter 1')).derivedText.slice(-40)]);
    });
    same('h1) dragging another document moved it', manuscriptNow(pid).slice(0, 6), ['Prologue', '[Act Two]', 'Final Chapter', 'The Second', 'Epilogue', 'Recovered: Chapter 1']);
    check('h1) the editor still shows the unsaved text and the open document is unchanged', (await editorText()).includes('DRAG-KEEP-1') && (await js<string>(`document.querySelector('[data-testid="doc-title"]')?.textContent`)) === 'Chapter 1', await editorText());
    check('h1) the text was saved (before the move) and the save state settles on Saved', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000) && store.documents.get(idOf('Chapter 1')).derivedText.includes('DRAG-KEEP-1'), await saveState());
    await reveal(row('Chapter 1'), row('Extra Chapter'));
    await focusEnd();
    await insert(' DRAG-KEEP-2');
    await dragRow(row('Chapter 1'), row('Extra Chapter'), 0.9, async () => {
      const st = await saveState();
      check('h2) the dragged chapter is the open one and its newest text is unsaved at the drop', ['dirty', 'saving'].includes(st) && !store.documents.get(idOf('Chapter 1')).derivedText.includes('DRAG-KEEP-2'), st);
    });
    same('h2) dragging the open chapter moved it within its act', manuscriptNow(pid), ['Prologue', '[Act Two]', 'Final Chapter', 'The Second', 'Epilogue', 'Recovered: Chapter 1', '[First Act]', 'Extra Chapter', 'Chapter 1', '  Scene 1']);
    check('h2) both typed fragments are in the editor and in the database, and the chapter stayed open', (await editorText()).includes('DRAG-KEEP-1') && (await editorText()).includes('DRAG-KEEP-2')
      && await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000) && store.documents.get(idOf('Chapter 1')).derivedText.includes('DRAG-KEEP-2') && store.documents.get(idOf('Chapter 1')).derivedText.includes('DRAG-KEEP-1'), await editorText());
    check('h) no recovery draft is left behind and no save failed', store.journal.list().length === 0 && (await saveState()) === 'saved', store.journal.list().length);
    await shot('after-drags');

    // i) Keyboard: pick up, move, drop with announcements; focus stays on the item.
    const focusRowTitle = async (title: string) => { await js(`document.querySelector(${JSON.stringify(row(title))}).focus()`); };
    const activeId = () => js<string>(`document.activeElement?.dataset.dropId ?? ''`);
    await focusRowTitle('Epilogue');
    const beforeKb = JSON.stringify(manuscriptNow(pid));
    await key('Space');
    check('i1) Space picks the item up: announced, hint shown, the row is marked, nothing changed', /Picked up “Epilogue”\. Use Up and Down to choose a place, Space or Enter to drop, Escape to cancel\. Now: Epilogue, after The Second, slot 4 of 6\./.test(await live())
      && await js<boolean>(`!!document.querySelector('[data-testid="drag-hint"]') && document.querySelector('li[data-dragging="keyboard"]') !== null`) && JSON.stringify(manuscriptNow(pid)) === beforeKb, [await live(), await js<string>(`document.querySelector('[data-testid="drag-hint"]')?.textContent ?? ''`)]);
    check('i1) the focus stays on the picked-up item', (await activeId()) === idOf('Epilogue'), await activeId());
    await key('Home');
    await key('Up');
    check('i1) Up at the first place says so', /Already at the first place/.test(await live()), await live());
    await key('Down');
    check('i1) Down moves the indicator and announces the new place', /Epilogue, after Prologue, slot 2 of 6\./.test(await live()) && (await indicators()).some((x) => x.drop === 'before' && x.id === idOf('Act Two')), [await live(), await indicators()]);
    await key('End');
    check('i1) End goes to the last place', /Epilogue, after First Act, slot 6 of 6\./.test(await live()), await live());
    await shot('keyboard-pickup-indicator');
    await key('Space');
    check('i1) Space drops it: one command, the book now ends with the Epilogue', await until(`/Moved\\. Epilogue, after First Act, slot 6 of 6/.test(document.querySelector('[data-testid="outline-notice"]')?.textContent ?? '')`, 6000)
      && JSON.stringify(manuscriptNow(pid)) === JSON.stringify(['Prologue', '[Act Two]', 'Final Chapter', 'The Second', 'Recovered: Chapter 1', '[First Act]', 'Extra Chapter', 'Chapter 1', '  Scene 1', 'Epilogue']), manuscriptNow(pid));
    await sleep(200);
    check('i1) after the drop the focus is on the moved item, the hint and indicator are gone and the editor kept its chapter', (await activeId()) === idOf('Epilogue') && await outlineIdle() && (await js<string>(`document.querySelector('[data-testid="doc-title"]')?.textContent`)) === 'Chapter 1', await activeId());
    // Escape cancels.
    const beforeEsc = JSON.stringify(manuscriptNow(pid));
    await focusRowTitle('Prologue');
    await key('Space');
    await key('Down');
    await key('Down');
    check('i2) two Downs announce a place further down', /Prologue, (in Act Two|after (The Second|Act Two))/.test(await live()), await live());
    await key('Escape');
    check('i2) Escape cancels: announced, nothing changed, focus stays on the item', /Move cancelled\. “Prologue” stays where it was\. Nothing changed\./.test(await live()) && JSON.stringify(manuscriptNow(pid)) === beforeEsc && (await activeId()) === idOf('Prologue') && await outlineIdle(), [await live(), await activeId()]);
    // Move a chapter into an act by keyboard (arrows walk through the acts' inner places).
    await focusRowTitle('Recovered: Chapter 1');
    await key('Space');
    await key('Down');
    await key('Down');
    const l3 = await live();
    check('i3) the arrows walk into the next act, naming act and neighbour', /Recovered: Chapter 1, in First Act, after Extra Chapter, chapter 2 of 3\./.test(l3), l3);
    await key('Enter');
    await must(`document.querySelector('[data-testid="outline-notice"]')?.textContent.startsWith('Moved. Recovered: Chapter 1, in First Act')`, 'the keyboard drop into First Act', 6000);
    check('i3) Enter drops it into the act between its chapters; same document, text kept', store.documents.outline(pid).find((o) => o.title === 'Recovered: Chapter 1')?.actId === idOf('First Act')
      && JSON.stringify(manuscriptNow(pid)) === JSON.stringify(['Prologue', '[Act Two]', 'Final Chapter', 'The Second', '[First Act]', 'Extra Chapter', 'Recovered: Chapter 1', 'Chapter 1', '  Scene 1', 'Epilogue']) && store.documents.get(idOf('Recovered: Chapter 1')).derivedText.length > 0, [await notice(), manuscriptNow(pid)]);
    // The visible button does the same as Space.
    await selectDoc('Final Chapter');
    await js(`document.querySelector('[data-action="pick-up"]').scrollIntoView({ block: 'center' })`);
    await sleep(80);
    await realClick('[data-action="pick-up"]');
    check('i4) the "Pick up to move" button starts the same mode and the focus moves to the row', await until(`document.querySelector('[data-testid="drag-hint"]')`, 4000) && (await activeId()) === idOf('Final Chapter'), await activeId());
    await key('Escape');
    check('i4) Escape ends it', await outlineIdle() && /Move cancelled/.test(await live()));
    await shot('outline-after-drags');
    check('the whole m6 sequence left no failed save and no dialog (a document opened by selecting it may save its normalised content once)', (await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000)) && !(await js<boolean>(`!!document.querySelector('dialog[open]')`)));
  }

  /** m7: restart after the drags. The order, the text and the exports must follow the dragged order. */
  async function runDragRestartSmoke(): Promise<void> {
    await sleep(1500);
    const pid = project().id;
    check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
    const want = ['Prologue', '[Act Two]', 'Final Chapter', 'The Second', '[First Act]', 'Extra Chapter', 'Recovered: Chapter 1', 'Chapter 1', '  Scene 1', 'Epilogue'];
    const now = manuscriptNow(pid);
    check('the dragged order survived the restart (database)', JSON.stringify(now) === JSON.stringify(want) && store.documents.outline(pid).find((o) => o.title === 'Recovered: Chapter 1')?.actId === store.acts.list(pid).find((a) => a.title === 'First Act')!.id, now);
    check('both typed fragments survived the restart', ['DRAG-KEEP-1', 'DRAG-KEEP-2'].every((t) => store.documents.get(store.documents.outline(pid).find((o) => o.title === 'Chapter 1')!.id).derivedText.includes(t)));
    check('Writing Hall opens', await openWriting());
    await must(`document.querySelectorAll('.act-group').length === 2`, 'the two acts after the restart');
    const ui = (await outlineTitles()).map((t) => t.replace(/^\d+\. /, ''));
    const dbTitles = orderManuscript(store.documents.outline(pid), store.acts.list(pid)).map((e) => (e.type === 'act' ? e.act.title : e.doc.title));
    check('the outline shows the stored order after the restart', JSON.stringify(ui) === JSON.stringify(dbTitles), [ui, dbTitles]);
    await shot('outline-after-restart');

    assertSmokeDataDir(ctx.isolatedDataDir);
    const outDir = join(dirname(resolve(ctx.isolatedDataDir)), 'm7-export');
    mkdirSync(outDir, { recursive: true });
    ctx.exportPicker.pick = async (format) => join(outDir, `dragged.${format}`);
    await realClick('[data-action="export-docx"]');
    check('DOCX export after the drags succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /dragged\\.docx/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
    const conv = await convertDocx(join(outDir, 'dragged.docx'));
    const docxList = conv.toc.filter((e) => e.title !== 'Scene 1').map((e) => `${e.level}:${e.title}`);
    check('the DOCX (reopened by the importer) lists acts and chapters in the dragged order with the right heading levels',
      JSON.stringify(docxList) === JSON.stringify(['1:Prologue', '1:Act Two', '2:Final Chapter', '1:The Second', '1:First Act', '2:Extra Chapter', '2:Recovered: Chapter 1', '2:Chapter 1', '1:Epilogue']), docxList);
    await realClick('[data-action="export-epub"]');
    check('EPUB export after the drags succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /dragged\\.epub/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
    const epub = new EpubService().openBook(join(outDir, 'dragged.epub'), { itemId: 'x', sourceId: 'm7', sourceRevision: 1, title: '', author: '' });
    const epubList = epub.toc.filter((e) => e.title !== 'Scene 1').map((e) => `${e.level}:${e.title}`);
    check('the EPUB (reopened independently) lists the same order, chapters nested in their acts',
      JSON.stringify(epubList) === JSON.stringify(['0:Prologue', '0:Act Two', '1:Final Chapter', '0:The Second', '0:First Act', '1:Extra Chapter', '1:Recovered: Chapter 1', '1:Chapter 1', '0:Epilogue']), epubList);
    const sceneAt = conv.toc.findIndex((e) => e.title === 'Scene 1');
    check('the scene dragged between chapters follows its new chapter in the DOCX', sceneAt < 0 || (sceneAt > conv.toc.findIndex((e) => e.title === 'Chapter 1') && sceneAt < conv.toc.findIndex((e) => e.title === 'Epilogue')), conv.toc.map((e) => e.title));
  }

  // ------------------------------------------------------------------------------------------------------------
  // Refinement task 11 (NF-09): inline @ lore mentions. m8 writes through the real editor (real key events); m9 restarts, restores the
  // recovery draft, and exports. The lore entries are made, renamed and deleted through the store: the Lore tab itself is covered by l1..l4.
  // ------------------------------------------------------------------------------------------------------------
  async function runMentionSmoke(): Promise<void> {
    await sleep(1500);
    const pid = project().id;
    const mentions = () => js<{ text: string; id: string; state: string; tip: string; label: string }[]>(`[...document.querySelectorAll('#editor-body .lore-mention')].map(x => ({ text: x.textContent, id: x.dataset.loreId, state: x.dataset.loreState, tip: x.dataset.tip, label: x.getAttribute('aria-label') }))`);
    const wordsShown = () => js<number>(`Number((document.querySelector('[data-testid="word-count"]')?.textContent ?? '').replace(/[^0-9]/g, ''))`);
    const nodesOf = (docId: string): { loreId: string; text: string }[] => {
      const out: { loreId: string; text: string }[] = [];
      const walk = (n: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }): void => {
        if (n.type === 'loreMention') out.push({ loreId: String(n.attrs?.loreId), text: String(n.attrs?.text) });
        for (const c of (n.content ?? []) as (typeof n)[]) walk(c);
      };
      walk(store.documents.get(docId).editorJson);
      return out;
    };
    const listOpen = () => js<boolean>(`!!document.querySelector('[data-testid="mention-suggest"]')`);
    const nthCenter = (i: number) => js<{ x: number; y: number }>(`(() => { const r = document.querySelectorAll('#editor-body .lore-mention')[${i}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const refreshLore = async () => { await js(`window.dispatchEvent(new Event('focus'))`); await sleep(500); };
    const savedNow = () => until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000);
    const sceneId = (title: string) => store.documents.outline(pid).find((o) => o.title === title)!.id;

    if (phase === 'm8') {
      check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
      const chapter = store.documents.outline(pid).find((o) => o.title === 'Chapter 1')!;
      const sparrow = store.lore.create({ projectId: pid, type: 'character', title: 'Sparrow the Keeper', aliases: ['Sparrow', 'the old keeper'] });
      const mira = store.lore.create({ projectId: pid, type: 'character', title: 'Mira Vale', aliases: ['Mira'] });
      const para = (...c: unknown[]) => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c });
      const empty = { type: 'doc' as const, content: [{ type: 'paragraph', attrs: { id: randomUUID() } }] };
      store.documents.create({ projectId: pid, kind: 'scene', parentId: chapter.id, title: 'Lantern Watch', editorJson: empty });
      const ghostId = randomUUID();
      store.documents.create({ projectId: pid, kind: 'scene', parentId: chapter.id, title: 'Ghost Watch', editorJson: { type: 'doc', content: [para({ type: 'text', text: 'Near ' }, mentionNode(ghostId, 'Ghost Lantern'), { type: 'text', text: ' it hummed.' })] } as never });
      const watch = sceneId('Lantern Watch');

      check('Writing Hall opens', await openWriting());
      await selectDoc('Lantern Watch');
      await focusEnd();
      await typeKeys('Late, @Spar');
      await must(`document.querySelector('[data-testid="mention-suggest"] [role=option]')`, 'the @ suggestion list', 8000);
      const sug = await js<{ role: string; expanded: string; controls: string; active: string; listId: string; listRole: string; opts: { id: string; surface: string; kind: string; sel: string }[]; text: string }>(`(() => {
        const e = document.getElementById('editor-body'); const l = document.querySelector('[data-testid="mention-suggest"]');
        return { role: e.getAttribute('role'), expanded: e.getAttribute('aria-expanded'), controls: e.getAttribute('aria-controls'), active: e.getAttribute('aria-activedescendant'), listId: l.id, listRole: l.getAttribute('role'),
          opts: [...l.querySelectorAll('[role=option]')].map(o => ({ id: o.id, surface: o.dataset.surface, kind: o.dataset.kind, sel: o.getAttribute('aria-selected') })), text: e.innerText };
      })()`);
      check('typing @ opens a listbox owned by the editor as a combobox (role, aria-expanded, aria-controls, aria-activedescendant)', sug.role === 'combobox' && sug.expanded === 'true' && sug.controls === sug.listId && sug.listRole === 'listbox' && sug.active === sug.opts[0]?.id && sug.opts[0]?.sel === 'true', sug);
      check('the list offers the title and the alias of the matching entry only (not the other entry)', JSON.stringify(sug.opts.map((o) => `${o.kind}:${o.surface}`)) === JSON.stringify(['title:Sparrow the Keeper', 'alias:Sparrow']), sug.opts);
      await shot('mention-suggestions');
      await key('Down');
      const act1 = await js<{ active: string; sel: string }>(`(() => { const e = document.getElementById('editor-body'); const o = document.getElementById(e.getAttribute('aria-activedescendant')); return { active: o?.dataset.surface, sel: o?.getAttribute('aria-selected') }; })()`);
      check('Down moves the active option to the alias and aria-activedescendant follows it', act1.active === 'Sparrow' && act1.sel === 'true', act1);
      await key('Enter');
      await must(`document.querySelector('#editor-body .lore-mention')`, 'the inserted mention', 5000);
      const m1 = await mentions();
      check('choosing the ALIAS inserts a mention whose text is exactly the alias, bound to the entry id', m1.length === 1 && m1[0]!.text === 'Sparrow' && m1[0]!.id === sparrow.id, m1);
      check('the typed @query text is gone, the list is closed and the editor is a textbox again', !(await editorText()).includes('@Spar') && (await editorText()).includes('Late, Sparrow') && !(await listOpen()) && (await js<string>(`document.getElementById('editor-body').getAttribute('role')`)) === 'textbox');
      check('the tooltip names the live canonical title and how it was written', m1[0]!.state === 'live' && m1[0]!.tip === 'Lore entry: Sparrow the Keeper (written as “Sparrow”)' && /Sparrow\. Lore entry: Sparrow the Keeper/.test(m1[0]!.label), m1[0]);

      // Undo and redo of the insertion, and Escape leaving typed text alone.
      await clickText('.toolbar button', 'Undo');
      check('Undo removes the mention and gives back the typed @query', await until(`!document.querySelector('#editor-body .lore-mention') && document.getElementById('editor-body').innerText.includes('Late, @Spar')`, 4000), await editorText());
      if (await listOpen()) await key('Escape');
      check('Escape closes the list and leaves the typed text as it is', !(await listOpen()) && (await editorText()).includes('Late, @Spar') && (await mentions()).length === 0, await editorText());
      await clickText('.toolbar button', 'Redo');
      check('Redo brings the mention back with the same text and entry', await until(`document.querySelectorAll('#editor-body .lore-mention').length === 1`, 4000) && (await mentions())[0]!.text === 'Sparrow' && (await mentions())[0]!.id === sparrow.id, await mentions());

      await focusEnd();
      await typeKeys(' lit the lamp.');
      await key('Enter');
      await typeKeys('@the old');
      await must(`document.querySelector('[data-testid="mention-suggest"] [role=option]')`, 'the alias list', 6000);
      await key('Enter');
      await typeKeys(' waited.');
      await key('Enter');
      await typeKeys('Then @Sparrow the');
      await must(`document.querySelector('[data-testid="mention-suggest"] [role=option]')`, 'the title list', 6000);
      await key('Enter');
      await typeKeys(' stayed (plain Sparrow here).');
      const m3 = await mentions();
      check('a second alias and the TITLE insert exactly the chosen surface form; typing the name without @ stays plain text', JSON.stringify(m3.map((m) => m.text)) === JSON.stringify(['Sparrow', 'the old keeper', 'Sparrow the Keeper']) && m3.every((m) => m.id === sparrow.id), m3);
      await shot('mention-in-text');

      // Edit the written text of one mention without changing its entry (F2, accessible form).
      const c3 = await nthCenter(2);
      await mouseClick(c3.x, c3.y);
      check('clicking a mention selects it and shows its panel with the target', await until(`document.querySelector('[data-testid="mention-panel"]')`, 4000) && /Sparrow the Keeper/.test(await js<string>(`document.querySelector('[data-testid="mention-panel-state"]').textContent`)), await js<string>(`document.querySelector('[data-testid="mention-panel"]')?.innerText ?? 'none'`));
      await shot('mention-panel');
      await key('F2');
      await must(`document.getElementById('mention-edit-text')`, 'the edit form', 4000);
      await insert('Sparrow Vale');
      await key('Enter');
      await until(`!document.getElementById('mention-edit-text')`, 3000);
      const m4 = await mentions();
      check('editing the written text changes the text only; the entry (loreId) stays', m4[2]!.text === 'Sparrow Vale' && m4[2]!.id === sparrow.id && m4[2]!.tip === 'Lore entry: Sparrow the Keeper (written as “Sparrow Vale”)', m4);

      // Saving: the stored document has the nodes, the derived text and counts are the surface text.
      check('autosave reaches Saved', await savedNow(), await saveState());
      const expectedText = 'Late, Sparrow lit the lamp.\nthe old keeper waited.\nThen Sparrow Vale stayed (plain Sparrow here).';
      const stored = store.documents.get(watch);
      check('the stored text is the surface text (no title, no id) and the stored nodes are { loreId, text }', stored.derivedText === expectedText && JSON.stringify(nodesOf(watch)) === JSON.stringify([{ loreId: sparrow.id, text: 'Sparrow' }, { loreId: sparrow.id, text: 'the old keeper' }, { loreId: sparrow.id, text: 'Sparrow Vale' }]), [stored.derivedText, nodesOf(watch)]);
      check('the word count shown, stored and recomputed from the text agree', (await wordsShown()) === stored.wordCount && stored.wordCount === countWords(extractText(stored.editorJson)) && stored.wordCount === 16, [await wordsShown(), stored.wordCount]);

      // NF-02 (task 17) through the real renderer IPC: the three explicit mentions the UI just saved are counted separately from the one plain "Sparrow" (derived alias).
      await store.mentions.whenIdle();
      type MentionView = { ok: boolean; data?: { state: string; entries: { loreId: string; title: string; explicit: number; alias: number; name: number; derived: number; total: number; scenes: number }[]; unresolved: { loreId: string; state: string }[]; staleCount: number } };
      const lm1 = await js<MentionView>(`window.nocturne.invoke('analytics:loreMentions', { projectId: ${JSON.stringify(pid)} })`);
      const sp1 = lm1.data?.entries.find((e) => e.loreId === sparrow.id);
      check('analytics:loreMentions (real IPC) after typing @ mentions: fresh, 3 explicit and 1 derived alias match for the entry, listed apart; the entry with no mention is listed with zeros; the unknown target is listed as missing',
        lm1.ok && lm1.data?.state === 'fresh' && sp1?.explicit === 3 && sp1.alias === 1 && sp1.name === 0 && sp1.total === 4 && sp1.scenes === 1
        && lm1.data.entries.find((e) => e.loreId === mira.id)?.total === 0 && lm1.data.unresolved.some((u) => u.loreId === ghostId && u.state === 'missing'), lm1.data);

      // Rename the entry (the refresh the app does on focus): text and revision stay, the tooltip follows.
      const revBefore = stored.revision;
      store.lore.update(sparrow.id, sparrow.revision, { title: 'Warden Sparrow Vale', aliases: ['Warden'] });
      await refreshLore();
      const m5 = await mentions();
      check('after the entry was renamed and re-aliased, the manuscript text is unchanged and only the tooltip shows the new title', m5.map((m) => m.text).join('|') === 'Sparrow|the old keeper|Sparrow Vale' && m5[0]!.tip === 'Lore entry: Warden Sparrow Vale (written as “Sparrow”)' && (await editorText()).includes('Late, Sparrow lit the lamp.'), m5);
      check('no new revision and the same derived text in the database', store.documents.get(watch).revision === revBefore && store.documents.get(watch).derivedText === expectedText && (await saveState()) === 'saved');
      // The alias edit above (done through the repository, the way the app's lore form does) reindexes: explicit mentions stay, the derived "plain Sparrow" stops matching.
      await store.mentions.whenIdle();
      const lm2 = await js<MentionView>(`window.nocturne.invoke('analytics:loreMentions', { projectId: ${JSON.stringify(pid)} })`);
      const sp2 = lm2.data?.entries.find((e) => e.loreId === sparrow.id);
      check('analytics:loreMentions (real IPC) after the lore rename and alias edit: fresh again, the 3 explicit mentions kept, the derived match gone',
        lm2.ok && lm2.data?.state === 'fresh' && sp2?.title === 'Warden Sparrow Vale' && sp2.explicit === 3 && sp2.derived === 0 && sp2.total === 3, lm2.data);
      // ---- NF-02 task 18: evidence. A count's passages are obtained through the real IPC, opened from the Astronomy Tower in the Writing Hall, and the way back is used. ----
      type EvItem = { mentionId: string; mentionKind: string; resolution: { state: string }; excerpt: { match: string; source: string } | null; index: { fresh: boolean }; location: { label: string }; target: { kind: string; blockId?: string; start?: number; end?: number; quote?: string; notice: string | null } };
      type EvPage = { ok: boolean; data?: { total: number; state: string; items: EvItem[] } };
      const evidenceOf = (req: object) => js<EvPage>(`window.nocturne.invoke('analytics:mentionEvidence', ${JSON.stringify(req)})`);
      const setSelect = (sel: string, value: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      const rows = () => js<{ id: string; state: string; index: string; kind: string; text: string; button: string }[]>(`[...document.querySelectorAll('[data-testid="evidence-list"] li')].map(li => ({ id: li.dataset.mentionId, state: li.dataset.state, index: li.dataset.index, kind: li.dataset.kind, text: li.innerText, button: li.querySelector('[data-action="open-evidence"]')?.textContent ?? '' }))`);
      const landed = (title: string) => until(`/\\/writing\\/${pid}\\/manuscript$/.test(location.hash) && document.querySelector('[data-testid="doc-title"]')?.textContent === ${JSON.stringify(title)} && document.querySelector('[data-testid="citation-landing"]')`, 15000);
      const toTower = async () => {
        await navigateSmoke(win, 'tower');
        await must(`location.hash === '#/tower/${pid}' && document.querySelector('[data-testid="tower-workspace"]')`, 'the Tower', 10000);
        await realClick('#tower-tab-lore');
        await must(`document.querySelector('[data-testid="lore-table"]')`, 'the Lore usage table of the Tower', 10000);
      };
      const clickRow = async (sel: string) => { await js(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`); await sleep(250); await realClick(sel); };
      // Task 19: the passage list is opened from a count of the Tower's Lore usage table (the interim entry chooser of task 18 is gone).
      const drillTo = async (loreId: string) => {
        await js(`window.dispatchEvent(new Event('focus'))`); // the Tower re-reads the index when the window regains focus
        await must(`document.querySelector('[data-drill="${loreId}:all"]')`, 'the count of the entry in the Tower table', 10000);
        await clickRow(`[data-drill="${loreId}:all"]`);
        await must(`document.querySelector('[data-testid="tower-evidence"]')?.dataset.loreId === ${JSON.stringify(loreId)}`, 'the passage list of the entry', 10000);
      };
      const backToTower = async () => {
        await clickRow('[data-action="return-to-citations"]');
        await must(`location.hash === '#/tower/${pid}' && document.querySelector('[data-testid="evidence-list"]')`, 'the Tower count after Back', 10000);
      };

      const ev1 = await evidenceOf({ projectId: pid, loreId: sparrow.id, kind: 'explicit' });
      check('analytics:mentionEvidence (real IPC): the three explicit mentions resolve ok with fresh index rows and passage targets at the written words, in text order',
        ev1.ok && ev1.data?.total === 3 && ev1.data.items.every((i) => i.resolution.state === 'ok' && i.index.fresh && i.target.kind === 'passage' && i.location.label.includes('Lantern Watch'))
        && ev1.data.items.map((i) => i.excerpt?.match).join('|') === 'Sparrow|the old keeper|Sparrow Vale', ev1.data);

      await toTower();
      await drillTo(sparrow.id);
      await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 3`, 'three evidence rows for the entry', 10000);
      const rows1 = await rows();
      check('the Tower evidence list shows the three passages with their place and state', rows1.length === 3 && rows1.every((r) => r.state === 'ok' && r.index === 'fresh' && r.button === 'Open passage' && r.text.includes('Lantern Watch')) && rows1[2]!.text.includes('Sparrow Vale'), rows1);
      await shot('tower-evidence');
      await clickRow('[data-testid="evidence-list"] li:nth-child(3) [data-action="open-evidence"]');
      check('opening the third passage lands in the Writing Hall on that scene with a note naming the mention', await landed('Lantern Watch'), await js<string>(`location.hash + '|' + (document.querySelector('[data-testid="citation-landing"]')?.innerText ?? 'none')`));
      await must(`document.querySelector('[data-evidence-hit]') && document.activeElement?.id === 'editor-body'`, 'the highlight and the focus in the text', 6000);
      const hit1 = await js<{ text: string; n: number; outline: string; inView: boolean; focus: boolean; collapsed: boolean; note: string; bar: string }>(`(() => {
        const hits = [...document.querySelectorAll('[data-evidence-hit]')]; const r = hits[0].getBoundingClientRect();
        return { text: hits.map(h => h.textContent).join(''), n: hits.length, outline: getComputedStyle(hits[0]).outlineStyle, inView: r.top >= 0 && r.bottom <= innerHeight, focus: document.activeElement?.id === 'editor-body', collapsed: getSelection().isCollapsed,
          note: document.querySelector('[data-testid="citation-landing"]')?.innerText ?? '', bar: document.querySelector('[data-testid="return-bar"]')?.innerText ?? '' };
      })()`);
      check('the highlight covers exactly the words of the third mention, is visible in the window and leaves nothing selected (so a key cannot replace the passage)', hit1.text === 'Sparrow Vale' && hit1.outline !== 'none' && hit1.inView && hit1.focus && hit1.collapsed, hit1);
      check('the page says where it was opened from and offers the way back to the Tower count', /Astronomy Tower/.test(hit1.bar) && /Back to the Tower count for “Warden Sparrow Vale”/.test(hit1.bar) && /Sparrow Vale/.test(hit1.note), hit1);
      await shot('evidence-landing');
      check('landing changed nothing in the stored scene', store.documents.get(watch).revision === revBefore && store.documents.get(watch).derivedText === expectedText && (await saveState()) === 'saved');
      await backToTower();
      check('Back returns to the Tower with the same entry and kind selected and the same three rows', (await js<string>(`document.querySelector('[data-testid="tower-evidence"]').dataset.loreId`)) === sparrow.id && (await js<string>(`document.getElementById('evidence-kind').value`)) === 'all' && (await rows()).length === 3);

      // A plain-text passage (derived alias match) in another scene, and one that changes behind the index.
      const mark = store.documents.create({
        projectId: pid, kind: 'scene', parentId: chapter.id, title: 'Notice Watch',
        editorJson: { type: 'doc', content: [para({ type: 'text', text: 'Before the gate, Mira stood watching.' }), para({ type: 'text', text: 'A bound note: ' }, mentionNode(sparrow.id, 'Sparrow'), { type: 'text', text: ' ends here.' })] } as never
      });
      await store.mentions.whenIdle();
      await drillTo(mira.id);
      await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 1`, 'the plain-text mention row', 10000);
      const rowsM = await rows();
      check('a derived alias match is listed as such, with the surrounding words, found in the current text', rowsM[0]?.kind === 'alias' && rowsM[0].state === 'ok' && rowsM[0].text.includes('Notice Watch') && rowsM[0].text.includes('Before the gate, Mira stood watching.'), rowsM);
      await clickRow('[data-testid="evidence-list"] li [data-action="open-evidence"]');
      check('opening it lands in that scene', await landed('Notice Watch'));
      await must(`document.querySelector('[data-evidence-hit]')`, 'the plain-text highlight', 6000);
      const hit2 = await js<{ text: string; before: string; after: string }>(`(() => { const h = document.querySelector('[data-evidence-hit]'); return { text: h.textContent, before: h.previousSibling?.textContent ?? '', after: h.nextSibling?.textContent ?? '' }; })()`);
      check('the highlight is exactly "Mira" inside "Before the gate, Mira stood watching."', hit2.text === 'Mira' && hit2.before.endsWith('Before the gate, ') && hit2.after.startsWith(' stood watching.'), hit2);
      await shot('evidence-landing-plain');
      await backToTower();

      // The passage of the explicit mention changes behind the index (as a missed update would leave it): the row says so, and the landing is honest.
      const doc2 = store.documents.get(mark.id);
      const changed = { type: 'doc', content: [para({ type: 'text', text: 'Before the gate, Mira stood watching.' }), para({ type: 'text', text: 'Nothing is bound here any more.' })] };
      store.db.prepare('UPDATE documents SET editor_json = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(changed), mark.id);
      await drillTo(sparrow.id);
      await must(`document.querySelectorAll('[data-testid="evidence-list"] li').length === 4`, 'four rows including the changed one', 10000);
      const rows2 = await rows();
      const staleRow = rows2.find((r) => r.text.includes('Notice Watch'))!;
      check('the changed passage is shown as changed with the out-of-date index and the text as it was indexed, never as a found passage',
        staleRow.state === 'stale' && staleRow.index === 'stale' && staleRow.button === 'Open document' && staleRow.text.includes('index out of date') && /as it was when indexed/.test(staleRow.text) && staleRow.text.includes('A bound note: ') && rows2.filter((r) => r.state === 'ok').length === 3, staleRow);
      await shot('tower-evidence-stale');
      await clickRow('[data-testid="evidence-list"] li[data-state="stale"] [data-action="open-evidence"]');
      check('opening a changed passage opens the document with an honest notice and highlights nothing', await landed('Notice Watch') && (await js<boolean>(`!document.querySelector('[data-evidence-hit]')`)) && /changed since it was indexed/.test(await js<string>(`document.querySelector('[data-testid="citation-landing"]')?.innerText ?? ''`)), await js<string>(`document.querySelector('[data-testid="citation-landing"]')?.innerText ?? 'none'`));
      await shot('evidence-landing-stale');
      check('the way back is offered here too', /Back to the Tower count/.test(await js<string>(`document.querySelector('[data-testid="return-bar"]')?.innerText ?? ''`)));
      await backToTower();
      check('the stale case did not change the database beyond the simulated edit', doc2.revision < store.documents.get(mark.id).revision);
      await openWriting();
      await selectDoc('Lantern Watch');
      await must(`document.querySelectorAll('#editor-body .lore-mention').length === 3`, 'the three mentions of Lantern Watch again', 10000);
      check('back in Lantern Watch the stored text is as it was', store.documents.get(watch).derivedText === expectedText && (await saveState()) === 'saved');

      const h = await nthCenter(0);
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(h.x), y: Math.round(h.y) });
      await sleep(300);
      check('hovering a mention shows a visible tooltip with the current title', await js<boolean>(`(() => { const n = document.querySelector('#editor-body .lore-mention'); return n.matches(':hover') && getComputedStyle(n, '::after').content.includes('Warden Sparrow Vale'); })()`));
      await shot('mention-tooltip');

      // Open the entry from the keyboard (arrow keys select the mention, Enter opens) and come back with the Manuscript tab.
      await mouseClick((await nthCenter(0)).x, (await nthCenter(0)).y);
      await key('Enter');
      check('Enter on the selected mention opens its lore entry in the Lore tab', await until(`/\\/lore$/.test(location.hash) && document.getElementById('lore-title')?.value === 'Warden Sparrow Vale'`, 10000), [await hash(), await js<string>(`document.getElementById('lore-title')?.value ?? 'none'`)]);
      await js(`document.getElementById('tab-manuscript').click()`);
      await must(`/\\/manuscript$/.test(location.hash) && document.querySelector('[data-testid="doc-title"]')?.textContent === 'Lantern Watch' && document.querySelectorAll('#editor-body .lore-mention').length === 3`, 'the Manuscript tab with the same scene', 10000);
      check('the Manuscript tab brings the author back to the same scene with the mentions intact', (await mentions()).length === 3 && (await saveState()) === 'saved');

      // Delete the entry: the text stays, the state says deleted, the entry cannot be opened.
      store.lore.softDelete(sparrow.id);
      await refreshLore();
      const m6 = await mentions();
      check('after the entry was deleted the text is unchanged and every mention says "lore entry deleted"', m6.map((m) => m.text).join('|') === 'Sparrow|the old keeper|Sparrow Vale' && m6.every((m) => m.state === 'deleted' && /^Lore entry deleted/.test(m.tip)), m6);
      await mouseClick((await nthCenter(1)).x, (await nthCenter(1)).y);
      check('a deleted target cannot be opened (the button is disabled) and the panel says why', await until(`document.querySelector('[data-testid="mention-panel"][data-lore-state="deleted"]')`, 4000) && await js<boolean>(`document.querySelector('[data-action="mention-open"]').disabled`), await js<string>(`document.querySelector('[data-testid="mention-panel"]')?.innerText ?? 'none'`));
      await shot('mention-deleted');
      check('the stored scene is untouched by the deletion', store.documents.get(watch).revision === revBefore && store.documents.get(watch).derivedText === expectedText);

      // A mention whose entry is not in the project at all.
      await selectDoc('Ghost Watch');
      await must(`document.querySelector('#editor-body .lore-mention')`, 'the ghost mention', 5000);
      await until(`document.querySelector('#editor-body .lore-mention')?.dataset.loreState === 'missing'`, 5000);
      const gm = await mentions();
      check('a mention of an entry that does not exist keeps its text and says "lore entry not found" (no crash)', gm.length === 1 && gm[0]!.text === 'Ghost Lantern' && gm[0]!.state === 'missing' && /^Lore entry not found/.test(gm[0]!.tip) && (await editorText()).includes('Near Ghost Lantern it hummed.'), gm);
      await shot('mention-missing');

      // A failed save keeps a recovery draft with the mention nodes (Mira is picked from the list while the save fails).
      await selectDoc('Lantern Watch');
      injectFailure();
      await focusEnd();
      await typeKeys(' @Mir');
      await must(`document.querySelector('[data-testid="mention-suggest"] [role=option]')`, 'the Mira list', 6000);
      await key('Down');
      await key('Enter');
      await typeKeys(' RECOVER-MENTION.');
      check('the failed save is reported', await until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'failed'`, 6000), await saveState());
      dropTrigger(); // the database works again, but the app "dies" before anybody retries
      const draft = JSON.stringify(store.journal.read(watch)?.editorJson ?? {});
      check('the recovery draft on disk holds the mention nodes (alias of a live entry and the deleted one) and the typed text', draft.includes(`"text":"Mira"`) && draft.includes(mira.id) && draft.includes(sparrow.id) && draft.includes('RECOVER-MENTION'), draft.slice(0, 400));
    }

    if (phase === 'm9') {
      const watch = sceneId('Lantern Watch');
      check('the recovery dialog offers the draft with the surface text (no canonical title)', await until(`document.querySelector('dialog.recovery[open]')`, 10000));
      const txt = await js<string>(`document.querySelector('dialog.recovery')?.innerText ?? ''`);
      check('the preview shows the written wording of the mentions', txt.includes('Sparrow Vale stayed') && txt.includes('Mira RECOVER-MENTION') && !txt.includes('Warden') && !txt.includes('Mira Vale'), txt.slice(0, 400));
      await shot('mention-recovery-dialog');
      await js(`document.querySelector('dialog.recovery [data-action="restore"]').click()`);
      check('Restore closes the dialog', await until(`!document.querySelector('dialog.recovery[open]')`, 6000));
      const restored = store.documents.get(watch);
      check('the restored document has the surface text and all four mention nodes', restored.derivedText.endsWith('Sparrow Vale stayed (plain Sparrow here). Mira RECOVER-MENTION.') && nodesOf(watch).map((n) => n.text).join('|') === 'Sparrow|the old keeper|Sparrow Vale|Mira', [restored.derivedText, nodesOf(watch)]);
      check('the draft is removed', store.journal.list().length === 0);
      check('Writing Hall opens', await openWriting());
      await selectDoc('Lantern Watch');
      await must(`document.querySelectorAll('#editor-body .lore-mention').length === 4`, 'the four mentions after restart', 8000);
      await until(`document.querySelector('#editor-body .lore-mention')?.dataset.loreState !== 'unknown'`, 6000);
      const ms = await mentions();
      check('after the restart: the entry deleted before stays "deleted", the live one is "live", and every written text is unchanged', JSON.stringify(ms.map((m) => `${m.text}:${m.state}`)) === JSON.stringify(['Sparrow:deleted', 'the old keeper:deleted', 'Sparrow Vale:deleted', 'Mira:live']), ms);
      await shot('mention-after-restart');
      const words = await wordsShown();
      check('the word count shown equals the stored count and the count of the editor text', words === restored.wordCount && words === countWords(restored.derivedText) && words === countWords(await editorText()), [words, restored.wordCount]);

      const mira = store.lore.list(pid).find((e) => e.title === 'Mira Vale')!;
      store.lore.update(mira.id, mira.revision, { title: 'Mira Renamed', aliases: [] });
      await refreshLore();
      const after = await mentions();
      check('renaming the live entry after the restart changes the tooltip and not the text', after[3]!.text === 'Mira' && after[3]!.tip === 'Lore entry: Mira Renamed (written as “Mira”)' && store.documents.get(watch).derivedText === restored.derivedText && store.documents.get(watch).revision === restored.revision, after[3]);

      // Exports reopened independently.
      assertSmokeDataDir(ctx.isolatedDataDir);
      const outDir = join(dirname(resolve(ctx.isolatedDataDir)), 'm9-export');
      mkdirSync(outDir, { recursive: true });
      ctx.exportPicker.pick = async (format) => join(outDir, `mentions.${format}`);
      await realClick('[data-action="export-docx"]');
      check('DOCX export succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /mentions\\.docx/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
      const conv = await convertDocx(join(outDir, 'mentions.docx'));
      const docxText = JSON.stringify(conv.blocks);
      check('the DOCX (reopened by the importer) shows the surface text, not the canonical titles', docxText.includes('Late, Sparrow lit the lamp.') && docxText.includes('the old keeper waited.') && docxText.includes('Sparrow Vale stayed (plain Sparrow here). Mira RECOVER-MENTION.') && !docxText.includes('Warden') && !docxText.includes('Mira Renamed') && !docxText.includes('Mira Vale'));
      await realClick('[data-action="export-epub"]');
      check('EPUB export succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /mentions\\.epub/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
      const epubSvc = new EpubService();
      const epubRef = { itemId: 'x', sourceId: 'm9', sourceRevision: 1, title: '', author: '' };
      const epubPath = join(outDir, 'mentions.epub');
      const book = epubSvc.openBook(epubPath, epubRef);
      const html = book.spine.map((_, i) => epubSvc.chapter(epubPath, epubRef, i).html).join('\n');
      check('the EPUB (reopened independently) shows the surface text, not the canonical titles', html.includes('Late, Sparrow lit the lamp.') && html.includes('Sparrow Vale stayed (plain Sparrow here). Mira RECOVER-MENTION.') && !html.includes('Warden') && !html.includes('Mira Renamed'));
      const exportWords = Number(/(\d[\d,]*) words/.exec(await js<string>(`document.querySelector('[data-testid="export-report"]')?.innerText ?? ''`))?.[1]?.replace(/,/g, '') ?? -1);
      const totalWords = store.documents.outline(pid).reduce((n, o) => n + store.documents.get(o.id).wordCount, 0);
      check('the export report counts the same words as the saved documents', exportWords === totalWords, [exportWords, totalWords]);
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // Refinement task 12 (NF-09): selection actions (create / append lore with provenance) and replace-all with preview and one Undo, through
  // the real editor and dialogs. m10 writes (Electron-injected key and mouse events); m11 restarts, checks persistence and undoes.
  // ------------------------------------------------------------------------------------------------------------
  async function runSelectionSmoke(): Promise<void> {
    await sleep(1500);
    const pid = project().id;
    const loreCount = () => store.lore.list(pid).length;
    const loreBy = (title: string) => store.lore.list(pid).find((e) => e.title === title);
    const evidenceCount = () => Number((store.db.prepare('SELECT count(*) AS n FROM lore_quote_evidence').get() as { n: number }).n);
    const batchCount = () => Number((store.db.prepare('SELECT count(*) AS n FROM replace_batches').get() as { n: number }).n);
    const docId = (title: string) => store.documents.outline(pid).find((o) => o.title === title)!.id;
    const dtext = (title: string) => store.documents.get(docId(title)).derivedText;
    const drev = (title: string) => store.documents.get(docId(title)).revision;
    const savedNow = () => until(`document.getElementById('topbar-save-state')?.dataset.saveState === 'saved'`, 8000);
    const dialogOpen = (testid: string) => js<boolean>(`!!document.querySelector('[data-testid="${testid}"][open]')`);
    const note = () => js<string>(`document.querySelector('[data-testid="selection-note"]')?.innerText ?? ''`);
    const btnDisabled = (action: string) => js<boolean>(`document.querySelector('[data-action="${action}"]').disabled`);
    const setField = async (sel: string, text: string) => {
      await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ${sel}'); e.focus(); e.select(); })()`);
      await insert(text);
    };
    /** Selects `needle` inside the n-th paragraph of the editor with a real DOM selection (the editor reads it from selectionchange). */
    const selectText = async (block: number, needle: string) => {
      await js(`(() => { const p = document.getElementById('editor-body').children[${block}]; const t = [...p.childNodes].find(n => n.nodeType === 3 && n.textContent.includes(${JSON.stringify(needle)}));
        if (!t) throw new Error('text not found in paragraph ${block}'); const i = t.textContent.indexOf(${JSON.stringify(needle)}); document.getElementById('editor-body').focus();
        const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + ${needle.length}); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
      await sleep(250);
    };
    const scrollClick = async (sel: string) => { await js(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`); await sleep(150); await realClick(sel); };
    const mentionRows = () => js<{ text: string; id: string }[]>(`[...document.querySelectorAll('#editor-body .lore-mention')].map(x => ({ text: x.textContent, id: x.dataset.loreId }))`);
    const mentionNodes = (title: string): { loreId: string; text: string }[] => {
      const out: { loreId: string; text: string }[] = [];
      const walk = (n: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }): void => {
        if (n.type === 'loreMention') out.push({ loreId: String(n.attrs?.loreId), text: String(n.attrs?.text) });
        for (const c of (n.content ?? []) as (typeof n)[]) walk(c);
      };
      walk(store.documents.get(docId(title)).editorJson);
      return out;
    };
    const refreshLore = async () => { await js(`window.dispatchEvent(new Event('focus'))`); await sleep(500); };
    const rowChecked = (label: string) => js<boolean>(`[...document.querySelectorAll('[data-testid="replace-dialog"] .rep-doc input[type=checkbox]')].find(c => c.getAttribute('aria-label').includes(${JSON.stringify(label)}))?.checked ?? false`);
    const pickMention = async (index: number) => {
      const c = await js<{ x: number; y: number }>(`(() => { const r = document.querySelectorAll('#editor-body .lore-mention')[${index}].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await mouseClick(c.x, c.y);
      await must(`document.querySelector('[data-testid="mention-panel"]')`, 'the mention panel', 5000);
    };

    if (phase === 'm10') {
      check('no recovery dialog after a clean close', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
      const chapter = store.documents.outline(pid).find((o) => o.title === 'Chapter 1')!;
      const corvin = store.lore.create({ projectId: pid, type: 'character', title: 'Corvin Ash', aliases: ['Corvin', 'the Gatekeeper'], body: 'Keeps the lower gate.' });
      store.lore.create({ projectId: pid, type: 'place', title: 'Corvin Hill', aliases: ['Corvin'] });
      const p = (...c: unknown[]) => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c });
      const tx = (s: string) => ({ type: 'text', text: s });
      const mk = (title: string, ...paras: unknown[]) => store.documents.create({ projectId: pid, kind: 'scene', parentId: chapter.id, title, editorJson: { type: 'doc', content: paras } as never });
      mk('Gate Notes', p(tx('The Archivist of the Lower Gate kept the ledger.')), p(tx('The Gatekeeper opened the gate and Corvin Ash waited. Corvin walked.')), p(tx('Late '), mentionNode(corvin.id, 'the Gatekeeper'), tx(' returned.')));
      mk('Gate Watch', p(tx('Late '), mentionNode(corvin.id, 'Corvin'), tx(' lit the lamp.')), p(tx('Then Corvin Ash spoke.')));
      mk('Gate Ledger', p(mentionNode(corvin.id, 'Corvin'), tx(' signed the ledger.')));
      const notesRev = drev('Gate Notes');

      check('Writing Hall opens', await openWriting());
      await selectDoc('Gate Notes');
      await must(`document.querySelectorAll('#editor-body > p').length === 3`, 'the three paragraphs of Gate Notes', 8000);

      // ---- Create lore from selection ----
      check('with nothing selected both selection actions are disabled', (await btnDisabled('create-lore-from-selection')) && (await btnDisabled('append-selection-to-lore')));
      const quote1 = 'The Archivist of the Lower Gate';
      await selectText(0, quote1);
      check('selecting words enables both actions', await until(`!document.querySelector('[data-action="create-lore-from-selection"]').disabled && !document.querySelector('[data-action="append-selection-to-lore"]').disabled`, 4000));
      const before = loreCount();
      await realClick('[data-action="create-lore-from-selection"]');
      check('the create dialog opens', await until(`document.querySelector('[data-testid="create-lore-dialog"][open]')`, 6000));
      const d1 = await js<{ title: string; body: string; types: string[]; focus: string }>(`(() => ({ title: document.getElementById('sel-create-name').value, body: document.getElementById('sel-create-body').value, types: [...document.getElementById('sel-create-type').options].map(o => o.value), focus: document.activeElement?.id }))()`);
      check('the title and the description are prefilled from the selection, a custom type is offered, and the title has focus', d1.title === quote1 && d1.body === quote1 && d1.types.includes('custom') && d1.focus === 'sel-create-name', d1);
      check('nothing is created while the dialog is open', loreCount() === before && evidenceCount() === 0);
      await js(`[...document.querySelectorAll('[data-testid="create-lore-dialog"] button')].find(b => b.textContent === 'Cancel').click()`);
      check('Cancel closes the dialog and creates nothing', await until(`!document.querySelector('[data-testid="create-lore-dialog"][open]')`, 4000) && loreCount() === before && evidenceCount() === 0);
      check('focus returns to the editor and the selection is kept', await until(`document.activeElement?.id === 'editor-body' && getSelection().toString() === ${JSON.stringify(quote1)}`, 4000), await js<string>(`document.activeElement?.id + '|' + getSelection().toString()`));
      await key('L', ['control', 'shift']);
      check('Ctrl+Shift+L opens the same dialog from the keyboard', await until(`document.querySelector('[data-testid="create-lore-dialog"][open]')`, 6000));
      await setField('#sel-create-name', 'Archivist of the Gate');
      await js(`(() => { const s = document.getElementById('sel-create-type'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'custom'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await must(`document.getElementById('sel-create-custom')`, 'the custom type field', 4000);
      await setField('#sel-create-custom', 'Office');
      await setField('#sel-create-aliases', 'Archivist, Keeper of Ledgers');
      await setField('#sel-create-body', quote1 + ' Keeps the ledger.');
      await shot('create-dialog');
      await js(`(() => { const b = document.querySelector('[data-action="confirm-create"]'); b.click(); b.click(); b.click(); })()`); // a triple click
      check('the confirmed entry is shown in the result line', await until(`/Created lore entry “Archivist of the Gate”/.test(document.querySelector('[data-testid="selection-note"]')?.innerText ?? '')`, 8000), await note());
      const arch = loreBy('Archivist of the Gate')!;
      check('exactly one entry was created with the edited fields (title, custom type, aliases, description)', loreCount() === before + 1 && arch.type === 'custom' && arch.customType === 'Office' && arch.aliases.join('|') === 'Archivist|Keeper of Ledgers' && arch.body === quote1 + ' Keeps the ledger.', arch);
      check('a triple click stored one evidence row', evidenceCount() === 1);
      const ev = store.db.prepare('SELECT * FROM lore_quote_evidence').get() as Record<string, unknown>;
      const firstBlock = String(store.documents.get(docId('Gate Notes')).editorJson.content[0]!.attrs!.id);
      check('the provenance holds the document id, revision, block id, offsets and quote', ev.document_id === docId('Gate Notes') && Number(ev.document_revision) === notesRev && ev.block_id === firstBlock && Number(ev.start_offset) === 0 && Number(ev.end_offset) === quote1.length && ev.quote === quote1 && ev.action === 'create', ev);
      check('the entry and the document are linked as evidence', store.links.list('lore', arch.id).some((l) => l.otherId === docId('Gate Notes') && l.evidence));
      check('the document text is untouched by creating lore', dtext('Gate Notes').startsWith(quote1 + ' kept the ledger.') && drev('Gate Notes') === notesRev);

      // The provenance link opens the quote.
      await realClick('[data-action="open-created-lore"]');
      check('the result line opens the new entry in the Lore tab', await until(`/\\/lore$/.test(location.hash) && document.getElementById('lore-title')?.value === 'Archivist of the Gate'`, 10000));
      await must(`document.querySelector('[data-testid="lore-evidence"]')`, 'the quotes panel', 6000);
      const evText = await js<string>(`document.querySelector('[data-testid="lore-evidence"]').innerText`);
      check('the entry lists the quote with its document and says it is where it was', evText.includes(quote1) && evText.includes('Gate Notes') && evText.includes('The passage is where it was'), evText);
      await shot('lore-evidence');
      await js(`document.querySelector('[data-action=\"open-passage\"]').scrollIntoView({ block: 'center' })`); await sleep(200); await realClick('[data-action="open-passage"]');
      check('Open passage lands on the quote in the manuscript with a note naming it', await until(`/\\/manuscript$/.test(location.hash) && document.querySelector('[data-testid="doc-title"]')?.textContent === 'Gate Notes' && /Cited passage: “The Archivist/.test(document.querySelector('[data-testid="citation-landing"]')?.innerText ?? '')`, 12000), await js<string>(`location.hash + '|' + (document.querySelector('[data-testid="citation-landing"]')?.innerText ?? 'none')`));

      // ---- Append selection to lore (opened with a real right click) ----
      const quote2 = 'Corvin Ash waited';
      await must(`document.querySelectorAll('#editor-body > p').length === 3`, 'the paragraphs again', 8000);
      await selectText(1, quote2);
      const c2 = await js<{ x: number; y: number }>(`(() => { const s = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: s.x + s.width / 2, y: s.y + s.height / 2 }; })()`);
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(c2.x), y: Math.round(c2.y) });
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(c2.x), y: Math.round(c2.y), button: 'right', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(c2.x), y: Math.round(c2.y), button: 'right', clickCount: 1 });
      check('a real right click on the selection opens the selection menu', await until(`document.querySelector('[data-testid="selection-menu"]')`, 5000));
      check('the menu is a menu with two items and the first has focus', await js<boolean>(`(() => { const m = document.querySelector('[data-testid="selection-menu"]'); return m.getAttribute('role') === 'menu' && m.querySelectorAll('[role=menuitem]').length === 2 && document.activeElement === m.querySelector('[role=menuitem]'); })()`));
      await key('Escape');
      check('Escape closes the menu and returns to the text', await until(`!document.querySelector('[data-testid="selection-menu"]') && document.activeElement?.id === 'editor-body'`, 3000));
      await key('K', ['control', 'shift']);
      check('Ctrl+Shift+K opens the append dialog', await until(`document.querySelector('[data-testid="append-lore-dialog"][open]')`, 6000));
      const corvinBefore = store.lore.get(corvin.id);
      await setField('#sel-append-search', 'Corvin');
      await must(`document.querySelectorAll('input[name="sel-append-entry"]').length === 2`, 'the two Corvin entries', 5000);
      check('the accessible search lists the matching entries as a radio group', await js<boolean>(`(() => { const f = document.querySelector('.sel-pick'); return f.tagName === 'FIELDSET' && !!f.querySelector('legend') && /2 entries match/.test(document.getElementById('sel-append-count').textContent); })()`));
      check('Append stays disabled until an entry is chosen', await js<boolean>(`document.querySelector('[data-action="confirm-append"]').disabled`));
      await js(`[...document.querySelectorAll('input[name="sel-append-entry"]')].find(r => r.closest('label').textContent.includes('Corvin Ash')).click()`);
      await setField('#sel-append-text', quote2 + ' (seen at the gate)');
      const prev = await js<string>(`document.querySelector('[data-testid="append-preview"]').value`);
      check('the preview shows the whole description after appending', prev === 'Keeps the lower gate.\n\n' + quote2 + ' (seen at the gate)', prev);
      await shot('append-dialog');
      check('nothing has changed yet', store.lore.get(corvin.id).body === corvinBefore.body && store.lore.get(corvin.id).revision === corvinBefore.revision && evidenceCount() === 1);
      await js(`[...document.querySelectorAll('[data-testid="append-lore-dialog"] button')].find(b => b.textContent === 'Cancel').click()`);
      check('Cancel on the append dialog changes nothing', await until(`!document.querySelector('[data-testid="append-lore-dialog"][open]')`, 4000) && store.lore.get(corvin.id).revision === corvinBefore.revision && evidenceCount() === 1);
      await selectText(1, quote2);
      await clickText('.toolbar button', 'Append selection to lore…');
      await must(`document.querySelector('[data-testid="append-lore-dialog"][open]')`, 'the append dialog again', 5000);
      await setField('#sel-append-search', 'Corvin Ash');
      await must(`document.querySelectorAll('input[name="sel-append-entry"]').length === 1`, 'the single match', 5000);
      await js(`document.querySelector('input[name="sel-append-entry"]').click()`);
      await setField('#sel-append-text', quote2 + ' (seen at the gate)');
      await js(`(() => { const b = document.querySelector('[data-action="confirm-append"]'); b.click(); b.click(); })()`);
      check('the result line says what was appended', await until(`/Appended the selected text to “Corvin Ash”/.test(document.querySelector('[data-testid="selection-note"]')?.innerText ?? '')`, 8000), await note());
      const cAfter = store.lore.get(corvin.id);
      check('the entry description ends with the confirmed text and its revision moved once', cAfter.body === 'Keeps the lower gate.\n\n' + quote2 + ' (seen at the gate)' && cAfter.revision === corvinBefore.revision + 1, [cAfter.body, cAfter.revision]);
      check('a second evidence row records the appended quote; a double click made only one', evidenceCount() === 2 && store.evidence.list(corvin.id).length === 1 && store.evidence.list(corvin.id)[0]!.anchor.quote === quote2);

      // ---- Also turn the selection into a mention (explicit, default off) ----
      await selectText(0, 'Lower Gate');
      await clickText('.toolbar button', 'Create lore from selection');
      await must(`document.querySelector('[data-testid="create-lore-dialog"][open]')`, 'the create dialog', 5000);
      check('the mention option is off by default and available for plain text', await js<boolean>(`(() => { const c = document.getElementById('sel-create-mention'); return !c.checked && !c.disabled; })()`));
      const textBefore = dtext('Gate Notes');
      await js(`document.getElementById('sel-create-mention').click()`);
      await js(`document.querySelector('[data-action="confirm-create"]').click()`);
      check('the mention is inserted and the result line says so', await until(`/is now a mention of it/.test(document.querySelector('[data-testid="selection-note"]')?.innerText ?? '') && document.querySelectorAll('#editor-body > p')[0].querySelector('.lore-mention')`, 8000), await note());
      check('the mention keeps the selected words as its written text and points at the new entry', (await mentionRows()).some((m) => m.text === 'Lower Gate' && m.id === loreBy('Lower Gate')!.id), await mentionRows());
      check('autosave stores the mention without changing the text', (await savedNow()) && mentionNodes('Gate Notes').some((n) => n.text === 'Lower Gate') && dtext('Gate Notes') === textBefore);
      await clickText('.toolbar button', 'Undo');
      check('editor Undo takes the mention back and keeps the entry', await until(`!document.querySelector('#editor-body > p .lore-mention') || [...document.querySelectorAll('#editor-body > p')][0].querySelectorAll('.lore-mention').length === 0`, 4000) && !!loreBy('Lower Gate'), await mentionRows());
      check('the text is the same again after Undo', await savedNow() && dtext('Gate Notes') === textBefore && mentionNodes('Gate Notes').every((n) => n.text !== 'Lower Gate'));

      // ---- Replace-all: use the canonical name ----
      await selectDoc('Gate Watch');
      await must(`document.querySelectorAll('#editor-body .lore-mention').length === 1`, 'the mention of Gate Watch', 8000);
      await refreshLore();
      await focusEnd();
      await typeKeys(' UNSAVED-MARK');
      const st = await js<string>(`document.getElementById('topbar-save-state')?.dataset.saveState ?? 'none'`);
      check('the typed text is still unsaved when the replace-all starts (this is the case under test)', st === 'dirty' || st === 'saving', st);
      await pickMention(0);
      await realClick('[data-action="mention-use-canonical"]');
      await must(`document.querySelector('[data-testid="replace-summary"]')`, 'the replace preview', 12000);
      check('the preview opened after the unsaved text was saved first', dtext('Gate Watch').includes('UNSAVED-MARK'), dtext('Gate Watch'));
      const sum = await js<string>(`document.querySelector('[data-testid="replace-summary"]').innerText`);
      check('the preview counts every change across documents', /3 changes in 3 documents/.test(sum), sum);
      const rows = await js<string[]>(`[...document.querySelectorAll('[data-testid="replace-dialog"] .rep-doc li')].map(li => li.innerText.replace(/\\s+/g, ' '))`);
      check('each change shows its document, the words before and after, with context', rows.length === 3 && rows.some((r) => r.includes('Late') && r.includes('Corvin') && r.includes('Corvin Ash') && r.includes('lit the lamp')), rows);
      await shot('replace-preview');
      const wBefore = { watch: drev('Gate Watch'), notes: drev('Gate Notes'), ledger: drev('Gate Ledger') };
      await js(`[...document.querySelectorAll('[data-testid="replace-dialog"] .rep-doc input[type=checkbox]')].find(c => c.getAttribute('aria-label').includes('Gate Ledger')).click()`);
      check('excluding an item updates the count and leaves the other items included', await until(`/2 changes in 2 documents/.test(document.querySelector('[data-testid="replace-summary"]').innerText)`, 3000) && !(await rowChecked('Gate Ledger')) && (await rowChecked('Gate Watch')) && (await rowChecked('Gate Notes')), await js<string>(`document.querySelector('[data-testid="replace-summary"]').innerText`));
      check('nothing is written by the preview', drev('Gate Notes') === wBefore.notes && drev('Gate Ledger') === wBefore.ledger && batchCount() === 0);
      await scrollClick('[data-action="replace-apply"]');
      check('Apply reports the result', await until(`document.querySelector('[data-testid="replace-applied"]')`, 12000), await js<string>(`document.querySelector('[data-testid="replace-error"]')?.innerText ?? 'no result'`));
      check('both included documents changed in one batch and the excluded one did not', dtext('Gate Watch') === 'Late Corvin Ash lit the lamp.\nThen Corvin Ash spoke. UNSAVED-MARK' && dtext('Gate Notes').includes('Late Corvin Ash returned.') && dtext('Gate Ledger') === 'Corvin signed the ledger.' && batchCount() === 1 && drev('Gate Ledger') === wBefore.ledger, [dtext('Gate Watch'), dtext('Gate Notes'), dtext('Gate Ledger')]);
      check('the mentions still point at the entry and the entry was not renamed', mentionNodes('Gate Watch').every((n) => n.loreId === corvin.id && n.text === 'Corvin Ash') && store.lore.get(corvin.id).title === 'Corvin Ash');
      check('the open editor shows the new text and still holds the typed text', await until(`/Late Corvin Ash lit the lamp/.test(document.getElementById('editor-body')?.innerText ?? '') && /UNSAVED-MARK/.test(document.getElementById('editor-body').innerText)`, 8000), await editorText());
      await js(`document.querySelector('[data-action="replace-undo"]').click()`);
      check('one Undo puts every changed document back', await until(`/Put back 2 documents/.test(document.querySelector('[data-testid="replace-undone"]')?.innerText ?? '')`, 10000) && dtext('Gate Watch') === 'Late Corvin lit the lamp.\nThen Corvin Ash spoke. UNSAVED-MARK' && dtext('Gate Notes').includes('Late the Gatekeeper returned.'), [dtext('Gate Watch'), dtext('Gate Notes')]);
      await js(`document.querySelector('[data-action="replace-close"]').click()`);
      check('closing the dialog leaves no undo line (nothing left to put back)', await until(`!document.querySelector('[data-testid="replace-dialog"][open]') && !document.querySelector('[data-testid="replace-strip"]')`, 5000));

      // Apply again for all three, then edit one document afterwards: Undo must refuse that one only.
      await must(`document.querySelectorAll('#editor-body .lore-mention').length === 1`, 'the mention again', 8000);
      await pickMention(0);
      await realClick('[data-action="mention-use-canonical"]');
      await must(`document.querySelector('[data-testid="replace-summary"]') && /3 changes in 3 documents/.test(document.querySelector('[data-testid="replace-summary"]').innerText)`, 'the second preview', 12000);
      await scrollClick('[data-action="replace-apply"]');
      await must(`document.querySelector('[data-testid="replace-applied"]')`, 'the second apply', 12000);
      await js(`document.querySelector('[data-action="replace-close"]').click()`);
      check('the last replace-all is offered for Undo in the editor column', await until(`/3 changes in 3 documents/.test(document.querySelector('[data-testid="replace-strip"]')?.innerText ?? '')`, 6000), await js<string>(`document.querySelector('[data-testid="replace-strip"]')?.innerText ?? 'none'`));
      await selectDoc('Gate Ledger');
      await must(`document.querySelector('#editor-body .lore-mention')`, 'the ledger mention', 6000);
      await focusEnd();
      await typeKeys(' EDITED-AFTER');
      check('the later edit is saved', await savedNow() && dtext('Gate Ledger').includes('EDITED-AFTER'));
      await scrollClick('[data-action="replace-strip-undo"]');
      await must(`document.querySelector('[data-testid="replace-strip-result"]')`, 'the undo result', 12000);
      const ur = await js<string>(`document.querySelector('[data-testid="replace-strip-result"]').innerText`);
      check('Undo restores the untouched documents and refuses the edited one with a reason', /Put back 2 documents/.test(ur) && /Gate Ledger/.test(ur) && /edited after the replacement/.test(ur), ur);
      check('the edited document keeps the later text and the replaced name (not clobbered)', dtext('Gate Ledger') === 'Corvin Ash signed the ledger. EDITED-AFTER' && dtext('Gate Watch').includes('Late Corvin lit the lamp.') && dtext('Gate Notes').includes('Late the Gatekeeper returned.'), [dtext('Gate Ledger'), dtext('Gate Watch')]);
      await shot('replace-undo-refused');
      await js(`document.querySelector('[data-testid="replace-strip-result"] button').click()`);

      // ---- Replace-all: rename plain text; leave it applied for the restart ----
      await selectDoc('Gate Watch');
      await must(`document.querySelectorAll('#editor-body .lore-mention').length === 1`, 'the mention of Gate Watch', 8000);
      await pickMention(0);
      await realClick('[data-action="mention-rename-text"]');
      await must(`document.getElementById('replace-with')`, 'the rename field', 8000);
      check('the rename field starts with the entry name and nothing is previewed yet', (await js<string>(`document.getElementById('replace-with').value`)) === 'Corvin Ash' && !(await js<boolean>(`!!document.querySelector('[data-testid="replace-summary"]')`)));
      await setField('#replace-with', 'Corvin Vale');
      await scrollClick('[data-action="replace-preview"]');
      await must(`document.querySelector('[data-testid="replace-summary"]')`, 'the text preview', 12000);
      const amb = await js<string>(`document.querySelector('[data-testid="replace-ambiguous"]')?.innerText ?? ''`);
      check('the ambiguous “Corvin” (also a place) is listed and not changed', /Corvin Hill/.test(amb) && /Not changed/.test(amb), amb);
      const rows2 = await js<string[]>(`[...document.querySelectorAll('[data-testid="replace-dialog"] .rep-doc li')].map(li => li.innerText.replace(/\\s+/g, ' '))`);
      check('the plain-text occurrences of the name and an alias are listed (explicit mentions are not)', rows2.length === 3 && rows2.some((r) => r.includes('Gatekeeper')) && rows2.filter((r) => r.includes('Corvin Ash')).length >= 2, rows2);
      await shot('replace-text-preview');
      await js(`[...document.querySelectorAll('[data-testid="replace-dialog"] .rep-doc input[type=checkbox]')].find(c => c.getAttribute('aria-label').includes('Gatekeeper')).click()`);
      await scrollClick('[data-action="replace-apply"]');
      await must(`document.querySelector('[data-testid="replace-applied"]')`, 'the text apply', 12000);
      check('only the included plain-text spans changed; the excluded alias, the ambiguous word and every mention stayed', dtext('Gate Notes') === 'The Archivist of the Lower Gate kept the ledger.\nThe Gatekeeper opened the gate and Corvin Vale waited. Corvin walked.\nLate the Gatekeeper returned.' && dtext('Gate Watch') === 'Late Corvin lit the lamp.\nThen Corvin Vale spoke. UNSAVED-MARK', [dtext('Gate Notes'), dtext('Gate Watch')]);
      check('the entry itself still has its old name', store.lore.get(corvin.id).title === 'Corvin Ash' && batchCount() === 3);
      await js(`document.querySelector('[data-action="replace-close"]').click()`);
      await must(`!document.querySelector('[data-testid="replace-dialog"][open]') && document.querySelector('[data-testid="replace-strip"]')`, 'the undo line', 6000);
      check('autosave is idle and the word counts equal the saved documents', await savedNow() && (await js<number>(`Number((document.querySelector('[data-testid="word-count"]')?.textContent ?? '').replace(/[^0-9]/g, ''))`)) === store.documents.get(docId('Gate Watch')).wordCount);
    }

    if (phase === 'm11') {
      check('no recovery dialog after the restart', !(await js<boolean>(`!!document.querySelector('dialog.recovery')`)));
      const arch = loreBy('Archivist of the Gate')!;
      const corvin = loreBy('Corvin Ash')!;
      check('the created and appended lore, the evidence rows and the journal survived the restart', !!arch && evidenceCount() === 3 && batchCount() === 3 && corvin.body === 'Keeps the lower gate.\n\nCorvin Ash waited (seen at the gate)', [evidenceCount(), batchCount(), corvin.body]);
      check('the replaced text survived the restart', dtext('Gate Watch') === 'Late Corvin lit the lamp.\nThen Corvin Vale spoke. UNSAVED-MARK' && dtext('Gate Ledger') === 'Corvin Ash signed the ledger. EDITED-AFTER');
      check('Writing Hall opens', await openWriting());
      await selectDoc('Gate Watch');
      await must(`document.querySelector('[data-testid="replace-strip"]')`, 'the undo line after the restart', 10000);
      const strip = await js<string>(`document.querySelector('[data-testid="replace-strip"]').innerText`);
      check('the last replace-all is still offered for Undo after the restart', /Corvin Ash/.test(strip) && /2 changes in 2 documents/.test(strip), strip);
      const words = Number((await js<string>(`document.querySelector('[data-testid="word-count"]')?.textContent ?? ''`)).replace(/[^0-9]/g, ''));
      check('the word count shown equals the stored count of the replaced document', words === store.documents.get(docId('Gate Watch')).wordCount, [words, store.documents.get(docId('Gate Watch')).wordCount]);
      // The provenance link still opens the quote after the restart.
      await js(`document.getElementById('tab-lore').click()`);
      await must(`/\\/lore$/.test(location.hash) && document.querySelector('[data-testid="lore-view"]')`, 'the Lore tab', 8000);
      await js(`document.querySelector('[data-lore-id="${arch.id}"]').click()`);
      await must(`document.querySelector('[data-testid="lore-evidence"]')`, 'the quotes after the restart', 8000);
      await js(`document.querySelector('[data-action=\"open-passage\"]').scrollIntoView({ block: 'center' })`); await sleep(200); await realClick('[data-action="open-passage"]');
      check('after the restart Open passage still lands on the quote', await until(`/\\/manuscript$/.test(location.hash) && document.querySelector('[data-testid="doc-title"]')?.textContent === 'Gate Notes' && /Cited passage: “The Archivist/.test(document.querySelector('[data-testid="citation-landing"]')?.innerText ?? '')`, 12000), await js<string>(`location.hash + '|' + (document.querySelector('[data-testid="citation-landing"]')?.innerText ?? 'none')`));
      await shot('after-restart');
      await selectDoc('Gate Watch');
      await must(`document.querySelector('[data-action="replace-strip-undo"]')`, 'the undo button', 8000);
      await scrollClick('[data-action="replace-strip-undo"]');
      await must(`document.querySelector('[data-testid="replace-strip-result"]')`, 'the undo result', 12000);
      check('Undo after the restart puts both documents back', /Put back 2 documents/.test(await js<string>(`document.querySelector('[data-testid="replace-strip-result"]').innerText`)) && dtext('Gate Watch') === 'Late Corvin lit the lamp.\nThen Corvin Ash spoke. UNSAVED-MARK' && dtext('Gate Notes').includes('and Corvin Ash waited.'), [dtext('Gate Watch'), dtext('Gate Notes')]);
      check('the open editor shows the restored text', await until(`/Then Corvin Ash spoke/.test(document.getElementById('editor-body')?.innerText ?? '')`, 8000), await editorText());
      await js(`document.querySelector('[data-testid="replace-strip-result"] button')?.click()`);
      check('after dismissing the result there is no undo line left', await until(`!document.querySelector('[data-testid="replace-strip"]') && !document.querySelector('[data-testid="replace-strip-result"]')`, 5000));
      // Exports use the saved text.
      assertSmokeDataDir(ctx.isolatedDataDir);
      const outDir = join(dirname(resolve(ctx.isolatedDataDir)), 'm11-export');
      mkdirSync(outDir, { recursive: true });
      ctx.exportPicker.pick = async (format) => join(outDir, `replace.${format}`);
      await realClick('[data-action="export-docx"]');
      check('DOCX export succeeds', await until(`document.querySelector('[data-testid="export-status"][data-state="succeeded"]') && /replace\\.docx/.test(document.querySelector('[data-testid="export-status"]')?.innerText ?? '')`, 25000), await js<string>(`document.querySelector('[data-testid="export-status"]')?.innerText ?? 'none'`));
      const docxText = JSON.stringify((await convertDocx(join(outDir, 'replace.docx'))).blocks);
      check('the DOCX has the replaced canonical name in the ledger and the restored text elsewhere', docxText.includes('Corvin Ash signed the ledger. EDITED-AFTER') && docxText.includes('Then Corvin Ash spoke. UNSAVED-MARK') && !docxText.includes('Corvin Vale'));
    }
  }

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
      await revealTarget(s);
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
      if (s0.projects.length !== 0 || s0.openDialogs !== 0 || s0.drafts !== 0 || s0.lore + s0.notes + s0.links + s0.promotions + s0.sceneNotes !== 0 || s0.trigger || !['', '#', '#/academy', '#/library'].includes(s0.route)) {
        throw new Error('l1 needs a fresh data directory on the Academy with no dialog and no lore records, found ' + JSON.stringify(s0));
      }
      assertSmokeDataDir(ctx.isolatedDataDir);

      // ---- project and a scene to link to ----
      await openPicker(() => navigateSmoke(win, 'writing'), 'clicking Captain’s Quarters');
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
      check('the save indicator is not showing unsaved or failed (the hub has no top bar, so it may be absent)', await until(`(() => { const e = document.getElementById('topbar-save-state'); return !e || e.dataset.saveState === 'saved'; })()`, 6000), await topSave());
      check('the promotion kept the old note revision as provenance (the note changed after promoting)', store.promotions.forNote(note0.id)[0]!.noteRevision === note0.revision && store.notes.get(note0.id).revision > note0.revision);
      await navigateSmoke(win, 'writing');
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
      await navigateSmoke(win, 'writing');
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

      await navigateSmoke(win, 'writing');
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
      await navigateSmoke(win, 'writing');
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
