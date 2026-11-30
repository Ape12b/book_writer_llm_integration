// Evidence resolver (NF-02, refinement task 18) over a real store: a stored mention is re-found in the document as it is NOW. Ok, moved (edit earlier in
// the block), stale (changed), stale (ambiguous), missing (document deleted), a stale index row shown as stale, paging, bounds and project scoping.
// The index is made out of date the way a missed update would leave it (a body written without its same-transaction re-extraction), because a normal save
// re-indexes the document in the same transaction and its old ids disappear.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EVIDENCE_CONTEXT, MAX_EVIDENCE_PAGE, mentionNode, type EditorDoc, type EditorNode, type MentionEvidenceItem } from '@nocturne/domain';
import type { Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, newStore } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const para = (id: string, ...c: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });

async function world() {
  const { store } = newStore();
  const created = store.projects.create({ title: 'The Lantern Gate' });
  const projectId = created.project.id;
  const act = store.acts.create(projectId, 'First Act');
  const mira = store.lore.create({ projectId, type: 'character', title: 'Mira Vale', aliases: ['Sparrow'] });
  const ch = store.documents.create({ projectId, kind: 'chapter', parentId: null, actId: act.id, title: 'Arrival', editorJson: docOf(para('c1', 'The Lantern Gate was shut; Mira Vale waited.')) });
  const scene = store.documents.create({ projectId, kind: 'scene', parentId: ch.id, title: 'Dusk', editorJson: docOf(para('d1', 'The lamp: ', mentionNode(mira.id, 'Mira Vale'), ' lit it.'), para('d2', 'Later, Sparrow smiled.')) });
  await store.mentions.whenIdle();
  return { store, projectId, mira, ch, scene, act };
}
type World = Awaited<ReturnType<typeof world>>;

const evidence = (w: World, over: Record<string, unknown> = {}) => w.store.mentionEvidence.resolve({ projectId: w.projectId, loreId: w.mira.id, ...over } as never);
const explicitId = (w: World) => evidence(w, { kind: 'explicit' }).items[0]!.mentionId;
const byKind = (items: MentionEvidenceItem[], k: string) => items.find((i) => i.mentionKind === k)!;

/** Writes a new body the way a missed same-transaction update would: revision moves on, the index rows stay as they were. */
function editBehindTheIndex(s: Store, documentId: string, body: EditorDoc): void {
  s.db.prepare('UPDATE documents SET editor_json = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(body), documentId);
}

describe('resolution against the current document', () => {
  it('ok: excerpt from the current text, location in manuscript order with act, chapter and scene, a passage target and the way back', async () => {
    const w = await world();
    const r = evidence(w);
    expect(r).toMatchObject({ loreId: w.mira.id, title: 'Mira Vale', targetState: 'live', state: 'fresh', total: 3, truncated: false, unknownIds: [] });
    expect(r.items.map((i) => i.mentionKind)).toEqual(['name', 'explicit', 'alias']); // chapter text, scene explicit, scene alias: manuscript order
    const ex = byKind(r.items, 'explicit');
    expect(ex.resolution).toMatchObject({ state: 'ok', blockId: 'd1', start: 10, end: 19 });
    expect(ex.excerpt).toEqual({ before: 'The lamp: ', match: 'Mira Vale', after: ' lit it.', moreBefore: false, moreAfter: false, source: 'current' });
    expect(ex.location).toMatchObject({ act: { title: 'First Act' }, chapter: { title: 'Arrival', number: 2 }, scene: { title: 'Dusk', number: 1 }, label: 'First Act › Arrival › Dusk' });
    expect(byKind(r.items, 'name').location.label).toBe('First Act › Arrival (chapter text)');
    expect(ex.index).toMatchObject({ fresh: true, reason: null, indexedRevision: 1, currentRevision: 1 });
    expect(ex.target).toMatchObject({ kind: 'passage', documentId: w.scene.id, blockId: 'd1', start: 10, end: 19, quote: 'Mira Vale', notice: null, route: `/writing/${w.projectId}/manuscript` });
    expect(ex.target.back).toMatchObject({ route: `/tower/${w.projectId}`, loreId: w.mira.id, kind: 'all' });
    expect(ex.target.back.label).toContain('Mira Vale');
    w.store.close();
  });

  it('moved: an edit earlier in the block finds the passage again with new offsets, and the index row reads stale', async () => {
    const w = await world();
    const id = explicitId(w);
    editBehindTheIndex(w.store, w.scene.id, docOf(para('d1', 'Soon after. The lamp: ', mentionNode(w.mira.id, 'Mira Vale'), ' lit it.'), para('d2', 'Later, Sparrow smiled.')));
    const r = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [id] });
    const it = r.items[0]!;
    expect(it.resolution).toMatchObject({ state: 'moved', blockId: 'd1', start: 22, end: 31 });
    expect(it.target).toMatchObject({ kind: 'passage', start: 22, end: 31, quote: 'Mira Vale' });
    expect(it.target.notice).toMatch(/moved/);
    expect(it.excerpt).toMatchObject({ match: 'Mira Vale', source: 'current', before: 'Soon after. The lamp: ' });
    expect(it.index).toMatchObject({ fresh: false, reason: 'revision', indexedRevision: 1, currentRevision: 2 });
    expect(r.state).toBe('partiallyStale');
    w.store.close();
  });

  it('stale (changed): the passage is gone; no highlight, the document opens with a notice, and the indexed text is labelled as indexed', async () => {
    const w = await world();
    const id = explicitId(w);
    editBehindTheIndex(w.store, w.scene.id, docOf(para('d1', 'The lamp: someone lit it.'), para('d2', 'Later, Sparrow smiled.')));
    const it = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [id] }).items[0]!;
    expect(it.resolution).toMatchObject({ state: 'stale', reason: 'changed' });
    expect(it.target).toMatchObject({ kind: 'document', documentId: w.scene.id });
    expect(it.target.blockId).toBeUndefined();
    expect(it.target.notice).toMatch(/changed/);
    expect(it.excerpt).toMatchObject({ source: 'indexed', match: 'Mira Vale' });
    w.store.close();
  });

  it('stale (ambiguous): a repeated passage is never resolved to one of its copies', async () => {
    const w = await world();
    const id = explicitId(w);
    editBehindTheIndex(w.store, w.scene.id, docOf(para('d1', 'Again. The lamp: Mira Vale lit it.The lamp: Mira Vale lit it.'), para('d2', 'Later.')));
    const it = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [id] }).items[0]!;
    expect(it.resolution).toMatchObject({ state: 'stale', reason: 'ambiguous', candidates: 2 });
    expect(it.target).toMatchObject({ kind: 'document' });
    expect(it.target.start).toBeUndefined();
    expect(it.target.notice).toMatch(/2 times/);
    w.store.close();
  });

  it('missing: a document in Recently deleted is reported missing by id (with its title) and offers nothing to open; its counted mentions are gone', async () => {
    const w = await world();
    const id = explicitId(w);
    w.store.documents.softDelete(w.scene.id);
    const r = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [id] });
    expect(r.unknownIds).toEqual([]);
    expect(r.items[0]).toMatchObject({ resolution: { state: 'missing' }, target: { kind: 'none', documentId: null, route: null }, document: { title: 'Dusk', deleted: true }, excerpt: null });
    expect(evidence(w).items.map((i) => i.mentionKind)).toEqual(['name']); // counts and evidence agree: only the chapter text remains
    expect(evidence(w, { kind: 'explicit' }).total).toBe(0);
    w.store.close();
  });

  it('missing: a leftover index row of a document that was deleted without clearing it is shown as missing, never as a passage', async () => {
    const w = await world();
    const id = explicitId(w);
    w.store.db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', w.scene.id);
    const r = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [id] });
    expect(r.items[0]).toMatchObject({ resolution: { state: 'missing' }, target: { kind: 'none' } });
    w.store.close();
  });

  it('a lore change makes every row read stale at once (reason lore) while the passages still resolve', async () => {
    const w = await world();
    w.store.lore.update(w.mira.id, w.mira.revision, { aliases: ['Sparrow', 'Lamp Girl'] }); // reindex is scheduled, not yet run
    const r = evidence(w);
    expect(r.items.every((i) => !i.index.fresh && i.index.reason === 'lore')).toBe(true);
    expect(r.items.filter((i) => i.resolution.state === 'ok')).toHaveLength(3);
    await w.store.mentions.whenIdle();
    expect(evidence(w).items.every((i) => i.index.fresh)).toBe(true);
    w.store.close();
  });

  it('an unindexed id of a live document is unknown, not missing', async () => {
    const w = await world();
    const fake = `m2:e:${w.scene.id}:d1:0-4:${w.mira.id}`;
    const r = w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [fake, 'not-an-id'] });
    expect(r).toMatchObject({ items: [], unknownIds: [fake, 'not-an-id'], total: 0 });
    w.store.close();
  });
});

describe('buckets, kinds, paging and bounds', () => {
  it('filters by kind and by chapter or scene bucket the way the counts group them', async () => {
    const w = await world();
    expect(evidence(w, { kind: 'explicit' }).items.map((i) => i.mentionKind)).toEqual(['explicit']);
    expect(evidence(w, { kind: 'alias' }).items.map((i) => i.mentionKind)).toEqual(['alias']);
    expect(evidence(w, { kind: 'name' }).total).toBe(1);
    expect(evidence(w, { kind: 'derived' }).total).toBe(2);
    expect(evidence(w, { scope: { kind: 'document', id: w.ch.id } }).items.map((i) => i.mentionKind)).toEqual(['name']); // the chapter's own text only
    expect(evidence(w, { scope: { kind: 'chapter', id: w.ch.id } }).total).toBe(3); // chapter text and its scene
    expect(evidence(w, { scope: { kind: 'document', id: w.scene.id } }).total).toBe(2);
    expect(evidence(w, { scope: { kind: 'act', id: w.act.id } }).total).toBe(3);
    expect(evidence(w, { kind: 'alias', scope: { kind: 'document', id: w.scene.id } }).items[0]!.excerpt?.match).toBe('Sparrow');
    // The same numbers as the Tower count
    const count = w.store.mentions.loreMentions(w.projectId).entries.find((e) => e.loreId === w.mira.id)!;
    expect([count.explicit, count.alias, count.name, count.total]).toEqual([1, 1, 1, 3]);
    expect(evidence(w).total).toBe(count.total);
    w.store.close();
  });

  it('pages a long list in manuscript order with a stable total, and rejects limits above the maximum', async () => {
    const w = await world();
    const many = docOf(...Array.from({ length: 120 }, (_, i) => para(`b${i}`, `Entry ${i}: `, mentionNode(w.mira.id, 'Mira Vale'), '.')));
    w.store.documents.create({ projectId: w.projectId, kind: 'scene', parentId: w.ch.id, title: 'Many', editorJson: many });
    await w.store.mentions.whenIdle();
    const first = evidence(w, { kind: 'explicit', limit: 50 });
    const second = evidence(w, { kind: 'explicit', limit: 50, offset: 50 });
    const last = evidence(w, { kind: 'explicit', limit: 50, offset: 100 });
    expect([first.total, first.items.length, first.truncated]).toEqual([121, 50, true]);
    expect([second.items.length, second.truncated, last.items.length, last.truncated]).toEqual([50, true, 21, false]);
    const ids = [...first.items, ...second.items, ...last.items].map((i) => i.mentionId);
    expect(new Set(ids).size).toBe(121);
    expect(first.items[0]!.location.scene?.title).toBe('Dusk');
    expect(last.items.at(-1)!.resolution).toMatchObject({ state: 'ok', blockId: 'b119' });
    expect(() => evidence(w, { limit: MAX_EVIDENCE_PAGE + 1 })).toThrow(/limit/);
    expect(() => evidence(w, { offset: -1 })).toThrow(/offset/);
    w.store.close();
  });

  it('bounds the excerpt of a very long paragraph', async () => {
    const w = await world();
    const long = 'word '.repeat(2000);
    w.store.documents.create({ projectId: w.projectId, kind: 'scene', parentId: w.ch.id, title: 'Long', editorJson: docOf(para('L1', long, mentionNode(w.mira.id, 'Mira Vale'), long)) });
    await w.store.mentions.whenIdle();
    const it = evidence(w, { kind: 'explicit', scope: { kind: 'document', id: w.store.documents.outline(w.projectId).find((o) => o.title === 'Long')!.id } }).items[0]!;
    expect(it.resolution.state).toBe('ok');
    expect(it.excerpt!.before.length).toBeLessThanOrEqual(EVIDENCE_CONTEXT);
    expect(it.excerpt!.after.length).toBeLessThanOrEqual(EVIDENCE_CONTEXT);
    expect(JSON.stringify(it).length).toBeLessThan(3000);
    expect(it.excerpt).toMatchObject({ moreBefore: true, moreAfter: true, match: 'Mira Vale' });
    w.store.close();
  });

  it('a deleted entry lists only its explicit mentions; an entry with none lists nothing', async () => {
    const w = await world();
    const none = w.store.lore.create({ projectId: w.projectId, type: 'object', title: 'Unused Compass' });
    expect(w.store.mentionEvidence.resolve({ projectId: w.projectId, loreId: none.id })).toMatchObject({ total: 0, items: [], title: 'Unused Compass' });
    w.store.lore.softDelete(w.mira.id);
    const r = evidence(w);
    expect(r).toMatchObject({ targetState: 'deleted', total: 1 });
    expect(r.items[0]).toMatchObject({ mentionKind: 'explicit', targetState: 'deleted' });
    w.store.close();
  });
});

describe('project scoping', () => {
  it('another project\'s ids, entries, buckets and documents match nothing and reveal nothing', async () => {
    const a = await world();
    const bProject = a.store.projects.create({ title: 'Secret Novel' });
    const secretLore = a.store.lore.create({ projectId: bProject.project.id, type: 'character', title: 'Zed Hidden', aliases: [] });
    const secretScene = a.store.documents.create({ projectId: bProject.project.id, kind: 'scene', parentId: bProject.firstDocumentId, title: 'Hidden Scene', editorJson: docOf(para('h1', 'Meet ', mentionNode(secretLore.id, 'Zed Hidden'), ' at dawn.')) });
    await a.store.mentions.whenIdle();
    const secretId = a.store.mentionEvidence.resolve({ projectId: bProject.project.id, loreId: secretLore.id }).items[0]!.mentionId;
    expect(secretId).toBeTruthy();

    // ids of B asked for in A: unknown, with no item
    const byId = a.store.mentionEvidence.resolve({ projectId: a.projectId, mentionIds: [secretId] });
    expect(byId).toMatchObject({ items: [], unknownIds: [secretId] });
    // an entry of B asked for in A: no rows and no title
    const byLore = a.store.mentionEvidence.resolve({ projectId: a.projectId, loreId: secretLore.id });
    expect(byLore).toMatchObject({ total: 0, items: [], title: null, targetState: 'missing' });
    // buckets of B asked for in A
    await expectAppError(() => a.store.mentionEvidence.resolve({ projectId: a.projectId, loreId: a.mira.id, scope: { kind: 'document', id: secretScene.id } }), 'NOT_FOUND');
    await expectAppError(() => a.store.mentionEvidence.resolve({ projectId: a.projectId, loreId: a.mira.id, scope: { kind: 'act', id: randomUUID() } }), 'NOT_FOUND');
    // a deleted document of B is not "missing" in A either
    a.store.documents.softDelete(secretScene.id);
    expect(a.store.mentionEvidence.resolve({ projectId: a.projectId, mentionIds: [secretId] })).toMatchObject({ items: [], unknownIds: [secretId] });
    // nothing of B anywhere in any answer for A (what the caller itself sent is echoed back, nothing else)
    const all = JSON.stringify([byId, byLore, evidence(a), evidence(a, { kind: 'explicit' })]);
    for (const leak of ['Zed Hidden', 'Hidden Scene', 'Secret Novel', bProject.project.id]) expect(all).not.toContain(leak);
    await expectAppError(() => a.store.mentionEvidence.resolve({ projectId: randomUUID(), loreId: a.mira.id }), 'NOT_FOUND');
    a.store.close();
  });

  it('is read-only: asking for evidence changes no row', async () => {
    const w = await world();
    const snap = () => JSON.stringify(['mention_index', 'document_mention_state', 'mention_ambiguity', 'documents'].map((tb) => w.store.db.prepare(`SELECT * FROM ${tb} ORDER BY 1, 2`).all()));
    const before = snap();
    evidence(w); evidence(w, { kind: 'explicit' }); w.store.mentionEvidence.resolve({ projectId: w.projectId, mentionIds: [explicitId(w)] });
    expect(snap()).toBe(before);
    w.store.close();
  });
});
