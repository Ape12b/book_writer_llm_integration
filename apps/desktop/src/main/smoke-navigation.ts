// Shared smoke navigation follows the controls users see: ship room hotspots at Home,
// and the workspace navigation menu elsewhere. No route assignment or forged postMessage.
import type { BrowserWindow } from 'electron';
import { ensureWindowFocus } from './smoke-diag';

export type SmokeDestination = 'writing' | 'library' | 'tower' | 'grove';
const SHIP_ROOM: Record<SmokeDestination, string> = { writing: 'write', library: 'library', tower: 'insights', grove: 'crew' };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A reload can legitimately return to the whale opening before the workspace is mounted. */
export async function waitForSmokeApp(win: BrowserWindow): Promise<void> {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (await win.webContents.executeJavaScript(`!!document.querySelector('.opening-board, .opening-entry button, .story-hub, .hold-topbar, .reader-shell')`)) return;
    await pause(100);
  }
  throw new Error('The opening, ship or workspace did not become available after loading.');
}

export async function reloadSmokeApp(win: BrowserWindow): Promise<void> {
  const wc=win.webContents;
  await new Promise<void>((resolve,reject)=>{
    const loaded=()=>{clearTimeout(timer);resolve();};
    const timer=setTimeout(()=>{wc.removeListener('did-finish-load',loaded);reject(new Error('The smoke renderer did not finish reloading.'));},30000);
    wc.once('did-finish-load',loaded);wc.reload();
  });
  await waitForSmokeApp(win);
}

/** Activate the existing room button, retaining project-picker and saved-context behavior. */
export async function navigateSmoke(win: BrowserWindow, destination: SmokeDestination): Promise<void> {
  if (!Object.prototype.hasOwnProperty.call(SHIP_ROOM, destination)) throw new Error('Unknown smoke destination');
  const wc = win.webContents;
  await waitForSmokeApp(win);
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const target = await wc.executeJavaScript(`(() => {
      let el = document.querySelector('.opening-board, .opening-entry button');
      let frame = null;
      if (!el && document.querySelector('.story-hub')) {
        frame = document.querySelector('.ship-hub-stage iframe[title="Ship navigation"]');
        el = frame?.contentDocument?.querySelector('[data-room="${SHIP_ROOM[destination]}"]');
      }
      if (!el && !document.querySelector('.story-hub')) el = document.querySelector('.hold-header-actions [data-destination="${destination}"], .sections [data-destination="${destination}"]');
      if (!el) return null;
      const opening = el.matches('.opening-board, .opening-entry button');
      const closed = [];
      for (let parent = el.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS' && !parent.open) closed.push(parent);
      if (closed.length) el = closed.at(-1).querySelector(':scope > summary');
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const rect = el.getBoundingClientRect(), origin = frame?.getBoundingClientRect();
      if (!rect.width || !rect.height || el.disabled || (el.checkVisibility && !el.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))) return null;
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = el.ownerDocument.elementFromPoint(x,y);
      if (!hit || !el.contains(hit)) return null;
      const parentX=x+(origin?.x??0)+(frame?.clientLeft??0),parentY=y+(origin?.y??0)+(frame?.clientTop??0);
      if(frame&&document.elementFromPoint(parentX,parentY)!==frame)return null;
      return { x:parentX, y:parentY, interim: opening || el.tagName === 'SUMMARY' };
    })()`) as { x: number; y: number; interim: boolean } | null;
    if (target) {
      await ensureWindowFocus(win, 20000);
      wc.sendInputEvent({ type: 'mouseMove', x: Math.round(target.x), y: Math.round(target.y) });
      wc.sendInputEvent({ type: 'mouseDown', x: Math.round(target.x), y: Math.round(target.y), button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: Math.round(target.x), y: Math.round(target.y), button: 'left', clickCount: 1 });
      await pause(180);
      if (!target.interim) {
        // A ship button exists before its module listeners finish loading. A successful click must produce the destination
        // or its real navigation guard/picker; merely finding and clicking a button is not evidence that it worked.
        const responseEnd=Date.now()+900;
        while(Date.now()<responseEnd){
          const reached=await wc.executeJavaScript(`(() => {
            if(document.querySelector('[data-testid="unsaved-dialog"], dialog.project-picker[open]'))return true;
            const route=location.hash.replace(/^#/,'');
            return (route==='/${destination}'||route.startsWith('/${destination}/'))&&!!document.querySelector('.hold-topbar');
          })()`);
          if(reached)return;
          await pause(60);
        }
      }
    } else await pause(100);
  }
  throw new Error(`No visible navigation control for ${destination}`);
}
