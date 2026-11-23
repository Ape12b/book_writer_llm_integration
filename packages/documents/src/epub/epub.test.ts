import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { AppError, type EpubFindHit } from '@nocturne/domain';
import { buildEpub, buildHostileEpub, buildZip, type ZipSpec } from '../fixtures';
import { ZipArchive } from '../zip';
import { ALLOWED_CSS_PROPERTIES, sanitizeDeclarations, sanitizeStylesheet } from './css';
import { tokenize } from './markup';
import { classifyHref, parseEpubPackage } from './package';
import { MAX_IMAGE_BYTES, renderSpineItem } from './render';
import { sanitizeXhtml, type SanitizeOptions } from './sanitize';
import { EpubService, normalizeQuery } from './service';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '../../../../tests/fixtures/epub/the-lantern-orchard.epub');
const dir = mkdtempSync(join(tmpdir(), 'nocturne-epub-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (bytes: Buffer): string => {
  const p = join(dir, `book-${++n}.epub`);
  writeFileSync(p, bytes);
  return p;
};

const PX = 'data:image/png;base64,AAAA';
const opts: SanitizeOptions = {
  image: (src) => (/^https?:|^\/\/|^ftp:|^file:/i.test(src) ? { blocked: 'remote' } : src.startsWith('good') ? { src: PX } : { blocked: 'missing' }),
  link: (href) => {
    if (/^https:\/\//.test(href)) return { kind: 'external', url: href };
    if (href.startsWith('#')) return { kind: 'fragment', fragment: href.slice(1) };
    if (href.startsWith('ch2.xhtml')) return { kind: 'internal', spineIndex: 1, fragment: href.split('#')[1] ?? null };
    return { kind: 'none' };
  }
};
const clean = (body: string, o: SanitizeOptions = opts) => sanitizeXhtml(`<html><body>${body}</body></html>`, o);

const SAFE_TAGS = new Set(['p', 'div', 'span', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'figure', 'figcaption', 'hgroup', 'address', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'a', 'em', 'strong', 'b', 'i', 'u', 's', 'strike', 'del', 'ins', 'sub', 'sup', 'small', 'big', 'code', 'kbd', 'samp', 'var', 'cite', 'q', 'abbr', 'dfn', 'mark', 'bdi', 'bdo', 'tt', 'time', 'ruby', 'rt', 'rp', 'br', 'hr', 'img', 'wbr']);
const SAFE_ATTRS = new Set(['id', 'class', 'lang', 'dir', 'title', 'style', 'href', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'start', 'value', 'span', 'role', 'aria-label', 'data-nb', 'data-nct-frag', 'data-nct-spine', 'data-nct-external']);

/** Re-reads sanitizer output with the same tokenizer and checks that only allowlisted tags and attributes survived. */
function assertSafeOutput(html: string): void {
  for (const t of tokenize(html)) {
    if (t.type === 'text') continue;
    if (t.type === 'end') { expect(SAFE_TAGS.has(t.name), `end tag ${t.name}`).toBe(true); continue; }
    expect(SAFE_TAGS.has(t.name), `tag ${t.name} in ${html.slice(0, 200)}`).toBe(true);
    for (const [k, v] of Object.entries(t.attrs)) {
      expect(SAFE_ATTRS.has(k), `attribute ${k}`).toBe(true);
      if (k === 'href') expect(v).toBe('#');
      if (k === 'src') expect(v).toMatch(/^data:image\//);
      if (k === 'style') expect(v).not.toMatch(/url|expression|@|\\|;\s*$/i);
    }
  }
  expect(html).not.toMatch(/<script|<style|<iframe|<object|<embed|<form|<input|\son\w+\s*=|javascript:/i);
}

describe('sanitizer: active content', () => {
  it('removes scripts, event handlers, frames, objects, forms and script URLs and says so', () => {
    const r = clean(`<p onclick="alert(1)" onmouseover=alert(2)>Hi <b>there</b></p>
      <script>window.top.__pwn = 1</script><script src="evil.js"></script>
      <iframe src="https://evil.example"></iframe><object data="x.swf"><param name=a value=b></object><embed src="x">
      <form action="https://evil.example"><input name=q><button>Go</button><select><option>x</option></select><textarea>t</textarea></form>
      <a href="javascript:alert(3)">click</a><a href="  JaVaScRiPt:alert(4)">click2</a><a href="data:text/html,<script>1</script>">d</a>
      <video src="v.mp4"></video><audio src="a.mp3"></audio><canvas></canvas><math><mi>x</mi></math>`);
    assertSafeOutput(r.html);
    expect(r.html).toContain('Hi <b');
    expect(r.html).not.toContain('alert');
    expect(r.html).not.toContain('evil');
    expect(r.html).not.toMatch(/href="[^#]/);
    expect(r.stats.strippedActive).toBeGreaterThanOrEqual(8);
    expect(r.html).toContain('click');
  });

  it('escapes hostile text and attribute values instead of passing them through', () => {
    const r = clean(`<p title='"><script>alert(1)</script>' id='a"b' class="ok nct-note x&quot;y">&lt;script&gt;alert(1)&lt;/script&gt; <scr<script>ipt>alert(2)</scr</script>ipt></p>`);
    assertSafeOutput(r.html);
    expect(r.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(r.html).not.toContain('<script');
    expect(r.html).not.toMatch(/class="[^"]*nct-/);
    expect(r.html).not.toContain('id="a"b"');
  });

  it('keeps comments, CDATA and processing instructions out of the output', () => {
    const r = clean(`<!-- <script>x</script> --><?php echo 1 ?><![CDATA[<b>text</b>]]><p>ok</p>`);
    expect(r.html).not.toContain('<!--');
    expect(r.html).toContain('&lt;b&gt;text&lt;/b&gt;');
    assertSafeOutput(r.html);
  });

  it('survives randomly assembled hostile markup: output only ever contains allowlisted tags and attributes', () => {
    const pieces = [
      '<script>', '</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:x">', '</a>', '<p style="background:url(javascript:1)">', '</p>', '<div onclick=x>', '</div>',
      '<svg><script>1</script><image href="http://evil/x.png"/></svg>', '<style>p{background:url(//evil)}</style>', '<iframe srcdoc="<script>1</script>">', '</iframe>',
      '<table><tr><td>', '</td></tr></table>', '<![CDATA[', ']]>', '<!--', '-->', '<', '>', '&amp;', '&#0;', '&#x1F600;', 'text ', '<b>', '</b>', '<br/>', '<img src="good.png" alt="a">',
      '<img src="http://evil.example/p.png">', '<a href="https://ok.example">', '<a href="#frag">', '<link rel=stylesheet href=//evil/x.css>', '<meta http-equiv=refresh content="0;url=//evil">',
      '<base href="//evil/">', '<form>', '</form>', '<textarea>', '</textarea>', '<title>', '</title>', '<h1>', '</h1>', '<li>', '<ul>', '</ul>', '<noscript>', '</noscript>', '<template>', '</template>'
    ];
    let seed = 987654321;
    const rnd = (m: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % m;
    for (let i = 0; i < 400; i++) {
      const src = Array.from({ length: 1 + rnd(14) }, () => pieces[rnd(pieces.length)]).join('');
      const r = clean(src);
      assertSafeOutput(r.html);
      expect(r.css).not.toMatch(/url|@import|expression/i);
    }
  });

  it('drops head content and everything after the body, and caps nesting', () => {
    const r = sanitizeXhtml(`<html><head><title>My Title</title><script>x</script><style>p{color:red;font-style:italic}</style></head><body><p>in</p></body></html><p>after</p>`, opts);
    expect(r.title).toBe('My Title');
    expect(r.html).toContain('in');
    expect(r.html).not.toContain('after');
    expect(r.css).toContain('.nct-book p { font-style: italic }');
    expect(r.css).not.toContain('color');
    const deep = clean('<div>'.repeat(2000) + 'deep' + '</div>'.repeat(2000), { ...opts, maxDepth: 50 });
    expect((deep.html.match(/<div/g) ?? []).length).toBeLessThanOrEqual(50);
    expect(deep.html).toContain('deep');
  });
});

describe('sanitizer: resources and links', () => {
  it('blocks remote images with a visible placeholder and counts them; allows archive images as data URIs', () => {
    const r = clean(`<img src="https://tracker.example/p.gif" alt="Pixel"><img src="//cdn.example/x.png"><img src="ftp://h/x.png"><img src="file:///C:/secret.png"><img src="good.png" alt="Fine" width="100" height="50"><img src="gone.png">`);
    assertSafeOutput(r.html);
    expect(r.stats.blockedRemote).toBe(4);
    expect(r.stats.missingImages).toBe(1);
    expect((r.html.match(/<img /g) ?? []).length).toBe(1);
    expect(r.html).toContain('alt="Fine" width="100" height="50"');
    expect(r.html).toContain('Image: Pixel not shown');
    expect(r.html).not.toContain('tracker.example');
  });

  it('converts a cover wrapped in SVG into one image and drops the rest of the SVG', () => {
    const r = clean(`<svg xmlns="http://www.w3.org/2000/svg"><script>1</script><image xlink:href="good.png" width="10" height="10"/><text>x</text></svg>`);
    expect(r.html).toMatch(/^<img src="data:image\/png;base64,AAAA" alt="" data-nb="\d+">$/);
    const bad = clean(`<svg><image href="https://evil/x.png"/></svg>`);
    expect(bad.html).not.toContain('evil');
    expect(bad.stats.blockedRemote).toBe(1);
  });

  it('rewrites links: internal and fragment links navigate through data attributes, external ones are inert, script links vanish', () => {
    const r = clean(`<a href="#note1" id="r">n</a> <a href="ch2.xhtml#x">two</a> <a href="https://example.org/a?b=1&c=2">out</a> <a href="javascript:1">js</a> <a name="anchor1"></a>`);
    assertSafeOutput(r.html);
    expect(r.html).toContain('data-nct-frag="note1"');
    expect(r.html).toContain('data-nct-spine="1" data-nct-frag="x"');
    expect(r.html).toContain('data-nct-external="https://example.org/a?b=1&amp;c=2"');
    expect(r.html).toContain('<span data-nb=');
    expect((r.html.match(/href="#"/g) ?? []).length).toBe(3);
  });

  it('numbers elements by their position in the original markup, whatever the sanitizer removes', () => {
    const r = sanitizeXhtml('<html><body><script>1</script><div><p id="x">t</p></div></body></html>', opts);
    // starts counted: html 0, body 1, script 2, div 3, p 4
    expect(r.html).toBe('<div data-nb="3"><p id="x" data-nb="4">t</p></div>');
    const again = sanitizeXhtml('<html><body><script>1</script><div><p id="x">t</p></div></body></html>', opts);
    expect(again.html).toBe(r.html);
  });

  it('decodes named and numeric entities, keeps unknown ones as text, and never expands custom entities', () => {
    const r = sanitizeXhtml(`<!DOCTYPE html [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]><html><body><p>a&nbsp;b &mdash; &#8212; &#x2014; &eacute; &unknownthing; &xxe; &amp;lt;</p></body></html>`, opts);
    expect(r.html).toContain('a\u00a0b — — — é &amp;unknownthing; &amp;xxe; &amp;lt;');
  });
});

describe('css sanitizer', () => {
  it('keeps presentation properties with strict values and drops everything else', () => {
    const d = sanitizeDeclarations(`font-style: italic; color: red; font-family: Papyrus; text-align: center; margin: 1em 2em; background: url(http://evil/x.png);
      text-indent: 1.4em; position: fixed; width: 100%; font-size: 12pt; line-height: 1.3; behavior: url(x.htc); margin-left: 9999em; text-decoration: underline !important;
      content: "x"; list-style-type: expression(alert(1)); font-weight: \\62 old`);
    expect(d).toBe('font-style: italic; text-align: center; margin: 1em 2em; text-indent: 1.4em; text-decoration: underline');
    for (const p of ALLOWED_CSS_PROPERTIES) expect(['color', 'font-family', 'font-size', 'line-height', 'background', 'position', 'content', 'width', 'display']).not.toContain(p);
  });

  it('drops at-rules, remote loads and unscoped selectors, and scopes the rest under .nct-book', () => {
    const css = sanitizeStylesheet(`@import url("https://evil/x.css");
      @font-face { font-family: X; src: url(fonts/x.otf); }
      @media print { p { margin: 0 } }
      body { margin: 5%; color: #222 }
      p.note, h2 { font-style: italic }
      a[href^="http"] { text-decoration: none }
      div { background: url(javascript:1) }
      p::after { content: "x" }
      .x { font-weight: bold } /* comment */ .y { text-align: right }
      } {{ garbage`);
    expect(css).toBe(['.nct-book { margin: 5% }', '.nct-book p.note, .nct-book h2 { font-style: italic }', '.nct-book a[href^="http"] { text-decoration: none }', '.nct-book .x { font-weight: bold }', '.nct-book .y { text-align: right }'].join('\n'));
    expect(css).not.toMatch(/url|@|expression|javascript/i);
  });

  it('filters inline style attributes the same way', () => {
    const r = clean(`<p style="font-style: italic; color: red; background: url(x)">a</p><p style="position:absolute">b</p>`);
    expect(r.html).toContain('style="font-style: italic"');
    expect(r.html).not.toContain('position');
  });
});

describe('archive paths', () => {
  it.each([
    ['OEBPS', '../../etc/passwd'], ['OEBPS', '..%2f..%2fsecret'], ['OEBPS', '%2e%2e/%2e%2e/x.png'], ['', '../x.png'], ['OEBPS', '/etc/passwd'],
    ['OEBPS', 'C:\\Windows\\win.ini'], ['OEBPS', 'a\\..\\..\\b'], ['OEBPS', 'x%00.png'], ['OEBPS', 'img/con.png'], ['OEBPS', 'a/b%5c..%5cc'], ['OEBPS', '%zz']
  ])('refuses %j + %j', (base, href) => {
    expect(['unsafe', 'other']).toContain(classifyHref(base, href).kind);
  });
  it('classifies remote, scheme and fragment references', () => {
    expect(classifyHref('a', 'https://x.example/p.png').kind).toBe('remote');
    expect(classifyHref('a', '//x.example/p.png').kind).toBe('remote');
    expect(classifyHref('a', 'mailto:me@example.org').kind).toBe('remote');
    expect(classifyHref('a', 'file:///C:/x').kind).toBe('other');
    expect(classifyHref('a', 'javascript:1').kind).toBe('other');
    expect(classifyHref('a', '#note%201')).toEqual({ kind: 'fragment', fragment: 'note 1' });
  });
  it('resolves relative references against the referring file, decoding percent escapes, and drops query strings', () => {
    expect(classifyHref('OEBPS/text', '../images/a%20b.png?x=1#f')).toEqual({ kind: 'path', path: 'OEBPS/images/a b.png', fragment: 'f' });
    expect(classifyHref('', 'ch1.xhtml')).toEqual({ kind: 'path', path: 'ch1.xhtml', fragment: null });
  });
});

describe('the original fixture book', () => {
  const zip = ZipArchive.open(FIXTURE);
  afterAll(() => zip.close());
  const pkg = parseEpubPackage(zip);
  const ids = { itemId: 'i', sourceId: 's', sourceRevision: 1 };

  it('has the reading order, metadata and nested contents that the file declares', () => {
    expect(pkg.title).toBe('The Lantern Orchard');
    expect(pkg.authors).toEqual(['Nocturne Test Fixtures']);
    expect(pkg.language).toBe('en');
    expect(pkg.layout).toBe('reflowable');
    expect(pkg.spineItems.map((s) => s.id)).toEqual(['cover', 'ch01', 'ch02', 'ch03', 'ch04']);
    expect(pkg.spineItems.every((s) => s.problem === null)).toBe(true);
    expect(pkg.tocSource).toBe('nav');
    expect(pkg.toc.map((e) => [e.level, e.title, e.spineIndex, e.fragment])).toEqual([
      [0, 'Cover', 0, null],
      [0, 'Part One: Keeping', null, null],
      [1, 'Chapter One: The Gate Beneath the Trees', 1, null],
      [2, 'The Second Gate', 1, 'second-gate'],
      [1, 'Chapter Two: Counting Lanterns', 2, null],
      [0, 'Part Two: Borrowing', null, null],
      [1, 'Chapter Three: The Lamp Rule', 3, null],
      [2, 'The Lamp Rule', 3, 'lamp-rule'],
      [1, 'Epilogue: What the Keeper Kept', 4, null]
    ]);
    expect(pkg.spineItems[1]!.title).toBe('Chapter One: The Gate Beneath the Trees');
  });

  it('renders a long chapter with its figure, footnote, internal link and external link, without the book\'s font and colour rules', () => {
    const c = renderSpineItem(zip, pkg, ids, 1);
    expect(c.problem).toBeNull();
    assertSafeOutput(c.html);
    expect(c.html).toContain('<h1');
    expect(c.html).toContain('Chapter One: The Gate Beneath the Trees');
    expect(c.html).toMatch(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]{200,}" alt="A night orchard with warm lantern glows in rows" width="480" height="300"/);
    expect(c.html).toContain('<figcaption');
    expect(c.html).toContain('data-nct-frag="note1"');
    expect(c.html).toContain('data-nct-spine="3" data-nct-frag="lamp-rule"');
    expect(c.html).toContain('data-nct-external="https://example.org/lanterns"');
    expect(c.html).toContain('id="second-gate"');
    expect(c.stats.textLength).toBeGreaterThan(3000);
    expect(c.css).toContain('.nct-book p { text-indent: 1.4em; margin: 0 }');
    expect(c.css).not.toMatch(/font-family|color|background|@font-face|@import|url\(/);
    expect(c.stats.blockedRemote).toBe(0); // the stylesheet's remote @import is dropped while parsing the CSS; the linked stylesheet itself is inside the book
  });

  it('renders the SVG cover as one image, the table, list and verse of chapter two, and the anchor of chapter three', () => {
    const cover = renderSpineItem(zip, pkg, ids, 0);
    expect(cover.html).toMatch(/<img src="data:image\/png;base64,/);
    expect(cover.html).not.toContain('<svg');
    const two = renderSpineItem(zip, pkg, ids, 2);
    expect(two.html).toMatch(/<table[^>]*>.*<caption[^>]*>The orchard in numbers/s);
    expect(two.html).toMatch(/<ul[^>]*>/);
    expect((two.html.match(/<li[ >]/g) ?? []).length).toBe(4);
    expect(two.html).toContain('<pre');
    expect(two.html).toContain('<blockquote');
    const three = renderSpineItem(zip, pkg, ids, 3);
    expect(three.html).toContain('<h2 id="lamp-rule"');
  });
});

describe('malformed and hostile books', () => {
  const opfWith = (spine: string, manifest: string, extra = ''): string => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="b"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="b">x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>${extra}</metadata><manifest>${manifest}</manifest><spine>${spine}</spine></package>`;
  const container = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const book = (opf: string, more: ZipSpec[] = []): Buffer => buildZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true }, { name: 'META-INF/container.xml', data: container }, { name: 'OEBPS/content.opf', data: opf }, ...more
  ]);
  const xhtml = (b: string): string => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${b}</body></html>`;
  const svc = new EpubService();
  const ref = { itemId: 'i', sourceId: 's1', sourceRevision: 1, title: 'Catalog Title', author: 'Catalog Author' };
  let rev = 0;
  const open = (bytes: Buffer) => { const p = file(bytes); return { p, ref: { ...ref, sourceId: `s${++rev}` } }; };

  it('reports missing spine items and missing files per section without refusing the book', () => {
    const { p, ref: r } = open(book(opfWith('<itemref idref="a"/><itemref idref="ghost"/><itemref idref="b"/><itemref idref="c"/>',
      '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="missing.xhtml" media-type="application/xhtml+xml"/><item id="c" href="c.bin" media-type="application/octet-stream"/>'),
      [{ name: 'OEBPS/a.xhtml', data: xhtml('<p>fine</p>') }, { name: 'OEBPS/c.bin', data: 'x' }]));
    const info = svc.openBook(p, r);
    expect(info.spine.map((s) => s.problem?.kind ?? null)).toEqual([null, 'missing_spine_item', 'missing_file', 'unsupported_media']);
    expect(info.notices.join(' ')).toMatch(/3 sections are listed in the book but cannot be shown/);
    expect(info.toc.map((e) => e.title)).toEqual(['Section 1', 'Section 2', 'Section 3', 'Section 4']); // no nav or NCX: reading order
    expect(info.notices.join(' ')).toMatch(/no table of contents/);
    expect(svc.chapter(p, r, 0).problem).toBeNull();
    expect(svc.chapter(p, r, 1).problem?.message).toMatch(/no matching entry/);
    expect(svc.chapter(p, r, 2).problem?.message).toMatch(/missing from the book/);
    expect(svc.chapter(p, r, 3).problem?.message).toMatch(/cannot show/);
    expect(() => svc.chapter(p, r, 9)).toThrow(AppError);
  });

  it('falls back to the NCX when the book has no navigation document, and says when entries point outside the reading order', () => {
    const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="1"><navLabel><text>One</text></navLabel><content src="a.xhtml"/><navPoint id="2"><navLabel><text>One A</text></navLabel><content src="a.xhtml#x"/></navPoint></navPoint><navPoint id="3"><navLabel><text>Elsewhere</text></navLabel><content src="nowhere.xhtml"/></navPoint></navMap></ncx>';
    const { p, ref: r } = open(book(opfWith('<itemref idref="a"/>', '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>').replace('<spine>', '<spine toc="ncx">'),
      [{ name: 'OEBPS/a.xhtml', data: xhtml('<p id="x">hi</p>') }, { name: 'OEBPS/toc.ncx', data: ncx }]));
    const info = svc.openBook(p, r);
    expect(info.tocSource).toBe('ncx');
    expect(info.toc.map((e) => [e.level, e.title, e.spineIndex, e.fragment])).toEqual([[0, 'One', 0, null], [1, 'One A', 0, 'x'], [0, 'Elsewhere', null, null]]);
    expect(info.notices.join(' ')).toMatch(/1 contents entry points outside the reading order/);
  });

  it('reads metadata (title, author, fixed layout) and warns that fixed layout is not reproduced', () => {
    const { p, ref: r } = open(buildEpub({ title: 'Fixed & Fast', author: 'A. Writer', fixedLayout: true }));
    const info = svc.openBook(p, r);
    expect(info.title).toBe('Fixed & Fast');
    expect(info.author).toBe('A. Writer');
    expect(info.layout).toBe('fixed');
    expect(info.notices.join(' ')).toMatch(/fixed-layout EPUB.*reflowed/);
  });

  it('never loads files outside the archive for images or stylesheets, whatever the path says', () => {
    const body = '<link rel="stylesheet" href="../../../style.css"/><p>x</p><img src="../../../secret.png"/><img src="..%2f..%2fsecret.png"/><img src="%2e%2e/%2e%2e/secret.png"/><img src="/etc/passwd.png"/><img src="C:\\secret.png"/><img src="file:///C:/secret.png"/><img src="img/ok.png"/>';
    const { p, ref: r } = open(book(opfWith('<itemref idref="a"/>', '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>'),
      [{ name: 'OEBPS/a.xhtml', data: xhtml(body) }, { name: 'OEBPS/img/ok.png', data: Buffer.from('89504e470d0a1a0a', 'hex') }, { name: 'secret.png', data: 'TOP-SECRET' }]));
    const c = svc.chapter(p, r, 0);
    assertSafeOutput(c.html);
    expect((c.html.match(/<img /g) ?? []).length).toBe(1);
    expect(c.html).not.toContain(Buffer.from('TOP-SECRET').toString('base64'));
    expect(c.stats.blockedRemote).toBe(2); // C:\ and file:///
    expect(c.stats.missingImages).toBe(4); // the four traversal and absolute paths
  });

  it('refuses oversize images and keeps the section readable', () => {
    const { p, ref: r } = open(book(opfWith('<itemref idref="a"/>', '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>'),
      [{ name: 'OEBPS/a.xhtml', data: xhtml('<p>text</p><img src="big.png" alt="big"/>') }, { name: 'OEBPS/big.png', data: randomBytes(MAX_IMAGE_BYTES + 1024) }]));
    const c = svc.chapter(p, r, 0);
    expect(c.problem).toBeNull();
    expect(c.html).toContain('the image is too large');
    expect(c.html).toContain('text');
  });

  it('reports a damaged section as a problem and keeps other sections working', () => {
    const { p, ref: r } = open(book(opfWith('<itemref idref="a"/><itemref idref="b"/>', '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>'),
      [{ name: 'OEBPS/a.xhtml', data: xhtml('<p>ok</p>'), declare: { crc32: 1234 } }, { name: 'OEBPS/b.xhtml', data: xhtml('<p>fine</p>') }]));
    expect(svc.chapter(p, r, 0).problem?.kind).toBe('unreadable');
    expect(svc.chapter(p, r, 1).html).toContain('fine');
  });

  it.each([
    ['not a zip at all', () => Buffer.from('this is not an epub'), 'PARSE'],
    ['no container', () => buildZip([{ name: 'mimetype', data: 'application/epub+zip', store: true }]), 'PARSE'],
    ['container points nowhere', () => buildZip([{ name: 'mimetype', data: 'application/epub+zip', store: true }, { name: 'META-INF/container.xml', data: container }]), 'PARSE'],
    ['empty spine', () => book(opfWith('', '')), 'PARSE'],
    ['zip-slip entry', () => book(opfWith('<itemref idref="a"/>', '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>'), [{ name: '../../evil.txt', data: 'x' }]), 'UNSUPPORTED_FORMAT'],
    ['DRM', () => buildEpub({ drm: true }), 'UNSUPPORTED_FORMAT']
  ])('explains a book that cannot be opened (%s) without crashing', (_name, make, code) => {
    const { p, ref: r } = open(make());
    let err: unknown;
    try { svc.openBook(p, r); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    expect((err as AppError).message.length).toBeGreaterThan(20);
    expect((err as AppError).message).not.toContain(dir); // no file system path in a message the renderer sees
  });

  it('renders the all-attacks book as readable words only, with a count of what was removed or blocked', () => {
    const { p, ref: r } = open(buildHostileEpub());
    const info = svc.openBook(p, r);
    expect(info.title).toBe('Hostile Test Book');
    const c = svc.chapter(p, r, 0);
    assertSafeOutput(c.html);
    expect(c.html).toContain('Readable words survive.');
    expect(c.html).toContain('Styled paragraph.');
    expect(c.html).not.toMatch(/evil|pwned|fetch|secret|tracker\.gif|onerror|onclick|javascript/i);
    expect((c.html.match(/<img /g) ?? []).length).toBe(1); // only the picture inside the book
    expect(c.html).toContain('alt="inside picture"');
    expect(c.css).toBe(['.nct-book p { font-weight: bold }'].join('\n'));
    expect(c.html).not.toContain('position');
    expect(c.stats.strippedActive).toBeGreaterThanOrEqual(7);
    expect(c.stats.blockedRemote).toBe(3); // tracker image, svg image, remote stylesheet
    expect(c.stats.missingImages).toBe(2); // the two traversal paths
    expect(c.html).toContain('data-nct-external="https://example.org/page"');
    expect(c.html).toContain('data-nct-spine="1"');
    const found: EpubFindHit[] = [];
    svc.searchSections(p, r, 'readable words', { onSectionDone: (_i, h) => found.push(...h) });
    expect(found.map((h) => h.spineIndex)).toEqual([0]);
  });

  /** Collects what the worker would stream, using the same core. */
  const collect = (sourceId: string, query: string, o: Parameters<EpubService['searchSections']>[3] = {}) => {
    const hits: EpubFindHit[] = [];
    const r = new EpubService().searchSections(FIXTURE, { ...ref, sourceId }, normalizeQuery(query).toLowerCase(), { ...o, onSectionDone: (_i, h) => hits.push(...h) });
    return { hits, truncated: r.truncated };
  };
  it('searches the whole book in reading order, case-insensitively, with context, section ids and per-section occurrence numbers', () => {
    const info = collect('find-1', 'LANTERN');
    expect(info.hits.length).toBeGreaterThan(10);
    expect(info.hits.every((h) => h.match.toLowerCase() === 'lantern')).toBe(true);
    const sections = [...new Set(info.hits.map((h) => h.spineIndex))];
    expect(sections).toEqual([...sections].sort((a, b) => a - b));
    const firstOfSection = info.hits.filter((h) => h.spineIndex === sections[0]);
    expect(firstOfSection.map((h) => h.index)).toEqual(firstOfSection.map((_, i) => i));
    expect(info.hits[0]!.before.length + info.hits[0]!.after.length).toBeGreaterThan(10);
    const book = new EpubService().openBook(FIXTURE, { ...ref, sourceId: 'find-1' });
    expect(info.hits.every((h) => h.spineId === book.spine[h.spineIndex]!.id)).toBe(true);
    expect(collect('find-2', 'zzzzqqqq').hits).toEqual([]);
    expect(() => normalizeQuery('a')).toThrow(AppError);
    expect(() => normalizeQuery('x'.repeat(101))).toThrow(AppError);
  });
  it('starts at the requested section and stops softly when the budget runs out', () => {
    const all = collect('find-6', 'the');
    const from = collect('find-7', 'the', { startIndex: 2 });
    expect(from.hits.every((h) => h.spineIndex >= 2)).toBe(true);
    expect(from.hits.length).toBeLessThan(all.hits.length);
    let t = 0;
    expect(collect('find-5', 'the', { now: () => (t += 4000) }).truncated).toBe(true);
  });  it('reports a missing stored file as NOT_FOUND with a next step', () => {
    let err: unknown;
    try { svc.openBook(join(dir, 'gone.epub'), { ...ref, sourceId: 'zz' }); } catch (e) { err = e; }
    expect((err as AppError).code).toBe('NOT_FOUND');
    expect((err as AppError).message).toMatch(/import it again/);
  });

  it('the committed fixture file is a normal book for the service too', () => {
    const info = new EpubService().openBook(FIXTURE, { ...ref, sourceId: 'fix' });
    expect(info.spine).toHaveLength(5);
    expect(readFileSync(FIXTURE).subarray(0, 2).toString()).toBe('PK');
  });
});
