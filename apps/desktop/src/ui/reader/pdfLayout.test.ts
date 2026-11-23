import { describe, expect, it } from 'vitest';
import { PAGE_GAP, PAGE_MARGIN, layoutPages, locateTop, scrollTopFor, visiblePages } from './pdfLayout';

const sizes = Array.from({ length: 100 }, () => ({ w: 100, h: 200 }));

describe('PDF page layout', () => {
  it('stacks pages with a gap and margins and measures the whole scroll height', () => {
    const l = layoutPages(sizes.slice(0, 3), 1);
    expect(l.boxes.map((b) => b.top)).toEqual([PAGE_MARGIN, PAGE_MARGIN + 200 + PAGE_GAP, PAGE_MARGIN + 2 * (200 + PAGE_GAP)]);
    expect(l.height).toBe(3 * 200 + 2 * PAGE_GAP + 2 * PAGE_MARGIN);
    expect(l.width).toBe(100);
  });
  it('scales every page, keeps different sizes, and shows just one page in paged mode', () => {
    const l = layoutPages([{ w: 100, h: 200 }, { w: 300, h: 100 }], 2);
    expect(l.boxes.map((b) => [b.width, b.height])).toEqual([[200, 400], [600, 200]]);
    const one = layoutPages([{ w: 100, h: 200 }, { w: 300, h: 100 }], 2, 1);
    expect(one.boxes).toHaveLength(1);
    expect(one.boxes[0]).toMatchObject({ index: 1, top: PAGE_MARGIN, width: 600 });
  });
  it('an empty document has an empty layout', () => {
    expect(layoutPages([], 1).boxes).toEqual([]);
    expect(visiblePages(layoutPages([], 1), 0, 500, 100)).toEqual([]);
    expect(locateTop(layoutPages([], 1), 0)).toEqual({ pageIndex: 0, offset: 0 });
  });

  it('draws only the pages near the viewport (virtualization), not the whole document', () => {
    const l = layoutPages(sizes, 1);
    const shown = visiblePages(l, 5000, 800, 600);
    expect(shown.length).toBeLessThan(16);
    expect(shown).toEqual([...shown].sort((a, b) => a - b));
    const stride = 200 + PAGE_GAP;
    // every page that intersects [scrollTop - buffer, scrollTop + view + buffer] is drawn, and no page outside that range is
    const from = 5000 - 600, to = 5000 + 800 + 600;
    for (let i = 0; i < 100; i++) {
      const top = PAGE_MARGIN + i * stride;
      const inRange = top + 200 >= from && top <= to;
      expect(shown.includes(i), `page ${i}`).toBe(inRange);
    }
  });
  it('at the very top and bottom of the document the window is clipped to existing pages', () => {
    const l = layoutPages(sizes, 1);
    expect(visiblePages(l, 0, 800, 0)[0]).toBe(0);
    const last = visiblePages(l, l.height - 800, 800, 0);
    expect(last.at(-1)).toBe(99);
  });

  it('maps a scroll position to the page at the top and the relative offset down it', () => {
    const l = layoutPages(sizes, 1);
    expect(locateTop(l, 0)).toEqual({ pageIndex: 0, offset: 0 });
    const t = PAGE_MARGIN + 3 * (200 + PAGE_GAP);
    expect(locateTop(l, t)).toEqual({ pageIndex: 3, offset: 0 });
    expect(locateTop(l, t + 100).pageIndex).toBe(3);
    expect(locateTop(l, t + 100).offset).toBeCloseTo(0.5, 10);
    // in the gap above a page the next page is "at the top", with offset 0
    expect(locateTop(l, t - 5)).toEqual({ pageIndex: 3, offset: 0 });
  });
  it('a place survives a zoom change: the same page and relative offset map to the new scroll position', () => {
    const at = { pageIndex: 7, offset: 0.37 };
    for (const scale of [0.5, 1, 1.5, 3.25]) {
      const l = layoutPages(sizes, scale);
      const back = locateTop(l, scrollTopFor(l, at.pageIndex, at.offset));
      expect(back.pageIndex).toBe(at.pageIndex);
      expect(back.offset).toBeCloseTo(at.offset, 2);
    }
  });
  it('scrollTopFor clamps the offset, and a page that is not in the layout gives 0', () => {
    const l = layoutPages(sizes, 1);
    expect(scrollTopFor(l, 2, 5)).toBe(PAGE_MARGIN + 2 * (200 + PAGE_GAP) + 200);
    expect(scrollTopFor(l, 2, -5)).toBe(PAGE_MARGIN + 2 * (200 + PAGE_GAP));
    expect(scrollTopFor(layoutPages(sizes, 1, 4), 2, 0)).toBe(0);
  });
});
