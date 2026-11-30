// Turns one spine item of an EPUB into sanitized HTML for the reader. Resources (images, stylesheets) are read from the
// archive by validated path, size-capped, and inlined; nothing is fetched from disk or network outside the archive.
import type { EpubChapter, ReaderProblem } from '@nocturne/domain';
import { AppError } from '@nocturne/domain';
import { ZipArchive } from '../zip';
import { classifyHref, spineProblem, type EpubPackage } from './package';
import { sanitizeXhtml, type ImageResult, type LinkResult } from './sanitize';

/** Largest XHTML section the reader will process. */
export const MAX_SECTION_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Total inlined image bytes in one section. */
export const MAX_SECTION_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_STYLESHEET_BYTES = 256 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml'
};
const IMAGE_MEDIA = new Set(Object.values(IMAGE_TYPES));
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const MAX_DATA_URI = 2 * 1024 * 1024;

const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const extOf = (p: string): string => (p.includes('.') ? p.slice(p.lastIndexOf('.') + 1).toLowerCase() : '');

function decodeText(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2)); b.swap16(); return b.toString('utf16le'); }
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

const problemChapter = (base: Omit<EpubChapter, 'html' | 'css' | 'problem' | 'stats'>, problem: ReaderProblem): EpubChapter => ({
  ...base, html: '', css: '', problem, stats: { blockedRemote: 0, missingImages: 0, strippedActive: 0, textLength: 0 }
});

export interface RenderIds { itemId: string; sourceId: string; sourceRevision: number }

/** Renders spine item `index`. Problems with this one section are returned as `problem`, never thrown. */
export function renderSpineItem(zip: ZipArchive, pkg: EpubPackage, ids: RenderIds, index: number): EpubChapter {
  return renderInternal(zip, pkg, ids, index, true).chapter;
}

/** The sanitized HTML of one section without reading any image (for indexing). A section with a problem has empty HTML and `problem` set. */
export function sectionHtml(zip: ZipArchive, pkg: EpubPackage, ids: RenderIds, index: number): { html: string; title: string; problem: ReaderProblem | null } {
  const c = renderInternal(zip, pkg, ids, index, false).chapter;
  return { html: c.html, title: c.title, problem: c.problem };
}

/** The plain text of one section for search. Images are not read. A section with a problem has no text. */
export function sectionText(zip: ZipArchive, pkg: EpubPackage, ids: RenderIds, index: number): string {
  return renderInternal(zip, pkg, ids, index, false).text;
}

function renderInternal(zip: ZipArchive, pkg: EpubPackage, ids: RenderIds, index: number, withImages: boolean): { chapter: EpubChapter; text: string } {
  const ref = pkg.spine[index];
  if (!ref) throw new AppError('NOT_FOUND', 'This section does not exist in the book', { index });
  const meta = pkg.spineItems[index]!;
  const base = { ...ids, spineIndex: index, spineId: ref.idref, title: meta.title };
  const bad = spineProblem(zip, ref);
  if (bad || !ref.item?.path) return { chapter: problemChapter(base, bad ?? { kind: 'missing_file', message: 'This section cannot be shown.' }), text: '' };
  const path = ref.item.path;
  const dir = dirOf(path);
  let imageBudget = MAX_SECTION_IMAGE_BYTES;
  const imageCache = new Map<string, ImageResult>();

  const readImage = (target: string): ImageResult => {
    const cached = imageCache.get(target);
    if (cached) return cached;
    const e = zip.entry(target);
    let result: ImageResult;
    if (!e || e.isDirectory) result = { blocked: 'missing' };
    else {
      const mt = zip.has(target) ? (pkg.byPath.get(target)?.mediaType ?? '') : '';
      const type = IMAGE_MEDIA.has(mt) ? mt : IMAGE_TYPES[extOf(target)];
      if (!type || !IMAGE_MEDIA.has(type)) result = { blocked: 'unsupported' };
      else if (e.uncompressedSize > MAX_IMAGE_BYTES || e.uncompressedSize > imageBudget) result = { blocked: 'too_large' };
      else {
        try {
          const data = zip.read(target, MAX_IMAGE_BYTES);
          imageBudget -= data.length;
          result = { src: `data:${type};base64,${data.toString('base64')}` };
        } catch {
          result = { blocked: 'missing' }; // damaged entry: reported as a missing image, the section still opens
        }
      }
    }
    imageCache.set(target, result);
    return result;
  };

  const image = (src: string): ImageResult => {
    if (!withImages) return { blocked: 'unsupported' };
    if (/^data:/i.test(src)) return DATA_IMAGE.test(src) && src.length <= MAX_DATA_URI ? { src } : { blocked: 'unsupported' };
    const t = classifyHref(dir, src);
    if (t.kind === 'remote') return { blocked: 'remote' };
    // `file:`, drive letters and any other scheme point outside the book; they are blocked like remote addresses.
    if (t.kind === 'other') return { blocked: /^[a-z][a-z0-9+.-]*:/i.test(src.trim()) ? 'remote' : 'unsupported' };
    if (t.kind === 'unsafe') return { blocked: 'unsafe' };
    if (t.kind === 'fragment') return { blocked: 'missing' };
    return readImage(t.path);
  };

  const link = (href: string): LinkResult => {
    const t = classifyHref(dir, href);
    if (t.kind === 'fragment') return { kind: 'fragment', fragment: t.fragment };
    if (t.kind === 'remote') return /^(https?|mailto):/i.test(t.url) && t.url.length <= 2000 ? { kind: 'external', url: t.url } : { kind: 'none' };
    if (t.kind !== 'path') return { kind: 'none' };
    const target = pkg.spineByPath.get(t.path);
    if (target === undefined) return { kind: 'none' };
    if (target === index) return t.fragment ? { kind: 'fragment', fragment: t.fragment } : { kind: 'none' };
    return { kind: 'internal', spineIndex: target, fragment: t.fragment };
  };

  const stylesheet = (href: string): string | 'remote' | null => {
    const t = classifyHref(dir, href);
    if (t.kind === 'remote') return 'remote';
    if (t.kind !== 'path') return null;
    const e = zip.entry(t.path);
    if (!e || e.isDirectory || e.uncompressedSize > MAX_STYLESHEET_BYTES) return null;
    if (extOf(t.path) !== 'css' && pkg.byPath.get(t.path)?.mediaType !== 'text/css') return null;
    try {
      return decodeText(zip.read(t.path, MAX_STYLESHEET_BYTES));
    } catch {
      return null;
    }
  };

  if (/^image\//.test(ref.item.mediaType)) {
    // A section that is just a picture (cover pages and comics are sometimes built this way).
    const r = image(`./${path.slice(path.lastIndexOf('/') + 1)}`);
    if ('blocked' in r) return { chapter: problemChapter(base, { kind: 'unreadable', message: 'This picture could not be shown.' }), text: '' };
    return { text: '', chapter: {
      ...base, html: `<div class="nct-center"><img src="${r.src}" alt="${meta.title.replace(/[<>&"]/g, '')}" data-nb="0"></div>`, css: '', problem: null,
      stats: { blockedRemote: 0, missingImages: 0, strippedActive: 0, textLength: 0 }
    } };
  }

  let text: string;
  try {
    text = decodeText(zip.read(path, MAX_SECTION_BYTES));
  } catch (err) {
    if (err instanceof AppError && err.details.reason === 'entry_too_large') {
      return { chapter: problemChapter(base, { kind: 'too_large', message: 'This section is too large to show safely. Continue with the next section.' }), text: '' };
    }
    return { chapter: problemChapter(base, { kind: 'unreadable', message: 'This section\'s file is damaged and cannot be read. The original is unchanged; continue with the next section.' }), text: '' };
  }
  const r = sanitizeXhtml(text, { image, link, stylesheet });
  const title = meta.title.startsWith('Section ') && (r.firstHeading || r.title) ? (r.firstHeading || r.title) : meta.title;
  return { chapter: { ...base, title, html: r.html, css: r.css, problem: null, stats: r.stats }, text: r.text };
}
