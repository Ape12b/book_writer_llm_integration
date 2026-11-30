import { randomUUID } from 'node:crypto';
import { relative, sep } from 'node:path';
import {
  AppError, type EditorDoc, type LoreType, type StagingApplyResult,
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { DocumentRepository, insertDocument } from './documents';
import type { LoreRepository, NoteRepository } from './lore';
import type { ManagedFiles } from './managed-files';
import type { ProjectRepository } from './projects';

export type StagingRunState = 'building' | 'ready' | 'applying' | 'applied' | 'failed' | 'discarded';

export interface StagingRun {
  id: string;
  state: StagingRunState;
  inputMode: 'folder' | 'file';
  inputName: string;
  projectId: string | null;
  pendingPaths: string[];
  message: string;
  createdAt: string;
  updatedAt: string;
}

/** A source file kept as a managed original. It becomes a `source_files` row with no Library item. */
export interface StagedSource {
  sourceId: string;
  contentHash: string;
  originalName: string;
  /** Root-relative managed path of the preserved copy (it already exists when `applyStaging` runs). */
  managedPath: string;
  mediaType: string;
  byteSize: number;
  modifiedAt: string | null;
  /** Path below the folder the user chose. */
  relativePath: string;
}

interface RecordBase {
  /** Names the record inside this apply, so a scene can name its chapter. */
  ref: string;
  title: string;
  /** Index into `sources`; null for a chapter made from a folder (no file). */
  source: number | null;
  /** The path below the chosen folder the record came from (the folder's, when there is no file). */
  sourcePath: string;
  sectionIndex: number | null;
  ruleId: string;
}
export type StagedRecord =
  | (RecordBase & { kind: 'chapter'; editorJson: EditorDoc })
  | (RecordBase & { kind: 'scene'; editorJson: EditorDoc; parentRef: string | null; existingParentId: string | null })
  | (RecordBase & { kind: 'lore'; loreType: LoreType; body: string })
  | (RecordBase & { kind: 'note'; body: string });

export interface ApplyStagingInput {
  runId: string;
  /** The project to add to, or null together with `newProject`. */
  projectId: string | null;
  newProject?: { title: string; synopsis?: string };
  sources: StagedSource[];
  /** In creation order: a chapter before its scenes. Outline order follows this order. */
  records: StagedRecord[];
  skipped: number;
  reattached: number;
  /** Test seam: called inside the transaction after each record is written. Throwing simulates a failure at that point. */
  onRecord?: (written: number) => void;
}

export interface ProvenanceView {
  id: string;
  runId: string;
  projectId: string;
  recordKind: 'document' | 'lore' | 'note';
  recordId: string;
  sourceFileId: string | null;
  sourcePath: string;
  sourceHash: string | null;
  sectionIndex: number | null;
  ruleId: string;
  importedAt: string;
}

const toRun = (r: Row): StagingRun => ({
  id: r.id as string, state: r.state as StagingRunState, inputMode: r.input_mode as 'folder' | 'file', inputName: r.input_name as string,
  projectId: (r.project_id as string | null) ?? null, pendingPaths: JSON.parse(r.pending_paths_json as string) as string[], message: r.message as string,
  createdAt: r.created_at as string, updatedAt: r.updated_at as string
});

const toProvenance = (r: Row): ProvenanceView => ({
  id: r.id as string, runId: r.run_id as string, projectId: r.project_id as string, recordKind: r.record_kind as ProvenanceView['recordKind'],
  recordId: r.record_id as string, sourceFileId: (r.source_file_id as string | null) ?? null, sourcePath: r.source_path as string, sourceHash: (r.source_hash as string | null) ?? null,
  sectionIndex: r.section_index === null ? null : Number(r.section_index), ruleId: r.rule_id as string, importedAt: r.imported_at as string
});

/**
 * Staging runs and import provenance (NF-07). `apply` writes everything a plan creates in ONE transaction: the project (when new),
 * the chapters, scenes, lore entries and notes, one `source_files` row per kept original, and one provenance row per record. If
 * anything fails the transaction rolls back and nothing of it exists; the caller removes the managed files it wrote beforehand.
 */
export class StagingRepository {
  constructor(
    private readonly db: Db,
    private readonly projects: ProjectRepository,
    private readonly documents: DocumentRepository,
    private readonly lore: LoreRepository,
    private readonly notes: NoteRepository,
    private readonly files: ManagedFiles
  ) {}

  // ---- runs ------------------------------------------------------------------------------------------------------------------

  createRun(id: string, inputMode: 'folder' | 'file', inputName: string, projectId: string | null): void {
    const ts = now();
    run(this.db, `INSERT INTO staging_runs (id,state,input_mode,input_name,project_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
      id, 'building', inputMode, inputName.slice(0, 300), projectId, ts, ts);
  }

  getRun(id: string): StagingRun | null {
    const r = get(this.db, 'SELECT * FROM staging_runs WHERE id = ?', id);
    return r ? toRun(r) : null;
  }

  listRuns(): StagingRun[] {
    return all(this.db, 'SELECT * FROM staging_runs ORDER BY created_at').map(toRun);
  }

  setState(id: string, state: StagingRunState, patch: { message?: string; pendingPaths?: string[] } = {}): void {
    run(this.db, `UPDATE staging_runs SET state = ?, message = COALESCE(?, message), pending_paths_json = COALESCE(?, pending_paths_json), updated_at = ? WHERE id = ?`,
      state, patch.message ?? null, patch.pendingPaths ? JSON.stringify(patch.pendingPaths) : null, now(), id);
  }

  /** A run that did not apply changed nothing, so its row is not kept. An applied run is never forgotten (provenance points to it). */
  forget(id: string): void {
    run(this.db, "DELETE FROM staging_runs WHERE id = ? AND state <> 'applied'", id);
  }

  /**
   * The cleanup record of a run (journal-first): every temporary copy and managed original the apply is about to create is listed in
   * `pending_paths_json` BEFORE the file exists. The run is 'applying' while the work is live. If the apply rolls back and a file
   * cannot be removed, `settleCleanup` keeps the row as 'failed' with only the paths still on disk; the row is forgotten only when
   * nothing is left. `recover` and `retryPendingCleanup` read the same record.
   */
  journalPaths(id: string, paths: readonly string[]): void {
    this.setState(id, 'applying', { pendingPaths: [...new Set(paths)] });
  }
  /**
   * Removes the journaled files of a run that did not apply. Each path is handled alone: a failed deletion keeps that path in the
   * record and never stops the others. A path is never deleted when a committed row owns it (a source file of the Library or of an
   * earlier import, or an import job that is still running), or when it is not inside `originals/` of the data folder (a tampered
   * record). The run is forgotten only when no path remains. Never throws for a file problem.
   */
  cleanupRun(id: string, paths: readonly string[]): { removed: number; preserved: number; refused: number; remaining: string[] } {
    const out = { removed: 0, preserved: 0, refused: 0, remaining: [] as string[] };
    for (const p of new Set(paths)) {
      const rel = this.managedOriginalsPath(p);
      if (rel === null) { out.refused++; continue; } // not ours to delete; dropped from the record (retrying can never make it safe)
      try {
        if (this.ownedByCommittedRow(rel)) { out.preserved++; continue; }
        if (!this.files.exists(rel)) continue; // already gone
        this.files.deleteFile(rel);
        if (this.files.exists(rel)) out.remaining.push(rel);
        else out.removed++;
      } catch {
        out.remaining.push(rel); // locked or unreadable now: keep it recorded and retry later
      }
    }
    try {
      this.settleCleanup(id, out.remaining);
    } catch {
      // The record could not be updated. It still lists a superset of the files, so the next start retries them.
    }
    return out;
  }
  private settleCleanup(id: string, remaining: readonly string[]): void {
    if (remaining.length === 0) { this.forget(id); return; }
    this.setState(id, 'failed', { pendingPaths: [...remaining], message: 'cleanup pending' });
  }
  /** The normalized root-relative path when `p` names a file strictly inside `originals/`, else null. */
  private managedOriginalsPath(p: unknown): string | null {
    if (typeof p !== 'string') return null;
    try {
      const full = this.files.resolve(p);
      const segments = relative(this.files.root, full).split(sep);
      if (segments.length < 2 || segments[0] !== 'originals') return null;
      return segments.join('/');
    } catch {
      return null;
    }
  }
  private ownedByCommittedRow(rel: string): boolean {
    return !!get(this.db, 'SELECT 1 AS x FROM source_files WHERE managed_path = ?', rel)
      || !!get(this.db, "SELECT 1 AS x FROM import_jobs WHERE managed_path = ? AND state NOT IN ('failed','cancelled')", rel);
  }
  /** Retries every cleanup record (see `cleanupRun`). Safe to call at any time when no apply is running. */
  retryPendingCleanup(): { runs: number; filesRemoved: number; filesPending: number } {
    let runs = 0;
    let filesRemoved = 0;
    let filesPending = 0;
    for (const r of this.listRuns()) {
      if (r.state !== 'applying' && !(r.state === 'failed' && r.pendingPaths.length > 0)) continue;
      runs++;
      const c = this.cleanupRun(r.id, r.pendingPaths);
      filesRemoved += c.removed;
      filesPending += c.remaining.length;
    }
    return { runs, filesRemoved, filesPending };
  }
  /**
   * Called once at startup. Plans are held in memory only, so every 'building' or 'ready' run is from a previous session and is
   * dropped. An 'applying' run means the app stopped between journaling the files and the transaction, and a 'failed' run with
   * pending paths is a rollback whose cleanup did not finish: both are retried through `cleanupRun` (files no committed row owns
   * are removed; the rest stay recorded). One file that still cannot be deleted never aborts startup.
   */
  recover(): { discarded: number; interrupted: number; filesRemoved: number; filesPending: number } {
    let discarded = 0;
    let interrupted = 0;
    let filesRemoved = 0;
    let filesPending = 0;
    for (const r of this.listRuns()) {
      try {
        if (r.state === 'applying' || (r.state === 'failed' && r.pendingPaths.length > 0)) {
          interrupted++;
          const c = this.cleanupRun(r.id, r.pendingPaths);
          filesRemoved += c.removed;
          filesPending += c.remaining.length;
        } else if (r.state !== 'applied') {
          discarded++;
          this.forget(r.id);
        }
      } catch {
        // A database problem with one record must not stop startup; the record stays for the next start.
      }
    }
    return { discarded, interrupted, filesRemoved, filesPending };
  }  // ---- provenance -------------------------------------------------------------------------------------------------------------

  provenanceFor(kind: ProvenanceView['recordKind'], recordId: string): ProvenanceView | null {
    const r = get(this.db, 'SELECT * FROM import_provenance WHERE record_kind = ? AND record_id = ?', kind, recordId);
    return r ? toProvenance(r) : null;
  }

  provenanceOfProject(projectId: string): ProvenanceView[] {
    return all(this.db, 'SELECT * FROM import_provenance WHERE project_id = ? ORDER BY imported_at, source_path, section_index', projectId).map(toProvenance);
  }

  // ---- apply ------------------------------------------------------------------------------------------------------------------

  apply(input: ApplyStagingInput): StagingApplyResult {
    if (input.records.length === 0) throw new AppError('VALIDATION', 'There is nothing to import.');
    return transaction(this.db, () => {
      const importedAt = now();
      let projectId = input.projectId;
      let firstDocumentId: string | null = null;
      let spareFirstDocument: string | null = null;
      let createdProject = false;
      if (projectId === null) {
        if (!input.newProject) throw new AppError('VALIDATION', 'Give the new project a title.');
        const created = this.projects.create({
          title: input.newProject.title,
          synopsis: input.newProject.synopsis ?? `Created by importing “${input.sources[0]?.relativePath.split('/')[0] ?? 'files'}” on ${importedAt.slice(0, 10)}. The original files are kept; each record remembers which file it came from.`
        });
        projectId = created.project.id;
        spareFirstDocument = created.firstDocumentId;
        createdProject = true;
      } else {
        this.projects.get(projectId); // NOT_FOUND when the project was removed meanwhile
      }
      run(this.db, 'UPDATE staging_runs SET project_id = ?, updated_at = ? WHERE id = ?', projectId, importedAt, input.runId);

      for (const s of input.sources) {
        run(this.db,
          `INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,original_modified_at,metadata_json,created_at,updated_at,revision)
           VALUES (?,?,?,?,?,?,?,?,?,?,1)`,
          s.sourceId, s.contentHash, s.originalName, s.managedPath, s.mediaType, s.byteSize, s.modifiedAt,
          JSON.stringify({ notices: [`Kept by import staging from "${s.relativePath}".`] }), importedAt, importedAt);
      }

      const created = new Map<string, string>();
      const count = { chapters: 0, scenes: 0, lore: 0, notes: 0 };
      let written = 0;
      for (const r of input.records) {
        const source = r.source === null ? null : input.sources[r.source];
        if (source === undefined) throw new AppError('VALIDATION', 'A record names a source file that was not kept.');
        let recordId: string;
        let recordKind: ProvenanceView['recordKind'] = 'document';
        const title = r.title.trim();
        if (r.kind === 'chapter') {
          if (spareFirstDocument !== null) {
            // The new project starts with one empty chapter; the first imported chapter takes its place (as "create editable project" does).
            const d = this.documents.save({ id: spareFirstDocument, expectedRevision: 1, title, editorJson: r.editorJson, cause: 'import' });
            recordId = d.id;
            spareFirstDocument = null;
          } else {
            recordId = insertDocument(this.db, { projectId, kind: 'chapter', parentId: null, title, editorJson: r.editorJson, cause: 'import' }).id;
          }
          firstDocumentId ??= recordId;
          count.chapters++;
        } else if (r.kind === 'scene') {
          const parent = r.existingParentId ?? (r.parentRef !== null ? created.get(r.parentRef) : undefined);
          if (!parent) throw new AppError('VALIDATION', `The scene "${title}" has no chapter to go into.`);
          recordId = insertDocument(this.db, { projectId, kind: 'scene', parentId: parent, title, editorJson: r.editorJson, cause: 'import' }).id;
          count.scenes++;
        } else if (r.kind === 'lore') {
          recordKind = 'lore';
          recordId = this.lore.create({ projectId, type: r.loreType, title, body: r.body }).id;
          count.lore++;
        } else {
          recordKind = 'note';
          recordId = this.notes.create({ projectId, title, body: r.body }).id;
          count.notes++;
        }
        created.set(r.ref, recordId);
        run(this.db,
          `INSERT INTO import_provenance (id,run_id,project_id,record_kind,record_id,source_file_id,source_path,source_hash,section_index,rule_id,imported_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          randomUUID(), input.runId, projectId, recordKind, recordId, source?.sourceId ?? null, r.sourcePath, source?.contentHash ?? null, r.sectionIndex, r.ruleId, importedAt);
        input.onRecord?.(++written);
      }
      if (createdProject && firstDocumentId === null) firstDocumentId = spareFirstDocument;
      run(this.db, `UPDATE staging_runs SET state = 'applied', pending_paths_json = '[]', message = '', updated_at = ? WHERE id = ?`, now(), input.runId);
      return {
        planId: input.runId, projectId, createdProject, created: count, skipped: input.skipped, reattached: input.reattached,
        originals: input.sources.length, firstDocumentId
      };
    });
  }
}
