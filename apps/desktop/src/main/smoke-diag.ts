// Failure diagnostics for smoke runs: what the user would have seen when something went wrong.
import type { BrowserWindow } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecrets } from '@nocturne/domain';
import type { Store } from '@nocturne/storage';

/** Secret values a smoke phase created (fake keys). Failure reports are redacted with them, on top of the pattern-based redaction. */
const knownSecrets: string[] = [];
export function addSmokeSecret(value: string): void {
  if (value.length >= 4) knownSecrets.push(value);
}

export interface Diagnostics {
  /** Writes <phase>-FAILURE.json and <phase>-FAILURE.png and prints a SMOKE_DIAG line. */
  capture(reason: string): Promise<void>;
  readonly errors: string[];
}

/**
 * Focus events (focusin, :focus, React onFocus) are only dispatched while the window has OS focus, and any other
 * program can take it mid-run. If the page lost focus, take it back and wait until the page reports it, or fail loudly.
 * Returns true when focus had to be restored.
 */
export async function ensureWindowFocus(win: BrowserWindow, timeoutMs = 5000): Promise<boolean> {
  const has = (): Promise<boolean> => win.webContents.executeJavaScript('document.hasFocus()') as Promise<boolean>;
  if (await has()) return false;
  const end = Date.now() + timeoutMs;
  let clickedMainDocument=false;
  while (Date.now() < end) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus(); win.webContents.focus();
    await new Promise((r) => setTimeout(r, 100));
    if (await has()) { console.log('SMOKE_NOTE window had lost OS focus; restored it'); return true; }
    // Chromium can keep input focus on a ship iframe that was just removed, even while its BrowserWindow is focused.
    // Use real pointer input on a noninteractive heading to return to the main document, then require hasFocus() again.
    // This never clicks through another OS window, a modal dialog, a link or an editable control.
    if(!clickedMainDocument&&win.isFocused()){
      const point=await win.webContents.executeJavaScript(`(() => {
        if(document.querySelector('dialog[open]'))return null;
        for(const heading of document.querySelectorAll('#workspace-heading, #academy-heading')){
          if(!heading.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))continue;
          const r=heading.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
          if(r.width<20||r.height<10||x<0||y<0||x>=innerWidth||y>=innerHeight)continue;
          const hit=document.elementFromPoint(x,y);
          if(hit&&heading.contains(hit)&&!hit.closest('button,a,summary,label,input,textarea,select,[contenteditable="true"]'))return{x,y};
        }
        return null;
      })()`) as {x:number;y:number}|null;
      if(point){
        clickedMainDocument=true;
        const x=Math.round(point.x),y=Math.round(point.y);
        win.webContents.sendInputEvent({type:'mouseMove',x,y});
        win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});
        win.webContents.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});
        await new Promise(resolve=>setTimeout(resolve,100));
        if(await has()){console.log('SMOKE_NOTE restored main-document focus with a neutral heading click after leaving a child frame');return true;}
      }
    }
  }
  throw new Error(`The document did not regain focus within ${timeoutMs}ms (window focused=${win.isFocused()}, web contents focused=${win.webContents.isFocused()}, main frame focused=${win.webContents.focusedFrame===win.webContents.mainFrame}, focused frame detached=${win.webContents.focusedFrame?.detached??'none'}).`);
}

export function installDiagnostics(win: BrowserWindow, phase: string, getStore: () => Store | undefined): Diagnostics {
  const wc = win.webContents;
  const errors: string[] = [];
  // Electron passes either (event, level, message, line, source) or a single details event, depending on version.
  wc.on('console-message', (...args: unknown[]) => {
    const first = args[0] as { level?: unknown; message?: string; lineNumber?: number; sourceId?: string } | undefined;
    const details = first && typeof first === 'object' && 'message' in first ? first : { level: args[1], message: String(args[2] ?? ''), lineNumber: args[3] as number, sourceId: String(args[4] ?? '') };
    const lvl = details.level;
    if (lvl === 'error' || lvl === 3) errors.push(`console.error: ${details.message} (${details.sourceId}:${details.lineNumber})`);
  });
  wc.on('render-process-gone', (_e, d) => errors.push('render-process-gone: ' + JSON.stringify(d)));
  wc.on('did-fail-load', (_e, code, desc, url) => errors.push(`did-fail-load ${code} ${desc} ${url}`));
  wc.on('unresponsive', () => errors.push('renderer unresponsive'));
  // Losing OS focus silently stops focus events in the page, so record every focus change of the window.
  const focusLog: string[] = [];
  const t0 = Date.now();
  win.on('blur', () => focusLog.push(Date.now() - t0 + 'ms: window blur (lost OS focus)'));
  win.on('focus', () => focusLog.push(Date.now() - t0 + 'ms: window focus'));

  return {
    errors,
    async capture(reason) {
      const dir = process.env.NOCTURNE_SHOT_DIR;
      const report: Record<string, unknown> = { phase, reason, rendererErrors: [...errors], windowFocusEvents: [...focusLog] };
      try {
        report.renderer = win.isDestroyed() ? 'window destroyed' : await wc.executeJavaScript(`(() => {
          const d = document.querySelector('dialog[open]');
          const vis = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), disabled: !!e.disabled }; };
          return {
            route: location.hash || '(none)',
            activeDialog: d ? { className: d.className, heading: d.querySelector('h2')?.textContent ?? null, text: d.innerText.slice(0, 300), titleInput: vis(d.querySelector('#new-project-title')) } : null,
            openDialogCount: document.querySelectorAll('dialog[open]').length,
            selectedProject: document.querySelector('.project-chip')?.textContent ?? '(no project chip)',
            statusbar: document.querySelector('.statusbar')?.textContent ?? null,
            documentHasFocus: document.hasFocus(),
            trace: window.__trace ? window.__trace.slice(-15) : undefined,
            focused: document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id : null,
            body: document.body.innerText.slice(0, 400)
          };
        })()`);
      } catch (e) { report.renderer = 'could not read renderer: ' + String(e); }
      try {
        const s = getStore();
        if (s) report.store = { dataDir: s.dataDir, projects: s.projects.list().map((p) => ({ id: p.id, title: p.title })), recoveryDrafts: s.journal.list().length };
      } catch (e) { report.store = 'could not read store: ' + String(e); }
      if (dir) {
        mkdirSync(dir, { recursive: true });
        try { if (!win.isDestroyed()) writeFileSync(join(dir, `${phase}-FAILURE.png`), (await wc.capturePage()).toPNG()); report.screenshot = join(dir, `${phase}-FAILURE.png`); }
        catch (e) { report.screenshot = 'failed: ' + String(e); }
        writeFileSync(join(dir, `${phase}-FAILURE.json`), redactSecrets(JSON.stringify(report, null, 2), knownSecrets));
      }
      console.log('SMOKE_DIAG ' + redactSecrets(JSON.stringify(report), knownSecrets));
    }
  };
}
