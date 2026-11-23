// DOCX -> readable representation (L06). A reading conversion: headings, paragraphs, emphasis, lists, tables and images.
// Everything it cannot show (comments, tracked deletions, footnotes, text boxes, charts, equations, headers/footers, remote
// pictures) is counted and reported, never dropped silently. The original file is only ever read.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import {
  AppError, DOCX_NOT_PRINT_LAYOUT, countWords, blockText,
  type ConversionNotice, type ConversionReport, type DocxBlock, type DocxImageBlock, type DocxRun, type DocxTableBlock, type DocxTextBlock, type DocxTocEntry
} from '@nocturne/domain';
import { importError } from '../errors';
import { ZipArchive, normalizeArchivePath } from '../zip';
import { elementTexts } from '../xml';
import { attr, child, childrenNamed, descendants, els, parseXml, textOf, type XEl } from './tree';

export const DOCX_CONVERTER = 'nocturne-docx-1';

export const DOCX_LIMITS = {
  /** Largest XML part (document.xml and friends) read into memory. */
  maxXmlBytes: 64 * 1024 * 1024,
  maxImageBytes: 12 * 1024 * 1024,
  /** Sum of all picture bytes put into one converted document. */
  maxTotalImageBytes: 48 * 1024 * 1024,
  maxBlocks: 200_000,
  maxTableDepth: 6,
  /** Body children handled between two yields to the event loop. */
  yieldEvery: 200
} as const;

export interface ConvertOptions {
  signal?: AbortSignal;
  /** Called now and then with (body elements done, body elements total). */
  onProgress?: (done: number, total: number) => void;
}

export interface ConvertedDocx {
  title: string;
  author: string;
  language: string;
  blocks: DocxBlock[];
  toc: DocxTocEntry[];
  report: ConversionReport;
}

type Counter = 'comments' | 'ins' | 'del' | 'footnotes' | 'headers' | 'textBoxes' | 'objects' | 'equations' | 'imgUnsupported' | 'imgExternal'
  | 'imgTooLarge' | 'imgFloating' | 'linksRemoved' | 'merged' | 'truncated' | 'fields' | 'columns';

interface StyleDef { id: string; name: string; basedOn: string | null; el: XEl }
interface NumLevel { ordered: boolean }
interface Rel { target: string; external: boolean }

/** A Word toggle element: present and not explicitly switched off (w:val 0, false or off). */
const isOn = (el: XEl | undefined): boolean => !!el && !['0', 'false', 'off'].includes((attr(el, 'w:val') ?? '').toLowerCase());

// eslint-disable-next-line no-control-regex
const stripControls = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

function sniffImage(b: Buffer): string | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a')) return 'image/gif';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const safeHref = (h: string | undefined): string | null => {
  if (!h || h.length > 2000) return null;
  return /^(https?:\/\/|mailto:)[^\s]+$/i.test(h) ? h : null;
};

const sha = (s: string | Buffer, n = 10): string => createHash('sha1').update(s).digest('hex').slice(0, n);

class Converter {
  readonly counts: Record<Counter, number> = {
    comments: 0, ins: 0, del: 0, footnotes: 0, headers: 0, textBoxes: 0, objects: 0, equations: 0, imgUnsupported: 0, imgExternal: 0,
    imgTooLarge: 0, imgFloating: 0, linksRemoved: 0, merged: 0, truncated: 0, fields: 0, columns: 0
  };
  styles = new Map<string, StyleDef>();
  numbering = new Map<string, Map<number, NumLevel>>(); // numId -> level -> info
  rels = new Map<string, Rel>();
  imageCache = new Map<string, { mediaType: string; dataUri: string; hash: string } | { problem: string; hash: string }>();
  imageBytes = 0;
  blockCount = 0;
  readonly mediaHash = new Map<DocxImageBlock, string>();

  constructor(private readonly zip: ZipArchive, private readonly docPart: string) {}

  // ---- package parts ------------------------------------------------------------------------------------------------

  readXml(path: string): XEl | null {
    if (!this.zip.has(path)) return null;
    const text = this.zip.readText(path, DOCX_LIMITS.maxXmlBytes);
    const parsed = parseXml(text);
    if (parsed.truncated) this.counts.truncated++;
    return parsed.root;
  }

  loadRels(): void {
    const dir = posix.dirname(this.docPart);
    const relsPath = `${dir}/_rels/${posix.basename(this.docPart)}.rels`;
    const root = this.readXml(relsPath);
    if (!root) return;
    for (const r of descendants(root, 'relationship')) {
      const id = attr(r, 'id');
      const target = attr(r, 'target');
      if (id && target) this.rels.set(id, { target, external: (attr(r, 'targetmode') ?? '').toLowerCase() === 'external' });
    }
  }

  loadStyles(): string {
    const root = this.readXml(`${posix.dirname(this.docPart)}/styles.xml`);
    if (!root) return '';
    for (const s of descendants(root, 'style')) {
      const id = attr(s, 'w:styleid');
      if (!id) continue;
      this.styles.set(id, { id, name: attr(child(s, 'name'), 'w:val') ?? id, basedOn: attr(child(s, 'basedon'), 'w:val') ?? null, el: s });
    }
    const lang = descendants(root, 'lang')[0];
    return attr(lang, 'w:val') ?? '';
  }

  loadNumbering(): void {
    const root = this.readXml(`${posix.dirname(this.docPart)}/numbering.xml`);
    if (!root) return;
    const abstracts = new Map<string, Map<number, NumLevel>>();
    for (const a of descendants(root, 'abstractnum')) {
      const id = attr(a, 'w:abstractnumid');
      if (id === undefined) continue;
      const levels = new Map<number, NumLevel>();
      for (const l of childrenNamed(a, 'lvl')) {
        const fmt = (attr(child(l, 'numfmt'), 'w:val') ?? 'decimal').toLowerCase();
        levels.set(Number(attr(l, 'w:ilvl') ?? 0), { ordered: fmt !== 'bullet' && fmt !== 'none' });
      }
      abstracts.set(id, levels);
    }
    for (const n of descendants(root, 'num')) {
      const id = attr(n, 'w:numid');
      const abs = attr(child(n, 'abstractnumid'), 'w:val');
      if (id !== undefined && abs !== undefined && abstracts.has(abs)) this.numbering.set(id, abstracts.get(abs)!);
    }
  }

  /** Counts what the reading conversion does not show: comments, footnotes, headers and footers. */
  countSideParts(): void {
    const dir = posix.dirname(this.docPart);
    const comments = this.readXml(`${dir}/comments.xml`);
    if (comments) this.counts.comments += descendants(comments, 'comment').length;
    for (const part of ['footnotes', 'endnotes']) {
      const r = this.readXml(`${dir}/${part}.xml`);
      if (!r) continue;
      for (const n of descendants(r, part === 'footnotes' ? 'footnote' : 'endnote')) {
        const type = attr(n, 'w:type');
        if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') continue;
        if (textOf(n).trim()) this.counts.footnotes++;
      }
    }
    for (const e of this.zip.entries) {
      if (!new RegExp(`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(header|footer)\\d*\\.xml$`).test(e.path)) continue;
      const r = this.readXml(e.path);
      if (r && textOf(r).trim()) this.counts.headers++;
    }
  }

  // ---- styles ---------------------------------------------------------------------------------------------------------

  private chain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = [];
    let cur = id ? this.styles.get(id) : undefined;
    while (cur && out.length < 12 && !out.includes(cur)) {
      out.push(cur);
      cur = cur.basedOn ? this.styles.get(cur.basedOn) : undefined;
    }
    return out;
  }

  headingLevel(ppr: XEl | undefined, styleId: string | undefined): number {
    const outline = ppr ? child(ppr, 'outlinelvl') : undefined;
    const direct = outline ? Number(attr(outline, 'w:val')) : NaN;
    if (Number.isInteger(direct) && direct >= 0 && direct <= 8) return Math.min(6, direct + 1);
    for (const s of this.chain(styleId)) {
      const m = /^heading\s*([1-9])$/i.exec(s.name);
      if (m) return Math.min(6, Number(m[1]));
      const o = child(child(s.el, 'ppr') ?? s.el, 'outlinelvl');
      const lv = o ? Number(attr(o, 'w:val')) : NaN;
      if (Number.isInteger(lv) && lv >= 0 && lv <= 8) return Math.min(6, lv + 1);
    }
    return 0;
  }

  styleName(styleId: string | undefined): string {
    return (styleId ? this.styles.get(styleId)?.name : undefined) ?? styleId ?? '';
  }

  listInfo(ppr: XEl | undefined, styleId: string | undefined): { level: number; ordered: boolean } | null {
    let numPr = ppr ? child(ppr, 'numpr') : undefined;
    if (!numPr) for (const s of this.chain(styleId)) { numPr = child(child(s.el, 'ppr') ?? s.el, 'numpr'); if (numPr) break; }
    if (numPr) {
      const numId = attr(child(numPr, 'numid'), 'w:val');
      if (numId === '0') return null;
      const ilvl = Math.min(8, Math.max(0, Number(attr(child(numPr, 'ilvl'), 'w:val') ?? 0) || 0));
      const levels = numId ? this.numbering.get(numId) : undefined;
      const info = levels?.get(ilvl) ?? levels?.get(0);
      if (info) return { level: ilvl, ordered: info.ordered };
      if (numId) return { level: ilvl, ordered: false };
    }
    const name = this.styleName(styleId);
    if (/^list\s*bullet/i.test(name)) return { level: Math.max(0, (Number(/(\d)$/.exec(name)?.[1] ?? 1) || 1) - 1), ordered: false };
    if (/^list\s*number/i.test(name)) return { level: Math.max(0, (Number(/(\d)$/.exec(name)?.[1] ?? 1) || 1) - 1), ordered: true };
    return null;
  }

  // ---- runs -----------------------------------------------------------------------------------------------------------

  private runFormat(r: XEl): Omit<DocxRun, 'text'> {
    const rpr = child(r, 'rpr');
    const f: Omit<DocxRun, 'text'> = {};
    const apply = (p: XEl | undefined): void => {
      if (!p) return;
      if (isOn(child(p, 'b'))) f.bold = true;
      if (isOn(child(p, 'i'))) f.italic = true;
      const u = child(p, 'u');
      if (u && (attr(u, 'w:val') ?? 'single').toLowerCase() !== 'none') f.underline = true;
      if (isOn(child(p, 'strike'))) f.strike = true;
      const va = (attr(child(p, 'vertalign'), 'w:val') ?? '').toLowerCase();
      if (va === 'superscript') f.sup = true;
      else if (va === 'subscript') f.sub = true;
    };
    for (const s of this.chain(attr(child(rpr ?? r, 'rstyle'), 'w:val'))) apply(child(s.el, 'rpr'));
    apply(rpr);
    // An explicit "off" in the run (<w:b w:val="0"/>) beats the character style.
    if (rpr) {
      if (child(rpr, 'b') && !isOn(child(rpr, 'b'))) delete f.bold;
      if (child(rpr, 'i') && !isOn(child(rpr, 'i'))) delete f.italic;
    }
    return f;
  }

  /** Reads one run. Text goes to `sink.add`, pictures to `sink.image`. */
  private run(r: XEl, href: string | null, sink: ParagraphSink, depth = 0): void {
    const fmt = this.runFormat(r);
    const add = (text: string): void => {
      if (!text) return;
      sink.add({ text: stripControls(text), ...fmt, ...(href ? { href } : {}) });
    };
    for (const c of els(r)) {
      switch (c.name) {
        case 't': add(textOf(c)); break;
        case 'tab': add('\t'); break;
        case 'br': { const t = attr(c, 'w:type'); if (t !== 'page' && t !== 'column') add('\n'); break; }
        case 'cr': add('\n'); break;
        case 'nobreakhyphen': add('\u2011'); break;
        case 'deltext': case 'softhyphen': case 'rpr': case 'lastrenderedpagebreak': case 'footnotereference': case 'endnotereference':
        case 'commentreference': case 'fldchar': case 'annotationref': case 'footnoteref': case 'endnoteref': case 'separator': case 'continuationseparator':
          break;
        case 'instrtext': if (!/^\s*HYPERLINK\b/i.test(textOf(c))) this.counts.fields++; break;
        case 'drawing': this.drawing(c, sink); break;
        case 'pict': this.pict(c, sink); break;
        case 'object': case 'ole': this.counts.objects++; break;
        case 'alternatecontent': {
          const choice = child(c, 'choice') ?? child(c, 'fallback');
          if (choice && depth < 4) this.run({ name: 'r', attrs: {}, children: choice.children }, href, sink, depth + 1);
          break;
        }
        default: break;
      }
    }
  }

  private drawing(d: XEl, sink: ParagraphSink): void {
    const blips = descendants(d, 'blip');
    if (blips.length === 0) {
      if (descendants(d, 'txbxcontent').length > 0) this.counts.textBoxes++;
      else this.counts.objects++;
      return;
    }
    const docPr = descendants(d, 'docpr')[0];
    const alt = stripControls(attr(docPr, 'descr') ?? attr(docPr, 'title') ?? '').trim().slice(0, 500);
    if (child(d, 'anchor')) this.counts.imgFloating++;
    for (const b of blips) sink.image(this.image(b.attrs['r:embed'], b.attrs['r:link'], alt));
  }

  private pict(p: XEl, sink: ParagraphSink): void {
    const im = descendants(p, 'imagedata')[0];
    if (im && (im.attrs['r:id'] || im.attrs['r:href'])) {
      sink.image(this.image(im.attrs['r:id'], im.attrs['r:href'], stripControls(im.attrs['o:title'] ?? '').slice(0, 500)));
      return;
    }
    if (descendants(p, 'txbxcontent').length > 0) this.counts.textBoxes++;
    else this.counts.objects++;
  }

  private image(embed: string | undefined, link: string | undefined, alt: string): DocxImageBlock {
    const block = (problem: string | null, mediaType = '', dataUri: string | null = null): DocxImageBlock => ({ id: '', type: 'image', alt, mediaType, dataUri, problem });
    if (!embed && link) {
      this.counts.imgExternal++;
      return block('This picture is linked from outside the file, so it is not loaded.');
    }
    const rel = embed ? this.rels.get(embed) : undefined;
    if (!rel) return block('This picture is missing from the Word file.');
    if (rel.external) {
      this.counts.imgExternal++;
      return block('This picture is linked from outside the file, so it is not loaded.');
    }
    const dir = posix.dirname(this.docPart);
    const resolved = rel.target.startsWith('/') ? rel.target.slice(1) : posix.normalize(posix.join(dir, rel.target));
    const path = normalizeArchivePath(resolved);
    if (!path || !this.zip.has(path)) return block('This picture is missing from the Word file.');
    let cached = this.imageCache.get(path);
    if (!cached) {
      const e = this.zip.entry(path)!;
      if (e.uncompressedSize > DOCX_LIMITS.maxImageBytes || this.imageBytes + e.uncompressedSize > DOCX_LIMITS.maxTotalImageBytes) {
        this.counts.imgTooLarge++;
        cached = { problem: 'This picture is too large to show in the reader. It is still in the original file.', hash: sha(path) };
      } else {
        let bytes: Buffer | null = null;
        try { bytes = this.zip.read(path, DOCX_LIMITS.maxImageBytes); } catch { bytes = null; }
        const type = bytes ? sniffImage(bytes) : null;
        if (!bytes) cached = { problem: 'This picture could not be read from the Word file.', hash: sha(path) };
        else if (!type) {
          this.counts.imgUnsupported++;
          cached = { problem: 'This picture is in a format the reader cannot show (for example EMF, WMF, SVG or TIFF). It is still in the original file.', hash: sha(path) };
        } else {
          this.imageBytes += bytes.length;
          cached = { mediaType: type, dataUri: `data:${type};base64,${bytes.toString('base64')}`, hash: sha(bytes) };
        }
      }
      this.imageCache.set(path, cached);
    }
    const b = 'problem' in cached ? block(cached.problem) : block(null, cached.mediaType, cached.dataUri);
    this.mediaHash.set(b, cached.hash);
    return b;
  }

  // ---- paragraphs -------------------------------------------------------------------------------------------------------

  private inline(container: XEl, href: string | null, sink: ParagraphSink, depth = 0): void {
    if (depth > 8) return;
    for (const c of els(container)) {
      switch (c.name) {
        case 'r': this.run(c, href, sink); break;
        case 'hyperlink': {
          const rid = c.attrs['r:id'];
          const rel = rid ? this.rels.get(rid) : undefined;
          let h: string | null = null;
          if (rel?.external) {
            h = safeHref(rel.target);
            if (!h) this.counts.linksRemoved++;
          }
          this.inline(c, h, sink, depth + 1);
          break;
        }
        case 'ins': case 'moveto':
          if (c.name === 'ins') this.counts.ins++;
          this.inline(c, href, sink, depth + 1);
          break;
        case 'del': case 'movefrom': this.counts.del++; break;
        case 'smarttag': case 'sdt': case 'customxml': case 'fldsimple': case 'dir': case 'bdo': {
          if (c.name === 'fldsimple' && !/^\s*HYPERLINK\b/i.test(c.attrs['w:instr'] ?? '')) this.counts.fields++;
          this.inline(c.name === 'sdt' ? (child(c, 'sdtcontent') ?? c) : c, href, sink, depth + 1);
          break;
        }
        case 'omath': case 'omathpara': this.counts.equations++; break;
        case 'alternatecontent': {
          const choice = child(c, 'choice') ?? child(c, 'fallback');
          if (choice) this.inline(choice, href, sink, depth + 1);
          break;
        }
        default: break;
      }
    }
  }

  paragraph(p: XEl, out: DocxBlock[]): void {
    const ppr = child(p, 'ppr');
    const styleId = attr(child(ppr ?? p, 'pstyle'), 'w:val');
    const styleName = this.styleName(styleId);
    const heading = /^title$/i.test(styleName) ? 0 : this.headingLevel(ppr, styleId);
    const list = heading ? null : this.listInfo(ppr, styleId);
    const bold = /^title$/i.test(styleName);
    let runs: DocxRun[] = [];
    let first = true;
    const kind = (): Pick<DocxTextBlock, 'type' | 'level' | 'ordered'> => {
      if (first && heading) return { type: 'heading', level: heading };
      if (first && list) return { type: 'listItem', level: list.level, ordered: list.ordered };
      return { type: 'paragraph', level: 0 };
    };
    const flush = (): void => {
      const merged = mergeRuns(runs);
      runs = [];
      if (merged.length === 0 || merged.every((r) => r.text.trim() === '')) return;
      if (this.take()) out.push({ id: '', ...kind(), runs: bold ? merged.map((r) => ({ ...r, bold: true as const })) : merged });
      first = false;
    };
    const sink: ParagraphSink = {
      add: (r) => { runs.push(r); },
      image: (img) => { flush(); if (this.take()) out.push(img); }
    };
    this.inline(p, null, sink);
    flush();
  }

  /** False once the block limit is reached (the document is then marked truncated). */
  private take(): boolean {
    if (this.blockCount >= DOCX_LIMITS.maxBlocks) { this.counts.truncated++; return false; }
    this.blockCount++;
    return true;
  }

  // ---- tables ---------------------------------------------------------------------------------------------------------

  table(t: XEl, out: DocxBlock[], depth: number): void {
    if (depth >= DOCX_LIMITS.maxTableDepth) { this.counts.objects++; return; }
    const rows: DocxTableBlock['rows'] = [];
    for (const tr of childrenNamed(t, 'tr')) {
      const header = !!child(child(tr, 'trpr') ?? tr, 'tblheader');
      const cells: DocxTableBlock['rows'][number]['cells'] = [];
      for (const tc of this.cellContainers(tr)) {
        const tcpr = child(tc, 'tcpr');
        const span = Math.min(50, Math.max(1, Number(attr(child(tcpr ?? tc, 'gridspan'), 'w:val') ?? 1) || 1));
        if (child(tcpr ?? tc, 'vmerge')) this.counts.merged++;
        const blocks: DocxBlock[] = [];
        this.body(tc, blocks, depth + 1);
        cells.push({ header, colSpan: span, blocks });
      }
      if (cells.length) rows.push({ cells });
    }
    if (rows.length && this.take()) out.push({ id: '', type: 'table', rows });
  }

  private cellContainers(tr: XEl): XEl[] {
    const out: XEl[] = [];
    for (const c of els(tr)) {
      if (c.name === 'tc') out.push(c);
      else if (c.name === 'sdt') out.push(...this.cellContainers(child(c, 'sdtcontent') ?? c));
    }
    return out;
  }

  // ---- body -------------------------------------------------------------------------------------------------------------

  body(container: XEl, out: DocxBlock[], depth = 0): void {
    for (const c of els(container)) this.bodyChild(c, out, depth);
  }

  bodyChild(c: XEl, out: DocxBlock[], depth: number): void {
    switch (c.name) {
      case 'p': this.paragraph(c, out); break;
      case 'tbl': this.table(c, out, depth); break;
      case 'sdt': this.body(child(c, 'sdtcontent') ?? c, out, depth); break;
      case 'ins': case 'moveto': this.body(c, out, depth); break;
      case 'del': case 'movefrom': this.counts.del++; break;
      case 'sectpr': { const n = Number(attr(child(c, 'cols'), 'w:num') ?? 1); if (n > 1) this.counts.columns++; break; }
      case 'alternatecontent': this.body(child(c, 'choice') ?? c, out, depth); break;
      default: break;
    }
  }
}

interface ParagraphSink { add(r: DocxRun): void; image(b: DocxImageBlock): void }

function mergeRuns(runs: DocxRun[]): DocxRun[] {
  const out: DocxRun[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && last.bold === r.bold && last.italic === r.italic && last.underline === r.underline && last.strike === r.strike
      && last.sup === r.sup && last.sub === r.sub && last.href === r.href) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

/** Gives every block a stable id derived from its content, with a counter for repeats of identical content. */
function assignIds(blocks: DocxBlock[], conv: Converter): void {
  const seen = new Map<string, number>();
  const unique = (base: string): string => {
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
  const walk = (list: DocxBlock[]): void => {
    for (const b of list) {
      if (b.type === 'table') {
        const preview = b.rows.map((r) => r.cells.map((c) => c.blocks.map((x) => (x.type === 'image' ? '[img]' : x.type === 'table' ? '[tbl]' : blockText(x))).join(' ')).join('|')).join('/');
        b.id = unique(`t-${sha(preview)}`);
        for (const r of b.rows) for (const c of r.cells) walk(c.blocks);
      } else if (b.type === 'image') {
        b.id = unique(`i-${conv.mediaHash.get(b) ?? sha(b.alt)}`);
      } else {
        b.id = unique(`${b.type === 'heading' ? 'h' : b.type === 'listItem' ? 'l' : 'p'}-${sha(`${b.type}:${b.level}:${blockText(b)}`)}`);
      }
    }
  };
  walk(blocks);
}

function notices(c: Converter): ConversionNotice[] {
  const n = c.counts;
  const out: ConversionNotice[] = [{ code: 'not_print_layout', severity: 'info', message: DOCX_NOT_PRINT_LAYOUT, count: 1 }];
  const add = (code: ConversionNotice['code'], severity: ConversionNotice['severity'], count: number, message: string): void => {
    if (count > 0) out.push({ code, severity, message, count });
  };
  add('comments', 'warning', n.comments, `This document has ${n.comments} comment${n.comments === 1 ? '' : 's'}. Comments are not shown in the reader. Open the original in Word to read them.`);
  add('track_changes', 'warning', n.ins + n.del,
    `This document has tracked changes (${n.ins} insertion${n.ins === 1 ? '' : 's'}, ${n.del} deletion${n.del === 1 ? '' : 's'}). The text is shown as if every change were accepted; deleted text is not shown and the changes cannot be reviewed here.`);
  add('footnotes', 'warning', n.footnotes, `This document has ${n.footnotes} footnote or endnote${n.footnotes === 1 ? '' : 's'}. Notes are not shown in the reader.`);
  add('headers_footers', 'info', n.headers, `Headers and footers (${n.headers}) are not shown.`);
  add('text_boxes', 'warning', n.textBoxes, `${n.textBoxes} text box${n.textBoxes === 1 ? ' is' : 'es are'} not shown, so any text inside is missing here.`);
  add('unsupported_objects', 'warning', n.objects, `${n.objects} object${n.objects === 1 ? '' : 's'} (charts, shapes, embedded objects or SmartArt) cannot be shown and ${n.objects === 1 ? 'is' : 'are'} left out.`);
  add('equations', 'warning', n.equations, `${n.equations} equation${n.equations === 1 ? ' is' : 's are'} not shown.`);
  add('images_unsupported', 'warning', n.imgUnsupported, `${n.imgUnsupported} picture${n.imgUnsupported === 1 ? ' is' : 's are'} in a format the reader cannot show (only PNG, JPEG, GIF and WebP are).`);
  add('images_external', 'warning', n.imgExternal, `${n.imgExternal} picture${n.imgExternal === 1 ? ' is' : 's are'} linked from outside the file. Nocturne does not load remote or linked pictures.`);
  add('images_too_large', 'warning', n.imgTooLarge, `${n.imgTooLarge} picture${n.imgTooLarge === 1 ? ' is' : 's are'} too large to show in the reader.`);
  add('images_floating', 'info', n.imgFloating, `${n.imgFloating} floating picture${n.imgFloating === 1 ? ' is' : 's are'} shown in the text flow where ${n.imgFloating === 1 ? 'it is' : 'they are'} anchored.`);
  add('links_removed', 'warning', n.linksRemoved, `${n.linksRemoved} link${n.linksRemoved === 1 ? ' uses' : 's use'} an address type Nocturne does not keep (only web and e-mail addresses are). The link text is kept.`);
  add('tables_merged', 'info', n.merged, `${n.merged} table cell${n.merged === 1 ? ' is' : 's are'} merged vertically; the reader shows ${n.merged === 1 ? 'it' : 'them'} as separate cells.`);
  add('fields', 'info', n.fields, `${n.fields} field${n.fields === 1 ? '' : 's'} (for example a table of contents or page numbers) are shown as the text Word last saved, not recalculated.`);
  add('columns_sections', 'info', n.columns, `${n.columns} section${n.columns === 1 ? ' has' : 's have'} several columns. The reader shows a single column.`);
  add('document_truncated', 'warning', n.truncated, 'This document is larger than the reading conversion handles, so the end is left out. The original file is complete.');
  return out;
}

function mainPart(zip: ZipArchive): string {
  if (zip.has('_rels/.rels')) {
    const root = parseXml(zip.readText('_rels/.rels')).root;
    for (const r of descendants(root, 'relationship')) {
      if (/\/officeDocument$/.test(attr(r, 'type') ?? '') && attr(r, 'targetmode') !== 'External') {
        const t = attr(r, 'target') ?? '';
        const p = normalizeArchivePath(t.startsWith('/') ? t.slice(1) : t);
        if (p && zip.has(p)) return p;
      }
    }
  }
  if (zip.has('word/document.xml')) return 'word/document.xml';
  throw importError('parse_error', 'The Word document has no main text part', { reason: 'docx_no_document' });
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * Converts a preserved DOCX into blocks and a report. Reads the file only. Yields to the event loop between groups of
 * paragraphs and checks `signal`, so a long conversion can be cancelled (CANCELLED) without blocking the app.
 */
export async function convertDocx(path: string, opts: ConvertOptions = {}): Promise<ConvertedDocx> {
  const zip = ZipArchive.open(path);
  try {
    const part = mainPart(zip);
    const conv = new Converter(zip, part);
    let root: XEl | null;
    try {
      root = conv.readXml(part);
    } catch (err) {
      if (err instanceof AppError && err.details.reason === 'entry_too_large') throw importError('too_large', 'The Word document text is too large to convert', { reason: 'docx_xml_too_large' });
      throw err;
    }
    const body = root ? descendants(root, 'body')[0] : undefined;
    if (!body) throw importError('parse_error', 'The Word document has no readable body', { reason: 'docx_no_body' });
    conv.loadRels();
    const lang = conv.loadStyles();
    conv.loadNumbering();
    conv.countSideParts();

    const blocks: DocxBlock[] = [];
    const children = els(body);
    let n = 0;
    for (const c of children) {
      if (opts.signal?.aborted) throw new AppError('CANCELLED', 'The conversion was cancelled');
      conv.bodyChild(c, blocks, 0);
      if (++n % DOCX_LIMITS.yieldEvery === 0) {
        opts.onProgress?.(n, children.length);
        await tick();
      }
    }
    opts.onProgress?.(children.length, children.length);
    assignIds(blocks, conv);

    const toc: DocxTocEntry[] = [];
    const counts = { headings: 0, paragraphs: 0, listItems: 0, tables: 0, images: 0, words: 0 };
    let text = '';
    const tally = (list: DocxBlock[]): void => {
      for (const b of list) {
        if (b.type === 'table') { counts.tables++; for (const r of b.rows) for (const cell of r.cells) tally(cell.blocks); }
        else if (b.type === 'image') counts.images++;
        else {
          const t = blockText(b);
          text += `${t}\n`;
          if (b.type === 'heading') { counts.headings++; toc.push({ blockId: b.id, title: t.replace(/\s+/g, ' ').trim().slice(0, 300), level: b.level }); }
          else if (b.type === 'listItem') counts.listItems++;
          else counts.paragraphs++;
        }
      }
    };
    tally(blocks);
    counts.words = countWords(text);

    const core = zip.has('docProps/core.xml') ? zip.readText('docProps/core.xml', 1024 * 1024) : '';
    return {
      title: elementTexts(core, 'title', 1)[0] ?? '',
      author: elementTexts(core, 'creator', 1)[0] ?? '',
      language: elementTexts(core, 'language', 1)[0] ?? lang,
      blocks,
      toc,
      report: { v: 1, converter: DOCX_CONVERTER, counts, notices: notices(conv) }
    };
  } finally {
    zip.close();
  }
}
