import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { AppError, isEditorDoc, isUuid, toSafeError, type DocumentRecord, type EditorDoc } from '@nocturne/domain';
import type { DocumentRepository } from './documents';
import { type ManagedFiles, sha256 } from './managed-files';

export interface RecoveryDraft {
  documentId: string;
  projectId: string | null;
  baseRevision: number;
  title: string;
  editorJson: EditorDoc;
  contentHash: string;
  savedAt: string;
}

/**
 * Durable draft journal kept as files, independent of the database, so edits survive a failed
 * database commit. One latest draft per document; each write is fsynced and atomically renamed.
 */
export class RecoveryJournal {
  constructor(private readonly files: ManagedFiles) {}

  private path(documentId: string): string {
    if (!isUuid(documentId)) throw new AppError('VALIDATION', 'Invalid document id');
    return `recovery/${documentId}.json`;
  }

  write(d: Omit<RecoveryDraft, 'contentHash' | 'savedAt'>): RecoveryDraft {
    const draft: RecoveryDraft = {
      ...d,
      contentHash: sha256(JSON.stringify(d.editorJson)),
      savedAt: new Date().toISOString()
    };
    this.files.writeAtomic(this.path(d.documentId), JSON.stringify(draft));
    return draft;
  }

  read(documentId: string): RecoveryDraft | null {
    const p = this.files.resolve(this.path(documentId));
    if (!existsSync(p)) return null;
    return this.parse(readFileSync(p, 'utf8'));
  }

  private parse(text: string): RecoveryDraft | null {
    try {
      const d = JSON.parse(text) as RecoveryDraft;
      if (!isUuid(d.documentId) || !isEditorDoc(d.editorJson) || !Number.isInteger(d.baseRevision)) return null;
      return d;
    } catch {
      return null; // corrupt draft is ignored rather than crashing startup
    }
  }

  list(): RecoveryDraft[] {
    const dir = this.files.resolve('recovery');
    if (!existsSync(dir)) return [];
    const out: RecoveryDraft[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const d = this.parse(readFileSync(this.files.resolve(`recovery/${name}`), 'utf8'));
      if (d) out.push(d);
    }
    return out;
  }

  /** Removes the draft only if it still matches what was committed; a newer draft is kept. */
  clearIfMatches(documentId: string, contentHash: string): void {
    const cur = this.read(documentId);
    if (cur && cur.contentHash === contentHash) rmSync(this.files.resolve(this.path(documentId)), { force: true });
  }

  discard(documentId: string): void {
    rmSync(this.files.resolve(this.path(documentId)), { force: true });
  }
}

export interface SaveRequest {
  id: string;
  expectedRevision: number;
  editorJson: EditorDoc;
  title?: string;
}

/**
 * Save protocol: durable draft first, then the database transaction, then clear the draft.
 * On failure the draft stays and the error says whether the edit is recoverable. "Saved" is only
 * returned after the transaction committed.
 */
export class DocumentService {
  constructor(
    private readonly documents: DocumentRepository,
    private readonly journal: RecoveryJournal
  ) {}

  save(req: SaveRequest): DocumentRecord {
    // Best effort: if the database is unreadable we still protect the edit in the journal.
    let current: DocumentRecord | null = null;
    try {
      current = this.documents.get(req.id);
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') throw err;
    }
    let draft: RecoveryDraft;
    try {
      draft = this.journal.write({
        documentId: req.id,
        projectId: current?.projectId ?? null,
        baseRevision: req.expectedRevision,
        title: req.title ?? current?.title ?? '',
        editorJson: req.editorJson
      });
    } catch (err) {
      const e = toSafeError(err);
      throw new AppError('STORAGE', 'Could not protect your edit; it is not saved', { ...e.details, recoverable: false });
    }
    let saved: DocumentRecord;
    try {
      saved = this.documents.save({ ...req, cause: 'autosave' });
    } catch (err) {
      if (err instanceof AppError) {
        throw new AppError(err.code, err.message, { ...err.details, recoverable: true });
      }
      throw new AppError('STORAGE', 'Save failed; your edit is kept in the recovery journal', { recoverable: true, cause: String(err) });
    }
    // The transaction has committed: from here on the save is a success no matter what.
    this.tryClear(req.id, draft.contentHash);
    return saved;
  }

  /** Cleanup is best effort. A leftover draft is identified later by reconcile(). */
  private tryClear(documentId: string, contentHash: string): void {
    try {
      this.journal.clearIfMatches(documentId, contentHash);
    } catch {
      this.cleanupFailures++;
    }
  }

  /** Number of post-commit draft cleanups that failed in this process (diagnostics). */
  cleanupFailures = 0;

  /**
   * Classifies each draft against the database. A draft whose exact content was already committed as a
   * later revision of its document is "committed" (leftover of a successful save) and is removed.
   * Drafts whose document is gone are "orphaned" and kept for the user. Everything else is "pending".
   */
  reconcile(): { cleared: string[]; pending: RecoveryDraft[]; orphaned: RecoveryDraft[] } {
    const cleared: string[] = [];
    const pending: RecoveryDraft[] = [];
    const orphaned: RecoveryDraft[] = [];
    for (const d of this.journal.list()) {
      let state: 'committed' | 'pending' | 'orphaned';
      try {
        this.documents.get(d.documentId);
        state = this.documents.hasCommittedContent(d.documentId, d.baseRevision, d.contentHash) ? 'committed' : 'pending';
      } catch (err) {
        state = err instanceof AppError && err.code === 'NOT_FOUND' ? 'orphaned' : 'pending';
      }
      if (state === 'committed') {
        try {
          this.journal.clearIfMatches(d.documentId, d.contentHash);
          cleared.push(d.documentId);
        } catch {
          pending.push(d); // could not remove it now; reconcile again later
        }
      } else if (state === 'orphaned') orphaned.push(d);
      else pending.push(d);
    }
    return { cleared, pending, orphaned };
  }
  /** Drafts that still need the user's attention (leftovers of committed saves are removed first). */
  pendingDrafts(): RecoveryDraft[] {
    const r = this.reconcile();
    return [...r.pending, ...r.orphaned];
  }

  /**
   * Keeps a draft's text as a new chapter in its project, for when the original document changed
   * or no longer exists. The draft is removed only after the new chapter has committed.
   */
  restoreAsCopy(documentId: string): DocumentRecord {
    const draft = this.journal.read(documentId);
    if (!draft) throw new AppError('NOT_FOUND', 'No recovery draft for this document');
    if (!draft.projectId) throw new AppError('NOT_FOUND', 'The project for this draft is unknown; export the text instead');
    const title = `Recovered: ${draft.title || 'Untitled'}`.slice(0, 300);
    const created = this.documents.create({
      projectId: draft.projectId, kind: 'chapter', parentId: null, title, editorJson: draft.editorJson
    });
    this.tryClear(documentId, draft.contentHash);
    return created;
  }

  /** Applies a recovery draft. A stale base revision raises CONFLICT and keeps the draft. */
  recover(documentId: string): DocumentRecord {
    const draft = this.journal.read(documentId);
    if (!draft) throw new AppError('NOT_FOUND', 'No recovery draft for this document');
    const saved = this.documents.save({
      id: documentId,
      expectedRevision: draft.baseRevision,
      editorJson: draft.editorJson,
      title: draft.title,
      cause: 'recovery'
    });
    this.tryClear(documentId, draft.contentHash);
    return saved;
  }
}