import { createHash } from 'node:crypto';
import { cpSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStagingPlan, ImportService, stagingExistingFromStore } from '@nocturne/documents';
import { all, type Store } from '@nocturne/storage';
import { cleanupTempDirs, newStore, tempDir } from './helpers';

afterEach(cleanupTempDirs);

const NOVEL = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/staging/novel');
const DOCX = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/docx/observatory-notes.docx');

/** Every file below `dir` with its size and content hash. `-shm` is a SQLite scratch file that readers may touch. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith('-shm')) out.push(`${relative(dir, p)}|${statSync(p).size}|${createHash('sha256').update(readFileSync(p)).digest('hex')}`);
    }
  };
  walk(dir);
  return out.sort();
}

function tableCounts(store: Store): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of all(store.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    out[t.name as string] = Number(all(store.db, `SELECT COUNT(*) AS n FROM "${String(t.name)}"`)[0]!.n);
  }
  return out;
}
const changes = (store: Store): number => Number(all(store.db, 'SELECT total_changes() AS n')[0]!.n);

describe('NF-07 staging plan builder writes nothing', () => {
  it('leaves the chosen folder, the managed files and every database table unchanged, and finds existing records', async () => {
    const { store, dir } = newStore();
    const source = join(tempDir(), 'novel');
    cpSync(NOVEL, source, { recursive: true });
    const created = store.projects.create({ title: 'Staging target' });
    const projectId = created.project.id;
    store.lore.create({ projectId, type: 'character', title: 'Someone', aliases: ['Elena Marrow'] });
    store.notes.create({ projectId, title: 'Unsorted thoughts', body: 'x' });
    await store.mentions.whenIdle(); // the lore entry above schedules a background mention reindex (NF-02); let that finish so only the plan builder is measured

    const treeBefore = tree(source);
    const dataBefore = tree(dir);
    const countsBefore = tableCounts(store);
    const changesBefore = changes(store);

    const plan = await buildStagingPlan({ path: source, projectId, existing: stagingExistingFromStore(store, projectId) });

    expect(plan.items.length).toBeGreaterThan(15);
    const via = (rel: string) => plan.items.find((i) => i.relativePath === rel)!.duplicateOf;
    expect(via('Characters/Elena Marrow.md')).toMatchObject([{ kind: 'project-title', recordKind: 'lore', via: 'alias' }]);
    expect(via('Unsorted thoughts.txt')).toMatchObject([{ kind: 'project-title', recordKind: 'note', via: 'title' }]);

    expect(tree(source)).toEqual(treeBefore);
    expect(tree(dir)).toEqual(dataBefore);
    expect(tableCounts(store)).toEqual(countsBefore);
    expect(changes(store)).toBe(changesBefore);
    store.close();
  });

  it('finds the Library original of a Word file by hash, still without writing', async () => {
    const { store, dir } = newStore();
    const imports = new ImportService(store);
    imports.start([DOCX]);
    await imports.whenIdle();
    expect(store.library.list()).toHaveLength(1);

    const copy = join(tempDir(), 'chapters.docx');
    cpSync(DOCX, copy);
    const dataBefore = tree(dir);
    const countsBefore = tableCounts(store);
    const changesBefore = changes(store);

    const plan = await buildStagingPlan({ path: copy, existing: stagingExistingFromStore(store, store.projects.list()[0]?.id ?? '') });
    const sections = plan.items.filter((i) => i.kind === 'section');
    expect(sections).toHaveLength(3);
    for (const i of plan.items) expect(i.duplicateOf).toMatchObject([{ kind: 'library-original', removed: false }]);

    expect(tree(dir)).toEqual(dataBefore);
    expect(tableCounts(store)).toEqual(countsBefore);
    expect(changes(store)).toBe(changesBefore);
    store.close();
  });

  it('a cancelled or refused build also changes nothing', async () => {
    const { store, dir } = newStore();
    const source = join(tempDir(), 'novel');
    cpSync(NOVEL, source, { recursive: true });
    const before = { data: tree(dir), src: tree(source), counts: tableCounts(store) };
    const ac = new AbortController();
    await expect(buildStagingPlan({ path: source, signal: ac.signal, onProgress: (n) => { if (n >= 3) ac.abort(); } })).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(buildStagingPlan({ path: source, limits: { maxEntries: 2 } })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect({ data: tree(dir), src: tree(source), counts: tableCounts(store) }).toEqual(before);
    store.close();
  });
});
