// Capture (NF-10, refinement task 13): saves a reading selection or an assistant idea as a brainstorming note and records where it came
// from. The note and its provenance row are written in ONE transaction; a failure anywhere leaves neither. Nothing here reads the network
// or transmits text: the confirmed text goes from the dialog to the local catalog and nowhere else.
//
// Trust: the request only NAMES the book, revision and answer. The book (title, stored source, revision, content hash) and the answer
// (assistant, model, connection, destination, citations) are read from the catalog here and re-checked, never taken from the request.
// Idempotency: (project, idempotency key) is unique. The same key and the same content returns the first result and writes nothing; the
// same key with different content is refused (CONFLICT) so an edit is never silently dropped. A different key with identical content is
// allowed (two captures are two notes) and the result lists `possibleDuplicates`; nothing is ever silently discarded.
import { createHash, randomUUID } from 'node:crypto';
import {
  AppError, isDestination, isUuid, parseCaptureRequest, parseLocator,
  type AnswerCitation, type AssistantProvenanceView, type CaptureReadingSource, type CaptureRequest, type CaptureResult, type CaptureSource,
  type Destination, type NoteProvenanceView, type ReaderLocator, type ReadingProvenanceView, type SentContext
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import type { NoteRepository } from './lore';

const parseJson = <T>(s: unknown, fallback: T): T => { try { return typeof s === 'string' ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Answers that carry an idea. A running, failed, discarded or "no sources" answer has no idea to keep. */
const CAPTURABLE = new Set(['complete', 'incomplete', 'cancelled']);

interface ReadingSnapshot { bookId: string; bookTitle: string; sourceId: string; bookRevision: number; contentHash: string; locator: ReaderLocator; quote: string; prefix: string; suffix: string }
interface AssistantSnapshot { messageId: string; profileId: string; profileName: string; modelId: string; connectionName: string; destination: Destination | null; citedChunkIds: string[] }

export class CaptureRepository {
  constructor(private readonly db: Db, private readonly notes: NoteRepository) {}

  private snapshotReading(r: CaptureReadingSource): ReadingSnapshot {
    const row = get(this.db,
      `SELECT li.id, li.title, li.format, s.id AS sid, s.source_revision AS rev, s.content_hash AS hash
       FROM library_items li JOIN source_files s ON s.id = li.source_id
       WHERE li.id = ? AND li.kind = 'imported' AND li.deleted_at IS NULL AND s.deleted_at IS NULL`, r.bookId);
    if (!row) throw new AppError('NOT_FOUND', 'This book is not in the Library, so the idea was not saved.');
    if (row.format !== r.locator.kind) throw new AppError('VALIDATION', 'The location does not belong to this kind of book.', { field: 'source.locator' });
    if (r.locator.sourceId !== row.sid) throw new AppError('CONFLICT', 'The location belongs to a different copy of the book. Reopen the book and select the text again.', { kind: 'book_changed' });
    if (Number(row.rev) !== r.bookRevision) throw new AppError('CONFLICT', 'The stored book changed after it was opened. Reopen the book and select the text again.', { kind: 'book_changed' });
    if (r.contentHash !== undefined && r.contentHash !== row.hash) throw new AppError('CONFLICT', 'The stored book does not match the one that was shown. Reopen the book and select the text again.', { kind: 'book_changed' });
    return {
      bookId: r.bookId, bookTitle: row.title as string, sourceId: row.sid as string, bookRevision: Number(row.rev), contentHash: row.hash as string,
      locator: r.locator, quote: r.quote, prefix: r.prefix, suffix: r.suffix
    };
  }

  private snapshotAssistant(messageId: string, citedChunkIds: string[]): AssistantSnapshot {
    const m = get(this.db,
      `SELECT m.id, m.role, m.status, m.citations_json, m.meta_json, m.sent_json, t.profile_id, p.name AS profile_name
       FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id LEFT JOIN assistant_profiles p ON p.id = t.profile_id WHERE m.id = ?`, messageId);
    if (!m) throw new AppError('NOT_FOUND', 'This assistant answer no longer exists, so the idea was not saved.');
    if (m.role !== 'assistant') throw new AppError('VALIDATION', 'Only an assistant answer can be saved as an assistant idea.', { field: 'source.messageId' });
    if (!CAPTURABLE.has(m.status as string)) throw new AppError('VALIDATION', 'This answer is not finished or has no text to save.', { field: 'source.messageId' });
    const citations = parseJson<AnswerCitation[]>(m.citations_json, []);
    const known = new Set(citations.map((c) => c.chunkId));
    for (const c of citedChunkIds) if (!known.has(c)) throw new AppError('VALIDATION', 'A cited passage does not belong to this answer.', { field: 'source.citedChunkIds' });
    const meta = parseJson<{ modelId?: string; destination?: unknown }>(m.meta_json, {});
    const sent = parseJson<SentContext | null>(m.sent_json, null);
    return {
      messageId, profileId: m.profile_id as string, profileName: (m.profile_name as string | null) ?? '', modelId: meta.modelId ?? sent?.modelId ?? '',
      connectionName: sent?.connectionName ?? '', destination: isDestination(meta.destination) ? meta.destination : isDestination(sent?.destination) ? sent!.destination : null,
      citedChunkIds
    };
  }

  /** What the request means, in a stable order, so the same dialog content always hashes the same. */
  private payloadHash(req: CaptureRequest): string {
    const { idempotencyKey: _k, ...rest } = req;
    return sha(JSON.stringify(rest));
  }

  saveIdea(raw: unknown): CaptureResult {
    const req = parseCaptureRequest(raw);
    const hash = this.payloadHash(req);
    return transaction(this.db, () => {
      const earlier = get(this.db, 'SELECT * FROM note_provenance WHERE project_id = ? AND idempotency_key = ?', req.projectId, req.idempotencyKey);
      if (earlier) {
        if (earlier.payload_hash !== hash) {
          throw new AppError('CONFLICT', 'This save was already used for different text. Close the dialog and start the save again.', { kind: 'idempotency_key_reused' });
        }
        return this.result(earlier, false);
      }
      if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', req.projectId)) throw new AppError('NOT_FOUND', 'The project to save to was not found.');
      const s: CaptureSource = req.source;
      const reading = s.kind === 'reading' ? this.snapshotReading(s) : s.reading ? this.snapshotReading(s.reading) : null;
      const assistant = s.kind === 'assistant' ? this.snapshotAssistant(s.messageId, s.citedChunkIds) : null;
      const note = this.notes.create({ projectId: req.projectId, title: req.title, body: req.body, tags: req.tags });
      const id = randomUUID();
      run(this.db,
        `INSERT INTO note_provenance (id,note_id,project_id,idempotency_key,payload_hash,source_kind,book_id,book_title,source_id,book_revision,content_hash,locator_json,quote,prefix,suffix,
           message_id,profile_id,profile_name,model_id,connection_name,destination,cited_json,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, note.id, req.projectId, req.idempotencyKey, hash, s.kind,
        reading?.bookId ?? null, reading?.bookTitle ?? '', reading?.sourceId ?? null, reading?.bookRevision ?? null, reading?.contentHash ?? null,
        reading ? JSON.stringify(reading.locator) : null, reading?.quote ?? '', reading?.prefix ?? '', reading?.suffix ?? '',
        assistant?.messageId ?? null, assistant?.profileId ?? null, assistant?.profileName ?? '', assistant?.modelId ?? '', assistant?.connectionName ?? '',
        assistant?.destination ?? null, JSON.stringify(assistant?.citedChunkIds ?? []), now());
      return this.result(get(this.db, 'SELECT * FROM note_provenance WHERE id = ?', id)!, true);
    });
  }

  private result(row: Row, created: boolean): CaptureResult {
    const note = this.notes.get(row.note_id as string, { includeDeleted: true });
    return { created, note, provenance: this.view(row), possibleDuplicates: this.duplicates(row) };
  }

  /** Other live notes of the same project captured from the same book quote, or from the same assistant answer. Informational only. */
  private duplicates(row: Row): { noteId: string; title: string }[] {
    const same: string[] = [];
    const args: (string | number | null)[] = [row.project_id as string, row.note_id as string];
    if (row.book_id) { same.push('(p.book_id = ? AND p.quote = ?)'); args.push(row.book_id as string, row.quote as string); }
    if (row.message_id) { same.push('p.message_id = ?'); args.push(row.message_id as string); }
    if (same.length === 0) return [];
    return all(this.db,
      `SELECT n.id, n.title FROM note_provenance p JOIN brainstorm_notes n ON n.id = p.note_id
       WHERE p.project_id = ? AND p.note_id != ? AND n.deleted_at IS NULL AND (${same.join(' OR ')}) ORDER BY p.created_at, p.id LIMIT 10`, ...args)
      .map((r) => ({ noteId: r.id as string, title: r.title as string }));
  }

  /** Where a note came from and whether that place still resolves. null for a note written by hand. Works for a deleted note too. */
  provenance(noteId: string): NoteProvenanceView | null {
    if (!isUuid(noteId)) throw new AppError('VALIDATION', 'Invalid note');
    this.notes.get(noteId, { includeDeleted: true }); // NOT_FOUND for an unknown id
    const row = get(this.db, 'SELECT * FROM note_provenance WHERE note_id = ?', noteId);
    return row ? this.view(row) : null;
  }

  private view(row: Row): NoteProvenanceView {
    const noteId = row.note_id as string;
    const projectId = row.project_id as string;
    return {
      noteId, projectId, kind: row.source_kind as 'reading' | 'assistant',
      reading: row.book_id ? this.readingView(row) : null,
      assistant: row.source_kind === 'assistant' ? this.assistantView(row) : null,
      backTo: { to: 'writing', projectId, tab: 'brainstorm', recordId: noteId },
      createdAt: row.created_at as string
    };
  }

  private readingView(row: Row): ReadingProvenanceView {
    const bookId = row.book_id as string;
    const locator = parseLocator(JSON.parse(row.locator_json as string));
    const cur = get(this.db,
      `SELECT li.title, li.deleted_at AS li_del, s.id AS sid, s.source_revision AS rev, s.content_hash AS hash, s.deleted_at AS s_del
       FROM library_items li LEFT JOIN source_files s ON s.id = li.source_id WHERE li.id = ?`, bookId);
    const base = {
      bookId, bookRevision: Number(row.book_revision), contentHash: row.content_hash as string, locator,
      quote: row.quote as string, prefix: row.prefix as string, suffix: row.suffix as string
    };
    const recorded = row.book_title as string;
    if (!cur || !cur.sid) {
      const reason = 'The book is no longer in the Library (it was deleted permanently). The note keeps the quote.';
      return { ...base, bookTitle: recorded, state: 'missing', reason, open: { to: 'none', why: reason } };
    }
    if (cur.li_del !== null || cur.s_del !== null) {
      const reason = 'The book was removed from the Library. Restore it from the Removed list to open this place.';
      return { ...base, bookTitle: (cur.title as string) || recorded, state: 'missing', reason, open: { to: 'none', why: reason } };
    }
    const bookTitle = cur.title as string;
    const open = { to: 'reader' as const, itemId: bookId, locator };
    if (cur.sid !== row.source_id) {
      return { ...base, bookTitle, state: 'stale', reason: 'The stored copy of this book was replaced after the idea was saved, so the exact place may be wrong.', open };
    }
    if (Number(cur.rev) !== Number(row.book_revision) || cur.hash !== row.content_hash) {
      return { ...base, bookTitle, state: 'stale', reason: 'The stored book changed after the idea was saved, so the exact place may be wrong. The reader shows the nearest place.', open };
    }
    return { ...base, bookTitle, state: 'ok', reason: null, open };
  }

  private assistantView(row: Row): AssistantProvenanceView {
    const messageId = row.message_id as string;
    const exists = !!get(this.db, 'SELECT 1 AS x FROM chat_messages WHERE id = ?', messageId);
    const profileId = row.profile_id as string;
    return {
      messageId, profileId, profileName: row.profile_name as string, modelId: row.model_id as string, connectionName: row.connection_name as string,
      destination: isDestination(row.destination) ? row.destination : null, citedChunkIds: parseJson<string[]>(row.cited_json, []),
      state: exists ? 'ok' : 'message-deleted',
      reason: exists ? null : 'The conversation this idea came from was deleted. The note keeps the text you saved.',
      profileExists: !!get(this.db, 'SELECT 1 AS x FROM assistant_profiles WHERE id = ?', profileId)
    };
  }
}
