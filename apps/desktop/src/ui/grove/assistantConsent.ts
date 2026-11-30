// What the user is told after the destination question is answered with "Confirm" (refinement task 5.4, R1.10).
// Two separate things can fail: writing the confirmation (assistant:confirmScope) and re-reading the lists afterwards (refresh).
// They have different consequences for the sources, so they get different messages. Kept free of React so it can be tested alone.

export type ConfirmWrite = { saved: true; refreshed: boolean } | { saved: false; detail: string };

export type ConsentReport =
  /** The write failed: nothing was confirmed (fail closed). The save is resolved with `error`, so the Save / Discard / Stay dialog comes back with it and the user stays. */
  | { kind: 'not-saved'; error: string }
  /** The write committed and the display is current. */
  | { kind: 'confirmed'; notice: string }
  /** The write committed but the display could not be refreshed. Navigation still completes: the consent is stored. Never says sources are withheld. */
  | { kind: 'confirmed-stale'; refreshProblem: string };

/** Ends a sentence with a full stop without doubling one. */
const sentence = (s: string): string => { const t = s.trim(); return /[.!?]$/.test(t) ? t : `${t}.`; };

/**
 * `detail` is the already redacted message of a CommandError. It is only used when the write failed. A refresh failure never
 * puts its own message in front of the user: it says only that the display could not be updated.
 */
export function describeConfirmOutcome(name: string, w: ConfirmWrite): ConsentReport {
  if (!w.saved) {
    return { kind: 'not-saved', error: `“${name}” was saved, but your confirmation was not saved: ${sentence(w.detail)} Its approved sources stay withheld until you confirm.` };
  }
  if (w.refreshed) return { kind: 'confirmed', notice: 'Sending confirmed for this connection.' };
  return { kind: 'confirmed-stale', refreshProblem: `Your confirmation for “${name}” was saved. The display could not refresh, so it may show older information. Choose Refresh to update it.` };
}
