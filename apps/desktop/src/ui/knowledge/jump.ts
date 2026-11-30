// Opening a cited passage: where to land, and the way back. In memory only (a citation is a moment in the user's work, not saved state).
import { useSyncExternalStore } from 'react';
import type { ReaderLocator, RetrievalResult } from '@nocturne/domain';

export interface Jump {
  /** Reader target: the Library item and the exact stored locator of the cited chunk. */
  itemId?: string;
  locator?: ReaderLocator;
  /** Writing Hall target: the record and, for manuscript text, the block and the words to find. */
  recordId?: string;
  blockId?: string | null;
  quote?: string;
  /** Evidence landing (NF-02): the words are at these offsets of the block text (NF-13 mentionTextBlocks); the editor highlights exactly them. */
  start?: number;
  end?: number;
  /** An honest note for the landing (moved, changed or ambiguous passage). Without blockId nothing is highlighted and this is all that is said. */
  notice?: string;
  /** Said in the return bar, for example `Knowledge results`. */
  label: string;
  /** What opened this place, said in the return bar ("a citation" when absent; NF-10 uses "a saved note"). */
  origin?: string;
  /** Where "Back" goes. */
  returnTo: string;
  at: number;
}

let current: Jump | null = null;
const listeners = new Set<() => void>();
const emit = (): void => { for (const l of listeners) l(); };
const FRESH_MS = 20_000;

export function setJump(j: Omit<Jump, 'at'>): void { current = { ...j, at: Date.now() }; emit(); }

/** The reader locator to open instead of the saved place, if a citation was just opened for this item. Safe to call twice (React StrictMode runs effects twice in development). */
export function jumpLocatorFor(itemId: string, kind: ReaderLocator['kind']): ReaderLocator | null {
  const j = current;
  if (!j || j.itemId !== itemId || !j.locator || j.locator.kind !== kind || Date.now() - j.at > FRESH_MS) return null;
  return j.locator;
}

/** The pending target in the Writing Hall for this record, if a citation was just opened. */
export function jumpRecordFor(recordId: string): Jump | null {
  const j = current;
  return j && j.recordId === recordId && Date.now() - j.at <= FRESH_MS ? j : null;
}

export function clearJump(): void { if (current) { current = null; emit(); } }
export const currentJump = (): Jump | null => current;
const subscribe = (cb: () => void): (() => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
export function useJump(): Jump | null { return useSyncExternalStore(subscribe, () => current); }

// The last retrieval the user ran, kept so that opening a passage and coming back finds the same results.
export interface KnowledgeSession { profileId: string; query: string; result: RetrievalResult | null }
let session: KnowledgeSession = { profileId: '', query: '', result: null };
export const getKnowledgeSession = (): KnowledgeSession => session;
export function setKnowledgeSession(s: Partial<KnowledgeSession>): void { session = { ...session, ...s }; }

// Opening a citation that points into the book that is already open: the reader reads the jump when it starts, so it is started again.
let readerNonce = 0;
const nonceListeners = new Set<() => void>();
export function restartReader(): void { readerNonce++; for (const l of nonceListeners) l(); }
const subscribeNonce = (cb: () => void): (() => void) => { nonceListeners.add(cb); return () => { nonceListeners.delete(cb); }; };
export function useReaderNonce(): number { return useSyncExternalStore(subscribeNonce, () => readerNonce); }