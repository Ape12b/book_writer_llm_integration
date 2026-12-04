import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import {
  AppError, LORE_TYPE_LABELS, MAX_BODY, MAX_TITLE, countWords, isLoreType, isRecordDraftKind, isUuid, toSafeError,
  type BrainstormNote, type CorruptRecordDraft, type LoreDraft, type LoreEntry, type NoteDraft, type RecordDraftKind,
  type RecordDraftState, type RecordRecoveryItem, type RecordRecoveryList, type RecordRecoveryResult
} from '@nocturne/domain';
import { type Db, get, transaction } from './db';
import type { DocumentRepository } from './documents';
import type { LoreRepository, NoteRepository, SceneNoteRepository } from './lore';
import { type ManagedFiles, sha256 } from './managed-files';

/** The complete editable content of one record, whatever its kind. */
export type RecordFields = LoreDraft | NoteDraft | { body: string };

export interface RecordDraft {
  version: 1;
  kind: RecordDraftKind;
  /** Lore entry id, note id, or the document id of a scene note. */
  recordId: string;
  projectId: string;
  /** Revision of the stored record the edit started from (0 for a scene note that did not exist yet). */
  baseRevision: number;
  /** Display title: lore/note title, or the document title for a scene note. */
  title: string;
  fields: RecordFields;
  contentHash: string;
  savedAt: string;
}

const DIR = 'recovery/records';
const MAX_FILE_BYTES = 2_000_000;
const MAX_LIST_ITEMS = 200;
const MAX_ITEM_LEN = 300;

const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isStrList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= MAX_LIST_ITEMS && v.every((x) => isStr(x, MAX_ITEM_LEN));

/** Fixed key order so the content hash is the same before and after a JSON round trip. */
export function canonicalFields(kind: RecordDraftKind, f: RecordFields): RecordFields {
  if (kind === 'lore') {
    const l = f as LoreDraft;
    return { type: l.type, customType: l.customType, title: l.title, aliases: [...l.aliases], body: l.body, tags: [...l.tags] };
  }
  if (kind === 'note') {
    const n = f as NoteDraft;
    return { title: n.title, body: n.body, tags: [...n.tags],...(n.adaptation ? {adaptation:n.adaptation} : {}),...(n.purpose ? {purpose:n.purpose} : {}) };
  }
  return { body: (f as { body: string }).body };
}
export const hashFields = (kind: RecordDraftKind, f: RecordFields): string => sha256(JSON.stringify(canonicalFields(kind, f)));

/** Returns the canonical fields if `v` has exactly the shape of this kind, else null. Untrusted input. */
function parseFields(kind: RecordDraftKind, v: unknown): RecordFields | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (kind === 'lore') {
    if (!isLoreType(o.type) || !isStr(o.customType, 60) || !isStr(o.title, MAX_TITLE) || !isStrList(o.aliases) || !isStr(o.body, MAX_BODY) || !isStrList(o.tags)) return null;
    return canonicalFields(kind, o as unknown as LoreDraft);
  }
  if (kind === 'note') {
    if (!isStr(o.title, MAX_TITLE) || !isStr(o.body, MAX_BODY) || !isStrList(o.tags) || (o.adaptation !== undefined && !isStr(o.adaptation,MAX_BODY)) || (o.purpose!==undefined&&o.purpose!=='idea'&&o.purpose!=='reference')) return null;
    return canonicalFields(kind, o as unknown as NoteDraft);
  }
  if (!isStr(o.body, MAX_BODY)) return null;
  return canonicalFields(kind, o as unknown as { body: string });
}

const fileName = (kind: RecordDraftKind, id: string): string => `${kind}-${id}.json`;
const FILE_RE = /^(lore|note|sceneNote)-([0-9a-f-]{36})\.json$/;

type ParseResult = { ok: true; draft: RecordDraft } | { ok: false; reason: string };

/** Validates a recovery file's text. The file name must agree with the content, and the stored hash must match it. */
export function parseRecordDraft(text: string, name: string): ParseResult {
  const m = FILE_RE.exec(name);
  if (!m || !isUuid(m[2])) return { ok: false, reason: 'unexpected file name' };
  let d: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, reason: 'not a draft object' };
    d = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'not valid JSON (the file may be cut off)' };
  }
  if (d.version !== 1) return { ok: false, reason: 'unknown draft version' };
  if (!isRecordDraftKind(d.kind) || d.kind !== m[1]) return { ok: false, reason: 'record kind does not match the file' };
  if (!isUuid(d.recordId) || d.recordId !== m[2]) return { ok: false, reason: 'record id does not match the file' };
  if (!isUuid(d.projectId)) return { ok: false, reason: 'invalid project id' };
  if (typeof d.baseRevision !== 'number' || !Number.isInteger(d.baseRevision) || d.baseRevision < 0 || d.baseRevision > 1e9) return { ok: false, reason: 'invalid base revision' };
  if (!isStr(d.title, 1000) || !isStr(d.savedAt, 40) || !isStr(d.contentHash, 64)) return { ok: false, reason: 'invalid header fields' };
  const fields = parseFields(d.kind, d.fields);
  if (!fields) return { ok: false, reason: 'the saved text has the wrong shape' };
  if (hashFields(d.kind, fields) !== d.contentHash) return { ok: false, reason: 'the content does not match its checksum' };
  return {
    ok: true,
    draft: { version: 1, kind: d.kind, recordId: d.recordId, projectId: d.projectId, baseRevision: d.baseRevision, title: d.title, fields, contentHash: d.contentHash, savedAt: d.savedAt }
  };
}

/**
 * Recovery files for lore entries, notes and scene notes: `recovery/records/<kind>-<id>.json`, one latest draft
 * per record. Same rules as the manuscript journal: atomic write (temp + fsync + rename), cleared only after the
 * database commit, and read as untrusted input.
 */
export class RecordJournal {
  constructor(private readonly files: ManagedFiles) {}

  private rel(kind: RecordDraftKind, id: string): string {
    if (!isRecordDraftKind(kind) || !isUuid(id)) throw new AppError('VALIDATION', 'Invalid record');
    return `${DIR}/${fileName(kind, id)}`;
  }

  write(d: Omit<RecordDraft, 'version' | 'contentHash' | 'savedAt'>): RecordDraft {
    const fields = canonicalFields(d.kind, d.fields);
    const draft: RecordDraft = { version: 1, ...d, fields, contentHash: hashFields(d.kind, fields), savedAt: new Date().toISOString() };
    this.files.writeAtomic(this.rel(d.kind, d.recordId), JSON.stringify(draft));
    return draft;
  }

  /** The valid draft for a record, or null. A corrupt file is not a draft; `list()` reports it. */
  read(kind: RecordDraftKind, id: string): RecordDraft | null {
    const p = this.files.resolve(this.rel(kind, id));
    if (!existsSync(p) || statSync(p).size > MAX_FILE_BYTES) return null;
    const r = parseRecordDraft(readFileSync(p, 'utf8'), fileName(kind, id));
    return r.ok ? r.draft : null;
  }

  /** Every readable draft, and every file that could not be trusted (reported, never deleted here). */
  list(): { drafts: RecordDraft[]; corrupt: CorruptRecordDraft[] } {
    const dir = this.files.resolve(DIR);
    const drafts: RecordDraft[] = [];
    const corrupt: CorruptRecordDraft[] = [];
    if (!existsSync(dir)) return { drafts, corrupt };
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') && e.name.endsWith('.tmp')) continue; // interrupted write; cleaned at startup
      if (!e.isFile()) continue;
      const p = this.files.resolve(`${DIR}/${e.name}`);
      let bytes = 0;
      try { bytes = statSync(p).size; } catch { continue; }
      if (bytes > MAX_FILE_BYTES) { corrupt.push({ file: e.name, reason: 'file is too large to be a draft', bytes }); continue; }
      let text: string;
      try { text = readFileSync(p, 'utf8'); } catch (err) { corrupt.push({ file: e.name, reason: 'could not be read: ' + toSafeError(err).message, bytes }); continue; }
      const r = parseRecordDraft(text, e.name);
      if (r.ok) drafts.push(r.draft); else corrupt.push({ file: e.name, reason: r.reason, bytes });
    }
    drafts.sort((a, b) => a.savedAt.localeCompare(b.savedAt) || a.recordId.localeCompare(b.recordId));
    return { drafts, corrupt };
  }

  /** Removes the draft only if it still holds exactly what was committed; a newer draft is kept. */
  clearIfMatches(kind: RecordDraftKind, id: string, contentHash: string): void {
    const cur = this.read(kind, id);
    if (cur && cur.contentHash === contentHash) rmSync(this.files.resolve(this.rel(kind, id)), { force: true });
  }

  discard(kind: RecordDraftKind, id: string): void {
    rmSync(this.files.resolve(this.rel(kind, id)), { force: true });
  }

  /** Removes one unreadable file after the user asked for it. Only plain file names inside the folder are accepted. */
  discardCorrupt(file: string): void {
    if (typeof file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/.test(file) || file.includes('..')) throw new AppError('VALIDATION', 'Invalid file name');
    const p = this.files.resolve(`${DIR}/${file}`);
    if (!existsSync(p)) throw new AppError('NOT_FOUND', 'File not found');
    if (FILE_RE.test(file) && parseRecordDraft(readFileSync(p, 'utf8'), file).ok) throw new AppError('VALIDATION', 'This file is a valid draft; discard it as a draft instead');
    rmSync(p, { force: true });
  }
}

interface Stored {
  exists: boolean;
  deleted: boolean;
  revision: number | null;
  projectId: string | null;
  /** Display title (document title for scene notes). */
  title: string;
  fields: RecordFields | null;
}

const KIND_LABEL: Record<RecordDraftKind, string> = { lore: 'Lore entry', note: 'Brainstorming note', sceneNote: 'Scene note' };
const loreFieldsOf = (e: LoreEntry): LoreDraft => ({ type: e.type, customType: e.customType, title: e.title, aliases: e.aliases, body: e.body, tags: e.tags });
const noteFieldsOf = (n: BrainstormNote): NoteDraft => ({ title: n.title, body: n.body, tags: n.tags,adaptation:n.adaptation ?? '',purpose:n.purpose ?? 'idea' });
const bodyOf = (kind: RecordDraftKind, f: RecordFields): string =>
  kind === 'lore' ? (f as LoreDraft).body : kind === 'note' ? [(f as NoteDraft).body,(f as NoteDraft).adaptation ? `Intended adaptation:\n${(f as NoteDraft).adaptation}` : ''].filter(Boolean).join('\n\n') : (f as { body: string }).body;

/**
 * Save protocol for lore entries, notes and scene notes, the same as the manuscript's: the complete edit goes to a
 * recovery file first, then the database transaction, and the file is removed only after that commit. If the save
 * fails, the file stays and is offered again on the next start (`list`), with explicit choices that never overwrite
 * or discard anything silently.
 */
export class RecordDraftService {
  constructor(
    private readonly db: Db,
    private readonly journal: RecordJournal,
    private readonly lore: LoreRepository,
    private readonly notes: NoteRepository,
    private readonly sceneNotes: SceneNoteRepository,
    private readonly documents: DocumentRepository
  ) {}

  /** Post-commit cleanups that failed in this process (a leftover file is reconciled on the next `list`). */
  cleanupFailures = 0;

  // ---- saving ------------------------------------------------------------------------------------------

  saveLore(id: string, expectedRevision: number, patch: Partial<LoreDraft>): LoreEntry {
    const cur = this.lore.get(id, { includeDeleted: true });
    const base = loreFieldsOf(cur);
    const fields: LoreDraft = {
      type: isLoreType(patch.type) ? patch.type : base.type,
      customType: typeof patch.customType === 'string' ? patch.customType : base.customType,
      title: typeof patch.title === 'string' ? patch.title : base.title,
      aliases: Array.isArray(patch.aliases) ? patch.aliases : base.aliases,
      body: typeof patch.body === 'string' ? patch.body : base.body,
      tags: Array.isArray(patch.tags) ? patch.tags : base.tags
    };
    return this.guarded('lore', id, cur.projectId, expectedRevision, cur.title, fields, () => this.lore.update(id, expectedRevision, fields));
  }

  saveNote(id: string, expectedRevision: number, patch: Partial<NoteDraft>): BrainstormNote {
    const cur = this.notes.get(id, { includeDeleted: true });
    const fields: NoteDraft = {
      title: typeof patch.title === 'string' ? patch.title : cur.title,
      body: typeof patch.body === 'string' ? patch.body : cur.body,
      adaptation: typeof patch.adaptation === 'string' ? patch.adaptation : cur.adaptation ?? '',
      purpose: patch.purpose ?? cur.purpose ?? 'idea',
      tags: Array.isArray(patch.tags) ? patch.tags : cur.tags
    };
    return this.guarded('note', id, cur.projectId, expectedRevision, cur.title, fields, () => this.notes.update(id, expectedRevision, fields));
  }

  saveSceneNote(documentId: string, expectedRevision: number, body: string) {
    const doc = this.documentRow(documentId);
    if (!doc) throw new AppError('NOT_FOUND', 'Document not found');
    return this.guarded('sceneNote', documentId, doc.projectId, expectedRevision, doc.title, { body },
      () => this.sceneNotes.save(documentId, expectedRevision, body));
  }

  private guarded<R>(
    kind: RecordDraftKind, id: string, projectId: string, baseRevision: number, title: string, fields: RecordFields, commit: () => R
  ): R {
    let draft: RecordDraft;
    try {
      draft = this.journal.write({ kind, recordId: id, projectId, baseRevision, title, fields });
    } catch (err) {
      const e = toSafeError(err);
      throw new AppError('STORAGE', 'Could not protect your edit; it is not saved', { ...e.details, recoverable: false });
    }
    let saved: R;
    try {
      saved = commit();
    } catch (err) {
      if (err instanceof AppError) throw new AppError(err.code, err.message, { ...err.details, recoverable: true });
      throw new AppError('STORAGE', 'Save failed; your edit is kept in a recovery file', { recoverable: true, cause: String(err) });
    }
    this.tryClear(kind, id, draft.contentHash); // committed: from here on the save succeeded whatever happens to the file
    return saved;
  }

  private tryClear(kind: RecordDraftKind, id: string, hash: string): void {
    try { this.journal.clearIfMatches(kind, id, hash); } catch { this.cleanupFailures++; }
  }

  // ---- reading the state of kept drafts -----------------------------------------------------------------

  private documentRow(id: string): { projectId: string; title: string; deleted: boolean } | null {
    const r = get(this.db, 'SELECT project_id,title,deleted_at FROM documents WHERE id = ?', id);
    return r ? { projectId: r.project_id as string, title: r.title as string, deleted: r.deleted_at !== null } : null;
  }

  private stored(kind: RecordDraftKind, id: string): Stored {
    const none: Stored = { exists: false, deleted: false, revision: null, projectId: null, title: '', fields: null };
    if (kind === 'lore') {
      try {
        const e = this.lore.get(id, { includeDeleted: true });
        return { exists: true, deleted: e.deletedAt !== null, revision: e.revision, projectId: e.projectId, title: e.title, fields: loreFieldsOf(e) };
      } catch (err) { if (err instanceof AppError && err.code === 'NOT_FOUND') return none; throw err; }
    }
    if (kind === 'note') {
      try {
        const n = this.notes.get(id, { includeDeleted: true });
        return { exists: true, deleted: n.deletedAt !== null, revision: n.revision, projectId: n.projectId, title: n.title, fields: noteFieldsOf(n) };
      } catch (err) { if (err instanceof AppError && err.code === 'NOT_FOUND') return none; throw err; }
    }
    const doc = this.documentRow(id);
    if (!doc) return none;
    const r = get(this.db, 'SELECT body,revision FROM scene_notes WHERE document_id = ?', id);
    return {
      exists: true, deleted: doc.deleted, revision: r ? Number(r.revision) : 0, projectId: doc.projectId, title: doc.title,
      fields: { body: r ? (r.body as string) : '' }
    };
  }

  private projectLive(projectId: string): boolean {
    return !!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId);
  }

  private classify(d: RecordDraft, s: Stored): RecordDraftState | 'committed' {
    if (!s.exists || !s.fields) return 'missing';
    // The stored record already holds exactly this text (a save that committed but did not clear its file).
    const comparable=d.kind==='note'&&(d.fields as NoteDraft).purpose===undefined?{...s.fields,purpose:undefined}:s.fields;
    if (hashFields(d.kind, comparable) === d.contentHash) return 'committed';
    if (s.deleted) return 'deleted';
    return s.revision === d.baseRevision ? 'pending' : 'conflict';
  }

  /**
   * Drafts that still need the user's decision, plus unreadable files. Drafts whose text is already stored
   * are leftovers of successful saves and are removed here.
   */
  list(): RecordRecoveryList {
    const { drafts, corrupt } = this.journal.list();
    const items: RecordRecoveryItem[] = [];
    for (const d of drafts) {
      const s = this.stored(d.kind, d.recordId);
      const state = this.classify(d, s);
      if (state === 'committed') { this.tryClear(d.kind, d.recordId, d.contentHash); continue; }
      const text = bodyOf(d.kind, d.fields);
      const storedText = s.fields ? bodyOf(d.kind, s.fields) : null;
      const lf = d.fields as LoreDraft;
      const label = d.kind === 'lore' ? `${KIND_LABEL.lore} (${lf.type === 'custom' ? lf.customType || LORE_TYPE_LABELS.custom : LORE_TYPE_LABELS[lf.type]})` : KIND_LABEL[d.kind];
      items.push({
        kind: d.kind, recordId: d.recordId, projectId: d.projectId, projectLive: this.projectLive(d.projectId),
        title: d.kind === 'sceneNote' ? (s.title || d.title) : (d.fields as NoteDraft).title || d.title, label,
        savedAt: d.savedAt, baseRevision: d.baseRevision, currentRevision: s.revision, state,
        preview: text.slice(0, 300), storedPreview: state === 'conflict' || state === 'deleted' ? (storedText ?? '').slice(0, 300) : null,
        wordCount: countWords(text)
      });
    }
    return { items, corrupt };
  }

  // ---- explicit user actions ----------------------------------------------------------------------------

  private need(kind: RecordDraftKind, id: string): { draft: RecordDraft; stored: Stored; state: ReturnType<RecordDraftService['classify']> } {
    const draft = this.journal.read(kind, id);
    if (!draft) throw new AppError('NOT_FOUND', 'No recovery draft for this record');
    const stored = this.stored(kind, id);
    return { draft, stored, state: this.classify(draft, stored) };
  }

  private commit(d: RecordDraft, expectedRevision: number): RecordRecoveryResult {
    let revision: number;
    let title: string;
    if (d.kind === 'lore') {
      const e = this.lore.update(d.recordId, expectedRevision, d.fields as LoreDraft);
      revision = e.revision; title = e.title;
    } else if (d.kind === 'note') {
      const n = this.notes.update(d.recordId, expectedRevision, d.fields as NoteDraft);
      revision = n.revision; title = n.title;
    } else {
      const s = this.sceneNotes.save(d.recordId, expectedRevision, (d.fields as { body: string }).body);
      revision = s.revision; title = d.title;
    }
    this.tryClear(d.kind, d.recordId, d.contentHash);
    return { kind: d.kind, recordId: d.recordId, projectId: d.projectId, revision, title };
  }

  /** Applies the draft to the record it was based on. Only when the record is live and unchanged since. */
  apply(kind: RecordDraftKind, id: string): RecordRecoveryResult {
    const { draft, state } = this.need(kind, id);
    if (state === 'committed') { this.tryClear(kind, id, draft.contentHash); return this.resultOf(draft); }
    if (state === 'conflict') throw new AppError('CONFLICT', 'The record changed after this copy was made. Choose how to resolve it.');
    if (state === 'deleted') throw new AppError('NOT_FOUND', 'The record is in Recently deleted. Restore it and apply, or save the text as a new record.');
    if (state === 'missing') throw new AppError('NOT_FOUND', 'The record no longer exists. Save the text as a new record or export it.');
    return this.commit(draft, draft.baseRevision);
  }

  /** Explicit choice: replace the changed stored text with the draft (a new revision of the same record). */
  applyOverStored(kind: RecordDraftKind, id: string): RecordRecoveryResult {
    const { draft, stored, state } = this.need(kind, id);
    if (state === 'committed') { this.tryClear(kind, id, draft.contentHash); return this.resultOf(draft); }
    if (state === 'deleted') throw new AppError('NOT_FOUND', 'The record is in Recently deleted. Restore it and apply first.');
    if (state === 'missing') throw new AppError('NOT_FOUND', 'The record no longer exists. Save the text as a new record or export it.');
    return this.commit(draft, stored.revision!);
  }

  /** Explicit choice for a record in Recently deleted: restore it, then apply the draft, as one transaction. */
  restoreAndApply(kind: RecordDraftKind, id: string): RecordRecoveryResult {
    const { draft, state } = this.need(kind, id);
    if (state !== 'deleted') throw new AppError('VALIDATION', 'Only a deleted record can be restored here');
    return transaction(this.db, () => {
      if (kind === 'lore') this.lore.restore(id);
      else if (kind === 'note') this.notes.restore(id);
      else this.documents.restore(id);
      return this.commit(draft, this.stored(kind, id).revision!);
    });
  }

  /** Keeps the draft's text as a new lore entry or note (a scene note becomes a brainstorming note) in its project. */
  saveAsNew(kind: RecordDraftKind, id: string): RecordRecoveryResult {
    const { draft } = this.need(kind, id);
    const prefix = kind === 'sceneNote' ? 'Recovered scene note: ' : 'Recovered: ';
    const title = `${prefix}${draft.title || 'Untitled'}`.slice(0, MAX_TITLE);
    let created: RecordRecoveryResult;
    if (kind === 'lore') {
      const f = draft.fields as LoreDraft;
      const e = this.lore.create({ projectId: draft.projectId, ...f, title: `Recovered: ${f.title || 'Untitled'}`.slice(0, MAX_TITLE) });
      created = { kind: 'lore', recordId: e.id, projectId: e.projectId, revision: e.revision, title: e.title };
    } else {
      const f = draft.fields as NoteDraft | { body: string };
      const n = this.notes.create({
        projectId: draft.projectId, title: kind === 'note' ? `Recovered: ${(f as NoteDraft).title || 'Untitled'}`.slice(0, MAX_TITLE) : title,
        body: f.body, tags: kind === 'note' ? (f as NoteDraft).tags : [],...(kind==='note'?{adaptation:(f as NoteDraft).adaptation,purpose:(f as NoteDraft).purpose}:{})
      });
      created = { kind: 'note', recordId: n.id, projectId: n.projectId, revision: n.revision, title: n.title };
    }
    this.tryClear(kind, id, draft.contentHash);
    return created;
  }

  exportText(kind: RecordDraftKind, id: string): { title: string; text: string } {
    const d = this.journal.read(kind, id);
    if (!d) throw new AppError('NOT_FOUND', 'No recovery draft for this record');
    if (kind === 'lore') {
      const f = d.fields as LoreDraft;
      return { title: f.title || d.title, text: [f.title, `Type: ${f.type === 'custom' ? f.customType : f.type}`, `Aliases: ${f.aliases.join(', ')}`, `Tags: ${f.tags.join(', ')}`, '', f.body].join('\n') };
    }
    if (kind === 'note') {
      const f = d.fields as NoteDraft;
      return { title: f.title || d.title, text: [f.title, `Tags: ${f.tags.join(', ')}`, '', f.body].join('\n') };
    }
    return { title: `${d.title} notes`, text: (d.fields as { body: string }).body };
  }

  discard(kind: RecordDraftKind, id: string): void {
    this.journal.discard(kind, id);
  }

  private resultOf(d: RecordDraft): RecordRecoveryResult {
    const s = this.stored(d.kind, d.recordId);
    return { kind: d.kind, recordId: d.recordId, projectId: d.projectId, revision: s.revision ?? 0, title: s.title || d.title };
  }
}
