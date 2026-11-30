import { AppError, MAX_FIND, MIN_FIND, type EpubBookInfo, type EpubChapter, type EpubFindHit } from '@nocturne/domain';
import { failureKindOf } from '../errors';
import { ZipArchive } from '../zip';
import { parseEpubPackage, type EpubPackage } from './package';
import { blocksFromSanitizedHtml, type EpubTextBlock } from './blocks';
import { renderSpineItem, sectionHtml, sectionText } from './render';

export interface EpubExtractedSection { spineIndex: number; spineId: string; title: string; blocks: EpubTextBlock[] }
export interface EpubExtraction { sectionCount: number; sections: EpubExtractedSection[]; /** Sections that could not be read. */ skipped: number }

/** Default search limits (a soft stop between sections; the supervisor adds hard per-section and total limits). */
export const FIND_MAX_HITS = 200;
export const FIND_PER_SECTION = 50;
export const FIND_BUDGET_MS = 3000;

export interface SearchSectionsOptions {
  startIndex?: number;
  /** Stop (truncated) after this much time, checked between sections. */
  budgetMs?: number;
  maxHits?: number;
  now?: () => number;
  onSectionStart?: (index: number) => void;
  onSectionDone?: (index: number, hits: EpubFindHit[], skipped: boolean) => void;
}

/** Normalizes and validates a search query. Throws a VALIDATION error with a message the reader can show. */
export function normalizeQuery(query: unknown): string {
  const q = typeof query === 'string' ? query.replace(/\s+/g, ' ').trim() : '';
  if (q.length < MIN_FIND || q.length > MAX_FIND) throw new AppError('VALIDATION', `Type between ${MIN_FIND} and ${MAX_FIND} characters to search`);
  return q;
}

export interface EpubSourceRef {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  /** Fallback metadata from the catalog (what the Library shows). */
  title: string;
  author: string;
}

const CACHE_SIZE = 4;

/**
 * Reads preserved EPUB originals for the reader. The file is opened read-only for every request and closed right after;
 * only the parsed package (reading order and contents) is cached, keyed by the stored source id and revision. Archive
 * and parsing problems become `AppError`s with a message that says what happened and what to do next.
 */
export class EpubService {
  private readonly cache = new Map<string, EpubPackage>();

  private open<T>(absPath: string, ref: EpubSourceRef, fn: (zip: ZipArchive, pkg: EpubPackage) => T): T {
    let zip: ZipArchive;
    try {
      zip = ZipArchive.open(absPath);
    } catch (err) {
      throw this.explain(err);
    }
    try {
      const key = `${ref.sourceId}:${ref.sourceRevision}`;
      let pkg = this.cache.get(key);
      if (pkg) {
        this.cache.delete(key);
        this.cache.set(key, pkg);
      } else {
        pkg = parseEpubPackage(zip);
        this.cache.set(key, pkg);
        while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
      }
      return fn(zip, pkg);
    } catch (err) {
      throw this.explain(err);
    } finally {
      zip.close();
    }
  }

  private explain(err: unknown): AppError {
    if (err instanceof AppError) {
      const kind = failureKindOf(err);
      if (kind === 'missing_file') return new AppError('NOT_FOUND', 'The stored copy of this book could not be opened. It may have been moved or deleted outside Nocturne. Remove the book from the Library and import it again.', { ...err.details });
      if (kind === 'encrypted') return new AppError('UNSUPPORTED_FORMAT', 'This book is protected and cannot be opened.', { ...err.details });
      if (err.code === 'PARSE' || err.code === 'UNSUPPORTED_FORMAT') {
        return new AppError(err.code, `This EPUB could not be opened: ${err.message}. Your original file is unchanged. You can remove the book from the Library and import a different copy.`, { ...err.details });
      }
      return err;
    }
    return new AppError('PARSE', 'This EPUB could not be opened because its contents could not be read. Your original file is unchanged.', {});
  }

  openBook(absPath: string, ref: EpubSourceRef): EpubBookInfo {
    return this.open(absPath, ref, (_zip, pkg) => ({
      itemId: ref.itemId,
      sourceId: ref.sourceId,
      sourceRevision: ref.sourceRevision,
      title: pkg.title || ref.title,
      author: pkg.authors.join(', ') || ref.author,
      language: pkg.language,
      layout: pkg.layout,
      spine: pkg.spineItems,
      toc: pkg.toc,
      tocSource: pkg.tocSource,
      notices: pkg.notices
    }));
  }

  /**
   * Searches sections from `startIndex` on, synchronously. This does the actual parsing work and can take as long as the
   * book needs, so the app runs it only inside the search worker (`find-worker.ts`, supervised by `EpubSearchRunner`),
   * never on the main process thread. Hits are reported section by section, so the supervisor keeps provenance and
   * partial progress even if it has to stop the worker in the middle of a section. `needle` must already be lower case
   * (see `normalizeQuery`).
   */
  searchSections(absPath: string, ref: EpubSourceRef, needle: string, o: SearchSectionsOptions = {}): { truncated: boolean } {
    const now = o.now ?? Date.now;
    const maxHits = o.maxHits ?? FIND_MAX_HITS;
    return this.open(absPath, ref, (zip, pkg) => {
      let found = 0;
      let truncated = false;
      const deadline = now() + (o.budgetMs ?? FIND_BUDGET_MS);
      const ids = { itemId: ref.itemId, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision };
      for (let i = o.startIndex ?? 0; i < pkg.spine.length; i++) {
        if (found >= maxHits || now() > deadline) { truncated = true; break; }
        o.onSectionStart?.(i);
        const hits: EpubFindHit[] = [];
        let skipped = false;
        if (pkg.spineItems[i]!.problem) skipped = true;
        else {
          let flat = '';
          try {
            flat = sectionText(zip, pkg, ids, i).replace(/\s+/g, ' ');
          } catch {
            skipped = true;
          }
          const lower = flat.toLowerCase();
          let n = 0;
          for (let at = skipped ? -1 : lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
            if (n >= FIND_PER_SECTION || found + hits.length >= maxHits) { truncated = true; break; }
            hits.push({
              spineIndex: i, spineId: pkg.spine[i]!.idref, title: pkg.spineItems[i]!.title, index: n++,
              before: flat.slice(Math.max(0, at - 40), at).replace(/^\S*\s/, ''), match: flat.slice(at, at + needle.length), after: flat.slice(at + needle.length, at + needle.length + 50)
            });
          }
        }
        found += hits.length;
        o.onSectionDone?.(i, hits, skipped);
      }
      return { truncated };
    });
  }

  /**
   * The text of every section as blocks with element anchors, for indexing. Sections that cannot be read (damaged, missing, too large,
   * unsupported media) are listed in `skipped` instead of failing the book. Between sections the event loop is released, and `signal`
   * stops the work at the next section boundary with a CANCELLED error. Images are not read.
   */
  async extractSections(absPath: string, ref: EpubSourceRef, o: { signal?: AbortSignal; onSection?: (done: number, total: number) => void } = {}): Promise<EpubExtraction> {
    const total = this.open(absPath, ref, (_zip, pkg) => pkg.spine.length);
    const sections: EpubExtractedSection[] = [];
    let skipped = 0;
    for (let i = 0; i < total; i++) {
      if (o.signal?.aborted) throw new AppError('CANCELLED', 'Reading the book was cancelled.', { kind: 'cancelled' });
      const s = this.open(absPath, ref, (zip, pkg) => ({ ...sectionHtml(zip, pkg, { itemId: ref.itemId, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision }, i), spineId: pkg.spine[i]!.idref }));
      if (s.problem) skipped++;
      else sections.push({ spineIndex: i, spineId: s.spineId, title: s.title, blocks: blocksFromSanitizedHtml(s.html) });
      o.onSection?.(i + 1, total);
      await new Promise<void>((r) => setImmediate(r));
    }
    return { sectionCount: total, sections, skipped };
  }

  chapter(absPath: string, ref: EpubSourceRef, spineIndex: number): EpubChapter {
    if (!Number.isInteger(spineIndex) || spineIndex < 0) throw new AppError('VALIDATION', 'Invalid section');
    return this.open(absPath, ref, (zip, pkg) => renderSpineItem(zip, pkg, { itemId: ref.itemId, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision }, spineIndex));
  }
}
