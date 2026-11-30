// Reading a selection out of a reader's DOM for NF-10 capture: the passage itself, a little text on each side so it can be found again,
// and where it starts inside its block. The block (an EPUB element, a DOCX paragraph, a PDF page text layer) is chosen by the reader.
import { CAPTURE_LIMITS } from '@nocturne/domain';
import { cleanContext, cleanQuote } from './captureLogic';

export interface SelectionParts {
  quote: string;
  prefix: string;
  suffix: string;
  /** The block the selection starts in, and the UTF-16 offset of its start inside that block's text. */
  startBlock: HTMLElement;
  startOffset: number;
  /** The first on-screen box of the selection (to place it within a page or a section). */
  rect: DOMRect;
}

export const closestEl = (n: Node | null, selector: string): HTMLElement | null => {
  const el = n && n.nodeType === 1 ? (n as Element) : n?.parentElement ?? null;
  return (el?.closest(selector) as HTMLElement | null) ?? null;
};


/**
 * Describes `range`, or returns null when it does not start inside a block the reader can name. `shown` is the selection as the user sees
 * and copies it (`Selection.toString()`, which puts a space or line break between lines and blocks); `Range.toString()` would glue the
 * lines of a PDF text layer together. The text before and after is plain concatenation of the block's text nodes.
 */
export function selectionParts(range: Range, doc: Document, blockOf: (n: Node) => HTMLElement | null, shown?: string): SelectionParts | null {
  const sb = blockOf(range.startContainer);
  if (!sb) return null;
  const eb = blockOf(range.endContainer) ?? sb;
  const pre = doc.createRange();
  pre.selectNodeContents(sb);
  pre.setEnd(range.startContainer, range.startOffset);
  const before = pre.toString();
  const post = doc.createRange();
  post.selectNodeContents(eb);
  post.setStart(range.endContainer, range.endOffset);
  const after = post.toString();
  const rects = range.getClientRects();
  const rect = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
  return {
    quote: cleanQuote(shown ?? range.toString()),
    prefix: cleanContext(before.slice(-CAPTURE_LIMITS.maxContext)),
    suffix: cleanContext(after.slice(0, CAPTURE_LIMITS.maxContext)),
    startBlock: sb, startOffset: before.length, rect
  };
}

export const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
