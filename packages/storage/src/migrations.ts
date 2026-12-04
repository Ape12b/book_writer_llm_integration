import { AppError } from '@nocturne/domain';
import { type Db, transaction } from './db';

export interface Migration {
  version: number;
  name: string;
  sql: string;
  /** Runs after `sql`, in the same transaction, for steps SQLite cannot express idempotently (ADD COLUMN has no IF NOT EXISTS). */
  after?: (db: Db) => void;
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
  },
  {
    version: 6,
    name: 'grove: model connections, assistant profiles, source grants',
    sql: `
-- A configured model server. The API key is NOT stored here: has_credential only says that an operating-system-protected
-- key file (secrets/<id>.bin) was written for this connection. Test results are not stored either (they are only true now).
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  adapter_type TEXT NOT NULL CHECK (adapter_type IN ('ollama','openai-compatible')),
  endpoint TEXT NOT NULL CHECK (length(endpoint) BETWEEN 1 AND 300),
  model_id TEXT NOT NULL DEFAULT '' CHECK (length(model_id) <= 200),
  has_credential INTEGER NOT NULL DEFAULT 0 CHECK (has_credential IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX connections_name ON connections(lower(name));
-- Deleting a connection keeps the assistant; it just has no connection until the user picks one.
CREATE TABLE assistant_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  role TEXT NOT NULL DEFAULT '' CHECK (length(role) <= 200),
  instructions TEXT NOT NULL DEFAULT '' CHECK (length(instructions) <= 8000),
  connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
  model_id TEXT NOT NULL DEFAULT '' CHECK (length(model_id) <= 200),
  temperature REAL CHECK (temperature IS NULL OR (temperature >= 0 AND temperature <= 2)),
  max_output_tokens INTEGER CHECK (max_output_tokens IS NULL OR (max_output_tokens >= 1 AND max_output_tokens <= 131072)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX assistant_profiles_connection ON assistant_profiles(connection_id);
-- Durable approvals. No row means no access (the default). allowed = 0 is a revoked approval kept as a record.
-- confirmed_destination is how far the user confirmed the data may travel; a connection further away does not inherit it.
-- target_id points at a project or a library item; it is validated by the repository (polymorphic, like entity_links).
CREATE TABLE source_grants (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES assistant_profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('project','libraryItem')),
  target_id TEXT NOT NULL,
  parts_json TEXT NOT NULL DEFAULT '[]',
  allowed INTEGER NOT NULL DEFAULT 1 CHECK (allowed IN (0,1)),
  confirmed_destination TEXT NOT NULL CHECK (confirmed_destination IN ('loopback','lan','online')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (profile_id, kind, target_id)
);
CREATE INDEX source_grants_target ON source_grants(kind, target_id);`
  },
  {
    version: 7,
    name: 'knowledge: embedding settings, source indexes, chunks',
    sql: `
-- How far the user confirmed that a source's TEXT may travel to the EMBEDDING service. Separate from confirmed_destination
-- (which covers the chat model), so approving a source for a local chat model never sends its text to an online embedding service.
ALTER TABLE source_grants ADD COLUMN embedding_confirmed_destination TEXT NOT NULL DEFAULT 'loopback'
  CHECK (embedding_confirmed_destination IN ('loopback','lan','online'));
-- The embedding service is configured separately from any chat model. One row. connection_id NULL = nothing is configured
-- and nothing is ever sent for indexing or retrieval. revision changes whenever the choice (or the chosen connection) changes.
CREATE TABLE embedding_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
  model_id TEXT NOT NULL DEFAULT '' CHECK (length(model_id) <= 200),
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
INSERT INTO embedding_settings (id, connection_id, model_id, updated_at, revision) VALUES (1, NULL, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1);
-- One index per approved source part (a project's manuscript, lore or notes; or one imported book). target_id is polymorphic
-- (project or library item), validated by the repository. Vectors only live in index_chunks.
-- active_generation is the usable index. staging_generation is partial work of an unfinished job: it is only promoted by one
-- transaction when every chunk is embedded, and it is reused (resumed) when the source and embedding model are unchanged.
CREATE TABLE index_units (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('project','libraryItem')),
  target_id TEXT NOT NULL,
  part TEXT NOT NULL DEFAULT '' CHECK (part IN ('','manuscript','lore','notes')),
  state TEXT NOT NULL CHECK (state IN ('queued','extracting','embedding','ready','failed','cancelled')),
  progress_done INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 0,
  active_generation INTEGER,
  staging_generation INTEGER,
  staging_fingerprint TEXT,
  staging_identity TEXT,
  embedding_identity TEXT,
  dimension INTEGER,
  fingerprint TEXT,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  limitation TEXT,
  limitation_count INTEGER,
  error_code TEXT,
  error_message TEXT,
  indexed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE (kind, target_id, part)
);
CREATE INDEX index_units_target ON index_units(kind, target_id);
CREATE TABLE index_chunks (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES index_units(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  ref_kind TEXT NOT NULL CHECK (ref_kind IN ('document','lore','note','source')),
  ref_id TEXT NOT NULL,
  ref_revision INTEGER NOT NULL,
  section_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  locator_json TEXT NOT NULL,
  vector BLOB,
  UNIQUE (unit_id, generation, ordinal)
);
CREATE INDEX index_chunks_unit ON index_chunks(unit_id, generation);
CREATE INDEX index_chunks_ref ON index_chunks(ref_kind, ref_id);`
  },
  {
    version: 8,
    name: 'assistance: conversations, what was sent, reviewed edit proposals',
    // IF NOT EXISTS: earlier upgrade tests rewind user_version and drop only older tables; re-running this migration must be harmless.
    sql: `
-- One conversation per assistant and place (an imported book or a project). Deleting the assistant deletes its conversations.
CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES assistant_profiles(id) ON DELETE CASCADE,
  place_kind TEXT NOT NULL CHECK (place_kind IN ('book','project')),
  place_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, place_kind, place_id)
);
-- status 'running' at startup means the app stopped mid-answer: it is turned into 'incomplete' and the partial text is kept.
-- sent_json is the exact context that was sent (what-was-sent view); citations_json maps [n] markers to passages that were really sent.
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('complete','incomplete','failed','cancelled','no_sources','discarded','running')),
  note TEXT,
  error_code TEXT,
  error_message TEXT,
  sent_json TEXT,
  citations_json TEXT NOT NULL DEFAULT '[]',
  unverified_json TEXT NOT NULL DEFAULT '[]',
  meta_json TEXT NOT NULL DEFAULT '{}',
  proposal_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE INDEX IF NOT EXISTS chat_messages_thread ON chat_messages(thread_id, seq);
-- A suggested replacement for text inside one manuscript block. Nothing is changed until the user accepts. base_revision is the
-- document revision it was made against; block_text is the whole block text then, so a later change is detected exactly.
CREATE TABLE IF NOT EXISTS edit_proposals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  document_id TEXT NOT NULL REFERENCES documents(id),
  block_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  range_start INTEGER NOT NULL CHECK (range_start >= 0),
  range_end INTEGER NOT NULL CHECK (range_end > range_start),
  block_text TEXT NOT NULL,
  original_text TEXT NOT NULL,
  proposed_text TEXT NOT NULL,
  final_text TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending','accepted','rejected','stale','undone')),
  provenance_json TEXT NOT NULL,
  accepted_revision INTEGER,
  pre_accept_revision INTEGER,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS edit_proposals_doc ON edit_proposals(document_id, state, created_at);
CREATE INDEX IF NOT EXISTS edit_proposals_project ON edit_proposals(project_id, created_at);`
  },
  {
    version: 9,
    name: 'grove: provider identity on saved connections',
    // Every connection that exists now gets 'unassigned' (shown as Custom / unknown). The provider is NOT inferred from the address or
    // the server type: only the user assigns one. Upgrade tests that rewind user_version below 9 must also drop this column.
    sql: `
ALTER TABLE connections ADD COLUMN provider TEXT NOT NULL DEFAULT 'unassigned'
  CHECK (provider IN ('unassigned','lm-studio','ollama','openai','custom'));`
  },
  {
    version: 10,
    name: 'import staging: runs and per-record provenance',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only the tables of the migrations they rewind past; this one must be
    // harmless to run again over tables that are already there.
    sql: `
-- One row per staging plan (NF-07). 'building' and 'ready' plans live only in memory, so a row in either state at startup means the
-- app stopped (the plan is discarded). 'applying' lists the managed originals written before the transaction (pending_paths_json):
-- if the app stops there, startup removes the ones no source_files row owns. 'applied' rows stay; they are what provenance points to.
CREATE TABLE IF NOT EXISTS staging_runs (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('building','ready','applying','applied','failed','discarded')),
  input_mode TEXT NOT NULL CHECK (input_mode IN ('folder','file')),
  input_name TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id),
  pending_paths_json TEXT NOT NULL DEFAULT '[]',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Where each imported record came from. record_id is polymorphic (documents, lore_entries or brainstorm_notes by record_kind), like
-- entity_links. source_file_id is the managed original that was kept for the file (a source_files row with no Library item).
-- source_path is relative to the folder the user chose; section_index is the split-out section of a Word file, else NULL.
-- A chapter made from a folder has no file: source_file_id and source_hash are NULL and source_path names the folder.
CREATE TABLE IF NOT EXISTS import_provenance (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES staging_runs(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  record_kind TEXT NOT NULL CHECK (record_kind IN ('document','lore','note')),
  record_id TEXT NOT NULL,
  source_file_id TEXT REFERENCES source_files(id),
  source_path TEXT NOT NULL,
  source_hash TEXT,
  section_index INTEGER,
  rule_id TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  UNIQUE (record_kind, record_id)
);
CREATE INDEX IF NOT EXISTS import_provenance_project ON import_provenance(project_id, source_hash);
CREATE INDEX IF NOT EXISTS import_provenance_run ON import_provenance(run_id);
CREATE INDEX IF NOT EXISTS import_provenance_source ON import_provenance(source_file_id);`
  },
  {
    version: 11,
    name: 'acts: optional grouping of chapters (NF-08)',
    // Idempotent on purpose (IF NOT EXISTS here, a column check in `after`): upgrade tests rewind user_version and drop only what their own
    // migrations created, so this must be harmless over a database that already has the table or the column.
    // acts.position is 1-based and dense among live acts of a project (the repository renumbers). removed_chapters_json is the ordered list of
    // chapter ids that were in the act when it was deleted; restore puts back the ones that are still free. documents.act_id is set on chapters
    // only and is NULL for every existing row, so existing projects, ids and outlines are unchanged. No REFERENCES clause: the repository
    // checks the act, as it does for other cross-record ids.
    sql: `
CREATE TABLE IF NOT EXISTS acts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  position INTEGER NOT NULL CHECK (position >= 0),
  removed_chapters_json TEXT NOT NULL DEFAULT '[]',
  ${TS}
);
CREATE INDEX IF NOT EXISTS acts_project ON acts(project_id, deleted_at, position);`,
    after: (db) => {
      const cols = db.prepare('PRAGMA table_info(documents)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'act_id')) db.exec('ALTER TABLE documents ADD COLUMN act_id TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS documents_act ON documents(project_id, act_id, parent_id, order_key)');
    }
  },
  {
    version: 12,
    name: 'one manuscript-level order: acts and chapters in no act share top-level slots (NF-08 amendment)',
    // Task 8 ordered "chapters in no act first, then acts by position", with the two numbered separately (both starting at 1). The amendment
    // makes `acts.position` and the order_key of chapters in no act ONE dense sequence, so the derived order must be written down explicitly:
    // chapters in no act keep slots 1..L in their current order and the live acts take L+1..L+M in their current position order. The derived
    // manuscript order is therefore identical before and after (a regression test compares full orderManuscript output on seeded projects).
    // Deleted acts remember their old slot in `position`; a project that needed renumbering restores them at the end of the top level, which is
    // where the old rule restored them. Idempotent: a project whose live slots already are 1..n without duplicates is left alone, so running
    // this over data that is already in the new model changes nothing. Own transaction through `migrate`, one pass over every project.
    sql: 'SELECT 1;',
    after: (db) => {
      const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
      for (const p of db.prepare('SELECT id FROM projects').all() as { id: string }[]) {
        const acts = (db.prepare('SELECT id, position FROM acts WHERE project_id = ? AND deleted_at IS NULL').all(p.id) as { id: string; position: number }[])
          .sort((x, y) => x.position - y.position || cmp(x.id, y.id));
        const live = new Set(acts.map((a) => a.id));
        const chapters = db.prepare(
          `SELECT id, order_key, act_id FROM documents WHERE project_id = ? AND kind = 'chapter' AND parent_id IS NULL AND deleted_at IS NULL`).all(p.id) as
          { id: string; order_key: string; act_id: string | null }[];
        // Same rule as orderManuscript: a chapter whose act is not a live act of the project is in no act.
        const loose = chapters.filter((c) => !c.act_id || !live.has(c.act_id)).sort((x, y) => cmp(x.order_key, y.order_key) || cmp(x.id, y.id));
        const slots = [...acts.map((a) => a.position), ...loose.map((c) => parseInt(c.order_key, 10))].sort((a, b) => a - b);
        const alreadyNew = loose.every((c) => !c.act_id) && slots.every((s, i) => s === i + 1);
        if (alreadyNew) continue;
        const setChapter = db.prepare('UPDATE documents SET act_id = NULL, order_key = ? WHERE id = ?');
        loose.forEach((c, i) => setChapter.run(String(i + 1).padStart(8, '0'), c.id));
        const setAct = db.prepare('UPDATE acts SET position = ? WHERE id = ?');
        acts.forEach((a, i) => { if (a.position !== loose.length + i + 1) setAct.run(loose.length + i + 1, a.id); });
        db.prepare('UPDATE acts SET position = ? WHERE project_id = ? AND deleted_at IS NOT NULL').run(loose.length + acts.length + 1, p.id);
      }
    }
  },
  {
    version: 13,
    name: 'selection actions and replace-all: quote evidence and replace journal (NF-09)',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only what their own migrations created; running this again over tables that
    // already exist must be harmless. Only new tables: no existing row or column changes, so existing data is untouched.
    // lore_quote_evidence: one row per CONFIRMED create/append from a selected quote. request_id is the idempotency key (UNIQUE): the same
    // dialog submitted twice stores one row. The anchor columns are the NF-13 MentionAnchor (document id + revision, block id, offsets, quote,
    // prefix, suffix). No REFERENCES to lore/documents: both are soft-deleted, and the repository checks ids, as for other cross-record ids.
    // replace_batches / replace_batch_items: the journal of one replace-all. An item is one document: the revision it had before
    // (base_revision, whose snapshot is the undo source in document_revisions) and the revision the replace-all made (applied_revision).
    sql: `
CREATE TABLE IF NOT EXISTS lore_quote_evidence (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  lore_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create','append')),
  text TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_revision INTEGER NOT NULL,
  block_id TEXT NOT NULL,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  quote TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  lore_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lore_quote_evidence_lore ON lore_quote_evidence(lore_id, created_at);
CREATE INDEX IF NOT EXISTS lore_quote_evidence_document ON lore_quote_evidence(document_id);
CREATE TABLE IF NOT EXISTS replace_batches (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id),
  lore_id TEXT NOT NULL,
  lore_title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('canonical','text')),
  to_text TEXT NOT NULL,
  changes INTEGER NOT NULL,
  applied_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS replace_batches_project ON replace_batches(project_id, applied_at);
CREATE TABLE IF NOT EXISTS replace_batch_items (
  batch_id TEXT NOT NULL REFERENCES replace_batches(id),
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  applied_revision INTEGER NOT NULL,
  changes INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'applied' CHECK (state IN ('applied','undone','refused')),
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (batch_id, document_id)
);`
  },
  {
    version: 14,
    name: 'capture: provenance of notes saved from reading or an assistant answer (NF-10)',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only what their own migrations created; running this again over a table
    // that already exists must be harmless. Only a new table: no existing row or column changes.
    // note_provenance: one row per CAPTURED note (a note written by hand has none). note_id is UNIQUE and references the note, so the row
    // goes where the note goes: a soft-deleted note keeps its row, a restored note shows it again. (idempotency_key, project_id) is UNIQUE:
    // the same dialog submitted twice stores one note. payload_hash is the hash of the confirmed content, so the same key with different
    // content is refused instead of silently returning the old note.
    // book_id and the assistant ids have NO foreign keys on purpose: the book may be removed or purged and the conversation deleted, and the
    // note must stay; the read side reports "source missing" / "answer deleted". Everything needed to say what was meant is copied here
    // (book title, revision, content hash, locator, quote, context, profile name, model, connection, destination).
    sql: `
CREATE TABLE IF NOT EXISTS note_provenance (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL UNIQUE REFERENCES brainstorm_notes(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('reading','assistant')),
  book_id TEXT,
  book_title TEXT NOT NULL DEFAULT '',
  source_id TEXT,
  book_revision INTEGER,
  content_hash TEXT,
  locator_json TEXT,
  quote TEXT NOT NULL DEFAULT '',
  prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '',
  message_id TEXT,
  profile_id TEXT,
  profile_name TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  connection_name TEXT NOT NULL DEFAULT '',
  destination TEXT,
  cited_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS note_provenance_book ON note_provenance(project_id, book_id);`
  },
  {
    version: 15,
    name: 'persisted word counts: derived per-document counts with source revision and rules version (NF-01)',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only what their own migrations created; running this again over a table that
    // already exists must be harmless. Only a new table: no existing row or column changes, and no document is read or rewritten here.
    // document_counts is DERIVED data, never authoritative content: it can be dropped and rebuilt from documents.editor_json at any time. One row per
    // chapter or scene. source_revision is the documents.revision the number was counted from and rules_version the COUNT_RULES_VERSION in force;
    // a row is fresh only when both match the document and the build (a missing row is stale, never zero). Per-chapter/act/project totals are NOT
    // stored: they are aggregated on read from these rows with the one ordering function, so an order or act change can never leave a stale total.
    // No foreign key to documents: documents are only ever soft-deleted, a deleted document keeps its row (so a restore is fresh again), and
    // the row is not content. project_id references projects so a project-scoped read and rebuild are indexed.
    sql: `
CREATE TABLE IF NOT EXISTS document_counts (
  document_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('chapter','scene')),
  own_words INTEGER NOT NULL CHECK (own_words >= 0),
  source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
  rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
  computed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS document_counts_project ON document_counts(project_id);`
  },
  {
    version: 16,
    name: 'persisted mention index: derived lore mentions per document with revision, contract version and lore fingerprint (NF-02)',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only what their own migrations created; running this again over tables that
    // already exist must be harmless. Only new tables: no existing row or column changes, and no document is read or rewritten here.
    // All three tables are DERIVED data, never authoritative content: they can be dropped and rebuilt from documents.editor_json and lore_entries at
    // any time. document_mention_state has one row per indexed (live) chapter or scene, so "indexed, zero mentions" differs from "never indexed".
    // It records the document revision, the NF-13 MENTION_CONTRACT_VERSION and the fingerprint of the project's live lore titles/aliases the
    // derived matches were computed with; a row is fresh only when all three still match. mention_index holds one row per Mention of the NF-13
    // contract (id, offsets, kind explicit|alias|name, target lore id, matched text, anchor context) and mention_ambiguity one row per ambiguous
    // span with its candidate ids; ambiguity rows are never counted for any entry. ord is the position in the extraction output (block order,
    // then offset). No foreign key to documents or lore_entries (soft deletes keep ids; an explicit mention may point to a missing entry by design).
    sql: `
CREATE TABLE IF NOT EXISTS document_mention_state (
  document_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('chapter','scene')),
  source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
  contract_version INTEGER NOT NULL CHECK (contract_version >= 1),
  lore_fingerprint TEXT NOT NULL,
  mention_count INTEGER NOT NULL CHECK (mention_count >= 0),
  ambiguity_count INTEGER NOT NULL CHECK (ambiguity_count >= 0),
  computed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS document_mention_state_project ON document_mention_state(project_id);
CREATE TABLE IF NOT EXISTS mention_index (
  document_id TEXT NOT NULL,
  ord INTEGER NOT NULL CHECK (ord >= 0),
  id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  document_revision INTEGER NOT NULL CHECK (document_revision >= 1),
  block_id TEXT NOT NULL,
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  kind TEXT NOT NULL CHECK (kind IN ('explicit','alias','name')),
  lore_id TEXT NOT NULL,
  matched_text TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  target_state TEXT NOT NULL CHECK (target_state IN ('live','deleted','missing')),
  contract_version INTEGER NOT NULL,
  PRIMARY KEY (document_id, ord)
);
CREATE INDEX IF NOT EXISTS mention_index_lore ON mention_index(project_id, lore_id);
CREATE INDEX IF NOT EXISTS mention_index_id ON mention_index(id);
CREATE TABLE IF NOT EXISTS mention_ambiguity (
  document_id TEXT NOT NULL,
  ord INTEGER NOT NULL CHECK (ord >= 0),
  id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  document_revision INTEGER NOT NULL CHECK (document_revision >= 1),
  block_id TEXT NOT NULL,
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
  matched_text TEXT NOT NULL,
  prefix TEXT NOT NULL,
  suffix TEXT NOT NULL,
  candidates_json TEXT NOT NULL,
  contract_version INTEGER NOT NULL,
  PRIMARY KEY (document_id, ord)
);
CREATE INDEX IF NOT EXISTS mention_ambiguity_project ON mention_ambiguity(project_id);`
  },
  {
    version: 17,
    name: 'haunting model: scheduled goals, per-project hold and meaningful activity (Plunder & Prose phase 1)',
    // IF NOT EXISTS: upgrade tests rewind user_version and drop only what their own migrations created. Only new tables: no existing row or column
    // changes and no document is read or rewritten. None of this is manuscript content: goals and activity are small records about the user's habits,
    // used only to tint a project cover (docs/HAUNTING_MODEL.md). project_hold is per project (presence of a row = on hold, never decays) and is
    // separate from projects.status so archiving, completing and holding stay independent. activity_events.amount is never negative: net word loss
    // from productive editing is recorded as an 'edit', not as negative words. days_of_week is a comma list of 0 (Sunday) to 6, due_time is local
    // "HH:MM" in the zone chosen in settings; every timestamp is UTC ISO.
    sql: `
CREATE TABLE IF NOT EXISTS project_goals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('newWords','focusedWriting','editing','research','explicit')),
  target INTEGER NOT NULL CHECK (target >= 1),
  days_of_week TEXT NOT NULL,
  due_time TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1)
);
CREATE INDEX IF NOT EXISTS project_goals_project ON project_goals(project_id);
CREATE TABLE IF NOT EXISTS project_hold (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  paused_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('wordsAdded','focusedMinutes','edit','research','sessionCompleted')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  goal_id TEXT,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_events_project_time ON activity_events(project_id, occurred_at);`
  },
  {
    version: 18,
    name: 'structured brainstorming, manuscript placements and durable PDF region captures',
    sql: `
CREATE TABLE IF NOT EXISTS note_details (
  note_id TEXT PRIMARY KEY REFERENCES brainstorm_notes(id),
  adaptation TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS note_placements (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES brainstorm_notes(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('act','document','section')),
  target_id TEXT NOT NULL,
  block_id TEXT NOT NULL DEFAULT '',
  target_title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(note_id,target_kind,target_id,block_id)
);
CREATE INDEX IF NOT EXISTS note_placements_note ON note_placements(note_id);
CREATE TABLE IF NOT EXISTS note_capture_details (
  note_id TEXT PRIMARY KEY REFERENCES brainstorm_notes(id),
  kind TEXT NOT NULL CHECK (kind IN ('manuscript','pdf-region')),
  snapshot_json TEXT NOT NULL,
  attachment_path TEXT,
  attachment_hash TEXT,
  attachment_width INTEGER,
  attachment_height INTEGER
);
CREATE TRIGGER IF NOT EXISTS note_placements_document_changed
AFTER UPDATE OF title,deleted_at,editor_json ON documents
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.updated_at,revision=revision+1
  WHERE id IN (SELECT note_id FROM note_placements WHERE target_id=NEW.id AND target_kind IN ('document','section'));
END;
CREATE TRIGGER IF NOT EXISTS note_placements_act_changed
AFTER UPDATE OF title,deleted_at ON acts
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.updated_at,revision=revision+1
  WHERE id IN (SELECT note_id FROM note_placements WHERE target_id=NEW.id AND target_kind='act');
END;
CREATE TRIGGER IF NOT EXISTS note_references_inserted
AFTER INSERT ON entity_links
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.created_at,revision=revision+1
  WHERE (NEW.a_type='note' AND id=NEW.a_id) OR (NEW.b_type='note' AND id=NEW.b_id);
END;
CREATE TRIGGER IF NOT EXISTS note_references_removed
AFTER DELETE ON entity_links
BEGIN
  UPDATE brainstorm_notes SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),revision=revision+1
  WHERE (OLD.a_type='note' AND id=OLD.a_id) OR (OLD.b_type='note' AND id=OLD.b_id);
END;
CREATE TRIGGER IF NOT EXISTS note_references_changed
AFTER UPDATE OF a_type,a_id,b_type,b_id,label ON entity_links
BEGIN
  UPDATE brainstorm_notes SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),revision=revision+1
  WHERE (OLD.a_type='note' AND id=OLD.a_id) OR (OLD.b_type='note' AND id=OLD.b_id)
     OR (NEW.a_type='note' AND id=NEW.a_id) OR (NEW.b_type='note' AND id=NEW.b_id);
END;
CREATE TRIGGER IF NOT EXISTS note_reference_lore_changed
AFTER UPDATE OF title,type,custom_type,deleted_at ON lore_entries
WHEN NEW.title IS NOT OLD.title OR NEW.type IS NOT OLD.type OR NEW.custom_type IS NOT OLD.custom_type OR NEW.deleted_at IS NOT OLD.deleted_at
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.updated_at,revision=revision+1
  WHERE id IN (
    SELECT b_id FROM entity_links WHERE a_type='lore' AND a_id=NEW.id AND b_type='note'
    UNION SELECT a_id FROM entity_links WHERE b_type='lore' AND b_id=NEW.id AND a_type='note'
  );
END;
CREATE TRIGGER IF NOT EXISTS note_reference_document_changed
AFTER UPDATE OF title,deleted_at ON documents
WHEN NEW.title IS NOT OLD.title OR NEW.deleted_at IS NOT OLD.deleted_at
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.updated_at,revision=revision+1
  WHERE id IN (
    SELECT b_id FROM entity_links WHERE a_type='document' AND a_id=NEW.id AND b_type='note'
    UNION SELECT a_id FROM entity_links WHERE b_type='document' AND b_id=NEW.id AND a_type='note'
  );
END;
CREATE TRIGGER IF NOT EXISTS note_reference_note_changed
AFTER UPDATE OF title,deleted_at ON brainstorm_notes
WHEN NEW.title IS NOT OLD.title OR NEW.deleted_at IS NOT OLD.deleted_at
BEGIN
  UPDATE brainstorm_notes SET updated_at=NEW.updated_at,revision=revision+1
  WHERE id IN (
    SELECT b_id FROM entity_links WHERE a_type='note' AND a_id=NEW.id AND b_type='note'
    UNION SELECT a_id FROM entity_links WHERE b_type='note' AND b_id=NEW.id AND a_type='note'
  );
END;`
  }
  ,{
    version:19,
    name:'author journal: reference purpose, planned lore placements and cached summaries',
    sql:`
CREATE TABLE IF NOT EXISTS note_purposes (note_id TEXT PRIMARY KEY REFERENCES brainstorm_notes(id), purpose TEXT NOT NULL CHECK(purpose IN ('idea','reference')));
INSERT OR IGNORE INTO note_purposes(note_id,purpose) SELECT note_id,'reference' FROM note_provenance WHERE source_kind='reading';
CREATE TABLE IF NOT EXISTS lore_placements (
 id TEXT PRIMARY KEY, lore_id TEXT NOT NULL REFERENCES lore_entries(id), project_id TEXT NOT NULL REFERENCES projects(id),
 target_kind TEXT NOT NULL CHECK(target_kind IN ('act','document','section')),target_id TEXT NOT NULL,block_id TEXT NOT NULL DEFAULT '',target_title TEXT NOT NULL,created_at TEXT NOT NULL,
 UNIQUE(lore_id,target_kind,target_id,block_id));
CREATE INDEX IF NOT EXISTS lore_placements_project ON lore_placements(project_id,target_kind,target_id);
CREATE TABLE IF NOT EXISTS journal_summaries (
 project_id TEXT NOT NULL REFERENCES projects(id),target_kind TEXT NOT NULL CHECK(target_kind IN ('act','document')),target_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,profile_id TEXT NOT NULL,model_id TEXT NOT NULL,profile_revision INTEGER NOT NULL,connection_revision INTEGER NOT NULL,text TEXT NOT NULL,document_count INTEGER NOT NULL,generated_at TEXT NOT NULL,rules_version INTEGER NOT NULL,
 PRIMARY KEY(project_id,target_kind,target_id));`
  },
  {
    version:20,
    name:'app-wide assistant conversations, preserving existing threads and messages',
    // Rebuild both related tables inside the migration transaction. Back up the
    // child rows first: dropping a referenced parent would otherwise cascade.
    sql:`
CREATE TEMP TABLE chat_messages_v20_backup AS SELECT * FROM chat_messages;
DROP TABLE chat_messages;
CREATE TABLE chat_threads_v20 (
 id TEXT PRIMARY KEY,profile_id TEXT NOT NULL REFERENCES assistant_profiles(id) ON DELETE CASCADE,
 place_kind TEXT NOT NULL CHECK(place_kind IN ('workspace','book','project')),place_id TEXT NOT NULL,
 title TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 UNIQUE(profile_id,place_kind,place_id));
INSERT INTO chat_threads_v20 SELECT * FROM chat_threads;
DROP TABLE chat_threads;
ALTER TABLE chat_threads_v20 RENAME TO chat_threads;
CREATE TABLE chat_messages (
 id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
 seq INTEGER NOT NULL,role TEXT NOT NULL CHECK(role IN ('user','assistant')),content TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('complete','incomplete','failed','cancelled','no_sources','discarded','running')),
 note TEXT,error_code TEXT,error_message TEXT,sent_json TEXT,citations_json TEXT NOT NULL DEFAULT '[]',
 unverified_json TEXT NOT NULL DEFAULT '[]',meta_json TEXT NOT NULL DEFAULT '{}',proposal_id TEXT,
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(thread_id,seq));
INSERT INTO chat_messages SELECT * FROM chat_messages_v20_backup;
DROP TABLE chat_messages_v20_backup;
CREATE INDEX chat_messages_thread ON chat_messages(thread_id,seq);`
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
        m.after?.(db);
        db.exec(`PRAGMA user_version = ${m.version}`);
      });
    } catch (err) {
      throw new AppError('STORAGE', `Migration ${m.version} (${m.name}) failed and was rolled back`, { cause: String(err) });
    }
  }
  return latest;
}
