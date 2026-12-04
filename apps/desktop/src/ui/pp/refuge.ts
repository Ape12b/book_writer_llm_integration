// "Take a breath" refuge state shared by the Shell (which shows the refuge) and "Read before the bell" (which pauses while it is open).
// The refuge is an overlay: the workspace underneath stays mounted, so unsaved edits, the open document and the reader are never torn down.
// `captureContext` / `restoreContext` additionally record and put back what a user would notice: route, scroll positions and the text selection.
import { useSyncExternalStore } from 'react';
export interface RefugeState { open: boolean; /** The whale swimming game is on screen. */ whale: boolean }
let state: RefugeState = { open: false, whale: false };
const listeners = new Set<() => void>();
export const getRefuge = (): RefugeState => state;
export function setRefuge(patch: Partial<RefugeState>): void {
  const next = { ...state, ...patch };
  if (next.open === state.open && next.whale === state.whale) return;
  state = next;
  for (const l of listeners) l();
}
const subscribe = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export const useRefuge = (): RefugeState => useSyncExternalStore(subscribe, getRefuge);
interface ScrollRecord { el: Element | Window; top: number; left: number }
interface RangeRecord { doc: Document; ranges: Range[] }
export interface RefugeContext {
  path: string;
  scrolls: ScrollRecord[];
  selections: RangeRecord[];
  active: HTMLElement | null;
  /** For tests and diagnostics: what was captured. */
  summary: { path: string; scrollTargets: number; selectedText: string };
}
const frameDocs = (): Document[] => {
  const out: Document[] = [];
  for (const f of document.querySelectorAll('iframe')) {
    try { const d = f.contentDocument; if (d && d.body && f.closest('.reader-main, .content')) out.push(d); } catch { /* cross-origin frame: nothing to record */ }
  }
  return out;
};
function scrollables(root: Document): ScrollRecord[] {
  const out: ScrollRecord[] = [];
  const view = root.defaultView;
  if (view && (view.scrollX || view.scrollY)) out.push({ el: view, top: view.scrollY, left: view.scrollX });
  for (const el of root.querySelectorAll('*')) {
    if ((el.scrollTop > 0 || el.scrollLeft > 0) && !el.closest('.pp-refuge-layer')) out.push({ el, top: el.scrollTop, left: el.scrollLeft });
  }
  return out;
}
// The control the user was working in: the refuge button itself takes focus when used, so the last focused control outside the top bar and dialogs is kept.
let lastContentFocus: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (t instanceof HTMLElement && !t.closest('.topbar, .pp-refuge-layer, dialog')) lastContentFocus = t;
  });
}
export function captureContext(): RefugeContext {
  const path = window.location.hash.replace(/^#/, '') || '/academy';
  const scrolls = [...scrollables(document), ...frameDocs().flatMap(scrollables)];
  const selections: RangeRecord[] = [];
  let selectedText = '';
  for (const doc of [document, ...frameDocs()]) {
    const s = doc.getSelection();
    if (!s || s.rangeCount === 0) continue;
    const ranges: Range[] = [];
    for (let i = 0; i < s.rangeCount; i++) ranges.push(s.getRangeAt(i).cloneRange());
    selections.push({ doc, ranges });
    selectedText += s.toString();
  }
  const active = lastContentFocus?.isConnected ? lastContentFocus : null;
  return { path, scrolls, selections, active, summary: { path, scrollTargets: scrolls.length, selectedText } };
}
/** Puts back what `captureContext` saw. Nodes that no longer exist are skipped; nothing is ever navigated except back to the recorded route. */
export function restoreContext(ctx: RefugeContext, navigate: (path: string) => void): void {
  const now = window.location.hash.replace(/^#/, '') || '/academy';
  if (now !== ctx.path) navigate(ctx.path);
  const scrollBack = (): void => {
    for (const r of ctx.scrolls) {
      try {
        if (r.el instanceof Element) { if (r.el.isConnected) { r.el.scrollTop = r.top; r.el.scrollLeft = r.left; } } else r.el.scrollTo(r.left, r.top);
      } catch { /* a frame that has gone away */ }
    }
  };
  if (ctx.active?.isConnected) ctx.active.focus({ preventScroll: true });
  for (const { doc, ranges } of ctx.selections) {
    try {
      const s = doc.getSelection();
      if (!s) continue;
      if (ranges.every((rg) => rg.startContainer.isConnected && rg.endContainer.isConnected)) {
        s.removeAllRanges();
        for (const rg of ranges) s.addRange(rg);
      }
    } catch { /* selection could not be restored; the text itself is untouched */ }
  }
  // Focusing an editor or restoring its selection can scroll the selection into view, so the scroll positions are applied last, and once more a frame later.
  scrollBack();
  requestAnimationFrame(scrollBack);
}
