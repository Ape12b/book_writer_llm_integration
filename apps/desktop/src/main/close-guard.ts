import { BrowserWindow, dialog, ipcMain } from 'electron';

export type CloseChoice = 'keep-editing' | 'close';
/** `unresolved`: documents with unsaved edits (-1 = unknown). `forms`: names of open forms with unsaved edits (no recovery journal). */
export type AskUnresolved = (win: BrowserWindow, unresolved: number, forms: string[]) => Promise<CloseChoice>;

export interface CloseGuard {
  /** Replaces the dialog (used by the UI smoke test, which has nobody to click it). */
  setAsk(ask: AskUnresolved): void;
  /** How often the user was asked since startup. */
  readonly asked: number;
  /** The form names reported with the last question (for the smoke test). */
  readonly lastForms: string[];
}

/** The text of the close question. Exported for unit tests. */
export function closeQuestion(unresolved: number, forms: string[]): { message: string; detail: string } {
  const parts: string[] = [];
  if (unresolved < 0) parts.push('Nocturne could not confirm that your latest edits were saved.');
  else if (unresolved > 0) parts.push(`${unresolved} document${unresolved === 1 ? ' has' : 's have'} edits that are not saved to your library. Edits that were handed to the recovery journal can be restored next time you open Nocturne. Retry from the editor to save them now.`);
  if (forms.length > 0) parts.push(`Unsaved changes in: ${forms.join(', ')}. These forms are not kept in the recovery journal: closing now loses them. Choose Keep editing and press Save in the form (an import preview has nothing to save: apply it first, or close to discard it).`);
  return { message: 'Some edits are not saved yet.', detail: parts.join('\n\n') };
}

const askWithDialog: AskUnresolved = async (win, unresolved, forms) => {
  const q = closeQuestion(unresolved, forms);
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Unsaved edits',
    message: q.message,
    detail: q.detail,
    buttons: ['Keep editing', 'Close anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return r.response === 1 ? 'close' : 'keep-editing';
};

/**
 * Intercepts window close: the renderer is asked to flush every pending save first. If anything is
 * still unsaved (documents, or open forms with unsaved changes) the user decides; edits are never dropped silently.
 */
export function installCloseGuard(win: BrowserWindow, trusted: (url: string) => boolean): CloseGuard {
  let approved = false;
  let waiting = false;
  let ask: AskUnresolved = askWithDialog;
  const guard = { asked: 0, lastForms: [] as string[], setAsk: (a: AskUnresolved) => { ask = a; } };

  const decide = async (unresolved: number, forms: string[]): Promise<void> => {
    if (win.isDestroyed()) return;
    if (unresolved === 0 && forms.length === 0) approved = true;
    else {
      guard.asked++;
      guard.lastForms = forms;
      approved = (await ask(win, unresolved, forms)) === 'close';
    }
    waiting = false;
    if (approved && !win.isDestroyed()) win.close();
  };

  win.on('close', (e) => {
    if (approved) return;
    e.preventDefault();
    if (waiting) return;
    waiting = true;
    win.webContents.send('nocturne:close-requested');
    // A renderer that never answers must not trap the user in an unclosable window.
    setTimeout(() => { if (waiting) void decide(-1, []); }, 5000).unref();
  });

  ipcMain.on('nocturne:close-ready', (event, payload: unknown) => {
    if (event.sender !== win.webContents || !trusted(event.senderFrame?.url ?? '') || !waiting) return;
    const p = payload as { unresolved?: unknown; forms?: unknown } | null;
    const n = p?.unresolved;
    const forms = Array.isArray(p?.forms) ? p.forms.filter((f): f is string => typeof f === 'string').map((f) => f.slice(0, 120)).slice(0, 20) : [];
    void decide(typeof n === 'number' && Number.isInteger(n) ? n : -1, forms);
  });

  return guard;
}
