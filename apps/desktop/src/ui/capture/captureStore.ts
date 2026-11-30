// Opening the capture dialog from anywhere (the reader toolbar, its shortcut, an assistant answer). The dialog itself lives in the Shell
// (`CaptureHost`), so it is one dialog at a time and it survives a change of the page underneath it; the navigation guard decides what
// happens to an edited one. In memory only: an unsent dialog is not saved state (leaving it asks first).
import { useSyncExternalStore } from 'react';
import type { CaptureResult } from '@nocturne/domain';
import type { CaptureSeed } from './captureLogic';

export interface OpenCapture {
  seed: CaptureSeed;
  /** The control that opened it; focus goes back there when the dialog closes. */
  opener: HTMLElement | null;
  /** Changes with every opening, so opening again after a close is a new dialog (a new key, a new form). */
  nonce: number;
}

/** The note that was just saved, shown until dismissed. */
export interface SavedNotice {
  result: CaptureResult;
  projectTitle: string;
}

let open: OpenCapture | null = null;
let notice: SavedNotice | null = null;
let counter = 0;
const listeners = new Set<() => void>();
const emit = (): void => { for (const l of listeners) l(); };
const subscribe = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

/** Opens the dialog. Ignored while one is open (modal: nothing else can be clicked, but a shortcut could still fire). */
export function openCapture(seed: CaptureSeed, opener: HTMLElement | null = document.activeElement instanceof HTMLElement ? document.activeElement : null): boolean {
  if (open) return false;
  notice = null;
  open = { seed, opener, nonce: ++counter };
  emit();
  return true;
}
export function closeCapture(): OpenCapture | null {
  const was = open;
  open = null;
  emit();
  return was;
}
export function showSaved(n: SavedNotice | null): void { notice = n; emit(); }

export const useOpenCapture = (): OpenCapture | null => useSyncExternalStore(subscribe, () => open);
export const useSavedNotice = (): SavedNotice | null => useSyncExternalStore(subscribe, () => notice);
export const isCaptureOpen = (): boolean => open !== null;
