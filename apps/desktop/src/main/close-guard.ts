import { BrowserWindow, dialog, ipcMain } from 'electron';

export type CloseChoice = 'keep-editing' | 'close';
export type AskUnresolved = (win: BrowserWindow, unresolved: number) => Promise<CloseChoice>;

export interface CloseGuard {
  /** Replaces the dialog (used by the UI smoke test, which has nobody to click it). */
  setAsk(ask: AskUnresolved): void;
  /** How often the user was asked since startup. */
  readonly asked: number;
}

const askWithDialog: AskUnresolved = async (win, unresolved) => {
  const detail = unresolved < 0
    ? 'Nocturne could not confirm that your latest edits were saved.'
    : `${unresolved} document${unresolved === 1 ? ' has' : 's have'} edits that are not saved to your library.`;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Unsaved edits',
    message: 'Some edits are not saved yet.',
    detail: `${detail} Edits that were handed to the recovery journal can be restored next time you open Nocturne. Retry from the editor to save them now.`,
    buttons: ['Keep editing', 'Close anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return r.response === 1 ? 'close' : 'keep-editing';
};

/**
 * Intercepts window close: the renderer is asked to flush every pending save first. If anything is
 * still unsaved the user decides; edits are never dropped silently.
 */
export function installCloseGuard(win: BrowserWindow, trusted: (url: string) => boolean): CloseGuard {
  let approved = false;
  let waiting = false;
  let ask: AskUnresolved = askWithDialog;
  const guard = { asked: 0, setAsk: (a: AskUnresolved) => { ask = a; } };

  const decide = async (unresolved: number): Promise<void> => {
    if (win.isDestroyed()) return;
    if (unresolved === 0) approved = true;
    else {
      guard.asked++;
      approved = (await ask(win, unresolved)) === 'close';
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
    setTimeout(() => { if (waiting) void decide(-1); }, 5000).unref();
  });

  ipcMain.on('nocturne:close-ready', (event, payload: unknown) => {
    if (event.sender !== win.webContents || !trusted(event.senderFrame?.url ?? '') || !waiting) return;
    const n = (payload as { unresolved?: unknown } | null)?.unresolved;
    void decide(typeof n === 'number' && Number.isInteger(n) ? n : -1);
  });

  return guard;
}
