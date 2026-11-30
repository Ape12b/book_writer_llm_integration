// Persisted lore mention index (NF-02, refinement task 17): the derived `document_mention_state` / `mention_index` / `mention_ambiguity` tables, their
// same-transaction updates, freshness (revision + contract version + lore fingerprint), lore-change reindex, rebuild and catch-up. The stored rows
// always agree with `extractMentions` run live over the same documents and lore, and anything that could not be updated reads stale, never
// wrong-and-fresh. The NF-13 rules themselves are tested in mentions.test.ts; this file only checks that they are consumed, not redefined.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MENTION_CONTRACT_VERSION, buildLoreIndex, classifyMentionIndex, extractMentions, isEditorDoc, mentionNode, resolveAnchor,
  type EditorDoc, type EditorNode, type LoreMentionsView
} from '@nocturne/domain';
import { MIGRATIONS, mentionUpdateErrors, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, newStore } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const para = (id: string, ...c: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const text = (s: string): EditorDoc => docOf(para(randomUUID(), s));

async function world() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'The Lantern Gate' });
  const projectId = created.project.id;
  const ch1 = created.firstDocumentId;
  const mira = store.lore.create({ projectId, type: 'character', title: 'Mira Vale', aliases: ['Sparrow'] });
  const gate = store.lore.create({ projectId, type: 'place', title: 'Lantern Gate' });
  const nobody = store.lore.create({ projectId, type: 'object', title: 'Unused Compass' });
  const ch2 = store.documents.create({ projectId, kind: 'chapter', parentId: null, title: 'Arrival', editorJson: text('The Lantern Gate was shut.') });
  const s1 = store.documents.create({ projectId, kind: 'scene', parentId: ch2.id, title: 'Dusk', editorJson: docOf(para('d1', 'Mira Vale lit the lamp. Sparrow smiled; Mira Vale\'s hands shook. ', mentionNode(mira.id, 'Sparrow'), ' left.')) });
  const s2 = store.documents.create({ projectId, kind: 'scene', parentId: ch2.id, title: 'Dawn', editorJson: text('Nothing here but the Lantern Gate and the Lantern Gate again.') });
  await store.mentions.whenIdle(); // the lore created above scheduled one reindex (the first chapter was written before any lore existed)
  return { store, dir, projectId, ch1, ch2, s1, s2, mira, gate, nobody };
}
type World = Awaited<ReturnType<typeof world>>;

const entry = (v: LoreMentionsView, id: string) => v.entries.find((e) => e.loreId === id)!;

/** The live answer for one document: extractMentions over its current body and the project's current lore. */
function liveIds(store: Store, projectId: string, documentId: string): { mentions: string[]; ambiguities: string[] } {
  const refs = [...store.lore.list(projectId), ...store.lore.listDeleted(projectId)].map((e) => ({ id: e.id, title: e.title, aliases: e.aliases, deletedAt: e.deletedAt }));
  const r = store.db.prepare('SELECT editor_json, revision FROM documents WHERE id = ?').get(documentId) as { editor_json: string; revision: number };
  const body = JSON.parse(r.editor_json) as unknown;
  if (!isEditorDoc(body)) throw new Error('bad body');
  const ex = extractMentions(body, { documentId, revision: Number(r.revision), deletedAt: null }, buildLoreIndex(refs));
  return { mentions: ex.mentions.map((m) => m.id), ambiguities: ex.ambiguities.map((a) => a.id) };
}
function storedIds(store: Store, documentId: string): { mentions: string[]; ambiguities: string[] } {
  const m = store.db.prepare('SELECT id FROM mention_index WHERE document_id = ? ORDER BY ord').all(documentId) as { id: string }[];
  const a = store.db.prepare('SELECT id FROM mention_ambiguity WHERE document_id = ? ORDER BY ord').all(documentId) as { id: string }[];
  return { mentions: m.map((x) => x.id), ambiguities: a.map((x) => x.id) };
}
function expectAgreesWithLive(w: World): void {
  const docs = (w.store.db.prepare('SELECT id FROM documents WHERE project_id = ? AND deleted_at IS NULL').all(w.projectId) as { id: string }[]).map((d) => d.id);
  for (const id of docs) expect(storedIds(w.store, id)).toEqual(liveIds(w.store, w.projectId, id));
}

describe('what is stored and counted (consuming the NF-13 contract)', () => {
  it('separates explicit, alias and name mentions, keeps zero-mention entries, and agrees with extractMentions run live', async () => {
    const w = await world();
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expect(v.contractVersion).toBe(MENTION_CONTRACT_VERSION);
    expect(v.entries.map((e) => e.title)).toEqual(['Lantern Gate', 'Mira Vale', 'Unused Compass']); // every live entry, stable order
    expect(entry(v, w.mira.id)).toMatchObject({ explicit: 1, alias: 1, name: 2, derived: 3, total: 4, scenes: 1, chapters: 1, ambiguous: 0 });
    expect(entry(v, w.gate.id)).toMatchObject({ explicit: 0, alias: 0, name: 3, total: 3, scenes: 1, chapters: 1 }); // chapter own text + one scene
    expect(entry(v, w.nobody.id)).toMatchObject({ explicit: 0, derived: 0, total: 0, scenes: 0, chapters: 0, acts: 0 });
    expect(v.totals).toMatchObject({ explicit: 1, derived: 6, entriesWithoutMentions: 1, ambiguousSpans: 0 });
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('counts distinct scenes and chapters: a chapter\'s own text counts for the chapter only, a scene counts for the scene and its chapter', async () => {
    const w = await world();
    const v = w.store.mentions.loreMentions(w.projectId);
    // "Lantern Gate" is in chapter 2's own text (1), and twice in scene Dawn (2): 1 scene, 1 chapter (the same chapter), 3 mentions.
    expect(entry(v, w.gate.id)).toMatchObject({ total: 3, scenes: 1, chapters: 1 });
    // Mention it in chapter 1's own text too: a second chapter, still one scene.
    const cur = w.store.documents.get(w.ch1);
    w.store.documentService.save({ id: w.ch1, expectedRevision: cur.revision, editorJson: text('Before the Lantern Gate there was a road.') });
    const v2 = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v2, w.gate.id)).toMatchObject({ total: 4, scenes: 1, chapters: 2 });
    w.store.close();
  });

  it('counts per act from the same roll-up', async () => {
    const w = await world();
    const act = w.store.acts.create(w.projectId, 'Act I');
    w.store.documents.move(w.ch2.id, null, undefined, act.id);
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.mira.id).acts).toBe(1);
    expect(entry(v, w.nobody.id).acts).toBe(0);
    w.store.close();
  });

  it('applies the contract rules: possessive, longer-span overlap, and ambiguity counted for nobody', async () => {
    const { store } = newStore();
    const projectId = store.projects.create({ title: 'Rules' }).project.id;
    const mira = store.lore.create({ projectId, type: 'character', title: 'Mira' });
    const house = store.lore.create({ projectId, type: 'place', title: 'Mira House' });
    const a = store.lore.create({ projectId, type: 'character', title: 'Ash', aliases: ['Cinder'] });
    const b = store.lore.create({ projectId, type: 'character', title: 'Brand', aliases: ['Cinder'] });
    const s = store.documents.create({ projectId, kind: 'chapter', parentId: null, title: 'C', editorJson: text("Mira's lamp. Mira House stood. O'Mira left. Cinder came.") });
    const v = store.mentions.loreMentions(projectId);
    expect(entry(v, mira.id)).toMatchObject({ name: 1, total: 1 }); // "Mira's"; not inside "Mira House" (longest wins); not "O'Mira"
    expect(entry(v, house.id)).toMatchObject({ name: 1, total: 1 });
    expect(entry(v, a.id)).toMatchObject({ total: 0, ambiguous: 1 });
    expect(entry(v, b.id)).toMatchObject({ total: 0, ambiguous: 1 });
    expect(v.totals.ambiguousSpans).toBe(1);
    const list = store.mentions.loreMentionList({ projectId, loreId: a.id });
    expect(list.total).toBe(0);
    expect(list.ambiguities).toHaveLength(1);
    expect(list.ambiguities[0]!.candidates.map((c) => c.loreId).sort()).toEqual([a.id, b.id].sort());
    expect(storedIds(store, s.id).ambiguities).toHaveLength(1);
    store.close();
  });

  it('lists explicit mentions of deleted and missing entries apart from the entries, with their state', async () => {
    const w = await world();
    const ghost = 'lore-that-never-existed';
    const cur = w.store.documents.get(w.s2.id);
    w.store.documentService.save({ id: w.s2.id, expectedRevision: cur.revision, editorJson: docOf(para('g1', mentionNode(ghost, 'Phantom'), ' and ', mentionNode(w.nobody.id, 'the Compass'), ' again.')) });
    w.store.lore.softDelete(w.nobody.id);
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(v.entries.map((e) => e.loreId)).not.toContain(w.nobody.id);
    expect(v.unresolved).toEqual(expect.arrayContaining([
      expect.objectContaining({ loreId: ghost, state: 'missing', title: null, mentions: 1, scenes: 1 }),
      expect.objectContaining({ loreId: w.nobody.id, state: 'deleted', title: 'Unused Compass', mentions: 1 })
    ]));
    expect(v.totals.unresolvedMentions).toBe(2);
    const list = w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: ghost });
    expect(list).toMatchObject({ targetState: 'missing', total: 1, title: null });
    expect(list.mentions[0]).toMatchObject({ kind: 'explicit', targetState: 'missing', matchedText: 'Phantom' });
    // restoring the entry makes it a normal entry again (the explicit mention was never touched)
    w.store.lore.restore(w.nobody.id);
    const v2 = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v2, w.nobody.id)).toMatchObject({ explicit: 1, total: 1 });
    expect(v2.unresolved.map((u) => u.loreId)).toEqual([ghost]);
    w.store.close();
  });
});

describe('lore changes', () => {
  it('a rename keeps explicit mentions (same ids) and changes the derived matches; staleness shows at once, the reindex repairs it', async () => {
    const w = await world();
    const before = w.store.db.prepare("SELECT id FROM mention_index WHERE kind = 'explicit' ORDER BY id").all();
    const cur = w.store.lore.get(w.mira.id);
    w.store.lore.update(w.mira.id, cur.revision, { title: 'Mira Thorne' });
    // Same instant: every document reads stale (lore), never fresh with the old derived matches.
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleDocuments.every((d) => d.reason === 'lore')).toBe(true);
    expect(v.staleCount).toBe(v.countedDocuments);
    await w.store.mentions.whenIdle();
    v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expect(w.store.db.prepare("SELECT id FROM mention_index WHERE kind = 'explicit' ORDER BY id").all()).toEqual(before);
    expect(entry(v, w.mira.id)).toMatchObject({ explicit: 1, alias: 1, name: 0, total: 2 }); // "Mira Vale" no longer matches; Sparrow still does
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('an alias edit reindexes; a lore body edit does not', async () => {
    const w = await world();
    const computed = () => w.store.db.prepare('SELECT document_id, computed_at FROM document_mention_state ORDER BY document_id').all();
    const base = computed();
    const cur = w.store.lore.get(w.gate.id);
    w.store.lore.update(w.gate.id, cur.revision, { body: 'A body change is not a matching change.' });
    await w.store.mentions.whenIdle();
    expect(computed()).toEqual(base);
    const cur2 = w.store.lore.get(w.gate.id);
    w.store.lore.update(w.gate.id, cur2.revision, { aliases: ['the shut door'] });
    await w.store.mentions.whenIdle();
    expect(w.store.mentions.loreMentions(w.projectId).state).toBe('fresh');
    const c = w.store.documents.get(w.s2.id);
    w.store.documentService.save({ id: w.s2.id, expectedRevision: c.revision, editorJson: text('Behind the shut door, the Lantern Gate waited.') });
    expect(entry(w.store.mentions.loreMentions(w.projectId), w.gate.id)).toMatchObject({ alias: 1, name: 2 });
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('creating, deleting and restoring a lore entry reindex derived matches; a scheduled job started before another edit starts over', async () => {
    const w = await world();
    const created = w.store.lore.create({ projectId: w.projectId, type: 'object', title: 'Lamp' });
    await w.store.mentions.whenIdle();
    expect(entry(w.store.mentions.loreMentions(w.projectId), created.id)).toMatchObject({ name: 1, scenes: 1 });
    w.store.lore.softDelete(created.id);
    expect(w.store.mentions.loreMentions(w.projectId).state).toBe('partiallyStale');
    await w.store.mentions.whenIdle();
    expect(w.store.mentions.loreMentions(w.projectId).entries.map((e) => e.loreId)).not.toContain(created.id);
    w.store.lore.restore(created.id);
    // second edit while the first job is still queued
    const cur = w.store.lore.get(w.gate.id);
    w.store.lore.update(w.gate.id, cur.revision, { title: 'Lantern Gates' });
    await w.store.mentions.whenIdle();
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expect(entry(v, created.id).name).toBe(1);
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('a lore change made behind the hook (raw SQL) still reads stale: freshness comes from the lore table itself', async () => {
    const w = await world();
    w.store.db.prepare("UPDATE lore_entries SET aliases_json = '[\"Sparrow\",\"Lamp\"]' WHERE id = ?").run(w.mira.id);
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleDocuments.map((d) => d.reason)).toEqual(expect.arrayContaining(['lore']));
    w.store.close();
  });
});

describe('documents: delete, restore, saves', () => {
  it('deleting a scene or chapter removes it from the counts and its rows; restoring re-extracts it fresh', async () => {
    const w = await world();
    const full = entry(w.store.mentions.loreMentions(w.projectId), w.gate.id).total;
    w.store.documents.softDelete(w.s2.id);
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.gate.id).total).toBe(full - 2);
    expect(v.state).toBe('fresh'); // deleted documents are not counted, so they cannot make the result stale
    expect((w.store.db.prepare('SELECT COUNT(*) AS n FROM mention_index WHERE document_id = ?').get(w.s2.id) as { n: number }).n).toBe(0);
    w.store.documents.restore(w.s2.id);
    v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.gate.id).total).toBe(full);
    expect(v.state).toBe('fresh');
    w.store.documents.softDelete(w.ch2.id); // chapter and its scenes
    v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.mira.id).total).toBe(0);
    expect(v.state).toBe('fresh');
    w.store.documents.restore(w.ch2.id);
    v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.mira.id).total).toBe(4);
    expect(v.state).toBe('fresh');
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('a document edited after a restore, and one saved while its text changes the mention set, follow the save', async () => {
    const w = await world();
    const cur = w.store.documents.get(w.s1.id);
    w.store.documentService.save({ id: w.s1.id, expectedRevision: cur.revision, editorJson: text('Nobody is named here.') });
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(entry(v, w.mira.id).total).toBe(0);
    expect(v.state).toBe('fresh');
    expect((w.store.db.prepare('SELECT source_revision AS r FROM document_mention_state WHERE document_id = ?').get(w.s1.id) as { r: number }).r).toBe(cur.revision + 1);
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('a rejected save (stale revision) changes nothing', async () => {
    const w = await world();
    const snap = () => w.store.db.prepare('SELECT * FROM mention_index ORDER BY document_id, ord').all();
    const before = snap();
    expect(() => w.store.documentService.save({ id: w.s1.id, expectedRevision: 99, editorJson: text('x') })).toThrow();
    expect(snap()).toEqual(before);
    w.store.close();
  });
});

describe('freshness: a missed or failed update shows stale, never wrong-and-fresh', () => {
  it('a body changed behind the indexing code reads stale with reason revision and keeps the stored rows', async () => {
    const w = await world();
    w.store.db.prepare('UPDATE documents SET editor_json = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(text('nothing')), w.s1.id);
    const v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleDocuments).toMatchObject([{ id: w.s1.id, state: 'stale', reason: 'revision', indexedRevision: 1, currentRevision: 2 }]);
    expect(entry(v, w.mira.id).total).toBe(4); // the old stored rows, flagged
    w.store.close();
  });

  it('an index write that fails does not fail or lose the save: the document commits and reads stale until rebuilt', async () => {
    const w = await world();
    mentionUpdateErrors.length = 0;
    w.store.db.exec("CREATE TRIGGER nomention BEFORE INSERT ON mention_index BEGIN SELECT RAISE(ABORT, 'mention write refused'); END;");
    const cur = w.store.documents.get(w.s1.id);
    const receipt = w.store.documentService.save({ id: w.s1.id, expectedRevision: cur.revision, editorJson: text('Mira Vale again.') });
    expect(receipt.revision).toBe(cur.revision + 1);
    expect(mentionUpdateErrors.join()).toMatch(/mention write refused/);
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(v.staleDocuments.find((d) => d.id === w.s1.id)).toMatchObject({ state: 'stale', reason: 'revision' });
    // the savepoint rolled back: the old rows of that document are still there, not half of the new ones
    expect(storedIds(w.store, w.s1.id).mentions.length).toBe(4);
    w.store.db.exec('DROP TRIGGER nomention');
    w.store.mentions.startRebuild(w.projectId, 'stale');
    await w.store.mentions.whenIdle();
    v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('a document with no state row is stale (missing), not "no mentions"; a project with no rows at all is neverComputed', async () => {
    const w = await world();
    w.store.db.prepare('DELETE FROM document_mention_state WHERE document_id = ?').run(w.s1.id);
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(v.staleDocuments).toMatchObject([{ id: w.s1.id, reason: 'missing', indexedRevision: null }]);
    expect(v.state).toBe('partiallyStale');
    w.store.db.exec('DELETE FROM document_mention_state');
    v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('neverComputed');
    expect(v.computedAt).toBeNull();
    w.store.close();
  });

  it('classifyMentionIndex (pure rules)', async () => {
    const row = { sourceRevision: 3, contractVersion: MENTION_CONTRACT_VERSION, loreFingerprint: 'f', computedAt: 'x' };
    expect(classifyMentionIndex(row, 3, MENTION_CONTRACT_VERSION, 'f')).toEqual({ state: 'fresh', reason: null });
    expect(classifyMentionIndex(row, 4, MENTION_CONTRACT_VERSION, 'f')).toEqual({ state: 'stale', reason: 'revision' });
    expect(classifyMentionIndex(row, 3, MENTION_CONTRACT_VERSION, 'g')).toEqual({ state: 'stale', reason: 'lore' });
    expect(classifyMentionIndex({ ...row, contractVersion: 1 }, 3, MENTION_CONTRACT_VERSION, 'f')).toEqual({ state: 'stale', reason: 'contract' });
    expect(classifyMentionIndex(null, 1, MENTION_CONTRACT_VERSION, 'f')).toEqual({ state: 'stale', reason: 'missing' });
  });
});

describe('contract version, catch-up and rebuild', () => {
  it('rows of another contract version read stale; catch-up re-extracts them and the result is fresh', async () => {
    const w = await world();
    w.store.db.exec('UPDATE document_mention_state SET contract_version = 1');
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleDocuments.every((d) => d.reason === 'contract')).toBe(true);
    expect(w.store.mentions.startRebuild(w.projectId, 'stale')).toBe('started');
    expect(w.store.mentions.loreMentions(w.projectId).state).toBe('rebuilding'); // never "fresh" while it runs
    await w.store.mentions.whenIdle();
    v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expect((w.store.db.prepare('SELECT DISTINCT contract_version AS c FROM document_mention_state').all() as { c: number }[]).map((x) => x.c)).toEqual([MENTION_CONTRACT_VERSION]);
    w.store.close();
  });

  it('catchUp rebuilds only projects with a document that is not fresh', async () => {
    const w = await world();
    const other = w.store.projects.create({ title: 'Other' });
    const stamp = () => w.store.db.prepare('SELECT document_id, computed_at FROM document_mention_state ORDER BY document_id').all();
    const before = stamp();
    await w.store.mentions.catchUp();
    expect(stamp()).toEqual(before);
    w.store.db.prepare('UPDATE document_mention_state SET contract_version = 99 WHERE project_id = ?').run(w.projectId);
    await w.store.mentions.catchUp();
    expect(w.store.mentions.loreMentions(w.projectId).state).toBe('fresh');
    expect(w.store.mentions.loreMentions(other.project.id).state).toBe('fresh');
    w.store.close();
  });

  it('a full rebuild is deterministic and idempotent: same rows and ids, only computed_at moves; a wrong stored row is repaired', async () => {
    const w = await world();
    const snap = () => ({
      m: w.store.db.prepare('SELECT * FROM mention_index ORDER BY document_id, ord').all(),
      a: w.store.db.prepare('SELECT * FROM mention_ambiguity ORDER BY document_id, ord').all(),
      s: (w.store.db.prepare('SELECT document_id, source_revision, contract_version, lore_fingerprint, mention_count, ambiguity_count FROM document_mention_state ORDER BY document_id').all())
    });
    const a = snap();
    w.store.db.exec('DELETE FROM mention_index; DELETE FROM mention_ambiguity; DELETE FROM document_mention_state');
    const first = await w.store.mentions.rebuild(w.projectId);
    expect(first).toMatchObject({ reindexed: 4, cancelled: false });
    expect(snap()).toEqual(a);
    await w.store.mentions.rebuild(w.projectId);
    expect(snap()).toEqual(a);
    expect(await w.store.mentions.rebuild(w.projectId, { mode: 'stale' })).toMatchObject({ reindexed: 0 });
    w.store.db.prepare("UPDATE mention_index SET kind = 'name' WHERE kind = 'explicit'").run(); // right revision, wrong content: only a full rebuild sees it
    await w.store.mentions.rebuild(w.projectId, { mode: 'all' });
    expect(snap()).toEqual(a);
    w.store.close();
  });

  it('can be cancelled between batches: finished batches stay fresh, the rest stays stale, a later rebuild completes it', async () => {
    const w = await world();
    w.store.db.exec('DELETE FROM mention_index; DELETE FROM mention_ambiguity; DELETE FROM document_mention_state');
    const ac = new AbortController();
    const running = w.store.mentions.rebuild(w.projectId, { batchSize: 2, signal: ac.signal });
    ac.abort();
    const out = await running;
    expect(out).toMatchObject({ cancelled: true, reindexed: 2 });
    let v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleCount).toBe(2);
    expect(await w.store.mentions.rebuild(w.projectId, { mode: 'stale' })).toMatchObject({ reindexed: 2, cancelled: false });
    v = w.store.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgreesWithLive(w);
    w.store.close();
  });

  it('the background rebuild reports progress, joins a second request, is cancellable by project, and closing the store stops it', async () => {
    const w = await world();
    w.store.db.exec('DELETE FROM mention_index; DELETE FROM mention_ambiguity; DELETE FROM document_mention_state');
    expect(w.store.mentions.startRebuild(w.projectId)).toBe('started');
    expect(w.store.mentions.startRebuild(w.projectId)).toBe('running');
    const mid = w.store.mentions.loreMentions(w.projectId);
    expect(mid.state).toBe('rebuilding');
    expect(mid.rebuild).toMatchObject({ total: 4 });
    expect(w.store.mentions.cancelRebuild(w.projectId)).toBe(true);
    await w.store.mentions.whenIdle();
    expect(w.store.mentions.cancelRebuild(w.projectId)).toBe(false);
    w.store.db.exec('DELETE FROM mention_index; DELETE FROM mention_ambiguity; DELETE FROM document_mention_state');
    w.store.mentions.startRebuild(w.projectId);
    w.store.close();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  });

  it('removes rows of documents that are no longer live, on a completed rebuild', async () => {
    const w = await world();
    w.store.db.exec('PRAGMA foreign_keys = OFF');
    w.store.db.prepare("INSERT INTO document_mention_state (document_id, project_id, kind, source_revision, contract_version, lore_fingerprint, mention_count, ambiguity_count, computed_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(randomUUID(), w.projectId, 'scene', 1, MENTION_CONTRACT_VERSION, 'f', 0, 0, 'x');
    const out = await w.store.mentions.rebuild(w.projectId);
    expect(out.orphansRemoved).toBe(1);
    w.store.close();
  });

  it('unknown project: NOT_FOUND; invalid list requests: VALIDATION', async () => {
    const w = await world();
    expect(() => w.store.mentions.loreMentions(randomUUID())).toThrow(/not found/i);
    expect(() => w.store.mentions.startRebuild(randomUUID())).toThrow(/not found/i);
    expect(() => w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: '../x' })).toThrow(/loreId/);
    expect(() => w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id, limit: 0 })).toThrow(/limit/);
    expect(() => w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id, offset: -1 })).toThrow(/offset/);
    w.store.close();
  });
});

describe('the per-entry mention list (ids and anchors for the evidence resolver)', () => {
  it('lists the stored mentions in manuscript order with NF-13 ids and anchors that resolve against the current text', async () => {
    const w = await world();
    const list = w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id });
    expect(list).toMatchObject({ targetState: 'live', title: 'Mira Vale', total: 4, truncated: false });
    expect(list.mentions.map((m) => m.kind)).toEqual(['name', 'alias', 'name', 'explicit']);
    expect(list.mentions.every((m) => m.documentId === w.s1.id && m.fresh && m.documentKind === 'scene' && m.chapterId === w.ch2.id)).toBe(true);
    const body = JSON.parse((w.store.db.prepare('SELECT editor_json FROM documents WHERE id = ?').get(w.s1.id) as { editor_json: string }).editor_json) as EditorDoc;
    for (const m of list.mentions) {
      expect(m.id.startsWith(`m${MENTION_CONTRACT_VERSION}:`)).toBe(true);
      expect(resolveAnchor(m.anchor, { documentId: w.s1.id, revision: 1, deletedAt: null, editorJson: body })).toMatchObject({ status: 'ok' });
    }
    expect(w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id, kind: 'explicit' }).mentions.map((m) => m.kind)).toEqual(['explicit']);
    expect(w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id, kind: 'derived' }).total).toBe(3);
    const page = w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id, offset: 1, limit: 2 });
    expect(page.mentions.map((m) => m.kind)).toEqual(['alias', 'name']);
    expect(page.truncated).toBe(true);
    // a stale document is flagged on its rows
    w.store.db.prepare('UPDATE documents SET revision = revision + 1 WHERE id = ?').run(w.s1.id);
    expect(w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id }).mentions.every((m) => !m.fresh)).toBe(true);
    w.store.close();
  });

  it('an entry with no mention has an empty list; a deleted entry lists only its explicit mentions', async () => {
    const w = await world();
    expect(w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.nobody.id })).toMatchObject({ total: 0, mentions: [], ambiguities: [] });
    w.store.lore.softDelete(w.mira.id);
    const l = w.store.mentions.loreMentionList({ projectId: w.projectId, loreId: w.mira.id });
    expect(l).toMatchObject({ targetState: 'deleted', total: 1 });
    expect(l.mentions[0]).toMatchObject({ kind: 'explicit', targetState: 'deleted' });
    w.store.close();
  });
});

describe('migration 16', () => {
  it('upgrades a version 15 database in place: content untouched, tables new and empty ("neverComputed"), catch-up fills them, running again is harmless', async () => {
    const w = await world();
    const before = w.store.db.prepare('SELECT id, revision, word_count, updated_at, editor_json FROM documents ORDER BY id').all();
    const lore = w.store.db.prepare('SELECT * FROM lore_entries ORDER BY id').all();
    w.store.db.exec('DROP TABLE mention_index; DROP TABLE mention_ambiguity; DROP TABLE document_mention_state; PRAGMA user_version = 15');
    w.store.close();
    const up = openStore(w.dir);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(16);
    expect(up.db.prepare('SELECT id, revision, word_count, updated_at, editor_json FROM documents ORDER BY id').all()).toEqual(before);
    expect(up.db.prepare('SELECT * FROM lore_entries ORDER BY id').all()).toEqual(lore);
    expect(readdirSync(join(w.dir, 'backups')).some((f) => f.startsWith('pre-migration-v15-'))).toBe(true);
    let v = up.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('neverComputed');
    expect(v.entries).toHaveLength(3); // zero-mention entries are listed even before the first index
    await up.mentions.catchUp();
    v = up.mentions.loreMentions(w.projectId);
    expect(v.state).toBe('fresh');
    expect(entry(v, w.mira.id).total).toBe(4);
    // existing projects keep working: an edit after the upgrade is indexed
    const cur = up.documents.get(w.s2.id);
    up.documentService.save({ id: w.s2.id, expectedRevision: cur.revision, editorJson: text('Mira Vale.') });
    expect(entry(up.mentions.loreMentions(w.projectId), w.mira.id).total).toBe(5);
    up.db.exec('PRAGMA user_version = 15');
    up.close();
    const again = openStore(w.dir);
    expect(again.mentions.loreMentions(w.projectId).state).toBe('fresh');
    again.close();
  });

  it('survives a restart: stored rows are still fresh and equal to the live extraction', async () => {
    const w = await world();
    w.store.close();
    const re = openStore(w.dir);
    expect(re.mentions.loreMentions(w.projectId).state).toBe('fresh');
    expectAgreesWithLive({ ...w, store: re });
    re.close();
  });
});

describe('every document writer goes through the two functions that update the index', () => {
  it('only documents.ts writes documents, and it calls recordDocumentMentions for both the insert and the save', async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../../packages/storage/src');
    const docs = readFileSync(join(dir, 'documents.ts'), 'utf8');
    expect((docs.match(/recordDocumentMentions\(/g) ?? []).length).toBe(2);
    expect((docs.match(/forgetDocumentMentions\(/g) ?? []).length).toBe(1);
    expect((docs.match(/recordRestoredMentions\(/g) ?? []).length).toBe(1);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'migrations.ts' && x !== 'mention-index.ts')) {
      expect(/(INSERT INTO|UPDATE|DELETE FROM) (mention_index|mention_ambiguity|document_mention_state)/i.test(readFileSync(join(dir, f), 'utf8'))).toBe(false);
    }
  });

  it('the mention index never imports graph or relationship code (NF-11 and NF-12 stay deferred)', async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../..');
    for (const f of ['packages/domain/src/mention-index.ts', 'packages/storage/src/mention-index.ts']) {
      expect(/from '[^']*(graph|relationship|temporal)[^']*'/i.test(readFileSync(join(dir, f), 'utf8'))).toBe(false);
    }
  });
});
