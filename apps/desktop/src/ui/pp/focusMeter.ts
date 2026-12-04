// Focused-writing meter (pure). Counts the time between inputs while the editor is active and visible, ignoring gaps longer than FOCUS_GAP_MS
// (walking away, reading, an idle window). Whole minutes are taken out for recording; the remainder is kept. No timers, no storage.
export const FOCUS_GAP_MS = 45_000;
/** Most minutes one take can return, so a clock jump can never record hours. */
export const MAX_TAKE_MINUTES = 60;
export interface FocusState { lastAt: number | null; accMs: number }
export const INITIAL_FOCUS: FocusState = { lastAt: null, accMs: 0 };
/** `active` = the editor has focus, the window has focus and the page is visible. An inactive input counts nothing and ends the run. */
export function focusInput(s: FocusState, now: number, active: boolean): FocusState {
  if (!active) return { lastAt: null, accMs: s.accMs };
  if (s.lastAt === null || now < s.lastAt) return { lastAt: now, accMs: s.accMs };
  const gap = now - s.lastAt;
  return { lastAt: now, accMs: s.accMs + (gap <= FOCUS_GAP_MS ? gap : 0) };
}
export function focusTake(s: FocusState): { minutes: number; state: FocusState } {
  const minutes = Math.min(MAX_TAKE_MINUTES, Math.floor(s.accMs / 60_000));
  return { minutes, state: { lastAt: s.lastAt, accMs: s.accMs - minutes * 60_000 } };
}
