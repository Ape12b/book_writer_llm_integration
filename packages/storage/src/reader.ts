import { randomUUID } from 'node:crypto';
import {
  AppError, MAX_BOOKMARK_LABEL, READER_MODES, READING_STATUSES, isUuid, parseLocator, parseProgress,
  type Bookmark, type ReaderLocator, type ReaderMode, type ReaderState, type ReadingStatus
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';

/** The stored original a reader needs, as the catalog knows it. */
export interface ReaderSource {
  itemId: string;
  sourceId: string;
  sourceRevision: number;
  /** Path relative to the managed data directory. */
  managedPath: string;
  format: string;
  title: string;
  author: string;
}

function locatorFrom(json: unknown): ReaderLocator | null {
  if (typeof json !== 'string') return null;
  try {
    return parseLocator(JSON.parse(json));
  } catch {
    return null; // a stored location that no longer validates is treated as "no saved place", never a crash
  }
}

const cleanLabel = (label: unknown): string => {
  if (label === undefined || label === null) return '';
  if (typeof label !== 'string') throw new AppError('VALIDATION', 'Invalid bookmark label');
  // eslint-disable-next-line no-control-regex
  const t = label.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > MAX_BOOKMARK_LABEL) throw new AppError('VALIDATION', `A bookmark label can have at most ${MAX_BOOKMARK_LABEL} characters`);
  return t;
};

function toBookmark(r: Row): Bookmark | null {
  const locator = locatorFrom(r.locator_json);
  if (!locator) return null;
  return {
    id: r.id as string,
    itemId: r.library_item_id as string,
    label: r.label as string,
    locator,
    sourceId: r.source_id as string,
    sourceRevision: Number(r.source_revision),
    progress: Number(r.progress),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string
  };
}

/**
 * Reading position, reading status and bookmarks (L08, L09). Every write is one transaction. A reader state or
 * bookmark always names the stored original (source id and revision) it was made for, so a replaced file is noticed
 * instead of silently misplacing the reader.
 */
export class ReaderRepository {
  constructor(private readonly db: Db) {}

  /** The managed original of an imported, live library item. */
  source(itemId: string): ReaderSource {
    const r = get(this.db,
      `SELECT li.id, li.title, li.author, li.format, s.id AS sid, s.source_revision AS srev, s.managed_path AS path
       FROM library_items li JOIN source_files s ON s.id = li.source_id
       WHERE li.id = ? AND li.kind = 'imported' AND li.deleted_at IS NULL AND s.deleted_at IS NULL`, itemId);
    if (!r) throw new AppError('NOT_FOUND', 'This book is not in the Library');
    return {
      itemId: r.id as string, sourceId: r.sid as string, sourceRevision: Number(r.srev), managedPath: r.path as string,
      format: r.format as string, title: r.title as string, author: r.author as string
    };
  }

  getState(itemId: string): ReaderState | null {
    const r = get(this.db,
      `SELECT rs.*, li.reading_status AS status FROM reader_state rs JOIN library_items li ON li.id = rs.library_item_id
       WHERE rs.library_item_id = ? AND li.deleted_at IS NULL`, itemId);
    if (!r) return null;
    return {
      itemId, sourceId: r.source_id as string, sourceRevision: Number(r.source_revision), locator: locatorFrom(r.locator_json),
      mode: r.mode as ReaderMode, progress: Number(r.progress), updatedAt: r.updated_at as string, readingStatus: r.status as ReadingStatus
    };
  }

  /**
   * Stores where the reader is. The first position of an unread book moves it to "reading"; a finished book stays
   * finished, because finishing is the user's statement and independent of the view or position.
   */
  saveState(itemId: string, input: { sourceId: string; locator: unknown; mode: unknown; progress: unknown }): ReaderState {
    if (!READER_MODES.includes(input.mode as ReaderMode)) throw new AppError('VALIDATION', 'Invalid reading mode');
    const progress = parseProgress(input.progress);
    const locator = input.locator === null ? null : parseLocator(input.locator);
    return transaction(this.db, () => {
      const src = this.source(itemId);
      if (input.sourceId !== src.sourceId) throw new AppError('CONFLICT', 'The stored original of this book changed; reopen the book');
      if (locator && (locator.sourceId !== src.sourceId || locator.sourceRevision !== src.sourceRevision)) {
        throw new AppError('CONFLICT', 'This location belongs to a different copy of the book');
      }
      const ts = now();
      run(this.db,
        `INSERT INTO reader_state (library_item_id, source_id, source_revision, locator_json, mode, progress, created_at, updated_at, revision)
         VALUES (?,?,?,?,?,?,?,?,1)
         ON CONFLICT(library_item_id) DO UPDATE SET source_id=excluded.source_id, source_revision=excluded.source_revision,
           locator_json=COALESCE(excluded.locator_json, reader_state.locator_json), mode=excluded.mode,
           progress=CASE WHEN excluded.locator_json IS NULL THEN reader_state.progress ELSE excluded.progress END,
           updated_at=excluded.updated_at, revision=reader_state.revision+1`,
        itemId, src.sourceId, src.sourceRevision, locator ? JSON.stringify(locator) : null, input.mode as string, progress, ts, ts);
      if (locator) run(this.db, "UPDATE library_items SET reading_status='reading' WHERE id=? AND reading_status='unread'", itemId);
      return this.getState(itemId)!;
    });
  }

  /** Reading status is set directly: it does not touch the item's `updated_at` or revision (those track edits to details). */
  setReadingStatus(itemId: string, status: unknown): ReaderState | null {
    if (!READING_STATUSES.includes(status as ReadingStatus)) throw new AppError('VALIDATION', 'Invalid reading status');
    this.source(itemId);
    run(this.db, 'UPDATE library_items SET reading_status=? WHERE id=?', status as string, itemId);
    return this.getState(itemId);
  }

  // ---- bookmarks ------------------------------------------------------------------------------------------------------

  listBookmarks(itemId: string): Bookmark[] {
    return all(this.db,
      'SELECT * FROM bookmarks WHERE library_item_id = ? AND deleted_at IS NULL ORDER BY progress, created_at, id', itemId)
      .map(toBookmark).filter((b): b is Bookmark => b !== null);
  }

  getBookmark(id: string, includeRemoved = false): Bookmark {
    const r = get(this.db, `SELECT * FROM bookmarks WHERE id = ?${includeRemoved ? '' : ' AND deleted_at IS NULL'}`, id);
    const b = r ? toBookmark(r) : null;
    if (!b) throw new AppError('NOT_FOUND', 'Bookmark not found');
    return b;
  }

  addBookmark(itemId: string, input: { label?: unknown; locator: unknown; progress: unknown }): Bookmark {
    const label = cleanLabel(input.label);
    const locator = parseLocator(input.locator);
    const progress = parseProgress(input.progress);
    return transaction(this.db, () => {
      const src = this.source(itemId);
      if (locator.sourceId !== src.sourceId || locator.sourceRevision !== src.sourceRevision) {
        throw new AppError('CONFLICT', 'This location belongs to a different copy of the book');
      }
      const id = randomUUID();
      const ts = now();
      run(this.db,
        `INSERT INTO bookmarks (id, library_item_id, source_id, source_revision, label, locator_json, progress, created_at, updated_at, revision)
         VALUES (?,?,?,?,?,?,?,?,?,1)`,
        id, itemId, src.sourceId, src.sourceRevision, label, JSON.stringify(locator), progress, ts, ts);
      return this.getBookmark(id);
    });
  }

  renameBookmark(id: string, label: unknown): Bookmark {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid bookmark');
    const clean = cleanLabel(label);
    const n = run(this.db, 'UPDATE bookmarks SET label=?, updated_at=?, revision=revision+1 WHERE id=? AND deleted_at IS NULL', clean, now(), id);
    if (n !== 1) throw new AppError('NOT_FOUND', 'Bookmark not found');
    return this.getBookmark(id);
  }

  /** Removal is recoverable (the row stays with `deleted_at`) so an accidental click can be undone. */
  removeBookmark(id: string): void {
    const n = run(this.db, 'UPDATE bookmarks SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=? AND deleted_at IS NULL', now(), now(), id);
    if (n !== 1) throw new AppError('NOT_FOUND', 'Bookmark not found');
  }

  restoreBookmark(id: string): Bookmark {
    const n = run(this.db, 'UPDATE bookmarks SET deleted_at=NULL, updated_at=?, revision=revision+1 WHERE id=? AND deleted_at IS NOT NULL', now(), id);
    if (n !== 1) throw new AppError('NOT_FOUND', 'This bookmark was not removed');
    return this.getBookmark(id);
  }
}
