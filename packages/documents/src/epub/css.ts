// Allowlist CSS sanitizer for book stylesheets and inline style attributes.
// Book CSS is untrusted. Only a short list of presentation properties survives, each with a strict value grammar, so
// there is no `url()`, `@import`, `@font-face`, `expression()`, `content`, positioning, or anything that could load a
// resource, hide the reader's own controls or fight the reader's font, size, spacing and colour settings.
// Selectors are scoped under `.nct-book`, the wrapper element of a rendered section.

const LENGTH = /^-?(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})(?:px|em|rem|ex|ch|pt|%)?$/;

function lengthOk(v: string): boolean {
  if (v === '0' || v === 'auto') return true;
  if (!LENGTH.test(v)) return false;
  const num = parseFloat(v);
  if (/(?:em|rem|ex|ch)$/.test(v)) return Math.abs(num) <= 30;
  if (/px$/.test(v)) return Math.abs(num) <= 600;
  if (/pt$/.test(v)) return Math.abs(num) <= 450;
  if (/%$/.test(v)) return Math.abs(num) <= 100;
  return false; // a bare number other than 0 is not a CSS length
}
const lengths = (max: number) => (v: string): boolean => {
  const parts = v.split(/\s+/);
  return parts.length >= 1 && parts.length <= max && parts.every(lengthOk);
};
const keywords = (...ks: string[]) => (v: string): boolean => ks.includes(v);
const keywordList = (...ks: string[]) => (v: string): boolean => v.split(/\s+/).every((p) => ks.includes(p));

const PROPS: Record<string, (v: string) => boolean> = {
  'font-style': keywords('normal', 'italic', 'oblique'),
  'font-weight': (v) => ['normal', 'bold', 'bolder', 'lighter'].includes(v) || /^[1-9]00$/.test(v),
  'font-variant': keywords('normal', 'small-caps'),
  'text-align': keywords('left', 'right', 'center', 'justify', 'start', 'end'),
  'text-indent': (v) => lengthOk(v) && v !== 'auto',
  'text-decoration': keywordList('none', 'underline', 'line-through', 'overline'),
  'text-transform': keywords('none', 'uppercase', 'lowercase', 'capitalize'),
  'vertical-align': keywords('baseline', 'sub', 'super', 'top', 'middle', 'bottom'),
  'white-space': keywords('normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line'),
  'list-style-type': keywords('none', 'disc', 'circle', 'square', 'decimal', 'lower-roman', 'upper-roman', 'lower-alpha', 'upper-alpha'),
  'page-break-before': keywords('auto', 'always', 'avoid'),
  'page-break-after': keywords('auto', 'always', 'avoid'),
  'page-break-inside': keywords('auto', 'avoid'),
  margin: lengths(4), 'margin-top': lengths(1), 'margin-bottom': lengths(1), 'margin-left': lengths(1), 'margin-right': lengths(1),
  padding: lengths(4), 'padding-top': lengths(1), 'padding-bottom': lengths(1), 'padding-left': lengths(1), 'padding-right': lengths(1)
};

export const ALLOWED_CSS_PROPERTIES: readonly string[] = Object.keys(PROPS);

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');

/** Parses `a: b; c: d` and keeps only allowed, valid declarations. Returns the cleaned text. */
export function sanitizeDeclarations(text: string): string {
  const out: string[] = [];
  for (const part of stripComments(text).split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    let value = part.slice(i + 1).trim().toLowerCase().replace(/\s*!\s*important\s*$/, '');
    value = value.replace(/\s+/g, ' ');
    const ok = PROPS[prop];
    if (!ok || value.length === 0 || value.length > 60) continue;
    // Only digits, letters, a few separators: no quotes, parentheses, backslash escapes, `url(`, `expression(`.
    if (!/^[a-z0-9%., +\-]+$/.test(value)) continue;
    if (ok(value)) out.push(`${prop}: ${value}`);
  }
  return out.join('; ');
}

const SELECTOR_OK = /^[A-Za-z0-9_\-.#*>+~\s:[\]="'^$|(),]+$/;

/** Scopes one selector under `.nct-book`, mapping `html`, `body` and `:root` to the wrapper. Returns null if it is not acceptable. */
export function scopeSelector(sel: string): string | null {
  let s = sel.trim().replace(/\s+/g, ' ');
  if (s.length === 0 || s.length > 200 || !SELECTOR_OK.test(s)) return null;
  s = s.replace(/^(?:html\s+)?(?:body|:root|html)(?![A-Za-z0-9_-])/i, '.nct-book');
  if (s.startsWith('.nct-book')) return s;
  // A selector that names pseudo-elements with generated content has no declarations we allow anyway; just prefix.
  return `.nct-book ${s}`;
}

export const MAX_CSS_BYTES = 256 * 1024;

/**
 * Sanitizes a stylesheet. Every at-rule (`@import`, `@font-face`, `@media`, `@page`, …) is dropped with its block.
 * Returns scoped rules in source order.
 */
export function sanitizeStylesheet(css: string): string {
  const src = stripComments(css.slice(0, MAX_CSS_BYTES));
  const rules: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    while (i < n && /\s/.test(src[i]!)) i++;
    if (i >= n) break;
    if (src[i] === '@') {
      // Skip the at-rule: either to `;` or past its balanced `{ … }` block.
      let depth = 0;
      while (i < n) {
        const c = src[i]!;
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth <= 0) { i++; break; } }
        else if (c === ';' && depth === 0) { i++; break; }
        i++;
      }
      continue;
    }
    const open = src.indexOf('{', i);
    if (open < 0) break;
    const close = src.indexOf('}', open + 1);
    const selectorText = src.slice(i, open);
    const body = src.slice(open + 1, close < 0 ? n : close);
    i = close < 0 ? n : close + 1;
    if (body.includes('{')) continue; // nested block (not valid here); ignore it
    const decl = sanitizeDeclarations(body);
    if (!decl) continue;
    const selectors = selectorText.split(',').map(scopeSelector);
    if (selectors.length === 0 || selectors.some((s) => s === null)) continue;
    rules.push(`${(selectors as string[]).join(', ')} { ${decl} }`);
    if (rules.length >= 2000) break;
  }
  return rules.join('\n');
}
