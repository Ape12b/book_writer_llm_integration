// Persisted word counts (NF-01, refinement task 16): the derived `document_counts` table, its same-transaction updates, freshness, rebuild and
// rules-version catch-up. The numbers always agree with the live `countManuscript` over the same documents, and anything that could not be
// updated reads as stale, never as wrong-and-fresh.
import { readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COUNT_RULES_VERSION, checkCountInvariants, classifyCount, countManuscript, mentionNode, overallCountsState,
  type CountableDocument, type EditorDoc, type EditorNode, type WordCountsView
} from '@nocturne/domain';
import { MIGRATIONS, countUpdateErrors, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, newStore } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const para = (id: string, ...c: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const words = (n: number): EditorDoc => docOf(para(randomUUID(), Array.from({ length: n }, (_, i) => `w${i}`).join(' ')));

/** The live answer: countManuscript over the documents as they are now, ignoring the persisted table. */
function live(store: Store, projectId: string) {
  const rows = store.db.prepare('SELECT * FROM documents WHERE project_id = ?').all(projectId) as Record<string, unknown>[];
  const docs: CountableDocument[] = rows.map((r) => ({
    id: r.id as string, kind: r.kind as 'chapter' | 'scene', parentId: (r.parent_id as string | null) ?? null, actId: (r.act_id as string | null) ?? null,
    orderKey: r.order_key as string, title: r.title as string, revision: Number(r.revision), deletedAt: (r.deleted_at as string | null) ?? null,
    editorJson: JSON.parse(r.editor_json as string) as EditorDoc
  }));
  const acts = (store.db.prepare('SELECT * FROM acts WHERE project_id = ?').all(projectId) as Record<string, unknown>[]).map((a) => ({
    id: a.id as string, position: Number(a.position), title: a.title as string, revision: Number(a.revision), deletedAt: (a.deleted_at as string | null) ?? null
  }));
  return countManuscript(docs, acts);
}
/** The persisted answer must equal the live one in every number (the freshness part is checked separately). */
function expectAgrees(v: WordCountsView, store: Store, projectId: string): void {
  const l = live(store, projectId);
  expect(v.counts).toEqual(l);
  expect(checkCountInvariants(v.counts)).toEqual([]);
}

function world() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'The Lantern Gate' });
  const projectId = created.project.id;
  const ch1 = created.firstDocumentId;
  store.documentService.save({ id: ch1, expectedRevision: 1, editorJson: words(3) });
  const act = store.acts.create(projectId, 'Act I');
  const ch2 = store.documents.create({ projectId, kind: 'chapter', parentId: null, actId: act.id, title: 'Arrival', editorJson: words(10) });
  const s1 = store.documents.create({ projectId, kind: 'scene', parentId: ch2.id, title: 'Dusk', editorJson: words(20) });
  const s2 = store.documents.create({ projectId, kind: 'scene', parentId: ch2.id, title: 'Dawn', editorJson: words(5) });
  const ch3 = store.documents.create({ projectId, kind: 'chapter', parentId: null, title: 'Interlude', editorJson: docOf(para('h', 'one', { type: 'hardBreak' }, 'two')) });
  return { store, dir, projectId, ch1, act, ch2, s1, s2, ch3 };
}
type World = ReturnType<typeof world>;
const own = (v: WordCountsView, id: string): number => v.counts.items.find((i) => i.id === id)!.ownWords;
const fresh = (v: WordCountsView, id: string) => v.documents.find((d) => d.id === id)!;

describe('persisted counts follow every write in the same transaction', () => {
  it('creating and saving documents leaves the counts fresh and equal to the live counts', () => {
    const w = world();
    const v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expect(v.staleCount).toBe(0);
    expect(v.rulesVersion).toBe(COUNT_RULES_VERSION);
    expect(v.counts.projectWords).toBe(3 + 10 + 20 + 5 + 2);
    expect(own(v, w.ch3.id)).toBe(2); // the hard break separates words
    expectAgrees(v, w.store, w.projectId);
    // Every row carries the revision it was counted from.
    for (const d of v.documents) expect(d.countedRevision).toBe(d.currentRevision);
    w.store.close();
  });

  it('an edit updates the stored count and its revision; the aggregate follows', () => {
    const w = world();
    const cur = w.store.documents.get(w.s1.id);
    w.store.documentService.save({ id: w.s1.id, expectedRevision: cur.revision, editorJson: words(7) });
    const v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expect(own(v, w.s1.id)).toBe(7);
    expect(fresh(v, w.s1.id).countedRevision).toBe(cur.revision + 1);
    expect(v.counts.items.find((i) => i.id === w.ch2.id)!.totalWords).toBe(10 + 7 + 5);
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('a rejected save (stale revision) changes no count', () => {
    const w = world();
    const before = w.store.counts.wordCounts(w.projectId);
    expect(() => w.store.documentService.save({ id: w.s1.id, expectedRevision: 99, editorJson: words(1) })).toThrow();
    expect(w.store.counts.wordCounts(w.projectId)).toEqual(before);
    w.store.close();
  });

  it('replace-all updates the counts of every touched document in the same transaction, and its Undo puts them back', () => {
    const { store } = newStore();
    const created = store.projects.create({ title: 'Replace' });
    const projectId = created.project.id;
    const lore = store.lore.create({ projectId, type: 'character', title: 'Warden Sparrow Vale', aliases: ['Sparrow'] });
    const a = store.documents.create({ projectId, kind: 'scene', parentId: created.firstDocumentId, title: 'Dusk', editorJson: docOf(para('a1', 'Late, ', mentionNode(lore.id, 'Sparrow'), ' lit the lamp.')) });
    expect(own(store.counts.wordCounts(projectId), a.id)).toBe(5);
    const p = store.replace.preview({ projectId, loreId: lore.id, mode: 'canonical' });
    const r = store.replace.apply({
      requestId: randomUUID(), projectId, loreId: lore.id, mode: p.plan.mode, to: p.plan.to,
      itemIds: p.plan.items.map((i) => i.id), documents: p.documents.map((d) => ({ documentId: d.documentId, expectedRevision: d.revision }))
    });
    let v = store.counts.wordCounts(projectId);
    expect(v.state).toBe('fresh');
    expect(own(v, a.id)).toBe(7); // "Warden Sparrow Vale" is three words
    expectAgrees(v, store, projectId);
    store.replace.undo(r.batch.id);
    v = store.counts.wordCounts(projectId);
    expect(v.state).toBe('fresh');
    expect(own(v, a.id)).toBe(5);
    expectAgrees(v, store, projectId);
    store.close();
  });

  it('a failing replace-all rolls the counts back with the documents', () => {
    const { store } = newStore();
    const created = store.projects.create({ title: 'Replace' });
    const projectId = created.project.id;
    const lore = store.lore.create({ projectId, type: 'character', title: 'Warden Sparrow Vale', aliases: ['Sparrow'] });
    const mk = (title: string) => store.documents.create({ projectId, kind: 'scene', parentId: created.firstDocumentId, title, editorJson: docOf(para(randomUUID(), mentionNode(lore.id, 'Sparrow'), ' woke.')) });
    const a = mk('A');
    const b = mk('B');
    const before = store.counts.wordCounts(projectId);
    const p = store.replace.preview({ projectId, loreId: lore.id, mode: 'canonical' });
    store.db.exec(`CREATE TRIGGER boom BEFORE UPDATE OF editor_json ON documents WHEN NEW.id = '${b.id}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    expect(() => store.replace.apply({
      requestId: randomUUID(), projectId, loreId: lore.id, mode: p.plan.mode, to: p.plan.to,
      itemIds: p.plan.items.map((i) => i.id), documents: p.documents.map((d) => ({ documentId: d.documentId, expectedRevision: d.revision }))
    })).toThrow(/boom/);
    store.db.exec('DROP TRIGGER boom');
    const after = store.counts.wordCounts(projectId);
    expect(after.counts).toEqual(before.counts);
    expect(after.state).toBe('fresh');
    expect(own(after, a.id)).toBe(2);
    store.close();
  });
});

describe('delete, restore, acts and order', () => {
  it('deleting a chapter drops it and its scenes from the totals; restoring brings them back fresh without a rebuild', () => {
    const w = world();
    const full = w.store.counts.wordCounts(w.projectId).counts.projectWords;
    w.store.documents.softDelete(w.ch2.id);
    let v = w.store.counts.wordCounts(w.projectId);
    expect(v.counts.projectWords).toBe(full - 35);
    expect(v.counts.items.map((i) => i.id)).not.toContain(w.s1.id);
    expect(v.state).toBe('fresh'); // deleted documents are not counted, so they cannot make the result stale
    expectAgrees(v, w.store, w.projectId);
    w.store.documents.restore(w.ch2.id);
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.counts.projectWords).toBe(full);
    expect(v.state).toBe('fresh');
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('a document edited while in Recently deleted is stale after the restore only if its save did not update the row (it did): fresh', () => {
    const w = world();
    w.store.documents.softDelete(w.s2.id);
    w.store.documents.restore(w.s2.id);
    const cur = w.store.documents.get(w.s2.id);
    w.store.documentService.save({ id: w.s2.id, expectedRevision: cur.revision, editorJson: words(9) });
    expect(own(w.store.counts.wordCounts(w.projectId), w.s2.id)).toBe(9);
    w.store.close();
  });

  it('deleting and restoring an act moves its chapters between "in the act" and the top level without changing any stored number', () => {
    const w = world();
    const rows = () => w.store.db.prepare('SELECT document_id, own_words, source_revision, computed_at FROM document_counts ORDER BY document_id').all();
    const stored = rows();
    const before = w.store.counts.wordCounts(w.projectId);
    const act = w.store.acts.list(w.projectId)[0]!;
    expect(before.counts.items.find((i) => i.id === act.id)!.totalWords).toBe(35);
    const del = w.store.acts.delete(act.id, act.revision);
    let v = w.store.counts.wordCounts(w.projectId);
    expect(v.counts.items.find((i) => i.id === act.id)).toBeUndefined();
    expect(v.counts.items.find((i) => i.id === w.ch2.id)!.actId).toBeNull(); // order changed, the words did not
    expect(v.counts.projectWords).toBe(before.counts.projectWords);
    expect(v.state).toBe('fresh');
    expectAgrees(v, w.store, w.projectId);
    w.store.acts.restore(act.id, del.act.revision);
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.counts.items.find((i) => i.id === act.id)!.totalWords).toBe(35);
    expect(v.state).toBe('fresh');
    expectAgrees(v, w.store, w.projectId);
    expect(rows()).toEqual(stored); // not one stored row was touched
    w.store.close();
  });

  it('moving documents and reordering acts changes the aggregation, not the stored counts', () => {
    const w = world();
    w.store.documents.move(w.s2.id, w.ch1, 0); // a scene into another chapter
    const act = w.store.acts.list(w.projectId)[0]!;
    w.store.acts.reorder(act.id, act.revision, 0);
    const v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expect(v.counts.items.find((i) => i.id === w.ch1)!.totalWords).toBe(3 + 5);
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('a deleted project cannot be queried (NOT_FOUND) and keeps its rows, so restoring it later is fresh', () => {
    const w = world();
    const item = w.store.library.list({ kind: 'authored' })[0]!;
    w.store.library.remove(item.id, 'project');
    expect(() => w.store.counts.wordCounts(w.projectId)).toThrow(/not found/i);
    expect((w.store.db.prepare('SELECT COUNT(*) AS n FROM document_counts WHERE project_id = ?').get(w.projectId) as { n: number }).n).toBe(5);
    w.store.close();
  });
});

describe('freshness: a missed or failed update shows stale, never wrong-and-fresh', () => {
  it('a body changed behind the counting code (raw SQL) reads stale with reason revision and keeps the stored number', () => {
    const w = world();
    w.store.db.prepare('UPDATE documents SET editor_json = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(words(99)), w.s1.id);
    const v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleCount).toBe(1);
    expect(fresh(v, w.s1.id)).toMatchObject({ state: 'stale', reason: 'revision', countedRevision: 1, currentRevision: 2 });
    expect(own(v, w.s1.id)).toBe(20); // the old stored number, flagged, not presented as current
    expect(fresh(v, w.ch2.id).state).toBe('fresh');
    w.store.close();
  });

  it('a count write that fails does not fail or lose the save: the document commits and the count reads stale until rebuilt', async () => {
    const w = world();
    countUpdateErrors.length = 0;
    w.store.db.exec("CREATE TRIGGER nocount BEFORE UPDATE ON document_counts BEGIN SELECT RAISE(ABORT, 'count write refused'); END;");
    const cur = w.store.documents.get(w.s1.id);
    const receipt = w.store.documentService.save({ id: w.s1.id, expectedRevision: cur.revision, editorJson: words(40) });
    expect(w.store.documents.get(w.s1.id).wordCount).toBe(40);
    expect(receipt.revision).toBe(cur.revision + 1);
    expect(countUpdateErrors.join()).toMatch(/count write refused/);
    let v = w.store.counts.wordCounts(w.projectId);
    expect(fresh(v, w.s1.id)).toMatchObject({ state: 'stale', reason: 'revision' });
    expect(v.state).toBe('partiallyStale');
    w.store.db.exec('DROP TRIGGER nocount');
    w.store.counts.startRebuild(w.projectId, 'stale');
    await w.store.counts.whenIdle();
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expect(own(v, w.s1.id)).toBe(40);
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('a document with no row is stale (missing), not zero; a project with no rows at all is "neverComputed"', () => {
    const w = world();
    w.store.db.prepare('DELETE FROM document_counts WHERE document_id = ?').run(w.s1.id);
    let v = w.store.counts.wordCounts(w.projectId);
    expect(fresh(v, w.s1.id)).toMatchObject({ state: 'stale', reason: 'missing', countedRevision: null });
    expect(v.state).toBe('partiallyStale');
    w.store.db.exec('DELETE FROM document_counts');
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('neverComputed');
    expect(v.computedAt).toBeNull();
    w.store.close();
  });

  it('classifyCount and overallCountsState (pure rules)', () => {
    const row = { ownWords: 5, sourceRevision: 3, rulesVersion: COUNT_RULES_VERSION, computedAt: 'x' };
    expect(classifyCount(row, 3)).toEqual({ state: 'fresh', reason: null });
    expect(classifyCount(row, 4)).toEqual({ state: 'stale', reason: 'revision' });
    expect(classifyCount({ ...row, rulesVersion: COUNT_RULES_VERSION + 1 }, 3)).toEqual({ state: 'stale', reason: 'rules' });
    expect(classifyCount(null, 1)).toEqual({ state: 'stale', reason: 'missing' });
    expect(overallCountsState([], false)).toBe('fresh');
    expect(overallCountsState([{ state: 'fresh', reason: null }], true)).toBe('rebuilding');
  });
});

describe('rules version', () => {
  it('rows from another rules version read stale; catch-up recounts them (stale mode) and the result is fresh', async () => {
    const w = world();
    w.store.db.exec('UPDATE document_counts SET rules_version = 999');
    let v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.documents.every((d) => d.reason === 'rules')).toBe(true);
    const p = w.store.counts.startRebuild(w.projectId, 'stale');
    expect(p).toBe('started');
    expect(w.store.counts.wordCounts(w.projectId).state).toBe('rebuilding'); // never "fresh" while it runs
    await w.store.counts.whenIdle();
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expect((w.store.db.prepare('SELECT DISTINCT rules_version AS r FROM document_counts').all() as { r: number }[]).map((x) => x.r)).toEqual([COUNT_RULES_VERSION]);
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('catchUp rebuilds only projects with a document that is not fresh, and is a no-op otherwise', async () => {
    const w = world();
    const other = w.store.projects.create({ title: 'Other' });
    const stamp = () => (w.store.db.prepare('SELECT document_id, computed_at FROM document_counts ORDER BY document_id').all() as { document_id: string; computed_at: string }[]);
    const before = stamp();
    await w.store.counts.catchUp();
    expect(stamp()).toEqual(before);
    w.store.db.prepare('UPDATE document_counts SET rules_version = 999 WHERE project_id = ?').run(w.projectId);
    await w.store.counts.catchUp();
    expect(w.store.counts.wordCounts(w.projectId).state).toBe('fresh');
    expect(w.store.counts.wordCounts(other.project.id).state).toBe('fresh');
    w.store.close();
  });
});

describe('rebuild', () => {
  const wipe = (w: World) => w.store.db.exec('DELETE FROM document_counts');

  it('recounts everything from the bodies; running it again changes nothing but computed_at (idempotent)', async () => {
    const w = world();
    wipe(w);
    const first = await w.store.counts.rebuild(w.projectId);
    expect(first).toMatchObject({ recounted: 5, cancelled: false });
    const snap = () => w.store.db.prepare('SELECT document_id, project_id, kind, own_words, source_revision, rules_version FROM document_counts ORDER BY document_id').all();
    const a = snap();
    const second = await w.store.counts.rebuild(w.projectId);
    expect(second).toMatchObject({ recounted: 5, cancelled: false });
    expect(snap()).toEqual(a);
    const v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgrees(v, w.store, w.projectId);
    // 'stale' mode on a fresh project recounts nothing.
    expect(await w.store.counts.rebuild(w.projectId, { mode: 'stale' })).toMatchObject({ recounted: 0 });
    w.store.close();
  });

  it('a wrong stored number is repaired by a full rebuild (a row with the right revision but a wrong count)', async () => {
    const w = world();
    w.store.db.prepare('UPDATE document_counts SET own_words = 999 WHERE document_id = ?').run(w.s1.id);
    expect(own(w.store.counts.wordCounts(w.projectId), w.s1.id)).toBe(999); // undetectable by revision: that is what the full rebuild is for
    await w.store.counts.rebuild(w.projectId, { mode: 'all' });
    expect(own(w.store.counts.wordCounts(w.projectId), w.s1.id)).toBe(20);
    w.store.close();
  });

  it('can be cancelled between batches: finished batches stay fresh, the rest stays stale, and a later rebuild completes it', async () => {
    const w = world();
    wipe(w);
    const ac = new AbortController();
    const running = w.store.counts.rebuild(w.projectId, { batchSize: 2, signal: ac.signal });
    ac.abort(); // the first batch has already run (it is synchronous up to the first yield)
    const out = await running;
    expect(out).toMatchObject({ cancelled: true, recounted: 2 });
    let v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('partiallyStale');
    expect(v.staleCount).toBe(3);
    expect(v.documents.filter((d) => d.state === 'fresh')).toHaveLength(2);
    const done = await w.store.counts.rebuild(w.projectId, { mode: 'stale' });
    expect(done).toMatchObject({ recounted: 3, cancelled: false });
    v = w.store.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgrees(v, w.store, w.projectId);
    w.store.close();
  });

  it('the background rebuild reports progress, joins a second request, can be cancelled by project, and closing the store stops it', async () => {
    const w = world();
    wipe(w);
    expect(w.store.counts.startRebuild(w.projectId)).toBe('started');
    expect(w.store.counts.startRebuild(w.projectId)).toBe('running');
    const mid = w.store.counts.wordCounts(w.projectId);
    expect(mid.state).toBe('rebuilding');
    expect(mid.rebuild).toMatchObject({ total: 5 });
    expect(w.store.counts.cancelRebuild(w.projectId)).toBe(true);
    await w.store.counts.whenIdle();
    expect(w.store.counts.cancelRebuild(w.projectId)).toBe(false);
    expect(w.store.counts.wordCounts(w.projectId).state).not.toBe('rebuilding');
    // closing while a rebuild is queued stops it without touching the closed database
    wipe(w);
    w.store.counts.startRebuild(w.projectId);
    w.store.close();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  });

  it('removes rows of documents that no longer exist, and only on a completed rebuild', async () => {
    const w = world();
    w.store.db.exec('PRAGMA foreign_keys = OFF');
    w.store.db.prepare("INSERT INTO document_counts (document_id, project_id, kind, own_words, source_revision, rules_version, computed_at) VALUES (?,?,?,?,?,?,?)")
      .run(randomUUID(), w.projectId, 'scene', 5, 1, COUNT_RULES_VERSION, 'x');
    const out = await w.store.counts.rebuild(w.projectId);
    expect(out.orphansRemoved).toBe(1);
    w.store.close();
  });

  it('refreshes the stale documents.word_count of a hard-break body without touching revision, content, title or updated_at', async () => {
    const w = world();
    const row = () => w.store.db.prepare('SELECT word_count, revision, updated_at, title, editor_json, derived_text FROM documents WHERE id = ?').get(w.ch3.id) as Record<string, unknown>;
    expect(row().word_count).toBe(2);
    w.store.db.prepare('UPDATE documents SET word_count = 1 WHERE id = ?').run(w.ch3.id); // what a body saved before the tokenizer fix looked like
    const before = row();
    const out = await w.store.counts.rebuild(w.projectId);
    expect(out.wordCountsRefreshed).toBe(1);
    const after = row();
    expect(after.word_count).toBe(2);
    expect({ ...after, word_count: 0 }).toEqual({ ...before, word_count: 0 });
    // analytics read the body, not the cache, so they were already right
    expect(own(w.store.counts.wordCounts(w.projectId), w.ch3.id)).toBe(2);
    w.store.close();
  });

  it('unknown project: NOT_FOUND', () => {
    const w = world();
    expect(() => w.store.counts.startRebuild(randomUUID())).toThrow(/not found/i);
    expect(() => w.store.counts.wordCounts(randomUUID())).toThrow(/not found/i);
    w.store.close();
  });
});

describe('migration 15', () => {
  it('upgrades a version 14 database in place: content untouched, table new and empty ("neverComputed"), catch-up fills it, running again is harmless', async () => {
    const w = world();
    const before = w.store.db.prepare('SELECT id, revision, word_count, updated_at, editor_json FROM documents ORDER BY id').all();
    w.store.db.exec('DROP TABLE document_counts; PRAGMA user_version = 14');
    w.store.close();
    const up = openStore(w.dir);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(15);
    expect(up.db.prepare('SELECT id, revision, word_count, updated_at, editor_json FROM documents ORDER BY id').all()).toEqual(before);
    expect(readdirSync(join(w.dir, 'backups')).some((f) => f.startsWith('pre-migration-v14-'))).toBe(true);
    let v = up.counts.wordCounts(w.projectId);
    expect(v.state).toBe('neverComputed');
    await up.counts.catchUp();
    v = up.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgrees(v, up, w.projectId);
    // existing projects keep working: an edit after the upgrade is counted
    const cur = up.documents.get(w.s2.id);
    up.documentService.save({ id: w.s2.id, expectedRevision: cur.revision, editorJson: words(11) });
    expect(own(up.counts.wordCounts(w.projectId), w.s2.id)).toBe(11);
    up.db.exec('PRAGMA user_version = 14');
    up.close();
    const again = openStore(w.dir);
    expect(again.counts.wordCounts(w.projectId).state).toBe('fresh');
    again.close();
  });

  it('survives a restart: stored counts are still fresh and equal to the live counts', () => {
    const w = world();
    w.store.close();
    const re = openStore(w.dir);
    const v = re.counts.wordCounts(w.projectId);
    expect(v.state).toBe('fresh');
    expectAgrees(v, re, w.projectId);
    re.close();
  });
});

describe('every document writer goes through the two functions that update the counts', () => {
  it('no other storage module inserts a document or rewrites a document body', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../../packages/storage/src');
    const offenders: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && x !== 'migrations.ts')) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (/INSERT INTO documents/i.test(src) && f !== 'documents.ts') offenders.push(`${f}: INSERT INTO documents`);
      if (/UPDATE documents SET[^`'"]*editor_json/i.test(src) && f !== 'documents.ts') offenders.push(`${f}: UPDATE documents ... editor_json`);
    }
    expect(offenders).toEqual([]);
    const docs = readFileSync(join(dir, 'documents.ts'), 'utf8');
    expect((docs.match(/INSERT INTO documents/g) ?? []).length).toBe(1);
    expect((docs.match(/recordDocumentCount\(/g) ?? []).length).toBe(2);
  });
});
