// Text blocks of an EPUB section for indexing (G05). They are read from the SANITIZED section HTML, so everything that reaches the
// index passed the same allowlist as what the reader shows: scripts, styles, remote resources and "image not shown" notes are
// never indexed. Each block carries `data-nb`, the same element anchor the reader's locators use, so a citation can open the
// reader at the element.
import { tokenize } from './markup';

export interface EpubTextBlock {
  /** `data-nb` of the nearest enclosing block element, or null for loose text at the top of the section. */
  anchor: number | null;
  text: string;
  /** 1 to 6 for a heading block, else 0. */
  heading: number;
}

const BLOCK = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'td', 'th', 'blockquote', 'pre', 'figcaption', 'caption',
  'div', 'section', 'article', 'aside', 'header', 'footer', 'address', 'nav'
]);
const VOID = new Set(['br', 'hr', 'img', 'col', 'wbr']);

/** Splits sanitized section HTML into text blocks in reading order. */
export function blocksFromSanitizedHtml(html: string): EpubTextBlock[] {
  const out: EpubTextBlock[] = [];
  const stack: { name: string; nb: number | null; note: boolean }[] = [];
  let noteDepth = 0;
  let current: { anchor: number | null; heading: number; parts: string[] } | null = null;
  const flush = (): void => {
    if (!current) return;
    const text = current.parts.join('').replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text !== '') out.push({ anchor: current.anchor, text, heading: current.heading });
    current = null;
  };
  const nearest = (): { nb: number | null; name: string } => {
    for (let i = stack.length - 1; i >= 0; i--) if (BLOCK.has(stack[i]!.name)) return { nb: stack[i]!.nb, name: stack[i]!.name };
    return { nb: null, name: '' };
  };
  for (const t of tokenize(html)) {
    if (t.type === 'start') {
      if (VOID.has(t.name)) { if (t.name === 'br' && current && noteDepth === 0) current.parts.push('\n'); continue; }
      const nb = /^\d{1,9}$/.test(t.attrs['data-nb'] ?? '') ? Number(t.attrs['data-nb']) : null;
      const note = t.name === 'span' && /(^|\s)nct-note(\s|$)/.test(t.attrs.class ?? '');
      if (!t.selfClosing) stack.push({ name: t.name, nb, note });
      if (note) noteDepth++;
      if (BLOCK.has(t.name)) flush();
    } else if (t.type === 'end') {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.name === t.name) {
          while (stack.length > i) { const o = stack.pop()!; if (o.note) noteDepth--; if (BLOCK.has(o.name)) flush(); }
          break;
        }
      }
    } else if (noteDepth === 0) {
      const b = nearest();
      if (!current || current.anchor !== b.nb) {
        flush();
        current = { anchor: b.nb, heading: /^h[1-6]$/.test(b.name) ? Number(b.name[1]) : 0, parts: [] };
      }
      current.parts.push(t.text);
    }
  }
  flush();
  return out;
}
