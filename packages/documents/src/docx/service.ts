import { AppError, type DocxDocument } from '@nocturne/domain';
import { failureKindOf } from '../errors';
import type { EpubSourceRef } from '../epub/service';
import { convertDocx, type ConvertedDocx } from './convert';

export type DocxSourceRef = EpubSourceRef;

const CACHE_SIZE = 3;

/**
 * Converts preserved DOCX originals for the reader. The conversion is cached by the stored source id and revision (it is
 * a pure function of the preserved file), runs without blocking the event loop for long stretches, and can be cancelled.
 * The original file is opened read-only and never written.
 */
export class DocxService {
  private readonly cache = new Map<string, ConvertedDocx>();
  private readonly running = new Map<string, { promise: Promise<ConvertedDocx>; abort: AbortController }>();

  private explain(err: unknown): AppError {
    if (err instanceof AppError) {
      if (err.code === 'CANCELLED') return err;
      const kind = failureKindOf(err);
      if (kind === 'missing_file') return new AppError('NOT_FOUND', 'The stored copy of this document could not be opened. It may have been moved or deleted outside Nocturne. Remove it from the Library and import it again.', { ...err.details });
      if (kind === 'encrypted') return new AppError('UNSUPPORTED_FORMAT', 'This document is protected and cannot be opened.', { ...err.details });
      if (kind === 'too_large' || kind === 'unsafe_archive') return new AppError('UNSUPPORTED_FORMAT', `This Word file is too large or unsafe to convert (${err.message}). Your original file is unchanged.`, { ...err.details });
      if (err.code === 'PARSE' || err.code === 'UNSUPPORTED_FORMAT') {
        return new AppError(err.code, `This Word file could not be converted: ${err.message}. Your original file is unchanged. You can remove it from the Library and import a different copy.`, { ...err.details });
      }
      return err;
    }
    return new AppError('PARSE', 'This Word file could not be converted because its contents could not be read. Your original file is unchanged.', {});
  }

  /** The converted blocks, from the cache when this stored revision was converted before. */
  async convert(absPath: string, ref: DocxSourceRef, onProgress?: (done: number, total: number) => void): Promise<ConvertedDocx> {
    const key = `${ref.sourceId}:${ref.sourceRevision}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    let run = this.running.get(key);
    if (!run) {
      const abort = new AbortController();
      const promise = convertDocx(absPath, { signal: abort.signal, onProgress }).then((c) => {
        this.cache.set(key, c);
        while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
        return c;
      });
      run = { promise, abort };
      this.running.set(key, run);
      const clear = (): void => { if (this.running.get(key) === run) this.running.delete(key); };
      promise.then(clear, clear);
    }
    try {
      return await run.promise;
    } catch (err) {
      throw this.explain(err);
    }
  }

  async open(absPath: string, ref: DocxSourceRef): Promise<DocxDocument> {
    const c = await this.convert(absPath, ref);
    return {
      itemId: ref.itemId, sourceId: ref.sourceId, sourceRevision: ref.sourceRevision,
      title: c.title || ref.title, author: c.author || ref.author, language: c.language,
      blocks: c.blocks, toc: c.toc, report: c.report
    };
  }

  /** Stops a conversion that is still running for this stored revision. */
  cancel(sourceId: string, sourceRevision: number): void {
    this.running.get(`${sourceId}:${sourceRevision}`)?.abort.abort();
  }
}
