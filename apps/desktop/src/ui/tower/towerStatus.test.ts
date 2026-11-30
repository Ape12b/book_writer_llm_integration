// The state line of a Tower view (NF-03, refinement task 19): every state says what it is, and stale numbers are never called current.
import { describe, expect, it } from 'vitest';
import { describeStatus, type StatusInput } from './towerStatus';
import { sanitizeDrill, sanitizeTowerState, DEFAULT_TOWER_STATE } from './towerPrefs';
import { DEFAULT_LORE_FILTERS } from './loreModel';
import { DEFAULT_WORDS_FILTERS } from './wordsModel';
import { FIX, LORE } from './testFixtures';

const base: StatusInput = { what: 'word counts', state: 'fresh', staleCount: 0, documents: 7, rebuild: null };

describe('describeStatus', () => {
  it('fresh: up to date, no cancel', () => {
    const s = describeStatus(base);
    expect(s).toMatchObject({ tone: 'ok', headline: 'Word counts are up to date', canCancel: false });
  });
  it('a failed reload over fresh numbers is never called up to date (task 20)', () => {
    const s = describeStatus({ ...base, loadFailed: true });
    expect(s.tone).toBe('warn');
    expect(s.headline).toBe('Word counts could not be checked');
    expect(s.headline).not.toMatch(/up to date/i);
    expect(s.detail).toContain('Retry');
  });
  it('never computed: says nothing is stored and how to get it', () => {
    const s = describeStatus({ ...base, state: 'neverComputed', staleCount: 7 });
    expect(s.tone).toBe('warn');
    expect(s.headline).toBe('Word counts have not been calculated yet');
    expect(s.detail).toContain('Refresh');
  });
  it('partially stale: how many documents, the reason, and a warning that the numbers may be wrong', () => {
    const s = describeStatus({ ...base, state: 'partiallyStale', staleCount: 2, why: 'a document changed after it was counted' });
    expect(s.headline).toBe('2 of 7 documents out of date');
    expect(s.detail).toContain('Reason: a document changed after it was counted');
    expect(s.detail).toContain('may be wrong');
    expect(s.canCancel).toBe(false);
  });
  it('rebuilding: progress, cancel, and the old numbers are called old', () => {
    const s = describeStatus({ ...base, state: 'rebuilding', staleCount: 3, rebuild: { done: 2, total: 7 } });
    expect(s).toMatchObject({ tone: 'busy', canCancel: true, progress: { done: 2, total: 7 } });
    expect(s.headline).toBe('Refreshing word counts: 2 of 7 documents');
    expect(s.detail).toContain('old ones');
  });
  it('a refresh that was just requested already offers Cancel, before any progress is known', () => {
    const s = describeStatus({ ...base, state: 'partiallyStale', staleCount: 3, requested: true });
    expect(s).toMatchObject({ tone: 'busy', canCancel: true, headline: 'Refreshing word counts…' });
  });
  it('after a cancel it says what the refresh finished is current', () => {
    const s = describeStatus({ ...base, state: 'partiallyStale', staleCount: 2, cancelled: true });
    expect(s.detail).toContain('cancelled');
  });
  it('a failed refresh stays visible', () => {
    expect(describeStatus({ ...base, state: 'partiallyStale', staleCount: 1, lastError: 'disk full' }).detail).toContain('The last refresh failed: disk full');
    expect(describeStatus({ ...base, lastError: 'disk full' }).detail).toContain('disk full');
  });
});

describe('saved Tower state is untrusted', () => {
  it('garbage becomes the defaults', () => {
    expect(sanitizeTowerState(null)).toEqual(DEFAULT_TOWER_STATE);
    expect(sanitizeTowerState('x')).toEqual(DEFAULT_TOWER_STATE);
    expect(sanitizeTowerState({ tab: '../etc', words: 5, lore: [], drill: 7 })).toEqual(DEFAULT_TOWER_STATE);
  });
  it('keeps valid parts and drops invalid ones separately', () => {
    const s = sanitizeTowerState({
      tab: 'lore', words: { filters: { kind: 'scene', minWords: 4 }, sort: 'wordsDesc' }, lore: { filters: { type: 'place' }, sort: 'bogus' },
      drill: { loreId: LORE.mira, title: 'Mira Vale', kind: 'alias', scope: { kind: 'chapter', id: FIX.arrival } }
    });
    expect(s.tab).toBe('lore');
    expect(s.words).toEqual({ filters: { ...DEFAULT_WORDS_FILTERS, kind: 'scene', minWords: 4 }, sort: 'wordsDesc' });
    expect(s.lore).toEqual({ filters: { ...DEFAULT_LORE_FILTERS, type: 'place' }, sort: 'name' });
    expect(s.drill).toEqual({ loreId: LORE.mira, title: 'Mira Vale', kind: 'alias', scope: { kind: 'chapter', id: FIX.arrival } });
  });
  it('a drill needs a safe entry id; an unknown kind becomes "all" and a bad scope is dropped', () => {
    expect(sanitizeDrill({ loreId: '../x', kind: 'all' })).toBeNull();
    expect(sanitizeDrill({ kind: 'all' })).toBeNull();
    expect(sanitizeDrill({ loreId: LORE.mira, kind: 'zzz', scope: { kind: 'act', id: 'not-a-uuid' } })).toEqual({ loreId: LORE.mira, title: '', kind: 'all', scope: null });
    expect(sanitizeDrill(null)).toBeNull();
  });
});
