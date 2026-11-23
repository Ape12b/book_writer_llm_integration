// Pure page-layout math for the PDF reader: where each page sits, which pages are near the viewport (the only ones that
// are drawn), and how a scroll position maps to a page index plus relative offset and back. No DOM, so it is unit-tested.
import type { PdfPageSize } from '@nocturne/domain';

export const PAGE_GAP = 14;
export const PAGE_MARGIN = 16;

export interface PageBox {
  index: number;
  /** CSS pixels from the top of the scrolling content. */
  top: number;
  height: number;
  width: number;
}

export interface PageLayout {
  boxes: PageBox[];
  /** Total scrolling height. */
  height: number;
  /** Width of the widest page. */
  width: number;
}

/** Stacks pages vertically (scroll mode) or shows just `only` (paged mode). `scale` is CSS pixels per PDF point. */
export function layoutPages(sizes: readonly PdfPageSize[], scale: number, only: number | null = null): PageLayout {
  const boxes: PageBox[] = [];
  let y = PAGE_MARGIN;
  let width = 0;
  sizes.forEach((s, index) => {
    if (only !== null && index !== only) return;
    const w = Math.max(1, Math.round(s.w * scale));
    const h = Math.max(1, Math.round(s.h * scale));
    boxes.push({ index, top: y, height: h, width: w });
    y += h + PAGE_GAP;
    if (w > width) width = w;
  });
  return { boxes, height: boxes.length ? y - PAGE_GAP + PAGE_MARGIN : 2 * PAGE_MARGIN, width };
}

/** Index into `boxes` of the box that contains `y`, or the closest one when `y` is in a gap or outside. */
function boxAt(boxes: readonly PageBox[], y: number): number {
  let lo = 0, hi = boxes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (boxes[mid]!.top <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The pages to keep drawn: those intersecting the viewport, plus `buffer` pixels above and below. */
export function visiblePages(layout: PageLayout, scrollTop: number, viewHeight: number, buffer: number): number[] {
  const { boxes } = layout;
  if (boxes.length === 0) return [];
  const from = scrollTop - buffer, to = scrollTop + viewHeight + buffer;
  const out: number[] = [];
  for (let i = boxAt(boxes, from); i < boxes.length; i++) {
    const b = boxes[i]!;
    if (b.top > to) break;
    if (b.top + b.height >= from) out.push(b.index);
  }
  return out;
}

/** The page at the top of the viewport and how far down it the top edge is (0..1 of the page height). */
export function locateTop(layout: PageLayout, scrollTop: number): { pageIndex: number; offset: number } {
  const { boxes } = layout;
  if (boxes.length === 0) return { pageIndex: 0, offset: 0 };
  // A position inside the gap or margin above a page belongs to that next page (offset 0), not the one above.
  const y = scrollTop + 1;
  let i = boxAt(boxes, y);
  const b = boxes[i]!;
  if (y > b.top + b.height && i + 1 < boxes.length) i++;
  const box = boxes[i]!;
  const offset = Math.min(1, Math.max(0, (scrollTop - box.top) / box.height));
  return { pageIndex: box.index, offset };
}

/** Scroll position that puts offset (0..1) of page pageIndex at the top of the viewport. A page that is not in the layout (paged mode shows one) gives 0. */
export function scrollTopFor(layout: PageLayout, pageIndex: number, offset: number): number {
  const b = layout.boxes.find((x) => x.index === pageIndex);
  if (!b) return 0;
  return Math.max(0, Math.round(b.top + Math.min(1, Math.max(0, offset)) * b.height));
}