// Benchmark for the persisted mention index (NF-02, refinement task 17). By default a SMALL project runs with very generous bounds so CI cannot flake; the
// full large project (2,000 scenes, about 1,000,000 words, 300 lore entries with aliases) is opt-in:
//   NOCTURNE_BENCH_FULL=1 npx vitest run tests/integration/mention-index-bench.test.ts
// It prints the numbers it measured (full rebuild, per-save reindex, lore-edit reindex, queries) so they can be recorded in docs/VALIDATION_LOG.md.
import { cpus, totalmem } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { mentionNode, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { cleanupTempDirs, newStore } from './helpers';
afterEach(cleanupTempDirs);

const FULL = process.env.NOCTURNE_BENCH_FULL === '1';
const CHAPTERS = FULL ? 100 : 10;
const SCENES_PER_CHAPTER = FULL ? 20 : 10;
const LORE = FULL ? 300 : 60;
const WORDS_PER_SCENE = 500;
const SAVES = FULL ? 100 : 30;

const VOCAB = ['lamp', 'gate', 'orchard', 'keeper', 'night', 'tower', 'ferry', "don't", 'well-known', 'dusk', 'river', 'lantern'];
const FIRST = ['Mira', 'Aldric', 'Wren', 'Tobias', 'Ysolde', 'Corin', 'Petra', 'Hale', 'Isolde', 'Bram'];
const LAST = ['Vale', 'Thorne', 'Ashdown', 'Marlow', 'Quill', 'Fenwick', 'Rook', 'Sable', 'Hollis', 'Dunmore'];
const loreName = (i: number): string => `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}${i >= 100 ? ` ${Math.floor(i / 100) + 1}` : ''}`;

function scene(seed: number, names: string[], words = WORDS_PER_SCENE, explicitId?: string): EditorDoc {
  const paragraphs: EditorNode[] = [];
  let w = 0, p = 0;
  while (w < words) {
    const n = Math.min(50, words - w);
    const parts: string[] = [];
    for (let i = 0; i < n; i++) parts.push(VOCAB[(seed + w + i) % VOCAB.length]!);
    // a lore name about every second paragraph and a possessive now and then; an alias (first name) every third
    const name = names[(seed * 7 + p) % names.length]!;
    if (p % 2 === 0) parts.splice(10, 0, p % 4 === 0 ? `${name}'s` : name);
    if (p % 3 === 0) parts.splice(25, 0, name.split(' ')[0]!);
    const content: EditorNode[] = [{ type: 'text', text: parts.join(' ') + '. ' }];
    if (explicitId && p === 0) content.push(mentionNode(explicitId, 'the Keeper'), { type: 'text', text: ' watched.' });
    paragraphs.push({ type: 'paragraph', attrs: { id: randomUUID() }, content });
    w += n; p++;
  }
  return { type: 'doc', content: paragraphs };
}
const ms = (f: () => void): number => { const t = performance.now(); f(); return performance.now() - t; };
const median = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;

describe(`mention index benchmark (${FULL ? 'FULL: 2,000 scenes, ~1M words, 300 lore entries' : `small: ${CHAPTERS * SCENES_PER_CHAPTER} scenes, ${LORE} lore entries`})`, () => {
  it('rebuild, incremental update, lore-edit reindex and queries stay within generous bounds', async () => {
    const { store } = newStore();
    const created = store.projects.create({ title: 'Big' });
    const projectId = created.project.id;
    const names = Array.from({ length: LORE }, (_, i) => loreName(i));
    const lore = names.map((title, i) => store.lore.create({ projectId, type: 'character', title, aliases: [names[i]!.split(' ')[0]!] })); // first names collide: real ambiguity
    await store.mentions.whenIdle();
    const sceneIds: string[] = [];
    const setup = ms(() => {
      let seed = 0;
      for (let c = 0; c < CHAPTERS; c++) {
        const ch = c === 0 ? store.documents.get(created.firstDocumentId) : store.documents.create({ projectId, kind: 'chapter', parentId: null, title: `Chapter ${c + 1}`, editorJson: scene(seed++, names, 50) });
        for (let s = 0; s < SCENES_PER_CHAPTER; s++) sceneIds.push(store.documents.create({ projectId, kind: 'scene', parentId: ch.id, title: `Scene ${c + 1}.${s + 1}`, editorJson: scene(seed++, names, WORDS_PER_SCENE, lore[0]!.id) }).id);
      }
    });
    const scenes = CHAPTERS * SCENES_PER_CHAPTER;
    expect(sceneIds).toHaveLength(scenes);
    // The first chapter was written before any lore existed, so it is stale (lore) until the scheduled reindex ran; the other writes were incremental.
    await store.mentions.whenIdle();
    expect(store.mentions.loreMentions(projectId).state).toBe('fresh');

    store.db.exec('DELETE FROM mention_index; DELETE FROM mention_ambiguity; DELETE FROM document_mention_state');
    const rebuildStart = performance.now();
    const rebuilt = await store.mentions.rebuild(projectId);
    const rebuildMs = performance.now() - rebuildStart;
    expect(rebuilt.reindexed).toBeGreaterThanOrEqual(scenes);

    const queries = Array.from({ length: 5 }, () => ms(() => { store.mentions.loreMentions(projectId); }));
    const view = store.mentions.loreMentions(projectId);
    expect(view.state).toBe('fresh');
    expect(view.entries).toHaveLength(LORE);
    expect(view.totals.explicit).toBeGreaterThanOrEqual(scenes);
    const listMs = Array.from({ length: 5 }, () => ms(() => { store.mentions.loreMentionList({ projectId, loreId: lore[0]!.id }); }));
    const rows = (store.db.prepare('SELECT COUNT(*) AS n FROM mention_index').get() as { n: number }).n;

    // Incremental: the whole save (document + revision snapshot + count row + mention rows).
    const saves = sceneIds.slice(0, SAVES).map((id, i) => ms(() => {
      const cur = store.documents.get(id);
      store.documents.save({ id, expectedRevision: cur.revision, editorJson: scene(i + 7, names, WORDS_PER_SCENE + 1, lore[0]!.id) });
    }));
    expect(store.mentions.loreMentions(projectId).state).toBe('fresh');

    // Lore edit: an alias change makes every document stale at once; the batched, cancellable job re-extracts the project.
    const cur = store.lore.get(lore[1]!.id);
    const editStart = performance.now();
    store.lore.update(lore[1]!.id, cur.revision, { aliases: ['Zephyrine'] });
    const staleRightAway = store.mentions.loreMentions(projectId);
    expect(staleRightAway.staleCount).toBe(staleRightAway.countedDocuments);
    await store.mentions.whenIdle();
    const loreEditMs = performance.now() - editStart;
    expect(store.mentions.loreMentions(projectId).state).toBe('fresh');

    const report = {
      machine: `${cpus()[0]?.model.trim()} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GB RAM, node ${process.version}, ${process.platform}`,
      scenes, loreEntries: LORE, mentionRows: rows, ambiguousSpans: view.totals.ambiguousSpans, setupMs: Math.round(setup),
      rebuildMs: Math.round(rebuildMs), loreEditReindexMs: Math.round(loreEditMs),
      queryMedianMs: +median(queries).toFixed(1), queryMaxMs: +Math.max(...queries).toFixed(1), listMedianMs: +median(listMs).toFixed(1),
      saveMeanMs: +(saves.reduce((a, b) => a + b, 0) / saves.length).toFixed(2), saveMedianMs: +median(saves).toFixed(2), saveMaxMs: +Math.max(...saves).toFixed(1)
    };
    console.log('MENTIONS_BENCHMARK ' + JSON.stringify(report));

    // Generous bounds (several times what a slow CI machine needs); they catch an accidental O(n^2), not small regressions.
    expect(rebuildMs).toBeLessThan(FULL ? 600_000 : 30_000);
    expect(loreEditMs).toBeLessThan(FULL ? 600_000 : 30_000);
    expect(median(queries)).toBeLessThan(FULL ? 10_000 : 2_000);
    expect(median(listMs)).toBeLessThan(FULL ? 10_000 : 2_000);
    expect(report.saveMeanMs).toBeLessThan(1_000);
    store.close();
  }, FULL ? 3_600_000 : 120_000);
});
