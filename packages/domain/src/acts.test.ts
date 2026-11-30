import { describe, expect, it } from 'vitest';
import { orderManuscript, orderedDocuments, type OrderableAct, type OrderableDoc } from './acts';

const doc = (id: string, kind: 'chapter' | 'scene', orderKey: number, extra: Partial<OrderableDoc> = {}): OrderableDoc => ({
  id, kind, parentId: null, actId: null, orderKey: String(orderKey).padStart(8, '0'), ...extra
});

/** Small deterministic generator (mulberry32) so a failing case can be replayed from its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('orderManuscript (the one manuscript ordering function)', () => {
  it('without acts it is chapter order, each chapter followed by its scenes', () => {
    const docs = [doc('s2', 'scene', 2, { parentId: 'c1' }), doc('c2', 'chapter', 2), doc('s1', 'scene', 1, { parentId: 'c1' }), doc('c1', 'chapter', 1)];
    expect(orderedDocuments(docs, []).map((d) => d.id)).toEqual(['c1', 's1', 's2', 'c2']);
  });

  it('interleaves acts and chapters in no act by slot: Prologue, Act I, Interlude, Act II, Epilogue', () => {
    const acts: OrderableAct[] = [{ id: 'B', position: 4 }, { id: 'A', position: 2 }];
    const docs = [
      doc('epi', 'chapter', 5), doc('b1', 'chapter', 1, { actId: 'B' }), doc('inter', 'chapter', 3), doc('a2', 'chapter', 2, { actId: 'A' }),
      doc('a1', 'chapter', 1, { actId: 'A' }), doc('pro', 'chapter', 1), doc('as', 'scene', 1, { parentId: 'a1' }), doc('is', 'scene', 1, { parentId: 'inter' })
    ];
    const flat = orderManuscript(docs, acts).map((e) => (e.type === 'act' ? `act:${e.act.id}(${e.chapterCount})` : e.doc.id));
    expect(flat).toEqual(['pro', 'act:A(2)', 'a1', 'as', 'a2', 'inter', 'is', 'act:B(1)', 'b1', 'epi']);
  });

  it('orders by slot, so a project that only has chapters in no act or only acts needs no special case', () => {
    const acts: OrderableAct[] = [{ id: 'B', position: 2 }, { id: 'A', position: 1 }];
    const docs = [
      doc('b1', 'chapter', 1, { actId: 'B' }), doc('a2', 'chapter', 2, { actId: 'A' }), doc('a1', 'chapter', 1, { actId: 'A' }),
      doc('as', 'scene', 1, { parentId: 'a1' })
    ];
    const flat = orderManuscript(docs, acts).map((e) => (e.type === 'act' ? `act:${e.act.id}(${e.chapterCount})` : e.doc.id));
    expect(flat).toEqual(['act:A(2)', 'a1', 'as', 'a2', 'act:B(1)', 'b1']);
  });

  it('reports an act with no chapters and treats a chapter of an unknown (deleted) act as being in no act', () => {
    const entries = orderManuscript([doc('c', 'chapter', 1, { actId: 'gone' })], [{ id: 'E', position: 1 }]);
    expect(entries.map((e) => (e.type === 'act' ? `act:${e.act.id}(${e.chapterCount})` : e.doc.id))).toEqual(['act:E(0)', 'c']);
    expect(entries[1]).toMatchObject({ type: 'doc', act: null });
  });

  it('drops scenes whose chapter is missing, as the outline always did', () => {
    expect(orderedDocuments([doc('s', 'scene', 1, { parentId: 'nope' }), doc('c', 'chapter', 1)], []).map((d) => d.id)).toEqual(['c']);
  });

  it('is a function of the data only: any input order gives the same result, over many seeded structures', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const actCount = Math.floor(r() * 4);
      const chapterCount = Math.floor(r() * 8);
      // One dense top-level sequence: each act and each chapter in no act takes the next slot, in a random interleaving.
      const kinds = [...Array.from({ length: actCount }, () => 'act'), ...Array.from({ length: chapterCount }, () => 'loose')].sort(() => r() - 0.5);
      const acts: OrderableAct[] = [];
      const docs: OrderableDoc[] = [];
      const expectedTop: string[] = [];
      const perAct = new Map<string, number>();
      kinds.forEach((k, i) => {
        if (k === 'act') { acts.push({ id: `act${acts.length}`, position: i + 1 }); expectedTop.push(`act${acts.length - 1}`); }
        else { docs.push(doc(`L${i}`, 'chapter', i + 1)); expectedTop.push(`L${i}`); }
      });
      if (actCount > 0) {
        for (let c = 0; c < chapterCount; c++) {
          const actId = `act${Math.floor(r() * actCount)}`;
          const k = (perAct.get(actId) ?? 0) + 1;
          perAct.set(actId, k);
          docs.push(doc(`c${c}`, 'chapter', k, { actId }));
        }
      }
      for (const c of docs.filter((d) => d.kind === 'chapter')) for (let s = 0; s < Math.floor(r() * 3); s++) docs.push(doc(`${c.id}s${s}`, 'scene', s + 1, { parentId: c.id }));
      const shuffled = [...docs].sort(() => r() - 0.5);
      const a = orderManuscript(docs, acts);
      expect(orderManuscript(shuffled, [...acts].reverse())).toEqual(a);
      expect(a.filter((e) => e.type === 'doc')).toHaveLength(docs.length);
      // Top-level items appear in slot order; act chapters directly follow their act; scenes directly follow their chapter.
      const topSeen: string[] = [];
      let currentAct: string | null = null;
      let lastChapter: string | null = null;
      for (const e of a) {
        if (e.type === 'act') { currentAct = e.act.id; topSeen.push(e.act.id); lastChapter = null; continue; }
        if (e.doc.kind === 'chapter') {
          if (e.act === null) { currentAct = null; topSeen.push(e.doc.id); } else expect(e.act.id).toBe(currentAct);
          lastChapter = e.doc.id;
        } else expect(e.doc.parentId).toBe(lastChapter);
      }
      expect(topSeen).toEqual(expectedTop);
    }
  });
});
