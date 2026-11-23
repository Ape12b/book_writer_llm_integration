import { randomUUID } from 'node:crypto';
import { AppError, MAX_COLLECTION_NAME, type Collection } from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';

const COUNT_SQL = `(SELECT COUNT(*) FROM collection_items ci JOIN library_items li ON li.id = ci.library_item_id
   WHERE ci.collection_id = c.id AND li.deleted_at IS NULL) AS n`;

function rowToCollection(r: Row): Collection {
  return {
    id: r.id as string,
    name: r.name as string,
    itemCount: Number(r.n ?? 0),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision)
  };
}

function cleanName(name: unknown): string {
  if (typeof name !== 'string') throw new AppError('VALIDATION', 'A collection needs a name');
  const n = name.trim().replace(/\s+/g, ' ');
  if (n.length < 1 || n.length > MAX_COLLECTION_NAME) throw new AppError('VALIDATION', `Collection names are 1 to ${MAX_COLLECTION_NAME} characters`);
  return n;
}

/**
 * Collections group Library items. Membership is only a grouping: removing an item from a collection, or deleting
 * a collection, never touches the item, its original file or its project (L12).
 */
export class CollectionRepository {
  constructor(private readonly db: Db) {}

  list(): Collection[] {
    return all(this.db, `SELECT c.*, ${COUNT_SQL} FROM collections c ORDER BY lower(c.name)`).map(rowToCollection);
  }

  get(id: string): Collection {
    const r = get(this.db, `SELECT c.*, ${COUNT_SQL} FROM collections c WHERE c.id = ?`, id);
    if (!r) throw new AppError('NOT_FOUND', 'Collection not found');
    return rowToCollection(r);
  }

  private assertNameFree(name: string, exceptId?: string): void {
    const r = get(this.db, 'SELECT id FROM collections WHERE lower(name) = lower(?)', name);
    if (r && r.id !== exceptId) throw new AppError('CONFLICT', 'A collection with this name already exists', { reason: 'name_taken' });
  }

  create(name: string): Collection {
    const n = cleanName(name);
    return transaction(this.db, () => {
      this.assertNameFree(n);
      const id = randomUUID();
      const ts = now();
      run(this.db, 'INSERT INTO collections (id,name,created_at,updated_at,revision) VALUES (?,?,?,?,1)', id, n, ts, ts);
      return this.get(id);
    });
  }

  rename(id: string, expectedRevision: number, name: string): Collection {
    const n = cleanName(name);
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) throw new AppError('CONFLICT', 'This collection changed since it was opened', { currentRevision: cur.revision });
      this.assertNameFree(n, id);
      run(this.db, 'UPDATE collections SET name=?, updated_at=?, revision=revision+1 WHERE id=?', n, now(), id);
      return this.get(id);
    });
  }

  /** Deletes the grouping only. The items stay in the Library. */
  delete(id: string): void {
    transaction(this.db, () => {
      this.get(id);
      run(this.db, 'DELETE FROM collection_items WHERE collection_id = ?', id);
      run(this.db, 'DELETE FROM collections WHERE id = ?', id);
    });
  }

  /** Adding twice is not an error and creates one membership. */
  addItem(collectionId: string, itemId: string): Collection {
    return transaction(this.db, () => {
      this.get(collectionId);
      if (!get(this.db, 'SELECT id FROM library_items WHERE id = ? AND deleted_at IS NULL', itemId)) throw new AppError('NOT_FOUND', 'Library item not found');
      run(this.db, 'INSERT OR IGNORE INTO collection_items (collection_id, library_item_id, added_at) VALUES (?,?,?)', collectionId, itemId, now());
      run(this.db, 'UPDATE collections SET updated_at=? WHERE id=?', now(), collectionId);
      return this.get(collectionId);
    });
  }

  /** Removes the membership only. Removing a non-member is not an error. */
  removeItem(collectionId: string, itemId: string): Collection {
    return transaction(this.db, () => {
      this.get(collectionId);
      run(this.db, 'DELETE FROM collection_items WHERE collection_id = ? AND library_item_id = ?', collectionId, itemId);
      run(this.db, 'UPDATE collections SET updated_at=? WHERE id=?', now(), collectionId);
      return this.get(collectionId);
    });
  }
}
