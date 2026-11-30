// QA data seeder for refinement task 20 (NF-03 integrated QA). NOT a test of the product: it only runs when NOCTURNE_QA_SEED_DIR is set, writes a
// project into that (empty, throw-away) data directory through the real storage API, and writes a manifest next to it. scripts/qa/s20-*.mjs then open the
// real Electron app on that directory.
//   NOCTURNE_QA_SEED_DIR=%TEMP%\nqa20\hand NOCTURNE_QA_SEED_KIND=hand npx vitest run tests/integration/qa-seed-tower.test.ts
//   NOCTURNE_QA_SEED_DIR=%TEMP%\nqa20\big  NOCTURNE_QA_SEED_KIND=big  npx vitest run tests/integration/qa-seed-tower.test.ts
// hand: a small ORIGINAL project whose word and mention counts were counted BY HAND (the constants below), with a prologue, Act I, an interlude chapter,
//   Act II and an epilogue, chapters with their own text, scenes, lore with aliases, an @ mention, a zero-mention entry.
// big: the task 16/17 benchmark size (2,000 scenes in 100 chapters, about 1,000,000 words, 300 lore entries with aliases).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mentionNode, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { openStore } from '@nocturne/storage';

const DIR = process.env.NOCTURNE_QA_SEED_DIR;
const KIND = process.env.NOCTURNE_QA_SEED_KIND ?? 'hand';
const t = (text: string): EditorNode => ({ type: 'text', text });
const p = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c } as EditorNode);
const docOf = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const empty = (): EditorDoc => docOf({ type: 'paragraph', attrs: { id: randomUUID() } } as EditorNode);

describe.skipIf(!DIR)('QA seed (opt-in)', () => {
  it(`seeds the ${KIND} project`, async () => {
    if (!DIR) return;
    if (existsSync(DIR)) throw new Error('refusing to seed into an existing directory: ' + DIR);
    mkdirSync(dirname(DIR), { recursive: true });
    const store = openStore(DIR);
    const manifest: Record<string, unknown> = { kind: KIND, dir: DIR };
    if (KIND === 'hand') {
      const created = store.projects.create({ title: 'The Tide Table' });
      const pid = created.project.id;
      const wren = store.lore.create({ projectId: pid, type: 'character', title: 'Wren Ashdown', aliases: ['Wren'] });
      const hale = store.lore.create({ projectId: pid, type: 'character', title: 'Keeper Hale', aliases: ['Hale'] });
      const vale = store.lore.create({ projectId: pid, type: 'place', title: 'Sparrow Vale' });
      const sigil = store.lore.create({ projectId: pid, type: 'object', title: 'Unused Sigil' });
      const chapter = (title: string, body: EditorDoc, actId?: string) => {
        const c = store.documents.create({ projectId: pid, kind: 'chapter', parentId: null, title, editorJson: body });
        if (actId) store.documents.move(c.id, null, undefined, actId);
        return c;
      };
      const scene = (parent: string, title: string, body: EditorDoc) => store.documents.create({ projectId: pid, kind: 'scene', parentId: parent, title, editorJson: body });
      // Prologue = the project's first document.
      const prologue = store.documents.get(created.firstDocumentId);
      store.documents.rename(prologue.id, 'Prologue');
      store.documents.save({ id: prologue.id, expectedRevision: prologue.revision, editorJson: docOf(p(t('Salt wind crossed the harbor before the first bell.'))) }); // 9 words
      const act1 = store.acts.create(pid, 'Act I');
      const lampRoad = chapter('The Lamp Road', docOf(p(t('Wren walked the lamp road alone.'))), act1.id); // 6 words, alias "Wren"
      const gatehouse = scene(lampRoad.id, 'Gatehouse', docOf( // 6 + 7 = 13 words
        p(t('Keeper Hale opened the gatehouse door.')), // 6, title match of Keeper Hale
        p(mentionNode(wren.id, 'Wren'), t(' asked about the Sparrow Vale ferry.')))); // 1 + 6 = 7; explicit Wren, title Sparrow Vale
      const ferry = scene(lampRoad.id, 'Ferry', docOf(p(t('The ferry left at dusk and Wren did not look back.')))); // 11 words, alias Wren
      const secondBell = chapter('Second Bell', empty(), act1.id); // 0 own words
      const bell = scene(secondBell.id, 'Bell', docOf(p(t('Keeper Hale rang the bell twice.')))); // 6 words, title Keeper Hale
      const interlude = chapter('Interlude: The Tide Table', docOf(p(t('Tides ignore every promise.')))); // 4 words, in no act, between the acts
      const act2 = store.acts.create(pid, 'Act II');
      const ret = chapter('Return', docOf(p(t('Wren came home.'))), act2.id); // 3 words, alias Wren
      const dock = scene(ret.id, 'Dock', docOf(p(t('At the dock Hale waited with Sparrow Vale behind him.')))); // 10 words, alias Hale, title Sparrow Vale
      const epilogue = chapter('Epilogue', docOf(p(t('The lamps burned until morning.')))); // 5 words, in no act, after Act II
      store.projects.create({ title: 'Blank Page' }); // a second, empty project (picker)
      const hand = {
        projectWords: 9 + 6 + 13 + 11 + 0 + 6 + 4 + 3 + 10 + 5, // = 67
        own: { Prologue: 9, 'The Lamp Road': 6, Gatehouse: 13, Ferry: 11, 'Second Bell': 0, Bell: 6, 'Interlude: The Tide Table': 4, Return: 3, Dock: 10, Epilogue: 5 },
        total: { 'Act I': 6 + 13 + 11 + 0 + 6, 'The Lamp Road': 6 + 13 + 11, 'Second Bell': 6, 'Act II': 3 + 10, Return: 13 },
        order: ['Prologue', 'Act I', 'The Lamp Road', 'Gatehouse', 'Ferry', 'Second Bell', 'Bell', 'Interlude: The Tide Table', 'Act II', 'Return', 'Dock', 'Epilogue'],
        // explicit = @ mention nodes; alias = matches of an alias; name = matches of the title
        lore: { 'Wren Ashdown': { explicit: 1, alias: 3, name: 0, total: 4 }, 'Keeper Hale': { explicit: 0, alias: 1, name: 2, total: 3 }, 'Sparrow Vale': { explicit: 0, alias: 0, name: 2, total: 2 }, 'Unused Sigil': { explicit: 0, alias: 0, name: 0, total: 0 } }
      };
      void sigil; void hale; void vale; void gatehouse; void ferry; void bell; void interlude; void dock; void epilogue;
      expect(hand.projectWords).toBe(67);
      Object.assign(manifest, { projectId: pid, hand });
    } else {
      const projectTitle = 'Benchmark Tower';
      const created = store.projects.create({ title: projectTitle });
      const pid = created.project.id;
      const VOCAB = ['lamp', 'gate', 'orchard', 'keeper', 'night', 'tower', 'ferry', "don't", 'well-known', 'dusk', 'river', 'lantern'];
      const FIRST = ['Mira', 'Aldric', 'Wren', 'Tobias', 'Ysolde', 'Corin', 'Petra', 'Hale', 'Isolde', 'Bram'];
      const LAST = ['Vale', 'Thorne', 'Ashdown', 'Marlow', 'Quill', 'Fenwick', 'Rook', 'Sable', 'Hollis', 'Dunmore'];
      const loreName = (i: number): string => `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}${i >= 100 ? ` ${Math.floor(i / 100) + 1}` : ''}`;
      const names = Array.from({ length: 300 }, (_, i) => loreName(i));
      const lore = names.map((title, i) => store.lore.create({ projectId: pid, type: 'character', title, aliases: [names[i]!.split(' ')[0]!] }));
      const body = (seed: number, words: number, explicitId?: string): EditorDoc => {
        const paragraphs: EditorNode[] = [];
        let w = 0, q = 0;
        while (w < words) {
          const n = Math.min(50, words - w);
          const parts: string[] = [];
          for (let i = 0; i < n; i++) parts.push(VOCAB[(seed + w + i) % VOCAB.length]!);
          const name = names[(seed * 7 + q) % names.length]!;
          if (q % 2 === 0) parts.splice(10, 0, q % 4 === 0 ? `${name}'s` : name);
          if (q % 3 === 0) parts.splice(25, 0, name.split(' ')[0]!);
          const content: EditorNode[] = [t(parts.join(' ') + '. ')];
          if (explicitId && q === 0) content.push(mentionNode(explicitId, 'the Keeper'), t(' watched.'));
          paragraphs.push({ type: 'paragraph', attrs: { id: randomUUID() }, content } as EditorNode);
          w += n; q++;
        }
        return docOf(...paragraphs);
      };
      let seed = 0;
      for (let c = 0; c < 100; c++) {
        const ch = c === 0 ? store.documents.get(created.firstDocumentId) : store.documents.create({ projectId: pid, kind: 'chapter', parentId: null, title: `Chapter ${c + 1}`, editorJson: body(seed++, 50) });
        for (let s = 0; s < 20; s++) store.documents.create({ projectId: pid, kind: 'scene', parentId: ch.id, title: `Scene ${c + 1}.${s + 1}`, editorJson: body(seed++, 500, lore[0]!.id) });
      }
      Object.assign(manifest, { projectId: pid, projectTitle });
    }
    await store.mentions.whenIdle();
    store.close();
    writeFileSync(DIR + '.manifest.json', JSON.stringify(manifest, null, 2));
  }, 900_000);
});
