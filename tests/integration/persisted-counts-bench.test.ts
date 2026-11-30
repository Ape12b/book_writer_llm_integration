// Benchmark for persisted counts (NF-01, refinement task 16). By default a SMALL project runs with very generous bounds so CI cannot flake; the full
// large project (2,000 scenes, about 1,000,000 words) is opt-in:   NOCTURNE_BENCH_FULL=1 npx vitest run tests/integration/persisted-counts-bench.test.ts
// It prints the numbers it measured (rebuild, incremental update per save, query) so they can be recorded in docs/VALIDATION_LOG.md.
import { cpus, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { EditorDoc } from '@nocturne/domain';
import { cleanupTempDirs, newStore } from './helpers';
afterEach(cleanupTempDirs);

const FULL = process.env.NOCTURNE_BENCH_FULL === '1';
const CHAPTERS = FULL ? 100 : 10;
const SCENES_PER_CHAPTER = FULL ? 20 : 10;
const WORDS_PER_SCENE = 500;
const SAVES = FULL ? 100 : 30;

const VOCAB = ['lamp', 'gate', 'orchard', 'keeper', 'night', 'tower', 'ferry', "don't", 'well-known', 'dusk', 'river', 'lantern'];
function scene(seed: number, words = WORDS_PER_SCENE): EditorDoc {
  const paragraphs = [];
  let w = 0;
  while (w < words) {
    const n = Math.min(50, words - w);
    paragraphs.push({ type: 'paragraph' as const, attrs: { id: randomUUID() }, content: [{ type: 'text' as const, text: Array.from({ length: n }, (_, i) => VOCAB[(seed + w + i) % VOCAB.length]).join(' ') + '.' }] });
    w += n;
  }
  return { type: 'doc', content: paragraphs };
}
const ms = (f: () => void): number => { const t = performance.now(); f(); return performance.now() - t; };
const median = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;

describe(`counts benchmark (${FULL ? 'FULL: 2,000 scenes, ~1M words' : 'small: 100 scenes, ~50k words'})`, () => {
  it('rebuild, incremental update and query stay within generous bounds', async () => {
    const { store } = newStore();
    const created = store.projects.create({ title: 'Big' });
    const projectId = created.project.id;
    const sceneIds: string[] = [];
    const setup = ms(() => {
      let seed = 0;
      for (let c = 0; c < CHAPTERS; c++) {
        const ch = c === 0 ? store.documents.get(created.firstDocumentId) : store.documents.create({ projectId, kind: 'chapter', parentId: null, title: `Chapter ${c + 1}`, editorJson: scene(seed++, 50) });
        for (let s = 0; s < SCENES_PER_CHAPTER; s++) sceneIds.push(store.documents.create({ projectId, kind: 'scene', parentId: ch.id, title: `Scene ${c + 1}.${s + 1}`, editorJson: scene(seed++) }).id);
      }
    });
    const scenes = CHAPTERS * SCENES_PER_CHAPTER;
    expect(sceneIds).toHaveLength(scenes);
    // The writes above already maintained the counts incrementally.
    expect(store.counts.wordCounts(projectId).state).toBe('fresh');

    store.db.exec('DELETE FROM document_counts');
    let rebuildOutcome: Awaited<ReturnType<typeof store.counts.rebuild>> | undefined;
    const rebuildStart = performance.now();
    rebuildOutcome = await store.counts.rebuild(projectId);
    const rebuildMs = performance.now() - rebuildStart;
    expect(rebuildOutcome.recounted).toBeGreaterThanOrEqual(scenes);

    const queries = Array.from({ length: 5 }, () => ms(() => { store.counts.wordCounts(projectId); }));
    const view = store.counts.wordCounts(projectId);
    expect(view.state).toBe('fresh');
    expect(view.counts.projectWords).toBeGreaterThanOrEqual(scenes * WORDS_PER_SCENE);

    // Incremental: the whole save (document + revision snapshot + count row) and, for reference, only the count row on its own.
    const saves = sceneIds.slice(0, SAVES).map((id, i) => ms(() => {
      const cur = store.documents.get(id);
      store.documents.save({ id, expectedRevision: cur.revision, editorJson: scene(i + 7, WORDS_PER_SCENE + 1) });
    }));
    expect(store.counts.wordCounts(projectId).state).toBe('fresh');

    const report = {
      machine: `${cpus()[0]?.model.trim()} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM, node ${process.version}, ${process.platform}`,
      scenes, words: view.counts.projectWords, setupMs: Math.round(setup), rebuildMs: Math.round(rebuildMs),
      queryMedianMs: +median(queries).toFixed(1), queryMaxMs: +Math.max(...queries).toFixed(1),
      saveMeanMs: +(saves.reduce((a, b) => a + b, 0) / saves.length).toFixed(2), saveMaxMs: +Math.max(...saves).toFixed(1)
    };
    console.log('COUNTS_BENCHMARK ' + JSON.stringify(report));

    // Generous bounds (several times what a slow CI machine needs); they catch an accidental O(n^2), not small regressions.
    expect(rebuildMs).toBeLessThan(FULL ? 120_000 : 20_000);
    expect(median(queries)).toBeLessThan(FULL ? 5_000 : 2_000);
    expect(report.saveMeanMs).toBeLessThan(FULL ? 500 : 500);
    store.close();
  }, FULL ? 1_200_000 : 120_000);
});
