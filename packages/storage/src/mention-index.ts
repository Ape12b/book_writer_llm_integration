// Persisted lore mention index (NF-02, refinement task 17). DERIVED data only: `document_mention_state`, `mention_index` and `mention_ambiguity` are
// never authoritative content and can be dropped and rebuilt from `documents.editor_json` and `lore_entries` at any time
// (docs/DATA_CONTRACTS.md "Persisted mention index"). The NF-13 contract (`extractMentions`, ids, anchors, matching rules,
// MENTION_CONTRACT_VERSION) is consumed as is: nothing here defines an identity, a rule or an anchor.
//
// Same derived-data pattern as persisted counts (counts.ts), with one difference that drives the design: a count depends on one document only, but
// a DERIVED mention (alias/name match) depends on the whole project's lore. So freshness is judged on three things, not two:
//   fresh = a state row exists AND source_revision == the document's revision AND contract_version == MENTION_CONTRACT_VERSION
//           AND lore_fingerprint == the fingerprint of the project's live lore titles and aliases NOW.
//  * Lore changes need no "mark stale" write. The fingerprint is recomputed from `lore_entries` at every read and every write, so a title or alias
//    edit, a lore create, delete or restore makes EVERY document of the project read stale in the same instant the lore change commits. That is
//    "never wrong-and-fresh" by construction, not by a hook that could be missed. What the lore hook does is only SCHEDULE the reindex
//    (`scheduleReindex`, after commit, coalesced); a crash between commit and the job loses the schedule, not correctness, and the start-up catch-up
//    repairs it.
//  * Reindex after a lore change is asynchronous and batched (cancellable), never synchronous in the lore save: it re-extracts every document of
//    the project (measured in docs/VALIDATION_LOG.md "Refinement task 17"); a lore edit therefore stays instant and the numbers are shown stale
//    (reason `lore`) until the job has gone through the project.
//  * Document writes (`insertDocument`, `DocumentRepository.save`) re-extract that document in the SAME transaction through `recordDocumentMentions`
//    in its own savepoint; its failure does not fail the user's save (the row keeps the older revision and reads stale).
//  * Explicit mentions keep their ids, offsets and text when lore changes (R2.7). Only the derived rows move, and `target_state` of explicit rows is
//    informational: the query recomputes the state from `lore_entries` (a deleted target is `deleted`, an unknown id `missing`).
//  * Soft-deleted documents are not scanned: delete removes the rows of the document (and the scenes deleted with it), restore re-extracts them in
//    the restoring transaction. The query additionally counts only documents that `aggregateManuscript` counts, so stale leftovers could never leak.
import { createHash } from 'node:crypto';
import {
  AppError, DEFAULT_MENTION_LIST, MAX_MENTION_LIST, MENTION_CONTRACT_VERSION, aggregateLoreMentions, aggregateManuscript, buildLoreIndex, classifyMentionIndex,
  extractMentions, isEditorDoc, overallMentionsState,
  type AmbiguityGroup, type CountedDocument, type CountsState, type DocumentKind, type EvidenceKind, type EvidenceScope, type ManuscriptCounts, type DocumentMentionFreshness, type EditorDoc, type LoreAmbiguityItem, type LoreIndex,
  type LoreMentionItem, type LoreMentionList, type LoreMentionListRequest, type LoreMentionsView, type LoreRef, type LoreSummary, type LoreType, type MentionAnchor,
  type MentionGroup, type MentionKind, type PersistedMentionState, type TargetState
} from '@nocturne/domain';
import { type Db, type Row, all, get, now, run, transaction } from './db';

// ---------------------------------------------------------------------------------------------------- lore snapshot

export interface LoreSnapshot {
  /** Hash of the live entries' ids, titles and aliases: exactly the lore data derived matching depends on. */
  fingerprint: string;
  index: LoreIndex;
  /** Live and deleted entries of the project (metadata only). */
  entries: LoreSummary[];
}

function aliasList(s: unknown): string[] {
  try {
    const v = JSON.parse(String(s)) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Reads the project's lore and builds the NF-13 matching index. One read of the lore table; no document is touched. */
export function loadLoreSnapshot(db: Db, projectId: string): LoreSnapshot {
  const rows = all(db, 'SELECT id, title, type, custom_type, aliases_json, deleted_at FROM lore_entries WHERE project_id = ?', projectId);
  const refs: LoreRef[] = [];
  const entries: LoreSummary[] = [];
  for (const r of rows) {
    const deletedAt = (r.deleted_at as string | null) ?? null;
    refs.push({ id: r.id as string, title: r.title as string, aliases: aliasList(r.aliases_json), deletedAt });
    entries.push({ id: r.id as string, title: r.title as string, type: r.type as LoreType, customType: r.custom_type as string, deletedAt });
  }
  const live = refs.filter((e) => e.deletedAt === null).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const h = createHash('sha256');
  for (const e of live) h.update(`${e.id}\u0001${e.title}\u0001${e.aliases.join('\u0002')}\u0003`);
  return { fingerprint: h.digest('hex').slice(0, 32), index: buildLoreIndex(refs), entries };
}

// ---------------------------------------------------------------------------------------------------- writes

export interface DocumentMentionInput { documentId: string; projectId: string; kind: DocumentKind; revision: number; editorJson: EditorDoc }

/** Re-extracts one document and replaces its rows. Plain SQL; the caller owns the transaction and passes the lore snapshot. */
export function writeDocumentMentions(db: Db, d: DocumentMentionInput, snap: LoreSnapshot, ts: string): { mentions: number; ambiguities: number } {
  const ex = extractMentions(d.editorJson, { documentId: d.documentId, revision: d.revision, deletedAt: null }, snap.index);
  run(db, 'DELETE FROM mention_index WHERE document_id = ?', d.documentId);
  run(db, 'DELETE FROM mention_ambiguity WHERE document_id = ?', d.documentId);
  if (ex.mentions.length > 0) {
    const ins = db.prepare(
      `INSERT INTO mention_index (document_id, ord, id, project_id, document_revision, block_id, start_offset, end_offset, kind, lore_id, matched_text, prefix, suffix, target_state, contract_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ex.mentions.forEach((m, i) => ins.run(d.documentId, i, m.id, d.projectId, d.revision, m.anchor.blockId, m.anchor.start, m.anchor.end, m.kind, m.target.loreId, m.matchedText, m.anchor.prefix, m.anchor.suffix, m.targetState, ex.contractVersion));
  }
  if (ex.ambiguities.length > 0) {
    const ins = db.prepare(
      `INSERT INTO mention_ambiguity (document_id, ord, id, project_id, document_revision, block_id, start_offset, end_offset, matched_text, prefix, suffix, candidates_json, contract_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ex.ambiguities.forEach((a, i) => ins.run(d.documentId, i, a.id, d.projectId, d.revision, a.anchor.blockId, a.anchor.start, a.anchor.end, a.matchedText, a.anchor.prefix, a.anchor.suffix, JSON.stringify(a.candidates), ex.contractVersion));
  }
  run(db,
    `INSERT INTO document_mention_state (document_id, project_id, kind, source_revision, contract_version, lore_fingerprint, mention_count, ambiguity_count, computed_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(document_id) DO UPDATE SET project_id=excluded.project_id, kind=excluded.kind, source_revision=excluded.source_revision,
       contract_version=excluded.contract_version, lore_fingerprint=excluded.lore_fingerprint, mention_count=excluded.mention_count,
       ambiguity_count=excluded.ambiguity_count, computed_at=excluded.computed_at`,
    d.documentId, d.projectId, d.kind, d.revision, ex.contractVersion, snap.fingerprint, ex.mentions.length, ex.ambiguities.length, ts);
  return { mentions: ex.mentions.length, ambiguities: ex.ambiguities.length };
}

/** The most recent derived-mention write failures in this process (diagnostics and tests; not persisted). */
export const mentionUpdateErrors: string[] = [];
const noteError = (err: unknown): void => {
  mentionUpdateErrors.push(String(err));
  if (mentionUpdateErrors.length > 20) mentionUpdateErrors.shift();
};

/**
 * Called by the document writers inside their transaction, after the document row is written. Own savepoint: a failure does NOT fail the user's
 * save; the state row keeps the older revision and the read side reports the document stale.
 */
export function recordDocumentMentions(db: Db, d: DocumentMentionInput, ts: string): void {
  try {
    transaction(db, () => { writeDocumentMentions(db, d, loadLoreSnapshot(db, d.projectId), ts); });
  } catch (err) {
    noteError(err);
  }
}

/** Soft delete: the documents are no longer scanned, so their rows go. (A failure only leaves ignorable rows: the query counts live documents only.) */
export function forgetDocumentMentions(db: Db, documentIds: readonly string[]): void {
  try {
    transaction(db, () => {
      for (const id of documentIds) {
        run(db, 'DELETE FROM mention_index WHERE document_id = ?', id);
        run(db, 'DELETE FROM mention_ambiguity WHERE document_id = ?', id);
        run(db, 'DELETE FROM document_mention_state WHERE document_id = ?', id);
      }
    });
  } catch (err) {
    noteError(err);
  }
}

/** Restore: re-extracts the restored documents from their stored bodies, in the restoring transaction (own savepoint, same failure rule as a save). */
export function recordRestoredMentions(db: Db, documentIds: readonly string[]): void {
  const ts = now();
  const snaps = new Map<string, LoreSnapshot>();
  for (const id of documentIds) {
    try {
      transaction(db, () => {
        const r = get(db, 'SELECT id, project_id, kind, editor_json, revision FROM documents WHERE id = ? AND deleted_at IS NULL', id);
        if (!r) return;
        const body = JSON.parse(r.editor_json as string) as unknown;
        if (!isEditorDoc(body)) throw new AppError('STORAGE', 'A document body could not be read while indexing mentions', { documentId: id });
        const projectId = r.project_id as string;
        const snap = snaps.get(projectId) ?? snaps.set(projectId, loadLoreSnapshot(db, projectId)).get(projectId)!;
        writeDocumentMentions(db, { documentId: id, projectId, kind: r.kind as DocumentKind, revision: Number(r.revision), editorJson: body }, snap, ts);
      });
    } catch (err) {
      noteError(err);
    }
  }
}

// ---------------------------------------------------------------------------------------------------- repository

export interface MentionRebuildOutcome {
  projectId: string;
  /** Documents re-extracted (the whole project in mode 'all'; only the ones that were not fresh in mode 'stale'). */
  reindexed: number;
  orphansRemoved: number;
  cancelled: boolean;
  /** True when the pass stopped early because the lore changed under it; the runner starts another pass. */
  restarted: boolean;
}
export interface MentionRebuildOptions {
  mode?: 'all' | 'stale';
  signal?: AbortSignal;
  /** Documents per transaction. Between batches the event loop is yielded and cancellation is checked. */
  batchSize?: number;
  /** Polled between batches; true ends the pass (`restarted`). */
  shouldRestart?: () => boolean;
}

const yieldLoop = (): Promise<void> => new Promise((r) => setImmediate(r));
const LIVE_DOC = `d.deleted_at IS NULL AND (d.parent_id IS NULL OR d.parent_id IN (SELECT id FROM documents WHERE deleted_at IS NULL))`;
const ID_OK = /^[A-Za-z0-9_.-]{1,100}$/;

/** A stored mention row as listed: the public item plus its sort key and entry id (neither is part of LoreMentionItem). */
export type StoredItem = LoreMentionItem & { ord: number; loreId: string };

export interface CountedDoc { title: string; kind: 'chapter' | 'scene'; chapterId: string; actId: string | null; order: number }

/** The live chapters and scenes of the manuscript as the counts include them (the only documents whose mentions are ever listed). */
export function countedDocs(counts: Pick<ManuscriptCounts, 'items'>): Map<string, CountedDoc> {
  const docs = new Map<string, CountedDoc>();
  for (const it of counts.items) {
    if (it.kind === 'chapter') docs.set(it.id, { title: it.title, kind: 'chapter', chapterId: it.id, actId: it.actId, order: it.order });
    else if (it.kind === 'scene') docs.set(it.id, { title: it.title, kind: 'scene', chapterId: it.parentId!, actId: it.actId, order: it.order });
  }
  return docs;
}

function rowToItem(r: Row, d: CountedDoc, targetState: TargetState, freshness: Map<string, DocumentMentionFreshness>): StoredItem {
  const text = r.matched_text as string;
  const anchor: MentionAnchor = {
    documentId: r.document_id as string, documentRevision: Number(r.document_revision), blockId: r.block_id as string,
    start: Number(r.start_offset), end: Number(r.end_offset), quote: text, prefix: r.prefix as string, suffix: r.suffix as string
  };
  return {
    id: r.id as string, kind: r.kind as MentionKind, anchor, matchedText: text, targetState,
    documentId: anchor.documentId, documentTitle: d.title, documentKind: d.kind, chapterId: d.chapterId, actId: d.actId, documentOrder: d.order,
    fresh: freshness.get(anchor.documentId)?.state === 'fresh', ord: Number(r.ord), loreId: r.lore_id as string
  };
}

/** What the evidence resolver reads from the index: see `MentionRepository.readEvidence`. */
export interface EvidenceRead {
  snap: LoreSnapshot;
  counts: ManuscriptCounts;
  freshness: Map<string, DocumentMentionFreshness>;
  state: CountsState;
  /** Matching stored mentions in manuscript order (by id: in the order requested). */
  items: StoredItem[];
  unknownIds: string[];
  targetState: TargetState | null;
  title: string | null;
}

interface Running { done: number; total: number; controller: AbortController; again: boolean; promise: Promise<MentionRebuildOutcome> }

export class MentionRepository {
  private readonly running = new Map<string, Running>();
  private readonly scheduled = new Set<string>();
  private readonly lastError = new Map<string, string>();
  private closed = false;

  constructor(private readonly db: Db) {}

  private assertProject(projectId: string): void {
    if (!get(this.db, 'SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)) throw new AppError('NOT_FOUND', 'Project not found');
  }

  /** Manuscript order of the project's live chapters and scenes, each with the freshness of its stored index. Metadata only; no body is read. */
  private manuscript(projectId: string, snap: LoreSnapshot) {
    const docs = all(this.db,
      `SELECT d.id, d.kind, d.parent_id, d.act_id, d.order_key, d.title, d.revision, d.deleted_at,
              s.source_revision, s.contract_version, s.lore_fingerprint, s.computed_at
       FROM documents d LEFT JOIN document_mention_state s ON s.document_id = d.id WHERE d.project_id = ?`, projectId);
    const stored = new Map<string, PersistedMentionState | null>();
    const counted: CountedDocument[] = docs.map((r) => {
      stored.set(r.id as string, r.source_revision === null || r.source_revision === undefined ? null
        : { sourceRevision: Number(r.source_revision), contractVersion: Number(r.contract_version), loreFingerprint: r.lore_fingerprint as string, computedAt: r.computed_at as string });
      return {
        id: r.id as string, kind: r.kind as DocumentKind, parentId: (r.parent_id as string | null) ?? null, actId: (r.act_id as string | null) ?? null,
        orderKey: r.order_key as string, title: r.title as string, revision: Number(r.revision), deletedAt: (r.deleted_at as string | null) ?? null, ownWords: 0
      };
    });
    const acts = all(this.db, 'SELECT id, position, title, revision, deleted_at FROM acts WHERE project_id = ?', projectId).map((r) => ({
      id: r.id as string, position: Number(r.position), title: r.title as string, revision: Number(r.revision), deletedAt: (r.deleted_at as string | null) ?? null
    }));
    const counts = aggregateManuscript(counted, acts);
    const freshness = new Map<string, DocumentMentionFreshness>();
    let computedAt: string | null = null;
    for (const it of counts.items) {
      if (it.kind === 'act') continue;
      const row = stored.get(it.id) ?? null;
      const f = classifyMentionIndex(row, it.sourceRevision, MENTION_CONTRACT_VERSION, snap.fingerprint);
      freshness.set(it.id, { id: it.id, state: f.state, reason: f.reason, indexedRevision: row ? row.sourceRevision : null, currentRevision: it.sourceRevision, computedAt: row ? row.computedAt : null });
      if (row && (computedAt === null || row.computedAt > computedAt)) computedAt = row.computedAt;
    }
    return { counts, freshness, computedAt };
  }

  /** Per-entry mention counts of a project from the stored index, with the freshness of every counted document. Read-only; never re-extracts. */
  loreMentions(projectId: string): LoreMentionsView {
    this.assertProject(projectId);
    const snap = loadLoreSnapshot(this.db, projectId);
    const { counts, freshness, computedAt } = this.manuscript(projectId, snap);
    const groups: MentionGroup[] = all(this.db,
      'SELECT document_id, lore_id, kind, COUNT(*) AS n FROM mention_index WHERE project_id = ? GROUP BY document_id, lore_id, kind', projectId)
      .map((r) => ({ documentId: r.document_id as string, loreId: r.lore_id as string, kind: r.kind as MentionKind, count: Number(r.n) }));
    const candidateSets = new Map<string, string[]>(); // the same few candidate sets repeat in thousands of rows
    const amb: AmbiguityGroup[] = all(this.db,
      'SELECT document_id, candidates_json, COUNT(*) AS n FROM mention_ambiguity WHERE project_id = ? GROUP BY document_id, candidates_json', projectId)
      .map((r) => {
        const key = r.candidates_json as string;
        let ids = candidateSets.get(key);
        if (!ids) { ids = (JSON.parse(key) as { loreId: string }[]).map((c) => c.loreId); candidateSets.set(key, ids); }
        return { documentId: r.document_id as string, count: Number(r.n), candidateIds: ids };
      });
    const rollup = aggregateLoreMentions(counts, snap.entries, groups, amb);
    const list = [...freshness.values()];
    const stale = list.filter((f) => f.state === 'stale');
    const run_ = this.running.get(projectId);
    return {
      projectId, contractVersion: MENTION_CONTRACT_VERSION, loreFingerprint: snap.fingerprint,
      state: overallMentionsState(list, run_ !== undefined),
      ...rollup,
      countedDocuments: list.length, staleCount: stale.length, staleDocuments: stale, computedAt,
      rebuild: run_ ? { done: run_.done, total: run_.total } : null,
      lastRebuildError: this.lastError.get(projectId) ?? null
    };
  }

  /** The stored mentions behind one entry's count (also for a deleted or missing target), in manuscript order. Read-only. */
  loreMentionList(req: LoreMentionListRequest): LoreMentionList {
    const { projectId, loreId } = req;
    if (typeof loreId !== 'string' || !ID_OK.test(loreId)) throw new AppError('VALIDATION', 'Invalid loreId');
    const kind = req.kind ?? 'all';
    if (kind !== 'all' && kind !== 'explicit' && kind !== 'derived') throw new AppError('VALIDATION', 'Invalid kind');
    const offset = req.offset ?? 0;
    const limit = req.limit ?? DEFAULT_MENTION_LIST;
    if (!Number.isInteger(offset) || offset < 0) throw new AppError('VALIDATION', 'Invalid offset');
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_MENTION_LIST) throw new AppError('VALIDATION', 'Invalid limit');
    this.assertProject(projectId);
    const snap = loadLoreSnapshot(this.db, projectId);
    const { counts, freshness } = this.manuscript(projectId, snap);
    const entry = snap.entries.find((e) => e.id === loreId);
    const targetState: TargetState = !entry ? 'missing' : entry.deletedAt !== null ? 'deleted' : 'live';

    const docs = countedDocs(counts);
    const items = this.collect(projectId, loreId, kind, targetState, docs, freshness);

    const ambiguities: LoreAmbiguityItem[] = [];
    if (targetState === 'live' && kind !== 'explicit') {
      const arows = all(this.db, 'SELECT * FROM mention_ambiguity WHERE project_id = ? AND instr(candidates_json, ?) > 0', projectId, `"loreId":${JSON.stringify(loreId)}`);
      const keyed: (LoreAmbiguityItem & { ord: number })[] = [];
      for (const r of arows) {
        const d = docs.get(r.document_id as string);
        if (!d) continue;
        const text = r.matched_text as string;
        const anchor: MentionAnchor = {
          documentId: r.document_id as string, documentRevision: Number(r.document_revision), blockId: r.block_id as string,
          start: Number(r.start_offset), end: Number(r.end_offset), quote: text, prefix: r.prefix as string, suffix: r.suffix as string
        };
        keyed.push({
          id: r.id as string, anchor, matchedText: text, candidates: JSON.parse(r.candidates_json as string) as LoreAmbiguityItem['candidates'],
          documentId: anchor.documentId, documentTitle: d.title, documentOrder: d.order, fresh: freshness.get(anchor.documentId)?.state === 'fresh', ord: Number(r.ord)
        });
      }
      keyed.sort((a, b) => a.documentOrder - b.documentOrder || a.ord - b.ord);
      for (const k of keyed.slice(0, limit)) { const { ord: _o, ...rest } = k; ambiguities.push(rest); }
    }
    const page = items.slice(offset, offset + limit).map(({ ord: _ord, loreId: _l, ...rest }) => rest);
    return {
      projectId, loreId, targetState, title: entry ? entry.title : null,
      state: overallMentionsState([...freshness.values()], this.running.has(projectId)),
      total: items.length, offset, mentions: page, ambiguities, truncated: offset + page.length < items.length
    };
  }

  /** Stored mentions of one entry (any kind filter), in manuscript order. Rows of documents the counts do not include are never listed. */
  private collect(
    projectId: string, loreId: string, kind: EvidenceKind, targetState: TargetState, docs: Map<string, CountedDoc>, freshness: Map<string, DocumentMentionFreshness>
  ): StoredItem[] {
    const wanted = kind === 'explicit' ? `kind = 'explicit'` : kind === 'derived' ? `kind IN ('alias','name')` : kind === 'alias' ? `kind = 'alias'` : kind === 'name' ? `kind = 'name'` : `1 = 1`;
    const derivedOnly = kind === 'derived' || kind === 'alias' || kind === 'name';
    const rows = targetState === 'live' || !derivedOnly
      ? all(this.db, `SELECT * FROM mention_index WHERE project_id = ? AND lore_id = ? AND ${wanted}`, projectId, loreId)
      : [];
    const items: StoredItem[] = [];
    for (const r of rows) {
      const d = docs.get(r.document_id as string);
      if (!d) continue;
      if (r.kind !== 'explicit' && targetState !== 'live') continue; // a derived row of an entry that is no longer live is stale; never listed as a mention
      items.push(rowToItem(r, d, r.kind === 'explicit' ? targetState : 'live', freshness));
    }
    items.sort((a, b) => a.documentOrder - b.documentOrder || a.ord - b.ord);
    return items;
  }

  /**
   * Input of the evidence resolver (task 18): the stored mentions behind a count, or by id, with the manuscript and the freshness of each document.
   * Read-only, scoped to ONE project (every row is filtered by `project_id`, so another project's ids and entries match nothing). Never re-extracts.
   */
  readEvidence(projectId: string, filter: { ids: readonly string[] } | { loreId: string; kind: EvidenceKind; scope?: EvidenceScope }): EvidenceRead {
    this.assertProject(projectId);
    const snap = loadLoreSnapshot(this.db, projectId);
    const { counts, freshness } = this.manuscript(projectId, snap);
    const docs = countedDocs(counts);
    const state = overallMentionsState([...freshness.values()], this.running.has(projectId));
    if ('ids' in filter) {
      const found = new Map<string, StoredItem>();
      const ids = [...new Set(filter.ids)];
      for (let i = 0; i < ids.length; i += 200) {
        const part = ids.slice(i, i + 200);
        for (const r of all(this.db, `SELECT * FROM mention_index WHERE project_id = ? AND id IN (${part.map(() => '?').join(',')})`, projectId, ...part)) {
          const d = docs.get(r.document_id as string);
          if (!d) continue; // a leftover row of a document that is not live: reported as unknown/missing, never as a mention
          const entry = snap.entries.find((e) => e.id === r.lore_id);
          const ts: TargetState = !entry ? 'missing' : entry.deletedAt !== null ? 'deleted' : 'live';
          if (r.kind !== 'explicit' && ts !== 'live') continue;
          found.set(r.id as string, rowToItem(r, d, r.kind === 'explicit' ? ts : 'live', freshness));
        }
      }
      const items = ids.filter((id) => found.has(id)).map((id) => found.get(id)!);
      return { snap, counts, freshness, state, items, unknownIds: ids.filter((id) => !found.has(id)), targetState: null, title: null };
    }
    const entry = snap.entries.find((e) => e.id === filter.loreId);
    const targetState: TargetState = !entry ? 'missing' : entry.deletedAt !== null ? 'deleted' : 'live';
    let items = this.collect(projectId, filter.loreId, filter.kind, targetState, docs, freshness);
    const sc = filter.scope;
    if (sc) {
      const known = sc.kind === 'act' ? counts.items.some((i) => i.kind === 'act' && i.id === sc.id) : docs.has(sc.id) && (sc.kind === 'document' || docs.get(sc.id)!.kind === 'chapter');
      if (!known) throw new AppError('NOT_FOUND', 'That chapter, scene or act is not in the manuscript of this project');
      items = items.filter((m) => sc.kind === 'document' ? m.documentId === sc.id : sc.kind === 'chapter' ? m.chapterId === sc.id : m.actId === sc.id);
    }
    return { snap, counts, freshness, state, items, unknownIds: [], targetState, title: entry ? entry.title : null };
  }

  // ------------------------------------------------------------------------------------------------ scheduling and rebuild

  /** True when any live document of the project has no fresh index (the lore fingerprint is recomputed now). */
  hasStale(projectId: string): boolean {
    const fp = loadLoreSnapshot(this.db, projectId).fingerprint;
    return Number(get(this.db,
      `SELECT count(*) AS n FROM documents d LEFT JOIN document_mention_state s ON s.document_id = d.id
       WHERE d.project_id = ? AND ${LIVE_DOC}
         AND (s.document_id IS NULL OR s.source_revision <> d.revision OR s.contract_version <> ? OR s.lore_fingerprint <> ?)`,
      projectId, MENTION_CONTRACT_VERSION, fp)!.n) > 0;
  }

  /**
   * Called after a lore change commits (create, title/alias edit, delete, restore). Coalesced: any number of calls in one tick give one job. The
   * documents already read stale (the fingerprint changed), so this only decides WHEN the repair runs. If a rebuild is running for the project it is
   * told to start over, because what it has indexed so far used the older lore.
   */
  scheduleReindex(projectId: string): void {
    if (this.closed) return;
    const r = this.running.get(projectId);
    if (r) { r.again = true; return; }
    if (this.scheduled.has(projectId)) return;
    this.scheduled.add(projectId);
    setImmediate(() => {
      this.scheduled.delete(projectId);
      if (this.closed) return;
      try {
        if (this.hasStale(projectId)) this.startRebuild(projectId, 'stale');
      } catch (err) {
        this.lastError.set(projectId, err instanceof Error ? err.message : String(err));
      }
    });
  }

  /** Starts a rebuild in the background (returns at once). A second request for the same project joins the running one. */
  startRebuild(projectId: string, mode: 'all' | 'stale' = 'all'): 'started' | 'running' {
    if (this.closed) throw new AppError('STORAGE', 'The catalog is closed');
    this.assertProject(projectId);
    if (this.running.has(projectId)) return 'running';
    this.lastError.delete(projectId);
    const controller = new AbortController();
    const entry: Running = { done: 0, total: 0, controller, again: false, promise: undefined as unknown as Promise<MentionRebuildOutcome> };
    this.running.set(projectId, entry);
    entry.promise = this.runPasses(projectId, mode, entry).catch((err: unknown) => {
      this.lastError.set(projectId, err instanceof Error ? err.message : String(err));
      return { projectId, reindexed: 0, orphansRemoved: 0, cancelled: false, restarted: false };
    }).finally(() => { this.running.delete(projectId); });
    return 'started';
  }

  private async runPasses(projectId: string, mode: 'all' | 'stale', entry: Running): Promise<MentionRebuildOutcome> {
    let out: MentionRebuildOutcome | undefined;
    let total = 0;
    for (let pass = 0; pass < 50; pass++) {
      entry.again = false;
      out = await this.rebuild(projectId, { mode: pass === 0 ? mode : 'stale', signal: entry.controller.signal, shouldRestart: () => entry.again }, entry);
      total += out.reindexed;
      if (out.cancelled || (!out.restarted && !entry.again)) break;
    }
    return { ...out!, reindexed: total };
  }

  cancelRebuild(projectId: string): boolean {
    const r = this.running.get(projectId);
    if (!r) return false;
    r.controller.abort();
    return true;
  }

  /** Resolves when no rebuild is running or scheduled (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0 || this.scheduled.size > 0) {
      if (this.scheduled.size > 0) await yieldLoop();
      await Promise.all([...this.running.values()].map((r) => r.promise));
    }
  }

  /**
   * Startup and contract-version catch-up: one project at a time, in the background, every project that has any live document without a fresh
   * index. "Marking stale first" is inherent: a row with another contract version or lore fingerprint already reads stale, so nothing shows fresh
   * in between. Also fills the index after the upgrade to migration 16 (every row `missing`).
   */
  async catchUp(): Promise<void> {
    for (const p of all(this.db, 'SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY created_at, id')) {
      if (this.closed) return;
      if (!this.hasStale(p.id as string)) continue;
      this.startRebuild(p.id as string, 'stale');
      await this.running.get(p.id as string)?.promise;
    }
  }

  /** Stops running rebuilds and refuses new ones. Called before the database is closed. */
  dispose(): void {
    this.closed = true;
    for (const r of this.running.values()) r.controller.abort();
  }

  /**
   * Re-extracts documents of a project in batches (each batch one transaction with one lore snapshot, the event loop yielded and cancellation
   * checked between batches). Finished batches stay, the rest stays stale. Idempotent: the same documents and lore give the same rows (only
   * `computed_at` moves; mention ids are deterministic). A save during a rebuild is safe: each document is read at its current revision inside the
   * batch transaction. Only live documents are scanned. A completed pass deletes rows of documents that are no longer live.
   */
  async rebuild(projectId: string, options: MentionRebuildOptions = {}, progress?: { done: number; total: number }): Promise<MentionRebuildOutcome> {
    const mode = options.mode ?? 'all';
    const batch = Math.max(1, options.batchSize ?? 25);
    const fp = loadLoreSnapshot(this.db, projectId).fingerprint;
    const listed = all(this.db,
      `SELECT d.id, d.revision, s.source_revision, s.contract_version, s.lore_fingerprint
       FROM documents d LEFT JOIN document_mention_state s ON s.document_id = d.id WHERE d.project_id = ? AND ${LIVE_DOC} ORDER BY d.id`, projectId);
    const isFresh = (r: Row): boolean => r.source_revision !== null && r.source_revision !== undefined
      && classifyMentionIndex({ sourceRevision: Number(r.source_revision), contractVersion: Number(r.contract_version), loreFingerprint: r.lore_fingerprint as string, computedAt: '' },
        Number(r.revision), MENTION_CONTRACT_VERSION, fp).state === 'fresh';
    const todo = (mode === 'all' ? listed : listed.filter((r) => !isFresh(r))).map((r) => r.id as string);
    if (progress) { progress.total = todo.length; progress.done = 0; }
    const outcome: MentionRebuildOutcome = { projectId, reindexed: 0, orphansRemoved: 0, cancelled: false, restarted: false };
    for (let i = 0; i < todo.length; i += batch) {
      if (this.closed || options.signal?.aborted) { outcome.cancelled = true; return outcome; }
      if (options.shouldRestart?.()) { outcome.restarted = true; return outcome; }
      const ids = todo.slice(i, i + batch);
      transaction(this.db, () => {
        const snap = loadLoreSnapshot(this.db, projectId);
        const ts = now();
        for (const id of ids) {
          const r = get(this.db, `SELECT d.id, d.kind, d.editor_json, d.revision FROM documents d WHERE d.id = ? AND ${LIVE_DOC}`, id);
          if (!r) continue;
          const body = JSON.parse(r.editor_json as string) as unknown;
          if (!isEditorDoc(body)) throw new AppError('STORAGE', 'A document body could not be read while indexing mentions', { documentId: id });
          writeDocumentMentions(this.db, { documentId: id, projectId, kind: r.kind as DocumentKind, revision: Number(r.revision), editorJson: body }, snap, ts);
          outcome.reindexed++;
        }
      });
      if (progress) progress.done = Math.min(todo.length, i + ids.length);
      await yieldLoop();
    }
    if (this.closed || options.signal?.aborted) { outcome.cancelled = true; return outcome; }
    if (options.shouldRestart?.()) { outcome.restarted = true; return outcome; }
    const live = `SELECT d.id FROM documents d WHERE d.project_id = ? AND ${LIVE_DOC}`;
    for (const t of ['mention_index', 'mention_ambiguity', 'document_mention_state'])
      outcome.orphansRemoved += run(this.db, `DELETE FROM ${t} WHERE project_id = ? AND document_id NOT IN (${live})`, projectId, projectId);
    return outcome;
  }
}
