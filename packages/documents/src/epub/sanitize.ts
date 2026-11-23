// Sanitizer for untrusted EPUB XHTML. The output is REBUILT from an allowlist, never filtered in place: the input is
// tokenized, and only known element names and known attributes are written out, with every text node and attribute
// value escaped. Anything not on the list is dropped (script, style, iframe, object, embed, form controls, media, SVG
// other than a single image, event handlers, `javascript:` and other schemes, srcset, remote URLs). Image and link
// targets are decided by callbacks so this module never touches the archive or the network.
//
// Every written element carries `data-nb`, the document-order index of that element in the ORIGINAL markup (all start
// tags are counted, including dropped ones). Reading locators use it as a stable anchor, so it does not depend on what
// the sanitizer removed.
import { sanitizeDeclarations, sanitizeStylesheet, MAX_CSS_BYTES } from './css';
import { collapse, tokenize } from './markup';

export type ImageResult = { src: string } | { blocked: 'remote' | 'missing' | 'unsupported' | 'too_large' | 'unsafe' };
export type LinkResult =
  | { kind: 'fragment'; fragment: string }
  | { kind: 'internal'; spineIndex: number; fragment: string | null }
  | { kind: 'external'; url: string }
  | { kind: 'none' };

export interface SanitizeOptions {
  /** Decides what an `<img src>` becomes. Must return a `data:` URI or a reason for blocking. */
  image(src: string): ImageResult;
  link(href: string): LinkResult;
  /** Returns the CSS text for a linked stylesheet (already read from the archive), or 'remote' / null when it cannot be used. */
  stylesheet?(href: string): string | 'remote' | null;
  maxDepth?: number;
}

export interface SanitizeStats {
  /** Remote images, stylesheets and similar that were not loaded. */
  blockedRemote: number;
  missingImages: number;
  /** Scripts, event handlers, frames, objects, forms controls and script URLs that were removed. */
  strippedActive: number;
  textLength: number;
}

export interface SanitizeResult {
  html: string;
  css: string;
  /** The text that appears in `html`, in order, for search. */
  text: string;
  title: string;
  firstHeading: string;
  stats: SanitizeStats;
}

const ALLOWED = new Set([
  'p', 'div', 'span', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'figure', 'figcaption', 'hgroup', 'address',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup',
  'a', 'em', 'strong', 'b', 'i', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'small', 'big', 'code', 'kbd', 'samp', 'var', 'cite', 'q',
  'abbr', 'dfn', 'mark', 'bdi', 'bdo', 'tt', 'time', 'ruby', 'rt', 'rp', 'center'
]);
/** Written out as void elements. */
const VOID_EMIT = new Set(['br', 'hr', 'img', 'wbr', 'col']);
/** Dropped, and they have no end tag. */
const IGNORED_VOID = new Set(['meta', 'link', 'input', 'base', 'area', 'source', 'track', 'embed', 'param', 'keygen', 'command']);
/** Dropped together with everything inside them. */
const DROP_CONTENT = new Set([
  'script', 'iframe', 'object', 'applet', 'frameset', 'frame', 'noscript', 'template', 'audio', 'video', 'canvas', 'select', 'textarea',
  'button', 'datalist', 'map', 'math', 'dialog', 'portal', 'fencedframe'
]);
const ACTIVE = new Set(['script', 'iframe', 'object', 'applet', 'frameset', 'frame', 'embed', 'input', 'button', 'select', 'textarea', 'portal', 'fencedframe']);
/** Block-level starts that implicitly end an open paragraph. */
const CLOSES_P = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'table', 'blockquote', 'pre', 'hr', 'figure', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'li', 'dd', 'dt', 'address']);

/** Entries in the plain-text list, as a cheap bound on the text kept for search. */
const MAX_TEXT = 2_000_000;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string): string => esc(s).replace(/"/g, '&quot;');
// eslint-disable-next-line no-control-regex
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffe\uffff]/g, '');

const ID_OK = /^[\p{L}\p{N}_.:-]{1,200}$/u;
const digits = (v: string | undefined, max: number): string | null => {
  if (v === undefined) return null;
  const m = /^\s*(\d{1,5})(?:px)?\s*$/.exec(v);
  return m && Number(m[1]) <= max ? String(Number(m[1])) : null;
};

interface Open { name: string; /** the tag written out, or null when the element was unwrapped */ tag: string | null }

export function sanitizeXhtml(src: string, opts: SanitizeOptions): SanitizeResult {
  const maxDepth = opts.maxDepth ?? 200;
  const out: string[] = [];
  const plain: string[] = [];
  const stack: Open[] = [];
  const css: string[] = [];
  const stats: SanitizeStats = { blockedRemote: 0, missingImages: 0, strippedActive: 0, textLength: 0 };
  let cssBytes = 0;
  let nb = 0;
  const hasBody = /<body[\s>/]/i.test(src);
  let inBody = !hasBody;
  let inHead = false;
  let finished = false;
  let skip: { name: string; depth: number; svg?: { nb: number; href?: string; label: string } } | null = null;
  let styleBuf: string | null = null;
  let titleBuf: string | null = null;
  let title = '';
  let capture: { name: string; buf: string } | null = null;
  let firstHeading = '';

  const active = (): boolean => inBody && !inHead && !finished;
  const pushCss = (text: string): void => {
    if (cssBytes > MAX_CSS_BYTES) return;
    const s = sanitizeStylesheet(text);
    cssBytes += s.length;
    if (s) css.push(s);
  };
  const closeTop = (): void => {
    const o = stack.pop();
    if (o?.tag) out.push(`</${o.tag}>`);
  };
  const closeTo = (name: string): void => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i]!.name === name) {
        while (stack.length > i) closeTop();
        return;
      }
    }
  };
  const emittedTop = (): Open | undefined => stack[stack.length - 1];

  const emitImage = (id: number, srcAttr: string | undefined, alt: string, attrs: Record<string, string>): void => {
    const note = (why: string): void => {
      out.push(`<span class="nct-note" role="img" aria-label="${escAttr(`Image not shown: ${why}`)}" data-nb="${id}">[${esc(alt ? `Image: ${alt}` : 'Image')} not shown: ${esc(why)}]</span>`);
    };
    if (!srcAttr || !srcAttr.trim()) { stats.missingImages++; note('no source'); return; }
    const r = opts.image(srcAttr.trim());
    if ('blocked' in r) {
      if (r.blocked === 'remote') { stats.blockedRemote++; note('images from outside the book are blocked'); }
      else if (r.blocked === 'missing') { stats.missingImages++; note('the image file is missing from the book'); }
      else if (r.blocked === 'too_large') { stats.missingImages++; note('the image is too large'); }
      else if (r.blocked === 'unsafe') { stats.missingImages++; note('unsafe image path'); }
      else { stats.missingImages++; note('unsupported image type'); }
      return;
    }
    const w = digits(attrs.width, 10000);
    const h = digits(attrs.height, 10000);
    out.push(`<img src="${escAttr(r.src)}" alt="${escAttr(clean(alt).slice(0, 500))}"${w ? ` width="${w}"` : ''}${h ? ` height="${h}"` : ''} data-nb="${id}">`);
  };

  /** Common attributes: id, class, lang, dir, title, filtered style. */
  const commonAttrs = (a: Record<string, string>): string => {
    let s = '';
    const id = a.id?.trim();
    if (id && ID_OK.test(id)) s += ` id="${escAttr(id)}"`;
    if (a.class) {
      const cls = a.class.split(/\s+/).filter((c) => /^[A-Za-z0-9_-]{1,80}$/.test(c) && !c.startsWith('nct-')).slice(0, 12);
      if (cls.length) s += ` class="${cls.join(' ')}"`;
    }
    const lang = (a.lang ?? a['xml:lang'])?.trim();
    if (lang && /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8}){0,3}$/.test(lang)) s += ` lang="${lang}"`;
    if (a.dir && /^(ltr|rtl|auto)$/i.test(a.dir.trim())) s += ` dir="${a.dir.trim().toLowerCase()}"`;
    if (a.title) s += ` title="${escAttr(clean(a.title).slice(0, 300))}"`;
    if (a.style) {
      const d = sanitizeDeclarations(a.style);
      if (d) s += ` style="${escAttr(d)}"`;
    }
    return s;
  };

  for (const t of tokenize(src)) {
    // ---- inside a dropped subtree ----
    if (skip) {
      if (t.type === 'start') {
        nb++;
        if (t.name === skip.name && !t.selfClosing) skip.depth++;
        if (skip.svg && t.name === 'image' && skip.svg.href === undefined) skip.svg.href = t.attrs.href ?? t.attrs['xlink:href'];
      } else if (t.type === 'end' && t.name === skip.name) {
        skip.depth--;
        if (skip.depth <= 0) {
          const s = skip;
          skip = null;
          if (s.svg && s.svg.href !== undefined && active()) emitImage(s.svg.nb, s.svg.href, s.svg.label, {});
        }
      }
      continue;
    }

    if (t.type === 'text') {
      if (styleBuf !== null) { styleBuf += t.text; continue; }
      if (titleBuf !== null) { titleBuf += t.text; continue; }
      if (!active()) continue;
      const text = clean(t.text);
      if (!text) continue;
      stats.textLength += text.length;
      if (capture) capture.buf += text;
      if (plain.length < MAX_TEXT) plain.push(text);
      out.push(esc(text));
      continue;
    }

    if (t.type === 'end') {
      if (t.name === 'style' && styleBuf !== null) { pushCss(styleBuf); styleBuf = null; continue; }
      if (t.name === 'title' && titleBuf !== null) { if (!title) title = collapse(titleBuf).slice(0, 300); titleBuf = null; continue; }
      if (t.name === 'head') { inHead = false; continue; }
      if (t.name === 'body') { if (inBody) finished = true; continue; }
      if (!active()) continue;
      if (capture && t.name === capture.name) { if (!firstHeading) firstHeading = collapse(capture.buf).slice(0, 300); capture = null; }
      closeTo(t.name);
      continue;
    }

    // ---- start tags ----
    const id = nb++;
    const { name, attrs } = t;
    for (const k of Object.keys(attrs)) if (k.startsWith('on')) stats.strippedActive++;

    if (name === 'style') { if (!t.selfClosing) styleBuf = ''; continue; }
    if (name === 'title') { if (!t.selfClosing) titleBuf = ''; continue; }
    if (name === 'head') { if (!t.selfClosing) inHead = true; continue; }
    if (name === 'body') { inBody = true; continue; }
    if (name === 'link') {
      const rel = (attrs.rel ?? '').toLowerCase();
      if (rel.split(/\s+/).includes('stylesheet') && attrs.href && opts.stylesheet && !finished) {
        const r = opts.stylesheet(attrs.href.trim());
        if (r === 'remote') stats.blockedRemote++;
        else if (typeof r === 'string') pushCss(r);
      }
      continue;
    }
    if (!active()) continue;

    if (name === 'svg') {
      if (!t.selfClosing) skip = { name: 'svg', depth: 1, svg: { nb: id, label: collapse(attrs['aria-label'] ?? attrs.title ?? '') } };
      continue;
    }
    if (DROP_CONTENT.has(name)) {
      if (ACTIVE.has(name)) stats.strippedActive++;
      if (!t.selfClosing) skip = { name, depth: 1 };
      continue;
    }
    if (IGNORED_VOID.has(name)) {
      if (ACTIVE.has(name)) stats.strippedActive++;
      continue;
    }
    if (VOID_EMIT.has(name)) {
      if (name === 'img') emitImage(id, attrs.src, clean(attrs.alt ?? ''), attrs);
      else if (name === 'col') {
        const span = digits(attrs.span, 1000);
        out.push(`<col${span ? ` span="${span}"` : ''} data-nb="${id}">`);
      } else out.push(`<${name}${name === 'hr' ? commonAttrs(attrs) : ''} data-nb="${id}">`);
      continue;
    }

    if (!ALLOWED.has(name) || stack.length >= maxDepth) {
      if (!t.selfClosing) stack.push({ name, tag: null });
      continue;
    }

    // Implicit end tags that sloppy XHTML relies on.
    if (CLOSES_P.has(name)) {
      while (emittedTop()?.tag === 'p' && emittedTop()?.name === 'p') closeTop();
    }
    if (name === 'li') {
      for (let i = stack.length - 1; i >= 0; i--) {
        const o = stack[i]!;
        if (o.name === 'ul' || o.name === 'ol') break;
        if (o.name === 'li') { while (stack.length > i) closeTop(); break; }
      }
    }

    let tag = name === 'center' ? 'div' : name;
    let extra = '';
    let cls: string | null = null;
    if (name === 'center') cls = 'nct-center';
    if (name === 'a') {
      const href = attrs.href;
      if (href === undefined) tag = 'span';
      else {
        if (/^\s*(javascript|vbscript|data):/i.test(href)) stats.strippedActive++;
        const r = opts.link(href.trim());
        if (r.kind === 'none') {
          if (!t.selfClosing) stack.push({ name, tag: null });
          continue;
        }
        extra = ' href="#"';
        if (r.kind === 'fragment') extra += ` data-nct-frag="${escAttr(r.fragment)}"`;
        else if (r.kind === 'internal') extra += ` data-nct-spine="${r.spineIndex}"${r.fragment ? ` data-nct-frag="${escAttr(r.fragment)}"` : ''}`;
        else extra += ` data-nct-external="${escAttr(r.url)}"`;
      }
    } else if (name === 'td' || name === 'th') {
      const cs = digits(attrs.colspan, 1000);
      const rs = digits(attrs.rowspan, 1000);
      if (cs) extra += ` colspan="${cs}"`;
      if (rs) extra += ` rowspan="${rs}"`;
    } else if (name === 'ol') {
      const start = /^-?\d{1,6}$/.test((attrs.start ?? '').trim()) ? attrs.start!.trim() : null;
      if (start) extra += ` start="${start}"`;
    } else if (name === 'li') {
      const v = /^-?\d{1,6}$/.test((attrs.value ?? '').trim()) ? attrs.value!.trim() : null;
      if (v) extra += ` value="${v}"`;
    }
    let common = commonAttrs(attrs);
    if (cls) common = /class="/.test(common) ? common.replace('class="', `class="${cls} `) : `${common} class="${cls}"`;
    out.push(`<${tag}${common}${extra} data-nb="${id}">`);
    if (/^h[1-3]$/.test(name) && !firstHeading && !capture) capture = { name, buf: '' };
    if (t.selfClosing) out.push(`</${tag}>`);
    else stack.push({ name, tag });
  }

  while (stack.length) closeTop();
  return { html: out.join(''), css: css.join('\n'), text: plain.join(''), title, firstHeading, stats };
}
