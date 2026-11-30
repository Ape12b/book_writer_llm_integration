import {
  AppError, matchesQuery, normalizeList, REMOVAL_MODES,
  type AuthoredPreview, type DuplicateRef, type LibraryEntry, type LibraryItem, type LibraryQuery, type PreviewSection,
  type ProjectOrigin, type ProjectStatus, type RemovalMode, type RemovedEntry, type SourceInfo, type SourceMetadata
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { type DocumentRepository } from './documents';
import { type ManagedFiles } from './managed-files';
import { type ProjectRepository } from './projects';

export function rowToLibraryItem(r: Row): LibraryItem {
  return {
    id: r.id as string,
    kind: r.kind as LibraryItem['kind'],
    title: r.title as string,
    author: r.author as string,
    format: r.format as string,
    sourceId: (r.source_id as string | null) ?? null,
    projectId: (r.project_id as string | null) ?? null,
    tags: JSON.parse(r.tags_json as string) as string[],
    coverRef: (r.cover_ref as string | null) ?? null,
    readingStatus: r.reading_status as LibraryItem['readingStatus'],
    lastOpenedAt: (r.last_opened_at as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision),
    deletedAt: (r.deleted_at as string | null) ?? null,
    removedKind: (r.removed_kind as RemovalMode | null) ?? null
  };
}

function parseMetadata(json: unknown): SourceMetadata {
  try {
    const v = JSON.parse(String(json)) as Partial<SourceMetadata> | null;
    const m: SourceMetadata = { notices: Array.isArray(v?.notices) ? v.notices.filter((x): x is string => typeof x === 'string') : [] };
    for (const k of ['language', 'publisher', 'identifier', 'version'] as const) if (typeof v?.[k] === 'string') m[k] = v[k];
    if (v?.layout === 'fixed' || v?.layout === 'reflowable') m.layout = v.layout;
    return m;
  } catch {
    return { notices: [] };
  }
}

function rowToSource(r: Row): SourceInfo | null {
  if (!r.s_id) return null;
  return {
    id: r.s_id as string,
    originalName: r.s_name as string,
    mediaType: r.s_media as string,
    byteSize: Number(r.s_size),
    contentHash: r.s_hash as string,
    originalModifiedAt: (r.s_mtime as string | null) ?? null,
    importedAt: r.s_created as string,
    metadata: parseMetadata(r.s_meta)
  };
}

const cleanTitle = (title: unknown): string => {
  if (typeof title !== 'string') throw new AppError('VALIDATION', 'A title is required');
  const t = title.trim();
  if (t.length < 1 || t.length > 300) throw new AppError('VALIDATION', 'Title must be 1 to 300 characters');
  return t;
};

const byTitle = (a: { title: string }, b: { title: string }): number =>
  a.title.toLocaleLowerCase().localeCompare(b.title.toLocaleLowerCase()) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);

export interface NewImportedItem {
  itemId: string;
  sourceId: string;
  title: string;
  author: string;
  format: string;
  contentHash: string;
  originalName: string;
  managedPath: string;
  mediaType: string;
  byteSize: number;
  originalModifiedAt: string | null;
  metadata: SourceMetadata;
}

const ENTRY_SQL = `
  SELECT li.*, p.status AS p_status, p.origin AS p_origin, p.revision AS p_revision,
         (SELECT COALESCE(SUM(d.word_count), 0) FROM documents d WHERE d.project_id = li.project_id AND d.deleted_at IS NULL) AS words,
         s.id AS s_id, s.original_name AS s_name, s.media_type AS s_media, s.byte_size AS s_size, s.content_hash AS s_hash,
         s.original_modified_at AS s_mtime, s.created_at AS s_created, s.metadata_json AS s_meta
  FROM library_items li
  LEFT JOIN projects p ON p.id = li.project_id
  LEFT JOIN source_files s ON s.id = li.source_id`;

/**
 * Library rows. An authored entry never holds manuscript text: it points at a project, and every
 * fact shown for it (title, word count, preview) is read from the project's own documents.
 * An imported entry points at a source file: the preserved original in managed storage.
 */
export class LibraryRepository {
  constructor(
    private readonly db: Db,
    private readonly projects: ProjectRepository,
    private readonly documents: DocumentRepository,
    private readonly files?: ManagedFiles
  ) {}

  private entry(r: Row, collectionIds: string[]): LibraryEntry {
    return {
      ...rowToLibraryItem(r),
      projectStatus: (r.p_status as ProjectStatus | null) ?? null,
      projectOrigin: (r.p_origin as ProjectOrigin | null) ?? null,
      projectRevision: r.p_revision === null || r.p_revision === undefined ? null : Number(r.p_revision),
      wordCount: Number(r.words ?? 0),
      source: rowToSource(r),
      collectionIds
    };
  }

  private membership(): Map<string, string[]> {
    const m = new Map<string, string[]>();
    for (const r of all(this.db, 'SELECT library_item_id, collection_id FROM collection_items')) {
      const k = r.library_item_id as string;
      (m.get(k) ?? m.set(k, []).get(k)!).push(r.collection_id as string);
    }
    return m;
  }

  /** Live items (not removed). Search matches every query word in title, author or tags. */
  list(q: LibraryQuery = {}): LibraryEntry[] {
    const rows = all(this.db,
      `${ENTRY_SQL} WHERE li.deleted_at IS NULL AND (p.id IS NULL OR p.deleted_at IS NULL)`);
    const members = this.membership();
    const query = typeof q.query === 'string' ? q.query.slice(0, 200) : undefined;
    let out = rows.map((r) => this.entry(r, members.get(r.id as string) ?? []));
    if (q.kind) out = out.filter((e) => e.kind === q.kind);
    if (q.collectionId) out = out.filter((e) => e.collectionIds.includes(q.collectionId!));
    if (query) out = out.filter((e) => matchesQuery(query, e.title, e.author, e.tags.join('\n')));
    const sort = q.sort ?? 'updated';
    if (sort === 'title') out.sort(byTitle);
    else if (sort === 'lastOpened') {
      out.sort((a, b) => {
        if (a.lastOpenedAt && b.lastOpenedAt) return a.lastOpenedAt < b.lastOpenedAt ? 1 : a.lastOpenedAt > b.lastOpenedAt ? -1 : byTitle(a, b);
        if (a.lastOpenedAt) return -1;
        if (b.lastOpenedAt) return 1;
        return byTitle(a, b);
      });
    } else out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : byTitle(a, b)));
    return out;
  }

  get(id: string): LibraryItem {
    const r = get(this.db, 'SELECT * FROM library_items WHERE id = ? AND deleted_at IS NULL', id);
    if (!r) throw new AppError('NOT_FOUND', 'Library item not found');
    return rowToLibraryItem(r);
  }

  /** A live item with the same facts `list` returns. */
  getEntry(id: string): LibraryEntry {
    const r = get(this.db, `${ENTRY_SQL} WHERE li.id = ? AND li.deleted_at IS NULL AND (p.id IS NULL OR p.deleted_at IS NULL)`, id);
    if (!r) throw new AppError('NOT_FOUND', 'Library item not found');
    return this.entry(r, this.membership().get(id) ?? []);
  }

  /** Imported items may change title, author and tags; authored items only tags (title and author belong to the project). */
  update(id: string, expectedRevision: number, patch: { title?: string; author?: string; tags?: string[] }): LibraryEntry {
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) throw new AppError('CONFLICT', 'This item changed since it was opened', { currentRevision: cur.revision });
      if (cur.kind === 'authored' && (patch.title !== undefined || patch.author !== undefined)) {
        throw new AppError('VALIDATION', 'Rename a written work in the Writing Hall; its Library entry follows the project');
      }
      const title = patch.title === undefined ? cur.title : cleanTitle(patch.title);
      const author = patch.author === undefined ? cur.author : String(patch.author).trim().slice(0, 300);
      const tags = patch.tags === undefined ? cur.tags : normalizeList(patch.tags);
      run(this.db, 'UPDATE library_items SET title=?, author=?, tags_json=?, updated_at=?, revision=revision+1 WHERE id=?',
        title, author, JSON.stringify(tags), now(), id);
      return this.getEntry(id);
    });
  }

  /** Records that the user opened the item. Does not touch `updated_at`, so "recently changed" stays about changes. */
  markOpened(id: string): void {
    const n = run(this.db, 'UPDATE library_items SET last_opened_at=? WHERE id=? AND deleted_at IS NULL', now(), id);
    if (n !== 1) throw new AppError('NOT_FOUND', 'Library item not found');
  }

  /** Items (live or removed) that hold exactly these bytes. */
  findDuplicates(contentHash: string): DuplicateRef[] {
    return all(this.db,
      `SELECT li.id, li.title, li.deleted_at FROM library_items li JOIN source_files s ON s.id = li.source_id
       WHERE s.content_hash = ? AND li.kind = 'imported' ORDER BY li.deleted_at IS NOT NULL, li.created_at`, contentHash)
      .map((r) => ({ itemId: r.id as string, title: r.title as string, removed: r.deleted_at !== null }));
  }

  /** True when any catalog row (live or removed) owns this managed path. */
  ownsPath(managedPath: string): boolean {
    return !!get(this.db, 'SELECT 1 AS x FROM source_files WHERE managed_path = ?', managedPath);
  }

  /** Adds the source file and its Library item in one transaction (nests inside the importer's transaction). */
  createImported(input: NewImportedItem): LibraryItem {
    const title = cleanTitle(input.title);
    return transaction(this.db, () => {
      const ts = now();
      run(this.db,
        `INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,original_modified_at,metadata_json,created_at,updated_at,revision)
         VALUES (?,?,?,?,?,?,?,?,?,?,1)`,
        input.sourceId, input.contentHash, input.originalName, input.managedPath, input.mediaType, input.byteSize,
        input.originalModifiedAt, JSON.stringify(input.metadata), ts, ts);
      run(this.db,
        `INSERT INTO library_items (id,kind,title,author,format,source_id,created_at,updated_at,revision)
         VALUES (?, 'imported', ?, ?, ?, ?, ?, ?, 1)`,
        input.itemId, title, input.author.trim().slice(0, 300), input.format, input.sourceId, ts, ts);
      return rowToLibraryItem(get(this.db, 'SELECT * FROM library_items WHERE id = ?', input.itemId)!);
    });
  }

  // ---- removal (L12) --------------------------------------------------------------------------------------------------

  private needFiles(): ManagedFiles {
    if (!this.files) throw new AppError('STORAGE', 'File storage is not available');
    return this.files;
  }

  /**
   * Three different removals, never mixed up:
   *  - 'catalog': an imported item leaves the Library; its managed original stays where it is. Restorable.
   *  - 'original': also moves the managed original to trash/. Restorable until purged.
   *  - 'project': an authored work and its project (chapters, lore, notes) are hidden. Restorable.
   * Nothing is deleted irreversibly here; that needs `purge` with an explicit confirmation.
   */
  remove(id: string, mode: RemovalMode): RemovedEntry {
    if (!REMOVAL_MODES.includes(mode)) throw new AppError('VALIDATION', 'Choose how to remove this item');
    const cur = this.get(id);
    if (mode === 'project' ? cur.kind !== 'authored' : cur.kind !== 'imported') {
      throw new AppError('VALIDATION', mode === 'project'
        ? 'Only written works can be removed as a project'
        : 'Imported books are removed from the catalog or with their original; written works are removed as a project');
    }
    const ts = now();
    if (mode === 'project') {
      transaction(this.db, () => {
        run(this.db, 'UPDATE projects SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=? AND deleted_at IS NULL', ts, ts, cur.projectId);
        run(this.db, "UPDATE library_items SET deleted_at=?, removed_kind='project', updated_at=?, revision=revision+1 WHERE id=?", ts, ts, id);
      });
    } else if (mode === 'catalog') {
      run(this.db, "UPDATE library_items SET deleted_at=?, removed_kind='catalog', updated_at=?, revision=revision+1 WHERE id=?", ts, ts, id);
    } else {
      const files = this.needFiles();
      const src = get(this.db, 'SELECT id AS source_id, managed_path FROM source_files WHERE id = ?', cur.sourceId!)!;
      transaction(this.db, () => {
        run(this.db, "UPDATE library_items SET deleted_at=?, removed_kind='original', updated_at=?, revision=revision+1 WHERE id=?", ts, ts, id);
        run(this.db, 'UPDATE source_files SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?', ts, ts, cur.sourceId);
        if (files.exists(src.managed_path as string)) {
          try {
            files.moveToTrash(src.managed_path as string, cur.sourceId!);
          } catch (e) {
            throw e instanceof AppError ? e : new AppError('STORAGE', 'Could not move the original to the trash');
          }
        }
      });
    }
    return this.removedEntry(id);
  }

  private removedEntry(id: string): RemovedEntry {
    const r = get(this.db,
      `SELECT li.*, s.managed_path AS s_path, s.id AS s_id2 FROM library_items li LEFT JOIN source_files s ON s.id = li.source_id WHERE li.id = ?`, id);
    if (!r || !r.deleted_at) throw new AppError('NOT_FOUND', 'Removed item not found');
    return this.toRemoved(r);
  }

  private toRemoved(r: Row): RemovedEntry {
    let originalAvailable = false;
    if (r.kind === 'imported' && r.s_path && this.files) {
      const managed = r.s_path as string;
      const trash = `trash/${r.s_id2 as string}/${managed.slice(managed.lastIndexOf('/') + 1)}`;
      originalAvailable = this.files.exists(managed) || this.files.exists(trash);
    }
    return {
      id: r.id as string,
      kind: r.kind as 'imported' | 'authored',
      title: r.title as string,
      author: r.author as string,
      format: r.format as string,
      removedKind: (r.removed_kind as RemovalMode | null) ?? 'catalog',
      deletedAt: r.deleted_at as string,
      originalAvailable
    };
  }

  listRemoved(): RemovedEntry[] {
    return all(this.db,
      `SELECT li.*, s.managed_path AS s_path, s.id AS s_id2 FROM library_items li LEFT JOIN source_files s ON s.id = li.source_id
       WHERE li.deleted_at IS NOT NULL ORDER BY li.deleted_at DESC`).map((r) => this.toRemoved(r));
  }

  /** Brings a removed item back, with its collections, tags and (for originals) the preserved file. */
  restore(id: string): LibraryEntry {
    const r = get(this.db,
      `SELECT li.*, s.managed_path AS s_path, s.id AS s_id2 FROM library_items li LEFT JOIN source_files s ON s.id = li.source_id WHERE li.id = ?`, id);
    if (!r || !r.deleted_at) throw new AppError('NOT_FOUND', 'This item is not in the Removed list');
    const ts = now();
    const kind = (r.removed_kind as RemovalMode | null) ?? 'catalog';
    if (kind === 'project') {
      transaction(this.db, () => {
        run(this.db, 'UPDATE projects SET deleted_at=NULL, updated_at=?, revision=revision+1 WHERE id=?', ts, r.project_id as string);
        run(this.db, "UPDATE library_items SET deleted_at=NULL, removed_kind=NULL, updated_at=?, revision=revision+1 WHERE id=?", ts, id);
      });
    } else if (kind === 'catalog') {
      if (!this.files?.exists(r.s_path as string)) {
        throw new AppError('NOT_FOUND', 'The preserved original file is missing from Library storage, so this item cannot be restored', { kind: 'missing_file' });
      }
      run(this.db, "UPDATE library_items SET deleted_at=NULL, removed_kind=NULL, updated_at=?, revision=revision+1 WHERE id=?", ts, id);
    } else {
      const files = this.needFiles();
      const managed = r.s_path as string;
      const trash = `trash/${r.s_id2 as string}/${managed.slice(managed.lastIndexOf('/') + 1)}`;
      let target = managed;
      let moved = false;
      if (files.exists(trash)) {
        target = files.restoreFromTrash(trash, managed, r.s_id2 as string);
        moved = true;
      } else if (!files.exists(managed)) {
        throw new AppError('NOT_FOUND', 'The preserved original file is missing from Library storage, so this item cannot be restored', { kind: 'missing_file' });
      }
      try {
        transaction(this.db, () => {
          run(this.db, 'UPDATE source_files SET deleted_at=NULL, managed_path=?, updated_at=?, revision=revision+1 WHERE id=?', target, ts, r.s_id2 as string);
          run(this.db, "UPDATE library_items SET deleted_at=NULL, removed_kind=NULL, updated_at=?, revision=revision+1 WHERE id=?", ts, id);
        });
      } catch (e) {
        if (moved) {
          try { files.commit(target, trash); } catch { /* the file stays in the managed folder; the item stays in Removed */ }
        }
        throw e;
      }
    }
    return this.getEntry(id);
  }

  /**
   * Irreversible deletion of an imported item that is already in the Removed list: the managed original, the catalog
   * row and its collection memberships. Written projects are never purged by this method.
   */
  purge(id: string, confirm: boolean): void {
    if (confirm !== true) throw new AppError('VALIDATION', 'Permanent deletion needs explicit confirmation');
    const r = get(this.db,
      `SELECT li.*, s.managed_path AS s_path, s.id AS s_id2 FROM library_items li LEFT JOIN source_files s ON s.id = li.source_id WHERE li.id = ?`, id);
    if (!r || !r.deleted_at) throw new AppError('VALIDATION', 'Only items in the Removed list can be deleted permanently');
    if (r.kind !== 'imported') {
      throw new AppError('VALIDATION', 'Written projects cannot be deleted permanently yet; they stay restorable in the Removed list');
    }
    const files = this.needFiles();
    const managed = r.s_path as string;
    // Files first: if deleting a file fails nothing else changed, and a retry is safe because missing files are tolerated.
    try {
      files.deleteFile(managed);
      files.deleteFile(`trash/${r.s_id2 as string}/${managed.slice(managed.lastIndexOf('/') + 1)}`);
    } catch (e) {
      throw new AppError('STORAGE', 'Could not delete the stored file', { kind: 'storage_failure', cause: String(e) });
    }
    transaction(this.db, () => {
      run(this.db, 'DELETE FROM collection_items WHERE library_item_id = ?', id);
      run(this.db, 'DELETE FROM library_items WHERE id = ?', id);
      run(this.db, 'DELETE FROM source_files WHERE id = ?', r.s_id2 as string);
    });
  }

  /** The saved revision of an authored work in reading order. Unsaved editor text is deliberately absent. */
  authoredPreview(itemId: string): AuthoredPreview {
    const item = this.get(itemId);
    if (item.kind !== 'authored' || !item.projectId) {
      throw new AppError('UNSUPPORTED_FORMAT', 'This item is not an authored work');
    }
    const project = this.projects.get(item.projectId);
    // The same ordering function as the outline and the exports. Acts that hold no chapter have no text and are left out of the preview.
    const acts = new Map(all(this.db, 'SELECT id, title FROM acts WHERE project_id = ? AND deleted_at IS NULL', project.id).map((a) => [a.id as string, a.title as string]));
    const sorted = this.documents.inOrder(project.id);
    const actOf = new Map(sorted.filter((d) => d.kind === 'chapter').map((d) => [d.id, d.actId && acts.has(d.actId) ? d.actId : null]));
    const sections: PreviewSection[] = sorted.map((d) => {
      const actId = (d.kind === 'chapter' ? actOf.get(d.id) : actOf.get(d.parentId ?? '')) ?? null;
      return { documentId: d.id, kind: d.kind, actId, actTitle: actId ? acts.get(actId) ?? null : null, title: d.title, revision: d.revision, editorJson: d.editorJson };
    });
    return {
      item, project, sections,
      wordCount: sorted.reduce((n, d) => n + d.wordCount, 0),
      generatedAt: now()
    };
  }
}
