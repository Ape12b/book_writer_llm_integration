// Automated UI smoke checks driven through real input events. Only used when NOCTURNE_SMOKE=1.
import { BrowserWindow, session } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Check = { name: string; ok: boolean; detail?: unknown };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runUiSmoke(win: BrowserWindow, phase: string): Promise<Check[]> {
  const checks: Check[] = [];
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
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    if (click) {
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    }
    await sleep(120);
  };
  const key = async (keyCode: string) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
    await sleep(120);
  };
  const center = (sel: string) => js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const hash = () => js<string>('location.hash');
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
  check('academy ready', await until(`document.querySelector('.statusbar')?.dataset.sceneStatus === 'ready'`, 30000), await js(`document.querySelector('.statusbar')?.textContent`));
  await sleep(400);

  if (phase === 'a') {
    await win.setContentSize(1440, 900);
    await sleep(300);
    await shot('academy-1440x900');

    // Hover: only the hovered building glows, card appears, leaving clears it (AC01).
    for (const room of Object.keys(POINTS)) {
      const p = await stagePoint(...POINTS[room]!);
      await mouse(p.x, p.y);
      check(`hover ${room} activates only ${room}`, JSON.stringify(await activeRooms()) === JSON.stringify([room]), await activeRooms());
      check(`hover ${room} shows its role card`, (await cardText()).includes(NAMES[room]!), await cardText());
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
      await win.setContentSize(w, h);
      await sleep(400);
      const s = await stagePoint(0, 0);
      check(`stage keeps 1672:941 aspect at ${w}x${h}`, Math.abs(s.w / s.h - 1672 / 941) < 0.01, { w: s.w, h: s.h });
      const fits = await js<boolean>(`(() => { const r = document.querySelector('.stage').getBoundingClientRect(); return r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.left >= -1; })()`);
      check(`stage fits viewport at ${w}x${h}`, fits);
      for (const room of Object.keys(POINTS)) {
        const p = await stagePoint(...POINTS[room]!);
        await mouse(p.x, p.y);
        check(`${w}x${h}: hover ${room}`, JSON.stringify(await activeRooms()) === JSON.stringify([room]), await activeRooms());
      }
      await shot(`academy-${w}x${h}`);
    }
    await win.setContentSize(1440, 900);
    await sleep(300);

    // Keyboard order and Enter (AC02).
    await js(`document.activeElement.blur(); document.body.focus()`);
    const seen: string[] = [];
    for (let i = 0; i < 20 && seen.length < 4; i++) {
      await key('Tab');
      const d = (await activeDesc()).split('|')[1]!;
      if (d && !seen.includes(d)) seen.push(d);
    }
    check('Tab order is Library, Writing, Tower, Grove', JSON.stringify(seen) === JSON.stringify(['library', 'writing', 'tower', 'grove']), seen);
    await key('Tab'); await key('Tab');
    await js(`document.querySelector('.hotspot[data-destination="library"]').focus()`);
    await sleep(150);
    check('focus shows the same highlight and card', JSON.stringify(await activeRooms()) === '["library"]' && (await cardText()).includes('Library'), { rooms: await activeRooms(), card: await cardText(), active: await activeDesc() });
    await shot('focus-library');
    await key('Enter');
    check('Enter opens the Library workspace', await until(`location.hash === '#/library'`), await hash());
    check('focus moves to the workspace heading', await until(`document.activeElement?.id === 'workspace-heading'`), await activeDesc());
    check('workspace heading says Library', (await js<string>(`document.getElementById('workspace-heading').textContent`)) === 'Library');
    await shot('library-workspace');

    // Return: Academy button restores focus to the originating building (A05, A08).
    const ac = await center('.academy-button');
    await mouse(ac.x, ac.y, true);
    check('Academy button returns home', await until(`location.hash === '#/academy'`), await hash());
    check('focus returns to the Library building', await until(`document.activeElement?.dataset?.destination === 'library'`), await activeDesc());

    // Every workspace has a visible Academy button.
    for (const r of ['library', 'writing', 'tower', 'grove']) {
      await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === ${JSON.stringify(NAMES[r])}).click()`);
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
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Writing Hall').click()`);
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
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Writing Hall').click()`);
    check('re-entering Writing restores the Lore tab', await until(`/\\/lore$/.test(location.hash)`), await hash());
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Grove').click()`);
    check('Grove opens with no model configured', await until(`document.getElementById('workspace-heading')?.textContent === 'Grove' && document.body.textContent.includes('not configured')`));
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
      await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Library').click()`);
      await until(`document.getElementById('workspace-heading')?.textContent === 'Library'`);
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
    await js(`[...document.querySelectorAll('.sections button')].find(b => b.textContent === 'Writing Hall').click()`);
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