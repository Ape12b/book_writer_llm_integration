// Conversations are persisted per assistant and place (workspace, imported book or project),
// with delete and clear controls. Earlier turns travel only on an explicitly opted-in request,
// after binding, source-permission and size checks. What was sent with each answer is stored with the message
// ("what was sent" view); when the user revokes a source, the stored passage text of that source is removed from those records.
import { randomUUID } from 'node:crypto';
import {
  AppError, CHAT_LIMITS, isUuid, safeDetail,
  type AnswerCitation, type AnswerStatus, type ChatMessageView, type ChatMode, type ChatPlace, type ChatThreadSummary, type Destination, type SentContext
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';

const STATUSES: readonly AnswerStatus[] = ['complete', 'incomplete', 'failed', 'cancelled', 'no_sources', 'discarded', 'running'];
const asStatus = (v: unknown): AnswerStatus => ((STATUSES as readonly unknown[]).includes(v) ? (v as AnswerStatus) : 'failed');
const parseJson = <T>(s: unknown, fallback: T): T => { try { return typeof s === 'string' ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };

export interface NewMessage {
  role: 'user' | 'assistant';
  text: string;
  status: AnswerStatus;
  note?: string | null;
  error?: { code: string; message: string } | null;
  sent?: SentContext | null;
  citations?: AnswerCitation[];
  unverified?: number[];
  meta?: { mode?: ChatMode; modelId?: string; destination?: Destination };
  proposalId?: string | null;
}
export type MessagePatch = Partial<Omit<NewMessage, 'role'>>;

function rowToMessage(r: Row): ChatMessageView {
  const meta = parseJson<{ mode?: ChatMode; modelId?: string; destination?: Destination }>(r.meta_json, {});
  const err = r.error_code ? { code: r.error_code as string, message: (r.error_message as string | null) ?? '' } : null;
  return {
    id: r.id as string, threadId: r.thread_id as string, seq: Number(r.seq), role: r.role as 'user' | 'assistant', text: r.content as string,
    status: asStatus(r.status), note: (r.note as string | null) ?? null, error: err,
    citations: parseJson<AnswerCitation[]>(r.citations_json, []), unverifiedMarkers: parseJson<number[]>(r.unverified_json, []),
    hasSentContext: r.sent_json !== null && r.sent_json !== undefined, proposalId: (r.proposal_id as string | null) ?? null,
    mode: meta.mode ?? null, modelId: meta.modelId ?? null, destination: meta.destination ?? null, createdAt: r.created_at as string
  };
}

export class ChatRepository {
  constructor(private readonly db: Db) {}

  private threadRow(profileId: string, place: ChatPlace): Row | undefined {
    return get(this.db, 'SELECT * FROM chat_threads WHERE profile_id = ? AND place_kind = ? AND place_id = ?', profileId, place.kind, place.kind==='workspace'?'workspace':place.kind === 'book' ? place.itemId : place.projectId);
  }

  threadId(profileId: string, place: ChatPlace): string | null {
    return (this.threadRow(profileId, place)?.id as string | undefined) ?? null;
  }

  /** The thread of this assistant in this place, created on first use. */
  ensureThread(profileId: string, place: ChatPlace, title: string): string {
    if (!isUuid(profileId)) throw new AppError('VALIDATION', 'Invalid assistant id');
    return transaction(this.db, () => {
      const cur = this.threadRow(profileId, place);
      if (cur) return cur.id as string;
      if (!get(this.db, 'SELECT id FROM assistant_profiles WHERE id = ?', profileId)) throw new AppError('NOT_FOUND', 'Assistant not found');
      const id = randomUUID();
      const ts = now();
      run(this.db, 'INSERT INTO chat_threads (id, profile_id, place_kind, place_id, title, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
        id, profileId, place.kind, place.kind==='workspace'?'workspace':place.kind === 'book' ? place.itemId : place.projectId, title.slice(0, 200), ts, ts);
      return id;
    });
  }

  addMessage(threadId: string, m: NewMessage): string {
    return transaction(this.db, () => {
      const seq = Number(get(this.db, 'SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM chat_messages WHERE thread_id = ?', threadId)?.n ?? 1);
      const id = randomUUID();
      const ts = now();
      run(this.db,
        `INSERT INTO chat_messages (id, thread_id, seq, role, content, status, note, error_code, error_message, sent_json, citations_json, unverified_json, meta_json, proposal_id, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, threadId, seq, m.role, m.text, m.status, m.note ?? null, m.error?.code ?? null, m.error ? safeDetail(m.error.message, [], 500) : null,
        m.sent ? JSON.stringify(m.sent) : null, JSON.stringify(m.citations ?? []), JSON.stringify(m.unverified ?? []), JSON.stringify(m.meta ?? {}), m.proposalId ?? null, ts, ts);
      run(this.db, 'UPDATE chat_threads SET updated_at = ? WHERE id = ?', ts, threadId);
      // Bounded history: the oldest messages beyond the limit are removed.
      run(this.db, 'DELETE FROM chat_messages WHERE thread_id = ? AND seq <= ?', threadId, seq - CHAT_LIMITS.maxMessagesPerThread);
      return id;
    });
  }

  /** Updates an existing message (the running answer). Only the fields given change. */
  updateMessage(id: string, p: MessagePatch): void {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const put = (col: string, v: string | number | null): void => { sets.push(`${col} = ?`); args.push(v); };
    if (p.text !== undefined) put('content', p.text);
    if (p.status !== undefined) put('status', p.status);
    if (p.note !== undefined) put('note', p.note);
    if (p.error !== undefined) { put('error_code', p.error?.code ?? null); put('error_message', p.error ? safeDetail(p.error.message, [], 500) : null); }
    if (p.sent !== undefined) put('sent_json', p.sent ? JSON.stringify(p.sent) : null);
    if (p.citations !== undefined) put('citations_json', JSON.stringify(p.citations));
    if (p.unverified !== undefined) put('unverified_json', JSON.stringify(p.unverified));
    if (p.meta !== undefined) put('meta_json', JSON.stringify(p.meta));
    if (p.proposalId !== undefined) put('proposal_id', p.proposalId);
    if (sets.length === 0) return;
    put('updated_at', now());
    const n = run(this.db, `UPDATE chat_messages SET ${sets.join(', ')} WHERE id = ?`, ...args, id);
    if (n !== 1) throw new AppError('NOT_FOUND', 'Message not found');
  }

  message(id: string): ChatMessageView {
    const r = get(this.db, 'SELECT * FROM chat_messages WHERE id = ?', id);
    if (!r) throw new AppError('NOT_FOUND', 'Message not found');
    return rowToMessage(r);
  }

  messages(threadId: string): ChatMessageView[] {
    return all(this.db, 'SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY seq', threadId).map(rowToMessage);
  }

  sent(messageId: string): SentContext | null {
    const r = get(this.db, 'SELECT sent_json FROM chat_messages WHERE id = ?', messageId);
    return r ? parseJson<SentContext | null>(r.sent_json, null) : null;
  }

  listThreads(profileId?: string): ChatThreadSummary[] {
    const rows = profileId === undefined
      ? all(this.db, `SELECT t.*, p.name AS profile_name, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS n FROM chat_threads t LEFT JOIN assistant_profiles p ON p.id = t.profile_id ORDER BY t.updated_at DESC`)
      : all(this.db, `SELECT t.*, p.name AS profile_name, (SELECT COUNT(*) FROM chat_messages m WHERE m.thread_id = t.id) AS n FROM chat_threads t LEFT JOIN assistant_profiles p ON p.id = t.profile_id WHERE t.profile_id = ? ORDER BY t.updated_at DESC`, profileId);
    return rows.map((r) => ({
      id: r.id as string, profileId: r.profile_id as string, profileName: (r.profile_name as string | null) ?? null, placeKind: r.place_kind as ChatPlace['kind'],
      placeId: r.place_id as string, title: r.title as string, messageCount: Number(r.n), updatedAt: r.updated_at as string
    }));
  }

  deleteThread(id: string): void {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid conversation id');
    if (run(this.db, 'DELETE FROM chat_threads WHERE id = ?', id) !== 1) throw new AppError('NOT_FOUND', 'Conversation not found');
  }

  /** Deletes every conversation (of one assistant, or all). Returns how many. */
  clearAll(profileId?: string): number {
    return profileId === undefined ? run(this.db, 'DELETE FROM chat_threads') : run(this.db, 'DELETE FROM chat_threads WHERE profile_id = ?', profileId);
  }

  /** Startup: an answer that was running when the app stopped keeps its partial text and is marked incomplete. */
  recoverInterrupted(): number {
    return run(this.db,
      `UPDATE chat_messages SET status = 'incomplete', note = 'The app stopped before this answer finished. The text above is what had arrived.', updated_at = ? WHERE status = 'running'`, now());
  }

  /** The user revoked or forgot an approval: the stored text of that source's passages (and attachments) is removed from this assistant's records. */
  purgeSourceText(profileId: string, kind: 'project' | 'libraryItem', targetId: string): number {
    if (!isUuid(profileId) || !isUuid(targetId)) return 0;
    let changed = 0;
    transaction(this.db, () => {
      const rows = all(this.db,
        `SELECT m.id, m.sent_json FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id WHERE t.profile_id = ? AND m.sent_json IS NOT NULL AND m.sent_json LIKE ?`, profileId, `%${targetId}%`);
      for (const r of rows) {
        const s = parseJson<SentContext | null>(r.sent_json, null);
        if (!s) continue;
        let touched = false;
        for (const p of s.passages) if (p.sourceKind === kind && p.sourceTargetId === targetId && !p.removed) { p.text = ''; p.removed = true; touched = true; }
        if (s.attachment && s.attachment.sourceKind === kind && s.attachment.sourceTargetId === targetId && !s.attachment.removed) { s.attachment.text = ''; s.attachment.removed = true; touched = true; }
        for(const ref of s.sourceRefs??[])if(ref.kind===kind&&ref.targetId===targetId&&!ref.removed){ref.removed=true;touched=true;}
        for(const message of s.history?.messages??[])if(message.sourceRefs.some(ref=>ref.kind===kind&&ref.targetId===targetId)&&!message.removed){
          message.text='';message.removed=true;
          for(const ref of message.sourceRefs)if(ref.kind===kind&&ref.targetId===targetId)ref.removed=true;
          touched=true;
        }
        if (touched) { run(this.db, 'UPDATE chat_messages SET sent_json = ? WHERE id = ?', JSON.stringify(s), r.id as string); changed++; }
      }
    });
    return changed;
  }
}
