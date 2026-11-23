import { describe, expect, it } from 'vitest';
import { AppError } from './errors';
import {
  DEFAULT_READER_PREFS, clampFontSize, clampLineHeight, isReaderPrefs, overallProgress, parseLocator, resolveEpubLocator,
  type EpubLocator
} from './reader';
import { SETTING_DEFAULTS, assertSetting } from './settings';

const SRC = '11111111-1111-4111-8111-111111111111';
const loc = (over: Partial<EpubLocator> = {}): EpubLocator => ({
  v: 1, kind: 'epub', sourceId: SRC, sourceRevision: 1, spineIndex: 2, spineId: 'ch02', anchor: 17, offset: 40, progression: 0.5, quote: 'the lanterns', ...over
});
const book = (over: Partial<{ sourceId: string; sourceRevision: number }> = {}) => ({
  sourceId: SRC, sourceRevision: 1, ...over,
  spine: ['cover', 'ch01', 'ch02', 'ch03'].map((id, index) => ({ index, id, linear: true, mediaType: 'application/xhtml+xml', title: id, problem: null }))
});

describe('reader locator', () => {
  it('accepts a well-formed locator and returns a clean copy', () => {
    const l = parseLocator({ ...loc(), extra: 'ignored', quote: 'a\nb\u0000c' });
    expect(l).toEqual(loc({ quote: 'a b c' }));
    expect('extra' in l).toBe(false);
  });
  it('allows a section start (null anchor)', () => {
    expect((parseLocator(loc({ anchor: null, offset: 0, progression: 0 })) as EpubLocator).anchor).toBeNull();
  });
  it.each([
    ['not an object', 'x'], ['array', []], ['null', null], ['other kind', { ...loc(), kind: 'pdf' }], ['other version', { ...loc(), v: 2 }],
    ['bad source id', { ...loc(), sourceId: '../etc' }], ['zero revision', { ...loc(), sourceRevision: 0 }], ['negative section', { ...loc(), spineIndex: -1 }],
    ['fractional section', { ...loc(), spineIndex: 1.5 }], ['huge section', { ...loc(), spineIndex: 1e9 }], ['bad anchor', { ...loc(), anchor: -2 }],
    ['string anchor', { ...loc(), anchor: '3' }], ['negative offset', { ...loc(), offset: -1 }], ['progress above 1', { ...loc(), progression: 1.01 }],
    ['NaN progress', { ...loc(), progression: Number.NaN }], ['non-string quote', { ...loc(), quote: 5 }], ['long section id', { ...loc(), spineId: 'x'.repeat(301) }]
  ])('rejects %s', (_n, value) => {
    expect(() => parseLocator(value)).toThrow(AppError);
  });
  it('caps the quote length', () => {
    expect(parseLocator(loc({ quote: 'q'.repeat(1000) })).quote).toHaveLength(160);
  });
});

describe('resolving a stored location (L08, L09)', () => {
  it('is ok when source, revision and section agree', () => {
    expect(resolveEpubLocator(loc(), book())).toEqual({ status: 'ok', spineIndex: 2 });
  });
  it('follows a section that moved in the reading order', () => {
    const b = book();
    const moved = { ...b, spine: [b.spine[0]!, b.spine[2]!, b.spine[1]!, b.spine[3]!] };
    const r = resolveEpubLocator(loc({ spineIndex: 2, spineId: 'ch02' }), moved);
    expect(r).toMatchObject({ status: 'moved', spineIndex: 1 });
  });
  it('reports a changed stored original as stale with the nearest section and a reason, never a made-up position', () => {
    const r = resolveEpubLocator(loc(), book({ sourceRevision: 2 }));
    expect(r.status).toBe('stale');
    expect(r.status === 'stale' && r.reason).toMatch(/changed after this place was saved/);
    expect(r.spineIndex).toBe(2);
  });
  it('reports a different source and a section that no longer exists', () => {
    expect(resolveEpubLocator(loc(), book({ sourceId: '22222222-2222-4222-8222-222222222222' })).status).toBe('stale');
    const gone = resolveEpubLocator(loc({ spineIndex: 9, spineId: 'removed' }), book());
    expect(gone).toMatchObject({ status: 'stale', spineIndex: 3 }); // clamped to the last section
    expect(gone.status === 'stale' && gone.reason).toMatch(/no longer in the book/);
  });
});

describe('progress and preferences', () => {
  it('computes approximate overall progress and clamps bad inputs', () => {
    expect(overallProgress(0, 4, 0)).toBe(0);
    expect(overallProgress(1, 4, 0.5)).toBeCloseTo(0.375);
    expect(overallProgress(3, 4, 1)).toBe(1);
    expect(overallProgress(99, 4, 5)).toBe(1);
    expect(overallProgress(-3, 4, -1)).toBe(0);
    expect(overallProgress(0, 0, 0.5)).toBe(0);
  });
  it('validates reader preferences strictly, including as a setting', () => {
    expect(isReaderPrefs(DEFAULT_READER_PREFS)).toBe(true);
    expect(isReaderPrefs({ ...DEFAULT_READER_PREFS, fontSize: 11 })).toBe(false);
    expect(isReaderPrefs({ ...DEFAULT_READER_PREFS, fontSize: 18.5 })).toBe(false);
    expect(isReaderPrefs({ ...DEFAULT_READER_PREFS, lineHeight: 3 })).toBe(false);
    expect(isReaderPrefs({ ...DEFAULT_READER_PREFS, theme: 'neon' })).toBe(false);
    expect(isReaderPrefs({ ...DEFAULT_READER_PREFS, extra: 1 })).toBe(false);
    expect(isReaderPrefs(null)).toBe(false);
    expect(SETTING_DEFAULTS['reader.prefs']).toEqual(DEFAULT_READER_PREFS);
    expect(() => assertSetting('reader.prefs', { ...DEFAULT_READER_PREFS, width: 'wide', theme: 'sepia' })).not.toThrow();
    expect(() => assertSetting('reader.prefs', { fontSize: 18 })).toThrow(AppError);
  });
  it('clamps font size and line height', () => {
    expect(clampFontSize(5)).toBe(12);
    expect(clampFontSize(99)).toBe(40);
    expect(clampFontSize(18.4)).toBe(18);
    expect(clampLineHeight(0.5)).toBe(1.2);
    expect(clampLineHeight(1.75)).toBe(1.8);
    expect(clampLineHeight(9)).toBe(2.4);
  });
});
