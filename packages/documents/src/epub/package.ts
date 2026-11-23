// EPUB package parsing: container, OPF (metadata, manifest, spine) and the table of contents (EPUB 3 nav, NCX fallback).
// All paths inside the archive are resolved here, relative to the file that mentions them, and checked with the same
// rules the ZIP reader uses (`normalizeArchivePath`). A path that would leave the archive root is "unsafe", never opened.
import { FIXED_LAYOUT_NOTICE, type EpubSpineItem, type EpubTocEntry, type ReaderProblem } from '@nocturne/domain';
import { importError } from '../errors';
import { ZipArchive, normalizeArchivePath } from '../zip';
import { collapse, tokenize, type Token } from './markup';

const MAX_XML = 4 * 1024 * 1024;
export const MAX_SPINE = 20_000;
const MAX_MANIFEST = 50_000;
const MAX_TOC = 5_000;
const FONT_OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);

export type HrefTarget =
  | { kind: 'path'; path: string; fragment: string | null }
  | { kind: 'fragment'; fragment: string }
  | { kind: 'remote'; url: string }
  | { kind: 'other' }
  | { kind: 'unsafe' };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const safeDecode = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

/**
 * Classifies a link or resource reference found in a book. `baseDir` is the archive directory of the file that contains
 * the reference ('' for the archive root). Relative references are percent-decoded, resolved against `baseDir`, and refused
 * when they climb above the archive root or fail the archive path rules.
 */
export function classifyHref(baseDir: string, href: string): HrefTarget {
  const h = href.trim();
  if (h === '') return { kind: 'other' };
  if (h.startsWith('#')) {
    const f = safeDecode(h.slice(1));
    return f === null || f === '' ? { kind: 'other' } : { kind: 'fragment', fragment: f };
  }
  if (h.startsWith('//')) return { kind: 'remote', url: `https:${h}` };
  if (SCHEME.test(h)) return /^(https?|mailto):/i.test(h) ? { kind: 'remote', url: h } : { kind: 'other' };
  const hash = h.indexOf('#');
  const rawFragment = hash >= 0 ? h.slice(hash + 1) : '';
  const pathPart = (hash >= 0 ? h.slice(0, hash) : h).split('?')[0]!;
  const decoded = safeDecode(pathPart);
  if (decoded === null || decoded === '' || decoded.startsWith('/')) return { kind: 'unsafe' };
  if (/[\\\u0000-\u001f]/.test(decoded)) return { kind: 'unsafe' };
  const segs = baseDir === '' ? [] : baseDir.split('/');
  for (const part of decoded.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segs.length === 0) return { kind: 'unsafe' };
      segs.pop();
    } else segs.push(part);
  }
  const path = normalizeArchivePath(segs.join('/'));
  if (!path) return { kind: 'unsafe' };
  const fragment = rawFragment === '' ? null : safeDecode(rawFragment);
  return { kind: 'path', path, fragment };
}

const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export interface ManifestItem {
  id: string;
  href: string;
  /** Archive path, or null when the reference is unsafe or not a path. */
  path: string | null;
  mediaType: string;
  properties: string[];
}

export interface SpineRef {
  index: number;
  idref: string;
  linear: boolean;
  item: ManifestItem | null;
}

interface RawToc { title: string; href: string | null; level: number }

export interface EpubPackage {
  rootPath: string;
  baseDir: string;
  version: string;
  title: string;
  authors: string[];
  language: string;
  layout: 'reflowable' | 'fixed';
  manifest: ManifestItem[];
  byPath: Map<string, ManifestItem>;
  spine: SpineRef[];
  spineByPath: Map<string, number>;
  toc: EpubTocEntry[];
  tocSource: 'nav' | 'ncx' | 'spine';
  spineItems: EpubSpineItem[];
  notices: string[];
}

const isHtml = (mt: string): boolean => /^(application\/xhtml\+xml|text\/html)$/i.test(mt);
const isImage = (mt: string): boolean => /^image\/(png|jpe?g|gif|webp|svg\+xml)$/i.test(mt);

export const spineProblem = (zip: ZipArchive, ref: SpineRef): ReaderProblem | null => {
  if (!ref.item) return { kind: 'missing_spine_item', message: 'This section is listed in the book but has no matching entry in its manifest, so it cannot be shown. Continue with the next section.' };
  if (!ref.item.path || !zip.has(ref.item.path)) return { kind: 'missing_file', message: 'This section\'s file is missing from the book. The original is unchanged; continue with the next section or re-import a complete copy.' };
  if (!isHtml(ref.item.mediaType) && !isImage(ref.item.mediaType)) return { kind: 'unsupported_media', message: `This section uses a content type (${ref.item.mediaType || 'unknown'}) that the reader cannot show. Continue with the next section.` };
  return null;
};

function readTokens(text: string, max = 400_000): Token[] {
  const out: Token[] = [];
  for (const t of tokenize(text)) {
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

function parseNav(tokens: Token[]): RawToc[] {
  // Pick <nav epub:type="toc">, else the first <nav>.
  let start = -1;
  let first = -1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === 'start' && t.name === 'nav') {
      if (first < 0) first = i;
      if ((t.attrs['epub:type'] ?? t.attrs.type ?? '').split(/\s+/).includes('toc')) { start = i; break; }
    }
  }
  if (start < 0) start = first;
  if (start < 0) return [];
  const out: RawToc[] = [];
  let navDepth = 0;
  let lists = 0;
  let cap: { tag: string; nested: number; href: string | null; level: number; buf: string } | null = null;
  for (let i = start; i < tokens.length && out.length < MAX_TOC; i++) {
    const t = tokens[i]!;
    if (t.type === 'start') {
      if (t.name === 'nav') navDepth++;
      else if (t.name === 'ol' || t.name === 'ul') { if (!t.selfClosing) lists++; }
      else if (cap) { if (t.name === cap.tag && !t.selfClosing) cap.nested++; }
      else if (t.name === 'a' || t.name === 'span') cap = { tag: t.name, nested: 0, href: t.name === 'a' ? (t.attrs.href ?? null) : null, level: Math.max(0, lists - 1), buf: '' };
    } else if (t.type === 'end') {
      if (t.name === 'nav') { navDepth--; if (navDepth <= 0) break; }
      else if (t.name === 'ol' || t.name === 'ul') lists = Math.max(0, lists - 1);
      else if (cap && t.name === cap.tag) {
        if (cap.nested > 0) cap.nested--;
        else {
          const title = collapse(cap.buf).slice(0, 300);
          if (title) out.push({ title, href: cap.href, level: cap.level });
          cap = null;
        }
      }
    } else if (cap) cap.buf += t.text;
  }
  return out;
}

function parseNcx(tokens: Token[]): RawToc[] {
  const out: RawToc[] = [];
  const open: RawToc[] = [];
  let inLabel = false;
  let inText = false;
  for (const t of tokens) {
    if (out.length >= MAX_TOC) break;
    if (t.type === 'start') {
      if (t.name === 'navpoint') {
        const e: RawToc = { title: '', href: null, level: open.length };
        open.push(e);
        out.push(e);
      } else if (t.name === 'navlabel') inLabel = true;
      else if (t.name === 'text' && inLabel) inText = true;
      else if (t.name === 'content' && open.length > 0) {
        const top = open[open.length - 1]!;
        if (top.href === null && t.attrs.src) top.href = t.attrs.src;
      }
    } else if (t.type === 'end') {
      if (t.name === 'navpoint') open.pop();
      else if (t.name === 'navlabel') inLabel = false;
      else if (t.name === 'text') inText = false;
    } else if (inText && open.length > 0) {
      const top = open[open.length - 1]!;
      if (!top.title) top.title = collapse(t.text).slice(0, 300);
    }
  }
  return out.filter((e) => e.title);
}

/** Parses the package of an EPUB archive. Throws import errors (`parse_error`, `encrypted`) with readable messages. */
export function parseEpubPackage(zip: ZipArchive): EpubPackage {
  if (zip.has('META-INF/rights.xml') || zip.has('META-INF/sinf.xml')) throw importError('encrypted', 'This EPUB is protected by DRM and cannot be opened', { reason: 'epub_drm' });
  if (zip.has('META-INF/encryption.xml')) {
    const enc = zip.readText('META-INF/encryption.xml', MAX_XML);
    for (const t of tokenize(enc)) {
      if (t.type === 'start' && t.name === 'encryptionmethod' && !FONT_OBFUSCATION.has(t.attrs.algorithm ?? '')) {
        throw importError('encrypted', 'This EPUB is protected by DRM and cannot be opened', { reason: 'epub_drm' });
      }
    }
  }
  if (!zip.has('META-INF/container.xml')) throw importError('parse_error', 'The EPUB has no META-INF/container.xml, so its content cannot be found', { reason: 'epub_no_container' });
  let rootPath: string | null = null;
  for (const t of tokenize(zip.readText('META-INF/container.xml', MAX_XML))) {
    if (t.type === 'start' && t.name === 'rootfile') { rootPath = normalizeArchivePath(t.attrs['full-path'] ?? ''); break; }
  }
  if (!rootPath || !zip.has(rootPath)) throw importError('parse_error', 'The EPUB container does not point to an existing package file', { reason: 'epub_no_package' });
  const baseDir = dirOf(rootPath);

  const manifest: ManifestItem[] = [];
  const byId = new Map<string, ManifestItem>();
  const spineRaw: { idref: string; linear: boolean }[] = [];
  const authors: string[] = [];
  let title = '';
  let language = '';
  let version = '';
  let layout: 'reflowable' | 'fixed' = 'reflowable';
  let tocId = '';
  let sawPackage = false;
  let cap: { kind: 'title' | 'creator' | 'language' | 'layout'; buf: string } | null = null;
  let inMetadata = false;
  for (const t of tokenize(zip.readText(rootPath, MAX_XML))) {
    if (t.type === 'start') {
      switch (t.name) {
        case 'package': sawPackage = true; version = collapse(t.attrs.version ?? '').slice(0, 10); break;
        case 'metadata': inMetadata = true; break;
        case 'title': if (inMetadata && !title && !t.selfClosing) cap = { kind: 'title', buf: '' }; break;
        case 'creator': if (inMetadata && !t.selfClosing && authors.length < 5) cap = { kind: 'creator', buf: '' }; break;
        case 'language': if (inMetadata && !language && !t.selfClosing) cap = { kind: 'language', buf: '' }; break;
        case 'meta': if (inMetadata && t.attrs.property === 'rendition:layout' && !t.selfClosing) cap = { kind: 'layout', buf: '' }; break;
        case 'item':
          if (manifest.length < MAX_MANIFEST && t.attrs.id && t.attrs.href !== undefined) {
            const target = classifyHref(baseDir, t.attrs.href);
            const item: ManifestItem = {
              id: t.attrs.id, href: t.attrs.href, path: target.kind === 'path' ? target.path : null,
              mediaType: (t.attrs['media-type'] ?? '').toLowerCase(), properties: (t.attrs.properties ?? '').split(/\s+/).filter(Boolean)
            };
            manifest.push(item);
            if (!byId.has(item.id)) byId.set(item.id, item);
          }
          break;
        case 'spine': tocId = t.attrs.toc ?? ''; break;
        case 'itemref': if (spineRaw.length < MAX_SPINE && t.attrs.idref) spineRaw.push({ idref: t.attrs.idref, linear: (t.attrs.linear ?? 'yes').toLowerCase() !== 'no' }); break;
        default: break;
      }
    } else if (t.type === 'end') {
      if (t.name === 'metadata') inMetadata = false;
      if (cap && ((t.name === 'title' && cap.kind === 'title') || (t.name === 'creator' && cap.kind === 'creator') || (t.name === 'language' && cap.kind === 'language') || (t.name === 'meta' && cap.kind === 'layout'))) {
        const v = collapse(cap.buf);
        if (cap.kind === 'title') title = v.slice(0, 300);
        else if (cap.kind === 'creator') { if (v) authors.push(v.slice(0, 120)); }
        else if (cap.kind === 'language') language = v.slice(0, 35);
        else if (/pre-paginated/i.test(v)) layout = 'fixed';
        cap = null;
      }
    } else if (cap) cap.buf += t.text;
  }
  if (!sawPackage) throw importError('parse_error', 'The EPUB package file is not valid', { reason: 'epub_bad_package' });
  if (spineRaw.length === 0) throw importError('parse_error', 'The EPUB has no reading order (spine), so there is nothing to show', { reason: 'epub_empty_spine' });

  const byPath = new Map<string, ManifestItem>();
  for (const m of manifest) if (m.path && !byPath.has(m.path)) byPath.set(m.path, m);
  const spine: SpineRef[] = spineRaw.map((s, index) => ({ index, idref: s.idref, linear: s.linear, item: byId.get(s.idref) ?? null }));
  const spineByPath = new Map<string, number>();
  for (const s of spine) if (s.item?.path && !spineByPath.has(s.item.path)) spineByPath.set(s.item.path, s.index);

  // Contents: EPUB 3 navigation document first, then NCX, then the reading order itself.
  const notices: string[] = [];
  let raw: RawToc[] = [];
  let tocDir = baseDir;
  let tocSource: EpubPackage['tocSource'] = 'spine';
  const navItem = manifest.find((m) => m.properties.includes('nav') && m.path && zip.has(m.path));
  if (navItem?.path) {
    try {
      raw = parseNav(readTokens(zip.readText(navItem.path, MAX_XML)));
      tocDir = dirOf(navItem.path);
      if (raw.length) tocSource = 'nav';
    } catch { notices.push('The navigation document of this book could not be read; trying the older contents format.'); }
  }
  if (raw.length === 0) {
    const ncx = byId.get(tocId) ?? manifest.find((m) => m.mediaType === 'application/x-dtbncx+xml');
    if (ncx?.path && zip.has(ncx.path)) {
      try {
        raw = parseNcx(readTokens(zip.readText(ncx.path, MAX_XML)));
        tocDir = dirOf(ncx.path);
        if (raw.length) tocSource = 'ncx';
      } catch { notices.push('The table of contents (NCX) of this book could not be read.'); }
    }
  }
  const toc: EpubTocEntry[] = [];
  let unresolved = 0;
  if (raw.length > 0) {
    raw.forEach((r, i) => {
      let spineIndex: number | null = null;
      let fragment: string | null = null;
      if (r.href) {
        const target = classifyHref(tocDir, r.href);
        if (target.kind === 'path') { spineIndex = spineByPath.get(target.path) ?? null; fragment = target.fragment; }
      }
      if (r.href && spineIndex === null) unresolved++;
      toc.push({ id: `t${i}`, title: r.title, level: r.level, linked: !!r.href, spineIndex, fragment });
    });
    if (unresolved > 0) notices.push(`${unresolved} contents ${unresolved === 1 ? 'entry points' : 'entries point'} outside the reading order and cannot be opened.`);
  } else {
    spine.forEach((s, i) => toc.push({ id: `t${i}`, title: `Section ${i + 1}`, level: 0, linked: true, spineIndex: i, fragment: null }));
    notices.push('This book has no table of contents. The list shows its reading order.');
  }

  const titleBySpine = new Map<number, string>();
  for (const e of toc) if (e.spineIndex !== null && (!titleBySpine.has(e.spineIndex) || (e.fragment === null && e.level === 0))) titleBySpine.set(e.spineIndex, e.title);
  const spineItems: EpubSpineItem[] = spine.map((s) => ({
    index: s.index, id: s.idref, linear: s.linear, mediaType: s.item?.mediaType ?? '', title: titleBySpine.get(s.index) ?? `Section ${s.index + 1}`,
    problem: spineProblem(zip, s)
  }));
  const broken = spineItems.filter((s) => s.problem).length;
  if (broken > 0) notices.push(`${broken} ${broken === 1 ? 'section is' : 'sections are'} listed in the book but cannot be shown (missing or unsupported files). They are marked in the contents.`);
  if (layout === 'fixed') notices.push(FIXED_LAYOUT_NOTICE);

  return { rootPath, baseDir, version, title, authors, language, layout, manifest, byPath, spine, spineByPath, toc, tocSource, spineItems, notices };
}
