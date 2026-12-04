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
import { readFileSync,statSync } from 'node:fs';
import {inflateSync} from 'node:zlib';
import {
  AppError, CAPTURE_LIMITS, extractText, mentionTextBlocks, isDestination, isUuid, parseCaptureRequest, parseLocator,
  type AnswerCitation, type AssistantProvenanceView, type CaptureReadingSource, type CaptureRequest, type CaptureResult, type CaptureSource,
  type CaptureAttachmentView,type CaptureManuscriptSource,type CapturePdfRegionSource,type ManuscriptProvenanceView,type EditorDoc,
  type Destination, type NoteProvenanceView, type ReaderLocator, type ReadingProvenanceView, type SentContext
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';
import type { NoteRepository } from './lore';
import type {ManagedFiles} from './managed-files';
import type {NotePlacementRepository} from './note-placements';
import {LinkRepository} from './lore';

const parseJson = <T>(s: unknown, fallback: T): T => { try { return typeof s === 'string' ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Answers that carry an idea. A running, failed, discarded or "no sources" answer has no idea to keep. */
const CAPTURABLE = new Set(['complete', 'incomplete', 'cancelled']);

interface ReadingSnapshot { bookId: string; bookTitle: string; sourceId: string; bookRevision: number; contentHash: string; locator: ReaderLocator; quote: string; prefix: string; suffix: string }
interface AssistantSnapshot { messageId: string; profileId: string; profileName: string; modelId: string; connectionName: string; destination: Destination | null; citedChunkIds: string[] }
interface ManuscriptSnapshot extends CaptureManuscriptSource {projectId:string;documentTitle:string}
interface RegionSnapshot {rect:CapturePdfRegionSource['rect'];rotation:CapturePdfRegionSource['rotation'];extraction:CapturePdfRegionSource['extraction']}

function pngBytes(dataUrl:string):{bytes:Buffer;width:number;height:number} {
  const encoded = dataUrl.slice('data:image/png;base64,'.length);
  const bytes = Buffer.from(encoded,'base64');
  if (bytes.toString('base64') !== encoded || bytes.length > CAPTURE_LIMITS.maxImageBytes || bytes.length < 45 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii',12,16) !== 'IHDR') throw new AppError('VALIDATION','The selected image is not a valid bounded PNG');
  const width = bytes.readUInt32BE(16),height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > CAPTURE_LIMITS.maxImagePixels) throw new AppError('VALIDATION','The selected image exceeds the 4 megapixel limit');
  // Canvas crops are 8-bit RGB/RGBA, non-interlaced. Bound inflation as well as the encoded file size.
  const colorType = bytes[25];
  if (bytes[24] !== 8 || (colorType !== 2 && colorType !== 6) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) throw new AppError('VALIDATION','The region uses an unsupported PNG encoding');
  const idat:Buffer[] = [];
  const fixedChunks:Record<string,number> = {IHDR:13,IEND:0,sRGB:1,gAMA:4,cHRM:32,pHYs:9,cICP:4};
  const seen = new Set<string>();
  let offset = 8,ended = false,header = false;
  let chunkCount = 0;
  while (offset + 12 <= bytes.length) {
    if (++chunkCount > 4096) throw new AppError('VALIDATION','The PNG region contains too many image chunks');
    const length = bytes.readUInt32BE(offset),end = offset + 12 + length;
    if (end > bytes.length) throw new AppError('VALIDATION','The PNG region is incomplete');
    const kind = bytes.toString('ascii',offset + 4,offset + 8);
    // A canvas crop needs no textual, ICC-profile or application metadata. In particular,
    // compressed ancillary chunks must never reach a later decoder outside the IDAT cap.
    if (kind !== 'IDAT' && (!Object.hasOwn(fixedChunks,kind) || length !== fixedChunks[kind] || seen.has(kind))) throw new AppError('VALIDATION','The PNG region contains unsupported or repeated metadata');
    seen.add(kind);
    let crc = 0xffffffff;
    for (let i = offset + 4;i < offset + 8 + length;i++) {
      crc ^= bytes[i]!;
      for (let bit = 0;bit < 8;bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(offset + 8 + length)) throw new AppError('VALIDATION','The PNG region failed its checksum');
    if (kind === 'IHDR') { if (header || offset !== 8) throw new AppError('VALIDATION','The PNG region has an invalid header'); header = true; }
    if (kind === 'IDAT') idat.push(bytes.subarray(offset + 8,offset + 8 + length));
    offset = end;
    if (kind === 'IEND') { if (length !== 0 || end !== bytes.length) throw new AppError('VALIDATION','The PNG region has invalid trailing data'); ended = true;break; }
  }
  if (!ended || idat.length === 0) throw new AppError('VALIDATION','The PNG region has no image data');
  const expected = (width * (colorType === 6 ? 4 : 3) + 1) * height;
  try {
    if (inflateSync(Buffer.concat(idat),{maxOutputLength:expected}).length !== expected) throw new Error('Unexpected scanline data');
  } catch { throw new AppError('VALIDATION','The PNG region could not be decoded within its pixel limit'); }
  return {bytes,width,height};
}

export class CaptureRepository {
  constructor(private readonly db: Db, private readonly notes: NoteRepository,private readonly files:ManagedFiles,private readonly placements:NotePlacementRepository) {}

  private snapshotManuscript(source:CaptureManuscriptSource):ManuscriptSnapshot {
    const row = get(this.db,'SELECT d.*,p.deleted_at AS project_deleted FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=?',source.documentId);
    if (!row || row.deleted_at || row.project_deleted) throw new AppError('NOT_FOUND','The original manuscript is unavailable');
    if (Number(row.revision) !== source.documentRevision) throw new AppError('CONFLICT','The manuscript changed. Reopen it and select the passage again.',{kind:'manuscript_changed'});
    const doc = JSON.parse(row.editor_json as string) as EditorDoc;
    if (!mentionTextBlocks(doc).some(block => block.blockId === source.blockId)) throw new AppError('CONFLICT','The selected manuscript section changed',{kind:'manuscript_changed'});
    const normalize = (s:string) => s.replace(/\s+/g,' ').trim();
    if (!normalize(extractText(doc)).includes(normalize(source.quote))) throw new AppError('CONFLICT','The selected passage does not match the saved manuscript',{kind:'manuscript_changed'});
    return {...source,projectId:row.project_id as string,documentTitle:row.title as string};
  }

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
    let createdImage:string|null = null;
    try { return transaction(this.db, () => {
      const earlier = get(this.db, 'SELECT * FROM note_provenance WHERE project_id = ? AND idempotency_key = ?', req.projectId, req.idempotencyKey);
      if (earlier) {
        if (earlier.payload_hash !== hash) {
          throw new AppError('CONFLICT', 'This save was already used for different text. Close the dialog and start the save again.', { kind: 'idempotency_key_reused' });
        }
        return this.result(earlier, false);
      }
      if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', req.projectId)) throw new AppError('NOT_FOUND', 'The project to save to was not found.');
      const s: CaptureSource = req.source;
      const reading = s.kind === 'reading' ? this.snapshotReading(s) : s.kind === 'assistant' && s.reading ? this.snapshotReading(s.reading)
        : s.kind === 'pdf-region' ? this.snapshotReading({...s,quote:s.extraction.correctedText,prefix:'',suffix:''}) : null;
      const assistant = s.kind === 'assistant' ? this.snapshotAssistant(s.messageId, s.citedChunkIds) : null;
      const manuscript = s.kind === 'manuscript' ? this.snapshotManuscript(s) : null;
      const note = this.notes.create({ projectId: req.projectId, title: req.title, body: req.body, tags: req.tags,adaptation:req.adaptation,purpose:req.purpose ?? (s.kind==='assistant'?'idea':'reference') });
      for (const target of req.placements ?? []) this.placements.add(note.id,target);
      for (const loreId of req.loreIds ?? []) new LinkRepository(this.db).add({type:'note',id:note.id},{type:'lore',id:loreId},'Reference material');
      const id = randomUUID();
      run(this.db,
        `INSERT INTO note_provenance (id,note_id,project_id,idempotency_key,payload_hash,source_kind,book_id,book_title,source_id,book_revision,content_hash,locator_json,quote,prefix,suffix,
           message_id,profile_id,profile_name,model_id,connection_name,destination,cited_json,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, note.id, req.projectId, req.idempotencyKey, hash, s.kind === 'assistant' ? 'assistant' : 'reading',
        reading?.bookId ?? null, reading?.bookTitle ?? '', reading?.sourceId ?? null, reading?.bookRevision ?? null, reading?.contentHash ?? null,
        reading ? JSON.stringify(reading.locator) : null, reading?.quote ?? '', reading?.prefix ?? '', reading?.suffix ?? '',
        assistant?.messageId ?? null, assistant?.profileId ?? null, assistant?.profileName ?? '', assistant?.modelId ?? '', assistant?.connectionName ?? '',
        assistant?.destination ?? null, JSON.stringify(assistant?.citedChunkIds ?? []), now());
      if (manuscript) run(this.db,'INSERT INTO note_capture_details(note_id,kind,snapshot_json) VALUES (?,?,?)',note.id,'manuscript',JSON.stringify(manuscript));
      if (s.kind === 'pdf-region') {
        const image = pngBytes(s.imageDataUrl),imageHash = createHash('sha256').update(image.bytes).digest('hex');
        const path = `originals/${imageHash}/region.png`;
        const existed = this.files.exists(path);
        this.files.storeOriginal(image.bytes,'region.png');
        if (!existed) createdImage = path;
        const snapshot:RegionSnapshot = {rect:s.rect,rotation:s.rotation,extraction:s.extraction};
        run(this.db,'INSERT INTO note_capture_details(note_id,kind,snapshot_json,attachment_path,attachment_hash,attachment_width,attachment_height) VALUES (?,?,?,?,?,?,?)',note.id,'pdf-region',JSON.stringify(snapshot),path,imageHash,image.width,image.height);
      }
      return this.result(get(this.db, 'SELECT * FROM note_provenance WHERE id = ?', id)!, true);
    }); } catch (error) {
      // Files cannot participate in the SQLite transaction. Delete only this failed save's newly created, unreferenced crop.
      if (createdImage && !get(this.db,'SELECT 1 AS x FROM note_capture_details WHERE attachment_path=?',createdImage)) {
        try { this.files.deleteFile(createdImage); } catch { /* Preserve the original failure; no user file is removed. */ }
      }
      throw error;
    }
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

  attachment(noteId:string):CaptureAttachmentView|null {
    if (!isUuid(noteId)) throw new AppError('VALIDATION','Invalid note');
    this.notes.get(noteId,{includeDeleted:true});
    const row = get(this.db,"SELECT * FROM note_capture_details WHERE note_id=? AND kind='pdf-region'",noteId);
    if (!row) return null;
    const hash = row.attachment_hash as string,path = row.attachment_path as string;
    if (!/^[a-f0-9]{64}$/.test(hash) || path !== `originals/${hash}/region.png`) throw new AppError('STORAGE','The saved region path is invalid');
    const abs = this.files.resolve(path);
    if (!this.files.exists(path)) throw new AppError('NOT_FOUND','The saved region image is missing');
    if (statSync(abs).size > CAPTURE_LIMITS.maxImageBytes) throw new AppError('STORAGE','The saved region image exceeds its limit');
    const bytes = readFileSync(abs);
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new AppError('STORAGE','The saved region image failed its integrity check');
    const dataUrl = `data:image/png;base64,${bytes.toString('base64')}`;
    const dimensions = pngBytes(dataUrl);
    return {dataUrl,mimeType:'image/png',width:dimensions.width,height:dimensions.height,sha256:hash};
  }

  private view(row: Row): NoteProvenanceView {
    const noteId = row.note_id as string;
    const projectId = row.project_id as string;
    const extra = get(this.db,'SELECT * FROM note_capture_details WHERE note_id=?',noteId);
    return {
      noteId, projectId, kind: (extra?.kind ?? row.source_kind) as NoteProvenanceView['kind'],
      reading: row.book_id ? this.readingView(row) : null,
      assistant: row.source_kind === 'assistant' ? this.assistantView(row) : null,
      ...(extra?.kind === 'manuscript' ? {manuscript:this.manuscriptView(JSON.parse(extra.snapshot_json as string) as ManuscriptSnapshot)} : {}),
      ...(extra?.kind === 'pdf-region' ? {region:{...JSON.parse(extra.snapshot_json as string) as RegionSnapshot,width:Number(extra.attachment_width),height:Number(extra.attachment_height),attachmentHash:extra.attachment_hash as string}} : {}),
      backTo: { to: 'writing', projectId, tab: 'brainstorm', recordId: noteId },
      createdAt: row.created_at as string
    };
  }

  private manuscriptView(snapshot:ManuscriptSnapshot):ManuscriptProvenanceView {
    const row = get(this.db,'SELECT project_id,title,revision,editor_json,deleted_at FROM documents WHERE id=?',snapshot.documentId);
    const {kind:_kind,...base} = snapshot;
    if (!row || row.deleted_at || !get(this.db,'SELECT id FROM projects WHERE id=? AND deleted_at IS NULL',snapshot.projectId)) {
      const reason = 'The original manuscript is unavailable. The note retains the passage.';
      return {...base,state:'missing',reason,open:{to:'none',why:reason}};
    }
    let blockExists = false;
    try { blockExists = mentionTextBlocks(JSON.parse(row.editor_json as string) as EditorDoc).some(block => block.blockId === snapshot.blockId); } catch { /* stale source */ }
    const stale = Number(row.revision) !== snapshot.documentRevision || !blockExists;
    return {...base,documentTitle:row.title as string,state:stale ? 'stale' : 'ok',reason:stale ? 'The manuscript changed after this passage was saved.' : null,
      open:{to:'writing',projectId:snapshot.projectId,documentId:snapshot.documentId,blockId:snapshot.blockId}};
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
