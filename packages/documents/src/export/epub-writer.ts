// Manuscript -> EPUB 3 (with an NCX for older readers). One XHTML file per chapter, scenes inside as level 2 headings,
// a navigation document built from the chapter and scene titles, and the manuscript's pictures as manifest items.
import type { ExportManuscript } from '@nocturne/domain';
import { zipBuffer, type ZipFile } from '../zip-writer';
import { buildModel, esc, type ExportImage, type Inline, type XBlock } from './model';
import type { BuiltExport } from './docx-writer';

const XHTML_NS = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"';
const LANGUAGE = 'en';

function inline(inl: Inline[]): string {
  return inl.map((i) => {
    if (i.br) return '<br/>';
    let h = esc(i.text ?? '');
    if (i.strike) h = `<s>${h}</s>`;
    if (i.underline) h = `<u>${h}</u>`;
    if (i.italic) h = `<em>${h}</em>`;
    if (i.bold) h = `<strong>${h}</strong>`;
    return h;
  }).join('');
}

const ext = (t: ExportImage['mediaType']): string => (t === 'image/png' ? 'png' : t === 'image/gif' ? 'gif' : 'jpeg');

function renderBlocks(blocks: XBlock[], imageHref: (img: ExportImage) => string): string {
  const out: string[] = [];
  const open: { list: number; ordered: boolean }[] = [];
  const closeTo = (n: number): void => {
    while (open.length > n) {
      const l = open.pop()!;
      out.push(`</li></${l.ordered ? 'ol' : 'ul'}>`);
    }
  };
  for (const b of blocks) {
    if (b.t !== 'li') closeTo(0);
    if (b.t === 'heading') out.push(`<h${b.level}${b.anchor ? ` id="${b.anchor}"` : ''}>${inline(b.inl)}</h${b.level}>`);
    else if (b.t === 'p') out.push(`<p>${inline(b.inl)}</p>`);
    else if (b.t === 'quote') out.push(`<blockquote><p>${inline(b.inl)}</p></blockquote>`);
    else if (b.t === 'img') out.push(`<p class="figure"><img src="${imageHref(b.img)}" alt="${esc(b.img.alt)}"/></p>`);
    else {
      const e = Math.min(b.depth, open.length);
      closeTo(e + 1);
      const same = open[e];
      if (same && (same.list !== b.list || same.ordered !== b.ordered)) closeTo(e);
      if (open.length === e + 1) out.push('</li>');
      else { open.push({ list: b.list, ordered: b.ordered }); out.push(b.ordered ? '<ol>' : '<ul>'); }
      out.push(`<li>${inline(b.inl)}`);
    }
  }
  closeTo(0);
  return out.join('\n');
}

const page = (title: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<html ${XHTML_NS} lang="${LANGUAGE}" xml:lang="${LANGUAGE}"><head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head><body>
${body}
</body></html>`;

const CSS = `body { font-family: Georgia, serif; line-height: 1.5; margin: 5%; }
h1 { font-size: 1.8em; margin: 1.5em 0 0.6em; page-break-before: always; }
h2 { font-size: 1.4em; margin: 1.4em 0 0.5em; }
h3, h4, h5, h6 { font-size: 1.15em; margin: 1.2em 0 0.4em; }
p { margin: 0 0 0.8em; }
blockquote { margin: 1em 2em; font-style: italic; }
.title { text-align: center; font-size: 2.2em; font-weight: bold; margin-top: 30%; }
.author { text-align: center; font-style: italic; font-size: 1.2em; }
.figure { text-align: center; }
img { max-width: 100%; height: auto; }
`;

export async function writeEpub(m: ExportManuscript, signal?: AbortSignal, onChapter?: (done: number, total: number) => void): Promise<BuiltExport> {
  const model = await buildModel(m, signal, onChapter);
  const files: ZipFile[] = [];
  const images: { href: string; img: ExportImage }[] = [];
  const imageHref = (img: ExportImage): string => {
    const found = images.find((x) => x.img === img);
    if (found) return found.href;
    const href = `images/image${images.length + 1}.${ext(img.mediaType)}`;
    images.push({ href, img });
    return href;
  };

  // One file per act (its title only) and per chapter (scenes inside), in manuscript order. Without acts there are only chapter files.
  const starts = model.outline.filter((o) => o.kind !== 'scene');
  let actNo = 0;
  let chapterNo = 0;
  const units = starts.map((c, i) => ({
    kind: c.kind, level: c.level, file: c.kind === 'act' ? `act-${++actNo}.xhtml` : `chapter-${++chapterNo}.xhtml`, title: c.title,
    from: c.index, to: starts[i + 1]?.index ?? model.blocks.length, anchor: c.anchor
  }));

  const pages: ZipFile[] = units.map((c) => ({
    name: `OEBPS/${c.file}`, data: page(c.title, renderBlocks(model.blocks.slice(c.from, c.to), imageHref))
  }));
  const titlePage = page(model.title, `<p class="title">${esc(model.title)}</p>${model.author ? `<p class="author">${esc(model.author)}</p>` : ''}`);

  // The contents tree: chapters written as heading 2 (with their scenes) nest inside the act they follow; chapters in no act (heading 1) are top-level entries, wherever they sit between the acts.
  interface NavNode { href: string; title: string; children: NavNode[] }
  const tree: NavNode[] = [];
  let openAct: NavNode | null = null;
  for (const u of units) {
    const scenes = u.kind === 'chapter' ? model.outline.filter((o) => o.kind === 'scene' && o.index > u.from && o.index < u.to) : [];
    const node: NavNode = { href: `${u.file}#${u.anchor}`, title: u.title, children: scenes.map((s) => ({ href: `${u.file}#${s.anchor}`, title: s.title, children: [] })) };
    if (u.kind === 'act') { tree.push(node); openAct = node; }
    else if (u.level === 1) { tree.push(node); openAct = null; } // a chapter in no act is a top-level entry and closes the act before it
    else (openAct ? openAct.children : tree).push(node);
  }
  const navNode = (n: NavNode): string => `<li><a href="${n.href}">${esc(n.title)}</a>${n.children.length ? `<ol>${n.children.map(navNode).join('')}</ol>` : ''}</li>`;
  const navItems = (): string => (tree.length === 0 ? '<li><a href="titlepage.xhtml">Title page</a></li>' : tree.map(navNode).join('\n'));
  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html ${XHTML_NS} lang="${LANGUAGE}" xml:lang="${LANGUAGE}"><head><meta charset="utf-8"/><title>Contents</title></head><body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>
${navItems()}
</ol></nav></body></html>`;

  const uid = `urn:uuid:${m.projectId}`;
  let play = 0;
  const ncxNode = (n: NavNode): string => {
    const id = ++play; // pre-order: a point is numbered before its children
    return `<navPoint id="np${id}" playOrder="${id}"><navLabel><text>${esc(n.title)}</text></navLabel><content src="${n.href}"/>${n.children.map(ncxNode).join('')}</navPoint>`;
  };
  const ncxNav = tree.length === 0 ? ncxNode({ href: 'titlepage.xhtml', title: 'Title page', children: [] }) : tree.map(ncxNode).join('');
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${esc(uid)}"/><meta name="dtb:depth" content="${model.counts.acts > 0 ? 3 : 2}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>${esc(model.title)}</text></docTitle><navMap>${ncxNav}</navMap></ncx>`;

  const modified = m.modifiedAt.replace(/\.\d+Z$/, 'Z');
  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="styles.css" media-type="text/css"/>',
    '<item id="title" href="titlepage.xhtml" media-type="application/xhtml+xml"/>',
    ...units.map((c, i) => `<item id="c${i + 1}" href="${c.file}" media-type="application/xhtml+xml"/>`),
    ...images.map((x, i) => `<item id="img${i + 1}" href="${x.href}" media-type="${x.img.mediaType}"/>`)
  ].join('\n');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${LANGUAGE}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${esc(uid)}</dc:identifier><dc:title>${esc(model.title)}</dc:title>${model.author ? `<dc:creator>${esc(model.author)}</dc:creator>` : ''}<dc:language>${LANGUAGE}</dc:language><meta property="dcterms:modified">${modified}</meta>
</metadata><manifest>
${manifest}
</manifest><spine toc="ncx"><itemref idref="title"/>${units.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}</spine></package>`;

  files.push(
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/toc.ncx', data: ncx },
    { name: 'OEBPS/styles.css', data: CSS },
    { name: 'OEBPS/titlepage.xhtml', data: titlePage },
    ...pages,
    ...images.map((x): ZipFile => ({ name: `OEBPS/${x.href}`, data: x.img.bytes, store: true }))
  );
  return { bytes: zipBuffer(files, signal), model };
}
