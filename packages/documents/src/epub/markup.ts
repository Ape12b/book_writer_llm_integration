// A small, tolerant markup tokenizer for EPUB XHTML, OPF, NCX and navigation documents.
// It never builds a DOM, never expands custom entities or DTDs and never fetches anything. Work is bounded by the
// size of its input and by MAX_TOKENS. Names are lower-cased with any namespace prefix removed ("dc:title" -> "title");
// attribute names keep their prefix ("xlink:href", "epub:type").

export interface StartToken { type: 'start'; name: string; attrs: Record<string, string>; selfClosing: boolean }
export interface EndToken { type: 'end'; name: string }
export interface TextToken { type: 'text'; text: string }
export type Token = StartToken | EndToken | TextToken;

export const MAX_TOKENS = 1_500_000;
const MAX_ATTRS = 64;

/** Elements whose content is raw text, not markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'noembed', 'noframes', 'xmp', 'noscript']);

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  sbquo: '‚', bdquo: '„', hellip: '…', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷', laquo: '«', raquo: '»',
  bull: '•', middot: '·', sect: '§', para: '¶', euro: '€', pound: '£', yen: '¥', cent: '¢', iexcl: '¡', iquest: '¿', shy: '\u00ad', thinsp: '\u2009',
  ensp: '\u2002', emsp: '\u2003', zwj: '\u200d', zwnj: '\u200c', dagger: '†', Dagger: '‡', permil: '‰', prime: '′', Prime: '″', larr: '←', rarr: '→',
  uarr: '↑', darr: '↓', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ', ordf: 'ª', ordm: 'º', not: '¬', macr: '¯',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
  Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø',
  Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', szlig: 'ß', agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
  aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò',
  oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ'
};

/** Decodes numeric references and the named entities above. Unknown names stay as written (never expanded or fetched). */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,9});/g, (m, e: string) => {
    if (e.startsWith('#')) {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
    }
    return NAMED[e] ?? m;
  });
}

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';
const localName = (n: string): string => { const i = n.indexOf(':'); return (i >= 0 ? n.slice(i + 1) : n).toLowerCase(); };

/** Parses the inside of a start tag (after the name) into attributes. Returns the index just after `>` and whether it self-closes. */
function readAttributes(src: string, from: number): { attrs: Record<string, string>; end: number; selfClosing: boolean } {
  const attrs: Record<string, string> = {};
  let i = from;
  let count = 0;
  const n = src.length;
  for (;;) {
    while (i < n && (isSpace(src[i]!) || src[i] === '/' && src[i + 1] !== '>')) i++;
    if (i >= n) return { attrs, end: n, selfClosing: false };
    if (src[i] === '>') return { attrs, end: i + 1, selfClosing: false };
    if (src[i] === '/' && src[i + 1] === '>') return { attrs, end: i + 2, selfClosing: true };
    let j = i;
    while (j < n && !isSpace(src[j]!) && src[j] !== '=' && src[j] !== '>' && !(src[j] === '/' && src[j + 1] === '>')) j++;
    const name = src.slice(i, j).toLowerCase();
    i = j;
    while (i < n && isSpace(src[i]!)) i++;
    let value = '';
    if (src[i] === '=') {
      i++;
      while (i < n && isSpace(src[i]!)) i++;
      const q = src[i];
      if (q === '"' || q === "'") {
        const close = src.indexOf(q, i + 1);
        const stop = close < 0 ? n : close;
        value = src.slice(i + 1, stop);
        i = close < 0 ? n : close + 1;
      } else {
        let k = i;
        while (k < n && !isSpace(src[k]!) && src[k] !== '>') k++;
        value = src.slice(i, k);
        i = k;
      }
    }
    if (name && count < MAX_ATTRS && !(name in attrs)) {
      attrs[name] = decodeEntities(value);
      count++;
    }
  }
}

/** Splits markup into start, end and text tokens. Comments, processing instructions and doctypes are skipped; CDATA becomes text. */
export function* tokenize(src: string, rawText: ReadonlySet<string> = RAW_TEXT): Generator<Token> {
  const n = src.length;
  let i = 0;
  let emitted = 0;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) {
      yield { type: 'text', text: decodeEntities(src.slice(i)) };
      return;
    }
    if (lt > i) yield { type: 'text', text: decodeEntities(src.slice(i, lt)) };
    if (++emitted > MAX_TOKENS) return;
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt + 9);
      yield { type: 'text', text: src.slice(lt + 9, e < 0 ? n : e) };
      i = e < 0 ? n : e + 3;
      continue;
    }
    const next = src[lt + 1];
    if (next === '!' || next === '?') {
      const e = src.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (next === '/') {
      const e = src.indexOf('>', lt + 2);
      const raw = src.slice(lt + 2, e < 0 ? n : e).trim();
      i = e < 0 ? n : e + 1;
      if (/^[A-Za-z][^\s/>]*$/.test(raw)) yield { type: 'end', name: localName(raw) };
      continue;
    }
    if (next === undefined || !/[A-Za-z]/.test(next)) {
      yield { type: 'text', text: '<' };
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    while (j < n && !isSpace(src[j]!) && src[j] !== '>' && !(src[j] === '/' && src[j + 1] === '>')) j++;
    const name = localName(src.slice(lt + 1, j));
    const { attrs, end, selfClosing } = readAttributes(src, j);
    i = end;
    yield { type: 'start', name, attrs, selfClosing };
    if (!selfClosing && rawText.has(name)) {
      const re = new RegExp(`</(?:[A-Za-z0-9_.-]+:)?${name}\\s*>`, 'gi');
      re.lastIndex = i;
      const m = re.exec(src);
      const stop = m ? m.index : n;
      const body = src.slice(i, stop);
      if (body) yield { type: 'text', text: name === 'title' || name === 'textarea' ? decodeEntities(body) : body };
      yield { type: 'end', name };
      i = m ? stop + m[0].length : n;
    }
  }
}

/** Plain text of an inline run: collapses whitespace, trims. */
export const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();
