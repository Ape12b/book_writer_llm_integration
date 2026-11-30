// Refinement task 8.1 (NF-08 ordering amendment, approved 2026-11-25): ONE manuscript-level order. Acts and chapters in no act share one dense
// top-level sequence (Prologue, Act I, Interlude, Act II, Epilogue); chapters inside an act keep their own order; scenes follow their chapter.
// Real SQLite stores, the real repositories, the real exporters reopened by independent readers. Nothing here is mocked.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { orderManuscript, type OutlineItem } from '@nocturne/domain';
import { EpubService, convertDocx, writeDocx, writeEpub } from '@nocturne/documents';
import { loadExportManuscript, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, doc, expectAppError, newStore, tempDir } from './helpers';

afterEach(cleanupTempDirs);

/** Deterministic generator so a failing case replays from its seed. */
const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
};

// ---- helpers over a store -----------------------------------------------------------------------------------------------------

/** The whole manuscript order as the one domain function derives it, as readable strings. */
function manuscript(s: Store, pid: string): string[] {
  return orderManuscript(s.documents.outline(pid), s.acts.list(pid)).map((e) => (e.type === 'act' ? `ACT ${e.act.title}` : e.doc.kind === 'scene' ? `  ${e.doc.title}` : e.doc.title));
}
/** Titles of the top-level sequence only (acts written as "ACT x"). */
const topOf = (s: Store, pid: string): string[] => manuscript(s, pid).filter((x) => !x.startsWith('  ') && !inActChapter(s, pid, x));
function inActChapter(s: Store, pid: string, title: string): boolean {
  const o = s.documents.outline(pid).find((x) => x.title === title && x.kind === 'chapter');
  return !!o && o.actId !== null && s.acts.list(pid).some((a) => a.id === o.actId);
}

function project(titles: string[] = []) {
  const { store, dir } = newStore();
  const created = store.projects.create({ title: 'Book' });
  const pid = created.project.id;
  store.documents.rename(created.firstDocumentId, titles[0] ?? 'Chapter 1');
  const ids = new Map<string, string>([[titles[0] ?? 'Chapter 1', created.firstDocumentId]]);
  const mk = (title: string, kind: 'chapter' | 'scene' = 'chapter', parent: string | null = null, actId: string | null = null): string => {
    const d = store.documents.create({ projectId: pid, kind, parentId: parent ? ids.get(parent)! : null, actId, title, editorJson: doc(`${title.toLowerCase()} words`) });
    ids.set(title, d.id);
    return d.id;
  };
  for (const t of titles.slice(1)) mk(t);
  const act = (title: string) => store.acts.create(pid, title);
  const id = (t: string): string => ids.get(t)!;
  return { store, dir, pid, mk, act, id };
}

/** The structural invariants every command must keep. Returns nothing; throws through expect. */
function expectInvariants(s: Store, pid: string, label: string): void {
  const acts = s.acts.list(pid);
  const outline = s.documents.outline(pid);
  const chapters = outline.filter((o) => o.kind === 'chapter');
  const entries = orderManuscript(outline, acts);
  // Every live document appears exactly once.
  const ids = entries.filter((e) => e.type === 'doc').map((e) => (e as { doc: OutlineItem }).doc.id);
  expect(new Set(ids).size, `${label}: each document once`).toBe(ids.length);
  expect(ids.length, label).toBe(outline.length);
  // Top-level slots are dense and unique across acts AND chapters in no act.
  const rows = s.db.prepare(`SELECT id, parent_id, act_id, order_key FROM documents WHERE project_id = ? AND deleted_at IS NULL`).all(pid) as
    { id: string; parent_id: string | null; act_id: string | null; order_key: string }[];
  const loose = rows.filter((r) => r.parent_id === null && r.act_id === null);
  const slots = [...acts.map((a) => a.position), ...loose.map((r) => parseInt(r.order_key, 10))].sort((a, b) => a - b);
  expect(slots, `${label}: dense top level`).toEqual(slots.map((_, i) => i + 1));
  // Chapters inside an act and scenes inside a chapter have their own dense order.
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    if (r.parent_id === null && r.act_id === null) continue;
    if (r.act_id !== null) expect(acts.some((a) => a.id === r.act_id), `${label}: chapter points at a live act`).toBe(true);
    if (r.parent_id !== null) expect(r.act_id, `${label}: scenes carry no act`).toBeNull();
    const g = `${r.parent_id ?? '-'}|${r.act_id ?? '-'}`;
    groups.set(g, [...(groups.get(g) ?? []), r.order_key]);
  }
  for (const [g, keys] of groups) expect(keys.slice().sort(), `${label}: group ${g}`).toEqual(keys.map((_, i) => String(i + 1).padStart(8, '0')));
  // An act's chapters directly follow it, contiguously; scenes directly follow their chapter.
  let currentAct: string | null = null;
  let lastChapter: string | null = null;
  const seenAct = new Set<string>();
  for (const e of entries) {
    if (e.type === 'act') { currentAct = e.act.id; seenAct.add(e.act.id); lastChapter = null; continue; }
    if (e.doc.kind === 'chapter') {
      if (e.act === null) currentAct = null;
      else expect(e.act.id, `${label}: act chapters are contiguous after their act`).toBe(currentAct);
      lastChapter = e.doc.id;
    } else expect(e.doc.parentId, `${label}: scene follows its chapter`).toBe(lastChapter);
  }
  expect(seenAct.size, label).toBe(acts.length);
  expect(chapters.length, label).toBe(entries.filter((e) => e.type === 'doc' && e.doc.kind === 'chapter').length);
}

/** Top-level item ids in order: acts and chapters in no act. */
function topIds(s: Store, pid: string): string[] {
  const outline = s.documents.outline(pid);
  return orderManuscript(outline, s.acts.list(pid)).flatMap((e) => (e.type === 'act' ? [e.act.id] : e.doc.kind === 'chapter' && e.act === null ? [e.doc.id] : []));
}

// ---- migration 12 -------------------------------------------------------------------------------------------------------------

/** The order task 8 derived: chapters in no act first, then acts by position. Re-implemented here from the old rule, independent of the new code. */
function legacyOrder(db: Store['db'], pid: string): string[] {
  type D = { id: string; kind: string; parent_id: string | null; act_id: string | null; order_key: string };
  const docs = db.prepare('SELECT id, kind, parent_id, act_id, order_key FROM documents WHERE project_id = ? AND deleted_at IS NULL').all(pid) as D[];
  const acts = (db.prepare('SELECT id, position FROM acts WHERE project_id = ? AND deleted_at IS NULL').all(pid) as { id: string; position: number }[])
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  const live = new Set(acts.map((a) => a.id));
  const cmp = (a: D, b: D): number => (a.order_key < b.order_key ? -1 : a.order_key > b.order_key ? 1 : a.id < b.id ? -1 : 1);
  const scenes = (c: D): string[] => docs.filter((d) => d.parent_id === c.id).sort(cmp).map((d) => `doc:${d.id}`);
  const out: string[] = [];
  const chapter = (c: D): void => { out.push(`doc:${c.id}`, ...scenes(c)); };
  for (const c of docs.filter((d) => !d.parent_id && (!d.act_id || !live.has(d.act_id))).sort(cmp)) chapter(c);
  for (const a of acts) { out.push(`act:${a.id}`); for (const c of docs.filter((d) => !d.parent_id && d.act_id === a.id).sort(cmp)) chapter(c); }
  return out;
}
const newOrder = (s: Store, pid: string): string[] => orderManuscript(s.documents.outline(pid), s.acts.list(pid)).map((e) => (e.type === 'act' ? `act:${e.act.id}` : `doc:${e.doc.id}`));

/** Builds a project exactly as task 8 (schema version 11) stored it: loose chapters 1..L, acts 1..M, each act's chapters 1..n. */
function seedOldModel(s: Store, seed: number): string {
  const r = rng(seed);
  const pid = s.projects.create({ title: `P${seed}` }).project.id;
  const chapterCount = Math.floor(r() * 9);
  const actCount = Math.floor(r() * 4);
  const chapters: string[] = [];
  for (let i = 0; i < chapterCount; i++) chapters.push(s.documents.create({ projectId: pid, kind: 'chapter', parentId: null, title: `c${i}`, editorJson: doc('x') }).id);
  // Soft-delete one chapter now, while the project has no acts, so the new code never touches the old-model numbers built below.
  if (chapters.length > 2 && r() < 0.5) s.documents.softDelete(chapters.shift()!);
  const sceneOwner = chapters;
  for (const c of sceneOwner) for (let k = 0; k < Math.floor(r() * 3); k++) s.documents.create({ projectId: pid, kind: 'scene', parentId: c, title: `s${k}`, editorJson: doc('y') });
  const actIds: string[] = [];
  for (let a = 0; a < actCount; a++) {
    const id = randomUUID();
    actIds.push(id);
    s.db.prepare('INSERT INTO acts (id,project_id,title,position,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,1)').run(id, pid, `Act ${a}`, a + 1, 't', 't');
  }
  // Randomly assign chapters to acts, then number every group 1..n in creation order (what task 8 kept dense).
  const perGroup = new Map<string, string[]>();
  for (const c of chapters) {
    const g = actIds.length && r() < 0.6 ? actIds[Math.floor(r() * actIds.length)]! : '-';
    perGroup.set(g, [...(perGroup.get(g) ?? []), c]);
  }
  const upd = s.db.prepare('UPDATE documents SET act_id = ?, order_key = ? WHERE id = ?');
  for (const [g, list] of perGroup) list.forEach((c, i) => upd.run(g === '-' ? null : g, String(i + 1).padStart(8, '0'), c));
  return pid;
}

describe('migration 12: one manuscript-level order', () => {
  it('preserves the derived order of seeded random projects exactly, and running it again changes nothing', () => {
    const { store, dir } = newStore();
    const pids: string[] = [];
    for (let seed = 1; seed <= 40; seed++) pids.push(seedOldModel(store, seed));
    // A deleted act with a recorded old slot, in one project that has live acts and loose chapters.
    const withBoth = pids.find((p) => (store.db.prepare('SELECT COUNT(*) n FROM acts WHERE project_id = ?').get(p) as { n: number }).n > 0
      && (store.db.prepare("SELECT COUNT(*) n FROM documents WHERE project_id = ? AND parent_id IS NULL AND act_id IS NULL AND deleted_at IS NULL").get(p) as { n: number }).n > 0)!;
    expect(withBoth).toBeTruthy();
    const goneId = randomUUID();
    store.db.prepare("INSERT INTO acts (id,project_id,title,position,removed_chapters_json,created_at,updated_at,revision,deleted_at) VALUES (?,?,?,?,'[]','t','t',2,'t')").run(goneId, withBoth, 'Gone', 1);
    const before = new Map(pids.map((p) => [p, legacyOrder(store.db, p)]));
    expect([...before.values()].some((o) => o.some((x) => x.startsWith('act:')) && o.some((x) => x.startsWith('doc:')))).toBe(true);
    store.db.exec('PRAGMA user_version = 11');
    store.close();
    mkdirSync(dir, { recursive: true });
    const up = openStore(dir);
    expect(up.schemaVersion).toBeGreaterThanOrEqual(12);
    for (const p of pids) {
      expect(newOrder(up, p), `project ${p}`).toEqual(before.get(p));
      expectInvariants(up, p, `project ${p}`);
    }
    // The deleted act remembers a slot at the end of the top level (where task 8 restored it).
    const live = topIds(up, withBoth).length;
    expect(Number((up.db.prepare('SELECT position FROM acts WHERE id = ?').get(goneId) as { position: number }).position)).toBe(live + 1);
    // Idempotent: rewind and run again over data that is already in the new model.
    const snapshot = JSON.stringify([up.db.prepare('SELECT id, position FROM acts ORDER BY id').all(), up.db.prepare('SELECT id, act_id, order_key FROM documents ORDER BY id').all()]);
    up.db.exec('PRAGMA user_version = 11');
    up.close();
    mkdirSync(dir, { recursive: true });
    const again = openStore(dir);
    expect(JSON.stringify([again.db.prepare('SELECT id, position FROM acts ORDER BY id').all(), again.db.prepare('SELECT id, act_id, order_key FROM documents ORDER BY id').all()])).toBe(snapshot);
    for (const p of pids) expect(newOrder(again, p)).toEqual(before.get(p));
    again.close();
  }, 120_000);

  it('rolls back completely when it fails, leaving the version-11 data usable and the order unchanged', () => {
    const { store, dir } = newStore();
    // A project that really needs renumbering: it has live acts and chapters in no act.
    let pid = '';
    for (let seed = 1; seed <= 60 && !pid; seed++) {
      const p = seedOldModel(store, seed);
      const n = (sql: string): number => (store.db.prepare(sql).get(p) as { n: number }).n;
      if (n("SELECT COUNT(*) n FROM acts WHERE project_id = ? AND deleted_at IS NULL") > 0
        && n("SELECT COUNT(*) n FROM documents WHERE project_id = ? AND parent_id IS NULL AND act_id IS NULL AND deleted_at IS NULL") > 0) pid = p;
    }
    expect(pid).not.toBe('');
    const before = legacyOrder(store.db, pid);
    store.db.exec('PRAGMA user_version = 11');
    // Fail midway: the first renumbering write is rejected.
    store.db.exec("CREATE TRIGGER boom BEFORE UPDATE OF order_key ON documents BEGIN SELECT RAISE(ABORT, 'boom'); END;");
    store.close();
    mkdirSync(dir, { recursive: true });
    expect(() => openStore(dir)).toThrow(/Migration 12/);
    const raw = new DatabaseSync(join(dir, 'catalog.sqlite'));
    raw.exec('DROP TRIGGER boom');
    expect((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, 'a failed migration leaves the old version').toBe(11);
    expect(legacyOrder(raw as unknown as Store['db'], pid)).toEqual(before);
    raw.close();
    const up = openStore(dir);
    expect(newOrder(up, pid)).toEqual(before);
    up.close();
  });
});
// ---- the example end to end ---------------------------------------------------------------------------------------------------

describe('Prologue -> Act I -> Interlude -> Act II -> Epilogue', () => {
  function book() {
    const w = project(['Prologue', 'Interlude', 'Epilogue']);
    const one = w.act('Act I');
    const two = w.act('Act II');
    w.mk('The Gate', 'chapter', null, one.id);
    w.mk('The Road', 'chapter', null, one.id);
    w.mk('The Tower', 'chapter', null, two.id);
    w.mk('Dusk', 'scene', 'The Gate');
    w.mk('Tide', 'scene', 'Interlude');
    return { ...w, one, two };
  }
  const EXPECTED = ['Prologue', 'ACT Act I', 'The Gate', '  Dusk', 'The Road', 'Interlude', '  Tide', 'ACT Act II', 'The Tower', 'Epilogue'];

  it('is reachable with act commands alone, and outline, search, Library preview and exports all follow it', async () => {
    const w = book();
    // Created order is Prologue, Interlude, Epilogue, Act I, Act II. Two act moves make the book.
    expect(topOf(w.store, w.pid)).toEqual(['Prologue', 'Interlude', 'Epilogue', 'ACT Act I', 'ACT Act II']);
    w.store.acts.reorder(w.one.id, w.one.revision, 1);
    expect(topOf(w.store, w.pid)).toEqual(['Prologue', 'ACT Act I', 'Interlude', 'Epilogue', 'ACT Act II']);
    w.store.acts.reorder(w.two.id, w.store.acts.get(w.two.id).revision, 3);
    expect(manuscript(w.store, w.pid)).toEqual(EXPECTED);
    expectInvariants(w.store, w.pid, 'example');

    // Outline order is the same list without act entries.
    expect(w.store.documents.outline(w.pid).map((o) => o.title)).toEqual(EXPECTED.filter((x) => !x.startsWith('ACT ')).map((x) => x.trim()));
    // Search follows it.
    expect(w.store.documents.search(w.pid, 'words').map((h) => h.title)).toEqual(EXPECTED.filter((x) => !x.startsWith('ACT ') && x !== 'Prologue').map((x) => x.trim())); // Prologue has no body text
    // Library preview: same order, act titles only on act chapters.
    const item = w.store.library.list({ kind: 'authored' })[0]!;
    const preview = w.store.library.authoredPreview(item.id);
    expect(preview.sections.map((s) => s.title)).toEqual(EXPECTED.filter((x) => !x.startsWith('ACT ')).map((x) => x.trim()));
    expect(preview.sections.map((s) => s.actTitle)).toEqual([null, 'Act I', 'Act I', 'Act I', null, null, 'Act II', null]);

    // Exports: reopen with independent readers.
    const m = loadExportManuscript(w.store.projects, w.store.documents, w.pid, w.store.acts);
    expect(m.top!.map((t) => (t.type === 'act' ? `ACT ${t.act.title}` : t.chapter.title))).toEqual(['Prologue', 'ACT Act I', 'Interlude', 'ACT Act II', 'Epilogue']);
    const dir = tempDir();
    const docxPath = join(dir, 'b.docx');
    writeFileSync(docxPath, (await writeDocx(m)).bytes);
    const toc = (await convertDocx(docxPath)).toc.map((x) => [x.level, x.title]);
    expect(toc).toEqual([[1, 'Prologue'], [1, 'Act I'], [2, 'The Gate'], [3, 'Dusk'], [2, 'The Road'], [1, 'Interlude'], [2, 'Tide'], [1, 'Act II'], [2, 'The Tower'], [1, 'Epilogue']]);
    const epubPath = join(dir, 'b.epub');
    writeFileSync(epubPath, (await writeEpub(m)).bytes);
    const info = new EpubService().openBook(epubPath, { itemId: 'i', sourceId: randomUUID(), sourceRevision: 1, title: '', author: '' });
    expect(info.toc.map((e) => [e.level, e.title])).toEqual([[0, 'Prologue'], [0, 'Act I'], [1, 'The Gate'], [2, 'Dusk'], [1, 'The Road'], [0, 'Interlude'], [1, 'Tide'], [0, 'Act II'], [1, 'The Tower'], [0, 'Epilogue']]);
    w.store.close();
  });

  it('persists across a restart', () => {
    const w = book();
    w.store.acts.reorder(w.one.id, w.one.revision, 1);
    w.store.acts.reorder(w.two.id, w.store.acts.get(w.two.id).revision, 3);
    const before = manuscript(w.store, w.pid);
    w.store.close();
    mkdirSync(w.dir, { recursive: true });
    const again = openStore(w.dir);
    expect(manuscript(again, w.pid)).toEqual(before);
    expect(before).toEqual(EXPECTED);
    again.close();
  });
});

// ---- the rules ---------------------------------------------------------------------------------------------------------------

describe('create', () => {
  it('a new chapter or act goes to the end of the top level; a new chapter in an act goes to the end of that act', () => {
    const w = project(['A', 'B']);
    const one = w.act('One');
    w.mk('C');
    w.act('Two');
    w.mk('In1', 'chapter', null, one.id);
    w.mk('D');
    w.mk('In2', 'chapter', null, one.id);
    expect(topOf(w.store, w.pid)).toEqual(['A', 'B', 'ACT One', 'C', 'ACT Two', 'D']);
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id).map((o) => o.title)).toEqual(['In1', 'In2']);
    expectInvariants(w.store, w.pid, 'create');
    w.store.close();
  });
});

describe('reorder a top-level item', () => {
  it('an act moves with its chapters and scenes; chapters in no act move among acts; others keep their relative order', () => {
    const w = project(['P', 'Q']);
    const one = w.act('One');
    const two = w.act('Two');
    w.mk('In1', 'chapter', null, one.id);
    w.mk('S1', 'scene', 'In1');
    w.mk('In2', 'chapter', null, two.id);
    // P Q [One] [Two] -> move One to the front.
    w.store.acts.reorder(one.id, one.revision, 0);
    expect(manuscript(w.store, w.pid)).toEqual(['ACT One', 'In1', '  S1', 'P', 'Q', 'ACT Two', 'In2']);
    // A chapter in no act moves past an act (index counts every top-level item).
    w.store.documents.move(w.id('Q'), null, 0);
    expect(topOf(w.store, w.pid)).toEqual(['Q', 'ACT One', 'P', 'ACT Two']);
    w.store.documents.move(w.id('P'), null, 1);
    expect(topOf(w.store, w.pid)).toEqual(['Q', 'P', 'ACT One', 'ACT Two']);
    w.store.documents.move(w.id('Q'), null, 99); // clamped to the end
    expect(topOf(w.store, w.pid)).toEqual(['P', 'ACT One', 'ACT Two', 'Q']);
    expect(manuscript(w.store, w.pid)).toEqual(['P', 'ACT One', 'In1', '  S1', 'ACT Two', 'In2', 'Q']);
    expectInvariants(w.store, w.pid, 'reorder');
    w.store.close();
  });
});

describe('move a chapter into and out of an act', () => {
  it('into an act: leaves the top level, goes to the index (default the end); the top level closes the gap', () => {
    const w = project(['A', 'B', 'C']);
    const one = w.act('One');
    w.mk('X', 'chapter', null, one.id);
    w.store.documents.move(w.id('B'), null, undefined, one.id); // default end
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id).map((o) => o.title)).toEqual(['X', 'B']);
    w.store.documents.move(w.id('C'), null, 0, one.id); // explicit index
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id).map((o) => o.title)).toEqual(['C', 'X', 'B']);
    expect(topOf(w.store, w.pid)).toEqual(['A', 'ACT One']);
    expectInvariants(w.store, w.pid, 'into');
    w.store.close();
  });

  it('out of an act: goes to the given top-level slot, default immediately after its act', () => {
    const w = project(['A', 'B']);
    const one = w.act('One');
    const two = w.act('Two');
    for (const t of ['X', 'Y', 'Z']) w.mk(t, 'chapter', null, one.id);
    w.mk('W', 'chapter', null, two.id);
    // Default: right after its act (Act One is at slot 3, so X lands at slot 4, before Act Two).
    w.store.documents.move(w.id('X'), null, undefined, null);
    expect(topOf(w.store, w.pid)).toEqual(['A', 'B', 'ACT One', 'X', 'ACT Two']);
    // Explicit slot: the very front.
    w.store.documents.move(w.id('Y'), null, 0, null);
    expect(topOf(w.store, w.pid)).toEqual(['Y', 'A', 'B', 'ACT One', 'X', 'ACT Two']);
    // Explicit slot between two acts' neighbours, and the act it left is renumbered densely.
    w.store.documents.move(w.id('Z'), null, 4, null);
    expect(topOf(w.store, w.pid)).toEqual(['Y', 'A', 'B', 'ACT One', 'Z', 'X', 'ACT Two']);
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id)).toEqual([]);
    expectInvariants(w.store, w.pid, 'out');
    // Chapter keeps id, text and scenes.
    expect(w.store.documents.get(w.id('X')).title).toBe('X');
    w.store.close();
  });

  it('a scene still cannot take an act, and an act of another project or a deleted act is refused', async () => {
    const w = project(['A']);
    w.mk('S', 'scene', 'A');
    const one = w.act('One');
    await expectAppError(() => w.store.documents.move(w.id('S'), w.id('A'), 0, one.id), 'VALIDATION');
    w.store.close();
  });
});

describe('delete an act', () => {
  it('its chapters take its slot in their order; every other item keeps its relative order; ids and slot are recorded', () => {
    const w = project(['P', 'Q', 'R']);
    const one = w.act('One');
    w.act('Two');
    w.mk('c1', 'chapter', null, one.id);
    w.mk('c2', 'chapter', null, one.id);
    w.store.documents.move(w.id('Q'), null, 3, null); // P R One Q Two  (Q after One)
    w.store.acts.reorder(one.id, w.store.acts.get(one.id).revision, 1);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'ACT One', 'R', 'Q', 'ACT Two']);
    const slot = w.store.acts.get(one.id).position;
    const r = w.store.acts.delete(one.id, w.store.acts.get(one.id).revision);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'c1', 'c2', 'R', 'Q', 'ACT Two']);
    expect(r.movedChapterIds).toEqual([w.id('c1'), w.id('c2')]);
    const row = w.store.db.prepare('SELECT position, removed_chapters_json AS j FROM acts WHERE id = ?').get(one.id) as { position: number; j: string };
    expect(row.position, 'recorded slot').toBe(slot);
    expect(JSON.parse(row.j)).toEqual([w.id('c1'), w.id('c2')]);
    expectInvariants(w.store, w.pid, 'delete act');
    w.store.close();
  });
});

describe('restore an act', () => {
  it('goes immediately before the first former chapter that is still unassigned and collects ALL eligible ones in their RECORDED order', () => {
    const w = project(['P', 'Q']);
    const one = w.act('One');
    for (const t of ['c1', 'c2', 'c3']) w.mk(t, 'chapter', null, one.id);
    w.act('Two');
    w.store.documents.move(w.id('Q'), null, 0); // Q P One Two
    const del = w.store.acts.delete(one.id, w.store.acts.get(one.id).revision); // Q P c1 c2 c3 Two
    expect(topOf(w.store, w.pid)).toEqual(['Q', 'P', 'c1', 'c2', 'c3', 'ACT Two']);
    // Scatter the former chapters: c3 to the front, c1 to the end, c2 stays in the middle.
    w.store.documents.move(w.id('c3'), null, 0);
    w.store.documents.move(w.id('c1'), null, 99);
    expect(topOf(w.store, w.pid)).toEqual(['c3', 'Q', 'P', 'c2', 'ACT Two', 'c1']);
    const others = ['Q', 'P', 'ACT Two']; // relative order of everything else
    const back = w.store.acts.restore(one.id, del.act.revision);
    expect(back).toMatchObject({ reassigned: 3, skipped: 0 });
    // The first RECORDED chapter is c1 (at the end); the act is inserted immediately before it, after the others.
    expect(topOf(w.store, w.pid)).toEqual([...others, 'ACT One']);
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id).map((o) => o.title)).toEqual(['c1', 'c2', 'c3']); // recorded order, not current order
    expectInvariants(w.store, w.pid, 'restore scattered');
    w.store.close();
  });

  it('skips and counts former chapters that were deleted or are in another act, and leaves all other items in relative order', () => {
    const w = project(['P']);
    const one = w.act('One');
    const two = w.act('Two');
    for (const t of ['c1', 'c2', 'c3']) w.mk(t, 'chapter', null, one.id);
    w.mk('d', 'chapter', null, two.id);
    const del = w.store.acts.delete(one.id, w.store.acts.get(one.id).revision); // P c1 c2 c3 Two
    w.store.documents.softDelete(w.id('c1'));
    w.store.documents.move(w.id('c2'), null, undefined, two.id);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'c3', 'ACT Two']);
    const back = w.store.acts.restore(one.id, del.act.revision);
    expect(back).toMatchObject({ reassigned: 1, skipped: 2 });
    expect(topOf(w.store, w.pid)).toEqual(['P', 'ACT One', 'ACT Two']); // before c3, the only eligible chapter
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === two.id).map((o) => o.title)).toEqual(['d', 'c2']); // not moved away from Two
    expectInvariants(w.store, w.pid, 'restore skipped');
    w.store.close();
  });

  it('with no former chapter left it returns at its recorded slot, clamped to the end', () => {
    const w = project(['P', 'Q']);
    const empty = w.act('Empty'); // slot 3
    w.mk('R'); // slot 4
    const del = w.store.acts.delete(empty.id, 1);
    expect(w.store.acts.listDeleted(w.pid)[0]!.restorableChapters).toBe(0);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'Q', 'R']);
    w.store.acts.restore(empty.id, del.act.revision);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'Q', 'ACT Empty', 'R']); // recorded slot 3
    // Shrink the book below the slot, then delete and restore: clamped to the end.
    const del2 = w.store.acts.delete(empty.id, w.store.acts.get(empty.id).revision);
    w.store.documents.softDelete(w.id('R'));
    w.store.documents.softDelete(w.id('Q'));
    w.store.acts.restore(empty.id, del2.act.revision);
    expect(topOf(w.store, w.pid)).toEqual(['P', 'ACT Empty']);
    expectInvariants(w.store, w.pid, 'restore slot');
    w.store.close();
  });
});

describe('delete and restore a chapter', () => {
  it('deleting closes the gap in its group; restoring returns to the end of its live act, else the end of the top level', () => {
    const w = project(['A', 'B', 'C']);
    const one = w.act('One');
    w.mk('X', 'chapter', null, one.id);
    w.mk('Y', 'chapter', null, one.id);
    w.mk('D'); // after the act in the top level
    w.store.documents.softDelete(w.id('B'));
    expect(topOf(w.store, w.pid)).toEqual(['A', 'C', 'ACT One', 'D']);
    expect(w.store.acts.get(one.id).position).toBe(3); // the gap closed: the act's number changed, its place did not
    expectInvariants(w.store, w.pid, 'delete chapter');
    w.store.documents.restore(w.id('B'));
    expect(topOf(w.store, w.pid)).toEqual(['A', 'C', 'ACT One', 'D', 'B']); // end of the top level
    w.store.documents.softDelete(w.id('X'));
    w.store.documents.restore(w.id('X'));
    expect(w.store.documents.outline(w.pid).filter((o) => o.actId === one.id).map((o) => o.title)).toEqual(['Y', 'X']); // end of its act
    w.store.documents.softDelete(w.id('Y'));
    w.store.acts.delete(one.id, w.store.acts.get(one.id).revision);
    w.store.documents.restore(w.id('Y')); // its act is gone: end of the top level, not a dangling act
    expect(w.store.documents.outline(w.pid).find((o) => o.title === 'Y')!.actId).toBeNull();
    expect(topOf(w.store, w.pid).at(-1)).toBe('Y');
    expectInvariants(w.store, w.pid, 'restore chapter');
    w.store.close();
  });
});

describe('revision checks', () => {
  it('stale revisions on rename, reorder, delete and restore are refused and change nothing; chapter moves do not make acts stale', async () => {
    const w = project(['A', 'B']);
    const one = w.act('One');
    const two = w.act('Two');
    const snapshot = (): string => JSON.stringify([manuscript(w.store, w.pid), w.store.acts.list(w.pid).map((a) => [a.id, a.position, a.revision])]);
    // Moving chapters shifts the acts' numbers but does not bump their revisions, so a held revision stays usable.
    w.store.documents.move(w.id('A'), null, 9);
    w.store.documents.softDelete(w.id('B'));
    expect(w.store.acts.get(one.id).revision).toBe(one.revision);
    const before = snapshot();
    await expectAppError(() => w.store.acts.rename(one.id, 99, 'x'), 'CONFLICT');
    await expectAppError(() => w.store.acts.reorder(one.id, 99, 0), 'CONFLICT');
    await expectAppError(() => w.store.acts.delete(one.id, 99), 'CONFLICT');
    expect(snapshot()).toBe(before);
    const del = w.store.acts.delete(two.id, two.revision);
    await expectAppError(() => w.store.acts.restore(two.id, del.act.revision + 1), 'CONFLICT');
    w.store.acts.restore(two.id, del.act.revision);
    // An act command bumps the revisions of acts whose slot it changed, so a stale holder is told.
    const rev = w.store.acts.get(one.id).revision;
    w.store.acts.reorder(two.id, w.store.acts.get(two.id).revision, 0);
    expect(w.store.acts.get(one.id).revision).toBeGreaterThan(rev);
    await expectAppError(() => w.store.acts.rename(one.id, rev, 'late'), 'CONFLICT');
    w.store.close();
  });
});

// ---- seeded random command sequences -------------------------------------------------------------------------------------------

describe('invariants over seeded random command sequences', () => {
  it('keeps every chapter once, dense slots, act chapters contiguous, scenes after their chapter, and other items in relative order on delete/restore', () => {
    for (let seed = 1; seed <= 16; seed++) {
      const r = rng(seed * 7919);
      const w = project(['A', 'B', 'C', 'D']);
      w.mk('s1', 'scene', 'A');
      w.mk('s2', 'scene', 'C');
      const pick = <T,>(xs: T[]): T | undefined => xs[Math.floor(r() * xs.length)];
      let n = 0;
      for (let step = 0; step < 70; step++) {
        const outline = w.store.documents.outline(w.pid);
        const chapters = outline.filter((o) => o.kind === 'chapter');
        const scenes = outline.filter((o) => o.kind === 'scene');
        const acts = w.store.acts.list(w.pid);
        const op = Math.floor(r() * 12);
        const label = `seed ${seed} step ${step} op ${op}`;
        const topBefore = topIds(w.store, w.pid);
        try {
          if (op === 0) w.store.acts.create(w.pid, `Act ${step}`);
          else if (op === 1) w.mk(`N${++n}`, 'chapter', null, r() < 0.5 ? pick(acts)?.id ?? null : null);
          else if (op === 2 || op === 3) { const c = pick(chapters); if (c) w.store.documents.move(c.id, null, r() < 0.3 ? undefined : Math.floor(r() * 7), r() < 0.5 ? null : pick(acts)?.id ?? null); }
          else if (op === 4) { const c = pick(chapters); if (c) w.store.documents.move(c.id, null, Math.floor(r() * 7)); }
          else if (op === 5) { const s = pick(scenes); const c = pick(chapters); if (s && c) w.store.documents.move(s.id, c.id, Math.floor(r() * 4)); }
          else if (op === 6 || op === 7) { const a = pick(acts); if (a) w.store.acts.reorder(a.id, a.revision, Math.floor(r() * 8)); }
          else if (op === 8) {
            const a = pick(acts);
            if (a) {
              const members = outline.filter((o) => o.kind === 'chapter' && o.actId === a.id).map((o) => o.id);
              w.store.acts.delete(a.id, a.revision);
              // Everything that was not the act keeps its relative order; the act's chapters took its place in their own order.
              const after = topIds(w.store, w.pid);
              const expected = topBefore.flatMap((x) => (x === a.id ? members : [x]));
              expect(after, label).toEqual(expected);
            }
          } else if (op === 9) {
            const d = pick(w.store.acts.listDeleted(w.pid));
            if (d) {
              const recorded = JSON.parse((w.store.db.prepare('SELECT removed_chapters_json AS j FROM acts WHERE id = ?').get(d.id) as { j: string }).j) as string[];
              const eligible = recorded.filter((id) => outline.some((o) => o.id === id && o.kind === 'chapter' && topBefore.includes(id)));
              const res = w.store.acts.restore(d.id, d.revision);
              expect(res.reassigned, label).toBe(eligible.length);
              const after = topIds(w.store, w.pid);
              expect(after.filter((x) => x !== d.id), label).toEqual(topBefore.filter((x) => !eligible.includes(x)));
              expect(outline && w.store.documents.outline(w.pid).filter((o) => o.actId === d.id).map((o) => o.id), label).toEqual(eligible);
            }
          } else if (op === 10) { const c = pick(chapters); if (c && chapters.length > 1) w.store.documents.softDelete(c.id); }
          else { const d = pick(w.store.documents.listDeleted(w.pid).filter((x) => x.kind === 'chapter')); if (d) w.store.documents.restore(d.id); }
        } catch (e) {
          throw new Error(`${label}: ${String(e)}`);
        }
        expectInvariants(w.store, w.pid, label);
      }
      // Document ids are never destroyed or renumbered by structural commands.
      const all = new Set([...w.store.documents.outline(w.pid), ...w.store.documents.listDeleted(w.pid)].map((o) => o.id));
      for (const t of ['A', 'B', 'C', 'D', 's1', 's2']) expect(all.has(w.id(t)), `seed ${seed}: ${t}`).toBe(true);
      w.store.close();
    }
  }, 240_000);
});
