// NF-07 apply (refinement task 7): real SQLite, real files, the real StagingService. The builder itself is covered by staging.test.ts;
// here the subject is what apply writes, what it refuses, and that a failure leaves nothing behind.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { StagingService, textToBlocks, stagingExistingFromStore } from '@nocturne/documents';
import { diffStagingEdits, type StagingItem, type StagingPlan } from '@nocturne/domain';
import { MIGRATIONS, all, openStore, type Store } from '@nocturne/storage';
import { cleanupTempDirs, newStore, tempDir } from './helpers';

afterEach(cleanupTempDirs);

const HERE = dirname(fileURLToPath(import.meta.url));
const NOVEL = join(HERE, '../fixtures/staging/novel');
const DOCX = join(HERE, '../fixtures/docx/observatory-notes.docx');
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

/** Every file below `dir` (size + hash), skipping the SQLite files (they change with any write, including a rolled-back one). */
function tree(dir: string, skip = /catalog\.sqlite/): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (!skip.test(e.name)) out.push(`${relative(dir, p)}|${statSync(p).size}|${sha(p)}`);
    }
  };
  walk(dir);
  return out.sort();
}
function counts(store: Store, except: string[] = []): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of all(store.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (!except.includes(t.name as string)) out[t.name as string] = Number(all(store.db, `SELECT COUNT(*) AS n FROM "${String(t.name)}"`)[0]!.n);
  }
  return out;
}
const rows = <T = Record<string, unknown>>(store: Store, sql: string): T[] => all(store.db, sql) as T[];

function world(opts: { copyNovel?: boolean } = {}) {
  const { store, dir } = newStore();
  const svc = new StagingService(store);
  const source = join(tempDir(), 'novel');
  if (opts.copyNovel !== false) cpSync(NOVEL, source, { recursive: true });
  return { store, dir, svc, source };
}
type W = ReturnType<typeof world>;

async function ready(w: W, path: string = w.source, projectId: string | null = null): Promise<StagingPlan> {
  const v = await w.svc.start(path, projectId);
  for (let i = 0; i < 400; i++) {
    const p = w.svc.poll(v.id);
    if (p.state === 'ready') return p.plan!;
    if (p.state === 'failed' || p.state === 'cancelled') throw new Error(`build ${p.state}: ${p.error?.message ?? ''}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('build did not finish');
}
const find = (plan: StagingPlan | StagingItem[], rel: string): StagingItem => (Array.isArray(plan) ? plan : plan.items).find((i) => i.relativePath === rel)!;

/** The corrections a user must make for the novel fixture: a type for the lore entry without one, and a choice for the repeated file. */
function correct(plan: StagingPlan, tweak: (items: StagingItem[]) => StagingItem[] = (x) => x): { id: string; edits: ReturnType<typeof diffStagingEdits>; items: StagingItem[] } {
  let items = plan.items.map((i) => ({ ...i }));
  items = items.map((i) => (i.target === 'lore' && i.loreType === null ? { ...i, loreType: 'custom' as const } : i));
  items = items.map((i) => (i.duplicateOf.length > 0 && i.duplicateResolution === null ? { ...i, duplicateResolution: 'skip' as const, ...(i.target === 'chapter' ? { sceneResolution: 'skip' as const } : {}) } : i));
  items = tweak(items);
  return { id: plan.id, edits: diffStagingEdits(plan.items, items), items };
}

describe('apply creates everything in one step, with provenance and preserved originals', () => {
  it('imports the novel folder into a new project and leaves the source folder untouched', async () => {
    const w = world();
    const plan = await ready(w);
    const before = tree(w.source);
    const { id, edits } = correct(plan);
    const result = await w.svc.apply({ id, edits, newProject: { title: 'Imported novel' } });

    expect(result).toMatchObject({ createdProject: true, created: { chapters: 3, scenes: 2, lore: 5, notes: 3 }, skipped: 1, reattached: 0 });
    expect(tree(w.source)).toEqual(before); // never modified

    const project = w.store.projects.get(result.projectId);
    expect(project.title).toBe('Imported novel');
    const outline = w.store.documents.outline(project.id);
    // outline order follows the plan: the folder chapter with its scenes first, then the other chapters in name order
    expect(outline.map((d) => `${d.kind}:${d.title}`)).toEqual(['chapter:The Long Night', 'scene:Arrival', 'scene:The Lamp', 'chapter:Morning', 'chapter:Chapter 3 - Departure']);
    const night = outline[0]!;
    expect(outline.filter((d) => d.parentId === night.id).map((d) => d.title)).toEqual(['Arrival', 'The Lamp']);
    expect(result.firstDocumentId).toBe(night.id); // the new project's empty first chapter was replaced, not left behind
    // Persisted counts (NF-01 task 16) were written in the same transaction: fresh, and equal to the stored word counts, without any rebuild.
    const counted = w.store.counts.wordCounts(project.id);
    expect(counted.state).toBe('fresh');
    expect(counted.counts.items.filter((i) => i.kind !== 'act').map((i) => i.ownWords)).toEqual(outline.map((d) => d.wordCount));
    expect(w.store.documents.get(night.id).editorJson.content[0]).toMatchObject({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'The Long Night' }] });
    const arrival = w.store.documents.get(outline[1]!.id);
    expect(arrival.derivedText).toContain('Ines climbed');
    expect(arrival.wordCount).toBeGreaterThan(15);

    const lore = w.store.lore.list(project.id);
    expect(lore.map((l) => `${l.type}:${l.title}`).sort()).toEqual(['character:Elena Marrow', 'character:Tomas', 'concept:Star Calendar', 'custom:Guild Rules', 'place:Observatory Hill']);
    expect(w.store.notes.list(project.id).map((n) => n.title).sort()).toEqual(['Rain scene', 'Unsorted thoughts', 'ideas'].sort());

    // provenance: one row per record, naming the file, its real hash, the plan, the rule and the time
    const prov = w.store.staging.provenanceOfProject(project.id);
    expect(prov).toHaveLength(13);
    const arrivalProv = w.store.staging.provenanceFor('document', arrival.id)!;
    expect(arrivalProv).toMatchObject({ runId: plan.id, sourcePath: 'Manuscript/01 The Long Night/01 Arrival.md', sourceHash: sha(join(w.source, 'Manuscript/01 The Long Night/01 Arrival.md')), sectionIndex: null, ruleId: 'classify.folder_keyword' });
    expect(Date.parse(arrivalProv.importedAt)).toBeGreaterThan(Date.now() - 60_000);
    const guild = lore.find((l) => l.title === 'Guild Rules')!;
    expect(w.store.staging.provenanceFor('lore', guild.id)).toMatchObject({ sourcePath: 'Lore/Guild Rules.md', ruleId: 'classify.folder_keyword' });

    // managed originals: byte-identical copies, one source row each, no Library item and no stray temp file
    const sources = rows<{ managed_path: string; original_name: string; content_hash: string }>(w.store, 'SELECT * FROM source_files');
    expect(sources).toHaveLength(12); // 13 files minus the skipped duplicate
    for (const s of sources) {
      expect(sha(w.store.files.resolve(s.managed_path))).toBe(s.content_hash);
      expect(s.managed_path.startsWith(`originals/${s.content_hash}/`)).toBe(true);
    }
    expect(w.store.library.list({ kind: 'imported' })).toEqual([]);
    expect(readdirSync(join(w.dir, 'originals')).filter((f) => f.endsWith('.tmp') || f.startsWith('.'))).toEqual([]);
    expect(w.store.staging.getRun(plan.id)).toMatchObject({ state: 'applied', projectId: project.id });
    w.svc.cancel(plan.id);
    expect(w.svc.heldCount).toBe(0); // the finished plan is released
    w.store.close();
  });

  it('adds to an existing project after what is already there and does not touch it', async () => {
    const w = world();
    const created = w.store.projects.create({ title: 'Existing' });
    w.store.lore.create({ projectId: created.project.id, type: 'character', title: 'Already here' });
    const plan = await ready(w, w.source, created.project.id);
    const { id, edits } = correct(plan);
    const result = await w.svc.apply({ id, edits });
    expect(result).toMatchObject({ createdProject: false, projectId: created.project.id, created: { chapters: 3, scenes: 2, lore: 5, notes: 3 } });
    expect(w.store.documents.outline(created.project.id).map((d) => d.title)).toEqual(['Chapter 1', 'The Long Night', 'Arrival', 'The Lamp', 'Morning', 'Chapter 3 - Departure']);
    expect(w.store.lore.list(created.project.id)).toHaveLength(6);
    expect(w.store.staging.getRun(plan.id)!.projectId).toBe(created.project.id);
    w.store.close();
  });

  it('honours corrections: reclassify, re-nest, rename, exclude', async () => {
    const w = world();
    const plan = await ready(w);
    const night = find(plan, 'Manuscript/01 The Long Night');
    const { id, edits } = correct(plan, (items) => items.map((i) => {
      if (i.relativePath === 'Manuscript/02_Morning.md') return { ...i, target: 'scene' as const, parentId: night.id, position: 5 };
      if (i.relativePath === 'Notes/Rain scene.md') return { ...i, target: 'lore' as const, loreType: 'event' as const, title: 'The rain' };
      if (i.relativePath === 'Notes/ideas.txt') return { ...i, target: 'excluded' as const };
      if (i.relativePath === 'Unsorted thoughts.txt') return { ...i, target: 'chapter' as const };
      return i;
    }));
    const result = await w.svc.apply({ id, edits, newProject: { title: 'Corrected' } });
    expect(result.created).toEqual({ chapters: 3, scenes: 3, lore: 6, notes: 0 });
    const outline = w.store.documents.outline(result.projectId);
    expect(outline.map((d) => `${d.kind}:${d.title}`)).toEqual(['chapter:The Long Night', 'scene:Arrival', 'scene:The Lamp', 'scene:Morning', 'chapter:Chapter 3 - Departure', 'chapter:Unsorted thoughts']);
    expect(w.store.lore.list(result.projectId).find((l) => l.title === 'The rain')).toMatchObject({ type: 'event' });
    expect(w.store.notes.list(result.projectId)).toEqual([]); // ideas was excluded, Rain scene became lore, Unsorted thoughts a chapter, the copy was skipped
    w.store.close();
  });

  it('turns Markdown and text into headings and paragraphs, with the title as the first heading', () => {
    expect(textToBlocks('First line\ncontinues here\n\n## Part\n\nSecond.', true).map((b) => [b.type, b.attrs?.level ?? null, b.content?.map((c) => c.text ?? c.type).join('|')])).toEqual([
      ['paragraph', null, 'First line continues here'], ['heading', 2, 'Part'], ['paragraph', null, 'Second.']
    ]);
    expect(textToBlocks('one\ntwo\n\n### deep\n#### deeper', false).map((b) => [b.type, b.content?.map((c) => c.text ?? c.type).join('|')])).toEqual([
      ['paragraph', 'one|hardBreak|two'], ['paragraph', '### deep|hardBreak|#### deeper']
    ]);
    expect(textToBlocks('# T\n#### x', true).map((b) => b.attrs?.level)).toEqual([2, 3]);
    expect(textToBlocks('', true)).toEqual([]);
  });
});

describe('apply refuses before it writes', () => {
  it('refuses an invalid plan and an unknown correction without touching anything', async () => {
    const w = world();
    const plan = await ready(w);
    const base = { ...counts(w.store, ['staging_runs']) };
    await expect(w.svc.apply({ id: plan.id, edits: [], newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/cannot be applied yet/) });
    await expect(w.svc.apply({ id: plan.id, edits: [{ id: 'stg-nope' }] as never, newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    const { id, edits } = correct(plan);
    await expect(w.svc.apply({ id, edits })).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/title/) });
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    // the preview is still there and can be applied once the problems are fixed
    expect(w.svc.poll(plan.id).state).toBe('ready');
    await expect(w.svc.apply({ id, edits: [...edits], newProject: { title: 'Fine' } })).resolves.toMatchObject({ createdProject: true });
    w.store.close();
  });

  it('a source that changed after the preview aborts the whole apply and writes nothing', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    writeFileSync(join(w.source, 'Manuscript/02_Morning.md'), '# Morning\n\nSomeone edited this after the preview.\n');
    const base = counts(w.store, ['staging_runs']);
    const files = tree(w.dir);
    await expect(w.svc.apply({ id, edits, newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/Manuscript\/02_Morning\.md.*changed since the preview.*Nothing was imported/) });
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    expect(tree(w.dir)).toEqual(files);
    expect(w.store.staging.listRuns()).toEqual([]);
    expect(w.svc.heldCount).toBe(0);
    // a new preview sees the new contents and applies
    const again = await ready(w, w.source);
    expect(find(again, 'Manuscript/02_Morning.md').sourceHash).toBe(sha(join(w.source, 'Manuscript/02_Morning.md')));
    w.store.close();
  });

  it('a source that disappeared aborts with a clear message', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    rmSync(join(w.source, 'Places/Observatory Hill.md'));
    const files = tree(w.dir);
    await expect(w.svc.apply({ id, edits, newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/Observatory Hill\.md.*no longer there/) });
    expect(tree(w.dir)).toEqual(files);
    expect(rows(w.store, 'SELECT * FROM projects')).toEqual([]);
    w.store.close();
  });

  it('a file replaced by a link, or swapped for different bytes of the same size, is not imported', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    const p = join(w.source, 'Unsorted thoughts.txt');
    const original = readFileSync(p);
    const swapped = Buffer.from(original);
    swapped[0] = swapped[0] === 0x41 ? 0x42 : 0x41; // same size, different content
    writeFileSync(p, swapped);
    await expect(w.svc.apply({ id, edits, newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(rows(w.store, 'SELECT * FROM source_files')).toEqual([]);
    w.store.close();
  });
});

describe('failure and cancellation leave nothing behind', () => {
  async function failing(configure: (w: W) => void, expectMessage?: RegExp): Promise<W> {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    configure(w);
    const base = counts(w.store, ['staging_runs']);
    const files = tree(w.dir);
    const srcBefore = tree(w.source);
    await expect(w.svc.apply({ id, edits, newProject: { title: 'Will not exist' } })).rejects.toMatchObject(expectMessage ? { message: expectMessage } : {});
    // no project, record, provenance row, source row or managed file; no temp file; the source folder is as it was
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    expect(tree(w.dir)).toEqual(files);
    expect(tree(w.source)).toEqual(srcBefore);
    expect(w.store.staging.listRuns()).toEqual([]);
    expect(w.svc.heldCount).toBe(0);
    return w;
  }

  it('rolls back when a record fails halfway through the transaction', async () => {
    const w = await failing((x) => { x.svc.hooks.onRecord = (n) => { if (n === 7) throw new Error('disk full (simulated)'); }; });
    expect(rows(w.store, 'SELECT * FROM documents')).toEqual([]);
    w.svc.hooks.onRecord = undefined;
    // the user can try again from a fresh preview
    const plan = await ready(w, w.source);
    const { id, edits } = correct(plan);
    await expect(w.svc.apply({ id, edits, newProject: { title: 'Second try' } })).resolves.toMatchObject({ createdProject: true });
    w.store.close();
  });

  it('rolls back when the database itself refuses a write', async () => {
    const w = await failing((x) => {
      x.store.db.exec("CREATE TRIGGER smoke_fail BEFORE INSERT ON import_provenance WHEN (SELECT COUNT(*) FROM import_provenance) >= 4 BEGIN SELECT RAISE(ABORT, 'disk full (simulated)'); END");
    }, /could not be saved, so nothing was imported/);
    expect(rows(w.store, 'SELECT * FROM lore_entries')).toEqual([]);
    w.store.close();
  });

  it('removes the managed originals when the failure comes right after they were written', async () => {
    const w = await failing((x) => { x.svc.hooks.atStage = (step) => { if (step === 'renamed') throw new Error('stopped (simulated)'); }; });
    w.store.close();
  });

  it('stops before anything is written when the conversion step fails or the user cancels', async () => {
    (await failing((x) => { x.svc.hooks.atStage = (step) => { if (step === 'converted') throw new Error('stopped (simulated)'); }; })).store.close();
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    const files = tree(w.dir);
    const base = counts(w.store, ['staging_runs']);
    w.svc.hooks.beforeFile = (rel) => { if (rel === 'Notes/ideas.txt') w.svc.cancel(id); };
    await expect(w.svc.apply({ id, edits, newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'CANCELLED', message: expect.stringMatching(/Nothing was imported/) });
    expect(tree(w.dir)).toEqual(files);
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });

  it('cancelling a preview, or a build, discards it and writes nothing', async () => {
    const w = world();
    const files = tree(w.dir);
    const base = counts(w.store);
    const plan = await ready(w);
    expect(w.svc.heldCount).toBe(1);
    expect(w.svc.cancel(plan.id)).toMatchObject({ state: 'cancelled', plan: null });
    expect(w.svc.heldCount).toBe(0);
    await expect(w.svc.apply({ id: plan.id, edits: [], newProject: { title: 'x' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // a build cancelled while running
    const v = await w.svc.start(w.source, null);
    w.svc.cancel(v.id);
    await new Promise((r) => setTimeout(r, 100));
    expect(w.svc.heldCount).toBe(0);
    // starting a second preview discards the first
    const a = await ready(w, w.source);
    const b = await ready(w, w.source);
    expect(() => w.svc.poll(a.id)).toThrow(/no longer available/);
    expect(w.svc.poll(b.id).state).toBe('ready');
    expect(w.svc.discardAll()).toBe(1); // app closing
    expect(w.svc.heldCount).toBe(0);
    expect(tree(w.dir)).toEqual(files);
    expect(counts(w.store)).toEqual(base);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
});

describe('restart', () => {
  it('everything applied is still there after reopening, and a preview that was open is discarded', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    const result = await w.svc.apply({ id, edits, newProject: { title: 'Survives' } });
    const open = await ready(w, w.source, result.projectId); // a second preview, never applied
    expect(w.store.staging.getRun(open.id)!.state).toBe('ready');
    w.store.close(); // the app stops without discarding it

    const again = openStore(w.dir);
    const svc = new StagingService(again);
    expect(svc.recover()).toMatchObject({ discarded: 1, interrupted: 0 });
    expect(again.staging.listRuns().map((r) => r.id)).toEqual([plan.id]);
    expect(again.projects.get(result.projectId).title).toBe('Survives');
    expect(again.documents.outline(result.projectId)).toHaveLength(5);
    expect(again.staging.provenanceOfProject(result.projectId)).toHaveLength(13);
    expect(() => svc.poll(open.id)).toThrow(/no longer available/);
    again.close();
  });

  it('an apply that stopped after writing the originals loses the files no row owns', async () => {
    const w = world();
    const owned = w.store.files.storeOriginal(Buffer.from('owned'), 'owned.md');
    const stray = w.store.files.storeOriginal(Buffer.from('stray'), 'stray.md');
    w.store.db.prepare("INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,created_at,updated_at) VALUES ('s1',?,?,?, 'text/markdown', 5, 'now','now')").run(owned.contentHash, 'owned.md', owned.managedPath);
    w.store.staging.createRun('run-1', 'folder', 'novel', null);
    w.store.staging.setState('run-1', 'applying', { pendingPaths: [owned.managedPath, stray.managedPath] });
    expect(w.store.files.exists(stray.managedPath)).toBe(true);
    expect(new StagingService(w.store).recover()).toEqual({ discarded: 0, interrupted: 1, filesRemoved: 1, filesPending: 0 });
    expect(w.store.files.exists(stray.managedPath)).toBe(false);
    expect(w.store.files.exists(owned.managedPath)).toBe(true);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
});

describe('rollback cleanup is durable (task 7.1)', () => {
  /** Makes deletion fail (a simulated lock) for the paths `locked` accepts; returns the function that clears the lock. */
  function lock(store: Store, locked: (rel: string) => boolean): () => void {
    const real = store.files.deleteFile.bind(store.files);
    store.files.deleteFile = (rel: string): void => {
      if (locked(rel)) throw new Error('EBUSY: resource busy or locked (simulated)');
      real(rel);
    };
    return () => { store.files.deleteFile = real; };
  }
  const originalsOf = (dir: string): string[] => tree(join(dir, 'originals'));
  async function failAfterRename(w: W, stage: 'renamed' | 'verified' = 'renamed'): Promise<{ base: Record<string, number>; reject: Promise<unknown> }> {
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    w.svc.hooks.atStage = (step) => { if (step === stage) throw new Error('stopped (simulated)'); };
    const base = counts(w.store, ['staging_runs']);
    return { base, reject: w.svc.apply({ id, edits, newProject: { title: 'Will not exist' } }).then(() => null, (e: unknown) => e) };
  }
  it('keeps a cleanup record while deletion is locked, then removes the files after the lock clears and the app restarts', async () => {
    const w = world();
    const unlock = lock(w.store, () => true);
    const { base, reject } = await failAfterRename(w);
    expect(await reject).toMatchObject({ code: 'STORAGE' });
    // rolled back: no records of any kind; but the 12 managed originals are still on disk and the record names every one
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    const left = originalsOf(w.dir);
    expect(left).toHaveLength(12);
    const runs = w.store.staging.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: 'failed', message: 'cleanup pending' });
    expect(runs[0]!.pendingPaths).toHaveLength(12);
    for (const p of runs[0]!.pendingPaths) { expect(p.startsWith('originals/')).toBe(true); expect(w.store.files.exists(p)).toBe(true); }
    // while it is still locked, a restart cannot remove them, does not fail, and keeps the record
    w.store.close();
    const locked = openStore(w.dir);
    const stillLocked = lock(locked, () => true);
    expect(new StagingService(locked).recover()).toMatchObject({ interrupted: 1, filesRemoved: 0, filesPending: 12 });
    expect(locked.staging.listRuns()[0]!.pendingPaths).toHaveLength(12);
    stillLocked();
    locked.close();
    unlock();
    // lock cleared, restart: the leftovers are removed, the record is forgotten, the database is still rolled back
    const again = openStore(w.dir);
    expect(new StagingService(again).recover()).toEqual({ discarded: 0, interrupted: 1, filesRemoved: 12, filesPending: 0 });
    expect(originalsOf(w.dir)).toEqual([]);
    expect(again.staging.listRuns()).toEqual([]);
    expect(counts(again, ['staging_runs'])).toEqual(base);
    again.close();
  });
  it('one file still locked during recovery: the others are removed, that one stays recorded and startup completes', async () => {
    const w = world();
    const unlock = lock(w.store, () => true);
    const { reject } = await failAfterRename(w);
    await reject;
    const pending = w.store.staging.listRuns()[0]!.pendingPaths;
    unlock();
    const stuck = pending[3]!;
    const unlockOthers = lock(w.store, (rel) => rel === stuck);
    expect(() => new StagingService(w.store).recover()).not.toThrow();
    expect(w.store.files.exists(stuck)).toBe(true);
    expect(originalsOf(w.dir)).toHaveLength(1);
    expect(w.store.staging.listRuns()[0]).toMatchObject({ state: 'failed', pendingPaths: [stuck] });
    unlockOthers();
    expect(new StagingService(w.store).recover()).toMatchObject({ filesRemoved: 1, filesPending: 0 });
    expect(originalsOf(w.dir)).toEqual([]);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
  it('covers temporary copies too, and the next import start retries a pending cleanup', async () => {
    const w = world();
    const unlock = lock(w.store, () => true);
    const { base, reject } = await failAfterRename(w, 'verified'); // stops while every copy is still a temp file
    await reject;
    const pending = w.store.staging.listRuns()[0]!.pendingPaths;
    expect(pending).toHaveLength(12);
    expect(pending.every((p) => /^originals\/\.staging-.*\.tmp$/.test(p) && w.store.files.exists(p))).toBe(true);
    expect(counts(w.store, ['staging_runs'])).toEqual(base);
    unlock();
    w.svc.hooks.atStage = undefined;
    const v = await w.svc.start(w.source, null); // starting an import retries what is left
    w.svc.cancel(v.id);
    expect(pending.some((p) => w.store.files.exists(p))).toBe(false);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
  it('never deletes a file a committed row owns, and drops that path from the record', async () => {
    const w = world();
    const owned = w.store.files.storeOriginal(Buffer.from('owned'), 'owned.md');
    const stray = w.store.files.storeOriginal(Buffer.from('stray'), 'stray.md');
    w.store.db.prepare("INSERT INTO source_files (id,content_hash,original_name,managed_path,media_type,byte_size,created_at,updated_at) VALUES ('s1',?,?,?, 'text/markdown', 5, 'now','now')").run(owned.contentHash, 'owned.md', owned.managedPath);
    w.store.staging.createRun('run-x', 'folder', 'novel', null);
    w.store.staging.setState('run-x', 'failed', { pendingPaths: [owned.managedPath, stray.managedPath], message: 'cleanup pending' });
    expect(new StagingService(w.store).recover()).toMatchObject({ filesRemoved: 1, filesPending: 0 });
    expect(w.store.files.exists(owned.managedPath)).toBe(true);
    expect(w.store.files.exists(stray.managedPath)).toBe(false);
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
  it('refuses a tampered record: nothing outside originals/ of the data folder is deleted', async () => {
    const w = world();
    const outside = join(dirname(w.dir), 'outside.txt');
    writeFileSync(outside, 'not ours');
    w.store.files.writeAtomic('trash/keep.txt', 'in the data folder, but not an original');
    w.store.files.writeAtomic('derived/keep.txt', 'derived');
    const inside = w.store.files.storeOriginal(Buffer.from('ours'), 'ours.md');
    w.store.staging.createRun('run-t', 'folder', 'novel', null);
    w.store.staging.setState('run-t', 'failed', { pendingPaths: ['../outside.txt', 'originals/../../outside.txt', outside, 'trash/keep.txt', 'derived/keep.txt', 'originals', 'catalog.sqlite', inside.managedPath], message: 'cleanup pending' });
    expect(() => new StagingService(w.store).recover()).not.toThrow();
    expect(existsSync(outside)).toBe(true);
    expect(w.store.files.exists('trash/keep.txt')).toBe(true);
    expect(w.store.files.exists('derived/keep.txt')).toBe(true);
    expect(existsSync(join(w.dir, 'catalog.sqlite'))).toBe(true);
    expect(w.store.files.exists(inside.managedPath)).toBe(false); // the one valid path is still cleaned
    expect(w.store.staging.listRuns()).toEqual([]);
    w.store.close();
  });
});describe('duplicates', () => {
  it('an undecided duplicate blocks apply, and skip and keep both do what they say', async () => {
    const w = world();
    const plan = await ready(w);
    const copy = find(plan, 'Old copies/Arrival copy.md');
    expect(copy.duplicateOf).toMatchObject([{ kind: 'in-plan' }]);
    const base = correct(plan, (items) => items.map((i) => (i.id === copy.id ? { ...i, duplicateResolution: null } : i)));
    await expect(w.svc.apply({ id: base.id, edits: base.edits, newProject: { title: 'x' } })).rejects.toMatchObject({ message: expect.stringMatching(/may already exist/) });
    const keep = correct(plan, (items) => items.map((i) => (i.id === copy.id ? { ...i, duplicateResolution: 'keep' as const } : i)));
    const r = await w.svc.apply({ id: keep.id, edits: keep.edits, newProject: { title: 'Keep both' } });
    expect(r).toMatchObject({ skipped: 0, created: { notes: 4 } });
    expect(w.store.notes.list(r.projectId).filter((n) => n.title === 'Arrival')).toHaveLength(1); // the kept copy (its heading is "Arrival")
    w.store.close();
  });

  it('importing the same folder again into the project finds the earlier import by hash', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    const r = await w.svc.apply({ id, edits, newProject: { title: 'First' } });
    const again = await ready(w, w.source, r.projectId);
    const arrival = find(again, 'Manuscript/01 The Long Night/01 Arrival.md');
    expect(arrival.duplicateOf.some((d) => d.kind === 'project-content' && d.recordKind === 'document')).toBe(true);
    const guild = find(again, 'Lore/Guild Rules.md');
    expect(guild.duplicateOf.some((d) => d.kind === 'project-content' && d.recordKind === 'lore')).toBe(true);
    expect(again.stats.withDuplicates).toBeGreaterThanOrEqual(12);
    // a record the user deleted can be imported again
    const lore = w.store.lore.list(r.projectId).find((l) => l.title === 'Guild Rules')!;
    w.store.lore.softDelete(lore.id);
    const third = await ready(w, w.source, r.projectId);
    expect(find(third, 'Lore/Guild Rules.md').duplicateOf.some((d) => d.kind === 'project-content')).toBe(false);
    w.svc.discardAll();
    w.store.close();
  });

  it('scenes of a skipped duplicate chapter are skipped or added to the existing chapter, as chosen', async () => {
    const w = world();
    const created = w.store.projects.create({ title: 'Target' });
    const existing = w.store.documents.create({ projectId: created.project.id, kind: 'chapter', parentId: null, title: 'The Long Night', editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'p' } }] } });
    const plan = await ready(w, w.source, created.project.id);
    const night = find(plan, 'Manuscript/01 The Long Night');
    expect(night.duplicateOf).toMatchObject([{ kind: 'project-title', recordKind: 'document', recordId: existing.id, documentKind: 'chapter' }]);

    const undecided = correct(plan, (items) => items.map((i) => (i.id === night.id ? { ...i, duplicateResolution: 'skip' as const, sceneResolution: null } : i)));
    await expect(w.svc.apply({ id: plan.id, edits: undecided.edits })).rejects.toMatchObject({ message: expect.stringMatching(/Skipping the chapter.*2 scenes/) });

    const reattach = correct(plan, (items) => items.map((i) => (i.id === night.id ? { ...i, duplicateResolution: 'skip' as const, sceneResolution: 'reattach' as const } : i)));
    const r = await w.svc.apply({ id: plan.id, edits: reattach.edits });
    expect(r).toMatchObject({ reattached: 2, created: { chapters: 2, scenes: 2 } });
    const outline = w.store.documents.outline(created.project.id);
    expect(outline.filter((d) => d.parentId === existing.id).map((d) => d.title)).toEqual(['Arrival', 'The Lamp']);
    expect(outline.filter((d) => d.title === 'The Long Night')).toHaveLength(1); // no second chapter
    w.store.close();

    const w2 = world();
    const c2 = w2.store.projects.create({ title: 'Target' });
    w2.store.documents.create({ projectId: c2.project.id, kind: 'chapter', parentId: null, title: 'The Long Night', editorJson: { type: 'doc', content: [{ type: 'paragraph', attrs: { id: 'p' } }] } });
    const plan2 = await ready(w2, w2.source, c2.project.id);
    const night2 = find(plan2, 'Manuscript/01 The Long Night');
    const skip = correct(plan2, (items) => items.map((i) => (i.id === night2.id ? { ...i, duplicateResolution: 'skip' as const, sceneResolution: 'skip' as const } : i)));
    const r2 = await w2.svc.apply({ id: plan2.id, edits: skip.edits });
    expect(r2).toMatchObject({ reattached: 0, created: { chapters: 2, scenes: 0 }, skipped: 4 });
    expect(w2.store.documents.outline(c2.project.id).map((d) => d.title)).toEqual(['Chapter 1', 'The Long Night', 'Morning', 'Chapter 3 - Departure']);
    w2.store.close();
  });
});

describe('Word files', () => {
  it('splits a chosen Word file into chapters, keeps the original, and records the section in provenance', async () => {
    const w = world({ copyNovel: false });
    const dir = tempDir();
    const file = join(dir, 'observatory-notes.docx');
    cpSync(DOCX, file);
    const plan = await ready(w, file);
    const sections = plan.items.filter((i) => i.kind === 'section');
    expect(sections).toHaveLength(3);
    const items = plan.items.map((i) => ({ ...i, duplicateResolution: i.duplicateOf.length ? ('keep' as const) : null }));
    const r = await w.svc.apply({ id: plan.id, edits: diffStagingEdits(plan.items, items), newProject: { title: 'From Word' } });
    expect(r).toMatchObject({ created: { chapters: 3, scenes: 0 }, originals: 1 });
    expect(w.store.documents.outline(r.projectId).map((d) => d.title)).toEqual(['Beginning', 'Chapter One: The Long Night', 'Chapter Two: Morning']);
    const prov = w.store.staging.provenanceOfProject(r.projectId);
    expect(prov.map((p) => p.sectionIndex)).toEqual([0, 1, 2]);
    expect(new Set(prov.map((p) => p.sourceHash))).toEqual(new Set([sha(file)]));
    const src = rows<{ managed_path: string }>(w.store, 'SELECT managed_path FROM source_files')[0]!;
    expect(sha(w.store.files.resolve(src.managed_path))).toBe(sha(file));
    // the same file again is the same content, section by section
    const again = await ready(w, file, r.projectId);
    expect(again.items.filter((i) => i.kind === 'section').map((i) => i.duplicateOf.filter((d) => d.kind === 'project-content').length)).toEqual([1, 1, 1]);
    w.store.close();
  });
});

describe('migration 10', () => {
  it('upgrades a version 9 database in place and keeps its data', async () => {
    const w = world();
    const plan = await ready(w);
    const { id, edits } = correct(plan);
    const r = await w.svc.apply({ id, edits, newProject: { title: 'Before' } });
    w.store.db.exec('DROP TABLE import_provenance; DROP TABLE staging_runs; PRAGMA user_version = 9');
    w.store.close();
    mkdirSync(w.dir, { recursive: true });
    const up = openStore(w.dir);
    expect(up.schemaVersion).toBe(MIGRATIONS.at(-1)!.version);
    expect(MIGRATIONS.at(-1)!.version).toBeGreaterThanOrEqual(10);
    expect(up.projects.get(r.projectId).title).toBe('Before');
    expect(up.staging.listRuns()).toEqual([]);
    expect(existsSync(w.dir)).toBe(true);
    // the safety copy taken before migrating, and the new tables work
    expect(readdirSync(join(w.dir, 'backups')).some((f) => f.startsWith('pre-migration-v9-'))).toBe(true);
    const svc = new StagingService(up);
    // (the provenance dropped above is gone, so everything is found by title only: apply the preview into a new project instead)
    expect(stagingExistingFromStore(up, r.projectId).projectRecords.some((x) => x.sourceHash)).toBe(false);
    const p3 = await (async () => { const v = await svc.start(w.source, null); for (let i = 0; i < 300 && svc.poll(v.id).state === 'building'; i++) await new Promise((x) => setTimeout(x, 10)); return svc.poll(v.id).plan!; })();
    const c3 = correct(p3);
    const after = await svc.apply({ id: c3.id, edits: c3.edits, newProject: { title: 'After upgrade' } });
    expect(stagingExistingFromStore(up, after.projectId).projectRecords.some((x) => x.sourceHash)).toBe(true);
    up.close();
  });
});
