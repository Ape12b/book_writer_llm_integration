import { DatabaseSync } from 'node:sqlite';
import { AppError } from '@nocturne/domain';

export type Db = DatabaseSync;
export type Row = Record<string, unknown>;

export function openDb(path: string): Db {
  try {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = FULL');
    return db;
  } catch (err) {
    throw new AppError('STORAGE', 'Could not open the catalog database', { cause: String(err) });
  }
}

const depths = new WeakMap<Db, number>();

/**
 * Runs fn atomically. The outermost call uses BEGIN IMMEDIATE / COMMIT; nested calls use savepoints,
 * so a nested failure rolls back only its own work and an outer catch can decide what to do.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  const depth = depths.get(db) ?? 0;
  const sp = `sp_${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depths.set(db, depth + 1);
  try {
    const result = fn();
    depths.set(db, depth);
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    depths.set(db, depth);
    try {
      db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    } catch {
      /* connection already unusable; the original error is more useful */
    }
    throw err;
  }
}
export function get(db: Db, sql: string, ...params: (string | number | null)[]): Row | undefined {
  return db.prepare(sql).get(...params) as Row | undefined;
}
export function all(db: Db, sql: string, ...params: (string | number | null)[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}
export function run(db: Db, sql: string, ...params: (string | number | null)[]): number {
  return Number(db.prepare(sql).run(...params).changes);
}

export const now = (): string => new Date().toISOString();