import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { FORMAT_MEDIA_TYPES, type ImportFormat, type SourceMetadata } from '@nocturne/domain';
import { importError } from './errors';
import { attribute, elementTexts, openingTags } from './xml';
import { ZipArchive, normalizeArchivePath } from './zip';

export interface DetectedDocument {
  format: ImportFormat;
  mediaType: string;
  title: string;
  author: string;
  metadata: SourceMetadata;
}

const MAX_XML = 4 * 1024 * 1024;
/** EPUB font obfuscation is not content protection; any other encryption method is treated as DRM. */
const FONT_OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);

// eslint-disable-next-line no-control-regex
const cleanText = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);

function readRange(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, position);
  return buf.subarray(0, n);
}

const titleFromName = (name: string): string => cleanText(basename(name, extname(name)).replace(/[_]+/g, ' ')) || 'Untitled';

/**
 * Identifies a file by its content (not its extension) and reads the metadata the Library shows. Nothing here
 * renders or converts the document; readers and conversion arrive with later tasks. Failures carry `details.kind`.
 */
export function detectDocument(path: string, originalName: string): DetectedDocument {
  const ext = extname(originalName).toLowerCase();
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    throw importError('missing_file', 'The stored copy could not be read', { reason: 'unreadable' });
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) throw importError('parse_error', 'The file is empty', { reason: 'empty' });
    const head = readRange(fd, 0, Math.min(size, 8192));

    if (head.subarray(0, 1024).includes('%PDF-')) return inspectPdf(fd, size, head, originalName);
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5) && (head[3] === 4 || head[3] === 6)) {
      closeSync(fd);
      fd = -1;
      return inspectZip(path, originalName, ext);
    }
    if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
      return inspectCompound(fd, size);
    }
    if (head.length >= 68 && ['BOOKMOBI', 'TEXtREAd'].includes(head.toString('latin1', 60, 68))) {
      throw importError('unsupported_format', 'This is a Kindle (MOBI/AZW) file', { reason: 'mobi' });
    }
    if (['.pdf', '.epub', '.docx'].includes(ext)) {
      throw importError('parse_error', `The file is named ${ext} but its contents are not a ${ext.slice(1).toUpperCase()} file`, { reason: 'wrong_content' });
    }
    if (['.mobi', '.azw', '.azw3', '.prc', '.kfx'].includes(ext)) throw importError('unsupported_format', 'This is a Kindle format', { reason: 'mobi' });
    if (ext === '.doc') throw importError('unsupported_format', 'This is an older Word (.doc) file', { reason: 'legacy_doc' });
    throw importError('unsupported_format', ext ? `Files of type ${ext.replace(/[^.A-Za-z0-9]/g, '').slice(0, 12)} are not supported` : 'This file type is not supported', { reason: 'unknown' });
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

// ---- PDF ------------------------------------------------------------------------------------------------------------

function pdfString(text: string, key: 'Title' | 'Author'): string {
  const hex = new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]*)>`).exec(text);
  if (hex?.[1]) {
    const bytes = Buffer.from(hex[1].replace(/\s+/g, '').padEnd(Math.ceil(hex[1].replace(/\s+/g, '').length / 2) * 2, '0'), 'hex');
    return decodePdfText(bytes);
  }
  const lit = new RegExp(`/${key}\\s*\\(((?:\\\\[\\s\\S]|[^\\\\()]|\\((?:\\\\[\\s\\S]|[^\\\\()])*\\))*)\\)`).exec(text);
  if (!lit?.[1]) return '';
  const bytes: number[] = [];
  const s = lit[1];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c !== '\\') { bytes.push(s.charCodeAt(i) & 0xff); continue; }
    const n = s[++i];
    if (n === undefined) break;
    const oct = /^[0-7]{1,3}/.exec(s.slice(i, i + 3));
    if (oct) { bytes.push(parseInt(oct[0], 8) & 0xff); i += oct[0].length - 1; }
    else bytes.push(({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[n] ?? n.charCodeAt(0));
  }
  return decodePdfText(Buffer.from(bytes));
}

function decodePdfText(b: Buffer): string {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.subarray(2));
    swapped.swap16();
    return cleanText(swapped.toString('utf16le'));
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return cleanText(b.subarray(3).toString('utf8'));
  return cleanText(b.toString('latin1'));
}

function inspectPdf(fd: number, size: number, head: Buffer, name: string): DetectedDocument {
  const tailLen = Math.min(size, 512 * 1024);
  const tail = readRange(fd, size - tailLen, tailLen).toString('latin1');
  if (!/%%EOF|startxref/.test(tail.slice(-65536))) {
    throw importError('parse_error', 'The PDF is incomplete: its end-of-file marker is missing (the download may have been cut off)', { reason: 'truncated' });
  }
  const headText = readRange(fd, 0, Math.min(size, 256 * 1024)).toString('latin1');
  if (/\/Encrypt(?![A-Za-z])/.test(headText) || /\/Encrypt(?![A-Za-z])/.test(tail)) {
    throw importError('encrypted', 'This PDF is encrypted (password-protected or DRM)', { reason: 'pdf_encrypted' });
  }
  const both = `${headText}\n${tail}`;
  const version = /%PDF-(\d\.\d)/.exec(head.toString('latin1', 0, 1024))?.[1];
  const notices: string[] = [];
  const metadata: SourceMetadata = { notices };
  if (version) metadata.version = version;
  return {
    format: 'pdf',
    mediaType: FORMAT_MEDIA_TYPES.pdf,
    title: pdfString(both, 'Title') || titleFromName(name),
    author: pdfString(both, 'Author'),
    metadata
  };
}

// ---- ZIP containers: EPUB and DOCX -----------------------------------------------------------------------------------

function inspectZip(path: string, name: string, ext: string): DetectedDocument {
  const zip = ZipArchive.open(path);
  try {
    if (zip.has('mimetype')) {
      const mime = zip.readText('mimetype', 256).trim();
      if (mime === FORMAT_MEDIA_TYPES.epub) return inspectEpub(zip, name);
      throw importError('unsupported_format', 'This archive is not an EPUB or a Word document', { reason: 'other_zip' });
    }
    if (zip.has('[Content_Types].xml')) return inspectDocx(zip, name, ext);
    if (ext === '.epub') throw importError('parse_error', 'The EPUB is missing its required "mimetype" entry', { reason: 'epub_no_mimetype' });
    if (ext === '.docx') throw importError('parse_error', 'The DOCX is missing its content-types entry', { reason: 'docx_no_content_types' });
    throw importError('unsupported_format', 'This is a ZIP archive, not an EPUB or DOCX file', { reason: 'other_zip' });
  } finally {
    zip.close();
  }
}

function inspectEpub(zip: ZipArchive, name: string): DetectedDocument {
  if (zip.has('META-INF/rights.xml') || zip.has('META-INF/sinf.xml')) {
    throw importError('encrypted', 'This EPUB is protected by DRM', { reason: 'epub_drm' });
  }
  if (zip.has('META-INF/encryption.xml')) {
    const enc = zip.readText('META-INF/encryption.xml', MAX_XML);
    const algs = openingTags(enc, 'EncryptionMethod').map((t) => attribute(t, 'Algorithm') ?? '');
    if (algs.some((a) => !FONT_OBFUSCATION.has(a))) throw importError('encrypted', 'This EPUB is protected by DRM', { reason: 'epub_drm' });
  }
  if (!zip.has('META-INF/container.xml')) throw importError('parse_error', 'The EPUB has no META-INF/container.xml', { reason: 'epub_no_container' });
  const container = zip.readText('META-INF/container.xml', MAX_XML);
  const rootTag = openingTags(container, 'rootfile')[0];
  const rootPath = rootTag ? normalizeArchivePath(attribute(rootTag, 'full-path') ?? '') : null;
  if (!rootPath || !zip.has(rootPath)) throw importError('parse_error', 'The EPUB container does not point to a package file', { reason: 'epub_no_package' });
  const opf = zip.readText(rootPath, MAX_XML);
  const pkg = openingTags(opf, 'package')[0];
  if (!pkg) throw importError('parse_error', 'The EPUB package file is not valid', { reason: 'epub_bad_package' });
  if (openingTags(opf, 'itemref', 1).length === 0) throw importError('parse_error', 'The EPUB has no reading order (spine)', { reason: 'epub_empty_spine' });
  const notices: string[] = [];
  const metadata: SourceMetadata = { notices, layout: 'reflowable' };
  const version = attribute(pkg, 'version');
  if (version) metadata.version = version;
  const lang = elementTexts(opf, 'language', 1)[0];
  if (lang) metadata.language = cleanText(lang).slice(0, 35);
  const publisher = elementTexts(opf, 'publisher', 1)[0];
  if (publisher) metadata.publisher = cleanText(publisher);
  const ident = elementTexts(opf, 'identifier', 1)[0];
  if (ident) metadata.identifier = cleanText(ident);
  if (/<meta\b[^>]*property\s*=\s*["']rendition:layout["'][^>]*>\s*pre-paginated\s*</i.test(opf)) {
    metadata.layout = 'fixed';
    notices.push('Fixed-layout EPUB. The EPUB reader decides whether it can show this book as designed.');
  }
  const creators = elementTexts(opf, 'creator', 5).map(cleanText).filter(Boolean);
  return {
    format: 'epub',
    mediaType: FORMAT_MEDIA_TYPES.epub,
    title: cleanText(elementTexts(opf, 'title', 1)[0] ?? '') || titleFromName(name),
    author: creators.join(', ').slice(0, 300),
    metadata
  };
}

function inspectDocx(zip: ZipArchive, name: string, ext: string): DetectedDocument {
  const types = zip.readText('[Content_Types].xml', MAX_XML);
  if (/macroEnabled\.main\+xml/i.test(types)) throw importError('unsupported_format', 'This is a macro-enabled Word file (.docm)', { reason: 'docm' });
  if (!/wordprocessingml\.document\.main\+xml/i.test(types)) {
    if (zip.has('xl/workbook.xml') || zip.has('ppt/presentation.xml')) throw importError('unsupported_format', 'This is an Excel or PowerPoint file', { reason: 'office_other' });
    if (ext === '.docx') throw importError('parse_error', 'The file is named .docx but is not a Word document', { reason: 'docx_wrong_type' });
    throw importError('unsupported_format', 'This archive is not an EPUB or a Word document', { reason: 'other_zip' });
  }
  if (!zip.has('word/document.xml')) throw importError('parse_error', 'The Word document has no main text part', { reason: 'docx_no_document' });
  const notices: string[] = [];
  if (zip.has('word/comments.xml')) notices.push('Contains comments. A reading conversion will not show them.');
  const metadata: SourceMetadata = { notices };
  let title = '';
  let author = '';
  if (zip.has('docProps/core.xml')) {
    const core = zip.readText('docProps/core.xml', MAX_XML);
    title = cleanText(elementTexts(core, 'title', 1)[0] ?? '');
    author = cleanText(elementTexts(core, 'creator', 1)[0] ?? '');
  }
  return { format: 'docx', mediaType: FORMAT_MEDIA_TYPES.docx, title: title || titleFromName(name), author, metadata };
}

// ---- Compound File (legacy .doc, or an encrypted OOXML package) ------------------------------------------------------

function inspectCompound(fd: number, size: number): never {
  // An encrypted .docx is stored as a compound file that contains an "EncryptedPackage" stream (UTF-16LE name).
  const scan = readRange(fd, 0, Math.min(size, 8 * 1024 * 1024));
  if (scan.includes(Buffer.from('EncryptedPackage', 'utf16le'))) {
    throw importError('encrypted', 'This Word file is password-protected', { reason: 'docx_encrypted' });
  }
  throw importError('unsupported_format', 'This is an older Word (.doc) or other legacy Office file', { reason: 'legacy_doc' });
}
