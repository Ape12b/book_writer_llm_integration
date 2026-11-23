// Tiny, bounded XML text helpers for reading package metadata (EPUB OPF, DOCX core properties).
// This is deliberately not an XML parser: it never expands custom entities or loads DTDs and external
// references, so a hostile document cannot make it read files or the network. Only the five predefined
// entities and numeric character references are decoded.

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Unwraps CDATA, drops nested markup, decodes the predefined entities and collapses whitespace. */
export function xmlText(raw: string): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  return unwrapped
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (m, e: string) => {
      if (e.startsWith('#')) {
        const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
      }
      return NAMED[e] ?? m;
    })
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const NAME = '(?:[A-Za-z0-9_.-]+:)?';

/** Text content of every `<prefix:local>…</prefix:local>` element (first `max`), already decoded. Empty ones are skipped. */
export function elementTexts(xml: string, local: string, max = 20): string[] {
  const re = new RegExp(`<${NAME}${local}(?:\\s[^>]*)?>([\\s\\S]*?)</${NAME}${local}\\s*>`, 'g');
  const out: string[] = [];
  for (let m = re.exec(xml); m && out.length < max; m = re.exec(xml)) {
    const t = xmlText(m[1] ?? '');
    if (t) out.push(t);
  }
  return out;
}

/** Raw opening tags (`<item …/>`) of every `local` element, for attribute lookups. */
export function openingTags(xml: string, local: string, max = 5000): string[] {
  const re = new RegExp(`<${NAME}${local}(?:\\s[^>]*)?/?>`, 'g');
  const out: string[] = [];
  for (let m = re.exec(xml); m && out.length < max; m = re.exec(xml)) out.push(m[0]);
  return out;
}

/** Decoded value of an attribute inside one raw tag, or undefined. */
export function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[^A-Za-z0-9:_-]/g, '')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const v = m?.[1] ?? m?.[2];
  return v === undefined ? undefined : xmlText(v);
}
