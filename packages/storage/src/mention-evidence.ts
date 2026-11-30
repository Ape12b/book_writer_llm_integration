// Evidence resolver implementation (NF-02, refinement task 18). The CONTRACT (types, mapping rules, excerpt bounds, targets) is
// `packages/domain/src/mention-evidence.ts`; this file only owns the database access that the contract must not have:
//   1. read the stored mentions behind a count from the derived index (`MentionRepository.readEvidence`; counting and indexing are not touched),
//   2. read the CURRENT body of each document on the requested page (one read per document, never the whole project),
//   3. hand both to the pure `resolveEvidence`, which runs NF-13 `resolveAnchor` against that current body.
// Read-only: it never writes, re-indexes or repairs anything. Every query is scoped by project id, so ids, entries, documents and scopes of another
// project match nothing (an id from another project is reported as unknown, a scope from another project as not found); no title, text or
// existence of another project's data is revealed.
import {
  DEFAULT_EVIDENCE_PAGE, NO_LOCATION, evidenceBack, isEditorDoc, isEvidenceByIds, locationLabel, missingEvidence, parseEvidenceRequest, parseMentionId, resolveEvidence,
  type AnchorDocument, type EvidenceBack, type EvidenceKind, type EvidenceLocation, type EvidenceResolver, type EvidenceScope, type ManuscriptCounts, type MentionEvidenceItem,
  type MentionEvidencePage, type MentionEvidenceRequest, type StoredEvidence
} from '@nocturne/domain';
import { type Db, get } from './db';
import type { EvidenceRead, MentionRepository, StoredItem } from './mention-index';

const EMPTY_BODY = { type: 'doc' as const, content: [] };

/** Act, chapter and scene of every live document, as the counts (which use `orderManuscript`) number them. */
function locations(counts: Pick<ManuscriptCounts, 'items'>): Map<string, EvidenceLocation> {
  const acts = new Map(counts.items.filter((i) => i.kind === 'act').map((i) => [i.id, { id: i.id, title: i.title }]));
  const chapters = new Map<string, { id: string; title: string; number: number; actId: string | null; order: number }>();
  const out = new Map<string, EvidenceLocation>();
  let chapterNo = 0;
  const sceneNo = new Map<string, number>();
  for (const it of counts.items) {
    if (it.kind === 'chapter') {
      chapterNo++;
      const c = { id: it.id, title: it.title, number: chapterNo, actId: it.actId, order: it.order };
      chapters.set(it.id, c);
      const loc: EvidenceLocation = { act: it.actId ? acts.get(it.actId) ?? null : null, chapter: { id: c.id, title: c.title, number: c.number }, scene: null, order: it.order, label: '' };
      out.set(it.id, { ...loc, label: locationLabel(loc) });
    } else if (it.kind === 'scene') {
      const c = chapters.get(it.parentId!);
      if (!c) continue;
      const n = (sceneNo.get(c.id) ?? 0) + 1;
      sceneNo.set(c.id, n);
      const loc: EvidenceLocation = { act: c.actId ? acts.get(c.actId) ?? null : null, chapter: { id: c.id, title: c.title, number: c.number }, scene: { id: it.id, title: it.title, number: n }, order: it.order, label: '' };
      out.set(it.id, { ...loc, label: locationLabel(loc) });
    }
  }
  return out;
}

export class MentionEvidenceResolver implements EvidenceResolver {
  constructor(private readonly db: Db, private readonly mentions: MentionRepository) {}

  resolve(raw: MentionEvidenceRequest): MentionEvidencePage {
    const req = parseEvidenceRequest(raw);
    const { projectId } = req;
    const bodies = new Map<string, AnchorDocument | null>(); // one read of the current body per document and call
    if (isEvidenceByIds(req)) {
      const read = this.mentions.readEvidence(projectId, { ids: req.mentionIds });
      const where = locations(read.counts);
      const found = new Map(read.items.map((i) => [i.id, i]));
      const unknown: string[] = [];
      const items: MentionEvidenceItem[] = [];
      for (const id of req.mentionIds) {
        const m = found.get(id);
        if (m) {
          const title = read.snap.entries.find((e) => e.id === m.loreId)?.title ?? null;
          items.push(this.map(projectId, read, where, bodies, m, evidenceBack(projectId, title, m.loreId, m.kind, null)));
          continue;
        }
        // Not indexed: it is "missing" only when the id names a document of THIS project that is in Recently deleted; otherwise it is just unknown
        // (an id of another project, an edited-away offset, a made-up id are not told apart, so nothing about other data is revealed).
        const p = parseMentionId(id);
        const doc = p && p.kind !== 'ambiguous' ? this.documentRow(projectId, p.documentId) : null;
        if (p && p.kind !== 'ambiguous' && doc?.deleted) items.push(missingEvidence({ ...p, kind: p.kind }, { id: doc.id, title: doc.title, kind: doc.kind }, projectId, evidenceBack(projectId, null, p.loreId, p.kind, null), id));
        else unknown.push(id);
      }
      return { projectId, loreId: null, title: null, targetState: null, state: read.state, total: items.length, offset: 0, items, unknownIds: unknown, truncated: false };
    }
    const kind: EvidenceKind = req.kind ?? 'all';
    const scope: EvidenceScope | null = req.scope ?? null;
    const offset = req.offset ?? 0;
    const limit = req.limit ?? DEFAULT_EVIDENCE_PAGE;
    const read = this.mentions.readEvidence(projectId, { loreId: req.loreId, kind, ...(scope ? { scope } : {}) });
    const where = locations(read.counts);
    const back = evidenceBack(projectId, read.title, req.loreId, kind, scope);
    const page = read.items.slice(offset, offset + limit);
    return {
      projectId, loreId: req.loreId, title: read.title, targetState: read.targetState, state: read.state,
      total: read.items.length, offset, items: page.map((m) => this.map(projectId, read, where, bodies, m, back)), unknownIds: [],
      truncated: offset + page.length < read.items.length
    };
  }

  private map(projectId: string, read: EvidenceRead, where: Map<string, EvidenceLocation>, bodies: Map<string, AnchorDocument | null>, m: StoredItem, back: EvidenceBack): MentionEvidenceItem {
    const fr = read.freshness.get(m.documentId);
    const stored: StoredEvidence = {
      mentionId: m.id, mentionKind: m.kind, loreId: m.loreId, targetState: m.targetState, matchedText: m.matchedText, anchor: m.anchor,
      document: { id: m.documentId, title: m.documentTitle, kind: m.documentKind },
      location: where.get(m.documentId) ?? { ...NO_LOCATION, label: m.documentTitle },
      index: { fresh: fr?.state === 'fresh', reason: fr?.reason ?? null, indexedRevision: fr?.indexedRevision ?? null, currentRevision: fr?.currentRevision ?? null }
    };
    let cur = bodies.get(m.documentId);
    if (cur === undefined) { cur = this.current(projectId, m.documentId); bodies.set(m.documentId, cur); }
    return resolveEvidence(stored, cur, projectId, back);
  }

  /** The document body as it is now, with effective deletion (the document or its chapter in Recently deleted). Null when the row does not exist in the project. */
  private current(projectId: string, documentId: string): AnchorDocument | null {
    const r = get(this.db,
      `SELECT d.id, d.revision, d.deleted_at, d.editor_json, p.deleted_at AS parent_deleted
       FROM documents d LEFT JOIN documents p ON p.id = d.parent_id WHERE d.id = ? AND d.project_id = ?`, documentId, projectId);
    if (!r) return null;
    let body: unknown = null;
    try { body = JSON.parse(r.editor_json as string); } catch { body = null; }
    return {
      documentId: r.id as string, revision: Number(r.revision), deletedAt: ((r.deleted_at ?? r.parent_deleted) as string | null) ?? null,
      editorJson: isEditorDoc(body) ? body : EMPTY_BODY
    };
  }

  private documentRow(projectId: string, documentId: string): { id: string; title: string; kind: 'chapter' | 'scene'; deleted: boolean } | null {
    const r = get(this.db,
      `SELECT d.id, d.title, d.kind, d.deleted_at, p.deleted_at AS parent_deleted
       FROM documents d LEFT JOIN documents p ON p.id = d.parent_id WHERE d.id = ? AND d.project_id = ?`, documentId, projectId);
    if (!r) return null;
    return { id: r.id as string, title: r.title as string, kind: r.kind as 'chapter' | 'scene', deleted: (r.deleted_at ?? r.parent_deleted) != null };
  }
}