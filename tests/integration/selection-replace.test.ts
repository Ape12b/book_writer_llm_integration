// NF-09 selection actions and replace-all through the real store (refinement task 12): confirmed create/append with provenance, idempotency,
// replace-all across documents in one transaction with revision checks, one Undo with per-document refusal, restart persistence, and the
// migration that adds the tables.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { countWords, extractText, mentionNode, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { MIGRATIONS, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, expectAppError, newStore } from './helpers';
afterEach(cleanupTempDirs);

const t = (text: string): EditorNode => ({ type: 'text', text });
const para = (id: string, ...c: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });

function world() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'The Lantern Gate', author: 'A. Writer' });
  const projectId = created.project.id;
  const lore = store.lore.create({ projectId, type: 'character', title: 'Warden Sparrow Vale', aliases: ['Sparrow', 'the Warden'], body: 'Keeps the lamp.' });
  const mk = (title: string, ...c: EditorNode[]) => store.documents.create({ projectId, kind: 'scene', parentId: created.firstDocumentId, title, editorJson: docOf(...c) });
  const a = mk('Dusk', para('a1', 'Late, ', mentionNode(lore.id, 'Sparrow'), ' lit the lamp.'), para('a2', 'The Warden Sparrow Vale waited and the Warden sighed.'));
  const b = mk('Dawn', para('b1', mentionNode(lore.id, 'the Warden'), ' woke.'), para('b2', 'Nobody else.'));
  return { store, dir, projectId, lore, a, b, chapterId: created.firstDocumentId };
}
const evidenceRows = (s: Store) => (s.db.prepare('SELECT COUNT(*) AS n FROM lore_quote_evidence').get() as { n: number }).n;
const batchRows = (s: Store) => (s.db.prepare('SELECT COUNT(*) AS n FROM replace_batches').get() as { n: number }).n;
const loreCount = (s: Store, projectId: string) => s.lore.list(projectId).length;

describe('create lore from a selection', () => {
  const sel = (w: ReturnType<typeof world>) => ({ documentId: w.a.id, expectedRevision: 1, blockId: 'a2', start: 4, end: 23, quote: 'Warden Sparrow Vale' });

  it('creates the entry with the confirmed fields and stores the quote anchor and an evidence link, in one step', () => {
    const w = world();
    const r = w.store.evidence.create({
      requestId: randomUUID(), projectId: w.projectId, source: sel(w),
      draft: { type: 'custom', customType: 'Title', title: 'The Warden', aliases: ['Warden'], body: 'Edited body, not just the quote.' }
    });
    expect(r.created).toBe(true);
    expect(r.entry).toMatchObject({ title: 'The Warden', type: 'custom', customType: 'Title', aliases: ['Warden'], body: 'Edited body, not just the quote.' });
    expect(r.evidence).toMatchObject({ loreId: r.entry.id, action: 'create', loreRevision: 1, anchor: { documentId: w.a.id, documentRevision: 1, blockId: 'a2', start: 4, end: 23, quote: 'Warden Sparrow Vale', prefix: 'The ' } });
    expect(w.store.links.list('lore', r.entry.id).map((l) => [l.otherId, l.evidence, l.label])).toEqual([[w.a.id, true, expect.stringMatching(/Created from a quote/)]]);
    const list = w.store.evidence.list(r.entry.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ documentTitle: 'Dusk', state: 'ok', location: { blockId: 'a2', start: 4, end: 23 } });
    w.store.close();
  });

  it('is idempotent: the same request id twice makes one entry and one evidence row; a changed action under that id is refused', async () => {
    const w = world();
    const req = { requestId: randomUUID(), projectId: w.projectId, source: sel(w), draft: { type: 'character' as const, title: 'Dup', body: 'x' } };
    const first = w.store.evidence.create(req);
    const second = w.store.evidence.create(req);
    expect(second.created).toBe(false);
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.evidence.id).toBe(first.evidence.id);
    expect(w.store.lore.list(w.projectId).filter((e) => e.title === 'Dup')).toHaveLength(1);
    expect(evidenceRows(w.store)).toBe(1);
    await expectAppError(() => w.store.evidence.append({ requestId: req.requestId, loreId: first.entry.id, expectedRevision: 1, text: 'x', source: sel(w) }), 'VALIDATION');
    w.store.close();
  });

  it('writes nothing when validation fails: blank title, stale revision, wrong quote, other project', async () => {
    const w = world();
    const before = loreCount(w.store, w.projectId);
    const go = (over: Record<string, unknown>, draft: Record<string, unknown> = {}) => () => w.store.evidence.create({
      requestId: randomUUID(), projectId: w.projectId, source: { ...sel(w), ...over }, draft: { type: 'character', title: 'Ok', ...draft }
    } as never);
    await expectAppError(go({}, { title: '   ' }), 'VALIDATION');
    await expectAppError(go({ expectedRevision: 2 }), 'CONFLICT');
    await expectAppError(go({ quote: 'Warden Sparrow Vail' }), 'VALIDATION');
    await expectAppError(go({ blockId: 'zz' }), 'VALIDATION');
    await expectAppError(go({ end: 9999 }), 'VALIDATION');
    expect(loreCount(w.store, w.projectId)).toBe(before);
    expect(evidenceRows(w.store)).toBe(0);
    expect(w.store.links.list('document', w.a.id)).toEqual([]);
    w.store.close();
  });

  it('refuses a selection in a document that is in Recently deleted', async () => {
    const w = world();
    w.store.documents.softDelete(w.b.id);
    await expectAppError(() => w.store.evidence.create({ requestId: randomUUID(), projectId: w.projectId, source: { documentId: w.b.id, expectedRevision: 1, blockId: 'b2', start: 0, end: 6, quote: 'Nobody' }, draft: { type: 'character', title: 'N' } }), 'VALIDATION');
    expect(evidenceRows(w.store)).toBe(0);
    w.store.close();
  });

  it('survives a restart and reports where the quote is now (moved) or that it is stale', () => {
    const w = world();
    const r = w.store.evidence.create({ requestId: randomUUID(), projectId: w.projectId, source: sel(w), draft: { type: 'character', title: 'The Warden' } });
    // Text inserted before the quote: the anchor relocates.
    w.store.documentService.save({ id: w.a.id, expectedRevision: 1, editorJson: docOf(para('a1', 'x'), para('a2', 'Then: The Warden Sparrow Vale waited and the Warden sighed.')) });
    w.store.close();
    const again = openStore(w.dir);
    const moved = again.evidence.list(r.entry.id)[0]!;
    expect(moved).toMatchObject({ state: 'moved', location: { blockId: 'a2', start: 10, end: 29 }, anchor: { documentRevision: 1, quote: 'Warden Sparrow Vale' } });
    again.documentService.save({ id: w.a.id, expectedRevision: 2, editorJson: docOf(para('a1', 'x'), para('a2', 'Nothing here.')) });
    expect(again.evidence.list(r.entry.id)[0]).toMatchObject({ state: 'stale', staleReason: 'changed' });
    again.documents.softDelete(w.a.id);
    expect(again.evidence.list(r.entry.id)[0]).toMatchObject({ state: 'missing', documentDeleted: true });
    again.close();
  });
});

describe('append a selection to lore', () => {
  const sel = (w: ReturnType<typeof world>) => ({ documentId: w.b.id, expectedRevision: 1, blockId: 'b2', start: 0, end: 12, quote: 'Nobody else.' });

  it('appends exactly the confirmed text and records the quote; an entry change since the dialog opened conflicts and writes nothing', async () => {
    const w = world();
    const r = w.store.evidence.append({ requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 1, text: '  Nobody else is up.  ', source: sel(w) });
    expect(r.created).toBe(true);
    expect(r.entry.body).toBe('Keeps the lamp.\n\nNobody else is up.');
    expect(r.entry.revision).toBe(2);
    expect(r.evidence).toMatchObject({ action: 'append', text: 'Nobody else is up.', loreRevision: 2, anchor: { documentId: w.b.id, blockId: 'b2', quote: 'Nobody else.' } });
    // stale expected revision
    await expectAppError(() => w.store.evidence.append({ requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 1, text: 'More', source: sel(w) }), 'CONFLICT');
    expect(w.store.lore.get(w.lore.id).body).toBe('Keeps the lamp.\n\nNobody else is up.');
    expect(evidenceRows(w.store)).toBe(1);
    await expectAppError(() => w.store.evidence.append({ requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 2, text: '   ', source: sel(w) }), 'VALIDATION');
    w.store.close();
  });

  it('is idempotent and survives a restart', () => {
    const w = world();
    const req = { requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 1, text: 'Once.', source: sel(w) };
    const first = w.store.evidence.append(req);
    const again = w.store.evidence.append(req);
    expect(again).toMatchObject({ created: false });
    expect(again.entry.revision).toBe(first.entry.revision);
    expect(w.store.lore.get(w.lore.id).body).toBe('Keeps the lamp.\n\nOnce.');
    w.store.close();
    const re = openStore(w.dir);
    expect(re.evidence.list(w.lore.id)).toHaveLength(1);
    expect(re.lore.get(w.lore.id).body).toBe('Keeps the lamp.\n\nOnce.');
    re.close();
  });

  it('refuses a deleted entry, and a failed evidence write rolls the body change back', async () => {
    const w = world();
    w.store.db.exec('CREATE TRIGGER boom BEFORE INSERT ON lore_quote_evidence BEGIN SELECT RAISE(ABORT, \'boom\'); END;');
    expect(() => w.store.evidence.append({ requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 1, text: 'Lost?', source: sel(w) })).toThrow(/boom/);
    w.store.db.exec('DROP TRIGGER boom');
    expect(w.store.lore.get(w.lore.id)).toMatchObject({ body: 'Keeps the lamp.', revision: 1 });
    w.store.lore.softDelete(w.lore.id);
    await expectAppError(() => w.store.evidence.append({ requestId: randomUUID(), loreId: w.lore.id, expectedRevision: 1, text: 'x', source: sel(w) }), 'NOT_FOUND');
    w.store.close();
  });
});

describe('replace-all', () => {
  const canonical = (w: ReturnType<typeof world>) => w.store.replace.preview({ projectId: w.projectId, loreId: w.lore.id, mode: 'canonical' });
  const applyReq = (w: ReturnType<typeof world>, p: ReturnType<typeof canonical>, over: Record<string, unknown> = {}) => ({
    requestId: randomUUID(), projectId: w.projectId, loreId: w.lore.id, mode: p.plan.mode, to: p.plan.to,
    itemIds: p.plan.items.map((i) => i.id), documents: p.documents.map((d) => ({ documentId: d.documentId, expectedRevision: d.revision })), ...over
  });

  it('previews explicit mentions across documents without writing anything', () => {
    const w = world();
    const revs = [w.store.documents.get(w.a.id).revision, w.store.documents.get(w.b.id).revision];
    const p = canonical(w);
    expect(p.plan.items.map((i) => `${i.documentTitle}:${i.from}->${i.to}`)).toEqual(['Dusk:Sparrow->Warden Sparrow Vale', 'Dawn:the Warden->Warden Sparrow Vale']);
    expect(p.documents.map((d) => d.items)).toEqual([1, 1]);
    expect([w.store.documents.get(w.a.id).revision, w.store.documents.get(w.b.id).revision]).toEqual(revs);
    expect(batchRows(w.store)).toBe(0);
    w.store.close();
  });

  it('applies to every affected document in one transaction: text, word counts, revisions, snapshots, journal; the entry is not renamed', () => {
    const w = world();
    const loreBefore = w.store.lore.get(w.lore.id);
    const p = canonical(w);
    const r = w.store.replace.apply(applyReq(w, p));
    expect(r.created).toBe(true);
    expect(r.batch).toMatchObject({ changes: 2, status: 'applied', mode: 'canonical', to: 'Warden Sparrow Vale' });
    const a = w.store.documents.get(w.a.id), b = w.store.documents.get(w.b.id);
    expect(a.revision).toBe(2);
    expect(b.revision).toBe(2);
    expect(a.derivedText).toBe('Late, Warden Sparrow Vale lit the lamp.\nThe Warden Sparrow Vale waited and the Warden sighed.');
    expect(a.wordCount).toBe(countWords(extractText(a.editorJson)));
    expect(JSON.stringify(a.editorJson)).toContain(`"loreId":"${w.lore.id}","text":"Warden Sparrow Vale"`); // still bound to the entry
    expect(w.store.documents.listRevisions(w.a.id).map((x) => x.revision)).toEqual([1, 2]);
    expect(w.store.lore.get(w.lore.id)).toEqual(loreBefore);
    expect(w.store.replace.latest(w.projectId)?.id).toBe(r.batch.id);
    // The search index text follows the save path.
    expect(w.store.documents.search(w.projectId, 'Late, Warden Sparrow Vale lit').map((h) => h.title)).toEqual(['Dusk']);
    w.store.close();
  });

  it('applies only the included items', () => {
    const w = world();
    const p = canonical(w);
    const only = p.plan.items.filter((i) => i.documentTitle === 'Dusk').map((i) => i.id);
    const r = w.store.replace.apply(applyReq(w, p, { itemIds: only, documents: [{ documentId: w.a.id, expectedRevision: 1 }] }));
    expect(r.batch.documents.map((d) => d.title)).toEqual(['Dusk']);
    expect(w.store.documents.get(w.b.id).revision).toBe(1);
    expect(extractText(w.store.documents.get(w.b.id).editorJson)).toContain('the Warden woke.');
    w.store.close();
  });

  it('text mode replaces plain-text name/alias matches and leaves explicit mentions and ambiguous matches', () => {
    const w = world();
    w.store.lore.create({ projectId: w.projectId, type: 'place', title: 'Sparrow Hill', aliases: ['Sparrow'] });
    const p = w.store.replace.preview({ projectId: w.projectId, loreId: w.lore.id, mode: 'text', to: 'Corvin' });
    expect(p.plan.items.map((i) => i.from)).toEqual(['Warden Sparrow Vale', 'the Warden']);
    expect(p.plan.explicitKept).toBe(2);
    w.store.replace.apply(applyReq(w, p));
    expect(extractText(w.store.documents.get(w.a.id).editorJson)).toBe('Late, Sparrow lit the lamp.\nThe Corvin waited and Corvin sighed.');
    expect(w.store.lore.get(w.lore.id).title).toBe('Warden Sparrow Vale');
    w.store.close();
  });

  it('is idempotent: the same request id applies once', () => {
    const w = world();
    const req = applyReq(w, canonical(w));
    const first = w.store.replace.apply(req);
    const again = w.store.replace.apply(req);
    expect(again).toMatchObject({ created: false });
    expect(again.batch.id).toBe(first.batch.id);
    expect(w.store.documents.get(w.a.id).revision).toBe(2);
    expect(batchRows(w.store)).toBe(1);
    w.store.close();
  });

  it('conflict on any document changes nothing: no document, no journal row', async () => {
    const w = world();
    const p = canonical(w);
    w.store.documentService.save({ id: w.b.id, expectedRevision: 1, editorJson: docOf(para('b1', mentionNode(w.lore.id, 'the Warden'), ' woke late.')) });
    const d = await expectAppError(() => w.store.replace.apply(applyReq(w, p)), 'CONFLICT');
    expect(d.kind).toBe('replace_stale');
    expect(w.store.documents.get(w.a.id).revision).toBe(1);
    expect(extractText(w.store.documents.get(w.a.id).editorJson)).toContain('Late, Sparrow lit');
    expect(batchRows(w.store)).toBe(0);
    w.store.close();
  });

  it('a failure while saving the second document rolls the first back', () => {
    const w = world();
    const p = canonical(w);
    w.store.db.exec(`CREATE TRIGGER boom BEFORE UPDATE OF editor_json ON documents WHEN NEW.id = '${w.b.id}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    expect(() => w.store.replace.apply(applyReq(w, p))).toThrow(/boom/);
    w.store.db.exec('DROP TRIGGER boom');
    expect(w.store.documents.get(w.a.id).revision).toBe(1);
    expect(extractText(w.store.documents.get(w.a.id).editorJson)).toContain('Late, Sparrow lit');
    expect(batchRows(w.store)).toBe(0);
    expect(w.store.replace.latest(w.projectId)).toBeNull();
    w.store.close();
  });

  it('refuses when the entry was renamed after the preview (canonical) or the item ids no longer match', async () => {
    const w = world();
    const p = canonical(w);
    w.store.lore.update(w.lore.id, 1, { title: 'Warden Corvin' });
    await expectAppError(() => w.store.replace.apply(applyReq(w, p)), 'CONFLICT');
    await expectAppError(() => w.store.replace.apply(applyReq(w, canonical(w), { itemIds: ['m2:e:nope'] })), 'CONFLICT');
    await expectAppError(() => w.store.replace.apply(applyReq(w, canonical(w), { itemIds: [] })), 'VALIDATION');
    expect(batchRows(w.store)).toBe(0);
    w.store.close();
  });

  it('the knowledge fingerprint of the manuscript changes with apply and with undo (existing stale marking)', () => {
    const w = world();
    const ref = { kind: 'project', targetId: w.projectId, part: 'manuscript' } as never;
    const f0 = w.store.knowledge.fingerprint(ref);
    expect(f0).not.toBeNull();
    const r = w.store.replace.apply(applyReq(w, canonical(w)));
    const f1 = w.store.knowledge.fingerprint(ref);
    expect(f1).not.toBe(f0);
    w.store.replace.undo(r.batch.id);
    expect(w.store.knowledge.fingerprint(ref)).not.toBe(f1);
    w.store.close();
  });

  it('one Undo puts every document back exactly; it survives a restart; a second Undo does nothing', () => {
    const w = world();
    const beforeA = JSON.stringify(w.store.documents.get(w.a.id).editorJson), beforeB = JSON.stringify(w.store.documents.get(w.b.id).editorJson);
    const r = w.store.replace.apply(applyReq(w, canonical(w)));
    w.store.close();
    const re = openStore(w.dir);
    expect(re.replace.latest(w.projectId)?.id).toBe(r.batch.id);
    const u = re.replace.undo(r.batch.id);
    expect(u).toMatchObject({ restored: 2, refused: [], batch: { status: 'undone' } });
    expect(JSON.stringify(re.documents.get(w.a.id).editorJson)).toBe(beforeA);
    expect(JSON.stringify(re.documents.get(w.b.id).editorJson)).toBe(beforeB);
    expect(re.documents.get(w.a.id).revision).toBe(3); // history is kept: the undo is a new revision
    expect(re.documents.get(w.a.id).derivedText).toBe('Late, Sparrow lit the lamp.\nThe Warden Sparrow Vale waited and the Warden sighed.');
    expect(re.replace.latest(w.projectId)).toBeNull();
    expect(re.replace.undo(r.batch.id)).toMatchObject({ restored: 0, refused: [] });
    re.close();
  });

  it('undo refuses a document edited since (and a deleted one) item by item and never overwrites it', () => {
    const w = world();
    const r = w.store.replace.apply(applyReq(w, canonical(w)));
    const edited = docOf(para('b1', mentionNode(w.lore.id, 'Warden Sparrow Vale'), ' woke, then wrote more.'));
    w.store.documentService.save({ id: w.b.id, expectedRevision: 2, editorJson: edited });
    const u = w.store.replace.undo(r.batch.id);
    expect(u.restored).toBe(1);
    expect(u.refused).toEqual([{ documentId: w.b.id, title: 'Dawn', reason: expect.stringMatching(/edited after the replacement/) }]);
    expect(JSON.stringify(w.store.documents.get(w.b.id).editorJson)).toBe(JSON.stringify(edited));
    expect(extractText(w.store.documents.get(w.a.id).editorJson)).toContain('Late, Sparrow lit');
    expect(u.batch.status).toBe('partly_undone');
    expect(u.batch.documents.map((d) => d.state)).toEqual(['undone', 'refused']);
    expect(w.store.replace.latest(w.projectId)).toBeNull();

    const w2 = world();
    const r2 = w2.store.replace.apply(applyReq(w2, canonical(w2)));
    w2.store.documents.softDelete(w2.a.id);
    const u2 = w2.store.replace.undo(r2.batch.id);
    expect(u2.refused.map((x) => x.reason)).toEqual([expect.stringMatching(/Recently deleted/)]);
    expect(u2.restored).toBe(1);
    w.store.close();
    w2.store.close();
  });
});

describe('migration 13', () => {
  it('upgrades a version 12 database in place: existing data kept, new tables work, running again is harmless', () => {
    const w = world();
    const created = w.store.evidence.create({ requestId: randomUUID(), projectId: w.projectId, source: { documentId: w.a.id, expectedRevision: 1, blockId: 'a2', start: 4, end: 23, quote: 'Warden Sparrow Vale' }, draft: { type: 'character', title: 'Old' } });
    w.store.db.exec('DROP TABLE replace_batch_items; DROP TABLE replace_batches; DROP TABLE lore_quote_evidence; PRAGMA user_version = 12');
    w.store.close();
    const up = openStore(w.dir);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(13);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(up.lore.get(created.entry.id).title).toBe('Old');
    expect(up.documents.get(w.a.id).revision).toBe(1);
    expect(up.evidence.list(created.entry.id)).toEqual([]); // the table is new and empty; no row is invented
    up.evidence.create({ requestId: randomUUID(), projectId: w.projectId, source: { documentId: w.a.id, expectedRevision: 1, blockId: 'a2', start: 4, end: 23, quote: 'Warden Sparrow Vale' }, draft: { type: 'character', title: 'New' } });
    up.db.exec('PRAGMA user_version = 12');
    up.close();
    const again = openStore(w.dir);
    expect(again.evidence.list(again.lore.list(w.projectId).find((e) => e.title === 'New')!.id)).toHaveLength(1);
    again.close();
  });
});
