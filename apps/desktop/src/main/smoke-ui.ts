// Automated UI smoke checks driven through real input events. Only used when NOCTURNE_SMOKE=1.
import { BrowserWindow, session } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExportFormat } from '@nocturne/domain';
import type { ImportService, PdfRunner, StagingService } from '@nocturne/documents';
import type { ChatService, KnowledgeService } from '@nocturne/ai';
import type { Store } from '@nocturne/storage';
import type { CloseGuard } from './close-guard';
import type { createCommands } from './commands';
import { runAssistantSmoke } from './smoke-assistant';
import { runCaptureSmoke } from './smoke-capture';
import { runDocxSmoke } from './smoke-docx';
import { runGroveSmoke } from './smoke-grove';
import { runKnowledgeSmoke } from './smoke-knowledge';
import type { GroveRuntime } from './grove';
import type { ExternalLinkGate } from './external-links';
import { runLibrarySmoke } from './smoke-library';
import { runManuscriptSmoke } from './smoke-manuscript';
import { runPdfSmoke } from './smoke-pdf';
import { runStagingSmoke } from './smoke-staging';
import { runTowerSmoke } from './smoke-tower';
import { runReaderSmoke } from './smoke-reader';
import { ensureWindowFocus } from './smoke-diag';
import { navigateSmoke } from './smoke-navigation';
import { runBrigRefugeSmoke, runSceneArrivalSmoke } from './smoke-scene-arrival';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `isolatedDataDir` is the temp data directory validated by smoke-guard; failure injection is refused for any other store. */
export interface SmokeContext {
  store: Store;
  closeGuard: CloseGuard;
  isolatedDataDir: string;
  imports: ImportService;
  /** The smoke test sets pick to return fixed file paths in place of the native picker. */
  importPicker: { pick: () => Promise<string[]> };
  /** The smoke test sets pick to return a fixed folder or file in place of the native import-staging picker. */
  stagingPicker: { pick: (mode: 'folder' | 'file') => Promise<string | null> };
  /** The import-staging service, so the smoke phases can check what is held in memory and what survives a restart. */
  staging: StagingService;
  /** The smoke test sets pick to return a fixed destination in place of the native Save dialog. */
  exportPicker: { pick: (format: ExportFormat, suggestedName: string) => Promise<string | null> };
  /** The PDF worker supervisor, so the PDF phases can check that cancelled work leaves no worker thread behind. */
  pdfRunner: PdfRunner;
  /** The command table behind IPC. Smoke phases may wrap one entry to inject a failure, only after assertSmokeDataDir (see smoke-grove.ts); nothing in a normal run touches it. */
  commands: ReturnType<typeof createCommands>;
  /** Connections, assistants and the connection tester (the smoke phases g1/g2 read what the UI stored and check the service rules directly). */
  grove: GroveRuntime;
  /** Assistance (Task 13a) and retrieval, for the smoke phases that check what the UI stored and what the services refused. */
  chat: ChatService;
  knowledge: KnowledgeService;
  /** The gate behind every "open in browser" request. Smoke phases swap its opener for a recorder, so no browser is opened. */
  externalLinks: ExternalLinkGate;
}

/** An exception inside a phase must not hide the checks that already ran (an earlier version lost them, so a failure report said nothing about what had passed). */
export async function runUiSmoke(win: BrowserWindow, phase: string, ctx: SmokeContext): Promise<Check[]> {
  const checks: Check[] = [];
  try {
    return await runUiSmokeInner(win, phase, ctx, checks);
  } catch (e) {
    checks.push({ name: `[${phase}] phase ran to the end without an exception`, ok: false, detail: String(e) });
    return checks;
  }
}

async function runUiSmokeInner(win: BrowserWindow, phase: string, ctx: SmokeContext, checks: Check[]): Promise<Check[]> {
  // Arrival checks must see Board -> ship; the common bootstrap below opens the Library first.
  if (phase === 'v1') return runSceneArrivalSmoke(win, ctx, checks);
  if (phase === 'b1') return runBrigRefugeSmoke(win, ctx, checks);
  const shots = process.env.NOCTURNE_SHOT_DIR;
  if (shots) mkdirSync(shots, { recursive: true });
  const wc = win.webContents;
  const js = <T = unknown>(code: string): Promise<T> => wc.executeJavaScript(code) as Promise<T>;
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name: `[${phase}] ${name}`, ok, detail });
  const until = async (code: string, ms = 15000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js<boolean>(`!!(${code})`)) return true;
      await sleep(100);
    }
    return false;
  };
  const shot = async (name: string) => {
    if (!shots) return;
    const img = await wc.capturePage();
    writeFileSync(join(shots, `${phase}-${name}.png`), img.toPNG());
  };
  const mouse = async (x: number, y: number, click = false) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    if (click) {
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    }
    await sleep(120);
  };
  const key = async (keyCode: string) => {
    await ensureWindowFocus(win);
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(120);
  };
  const center = (sel: string) => js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const hash = () => js<string>('location.hash');
  /**
   * Resizes the window, then waits for the real condition: the viewport has the requested size and the stage
   * rectangle has not changed for 4 consecutive animation frames. Throws if that never happens.
   */
  const resizeTo = async (w: number, h: number) => {
    win.setContentSize(w, h);
    const r = await js<{ ok: boolean; iw: number; ih: number }>(`new Promise((resolve) => {
      const deadline = performance.now() + 8000;
      let last = '', same = 0;
      const tick = () => {
        const s = document.querySelector('.stage')?.getBoundingClientRect();
        const sig = s ? [innerWidth, innerHeight, s.x, s.y, s.width, s.height].join(',') : '';
        same = sig && sig === last ? same + 1 : 0;
        last = sig;
        if (innerWidth === ${w} && innerHeight === ${h} && same >= 4) return resolve({ ok: true, iw: innerWidth, ih: innerHeight });
        if (performance.now() > deadline) return resolve({ ok: false, iw: innerWidth, ih: innerHeight });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })`);
    if (!r.ok) throw new Error(`Window did not settle at ${w}x${h}; viewport is ${r.iw}x${r.ih}`);
  };
  /** Moves the pointer onto a building and waits until the page shows exactly that building as active. */
  const hoverRoom = async (room: string) => {
    const p = await stagePoint(...POINTS[room]!);
    await mouse(p.x, p.y);
    const ok = await until(`(() => { const a = [...document.querySelectorAll('.glow.active')].map(g => g.dataset.room); return a.length === 1 && a[0] === ${JSON.stringify(room)} && document.querySelector('.role-card')?.dataset.room === ${JSON.stringify(room)}; })()`, 3000);
    // When the hover did not show, record what the page saw at that point: what is under the pointer, the stage box, the
    // viewport and focus, and the latest pointer events. This is what a later failure report needs to say anything useful.
    const state = ok ? undefined : await js(`(() => { const e = document.elementFromPoint(${Math.round(p.x)}, ${Math.round(p.y)}); const s = document.querySelector('.stage')?.getBoundingClientRect();
      return { underPointer: e ? (e.tagName + '.' + (e.className?.baseVal ?? e.className) + '[' + (e.dataset?.destination ?? e.dataset?.room ?? '') + ']') : null,
        stage: s ? [Math.round(s.x), Math.round(s.y), Math.round(s.width), Math.round(s.height)] : null, viewport: [innerWidth, innerHeight], hasFocus: document.hasFocus(),
        sceneStatus: document.querySelector('.statusbar')?.dataset.sceneStatus, active: [...document.querySelectorAll('.glow.active')].map(g => g.dataset.room),
        card: document.querySelector('.role-card')?.dataset.room ?? null, lastEvents: (window.__trace || []).slice(-10) }; })()`);
    return { ok, at: [Math.round(p.x), Math.round(p.y)], state };
  };
  const activeDesc = () => js<string>(`(() => { const a = document.activeElement; return (a?.id || '') + '|' + (a?.dataset?.destination || '') + '|' + (a?.tagName || ''); })()`);
  const stagePoint = (fx: number, fy: number) =>
    js<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.stage').getBoundingClientRect(); return { x: r.x + r.width * ${fx}, y: r.y + r.height * ${fy}, w: r.width, h: r.height }; })()`);
  const activeRooms = () => js<string[]>(`[...document.querySelectorAll('.glow.active')].map(g => g.dataset.room)`);
  const cardText = () => js<string>(`document.querySelector('.role-card')?.textContent ?? ''`);
  const POINTS: Record<string, [number, number]> = { library: [0.15, 0.55], writing: [0.48, 0.58], tower: [0.84, 0.3], grove: [0.83, 0.76] };
  const NAMES: Record<string, string> = { library: 'Library', writing: 'Writing Hall', tower: 'Astronomy Tower', grove: 'Grove' };

  if (phase === 'noart') {
    // Art failure: block every PNG request. Text navigation must still work (AC03, A10).
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/*.png', 'file:///*.png'] }, (_d, cb) => cb({ cancel: true }));
    await wc.reloadIgnoringCache();
    check('fallback navigation appears when artwork cannot load', await until(`document.querySelector('.art-fallback')`));
    await shot('fallback');
    check('top-bar section buttons remain available', await js<boolean>(`document.querySelectorAll('.sections button').length === 4`));
    await js(`document.querySelector('.art-fallback [data-destination="library"]').click()`);
    check('fallback button opens the Library', await until(`location.hash === '#/library'`));
    return checks;
  }

  check('window has OS focus (focus events are real)', await until('document.hasFocus()', 5000));
  // The Academy scene (and its .statusbar) was replaced by the Plunder & Prose opening and hub. Ready now means the opening or the hub or the shell is on screen.
  check('app ready (opening, hub or shell)', await until(`!!document.querySelector('.story-opening, .opening-entry, .story-hub, .shell')`, 30000), await js(`document.body.innerText.slice(0, 120)`));
  await sleep(400);
  // Follow the visible Board the ship button and real room hotspot; no old animation API or legacy top-bar navigation.
  const startedAtOpening=await js<boolean>(`!!document.querySelector('.opening-board, .opening-entry button')`);
  // Recovery deliberately blocks the opening/hub until the user chooses. Let
  // its dedicated phase inspect and resolve that modal before any navigation.
  const recovering=await js<boolean>(`!!document.querySelector('dialog.recovery[open], dialog.record-recovery[open]')`);
  if (!recovering && (startedAtOpening || await js<boolean>(`!!document.querySelector('.story-hub')`))) {
    await navigateSmoke(win, 'library');
    const opened=await until(`!!document.querySelector('.hold-topbar .academy-button')`, 10000);
    if(startedAtOpening)check('the visible opening entry leads through the ship into a workspace',opened);
    check('ship navigation opens a workspace with Return to ship and its navigation menu', opened);
    if(!opened)throw new Error('The ship navigation did not open its reading workspace.');
  }

  if (phase === 's1' || phase === 's2') {
    try { return await runAssistantSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 't1' || phase === 't2') {
    try { return await runTowerSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'k1' || phase === 'k2') {
    try { return await runCaptureSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'g3') {
    try { return await runKnowledgeSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'g1' || phase === 'g2') {
    try { return await runGroveSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'n1' || phase === 'n2') {
    try { return await runStagingSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'd1' || phase === 'd2') {
    try { return await runDocxSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'p1' || phase === 'p2') {
    try { return await runPdfSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase === 'r1' || phase === 'r2' || phase === 'c1' || phase === 'c2' || phase === 'c3') {
    try { return await runReaderSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase.startsWith('i')) {
    try { return await runLibrarySmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }
  if (phase.startsWith('m') || phase.startsWith('l')) {
    try { return await runManuscriptSmoke(win, phase, ctx, checks); } catch (e) { check('phase ran to the end without an exception', false, String(e)); return checks; }
  }

  if (phase === 'a') {
    // Event trace so a failing hover/focus check can show the order of pointer and focus events that led to it.
    await js(`(() => { window.__trace = []; const t0 = performance.now(); const rec = (e) => { const d = e.target?.dataset?.destination ?? e.target?.className?.baseVal ?? e.target?.tagName; window.__trace.push([Math.round(performance.now() - t0), e.type, String(d), e.clientX ?? '', e.clientY ?? '', e.isTrusted]); if (window.__trace.length > 400) window.__trace.shift(); }; for (const n of ['pointerover', 'pointerout', 'pointermove', 'focusin', 'focusout']) document.addEventListener(n, rec, true); })()`);
    await resizeTo(1440, 900);
    await shot('academy-1440x900');

    // Hover: only the hovered building glows, card appears, leaving clears it (AC01).
    for (const room of Object.keys(POINTS)) {
      const hv = await hoverRoom(room);
      check(`hover ${room} activates only ${room}`, JSON.stringify(await activeRooms()) === JSON.stringify([room]), { rooms: await activeRooms(), at: hv.at, state: hv.state });
      check(`hover ${room} shows its role card`, (await cardText()).includes(NAMES[room]!), { card: await cardText(), state: hv.state });
      check(`hover ${room} does not navigate`, (await hash()) === '' || (await hash()) === '#/academy' || (await hash()) === '#', await hash());
    }
    const sky = await stagePoint(0.5, 0.04);
    await mouse(sky.x, sky.y);
    check('leaving buildings clears highlight and card', (await activeRooms()).length === 0 && (await cardText()) === '');
    const wp = await stagePoint(...POINTS.writing!);
    await mouse(wp.x, wp.y);
    await shot('hover-writing');

    // Hit testing at other window sizes (AC03).
    for (const [w, h] of [[1000, 700], [1920, 1080], [960, 1100]] as const) {
      await resizeTo(w, h);
      const s = await stagePoint(0, 0);
      check(`stage keeps 1672:941 aspect at ${w}x${h}`, Math.abs(s.w / s.h - 1672 / 941) < 0.01, { w: s.w, h: s.h });
      const fits = await js<boolean>(`(() => { const r = document.querySelector('.stage').getBoundingClientRect(); return r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.left >= -1; })()`);
      check(`stage fits viewport at ${w}x${h}`, fits);
      for (const room of Object.keys(POINTS)) {
        const hv = await hoverRoom(room);
        check(`${w}x${h}: hover ${room}`, JSON.stringify(await activeRooms()) === JSON.stringify([room]), { rooms: await activeRooms(), at: hv.at, viewport: await js(`[innerWidth, innerHeight]`), trace: await js(`window.__trace.slice(-12)`), state: hv.state });
      }
      await shot(`academy-${w}x${h}`);
    }
    await resizeTo(1440, 900);

    // Keyboard order and Enter (AC02).
    check('no dialog is open before the keyboard steps', await js<boolean>(`!document.querySelector('dialog[open]')`), await js(`({ hash: location.hash, dialog: document.querySelector('dialog[open] h2')?.textContent ?? null, trace: (window.__trace || []).slice(-8) })`));
    await js(`document.activeElement.blur(); document.body.focus()`);
    const seen: string[] = [];
    for (let i = 0; i < 20 && seen.length < 4; i++) {
      await key('Tab');
      const d = (await activeDesc()).split('|')[1]!;
      if (d && !seen.includes(d)) seen.push(d);
    }
    check('Tab order is Library, Writing, Tower, Grove', JSON.stringify(seen) === JSON.stringify(['library', 'writing', 'tower', 'grove']), seen);
    await key('Tab'); await key('Tab');
    // Focus events only exist while the window has OS focus; restore it if another program took it, then wait for the real state.
    await ensureWindowFocus(win);
    await js(`document.querySelector('.hotspot[data-destination="library"]').focus()`);
    const focusShown = await until(`document.activeElement?.dataset?.destination === 'library' && JSON.stringify([...document.querySelectorAll('.glow.active')].map(g => g.dataset.room)) === '["library"]' && document.querySelector('.role-card')?.textContent.includes('Library')`, 3000);
    check('focus shows the same highlight and card', focusShown, { rooms: await activeRooms(), card: await cardText(), active: await activeDesc(), documentHasFocus: await js(`document.hasFocus()`), trace: await js(`window.__trace.slice(-30)`) });
    await shot('focus-library');
    await key('Enter');
    check('Enter opens the Library workspace', await until(`location.hash === '#/library'`), await hash());
    check('focus moves to the workspace heading', await until(`document.activeElement?.id === 'workspace-heading'`), await activeDesc());
    check('workspace heading says Library', (await js<boolean>(`document.getElementById('workspace-heading').textContent.endsWith('Library')`)) === true);
    await shot('library-workspace');

    // Return: Academy button restores focus to the originating building (A05, A08).
    const ac = await center('.academy-button');
    await mouse(ac.x, ac.y, true);
    check('Academy button returns home', await until(`location.hash === '#/academy'`), await hash());
    check('focus returns to the Library building', await until(`document.activeElement?.dataset?.destination === 'library'`), await activeDesc());

    // Every workspace has a visible Academy button.
    for (const r of ['library', 'writing', 'tower', 'grove']) {
      await js(``);
      if (r === 'writing' || r === 'tower') {
        check(`${r} without a project asks for one`, await until(`document.querySelector('dialog[open]')`));
        await js(`[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === 'Cancel').click()`);
        check(`Cancel from ${r} picker stays on the Academy`, (await until(`!document.querySelector('dialog[open]')`)) && ['#/academy', '', '#'].includes(await hash()), await hash());
        continue;
      }
      await until(`document.getElementById('workspace-heading')`);
      const vis = await js<boolean>(`(() => { const b = document.querySelector('.academy-button'); const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility === 'visible'; })()`);
      check(`${r} workspace has a visible Academy button`, vis);
      await js(`document.querySelector('.academy-button').click()`);
      await until(`location.hash === '#/academy'`);
    }

    // Create a project through the real picker (typed input, real clicks), then enter Writing Hall.
    await navigateSmoke(win, 'writing');
    await until(`document.querySelector('dialog[open]')`);
    await js(`document.getElementById('new-project-title').focus()`);
    wc.insertText('Smoke Novel');
    await sleep(150);
    const create = await center('dialog[open] button[type="submit"]');
    await mouse(create.x, create.y, true);
    await mouse(create.x, create.y, true);
    check('project creation opens the Writing Hall manuscript', await until(`/^#\\/writing\\/[0-9a-f-]{36}\\/manuscript$/.test(location.hash)`), await hash());
    check('only one project was created (double click safe)', (await js<number>(`window.nocturne.invoke('project:list').then(r => r.data.length)`)) === 1);
    check('project name shown in the top bar', (await js<string>(`document.querySelector('.project-chip').textContent`)).includes('Smoke Novel'));
    await shot('writing-workspace');

    // Tab context is preserved across leaving and re-entering (A05).
    await js(`document.getElementById('tab-lore').click()`);
    check('Lore tab route', await until(`/\\/lore$/.test(location.hash)`), await hash());
    await js(`document.querySelector('.academy-button').click()`);
    check('home keeps focus origin on Writing Hall', await until(`document.activeElement?.dataset?.destination === 'writing'`), await activeDesc());
    await navigateSmoke(win, 'writing');
    check('re-entering Writing restores the Lore tab', await until(`/\\/lore$/.test(location.hash)`), await hash());
    await navigateSmoke(win, 'grove');
    check('Grove opens with no model configured', await until(`document.getElementById('workspace-heading')?.textContent?.endsWith('Grove') && document.body.textContent.includes('not configured')`));
    await js(`document.getElementById('tab-chat').click()`);
    await until(`location.hash === '#/grove/chat'`);

    // Scene lifecycle: no frame loops survive leaving the Academy or accumulate on revisit (AC16).
    await js(`(() => { window.__raf = new Set(); const r = window.requestAnimationFrame.bind(window), c = window.cancelAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => { const id = r((t) => { window.__raf.delete(id); cb(t); }); window.__raf.add(id); return id; };
      window.cancelAnimationFrame = (id) => { window.__raf.delete(id); c(id); }; })()`);
    for (let i = 0; i < 5; i++) {
      await js(`document.querySelector('.academy-button').click()`);
      await until(`document.querySelector('.stage')`);
      await sleep(500);
      await navigateSmoke(win, 'library');
      await until(`document.getElementById('workspace-heading')?.textContent?.endsWith('Library')`);
      await sleep(400);
    }
    check('no animation frames scheduled while inside a workspace', (await js<number>('window.__raf.size')) === 0, await js<number>('window.__raf.size'));
    await js(`document.querySelector('.academy-button').click()`);
    await sleep(800);
    check('at most one frame loop after 5 round trips', (await js<number>('window.__raf.size')) <= 1, await js<number>('window.__raf.size'));
  }

  if (phase === 'b') {
    // Second process: preferences and room context survive a restart.
    check('project name restored after restart', (await js<string>(`document.querySelector('.project-chip').textContent`)).includes('Smoke Novel'));
    await navigateSmoke(win, 'writing');
    check('Writing Hall context (Lore tab) restored after restart', await until(`/\\/lore$/.test(location.hash)`), await hash());
    await js(`document.querySelector('.academy-button').click()`);
    await until(`document.querySelector('.stage')`);
    await js(`[...document.querySelectorAll('.topbar button')].find(b => b.textContent === 'Preferences').click()`);
    await until(`document.querySelector('dialog[open] #pref-motion')`);
    await js(`(() => { const s = document.getElementById('pref-motion'); s.value = 'on'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(300);
    check('reduced motion applies immediately', await until(`document.querySelector('.shell').dataset.reduced === 'true' && document.querySelector('.statusbar').textContent.includes('Motion reduced')`));
    await shot('reduced-motion-prefs');
    const esc = await js<string>('location.hash');
    await key('Escape');
    check('Escape closes only the dialog and does not navigate', (await until(`!document.querySelector('dialog[open]')`)) && (await hash()) === esc, await hash());
    check('reduced-motion preference is stored', (await js<string>(`window.nocturne.invoke('settings:getAll').then(r => r.data['ui.reducedMotion'])`)) === 'on');
  }
  if (phase === 'c') {
    check('reduced motion setting survives restart', (await js<string>(`document.querySelector('.shell').dataset.reduced`)) === 'true');
    await shot('reduced-motion-restart');
  }
  return checks;
}
