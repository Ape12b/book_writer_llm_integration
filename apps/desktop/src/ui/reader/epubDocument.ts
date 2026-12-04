// Document side of the EPUB reader: the HTML document that goes into the sandboxed frame, the reader's own CSS (fonts,
// theme, scroll or column layout) and the DOM helpers that turn a place on screen into a logical position and back.
//
// The frame is `<iframe sandbox="allow-same-origin" srcdoc=...>`: no `allow-scripts`, so nothing in the book can run
// even if the sanitizer missed something, and `allow-same-origin` only lets THIS code (trusted, in the parent) read and
// style the frame. The document also carries its own restrictive CSP.
import { READER_WIDTH_PX, type EpubChapter, type ReaderMode, type ReaderPrefs } from '@nocturne/domain';

/** Space between columns in paged mode. Half of it is the left and right margin of a page. */
export const PAGE_GAP = 64;
/** Top and bottom margin of a page. */
export const PAGE_PAD_Y = 28;

const FONT_STACK: Record<ReaderPrefs['fontFamily'], string> = {
  serif: "Georgia, 'Times New Roman', serif",
  sans: "'Segoe UI', system-ui, sans-serif",
  mono: "Consolas, 'Cascadia Mono', monospace"
};

export const THEME_COLORS: Record<ReaderPrefs['theme'], { bg: string; fg: string; link: string; muted: string; rule: string }> = {
  dark: { bg: '#0d2228', fg: '#edf3f1', link: '#ebcf96', muted: '#b5c8c7', rule: '#658387' },
  light: { bg: '#f3eddf', fg: '#272b27', link: '#74541e', muted: '#5d665c', rule: '#c7b99a' },
  sepia: { bg: '#f1e6cc', fg: '#3b2f1d', link: '#7a4a12', muted: '#6b5a3d', rule: '#c7b48a' }
};

/** The reader's own stylesheet. Rebuilt and swapped in place whenever a preference, the mode or the size changes. */
export function readerCss(prefs: ReaderPrefs, mode: ReaderMode): string {
  const c = THEME_COLORS[prefs.theme];
  const width = READER_WIDTH_PX[prefs.width];
  const layout = mode === 'paged'
    ? `html { overflow: hidden; height: 100vh; }
body { box-sizing: border-box; margin: 0; padding: ${PAGE_PAD_Y}px ${PAGE_GAP / 2}px; height: 100vh; column-width: calc(100vw - ${PAGE_GAP}px); column-gap: ${PAGE_GAP}px; column-fill: auto; }
img { max-height: calc(100vh - ${PAGE_PAD_Y * 2 + 8}px); }
h1, h2, h3, h4, h5, h6 { break-after: avoid-column; }
figure, table, blockquote, pre { break-inside: avoid-column; }`
    : `html { overflow-x: hidden; overflow-y: auto; }
body { box-sizing: border-box; margin: 0 auto; padding: 32px 28px 72px; max-width: ${width + 56}px; }`;
  return `html { margin: 0; padding: 0; background: ${c.bg}; color-scheme: ${prefs.theme === 'dark' ? 'dark' : 'light'}; }
body { background: ${c.bg}; color: ${c.fg}; font-family: ${FONT_STACK[prefs.fontFamily]}; font-size: ${prefs.fontSize}px; line-height: ${prefs.lineHeight}; overflow-wrap: break-word; hyphens: auto; }
${layout}
*, *::before, *::after { animation: none !important; transition: none !important; }
.nct-book { display: block; }
.nct-book p { margin: 0 0 .8em; orphans: 2; widows: 2; }
.nct-book h1, .nct-book h2, .nct-book h3, .nct-book h4, .nct-book h5, .nct-book h6 { line-height: 1.25; margin: 1.2em 0 .5em; }
.nct-book h1 { font-size: 1.7em; } .nct-book h2 { font-size: 1.4em; } .nct-book h3 { font-size: 1.2em; } .nct-book h4, .nct-book h5, .nct-book h6 { font-size: 1.05em; }
.nct-book img { max-width: 100%; height: auto; object-fit: contain; }
.nct-book figure { margin: 1em 0; text-align: center; }
.nct-book figcaption { font-size: .85em; color: ${c.muted}; }
.nct-book blockquote { margin: 1em 1.5em; padding-left: 1em; border-left: 3px solid ${c.rule}; }
.nct-book pre { white-space: pre-wrap; font-family: ${FONT_STACK.mono}; }
.nct-book table { border-collapse: collapse; max-width: 100%; margin: 1em auto; }
.nct-book th, .nct-book td { border: 1px solid ${c.rule}; padding: .25em .6em; }
.nct-book caption { color: ${c.muted}; font-size: .9em; padding-bottom: .3em; }
.nct-book ul, .nct-book ol { padding-left: 1.6em; margin: 0 0 .8em; }
.nct-book .nct-center { text-align: center; }
.nct-book .nct-note { color: ${c.muted}; font-style: italic; border: 1px dashed ${c.rule}; border-radius: 4px; padding: 0 .35em; }
.nct-book a[href] { color: ${c.link}; text-decoration: underline; cursor: pointer; }
.nct-book a[data-nct-external] { text-decoration-style: dashed; }
.nct-book a:focus-visible { outline: 3px solid ${c.link}; outline-offset: 2px; }
.nct-book mark.nct-hit { background: ${c.link}; color: ${c.bg}; border-radius: 2px; }
.nct-book mark.nct-hit.nct-current { outline: 2px solid ${c.fg}; }
::selection { background: ${c.link}; color: ${c.bg}; }
`;
}

const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The complete document for one section. `chapter.html` and `.css` were sanitized in the main process. */
export function frameDocument(chapter: EpubChapter, lang: string, initialCss: string): string {
  const safeLang = /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8}){0,3}$/.test(lang) ? lang : 'en';
  return `<!doctype html><html lang="${safeLang}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${attr(chapter.title)}</title>
<style id="nct-reader">${initialCss}</style>
<style id="nct-book">${chapter.css}</style>
</head><body><div class="nct-book" data-section="${chapter.spineIndex}">${chapter.html}</div></body></html>`;
}

// ---- Page and scroll geometry --------------------------------------------------------------------------------------------

/** Number of pages given the scroll width of a column layout whose page stride is `stride`. */
export function pageCount(scrollWidth: number, stride: number): number {
  if (stride <= 0) return 1;
  return Math.max(1, Math.round((scrollWidth + PAGE_GAP / 2) / stride));
}

/** Page (0-based) that holds the document x coordinate `x`. */
export function pageForX(x: number, stride: number, pages: number): number {
  if (stride <= 0) return 0;
  return Math.min(pages - 1, Math.max(0, Math.floor(x / stride)));
}

export const clampPage = (page: number, pages: number): number => Math.min(Math.max(0, page), Math.max(0, pages - 1));

// ---- Logical positions -------------------------------------------------------------------------------------------------

export interface DomPosition {
  /** `data-nb` of the element, null when nothing could be read. */
  anchor: number | null;
  /** UTF-16 offset into that element's text. */
  offset: number;
  quote: string;
}

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

export interface ViewTest {
  /** True when a box is at or after the start of the view (monotonic along the reading order). */
  atOrAfterStart(r: DOMRect): boolean;
  /** True when a box is inside the view. */
  inside(r: DOMRect): boolean;
}

/**
 * The first line of text that is fully in view, as a logical position. It walks the text nodes in reading order and
 * binary-searches by layout box, so it does not depend on hit testing (which is unreliable inside scrolled columns).
 * Returns null on a view with no text (for example a picture page).
 */
export function capturePosition(doc: Document, view: ViewTest): DomPosition | null {
  const root = doc.querySelector('.nct-book');
  if (!root) return null;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, { acceptNode: (n: Node) => (/\S/.test((n as Text).data) ? 1 : 3) } as unknown as NodeFilter);
  const nodes: Text[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) nodes.push(n);
  if (nodes.length === 0) return null;
  const range = doc.createRange();
  const lastBox = (n: Text): DOMRect | null => {
    range.selectNodeContents(n);
    const rs = range.getClientRects();
    return rs.length ? rs[rs.length - 1]! : null;
  };
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const b = lastBox(nodes[mid]!);
    if (b && view.atOrAfterStart(b)) hi = mid; else lo = mid + 1;
  }
  const node = nodes[lo];
  if (!node) return null;
  const charBox = (i: number): DOMRect | null => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const rs = range.getClientRects();
    return rs.length ? rs[0]! : null;
  };
  let a = 0;
  let z = node.data.length - 1;
  while (a < z) {
    const mid = (a + z) >> 1;
    const b = charBox(mid);
    if (b && view.atOrAfterStart(b)) z = mid; else a = mid + 1;
  }
  let i = a;
  while (i < node.data.length - 1 && /\s/.test(node.data[i]!)) i++;
  const box = charBox(i);
  if (!box || !view.inside(box)) return null;
  const host = node.parentElement?.closest('[data-nb]');
  if (!host || !root.contains(host)) return null;
  const pre = doc.createRange();
  pre.selectNodeContents(host);
  pre.setEnd(node, i);
  const offset = pre.toString().length;
  const quote = norm((host.textContent ?? '').slice(offset, offset + 120)).slice(0, 60);
  return { anchor: Number(host.getAttribute('data-nb')), offset, quote };
}
/** A one-character range at `offset` inside the element numbered `anchor`, or null if there is no such element. */
export function rangeAt(doc: Document, anchor: number, offset: number): Range | null {
  if (!Number.isInteger(anchor) || anchor < 0) return null;
  const el = doc.querySelector(`.nct-book [data-nb="${anchor}"]`);
  if (!el) return null;
  const walker = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let remaining = Math.max(0, offset);
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    last = n;
    if (remaining <= n.data.length) return charRange(doc, n, remaining);
    remaining -= n.data.length;
  }
  if (last) return charRange(doc, last, last.data.length);
  const r = doc.createRange();
  r.selectNodeContents(el);
  r.collapse(true);
  return r;
}

function charRange(doc: Document, node: Text, offset: number): Range {
  const r = doc.createRange();
  const len = node.data.length;
  if (offset < len) { r.setStart(node, offset); r.setEnd(node, offset + 1); }
  else if (len > 0) { r.setStart(node, len - 1); r.setEnd(node, len); }
  else r.selectNodeContents(node);
  return r;
}

/** The on-screen box of a range or element; falls back to the parent element when the range has no box. */
export function boxOf(range: Range): DOMRect {
  const rects = range.getClientRects();
  const first = rects.item(0);
  if (first && (first.width > 0 || first.height > 0)) return first;
  const host = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : (range.startContainer as Element);
  return (host ?? range.commonAncestorContainer as Element).getBoundingClientRect();
}

/** Plain text of the document, for search. */
export function textOf(doc: Document): string {
  return doc.querySelector('.nct-book')?.textContent ?? '';
}

/** Removes search highlights from the document. */
export function clearHits(doc: Document): void {
  for (const m of Array.from(doc.querySelectorAll('mark.nct-hit'))) {
    const parent = m.parentNode;
    if (!parent) continue;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  }
}

/**
 * Wraps every case-insensitive match of `query` in `<mark class="nct-hit">`. Returns the marks in document order.
 * Only the reader's own code runs here; the text comes from the already-sanitized book text.
 */
export function markHits(doc: Document, query: string, max = 500): HTMLElement[] {
  clearHits(doc);
  const q = query.toLowerCase();
  if (!q) return [];
  const root = doc.querySelector('.nct-book');
  if (!root) return [];
  const walker = doc.createTreeWalker(root, 4);
  const nodes: Text[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) nodes.push(n);
  let total = 0;
  for (const node of nodes) {
    if (total >= max) break;
    const lower = node.data.toLowerCase();
    const found: number[] = [];
    for (let i = lower.indexOf(q); i >= 0 && total + found.length < max; i = lower.indexOf(q, i + q.length)) found.push(i);
    // Wrap from the end of the node so the earlier offsets stay valid.
    for (let k = found.length - 1; k >= 0; k--) {
      const r = doc.createRange();
      r.setStart(node, found[k]!);
      r.setEnd(node, found[k]! + q.length);
      const mark = doc.createElement('mark');
      mark.className = 'nct-hit';
      r.surroundContents(mark);
    }
    total += found.length;
  }
  return Array.from(doc.querySelectorAll<HTMLElement>('mark.nct-hit'));
}
