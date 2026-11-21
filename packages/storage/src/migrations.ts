import { AppError } from '@nocturne/domain';
import { type Db, transaction } from './db';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const TS = `created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, deleted_at TEXT`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'core catalog',
    sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  author TEXT NOT NULL DEFAULT '',
  synopsis TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('draft','inProgress','completed','archived')),
  origin TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user','demo')),
  client_request_id TEXT UNIQUE,
  ${TS}
);
CREATE TABLE source_files (
  id TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  original_name TEXT NOT NULL,
  managed_path TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  extraction_status TEXT NOT NULL DEFAULT 'pending',
  source_revision INTEGER NOT NULL DEFAULT 1,
  ${TS}
);
CREATE INDEX source_files_hash ON source_files(content_hash);
CREATE TABLE library_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('imported','authored')),
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL,
  source_id TEXT REFERENCES source_files(id),
  project_id TEXT REFERENCES projects(id),
  tags_json TEXT NOT NULL DEFAULT '[]',
  cover_ref TEXT,
  reading_status TEXT NOT NULL DEFAULT 'unread' CHECK (reading_status IN ('unread','reading','finished')),
  ${TS},
  CHECK ((kind = 'imported' AND source_id IS NOT NULL AND project_id IS NULL)
      OR (kind = 'authored' AND project_id IS NOT NULL AND source_id IS NULL))
);
CREATE UNIQUE INDEX library_items_project ON library_items(project_id) WHERE project_id IS NOT NULL;
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('chapter','scene')),
  parent_id TEXT REFERENCES documents(id),
  order_key TEXT NOT NULL,
  title TEXT NOT NULL,
  editor_json TEXT NOT NULL,
  derived_text TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  ${TS}
);
CREATE INDEX documents_project ON documents(project_id, parent_id, order_key);
CREATE TABLE document_revisions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  base_revision INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  cause TEXT NOT NULL CHECK (cause IN ('manual','autosave','aiAccept','import','recovery')),
  created_at TEXT NOT NULL,
  UNIQUE (document_id, revision)
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE workspace_state (
  workspace TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`
  }
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export function currentVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/**
 * Applies pending migrations, each in its own transaction. Refuses a database written by a newer app.
 * `beforeMigrate` is called once (with the current version) when at least one migration is pending on an existing DB.
 */
export function migrate(
  db: Db,
  beforeMigrate?: (fromVersion: number) => void,
  migrations: readonly Migration[] = MIGRATIONS
): number {
  const latest = migrations[migrations.length - 1]!.version;
  const from = currentVersion(db);
  if (from > latest) {
    throw new AppError('STORAGE', 'This data was created by a newer version of Nocturne', { found: from, supported: latest });
  }
  const pending = migrations.filter((m) => m.version > from);
  if (pending.length === 0) return from;
  if (from > 0) beforeMigrate?.(from);
  for (const m of pending) {
    try {
      transaction(db, () => {
        db.exec(m.sql);
        db.exec(`PRAGMA user_version = ${m.version}`);
      });
    } catch (err) {
      throw new AppError('STORAGE', `Migration ${m.version} (${m.name}) failed and was rolled back`, { cause: String(err) });
    }
  }
  return latest;
}