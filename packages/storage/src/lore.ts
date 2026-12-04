import { randomUUID } from 'node:crypto';
import {
  AppError, LORE_TYPE_LABELS, MAX_BODY, MAX_TITLE, bodyToParagraphs, brainstormSearchText, isLinkEndpointType, isLoreType, matchesQuery,
  normalizeList, orderEndpoints,
  type BrainstormNote, type EditorDoc, type LinkEndpointType, type LinkView, type LoreDraft, type LoreEntry, type LoreFilter,
  type LoreType, type NoteDraft, type NoteFilter, type PromotionRequest, type PromotionResult, type PromotionTargetKind,
  type PromotionView, type SceneNote
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import { insertDocument } from './documents';
import { NotePlacementRepository } from './note-placements';

const MAX_LIST = 2000;

function jsonList(s: unknown): string[] {
  try {
    const v = JSON.parse(String(s)) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') throw new AppError('VALIDATION', 'A title is required');
  const t = title.trim();
  if (t.length < 1 || t.length > MAX_TITLE) throw new AppError('VALIDATION', `Title must be 1 to ${MAX_TITLE} characters`);
  return t;
}
function cleanBody(body: unknown): string {
  if (typeof body !== 'string') throw new AppError('VALIDATION', 'Invalid text');
  if (body.length > MAX_BODY) throw new AppError('VALIDATION', 'Text is too long');
  return body;
}

export function rowToLore(r: Row): LoreEntry {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    entityId: (r.entity_id as string | null) ?? null,
    type: r.type as LoreType,
    customType: r.custom_type as string,
    title: r.title as string,
    aliases: jsonList(r.aliases_json),
    body: r.body as string,
    tags: jsonList(r.tags_json),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision),
    deletedAt: (r.deleted_at as string | null) ?? null
  };
}

export function rowToNote(r: Row): BrainstormNote {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    title: r.title as string,
    body: r.body as string,
    adaptation: (r.adaptation as string | null) ?? '',
    purpose:r.purpose==='reference'?'reference':'idea',
    tags: jsonList(r.tags_json),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision),
    deletedAt: (r.deleted_at as string | null) ?? null
  };
}

function assertProject(db: Db, projectId: string): void {
  if (!get(db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) throw new AppError('NOT_FOUND', 'Project not found');
}

const byTitle = (a: { title: string }, b: { title: string }): number =>
  a.title.toLocaleLowerCase().localeCompare(b.title.toLocaleLowerCase()) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);

export function loreTypeLabel(e: Pick<LoreEntry, 'type' | 'customType'>): string {
  return e.type === 'custom' ? e.customType || LORE_TYPE_LABELS.custom : LORE_TYPE_LABELS[e.type];
}

/** Normalizes and validates a lore draft. Used by create and update so both enforce the same rules. */
function cleanLore(input: Partial<LoreDraft>, base?: LoreEntry): LoreDraft {
  const type = input.type ?? base?.type;
  if (!isLoreType(type)) throw new AppError('VALIDATION', 'Choose a lore type');
  const customRaw = input.customType ?? base?.customType ?? '';
  return {
    type,
    customType: type === 'custom' ? String(customRaw).trim().slice(0, 60) : '',
    title: cleanTitle(input.title ?? base?.title),
    aliases: normalizeList(input.aliases ?? base?.aliases ?? []),
    body: cleanBody(input.body ?? base?.body ?? ''),
    tags: normalizeList(input.tags ?? base?.tags ?? [])
  };
}

export class LoreRepository {
  constructor(private readonly db: Db) {}

  /**
   * Called after a lore entry was created, edited, deleted or restored (inside the writing transaction, so a caller must only SCHEDULE work from it).
   * The mention index (NF-02) uses it to start the reindex; its correctness never depends on this call, because freshness is derived from the lore
   * table itself (see mention-index.ts).
   */
  onChange: ((projectId: string) => void) | undefined;
  private changed(projectId: string): void {
    try { this.onChange?.(projectId); } catch { /* a listener must never fail a lore save */ }
  }

  create(input: Partial<LoreDraft> & { projectId: string }): LoreEntry {
    const d = cleanLore(input);
    return transaction(this.db, () => {
      assertProject(this.db, input.projectId);
      const id = randomUUID();
      const ts = now();
      run(this.db,
        `INSERT INTO lore_entries (id,project_id,type,custom_type,title,aliases_json,body,tags_json,created_at,updated_at,revision)
         VALUES (?,?,?,?,?,?,?,?,?,?,1)`,
        id, input.projectId, d.type, d.customType, d.title, JSON.stringify(d.aliases), d.body, JSON.stringify(d.tags), ts, ts);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, input.projectId);
      this.changed(input.projectId);
      return this.get(id);
    });
  }

  get(id: string, opts: { includeDeleted?: boolean } = {}): LoreEntry {
    const r = get(this.db, `SELECT * FROM lore_entries WHERE id = ?${opts.includeDeleted ? '' : ' AND deleted_at IS NULL'}`, id);
    if (!r) throw new AppError('NOT_FOUND', 'Lore entry not found');
    return rowToLore(r);
  }

  /** Live entries of a project, optionally filtered by type, tag and a text query over title, aliases, body, tags and type. */
  list(projectId: string, filter: LoreFilter = {}): LoreEntry[] {
    const q = typeof filter.query === 'string' ? filter.query.slice(0, 200) : undefined;
    const tag = filter.tag?.toLocaleLowerCase();
    return all(this.db, 'SELECT * FROM lore_entries WHERE project_id = ? AND deleted_at IS NULL', projectId)
      .map(rowToLore)
      .filter((e) => (!filter.type || e.type === filter.type)
        && (!tag || e.tags.some((t) => t.toLocaleLowerCase() === tag))
        && matchesQuery(q, e.title, e.aliases.join('\n'), e.body, e.tags.join('\n'), loreTypeLabel(e)))
      .sort(byTitle)
      .slice(0, MAX_LIST);
  }

  listDeleted(projectId: string): LoreEntry[] {
    return all(this.db, 'SELECT * FROM lore_entries WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', projectId).map(rowToLore);
  }

  /** Expected-revision update. A stale revision raises CONFLICT and changes nothing. */
  update(id: string, expectedRevision: number, patch: Partial<LoreDraft>): LoreEntry {
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) {
        throw new AppError('CONFLICT', 'This lore entry changed since it was opened', { currentRevision: cur.revision });
      }
      const d = cleanLore(patch, cur);
      const ts = now();
      const changed = run(this.db,
        `UPDATE lore_entries SET type=?, custom_type=?, title=?, aliases_json=?, body=?, tags_json=?, updated_at=?, revision=revision+1
         WHERE id=? AND revision=? AND deleted_at IS NULL`,
        d.type, d.customType, d.title, JSON.stringify(d.aliases), d.body, JSON.stringify(d.tags), ts, id, cur.revision);
      if (changed !== 1) throw new AppError('CONFLICT', 'This lore entry changed during the save', { currentRevision: cur.revision });
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
      if (d.title !== cur.title || JSON.stringify(d.aliases) !== JSON.stringify(cur.aliases)) this.changed(cur.projectId);
      return this.get(id);
    });
  }

  /** Recoverable delete. Links and provenance that mention the entry are kept. */
  softDelete(id: string): void {
    transaction(this.db, () => {
      const cur = this.get(id);
      const ts = now();
      run(this.db, 'UPDATE lore_entries SET deleted_at=?, updated_at=? WHERE id=?', ts, ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
      this.changed(cur.projectId);
    });
  }

  restore(id: string): LoreEntry {
    return transaction(this.db, () => {
      const cur = this.get(id, { includeDeleted: true });
      if (!cur.deletedAt) throw new AppError('NOT_FOUND', 'Nothing to restore');
      const ts = now();
      run(this.db, 'UPDATE lore_entries SET deleted_at=NULL, updated_at=? WHERE id=?', ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
      this.changed(cur.projectId);
      return this.get(id);
    });
  }
}

function cleanNote(input: Partial<NoteDraft>, base?: BrainstormNote): NoteDraft {
  const purpose=input.purpose ?? base?.purpose ?? 'idea';
  if(purpose!=='idea'&&purpose!=='reference') throw new AppError('VALIDATION','Choose idea or reference');
  return {
    title: cleanTitle(input.title ?? base?.title),
    body: cleanBody(input.body ?? base?.body ?? ''),
    adaptation: cleanBody(input.adaptation ?? base?.adaptation ?? ''),
    purpose,
    tags: normalizeList(input.tags ?? base?.tags ?? [])
  };
}

export class NoteRepository {
  constructor(private readonly db: Db) {}

  /** Only user-authored fields and destination labels enter approved note retrieval; original reference material stays separate. */
  searchText(id:string):string {
    const note = this.get(id);
    const labels = new NotePlacementRepository(this.db).list(id).filter(p => p.state === 'ok').map(p => `${p.target.kind}: ${p.targetTitle}`);
    const references = new LinkRepository(this.db).list('note',id).filter(link => !link.otherDeleted)
      .map(link => `${link.otherKind}: ${link.otherTitle}${link.label ? ` (${link.label})` : ''}`);
    return brainstormSearchText(note,labels,references);
  }

  create(input: Partial<NoteDraft> & { projectId: string }): BrainstormNote {
    const d = cleanNote(input);
    return transaction(this.db, () => {
      assertProject(this.db, input.projectId);
      const id = randomUUID();
      const ts = now();
      run(this.db,
        `INSERT INTO brainstorm_notes (id,project_id,title,body,tags_json,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,1)`,
        id, input.projectId, d.title, d.body, JSON.stringify(d.tags), ts, ts);
      run(this.db, 'INSERT INTO note_details (note_id,adaptation) VALUES (?,?)',id,d.adaptation ?? '');
      run(this.db,'INSERT INTO note_purposes(note_id,purpose) VALUES (?,?)',id,d.purpose ?? 'idea');
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, input.projectId);
      return this.get(id);
    });
  }

  get(id: string, opts: { includeDeleted?: boolean } = {}): BrainstormNote {
    const r = get(this.db, `SELECT n.*,d.adaptation,p.purpose FROM brainstorm_notes n LEFT JOIN note_details d ON d.note_id=n.id LEFT JOIN note_purposes p ON p.note_id=n.id WHERE n.id = ?${opts.includeDeleted ? '' : ' AND n.deleted_at IS NULL'}`, id);
    if (!r) throw new AppError('NOT_FOUND', 'Note not found');
    return rowToNote(r);
  }

  /** Newest first. */
  list(projectId: string, filter: NoteFilter = {}): BrainstormNote[] {
    const q = typeof filter.query === 'string' ? filter.query.slice(0, 200) : undefined;
    const tag = filter.tag?.toLocaleLowerCase();
    return all(this.db, 'SELECT n.*,d.adaptation,p.purpose FROM brainstorm_notes n LEFT JOIN note_details d ON d.note_id=n.id LEFT JOIN note_purposes p ON p.note_id=n.id WHERE n.project_id = ? AND n.deleted_at IS NULL ORDER BY n.updated_at DESC,n.id', projectId)
      .map(rowToNote)
      .filter((n) => (!tag || n.tags.some((t) => t.toLocaleLowerCase() === tag)) && (!q || matchesQuery(q,n.title,this.searchText(n.id))))
      .slice(0, MAX_LIST);
  }

  listDeleted(projectId: string): BrainstormNote[] {
    return all(this.db, 'SELECT n.*,d.adaptation,p.purpose FROM brainstorm_notes n LEFT JOIN note_details d ON d.note_id=n.id LEFT JOIN note_purposes p ON p.note_id=n.id WHERE n.project_id = ? AND n.deleted_at IS NOT NULL ORDER BY n.deleted_at DESC', projectId).map(rowToNote);
  }

  update(id: string, expectedRevision: number, patch: Partial<NoteDraft>): BrainstormNote {
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) {
        throw new AppError('CONFLICT', 'This note changed since it was opened', { currentRevision: cur.revision });
      }
      const d = cleanNote(patch, cur);
      const ts = now();
      const changed = run(this.db,
        `UPDATE brainstorm_notes SET title=?, body=?, tags_json=?, updated_at=?, revision=revision+1 WHERE id=? AND revision=? AND deleted_at IS NULL`,
        d.title, d.body, JSON.stringify(d.tags), ts, id, cur.revision);
      if (changed !== 1) throw new AppError('CONFLICT', 'This note changed during the save', { currentRevision: cur.revision });
      run(this.db,'INSERT INTO note_details(note_id,adaptation) VALUES (?,?) ON CONFLICT(note_id) DO UPDATE SET adaptation=excluded.adaptation',id,d.adaptation ?? '');
      run(this.db,'INSERT INTO note_purposes(note_id,purpose) VALUES (?,?) ON CONFLICT(note_id) DO UPDATE SET purpose=excluded.purpose',id,d.purpose ?? 'idea');
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
      return this.get(id);
    });
  }

  softDelete(id: string): void {
    transaction(this.db, () => {
      const cur = this.get(id);
      const ts = now();
      run(this.db, 'UPDATE brainstorm_notes SET deleted_at=?, updated_at=? WHERE id=?', ts, ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
    });
  }

  restore(id: string): BrainstormNote {
    return transaction(this.db, () => {
      const cur = this.get(id, { includeDeleted: true });
      if (!cur.deletedAt) throw new AppError('NOT_FOUND', 'Nothing to restore');
      const ts = now();
      run(this.db, 'UPDATE brainstorm_notes SET deleted_at=NULL, updated_at=? WHERE id=?', ts, id);
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, cur.projectId);
      return this.get(id);
    });
  }
}

/** One free-text note per scene or chapter (the manuscript inspector's "Scene notes"). */
export class SceneNoteRepository {
  constructor(private readonly db: Db) {}

  get(documentId: string): SceneNote {
    const d = get(this.db, 'SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
    if (!d) throw new AppError('NOT_FOUND', 'Document not found');
    const r = get(this.db, 'SELECT * FROM scene_notes WHERE document_id = ?', documentId);
    return r
      ? { documentId, body: r.body as string, revision: Number(r.revision), updatedAt: r.updated_at as string }
      : { documentId, body: '', revision: 0, updatedAt: null };
  }

  /** `expectedRevision` is 0 when no note exists yet. A stale revision raises CONFLICT and changes nothing. */
  save(documentId: string, expectedRevision: number, body: string): SceneNote {
    const text = cleanBody(body);
    return transaction(this.db, () => {
      const doc = get(this.db, 'SELECT project_id FROM documents WHERE id = ? AND deleted_at IS NULL', documentId);
      if (!doc) throw new AppError('NOT_FOUND', 'Document not found');
      const cur = get(this.db, 'SELECT revision FROM scene_notes WHERE document_id = ?', documentId);
      const curRev = cur ? Number(cur.revision) : 0;
      if (curRev !== expectedRevision) throw new AppError('CONFLICT', 'This note changed since it was opened', { currentRevision: curRev });
      const ts = now();
      if (!cur) {
        run(this.db, 'INSERT INTO scene_notes (document_id,project_id,body,created_at,updated_at,revision) VALUES (?,?,?,?,?,1)',
          documentId, doc.project_id as string, text, ts, ts);
      } else {
        run(this.db, 'UPDATE scene_notes SET body=?, updated_at=?, revision=revision+1 WHERE document_id=? AND revision=?', text, ts, documentId, curRev);
      }
      run(this.db, 'UPDATE projects SET updated_at=? WHERE id=?', ts, doc.project_id as string);
      return this.get(documentId);
    });
  }
}

interface Endpoint { type: LinkEndpointType; id: string }
interface EndpointInfo { projectId: string; title: string; kind: string; deleted: boolean }

function describeEndpoint(db: Db, e: Endpoint): EndpointInfo | undefined {
  if (e.type === 'document') {
    const r = get(db, 'SELECT project_id,title,kind,deleted_at FROM documents WHERE id = ?', e.id);
    return r && { projectId: r.project_id as string, title: r.title as string, kind: r.kind === 'chapter' ? 'Chapter' : 'Scene', deleted: r.deleted_at !== null };
  }
  if (e.type === 'lore') {
    const r = get(db, 'SELECT project_id,title,type,custom_type,deleted_at FROM lore_entries WHERE id = ?', e.id);
    return r && {
      projectId: r.project_id as string, title: r.title as string, deleted: r.deleted_at !== null,
      kind: loreTypeLabel({ type: r.type as LoreType, customType: r.custom_type as string })
    };
  }
  const r = get(db, 'SELECT project_id,title,deleted_at FROM brainstorm_notes WHERE id = ?', e.id);
  return r && { projectId: r.project_id as string, title: r.title as string, kind: 'Note', deleted: r.deleted_at !== null };
}

export class LinkRepository {
  constructor(private readonly db: Db) {}

  /** Links of one endpoint, oldest first. The same row is returned from both of its endpoints. */
  list(type: LinkEndpointType, id: string): LinkView[] {
    const rows = all(this.db,
      `SELECT * FROM entity_links WHERE (a_type = ? AND a_id = ?) OR (b_type = ? AND b_id = ?) ORDER BY created_at, id`, type, id, type, id);
    const out: LinkView[] = [];
    for (const r of rows) {
      const aSelf = r.a_type === type && r.a_id === id;
      const other: Endpoint = aSelf
        ? { type: r.b_type as LinkEndpointType, id: r.b_id as string }
        : { type: r.a_type as LinkEndpointType, id: r.a_id as string };
      const info = describeEndpoint(this.db, other);
      out.push({
        id: r.id as string,
        otherType: other.type,
        otherId: other.id,
        otherTitle: info?.title ?? '(missing)',
        otherKind: info?.kind ?? 'Missing',
        otherDeleted: !info || info.deleted,
        label: r.label as string,
        evidence: (type === 'lore' && other.type === 'document') || (type === 'document' && other.type === 'lore'),
        createdAt: r.created_at as string
      });
    }
    return out;
  }

  /**
   * Links `self` to `other` and returns self's links. Both must exist, be live and belong to the same project.
   * Linking the same two endpoints again is a no-op (one link per pair, whichever side asks).
   */
  add(self: Endpoint, other: Endpoint, label = ''): LinkView[] {
    if (!isLinkEndpointType(self.type) || !isLinkEndpointType(other.type)) throw new AppError('VALIDATION', 'Invalid link endpoint');
    if (self.type === other.type && self.id === other.id) throw new AppError('VALIDATION', 'Cannot link something to itself');
    if (self.type === 'document' && other.type === 'document') throw new AppError('VALIDATION', 'Link chapters and scenes to lore or notes, not to each other');
    const text = typeof label === 'string' ? label.trim().slice(0, 200) : '';
    transaction(this.db, () => {
      const a = describeEndpoint(this.db, self);
      const b = describeEndpoint(this.db, other);
      if (!a || !b || a.deleted || b.deleted) throw new AppError('NOT_FOUND', 'Both items must exist to be linked');
      if (a.projectId !== b.projectId) throw new AppError('VALIDATION', 'Links stay inside one project');
      const [x, y] = orderEndpoints(self, other);
      const existing = get(this.db,
        'SELECT id FROM entity_links WHERE a_type=? AND a_id=? AND b_type=? AND b_id=?', x.type, x.id, y.type, y.id);
      if (existing) return;
      run(this.db,
        `INSERT INTO entity_links (id,project_id,a_type,a_id,b_type,b_id,label,created_at) VALUES (?,?,?,?,?,?,?,?)`,
        randomUUID(), a.projectId, x.type, x.id, y.type, y.id, text, now());
    });
    return this.list(self.type, self.id);
  }

  remove(linkId: string): void {
    if (run(this.db, 'DELETE FROM entity_links WHERE id = ?', linkId) !== 1) throw new AppError('NOT_FOUND', 'Link not found');
  }
}

export class PromotionService {
  constructor(private readonly db: Db, private readonly lore: LoreRepository, private readonly notes: NoteRepository) {}

  private view(r: Row): PromotionView {
    const note = get(this.db, 'SELECT title,deleted_at FROM brainstorm_notes WHERE id = ?', r.note_id as string);
    const kind = r.target_kind as PromotionTargetKind;
    const target = kind === 'lore'
      ? get(this.db, 'SELECT title,deleted_at FROM lore_entries WHERE id = ?', r.target_id as string)
      : get(this.db, 'SELECT title,deleted_at FROM documents WHERE id = ?', r.target_id as string);
    return {
      id: r.id as string,
      noteId: r.note_id as string,
      noteTitle: (note?.title as string | undefined) ?? (r.note_title as string),
      noteRevision: Number(r.note_revision),
      noteDeleted: !note || note.deleted_at !== null,
      targetKind: kind,
      targetId: r.target_id as string,
      targetTitle: (target?.title as string | undefined) ?? '(missing)',
      targetDeleted: !target || target.deleted_at !== null,
      createdAt: r.created_at as string
    };
  }

  forNote(noteId: string): PromotionView[] {
    return all(this.db, 'SELECT * FROM promotions WHERE note_id = ? ORDER BY created_at, id', noteId).map((r) => this.view(r));
  }

  forTarget(kind: PromotionTargetKind, targetId: string): PromotionView[] {
    return all(this.db, 'SELECT * FROM promotions WHERE target_kind = ? AND target_id = ? ORDER BY created_at, id', kind, targetId).map((r) => this.view(r));
  }

  /**
   * Explicit promotion of a note into a new lore entry or a new scene, in one transaction with its provenance row.
   * The note is read, never modified or deleted. A note can be promoted once per destination kind: asking again
   * returns the earlier promotion with `created: false` and creates nothing.
   */
  promote(noteId: string, req: PromotionRequest): PromotionResult {
    if (!req || (req.kind !== 'lore' && req.kind !== 'scene')) throw new AppError('VALIDATION', 'Choose where to promote the note');
    const kind: PromotionTargetKind = req.kind;
    if (req.kind === 'lore' && !isLoreType(req.type)) throw new AppError('VALIDATION', 'Choose a lore type');
    return transaction(this.db, () => {
      const note = this.notes.get(noteId); // NOT_FOUND for a deleted note: restore it first
      const existing = get(this.db, 'SELECT * FROM promotions WHERE note_id = ? AND target_kind = ?', noteId, kind);
      if (existing) return { created: false, promotion: this.view(existing) };

      let targetId: string;
      if (req.kind === 'lore') {
        const entry = this.lore.create({
          projectId: note.projectId, type: req.type, customType: req.customType,
          title: req.title?.trim() || note.title, body: note.body, tags: note.tags
        });
        targetId = entry.id;
      } else {
        const chapter = get(this.db, 'SELECT project_id,kind FROM documents WHERE id = ? AND deleted_at IS NULL', req.chapterId);
        if (!chapter || chapter.kind !== 'chapter' || chapter.project_id !== note.projectId) {
          throw new AppError('VALIDATION', 'Choose a chapter of this project for the new scene');
        }
        const paragraphs = bodyToParagraphs(note.body);
        const editorJson: EditorDoc = {
          type: 'doc',
          content: (paragraphs.length ? paragraphs : ['']).map((t) => ({
            type: 'paragraph', attrs: { id: randomUUID() }, ...(t ? { content: [{ type: 'text', text: t }] } : {})
          }))
        };
        targetId = insertDocument(this.db, {
          projectId: note.projectId, kind: 'scene', parentId: req.chapterId,
          title: cleanTitle(req.title?.trim() || note.title), editorJson, cause: 'manual'
        }).id;
      }
      const id = randomUUID();
      run(this.db,
        `INSERT INTO promotions (id,project_id,note_id,note_revision,note_title,target_kind,target_id,created_at) VALUES (?,?,?,?,?,?,?,?)`,
        id, note.projectId, noteId, note.revision, note.title, kind, targetId, now());
      return { created: true, promotion: this.view(get(this.db, 'SELECT * FROM promotions WHERE id = ?', id)!) };
    });
  }
}
