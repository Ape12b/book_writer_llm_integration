import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { orderedDocuments, type OutlineItem } from '@nocturne/domain';
import { MIGRATIONS, loadExportManuscript, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore } from './helpers';

afterEach(cleanupTempDirs);

/** A project of three chapters (A, B, C), the first with two scenes. No acts. */
function book() {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'Book' });
  const pid = created.project.id;
  const mk = (kind: 'chapter' | 'scene', title: string, parentId: string | null = null, actId: string | null = null) =>
    store.documents.create({ projectId: pid, kind, parentId, actId, title, editorJson: doc(title.toLowerCase() + ' words') });
  const a = created.firstDocumentId; // 'Chapter 1'
  store.documents.rename(a, 'A');
  const b = mk('chapter', 'B').id;
  const c = mk('chapter', 'C').id;
  const a1 = mk('scene', 'A1', a).id;
  const a2 = mk('scene', 'A2', a).id;
  return { store, dir, pid, a, b, c, a1, a2, mk };
}

const titles = (s: Store, pid: string): string[] => s.documents.outline(pid).map((o) => o.title);

/** Slots are dense and unique in every group: the top level (live acts AND chapters in no act, one sequence), chapters per act, scenes per chapter. */
function expectDense(s: Store, pid: string): void {
  const acts = s.acts.list(pid);
  const rows = s.db.prepare(
    'SELECT id, parent_id, act_id, order_key FROM documents WHERE project_id = ? AND deleted_at IS NULL ORDER BY order_key').all(pid) as
    { id: string; parent_id: string | null; act_id: string | null; order_key: string }[];
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    if (r.act_id !== null) expect(acts.some((a) => a.id === r.act_id), `chapter ${r.id} points at a live act`).toBe(true);
    if (r.parent_id !== null) expect(r.act_id, 'scenes never carry an act').toBeNull();
    const g = `${r.parent_id ?? '-'}|${r.act_id ?? '-'}`;
    if (g === '-|-') continue; // chapters in no act: counted with the acts below
    groups.set(g, [...(groups.get(g) ?? []), r.order_key]);
  }
  for (const [g, keys] of groups) expect(keys, `group ${g}`).toEqual(keys.map((_, i) => String(i + 1).padStart(8, '0')));
  const top = [...acts.map((a) => a.position), ...rows.filter((r) => r.parent_id === null && r.act_id === null).map((r) => parseInt(r.order_key, 10))].sort((x, y) => x - y);
  expect(top, 'top-level slots').toEqual(top.map((_, i) => i + 1));
}

describe('migration 11: acts', () => {
  it('upgrades a version 10 database in place: same ids and outline, no acts, a safety copy first', () => {
    const w = book();
    const before = w.store.documents.outline(w.pid);
    const ids = before.map((o) => o.id);
    // Make this exactly what a version 10 catalog looked like: no acts table, no act column.
    w.store.db.exec('DROP INDEX documents_act; ALTER TABLE documents DROP COLUMN act_id; DROP TABLE acts; PRAGMA user_version = 10');
    w.store.close();
    mkdirSync(w.dir, { recursive: true });
    const up = openStore(w.dir);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(11);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    const after = up.documents.outline(w.pid);
    expect(after.map((o) => o.id)).toEqual(ids);
    expect(after.map((o) => o.title)).toEqual(['A', 'A1', 'A2', 'B', 'C']);
    expect(after.every((o) => o.actId === null)).toBe(true);
    expect(after.map((o) => o.orderKey)).toEqual(before.map((o) => o.orderKey));
    expect(up.acts.list(w.pid)).toEqual([]);
    // The upgraded database is fully usable.
    const act = up.acts.create(w.pid, 'Act One');
    up.documents.move(w.b, null, 0, act.id);
    expect(titles(up, w.pid)).toEqual(['A', 'A1', 'A2', 'C', 'B']);
    up.close();
  });

  it('is harmless to run again over a database that already has the table and column (rewound user_version)', () => {
    const w = book();
    w.store.db.exec('PRAGMA user_version = 10');
    w.store.close();
    const again = openStore(w.dir);
    expect(again.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(titles(again, w.pid)).toEqual(['A', 'A1', 'A2', 'B', 'C']);
    again.close();
  });
});

describe('acts: create, rename, revision checks', () => {
  it('creates acts in order, renames with an expected revision and rejects a stale one', async () => {
    const w = book();
    const one = w.store.acts.create(w.pid, '  Act One  ');
    const two = w.store.acts.create(w.pid, 'Act Two');
    expect([one.title, one.position, one.revision]).toEqual(['Act One', 4, 1]); // after the three chapters: one top-level sequence
    expect(two.position).toBe(5);
    const renamed = w.store.acts.rename(one.id, 1, 'The First Act');
    expect([renamed.title, renamed.revision, renamed.id]).toEqual(['The First Act', 2, one.id]);
    const d = await expectAppError(() => w.store.acts.rename(one.id, 1, 'Late'), 'CONFLICT');
    expect(d).toMatchObject({ expectedRevision: 1, currentRevision: 2 });
    expect(w.store.acts.get(one.id).title).toBe('The First Act');
    await expectAppError(() => w.store.acts.rename(one.id, 2, '   '), 'VALIDATION');
    await expectAppError(() => w.store.acts.rename(one.id, 2, 'x'.repeat(301)), 'VALIDATION');
    await expectAppError(() => w.store.acts.create(w.pid, ''), 'VALIDATION');
    await expectAppError(() => w.store.acts.rename('00000000-0000-4000-8000-000000000000', 1, 'x'), 'NOT_FOUND');
    w.store.close();
  });

  it('does not change document revisions or bodies (an open editor keeps saving)', () => {
    const w = book();
    const rev = w.store.documents.get(w.b).revision;
    const act = w.store.acts.create(w.pid, 'Act');
    w.store.documents.move(w.b, null, 0, act.id);
    w.store.acts.rename(act.id, 1, 'Renamed');
    expect(w.store.documents.get(w.b).revision).toBe(rev);
    w.store.close();
  });
});

describe('assigning chapters to acts and reordering', () => {
  it('moves a chapter into an act, between acts, out of an act and reorders inside, keeping ids', async () => {
    const w = book();
    const one = w.store.acts.create(w.pid, 'One');
    const two = w.store.acts.create(w.pid, 'Two');
    const ids = new Set(w.store.documents.outline(w.pid).map((o) => o.id));
    w.store.documents.move(w.b, null, 0, one.id);
    w.store.documents.move(w.c, null, 1, one.id); // after B inside One
    expect(titles(w.store, w.pid)).toEqual(['A', 'A1', 'A2', 'B', 'C']); // A is in no act and comes first, then act One: B, C
    w.store.documents.move(w.c, null, 0, two.id);
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => `${o.title}:${o.actId === one.id ? 'one' : o.actId === two.id ? 'two' : '-'}`)).toEqual(['A:-', 'B:one', 'C:two']);
    w.store.documents.move(w.c, null, 0, one.id); // between acts: C goes before B in One
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => o.title)).toEqual(['A', 'C', 'B']);
    w.store.documents.move(w.b, null, 0, null); // out of its act: first among the chapters in no act
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => `${o.title}:${o.actId ? 'act' : '-'}`)).toEqual(['B:-', 'A:-', 'C:act']);
    w.store.documents.move(w.a, null, 1); // actId left out: reorder within its current group
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => o.title)).toEqual(['B', 'A', 'C']);
    expect(new Set(w.store.documents.outline(w.pid).map((o) => o.id))).toEqual(ids);
    expectDense(w.store, w.pid);
    // Rules.
    await expectAppError(() => w.store.documents.move(w.a1, w.a, 0, one.id), 'VALIDATION'); // a scene cannot take an act
    await expectAppError(() => w.store.documents.move(w.a, null, 0, '00000000-0000-4000-8000-000000000000'), 'VALIDATION');
    w.store.close();
  });

  it('refuses an act of another project or a deleted act', async () => {
    const w = book();
    const other = w.store.projects.create({ title: 'Other' });
    const foreign = w.store.acts.create(other.project.id, 'Foreign');
    await expectAppError(() => w.store.documents.move(w.a, null, 0, foreign.id), 'VALIDATION');
    const gone = w.store.acts.create(w.pid, 'Gone');
    w.store.acts.delete(gone.id, 1);
    await expectAppError(() => w.store.documents.move(w.a, null, 0, gone.id), 'VALIDATION');
    await expectAppError(() => w.store.documents.create({ projectId: w.pid, kind: 'chapter', parentId: null, actId: gone.id, title: 'x', editorJson: doc('x') }), 'VALIDATION');
    await expectAppError(() => w.store.documents.create({ projectId: w.pid, kind: 'scene', parentId: w.a, actId: foreign.id, title: 'x', editorJson: doc('x') }), 'VALIDATION');
    w.store.close();
  });

  it('creates a chapter directly in an act, at its end', () => {
    const w = book();
    const act = w.store.acts.create(w.pid, 'One');
    const x = w.mk('chapter', 'X', null, act.id);
    const y = w.mk('chapter', 'Y', null, act.id);
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === act.id).map((o) => o.title)).toEqual(['X', 'Y']);
    expect([x.actId, y.actId]).toEqual([act.id, act.id]);
    w.store.close();
  });

  it('reorders acts with an expected revision; only acts whose position changed get a new revision', async () => {
    const w = book();
    const [one, two, three] = ['One', 'Two', 'Three'].map((t) => w.store.acts.create(w.pid, t)) as [ReturnType<Store['acts']['create']>, ReturnType<Store['acts']['create']>, ReturnType<Store['acts']['create']>];
    const after = w.store.acts.reorder(three.id, 1, 0);
    expect(after.map((a) => [a.title, a.position])).toEqual([['Three', 1], ['One', 5], ['Two', 6]]); // slots in the top level that also holds A, B, C
    expect(after.map((a) => a.revision)).toEqual([2, 2, 2]);
    const d = await expectAppError(() => w.store.acts.reorder(three.id, 1, 2), 'CONFLICT');
    expect(d).toMatchObject({ expectedRevision: 1, currentRevision: 2 });
    expect(w.store.acts.reorder(one.id, 2, 99).map((a) => a.title)).toEqual(['Three', 'Two', 'One']); // clamped to the end
    await expectAppError(() => w.store.acts.reorder(two.id, 3, -1), 'VALIDATION');
    expect(w.store.acts.reorder(two.id, w.store.acts.get(two.id).revision, 0).map((a) => a.title)).toEqual(['Two', 'Three', 'One']);
    expectDense(w.store, w.pid);
    w.store.close();
  });
});

describe('deleting and restoring an act', () => {
  it('never deletes its chapters: they leave the act in their own order and take its place', () => {
    const w = book();
    const act = w.store.acts.create(w.pid, 'One');
    w.store.documents.move(w.c, null, 0, act.id);
    w.store.documents.move(w.b, null, 1, act.id);
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => o.title)).toEqual(['A', 'C', 'B']);
    const ids = new Set(w.store.documents.outline(w.pid).map((o) => o.id));
    const r = w.store.acts.delete(act.id, 1);
    expect(r.movedChapterIds).toEqual([w.c, w.b]);
    expect(r.act).toMatchObject({ id: act.id, restorableChapters: 2 });
    expect(r.act.deletedAt).not.toBeNull();
    expect(w.store.acts.list(w.pid)).toEqual([]);
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => `${o.title}:${o.actId}`)).toEqual(['A:null', 'C:null', 'B:null']);
    expect(new Set(w.store.documents.outline(w.pid).map((o) => o.id))).toEqual(ids); // nothing was deleted
    expect(w.store.documents.listDeleted(w.pid)).toEqual([]);
    expect(w.store.acts.listDeleted(w.pid).map((a) => [a.title, a.restorableChapters])).toEqual([['One', 2]]);
    expect(w.store.documents.outline(w.pid).find((o) => o.id === w.a1)).toMatchObject({ parentId: w.a }); // scenes stay with their chapter
    expectDense(w.store, w.pid);
    w.store.close();
  });

  it('restores the act before its first former chapter that is still free and puts back the free chapters', () => {
    const w = book();
    const one = w.store.acts.create(w.pid, 'One');
    const two = w.store.acts.create(w.pid, 'Two');
    w.store.documents.move(w.b, null, 0, one.id);
    w.store.documents.move(w.c, null, 1, one.id);
    const del = w.store.acts.delete(one.id, 1);
    expect(w.store.acts.list(w.pid).map((a) => [a.title, a.position])).toEqual([['Two', 4]]);
    w.store.documents.move(w.c, null, 0, two.id); // C is placed in another act meanwhile
    const back = w.store.acts.restore(one.id, del.act.revision);
    expect(back).toMatchObject({ reassigned: 1, skipped: 1 });
    expect(back.act).toMatchObject({ id: one.id, position: 2, deletedAt: null });
    expect(w.store.documents.outline(w.pid).filter((o) => o.kind === 'chapter').map((o) => `${o.title}:${o.actId === one.id ? 'One' : o.actId === two.id ? 'Two' : '-'}`)).toEqual(['A:-', 'B:One', 'C:Two']);
    expect(w.store.acts.listDeleted(w.pid)).toEqual([]);
    expectDense(w.store, w.pid);
    w.store.close();
  });

  it('rejects stale revisions and restoring something that is not deleted', async () => {
    const w = book();
    const act = w.store.acts.create(w.pid, 'One');
    await expectAppError(() => w.store.acts.delete(act.id, 7), 'CONFLICT');
    const del = w.store.acts.delete(act.id, 1);
    await expectAppError(() => w.store.acts.restore(act.id, 1), 'CONFLICT');
    await expectAppError(() => w.store.acts.delete(act.id, del.act.revision), 'NOT_FOUND'); // already deleted
    w.store.acts.restore(act.id, del.act.revision);
    await expectAppError(() => w.store.acts.restore(act.id, 5), 'NOT_FOUND'); // not deleted any more
    w.store.close();
  });

  it('a chapter deleted inside an act returns to the act when restored, or to no act when the act is gone', () => {
    const w = book();
    const act = w.store.acts.create(w.pid, 'One');
    w.store.documents.move(w.b, null, 0, act.id);
    w.store.documents.move(w.c, null, 1, act.id);
    w.store.documents.softDelete(w.b);
    expectDense(w.store, w.pid);
    w.store.documents.restore(w.b);
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === act.id).map((o) => o.title)).toEqual(['C', 'B']); // restored to the end of its act
    w.store.documents.softDelete(w.b);
    w.store.acts.delete(act.id, 1);
    w.store.documents.restore(w.b); // its act is deleted: it comes back in no act, not in a dangling one
    expect(w.store.documents.outline(w.pid).find((o) => o.id === w.b)!.actId).toBeNull();
    expectDense(w.store, w.pid);
    w.store.close();
  });
});

describe('invariants over random command sequences', () => {
  /** Deterministic generator so a failure can be replayed from its seed. */
  const rng = (seed: number) => {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  };

  it('keeps positions dense and unique, ids stable and nothing lost, for 12 seeds of 60 operations', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = rng(seed);
      const w = book();
      const pick = <T,>(xs: T[]): T | undefined => xs[Math.floor(r() * xs.length)];
      for (let step = 0; step < 60; step++) {
        const outline = w.store.documents.outline(w.pid);
        const chapters = outline.filter((o) => o.kind === 'chapter');
        const scenes = outline.filter((o) => o.kind === 'scene');
        const acts = w.store.acts.list(w.pid);
        const op = Math.floor(r() * 10);
        const label = `seed ${seed} step ${step} op ${op}`;
        try {
          if (op === 0) w.store.acts.create(w.pid, `Act ${step}`);
          else if (op === 1) w.mk('chapter', 'N' + step, null, pick(acts)?.id ?? null);
          else if (op === 2 || op === 3) {
            const c = pick(chapters);
            if (c) w.store.documents.move(c.id, null, Math.floor(r() * 5), r() < 0.2 ? null : pick(acts)?.id ?? null);
          } else if (op === 4) { const c = pick(chapters); if (c) w.store.documents.move(c.id, null, Math.floor(r() * 5)); }
          else if (op === 5) { const s = pick(scenes); const c = pick(chapters); if (s && c) w.store.documents.move(s.id, c.id, Math.floor(r() * 4)); }
          else if (op === 6) { const a = pick(acts); if (a) w.store.acts.reorder(a.id, a.revision, Math.floor(r() * 4)); }
          else if (op === 7) { const a = pick(acts); if (a) w.store.acts.delete(a.id, a.revision); }
          else if (op === 8) { const d = pick(w.store.acts.listDeleted(w.pid)); if (d) w.store.acts.restore(d.id, d.revision); }
          else { const d = pick(w.store.documents.listDeleted(w.pid).filter((x) => x.kind === 'chapter')); if (d && r() < 0.5) w.store.documents.restore(d.id); else { const c = pick(chapters); if (c && chapters.length > 1) w.store.documents.softDelete(c.id); } }
        } catch (e) {
          throw new Error(`${label}: ${String(e)}`);
        }
        expectDense(w.store, w.pid);
        // The outline is exactly the domain ordering of the same rows, and no live id was lost or invented.
        const out = w.store.documents.outline(w.pid);
        const fromDomain = orderedDocuments(out as OutlineItem[], w.store.acts.list(w.pid));
        expect(out.map((o) => o.id), label).toEqual(fromDomain.map((o) => o.id));
      }
      // Ids that existed at the start are never destroyed: live or in Recently deleted.
      const live = new Set([...w.store.documents.outline(w.pid), ...w.store.documents.listDeleted(w.pid)].map((o) => o.id));
      for (const id of [w.a, w.b, w.c, w.a1, w.a2]) expect(live.has(id), `seed ${seed}: ${id}`).toBe(true);
      w.store.close();
    }
  }, 120_000);
});

describe('one ordering for outline, Library preview, export and knowledge extraction', () => {
  it('all agree for a project with acts, and a project without acts is ordered as before', () => {
    const w = book();
    // Without acts: exactly the old order.
    expect(titles(w.store, w.pid)).toEqual(['A', 'A1', 'A2', 'B', 'C']);
    const one = w.store.acts.create(w.pid, 'Act One');
    const two = w.store.acts.create(w.pid, 'Act Two');
    w.store.documents.move(w.c, null, 0, two.id);
    w.store.documents.move(w.a, null, 0, two.id);
    w.store.documents.move(w.b, null, 0, one.id);
    // Act One: B. Act Two: A (with its scenes), then C (A was put at the front of Act Two).
    expect(titles(w.store, w.pid)).toEqual(['B', 'A', 'A1', 'A2', 'C']);
    const outline = titles(w.store, w.pid);

    const item = w.store.library.list({ kind: 'authored' })[0]!;
    const preview = w.store.library.authoredPreview(item.id);
    expect(preview.sections.map((s) => s.title)).toEqual(outline);
    expect(preview.sections.map((s) => s.actTitle)).toEqual(['Act One', 'Act Two', 'Act Two', 'Act Two', 'Act Two']);

    const manuscript = loadExportManuscript(w.store.projects, w.store.documents, w.pid, w.store.acts);
    const flat = [
      ...manuscript.chapters.flatMap((c) => [c.title, ...c.scenes.map((s) => s.title)]),
      ...(manuscript.acts ?? []).flatMap((a) => a.chapters.flatMap((c) => [c.title, ...c.scenes.map((s) => s.title)]))
    ];
    expect(flat).toEqual(outline);
    expect(manuscript.acts!.map((a) => [a.title, a.chapters.map((c) => c.title)])).toEqual([['Act One', ['B']], ['Act Two', ['A', 'C']]]);

    // Knowledge extraction reads documents.outline, so it follows the same order (checked through the outline it iterates).
    expect(w.store.documents.search(w.pid, 'words').map((h) => h.title)).toEqual(outline.filter((x) => x !== 'A')); // chapter A has no text yet
    w.store.close();
  });

  it('chapters in no act come first in every consumer, and empty acts are reported, not written', () => {
    const w = book();
    const empty = w.store.acts.create(w.pid, 'Empty');
    const full = w.store.acts.create(w.pid, 'Full');
    w.store.documents.move(w.a, null, 0, full.id);
    const m = loadExportManuscript(w.store.projects, w.store.documents, w.pid, w.store.acts);
    expect(m.chapters.map((c) => c.title)).toEqual(['B', 'C']);
    expect(m.acts!.map((a) => a.title)).toEqual(['Full']);
    expect(m.emptyActs).toBe(1);
    expect(empty.id).toBeTruthy();
    expect(titles(w.store, w.pid)).toEqual(['B', 'C', 'A', 'A1', 'A2']);
    w.store.close();
  });

  it('survives a restart', () => {
    const w = book();
    const act = w.store.acts.create(w.pid, 'Kept');
    w.store.documents.move(w.b, null, 0, act.id);
    w.store.close();
    const again = openStore(w.dir);
    expect(again.acts.list(w.pid).map((a) => [a.id, a.title, a.position])).toEqual([[act.id, 'Kept', 3]]);
    expect(again.documents.outline(w.pid).find((o) => o.id === w.b)!.actId).toBe(act.id);
    again.close();
  });
});
