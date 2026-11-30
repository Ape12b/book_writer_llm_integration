// Evidence resolver contract (NF-02, task 18): excerpt bounds, mapping of NF-13 anchor resolution to evidence and navigation targets, request validation.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  EVIDENCE_CONTEXT, EVIDENCE_MAX_MATCH, MAX_EVIDENCE_IDS, buildExcerpt, evidenceBack, indexedExcerpt, locationLabel, missingEvidence, parseEvidenceRequest, parseMentionId, resolveEvidence,
  type AnchorDocument, type EditorDoc, type MentionAnchor, type StoredEvidence
} from './index';

const para = (id: string, text: string) => ({ type: 'paragraph', attrs: { id }, content: [{ type: 'text', text }] });
const docOf = (...c: ReturnType<typeof para>[]): EditorDoc => ({ type: 'doc', content: c });
const projectId = randomUUID();
const documentId = randomUUID();
const back = evidenceBack(projectId, 'Mira Vale', 'lore-1', 'explicit');

function stored(block: string, quote: string, at: number, rev = 1): StoredEvidence {
  const anchor: MentionAnchor = {
    documentId, documentRevision: rev, blockId: 'p1', start: at, end: at + quote.length, quote,
    prefix: block.slice(Math.max(0, at - 32), at), suffix: block.slice(at + quote.length, at + quote.length + 32)
  };
  return {
    mentionId: `m2:e:${documentId}:p1:${at}-${at + quote.length}:lore-1`, mentionKind: 'explicit', loreId: 'lore-1', targetState: 'live', matchedText: quote, anchor,
    document: { id: documentId, title: 'Dusk', kind: 'scene' }, location: { act: null, chapter: { id: 'c', title: 'Arrival', number: 1 }, scene: { id: documentId, title: 'Dusk', number: 1 }, order: 2, label: 'Arrival › Dusk' },
    index: { fresh: true, reason: null, indexedRevision: rev, currentRevision: rev }
  };
}
const now = (text: string, revision = 1, deletedAt: string | null = null): AnchorDocument => ({ documentId, revision, deletedAt, editorJson: docOf(para('p1', text)) });

describe('buildExcerpt', () => {
  it('keeps the match whole and at most EVIDENCE_CONTEXT characters on each side, saying that there is more', () => {
    const text = 'word '.repeat(100) + 'Mira Vale' + ' word'.repeat(100);
    const at = text.indexOf('Mira Vale');
    const x = buildExcerpt(text, at, at + 9, 'current');
    expect(x.match).toBe('Mira Vale');
    expect(x.before.length).toBeLessThanOrEqual(EVIDENCE_CONTEXT);
    expect(x.after.length).toBeLessThanOrEqual(EVIDENCE_CONTEXT);
    expect(x).toMatchObject({ moreBefore: true, moreAfter: true, source: 'current' });
    expect(x.before.startsWith('word') || x.before.startsWith('ord')).toBe(true);
  });

  it('has no ellipsis flags when the whole block fits, and clamps offsets to the text', () => {
    expect(buildExcerpt('Hi Mira.', 3, 7, 'current')).toEqual({ before: 'Hi ', match: 'Mira', after: '.', moreBefore: false, moreAfter: false, source: 'current' });
    expect(buildExcerpt('abc', 2, 99, 'current').match).toBe('c');
    expect(buildExcerpt('abc', -5, 1, 'current').match).toBe('a');
  });

  it('cuts an over-long match and never splits a surrogate pair', () => {
    const long = 'x'.repeat(EVIDENCE_MAX_MATCH + 50);
    expect(buildExcerpt(long, 0, long.length, 'current').match.length).toBe(EVIDENCE_MAX_MATCH);
    const emoji = '🦉'.repeat(120);
    const x = buildExcerpt(emoji, 100, 104, 'current', 11);
    for (const part of [x.before, x.match, x.after]) expect(/[\uD800-\uDBFF]$/.test(part) || /^[\uDC00-\uDFFF]/.test(part)).toBe(false);
  });

  it('labels the indexed text as indexed and reports that context may continue', () => {
    const block = 'a'.repeat(40) + 'Mira' + 'b'.repeat(40);
    const x = indexedExcerpt(stored(block, 'Mira', 40).anchor);
    expect(x).toMatchObject({ match: 'Mira', source: 'indexed', moreBefore: true, moreAfter: true });
  });
});

describe('resolveEvidence', () => {
  const block = 'The lamp: Mira Vale lit it.';
  const s = stored(block, 'Mira Vale', 10);

  it('ok: current excerpt, passage target at the stored offsets, no notice', () => {
    const r = resolveEvidence(s, now(block), projectId, back);
    expect(r.resolution).toMatchObject({ state: 'ok', blockId: 'p1', start: 10, end: 19 });
    expect(r.excerpt).toMatchObject({ before: 'The lamp: ', match: 'Mira Vale', after: ' lit it.', source: 'current' });
    expect(r.target).toMatchObject({ kind: 'passage', documentId, blockId: 'p1', start: 10, end: 19, quote: 'Mira Vale', notice: null });
    expect(r.target.route).toBe(`/writing/${projectId}/manuscript`);
    expect(r.target.back.route).toBe(`/tower/${projectId}`);
  });

  it('moved: an edit earlier in the block gives the new offsets and says it moved', () => {
    const r = resolveEvidence(s, now('Soon. ' + block, 2), projectId, back);
    expect(r.resolution).toMatchObject({ state: 'moved', start: 16, end: 25 });
    expect(r.target).toMatchObject({ kind: 'passage', start: 16, end: 25 });
    expect(r.target.notice).toMatch(/moved/);
    expect(r.excerpt?.source).toBe('current');
  });

  it('stale (changed): no highlight, a document target with a notice, and the INDEXED text labelled as such', () => {
    const r = resolveEvidence(s, now('The lamp: someone lit it.', 2), projectId, back);
    expect(r.resolution).toMatchObject({ state: 'stale', reason: 'changed' });
    expect(r.target).toMatchObject({ kind: 'document', documentId });
    expect(r.target.blockId).toBeUndefined();
    expect(r.target.notice).toMatch(/changed/);
    expect(r.excerpt).toMatchObject({ source: 'indexed', match: 'Mira Vale' });
  });

  it('stale (ambiguous): never picks one of several equal places', () => {
    const r = resolveEvidence(s, now('Hi. ' + block + block, 2), projectId, back);
    expect(r.resolution).toMatchObject({ state: 'stale', reason: 'ambiguous', candidates: 2 });
    expect(r.target.kind).toBe('document');
    expect(r.target.start).toBeUndefined();
    expect(r.target.notice).toMatch(/2 times/);
  });

  it('missing: a deleted or absent document has no target to open', () => {
    for (const cur of [null, now(block, 2, '2026-01-01T00:00:00.000Z')]) {
      const r = resolveEvidence(s, cur, projectId, back);
      expect(r.resolution.state).toBe('missing');
      expect(r.target).toMatchObject({ kind: 'none', documentId: null, route: null });
      expect(r.document?.deleted).toBe(true);
    }
  });

  it('reports the index freshness next to the resolution without hiding either', () => {
    const r = resolveEvidence({ ...s, index: { fresh: false, reason: 'revision', indexedRevision: 1, currentRevision: 2 } }, now('Soon. ' + block, 2), projectId, back);
    expect(r.index).toEqual({ fresh: false, reason: 'revision', indexedRevision: 1, currentRevision: 2 });
    expect(r.resolution.state).toBe('moved');
  });
});

describe('ids, labels and requests', () => {
  it('parses the NF-13 mention id format and rejects anything else', () => {
    const id = `m2:e:${documentId}:path-0.1:5-9:lore-1`;
    expect(parseMentionId(id)).toEqual({ contractVersion: 2, kind: 'explicit', documentId, blockId: 'path-0.1', start: 5, end: 9, loreId: 'lore-1' });
    expect(parseMentionId(`m2:x:${documentId}:p1:5-9`)).toMatchObject({ kind: 'ambiguous', loreId: null });
    for (const bad of ['', 'nope', `m2:e:not-a-uuid:p1:5-9:l`, `m2:q:${documentId}:p1:5-9:l`, `m2:e:${documentId}:p1:5:l`]) expect(parseMentionId(bad)).toBeNull();
  });

  it('builds readable location labels', () => {
    expect(locationLabel({ act: { id: 'a', title: 'First Act' }, chapter: { id: 'c', title: 'Arrival', number: 1 }, scene: { id: 's', title: 'Dusk', number: 1 } })).toBe('First Act › Arrival › Dusk');
    expect(locationLabel({ act: null, chapter: { id: 'c', title: 'Arrival', number: 1 }, scene: null })).toBe('Arrival (chapter text)');
  });

  it('missingEvidence says the document is deleted and offers no navigation', () => {
    const p = parseMentionId(`m2:e:${documentId}:p1:5-9:lore-1`)!;
    const r = missingEvidence({ ...p, kind: 'explicit' }, { id: documentId, title: 'Gone', kind: 'scene' }, projectId, back, 'x');
    expect(r).toMatchObject({ targetState: null, excerpt: null, resolution: { state: 'missing' }, target: { kind: 'none' }, location: { label: 'Gone (deleted)' } });
  });

  it('validates requests: ids or an entry (not both), bounded ids, kinds, scopes, paging', () => {
    const ok = [
      { projectId, mentionIds: ['a:b', 'a:b'] },
      { projectId, loreId: 'lore-1' },
      { projectId, loreId: 'lore-1', kind: 'alias', scope: { kind: 'chapter', id: documentId }, offset: 0, limit: 200 }
    ];
    expect(parseEvidenceRequest(ok[0])).toEqual({ projectId, mentionIds: ['a:b'] });
    for (const r of ok.slice(1)) expect(() => parseEvidenceRequest(r)).not.toThrow();
    const bad: unknown[] = [
      null, [], {}, { projectId: 'x', loreId: 'a' }, { projectId }, { projectId, loreId: '../x' }, { projectId, loreId: 'a', mentionIds: ['a'] }, { projectId, mentionIds: [] },
      { projectId, mentionIds: Array.from({ length: MAX_EVIDENCE_IDS + 1 }, (_, i) => `id${i}`) }, { projectId, mentionIds: ['has space'] }, { projectId, mentionIds: [7] },
      { projectId, loreId: 'a', kind: 'everything' }, { projectId, loreId: 'a', scope: { kind: 'book', id: documentId } }, { projectId, loreId: 'a', scope: { kind: 'act', id: 'nope' } },
      { projectId, loreId: 'a', offset: -1 }, { projectId, loreId: 'a', limit: 0 }, { projectId, loreId: 'a', limit: 201 }, { projectId, loreId: 'a', limit: 1.5 }
    ];
    for (const r of bad) expect(() => parseEvidenceRequest(r), JSON.stringify(r)).toThrow(/Invalid|either/);
  });
});
