// Leaving a screen with unsaved form edits asks first: Save, Discard or Stay. Forms register while they have unsaved changes
// (`useDirtyForm`); every navigation (Academy button, section buttons, tabs, text links, keyboard shortcuts and the browser's Back
// button) goes through `requestNavigation`. Nothing is discarded without the user choosing "Discard".
import { useEffect, useRef, useSyncExternalStore } from 'react';

export interface DirtyForm {
  id: string;
  /** What the user sees in the question, for example `Connection "Local LM Studio"`. */
  label: string;
  /** Saves the form. Returns null on success, or a plain-language reason it could not be saved (the user then stays). */
  save(): Promise<string | null>;
  /** Throws away the unsaved edits. */
  discard(): void;
  /**
   * Set when there is nothing to save: the edits only exist as a preview (the import preview). The question then offers only
   * Discard and Stay, with these words, and no Save.
   */
  noSave?: { discardLabel: string; explanation: string };
}

export interface PendingNavigation { path: string; replace: boolean; /** 'switch' = choosing another item inside one screen (for example another connection) rather than leaving the page. */ kind: 'page' | 'switch'; forms: { id: string; label: string; noSave?: { discardLabel: string; explanation: string } }[]; error: string | null; busy: boolean;
  /** True while a form's own follow-up question (for example the assistant destination confirmation) is shown during Save. The Save / Discard / Stay dialog is not rendered then, so two modals are never stacked. */
  hidden?: boolean }

const forms = new Map<string, DirtyForm>();
let pending: PendingNavigation | null = null;
/** What to do once the user has answered Save or Discard for an in-page switch. */
let proceedSwitch: (() => void) | null = null;
/** The control the user used to start an in-page switch. Focus goes back to it when the question closes (the closing modal does not restore it). */
let switchOpener: HTMLElement | null = null;
function restoreOpenerFocus(): void {
  const el = switchOpener;
  switchOpener = null;
  if (el) setTimeout(() => { if (el.isConnected) el.focus(); }, 0);
}
const listeners = new Set<() => void>();
const emit = (): void => { for (const l of listeners) l(); };

const currentPath = (): string => window.location.hash.replace(/^#/, '') || '/academy';
/** The route the app is showing. Updated on every allowed navigation so that a blocked Back button can be undone. */
let committed = typeof window === 'undefined' ? '/academy' : currentPath();

export function registerDirtyForm(f: DirtyForm): () => void {
  forms.set(f.id, f);
  return () => { if (forms.get(f.id) === f) forms.delete(f.id); };
}
export const dirtyForms = (): DirtyForm[] => [...forms.values()];

function perform(path: string, replace: boolean): void {
  committed = path;
  if (replace) window.location.replace(`#${path}`);
  else window.location.hash = path;
}

/** Navigates, or opens the Save / Discard / Stay question when a form has unsaved edits. Moving to the page already shown never asks. */
export function requestNavigation(path: string, opts: { replace?: boolean } = {}): void {
  const replace = opts.replace === true;
  if (path === currentPath()) { perform(path, replace); return; }
  if (pending?.busy) return; // a Save is still running for an earlier request; it decides where to go
  const dirty = dirtyForms();
  if (dirty.length === 0) { perform(path, replace); return; }
  proceedSwitch = null;
  pending = { path, replace, kind: 'page', forms: dirty.map((f) => ({ id: f.id, label: f.label, noSave: f.noSave })), error: null, busy: false };
  emit();
}

/**
 * Guards a switch inside one screen (for example to another saved connection, or to New). With no unsaved edits in the form ormId
 * it runs proceed at once; otherwise it asks Save / Discard / Stay and runs proceed only after a successful Save or a Discard.
 */
export function requestSwitch(formId: string, proceed: () => void): void {
  const f = forms.get(formId);
  if (!f) { proceed(); return; }
  if (pending) return; // a question is already open (it is modal)
  proceedSwitch = proceed;
  switchOpener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  pending = { path: '', replace: false, kind: 'switch', forms: [{ id: f.id, label: f.label, noSave: f.noSave }], error: null, busy: false };
  emit();
}

/**
 * Called by a form's `save` when it needs to ask its own follow-up question before the requested navigation may continue.
 * The Save / Discard / Stay dialog is hidden (not answered) until the guard's Save finishes: on success the guard closes it itself,
 * on failure it reappears with the reason. Without a pending question this does nothing (an ordinary Save).
 */
export function hideGuardDialog(): void {
  if (pending?.busy && !pending.hidden) { pending = { ...pending, hidden: true }; emit(); }
}

function finish(p: PendingNavigation): void {
  if (p.kind === 'switch') { const go = proceedSwitch; proceedSwitch = null; go?.(); restoreOpenerFocus(); }
  else perform(p.path, p.replace);
}

/** The user's answer to the question. */
export async function answerNavigation(choice: 'save' | 'discard' | 'stay'): Promise<void> {
  const p = pending;
  if (!p) return;
  if (choice === 'stay') { pending = null; proceedSwitch = null; emit(); restoreOpenerFocus(); return; }
  if (choice === 'discard') {
    for (const f of dirtyForms().filter((x) => p.forms.some((q) => q.id === x.id))) f.discard();
    pending = null;
    emit();
    finish(p);
    return;
  }
  pending = { ...p, busy: true, error: null };
  emit();
  for (const f of dirtyForms().filter((x) => p.forms.some((q) => q.id === x.id))) {
    let problem: string | null;
    try { problem = await f.save(); } catch (e) { problem = e instanceof Error ? e.message : 'It could not be saved.'; }
    if (problem !== null) {
      pending = { ...p, busy: false, error: `${f.label}: ${problem}` };
      emit();
      return; // stay: nothing is lost
    }
  }
  pending = null;
  emit();
  finish(p);
}

// The browser's Back and Forward buttons change the address before any component can object. Undo that and ask instead.
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const now = currentPath();
    if (now === committed) return;
    if (dirtyForms().length > 0) {
      window.history.replaceState(null, '', `#${committed}`);
      requestNavigation(now);
      return;
    }
    committed = now;
  });
}

const subscribe = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export function usePendingNavigation(): PendingNavigation | null {
  return useSyncExternalStore(subscribe, () => pending);
}

/**
 * Registers a form while `dirty` is true. `save` and `discard` are read at the moment they are needed, so they always see the
 * form's latest values.
 */
export function useDirtyForm(id: string, label: string, dirty: boolean, save: () => Promise<string | null>, discard: () => void, noSave?: DirtyForm['noSave']): void {
  const latest = useRef({ label, save, discard });
  latest.current = { label, save, discard };
  useEffect(() => {
    if (!dirty) return;
    return registerDirtyForm({ id, get label() { return latest.current.label; }, save: () => latest.current.save(), discard: () => latest.current.discard(), noSave });
  }, [id, dirty]);
}
