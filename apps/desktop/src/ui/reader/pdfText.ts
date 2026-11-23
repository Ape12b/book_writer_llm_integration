// Helpers over a rendered PDF.js text layer: search highlights (CSS Custom Highlight API, no DOM changes) and a short
// quote of the words at the top of the view for locations and bookmarks.

/** Ranges of case-insensitive matches of `query` in a text layer. Matches may span several text runs. */
export function findRanges(root: HTMLElement, query: string, limit = 400): Range[] {
  const q = query.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!q) return [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    nodes.push(t);
    starts.push(text.length);
    text += t.data;
  }
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return []; // a character changed length when lower-cased; offsets would not map back
  const at = (offset: number): { node: Text; offset: number } | null => {
    let lo = 0, hi = nodes.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= offset) lo = mid; else hi = mid - 1; }
    const node = nodes[lo];
    return node ? { node, offset: Math.min(node.data.length, offset - starts[lo]!) } : null;
  };
  const out: Range[] = [];
  for (let from = 0; out.length < limit;) {
    const i = lower.indexOf(q, from);
    if (i < 0) break;
    const a = at(i), b = at(i + q.length);
    if (a && b) {
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      out.push(r);
    }
    from = i + Math.max(1, q.length);
  }
  return out;
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (): HighlightRegistry | null => (CSS as unknown as { highlights?: HighlightRegistry }).highlights ?? null;
const HighlightCtor = (): (new (...r: Range[]) => unknown) | null => (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null;

/** Marks all matches (`pdf-find`) and the chosen one (`pdf-find-current`). Returns the chosen range, if any. */
export function setFindHighlights(ranges: Range[], current: number): Range | null {
  const reg = registry(), H = HighlightCtor();
  if (!reg || !H) return ranges[Math.min(current, ranges.length - 1)] ?? null;
  reg.set('pdf-find', new H(...ranges));
  const cur = ranges[Math.min(current, ranges.length - 1)] ?? null;
  if (cur) reg.set('pdf-find-current', new H(cur)); else reg.delete('pdf-find-current');
  return cur;
}

export function clearFindHighlights(): void {
  const reg = registry();
  reg?.delete('pdf-find');
  reg?.delete('pdf-find-current');
}

/** The first words at or below the top edge of `scroller`, from the text layer of one page. Empty when the page has none. */
export function quoteAtTop(scroller: HTMLElement, pageEl: HTMLElement | null, max = 120): string {
  if (!pageEl) return '';
  const top = scroller.getBoundingClientRect().top;
  const spans = [...pageEl.querySelectorAll<HTMLElement>('.textLayer > span:not(.markedContent), .textLayer .markedContent > span')];
  let text = '';
  for (const s of spans) {
    if (s.getBoundingClientRect().bottom < top + 2) continue;
    text += (s.textContent ?? '') + ' ';
    if (text.length >= max) break;
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}
