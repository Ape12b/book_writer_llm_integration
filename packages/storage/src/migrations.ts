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
  },
  {
    version: 2,
    name: 'lore, brainstorming, links, scene notes, promotions',
    sql: `
CREATE TABLE lore_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  entity_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('character','place','organization','object','event','concept','custom')),
  custom_type TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  aliases_json TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  ${TS}
);
CREATE INDEX lore_entries_project ON lore_entries(project_id, deleted_at);
CREATE TABLE brainstorm_notes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  ${TS}
);
CREATE INDEX brainstorm_notes_project ON brainstorm_notes(project_id, deleted_at);
CREATE TABLE scene_notes (
  document_id TEXT PRIMARY KEY REFERENCES documents(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
-- One row per link, endpoints stored in canonical order (a_type < b_type, or same type and a_id < b_id),
-- so both endpoints see the same record and the link cannot be one-sided. Endpoints are polymorphic and
-- validated by the repository (same project, exists); deleted endpoints are soft-deleted, never removed.
CREATE TABLE entity_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  a_type TEXT NOT NULL CHECK (a_type IN ('document','lore','note')),
  a_id TEXT NOT NULL,
  b_type TEXT NOT NULL CHECK (b_type IN ('document','lore','note')),
  b_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  CHECK (a_type < b_type OR (a_type = b_type AND a_id < b_id)),
  CHECK (NOT (a_type = 'document' AND b_type = 'document')),
  UNIQUE (a_type, a_id, b_type, b_id)
);
CREATE INDEX entity_links_a ON entity_links(a_type, a_id);
CREATE INDEX entity_links_b ON entity_links(b_type, b_id);
-- Provenance of an explicit promotion. UNIQUE (note, target kind) is what keeps a repeated promotion from duplicating.
CREATE TABLE promotions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  note_id TEXT NOT NULL REFERENCES brainstorm_notes(id),
  note_revision INTEGER NOT NULL,
  note_title TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('lore','scene')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (note_id, target_kind)
);
CREATE INDEX promotions_target ON promotions(target_kind, target_id);`
  },
  {
    version: 3,
    name: 'library import, collections, removal state',
    sql: `
ALTER TABLE library_items ADD COLUMN last_opened_at TEXT;
-- Why a soft-deleted item is in the Removed list. 'catalog': original stays in originals/. 'original': original is in trash/.
-- 'project': the authored project was soft-deleted with it.
ALTER TABLE library_items ADD COLUMN removed_kind TEXT CHECK (removed_kind IN ('catalog','original','project'));
ALTER TABLE source_files ADD COLUMN original_modified_at TEXT;
ALTER TABLE source_files ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';
CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX collections_name ON collections(lower(name));
CREATE TABLE collection_items (
  collection_id TEXT NOT NULL REFERENCES collections(id),
  library_item_id TEXT NOT NULL REFERENCES library_items(id),
  added_at TEXT NOT NULL,
  PRIMARY KEY (collection_id, library_item_id)
);
CREATE INDEX collection_items_item ON collection_items(library_item_id);
-- Journal of import attempts. A 'running' row at startup means the app stopped mid-import; recovery removes the
-- half-written file named here (only if no catalog row owns it) and marks the job failed so it can be retried.
-- source_path is kept only while a retry is possible and cleared once the import succeeded.
CREATE TABLE import_jobs (
  id TEXT PRIMARY KEY,
  source_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running','succeeded','duplicate','failed','cancelled')),
  stage TEXT NOT NULL,
  bytes_done INTEGER NOT NULL DEFAULT 0,
  bytes_total INTEGER NOT NULL DEFAULT 0,
  allow_duplicate INTEGER NOT NULL DEFAULT 0,
  managed_path TEXT,
  source_id TEXT,
  item_id TEXT,
  failure_kind TEXT,
  failure_message TEXT,
  duplicate_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`
  },
  {
    version: 4,
    name: 'reader state and bookmarks',
    sql: `
-- One row per imported book: where the reader was, in the mode it was in. The locator is a logical place (section and
-- element anchor), never a screen page. source_id and source_revision record which stored original it was made for.
CREATE TABLE reader_state (
  library_item_id TEXT PRIMARY KEY REFERENCES library_items(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  locator_json TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('scroll','paged')),
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE bookmarks (
  id TEXT PRIMARY KEY,
  library_item_id TEXT NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 200),
  locator_json TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT
);
CREATE INDEX bookmarks_item ON bookmarks(library_item_id, deleted_at, progress);`
  },
  {
    version: 5,
    name: 'conversion reports for projects created from DOCX',
    sql: `
-- One row per project that was created from a preserved DOCX original (L11). The original stays in source_files
-- untouched; this row records which stored revision the project was made from and keeps the conversion report with it.
CREATE TABLE conversion_reports (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id),
  library_item_id TEXT NOT NULL REFERENCES library_items(id),
  source_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  original_name TEXT NOT NULL,
  report_json TEXT NOT NULL,
  editable_notices_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX conversion_reports_item ON conversion_reports(library_item_id);`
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