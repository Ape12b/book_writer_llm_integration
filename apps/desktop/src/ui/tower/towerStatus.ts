// The state line of a Tower view (NF-03, refinement task 19): what the user is told about how far the numbers can be trusted. Pure.
// Stale numbers are never described as current; "rebuilding" keeps the old numbers visible and says they are about to change.
import type { CountsState } from '@nocturne/domain';

export type StatusTone = 'ok' | 'warn' | 'busy';

export interface StatusInput {
  /** What is being counted, plural: `word counts`, `lore mentions`. */
  what: string;
  state: CountsState;
  staleCount: number;
  /** Documents the numbers come from (chapters and scenes). */
  documents: number;
  rebuild: { done: number; total: number } | null;
  /** Why the numbers are out of date, one phrase (optional). */
  why?: string | null;
  /** The user asked for a refresh and it has not started to report progress yet. */
  requested?: boolean;
  /** The last refresh was cancelled by the user (this session). */
  cancelled?: boolean;
  /** A message of the last failed rebuild of this session, already redacted. */
  lastError?: string | null;
  /** The latest load or refresh command failed (the numbers shown are from an earlier load). Refinement task 20. */
  loadFailed?: boolean;
}

export interface StatusLine {
  tone: StatusTone;
  /** Short and always visible. */
  headline: string;
  detail: string | null;
  /** A refresh is running (or was just requested): Cancel is offered in place of Refresh. Otherwise Refresh is offered, in every state. */
  canCancel: boolean;
  progress: { done: number; total: number } | null;
}

const docs = (n: number): string => `${n} ${n === 1 ? 'document' : 'documents'}`;

export function describeStatus(i: StatusInput): StatusLine {
  const running = i.state === 'rebuilding' || i.requested === true;
  if (running) {
    const p = i.rebuild;
    return {
      tone: 'busy',
      headline: p && p.total > 0 ? `Refreshing ${i.what}: ${p.done} of ${p.total} ${p.total === 1 ? 'document' : 'documents'}` : `Refreshing ${i.what}…`,
      detail: i.staleCount > 0 ? `The numbers below are the old ones and are marked out of date until this finishes.` : 'The numbers below are about to change.',
      canCancel: true,
      progress: p
    };
  }
  const err = i.lastError ? ` The last refresh failed: ${i.lastError}` : '';
  if (i.state === 'neverComputed') {
    return { tone: 'warn', headline: `${i.what[0]!.toUpperCase()}${i.what.slice(1)} have not been calculated yet`, detail: `Nothing is stored for ${docs(i.documents)}. Choose Refresh to calculate them.${err}`, canCancel: false, progress: null };
  }
  if (i.state === 'partiallyStale') {
    const cancelled = i.cancelled ? ' The refresh was cancelled; what it finished is current.' : '';
    return {
      tone: 'warn',
      headline: `${i.staleCount} of ${docs(i.documents)} out of date`,
      detail: `${i.why ? `Reason: ${i.why}. ` : ''}Numbers marked out of date may be wrong. Choose Refresh to recalculate.${cancelled}${err}`,
      canCancel: false,
      progress: null
    };
  }
  // Found by task 20 QA: after a failed reload the old "up to date" state must not be repeated as if it had been checked.
  if (i.loadFailed) {
    return { tone: 'warn', headline: `${i.what[0]!.toUpperCase()}${i.what.slice(1)} could not be checked`, detail: `The numbers below are from the last successful load. Choose Retry to load them again.${err}`, canCancel: false, progress: null };
  }
  return { tone: 'ok', headline: `${i.what[0]!.toUpperCase()}${i.what.slice(1)} are up to date`, detail: i.lastError ? err.trim() : null, canCancel: false, progress: null };
}
