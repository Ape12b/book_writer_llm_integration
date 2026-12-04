import { describe, expect, it } from 'vitest';
import { AppError } from './errors';
import { parseLocator, type PdfLocator } from './reader';
import {
  CSS_PX_PER_POINT, DEFAULT_PDF_ZOOM, PDF_ZOOM, isPdfZoom, largestPage, parsePageInput, pdfProgress, pdfTextNotices, resolvePdfLocator,
  scalePercent, stepPercent, textCoverage, zoomScale
} from './pdf';
import { SETTING_DEFAULTS, assertSetting } from './settings';

const SRC = '22222222-2222-4222-8222-222222222222';
const loc = (over: Partial<PdfLocator> = {}): PdfLocator => ({ v: 1, kind: 'pdf', sourceId: SRC, sourceRevision: 3, pageIndex: 4, pageCount: 10, offset: 0.25, quote: 'words here', ...over });
const doc = { sourceId: SRC, sourceRevision: 3, pageCount: 10 };
const LETTER = { w: 612, h: 792 };

describe('zoom math (L05)', () => {
  it('100% is actual size: one PDF point is 96/72 CSS pixels', () => {
    expect(zoomScale({ mode: 'percent', percent: 100 }, [LETTER], { w: 800, h: 600 })).toBeCloseTo(CSS_PX_PER_POINT, 10);
    expect(zoomScale({ mode: 'percent', percent: 150 }, [LETTER], { w: 100, h: 100 })).toBeCloseTo(1.5 * CSS_PX_PER_POINT, 10);
  });
  it('fit width fills the padded width, fit page also respects the height', () => {
    const view = { w: 1000, h: 500 };
    const fw = zoomScale({ mode: 'fitWidth', percent: 100 }, [LETTER], view);
    expect(fw * LETTER.w).toBeCloseTo(1000 - 48, 6);
    const fp = zoomScale({ mode: 'fitPage', percent: 100 }, [LETTER], view);
    expect(fp * LETTER.h).toBeCloseTo(500 - 48, 6);
    expect(fp).toBeLessThan(fw);
    // a tall view makes fit page equal fit width
    expect(zoomScale({ mode: 'fitPage', percent: 100 }, [LETTER], { w: 600, h: 4000 })).toBeCloseTo(zoomScale({ mode: 'fitWidth', percent: 100 }, [LETTER], { w: 600, h: 4000 }), 10);
  });
  it('fit uses the largest page in each direction so the scale does not change between pages', () => {
    const sizes = [{ w: 300, h: 400 }, { w: 612, h: 792 }, { w: 700, h: 300 }];
    expect(largestPage(sizes)).toEqual({ w: 700, h: 792 });
    expect(largestPage([])).toEqual({ w: 612, h: 792 });
  });
  it('keeps every result inside 25%..400%, even for a zero-size view', () => {
    expect(scalePercent(zoomScale({ mode: 'fitWidth', percent: 100 }, [LETTER], { w: 0, h: 0 }))).toBe(PDF_ZOOM.min);
    expect(scalePercent(zoomScale({ mode: 'fitWidth', percent: 100 }, [{ w: 10, h: 10 }], { w: 5000, h: 5000 }))).toBe(PDF_ZOOM.max);
    expect(scalePercent(zoomScale({ mode: 'percent', percent: 9999 }, [LETTER], { w: 1, h: 1 }))).toBe(PDF_ZOOM.max);
  });
  it('steps from any percentage to the next step and stops at the ends', () => {
    expect(stepPercent(100, 1)).toBe(125);
    expect(stepPercent(100, -1)).toBe(75);
    expect(stepPercent(88, 1)).toBe(100);
    expect(stepPercent(88, -1)).toBe(75);
    expect(stepPercent(400, 1)).toBe(400);
    expect(stepPercent(25, -1)).toBe(25);
    expect(stepPercent(26, -1)).toBe(25);
  });
  it('validates the stored zoom strictly, as a setting too', () => {
    expect(isPdfZoom(DEFAULT_PDF_ZOOM)).toBe(true);
    expect(isPdfZoom({ mode: 'percent', percent: 150 })).toBe(true);
    for (const bad of [null, [], {}, { mode: 'fitWidth' }, { mode: 'huge', percent: 100 }, { mode: 'percent', percent: 24 }, { mode: 'percent', percent: 401 }, { mode: 'percent', percent: 100.5 }, { mode: 'percent', percent: '100' }, { mode: 'percent', percent: 100, extra: 1 }]) {
      expect(isPdfZoom(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(SETTING_DEFAULTS['reader.pdfZoom']).toEqual(DEFAULT_PDF_ZOOM);
    expect(() => assertSetting('reader.pdfZoom', { mode: 'percent', percent: 150 })).not.toThrow();
    expect(() => assertSetting('reader.pdfZoom', { mode: 'percent', percent: 5 })).toThrow(AppError);
  });
});

describe('page number input (L05)', () => {
  it('accepts whole numbers from 1 to the page count and returns a zero-based index', () => {
    expect(parsePageInput('1', 12)).toEqual({ ok: true, pageIndex: 0 });
    expect(parsePageInput(' 12 ', 12)).toEqual({ ok: true, pageIndex: 11 });
    expect(parsePageInput('007', 12)).toEqual({ ok: true, pageIndex: 6 });
  });
  it.each([['', /Type a page number from 1 to 12/], ['0', /Choose a page from 1 to 12/], ['13', /has 12 pages/], ['-3', /is not a page number/], ['2.5', /is not a page number/], ['abc', /is not a page number/], ['1e3', /is not a page number/], ['99999999', /is not a page number/]])(
    'rejects %j with an explanation and no page', (text, why) => {
      const r = parsePageInput(text, 12);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(why);
    });
  it('says "1 page" for a one-page document', () => {
    const r = parsePageInput('2', 1);
    expect(r.ok === false && r.message).toMatch(/has 1 page\./);
  });
});

describe('PDF locator (L08)', () => {
  it('is validated and cleaned like the EPUB locator', () => {
    expect(parseLocator(loc({ quote: 'a\u0000b\n c' }))).toEqual(loc({ quote: 'a b  c' }));
    expect(parseLocator({ ...loc(), extra: 1 })).toEqual(loc());
  });
  it.each([
    ['page past the end', { pageIndex: 10 }], ['negative page', { pageIndex: -1 }], ['fractional page', { pageIndex: 1.5 }], ['zero pages', { pageCount: 0, pageIndex: 0 }],
    ['absurd page count', { pageCount: 10_000_000 }], ['offset above 1', { offset: 1.01 }], ['offset NaN', { offset: Number.NaN }], ['bad source', { sourceId: 'nope' }], ['revision 0', { sourceRevision: 0 }], ['quote not a string', { quote: 7 as unknown as string }]
  ])('rejects %s', (_n, over) => {
    expect(() => parseLocator({ ...loc(), ...over })).toThrow(AppError);
  });
  it('is stored as a page and a relative offset, never a pixel position', () => {
    expect(Object.keys(parseLocator(loc())).sort()).toEqual(['kind', 'offset', 'pageCount', 'pageIndex', 'quote', 'sourceId', 'sourceRevision', 'v']);
  });
});

describe('resolving a stored PDF location (L08, L09)', () => {
  it('is ok when the copy, revision and page count agree', () => {
    expect(resolvePdfLocator(loc(), doc)).toEqual({ status: 'ok', pageIndex: 4, offset: 0.25 });
  });
  it('explains a different copy, a changed revision, a page that is gone and a changed page count', () => {
    expect(resolvePdfLocator(loc(), { ...doc, sourceId: '33333333-3333-4333-8333-333333333333' })).toMatchObject({ status: 'stale', pageIndex: 0, reason: expect.stringContaining('different copy') });
    expect(resolvePdfLocator(loc(), { ...doc, sourceRevision: 4 })).toMatchObject({ status: 'stale', pageIndex: 4, reason: expect.stringContaining('nearest page') });
    expect(resolvePdfLocator(loc({ pageIndex: 9 }), { ...doc, pageCount: 5 })).toMatchObject({ status: 'stale', pageIndex: 4, reason: expect.stringContaining('page 10') });
    expect(resolvePdfLocator(loc({ pageIndex: 2 }), { ...doc, pageCount: 12 })).toMatchObject({ status: 'stale', pageIndex: 2, reason: expect.stringContaining('from 10 to 12') });
  });
  it('a revision change wins over a page that is out of range, and the nearest page is always inside the document', () => {
    for (const pageCount of [1, 3, 10, 50]) {
      for (const sourceRevision of [3, 4]) {
        const r = resolvePdfLocator(loc({ pageIndex: 9 }), { ...doc, pageCount, sourceRevision });
        expect(r.pageIndex).toBeGreaterThanOrEqual(0);
        expect(r.pageIndex).toBeLessThan(pageCount);
      }
    }
  });
  it('progress is 0 at the top of page 1 and 1 at the bottom of the last page, and clamps bad input', () => {
    expect(pdfProgress(0, 10, 0)).toBe(0);
    expect(pdfProgress(9, 10, 1)).toBe(1);
    expect(pdfProgress(4, 10, 0.5)).toBeCloseTo(0.45, 10);
    expect(pdfProgress(99, 10, 5)).toBe(1);
    expect(pdfProgress(-3, 10, -1)).toBe(0);
    expect(pdfProgress(0, 0, 0)).toBe(0);
  });
});

describe('text-layer capability report (L03, L05)', () => {
  it('classifies text, scanned, mixed and unchecked documents', () => {
    expect(textCoverage('TTTT').kind).toBe('text');
    expect(textCoverage('NNN').kind).toBe('scanned');
    expect(textCoverage('TNT')).toMatchObject({ kind: 'mixed', withoutText: [1], withText: 2 });
    expect(textCoverage('???').kind).toBe('unknown');
    expect(textCoverage('').kind).toBe('unknown');
    expect(textCoverage('NN?').kind).toBe('mixed');
  });
  it('says nothing for a fully searchable document and names the problem otherwise', () => {
    expect(pdfTextNotices('TTT')).toEqual([]);
    expect(pdfTextNotices('N')[0]).toMatch(/None of this document's 1 page has a text layer.*OCR/);
    expect(pdfTextNotices('TNTN')[0]).toMatch(/2 of 4 pages have no text layer \(pages 2, 4\).*cannot be searched or selected.*Select region.*local English OCR/);
    expect(pdfTextNotices('TNT?')).toHaveLength(2);
    expect(pdfTextNotices('T?')[0]).toMatch(/covered only 1 of 2 pages/);
  });
  it('shortens a long list of pages without text', () => {
    const map = 'T' + 'N'.repeat(30);
    const [n] = pdfTextNotices(map);
    expect(n).toMatch(/30 of 31 pages/);
    expect(n).toMatch(/2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 and 18 more/);
  });
});
