import { DatabaseSync } from 'node:sqlite';

export interface SqliteProbeResult {
  sqliteVersion: string;
  foreignKeys: boolean;
  journalMode: string;
  transactionRolledBack: boolean;
}

/**
 * Technical-spike probe (Task 1): proves node:sqlite works in the current runtime
 * with foreign keys, WAL and transaction rollback. Not the real schema (Task 2).
 */
export function probeSqlite(path = ':memory:'): SqliteProbeResult {
  const db = new DatabaseSync(path);
  try {
    const journal = db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string };
    db.exec('PRAGMA foreign_keys = ON');
    const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    db.exec('CREATE TABLE probe (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    let rolledBack = false;
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO probe VALUES (?, ?)').run('a', 'x');
      throw new Error('simulated failure');
    } catch {
      db.exec('ROLLBACK');
      const row = db.prepare('SELECT count(*) AS n FROM probe').get() as { n: number };
      rolledBack = row.n === 0;
    }
    const v = db.prepare('SELECT sqlite_version() AS v').get() as { v: string };
    return {
      sqliteVersion: v.v,
      foreignKeys: fk.foreign_keys === 1,
      journalMode: journal.journal_mode,
      transactionRolledBack: rolledBack
    };
  } finally {
    db.close();
  }
}