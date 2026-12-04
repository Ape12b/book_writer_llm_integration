// Persistence for knowledge: the embedding choice, one index per approved source part, and its chunks with vectors (Task 12).
// This file only stores and looks things up. Who may index or read what is decided by `AssistantRepository` (authorize / authorizeSend),
// and the work (extraction, embedding, retrieval) lives in `@nocturne/ai`.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  AppError, LIMITATIONS, isIndexState, isUuid, parseSourceLocator, validateEmbeddingConfigInput,
  type ChunkRef, type EmbeddingConfig, type ExtractionLimitation, type GrantPart, type IndexSourceRef, type IndexState, type SourceLocator
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import type { ManagedFiles } from './managed-files';
import { NoteRepository } from './lore';

export interface IndexUnitRow {
  id: string;
  ref: IndexSourceRef;
  state: IndexState;
  done: number;
  total: number;
  activeGeneration: number | null;
  stagingGeneration: number | null;
  stagingFingerprint: string | null;
  stagingIdentity: string | null;
  embeddingIdentity: string | null;
  dimension: number | null;
  fingerprint: string | null;
  chunkCount: number;
  limitation: ExtractionLimitation | null;
  limitationCount: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  indexedAt: string | null;
  updatedAt: string;
  revision: number;
}

export interface ChunkRow {
  id: string;
  unitId: string;
  generation: number;
  ordinal: number;
  ref: ChunkRef;
  sectionTitle: string;
  text: string;
  textHash: string;
  locator: SourceLocator;
  vector: Uint8Array | null;
}

export interface NewChunk {
  ordinal: number;
  ref: ChunkRef;
  sectionTitle: string;
  text: string;
  textHash: string;
  locator: SourceLocator;
  vector: Uint8Array;
}

export type RefState = 'ok' | 'stale' | 'missing';

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

function rowToUnit(r: Row): IndexUnitRow {
  const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  const part = r.part as string;
  return {
    id: r.id as string,
    ref: { kind: r.kind as IndexSourceRef['kind'], targetId: r.target_id as string, part: part === '' ? null : (part as GrantPart) },
    state: isIndexState(r.state) ? r.state : 'failed',
    done: Number(r.progress_done), total: Number(r.progress_total),
    activeGeneration: num(r.active_generation), stagingGeneration: num(r.staging_generation),
    stagingFingerprint: (r.staging_fingerprint as string | null) ?? null, stagingIdentity: (r.staging_identity as string | null) ?? null,
    embeddingIdentity: (r.embedding_identity as string | null) ?? null, dimension: num(r.dimension),
    fingerprint: (r.fingerprint as string | null) ?? null, chunkCount: Number(r.chunk_count),
    limitation: (LIMITATIONS as readonly unknown[]).includes(r.limitation) ? (r.limitation as ExtractionLimitation) : null,
    limitationCount: num(r.limitation_count),
    errorCode: (r.error_code as string | null) ?? null, errorMessage: (r.error_message as string | null) ?? null,
    indexedAt: (r.indexed_at as string | null) ?? null, updatedAt: r.updated_at as string, revision: Number(r.revision)
  };
}

function rowToChunk(r: Row): ChunkRow | null {
  let locator: SourceLocator;
  try { locator = parseSourceLocator(JSON.parse(r.locator_json as string)); } catch { return null; } // a damaged stored locator drops that chunk, never crashes a search
  return {
    id: r.id as string, unitId: r.unit_id as string, generation: Number(r.generation), ordinal: Number(r.ordinal),
    ref: { kind: r.ref_kind as ChunkRef['kind'], id: r.ref_id as string, revision: Number(r.ref_revision) },
    sectionTitle: r.section_title as string, text: r.text as string, textHash: r.text_hash as string, locator,
    vector: (r.vector as Uint8Array | null) ?? null
  };
}

export interface UnitPatch {
  state?: IndexState;
  done?: number;
  total?: number;
  limitation?: ExtractionLimitation | null;
  limitationCount?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export class KnowledgeRepository {
  constructor(private readonly db: Db, private readonly files: ManagedFiles) {}

  // ---- embedding choice ---------------------------------------------------------------------------------------------------

  embeddingConfig(): EmbeddingConfig {
    const r = get(this.db, 'SELECT * FROM embedding_settings WHERE id = 1');
    if (!r) return { connectionId: null, modelId: '', revision: 1, updatedAt: null };
    return { connectionId: (r.connection_id as string | null) ?? null, modelId: r.model_id as string, revision: Number(r.revision), updatedAt: r.updated_at as string };
  }

  saveEmbeddingConfig(raw: Record<string, unknown>, expectedRevision: number): EmbeddingConfig {
    const v = validateEmbeddingConfigInput(raw);
    return transaction(this.db, () => {
      const cur = this.embeddingConfig();
      if (cur.revision !== expectedRevision) throw new AppError('CONFLICT', 'The embedding settings changed since they were opened. Reload them and try again.', { currentRevision: cur.revision });
      if (v.connectionId !== null && !get(this.db, 'SELECT id FROM connections WHERE id = ?', v.connectionId)) throw new AppError('NOT_FOUND', 'The chosen connection no longer exists.', { field: 'connectionId' });
      run(this.db, 'UPDATE embedding_settings SET connection_id=?, model_id=?, updated_at=?, revision=revision+1 WHERE id=1', v.connectionId, v.modelId, now());
      return this.embeddingConfig();
    });
  }

  // ---- units --------------------------------------------------------------------------------------------------------------

  unit(ref: IndexSourceRef): IndexUnitRow | null {
    const r = get(this.db, 'SELECT * FROM index_units WHERE kind = ? AND target_id = ? AND part = ?', ref.kind, ref.targetId, ref.part ?? '');
    return r ? rowToUnit(r) : null;
  }

  unitById(id: string): IndexUnitRow | null {
    const r = get(this.db, 'SELECT * FROM index_units WHERE id = ?', id);
    return r ? rowToUnit(r) : null;
  }

  listUnits(): IndexUnitRow[] {
    return all(this.db, 'SELECT * FROM index_units ORDER BY kind, target_id, part').map(rowToUnit);
  }

  /** Creates the row for a source part when it has none. The state of a new row is `queued`. */
  ensureUnit(ref: IndexSourceRef): IndexUnitRow {
    const cur = this.unit(ref);
    if (cur) return cur;
    const ts = now();
    run(this.db, `INSERT INTO index_units (id, kind, target_id, part, state, created_at, updated_at, revision) VALUES (?,?,?,?, 'queued', ?, ?, 1)`,
      randomUUID(), ref.kind, ref.targetId, ref.part ?? '', ts, ts);
    return this.unit(ref)!;
  }

  /** Sets the job state and progress. Never touches the active index. */
  patchUnit(id: string, p: UnitPatch): void {
    const sets: string[] = ['updated_at = ?', 'revision = revision + 1'];
    const args: (string | number | null)[] = [now()];
    const add = (col: string, v: string | number | null | undefined): void => { if (v !== undefined) { sets.push(`${col} = ?`); args.push(v); } };
    add('state', p.state); add('progress_done', p.done); add('progress_total', p.total);
    add('limitation', p.limitation); add('limitation_count', p.limitationCount); add('error_code', p.errorCode); add('error_message', p.errorMessage);
    run(this.db, `UPDATE index_units SET ${sets.join(', ')} WHERE id = ?`, ...args, id);
  }

  /**
   * Starts (or resumes) the staging generation of a job. Work already embedded for the SAME source fingerprint and embedding
   * identity is reused (its ordinals and text hashes are returned); anything else is discarded first. Returns the generation number.
   */
  beginStaging(unitId: string, fingerprint: string, identity: string): { generation: number; done: Map<number, string>; dimension: number | null } {
    return transaction(this.db, () => {
      const u = this.unitById(unitId);
      if (!u) throw new AppError('NOT_FOUND', 'Index not found');
      if (u.stagingGeneration !== null && u.stagingFingerprint === fingerprint && u.stagingIdentity === identity) {
        const done = new Map<number, string>();
        let dimension: number | null = null;
        for (const r of all(this.db, 'SELECT ordinal, text_hash, length(vector) AS bytes FROM index_chunks WHERE unit_id = ? AND generation = ? AND vector IS NOT NULL', unitId, u.stagingGeneration)) {
          done.set(Number(r.ordinal), r.text_hash as string);
          dimension ??= Number(r.bytes) / 4;
        }
        return { generation: u.stagingGeneration, done, dimension };
      }
      if (u.stagingGeneration !== null) run(this.db, 'DELETE FROM index_chunks WHERE unit_id = ? AND generation = ?', unitId, u.stagingGeneration);
      const max = Number(get(this.db, 'SELECT COALESCE(MAX(generation), 0) AS g FROM index_chunks WHERE unit_id = ?', unitId)!.g);
      const generation = Math.max(max, u.activeGeneration ?? 0, u.stagingGeneration ?? 0) + 1;
      run(this.db, 'UPDATE index_units SET staging_generation = ?, staging_fingerprint = ?, staging_identity = ?, updated_at = ?, revision = revision + 1 WHERE id = ?', generation, fingerprint, identity, now(), unitId);
      return { generation, done: new Map(), dimension: null };
    });
  }

  /** Stores embedded chunks of the staging generation in one transaction. A repeated ordinal replaces itself, so a retry never duplicates. */
  stageChunks(unitId: string, generation: number, chunks: readonly NewChunk[]): void {
    transaction(this.db, () => {
      const u = this.unitById(unitId);
      if (!u || u.stagingGeneration !== generation) throw new AppError('CONFLICT', 'This indexing job was replaced; its results are discarded.', { kind: 'staging_gone' });
      const del = this.db.prepare('DELETE FROM index_chunks WHERE unit_id = ? AND generation = ? AND ordinal = ?');
      const ins = this.db.prepare(
        'INSERT INTO index_chunks (id, unit_id, generation, ordinal, ref_kind, ref_id, ref_revision, section_title, text, text_hash, locator_json, vector) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const c of chunks) {
        del.run(unitId, generation, c.ordinal);
        ins.run(randomUUID(), unitId, generation, c.ordinal, c.ref.kind, c.ref.id, c.ref.revision, c.sectionTitle, c.text, c.textHash, JSON.stringify(c.locator), c.vector);
      }
    });
  }

  /** Removes staged rows whose ordinal is not part of the final chunk list (the source shrank while the job was resumed). */
  trimStaging(unitId: string, generation: number, keepOrdinals: number): void {
    run(this.db, 'DELETE FROM index_chunks WHERE unit_id = ? AND generation = ? AND ordinal >= ?', unitId, generation, keepOrdinals);
  }

  stagedCount(unitId: string, generation: number): number {
    return Number(get(this.db, 'SELECT COUNT(*) AS n FROM index_chunks WHERE unit_id = ? AND generation = ?', unitId, generation)!.n);
  }

  /**
   * Makes the staged generation the active index in ONE transaction: until this commits, searches keep using the previous
   * generation, and a failure leaves it untouched. Older generations are deleted in the same transaction.
   */
  commitStaging(unitId: string, generation: number, f: { identity: string; dimension: number; fingerprint: string; chunkCount: number; limitation: ExtractionLimitation | null; limitationCount: number | null }): void {
    transaction(this.db, () => {
      const u = this.unitById(unitId);
      if (!u || u.stagingGeneration !== generation) throw new AppError('CONFLICT', 'This indexing job was replaced; its results are discarded.', { kind: 'staging_gone' });
      if (this.stagedCount(unitId, generation) !== f.chunkCount) throw new AppError('STORAGE', 'The staged index is incomplete; it was not activated.', { kind: 'staging_incomplete' });
      run(this.db, 'DELETE FROM index_chunks WHERE unit_id = ? AND generation <> ?', unitId, generation);
      const ts = now();
      run(this.db,
        `UPDATE index_units SET active_generation = ?, staging_generation = NULL, staging_fingerprint = NULL, staging_identity = NULL,
           embedding_identity = ?, dimension = ?, fingerprint = ?, chunk_count = ?, limitation = ?, limitation_count = ?, state = 'ready',
           progress_done = ?, progress_total = ?, error_code = NULL, error_message = NULL, indexed_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
        generation, f.identity, f.dimension, f.fingerprint, f.chunkCount, f.limitation, f.limitationCount, f.chunkCount, f.chunkCount, ts, ts, unitId);
    });
  }

  /** Drops unfinished work of a unit (a rebuild was requested, or the embedding model changed). The active index stays. */
  discardStaging(unitId: string): void {
    transaction(this.db, () => {
      const u = this.unitById(unitId);
      if (!u || u.stagingGeneration === null) return;
      run(this.db, 'DELETE FROM index_chunks WHERE unit_id = ? AND generation = ?', unitId, u.stagingGeneration);
      run(this.db, 'UPDATE index_units SET staging_generation = NULL, staging_fingerprint = NULL, staging_identity = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?', now(), unitId);
    });
  }

  /** Removes a source part's index completely (chunks and row). */
  deleteUnit(ref: IndexSourceRef): boolean {
    return transaction(this.db, () => {
      const u = this.unit(ref);
      if (!u) return false;
      run(this.db, 'DELETE FROM index_chunks WHERE unit_id = ?', u.id);
      run(this.db, 'DELETE FROM index_units WHERE id = ?', u.id);
      return true;
    });
  }

  /** Chunks of the generation that searches use, with their vectors. */
  activeChunks(unitId: string): ChunkRow[] {
    const u = this.unitById(unitId);
    if (!u || u.activeGeneration === null) return [];
    return all(this.db, 'SELECT * FROM index_chunks WHERE unit_id = ? AND generation = ? ORDER BY ordinal', unitId, u.activeGeneration).map(rowToChunk).filter((c): c is ChunkRow => c !== null);
  }

  chunk(id: string): ChunkRow | null {
    if (!isUuid(id)) return null;
    const r = get(this.db, 'SELECT * FROM index_chunks WHERE id = ?', id);
    return r ? rowToChunk(r) : null;
  }

  /** A chunk that belongs to the ACTIVE generation of its unit (a staged chunk is never citable). */
  activeChunk(id: string): { chunk: ChunkRow; unit: IndexUnitRow } | null {
    const c = this.chunk(id);
    if (!c) return null;
    const unit = this.unitById(c.unitId);
    return unit && unit.activeGeneration === c.generation ? { chunk: c, unit } : null;
  }

  /** At startup: a job that was running when the app stopped is marked failed ("interrupted"); its staged work is kept and can be resumed. */
  recoverInterrupted(): number {
    return run(this.db,
      `UPDATE index_units SET state = 'failed', error_code = 'CANCELLED', error_message = 'Nocturne stopped while this was being indexed. Start indexing again to continue where it stopped.',
         updated_at = ?, revision = revision + 1 WHERE state IN ('queued','extracting','embedding')`, now());
  }

  /** Removes indexes of sources that no assistant is approved for any more (revoked, forgotten or deleted approval). Returns how many were removed. */
  sweepUnapproved(): number {
    return transaction(this.db, () => {
      let n = 0;
      for (const u of this.listUnits()) {
        if (['queued', 'extracting', 'embedding'].includes(u.state)) continue;
        const g = get(this.db, 'SELECT 1 AS x FROM source_grants WHERE kind = ? AND target_id = ? AND allowed = 1 LIMIT 1', u.ref.kind, u.ref.targetId);
        if (!g) { this.deleteUnit(u.ref); n++; }
      }
      return n;
    });
  }

  // ---- what the sources are right now ---------------------------------------------------------------------------------------

  /** Title of the project or book, or null when it is gone or removed. */
  sourceTitle(ref: IndexSourceRef): string | null {
    const r = ref.kind === 'project'
      ? get(this.db, 'SELECT title FROM projects WHERE id = ? AND deleted_at IS NULL', ref.targetId)
      : get(this.db, "SELECT title FROM library_items WHERE id = ? AND kind = 'imported' AND deleted_at IS NULL", ref.targetId);
    return r ? (r.title as string) : null;
  }

  /**
   * A digest of the source as it is now (document ids and revisions; lore ids and revisions; or the stored original's id, revision
   * and content hash). null when the source is missing (project removed, book removed, stored file gone).
   */
  fingerprint(ref: IndexSourceRef): string | null {
    if (this.sourceTitle(ref) === null) return null;
    if (ref.kind === 'libraryItem') {
      const r = get(this.db,
        `SELECT s.id AS sid, s.source_revision AS rev, s.content_hash AS hash, s.managed_path AS path FROM library_items li
         JOIN source_files s ON s.id = li.source_id WHERE li.id = ? AND s.deleted_at IS NULL`, ref.targetId);
      if (!r || !existsSync(this.files.resolve(r.path as string))) return null;
      return sha(`book|${r.sid as string}|${Number(r.rev)}|${r.hash as string}`);
    }
    const table = ref.part === 'manuscript' ? 'documents' : ref.part === 'lore' ? 'lore_entries' : 'brainstorm_notes';
    const rows = all(this.db, `SELECT id, revision FROM ${table} WHERE project_id = ? AND deleted_at IS NULL ORDER BY id`, ref.targetId);
    return sha(`${ref.part}|${rows.map((x) => `${x.id as string}:${Number(x.revision)}`).join(';')}`);
  }

  /** Whether the thing a chunk was made from still has the revision the chunk came from. */
  refState(ref: ChunkRef): { state: RefState; revision: number | null } {
    let r: Row | undefined;
    switch (ref.kind) {
      case 'document': r = get(this.db, 'SELECT d.revision AS rev FROM documents d JOIN projects p ON p.id = d.project_id WHERE d.id = ? AND d.deleted_at IS NULL AND p.deleted_at IS NULL', ref.id); break;
      case 'lore': r = get(this.db, 'SELECT e.revision AS rev FROM lore_entries e JOIN projects p ON p.id = e.project_id WHERE e.id = ? AND e.deleted_at IS NULL AND p.deleted_at IS NULL', ref.id); break;
      case 'note': r = get(this.db, 'SELECT e.revision AS rev FROM brainstorm_notes e JOIN projects p ON p.id = e.project_id WHERE e.id = ? AND e.deleted_at IS NULL AND p.deleted_at IS NULL', ref.id); break;
      case 'source': {
        const s = get(this.db,
          `SELECT s.source_revision AS rev, s.managed_path AS path FROM source_files s JOIN library_items li ON li.source_id = s.id
           WHERE s.id = ? AND s.deleted_at IS NULL AND li.deleted_at IS NULL`, ref.id);
        r = s && existsSync(this.files.resolve(s.path as string)) ? s : undefined;
        break;
      }
    }
    if (!r) return { state: 'missing', revision: null };
    const revision = Number(r.rev);
    return { state: revision === ref.revision ? 'ok' : 'stale', revision };
  }

  /** The text a citation's quote must still appear in, for written work (null for books, or when the record is gone). */
  currentText(ref: ChunkRef): string | null {
    if (ref.kind === 'note') {
      if (!get(this.db, 'SELECT id FROM brainstorm_notes WHERE id=? AND deleted_at IS NULL', ref.id)) return null;
      return new NoteRepository(this.db).searchText(ref.id);
    }
    const r = ref.kind === 'document' ? get(this.db, 'SELECT derived_text AS t FROM documents WHERE id = ? AND deleted_at IS NULL', ref.id)
      : ref.kind === 'lore' ? get(this.db, 'SELECT body AS t, title FROM lore_entries WHERE id = ? AND deleted_at IS NULL', ref.id) : undefined;
    return r ? (r.t as string) : null;
  }

  /** The Library item that holds a stored source file, for opening a citation in the reader. */
  itemOfSource(sourceId: string): { itemId: string; title: string } | null {
    const r = get(this.db, 'SELECT id, title FROM library_items WHERE source_id = ? AND deleted_at IS NULL', sourceId);
    return r ? { itemId: r.id as string, title: r.title as string } : null;
  }
}
