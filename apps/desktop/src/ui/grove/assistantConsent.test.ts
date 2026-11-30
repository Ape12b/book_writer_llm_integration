import { describe, expect, it } from 'vitest';
import { describeConfirmOutcome } from './assistantConsent';

describe('describeConfirmOutcome (task 5.4, R1.10)', () => {
  it('a failed confirmation write says it was not saved and that the sources stay withheld', () => {
    const r = describeConfirmOutcome('Scribe', { saved: false, detail: 'The disk is full' });
    expect(r.kind).toBe('not-saved');
    if (r.kind !== 'not-saved') return;
    expect(r.error).toContain('your confirmation was not saved');
    expect(r.error).toContain('stay withheld');
    expect(r.error).toContain('The disk is full.');
    expect(r.error).not.toContain('full..');
  });
  it('a saved confirmation whose refresh failed says it was saved, offers Refresh and never claims the sources are withheld', () => {
    const r = describeConfirmOutcome('Scribe', { saved: true, refreshed: false });
    expect(r.kind).toBe('confirmed-stale');
    if (r.kind !== 'confirmed-stale') return;
    expect(r.refreshProblem).toContain('was saved');
    expect(r.refreshProblem).toContain('could not refresh');
    expect(r.refreshProblem).toContain('Refresh');
    expect(r.refreshProblem.toLowerCase()).not.toContain('withheld');
  });
  it('a saved and refreshed confirmation only says sending is confirmed', () => {
    expect(describeConfirmOutcome('Scribe', { saved: true, refreshed: true })).toEqual({ kind: 'confirmed', notice: 'Sending confirmed for this connection.' });
  });
});
