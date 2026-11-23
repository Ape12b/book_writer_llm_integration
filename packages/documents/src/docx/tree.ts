// A small element tree for the XML parts of a DOCX, built on the same bounded tokenizer the EPUB code uses.
// Names are lower-case without namespace prefix ("w:rPr" -> "rpr", "a:blip" -> "blip"); attribute names are lower-case and
// keep their prefix ("w:val", "r:embed"). No DTD or custom entity is ever expanded and nothing is fetched.
import { MAX_TOKENS, tokenize } from '../epub/markup';

export interface XEl {
  name: string;
  attrs: Record<string, string>;
  children: (XEl | string)[];
}

const NO_RAW_TEXT: ReadonlySet<string> = new Set();
const MAX_DEPTH = 120;

export interface ParsedXml {
  root: XEl;
  /** True when the tokenizer stopped at its token limit, so the tree is incomplete. */
  truncated: boolean;
}

export function parseXml(src: string): ParsedXml {
  const root: XEl = { name: '#root', attrs: {}, children: [] };
  const stack: XEl[] = [root];
  let tokens = 0;
  for (const t of tokenize(src, NO_RAW_TEXT)) {
    if (t.type !== 'text') tokens++;
    const top = stack[stack.length - 1]!;
    if (t.type === 'text') {
      if (t.text) top.children.push(t.text);
    } else if (t.type === 'start') {
      const el: XEl = { name: t.name, attrs: t.attrs, children: [] };
      if (stack.length >= MAX_DEPTH) continue; // too deep: the element is dropped, its text is kept in the parent
      top.children.push(el);
      if (!t.selfClosing) stack.push(el);
    } else {
      // Close the nearest open element with this name; a stray end tag is ignored.
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.name === t.name) { stack.length = i; break; }
      }
    }
  }
  return { root, truncated: tokens >= MAX_TOKENS - 2 };
}

export const els = (e: XEl): XEl[] => e.children.filter((c): c is XEl => typeof c !== 'string');
export const child = (e: XEl, name: string): XEl | undefined => els(e).find((c) => c.name === name);
export const childrenNamed = (e: XEl, name: string): XEl[] => els(e).filter((c) => c.name === name);
export const attr = (e: XEl | undefined, name: string): string | undefined => e?.attrs[name];

/** Every descendant element with this name (document order). */
export function descendants(e: XEl, name: string, out: XEl[] = []): XEl[] {
  for (const c of e.children) {
    if (typeof c === 'string') continue;
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

export function textOf(e: XEl): string {
  let s = '';
  for (const c of e.children) s += typeof c === 'string' ? c : textOf(c);
  return s;
}
