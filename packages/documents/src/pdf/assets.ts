import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { AppError } from '@nocturne/domain';
import { ownBytes, type PdfAssetDirs } from './engine';

export type PdfAssetKind = 'cMapUrl' | 'standardFontDataUrl' | 'wasmUrl';
const SUBDIR: Record<PdfAssetKind, string> = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;

/**
 * PDF.js support files (CMaps for non-Latin text, the 14 standard fonts, JBIG2/JPEG 2000/ICC decoders) shipped inside the
 * `pdfjs-dist` package. The renderer cannot fetch `file:` URLs, so it asks the main process for each file by kind and
 * name. A request names only a file that actually exists in the one directory for its kind: no path separators, no
 * traversal, nothing outside the package.
 */
export class PdfAssets {
  private readonly names = new Map<PdfAssetKind, Set<string>>();

  /** `root` is the installed `pdfjs-dist` directory. */
  constructor(readonly root: string) {}

  /** The directories the worker thread reads from directly. PDF.js insists on a trailing "/", so the path is written with forward slashes (Windows accepts them). */
  dirs(): PdfAssetDirs {
    const d = (k: PdfAssetKind): string => join(this.root, SUBDIR[k]).split(sep).join('/') + '/';
    return { cMapUrl: d('cMapUrl'), standardFontDataUrl: d('standardFontDataUrl'), wasmUrl: d('wasmUrl') };
  }

  private list(kind: PdfAssetKind): Set<string> {
    let s = this.names.get(kind);
    if (!s) {
      try { s = new Set(readdirSync(join(this.root, SUBDIR[kind]))); } catch { s = new Set(); }
      this.names.set(kind, s);
    }
    return s;
  }

  read(kind: unknown, filename: unknown): Uint8Array {
    if (kind !== 'cMapUrl' && kind !== 'standardFontDataUrl' && kind !== 'wasmUrl') throw new AppError('VALIDATION', 'Invalid asset kind');
    if (typeof filename !== 'string' || !SAFE_NAME.test(filename) || !this.list(kind).has(filename)) throw new AppError('NOT_FOUND', 'Unknown PDF support file', { kind: 'pdf_asset' });
    const file = join(this.root, SUBDIR[kind], filename);
    if (statSync(file).size > MAX_ASSET_BYTES) throw new AppError('VALIDATION', 'Invalid asset');
    return ownBytes(readFileSync(file));
  }
}
