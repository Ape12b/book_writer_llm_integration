// Tower counting (NF-01, refinement task 15). Original text only. Every tokenization rule is pinned with a known count, so a rule change shows up here.
import { describe, expect, it } from 'vitest';
import { COUNT_RULES_VERSION, checkCountInvariants, countDocumentWords, countManuscript, type CountableAct, type CountableDocument } from './counting';
import { mentionNode } from './mentions';
import { countWords, extractText, type EditorDoc, type EditorNode } from './records';

const t = (text: string, ...marks: string[]): EditorNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const br: EditorNode = { type: 'hardBreak' };
const p = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', content: c });
const doc = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const one = (text: string): number => countDocumentWords(doc(p(t(text))));
const words = (n: number): EditorDoc => doc(...(n ? [p(t(Array.from({ length: n }, () => 'word').join(' ')))] : [p()]));

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

describe('tokenization rules (known counts)', () => {
  it('counts plain words, ignoring spacing and sentence punctuation', () => {
    expect(one('The quick brown fox')).toBe(4);
    expect(one('  Lamps,   lit; at dusk!  ')).toBe(4);
    expect(one('')).toBe(0);
    expect(one('   \t  ')).toBe(0);
    expect(one('?! ... —')).toBe(0);
  });
  it('keeps hyphenated and apostrophe words whole (straight and typographic apostrophes)', () => {
    expect(one('a well-known keeper')).toBe(3);
    expect(one("don't")).toBe(1);
    expect(one('don’t')).toBe(1);
    expect(one("the keepers' lamps")).toBe(3);
    expect(one("'quoted'")).toBe(1);
  });
  it('counts numbers as words, but a separator inside a number splits it', () => {
    expect(one('42 lamps')).toBe(2);
    expect(one('the 2nd gate')).toBe(3);
    expect(one('3.14')).toBe(2); // "." is a separator: documented limit
    expect(one('1,000')).toBe(2); // so is ","
    expect(one('$5')).toBe(1);
  });
  it('does not special-case URLs and email addresses: their letters and digits runs are words', () => {
    expect(one('https://example.com/a-b')).toBe(4); // https, example, com, a-b
    expect(one('mira@example.com')).toBe(3);
    expect(one('snake_case')).toBe(2); // underscore is a separator
  });
  it('treats em dashes, en dashes, spaced hyphens and ellipses as separators', () => {
    expect(one('wait—what')).toBe(2);
    expect(one('pages 3–9')).toBe(3);
    expect(one('a - b')).toBe(2);
    expect(one('wait…')).toBe(1);
    expect(one('wait...then')).toBe(2);
    expect(one('wait… then')).toBe(2);
    expect(one('a--b')).toBe(1); // two hyphens inside a run are NOT a separator: documented limit
  });
  it('counts accented text the same precomposed or decomposed', () => {
    expect(one('café Ünï')).toBe(2);
    expect(one('cafe\u0301s')).toBe(1);
    expect(one('caf\u00e9s')).toBe(1);
  });
  it('CJK: a run of letters with no space or punctuation is ONE word (no dictionary segmentation); the count is not a character count', () => {
    expect(one('你好世界')).toBe(1);
    expect(one('你好，世界')).toBe(2);
    expect(one('今日は 天気')).toBe(2);
  });
  it('a hard break separates words', () => {
    expect(countDocumentWords(doc(p(t('one'), br, t('two'))))).toBe(2);
    expect(extractText(doc(p(t('one'), br, t('two'))))).toBe('one\ntwo');
  });
  it('marks never split a word, blocks always do', () => {
    expect(countDocumentWords(doc(p(t('foo', 'bold'), t('bar'))))).toBe(1);
    expect(countDocumentWords(doc(p(t('end')), p(t('start'))))).toBe(2);
  });
  it('empty and blank paragraphs add nothing; headings, list items and quotes count as body text', () => {
    const d = doc(
      p(), p(t('  ')),
      { type: 'heading', attrs: { level: 2 }, content: [t('Chapter heading words')] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('first item')), p(t('second item'))] }] },
      { type: 'blockquote', content: [p(t('quoted line'))] }
    );
    expect(countDocumentWords(d)).toBe(3 + 4 + 2);
  });
  it('a mention counts its surface text, never the id and never the lore title', () => {
    expect(countDocumentWords(doc(p(t('The '), mentionNode('lore-id-with-many-parts', 'Sparrow'), t(' ran.'))))).toBe(3);
    expect(countDocumentWords(doc(p(mentionNode('x', 'the old keeper'), t('!'))))).toBe(3);
    expect(countDocumentWords(doc(p(t('Sparrow'), mentionNode('x', "'s"), t(' lamp'))))).toBe(2);
  });
  it('is the SAME function the editor and storage use (countWords of extractText), on every fixture', () => {
    const docs = [
      doc(p(t('one'), br, t('two'), mentionNode('x', 'Sparrow Vale'))), words(7), words(0),
      doc(p(t('Late, '), mentionNode('x', 'Sparrow'), t(' lit the lamp.')), p(mentionNode('x', 'the old keeper'), t(' waited.')))
    ];
    for (const d of docs) expect(countDocumentWords(d)).toBe(countWords(extractText(d)));
    expect(countDocumentWords(docs[3]!)).toBe(9); // the same 9 the stored count has in tests/integration/mentions.test.ts
  });
});

const D = (id: string, kind: 'chapter' | 'scene', order: number, n: number, extra: Partial<CountableDocument> = {}): CountableDocument => ({
  id, kind, title: `T-${id} with several title words`, revision: order + 10, parentId: null, actId: null, orderKey: String(order).padStart(8, '0'),
  editorJson: words(n), deletedAt: null, ...extra
});
const A = (id: string, position: number): CountableAct => ({ id, title: `Act ${id}`, position, revision: 3, deletedAt: null });

/** Prologue, Act I, Interlude, Act II, Epilogue with scenes and chapter-own text. */
function book() {
  const acts = [A('act1', 2), A('act2', 4)];
  const docs: CountableDocument[] = [
    D('pro', 'chapter', 1, 3),
    D('arrival', 'chapter', 1, 2, { actId: 'act1' }), D('s1', 'scene', 1, 4, { parentId: 'arrival' }), D('s2', 'scene', 2, 5, { parentId: 'arrival' }),
    D('depart', 'chapter', 2, 0, { actId: 'act1' }),
    D('inter', 'chapter', 3, 6), D('s3', 'scene', 1, 7, { parentId: 'inter' }),
    D('return', 'chapter', 1, 1, { actId: 'act2' }), D('s4', 'scene', 1, 8, { parentId: 'return' }),
    D('epi', 'chapter', 5, 9)
  ];
  return { acts, docs };
}

describe('countManuscript', () => {
  it('counts a Prologue / Act I / Interlude / Act II / Epilogue project per scene, chapter, act and project, with chapter-own text kept apart', () => {
    const { acts, docs } = book();
    const c = countManuscript(docs, acts);
    expect(c.rulesVersion).toBe(COUNT_RULES_VERSION);
    expect(c.items.map((i) => `${i.kind}:${i.id}`)).toEqual([
      'chapter:pro', 'act:act1', 'chapter:arrival', 'scene:s1', 'scene:s2', 'chapter:depart', 'chapter:inter', 'scene:s3', 'act:act2', 'chapter:return', 'scene:s4', 'chapter:epi'
    ]); // the act at slot 4 follows the Interlude at slot 3
    const by = (id: string) => c.items.find((i) => i.id === id)!;
    expect([by('pro').ownWords, by('pro').totalWords]).toEqual([3, 3]);
    expect([by('arrival').ownWords, by('arrival').totalWords]).toEqual([2, 11]); // own 2, scenes 4 + 5
    expect([by('s1').totalWords, by('s2').totalWords]).toEqual([4, 5]);
    expect([by('depart').ownWords, by('depart').totalWords]).toEqual([0, 0]);
    expect([by('act1').ownWords, by('act1').totalWords]).toEqual([0, 11]);
    expect([by('inter').ownWords, by('inter').totalWords]).toEqual([6, 13]);
    expect([by('act2').totalWords, by('return').totalWords]).toEqual([9, 9]);
    expect([by('epi').ownWords, by('epi').totalWords]).toEqual([9, 9]);
    expect(c.projectWords).toBe(3 + 11 + 13 + 9 + 9);
    expect(checkCountInvariants(c)).toEqual([]);
    expect(c.excluded).toEqual([]);
  });

  it('gives stable ids, 1-based order, parents and source revisions; titles contribute nothing', () => {
    const { acts, docs } = book();
    const c = countManuscript(docs, acts);
    expect(c.items.map((i) => i.order)).toEqual(c.items.map((_, i) => i + 1));
    const by = (id: string) => c.items.find((i) => i.id === id)!;
    expect(by('pro')).toMatchObject({ parentId: null, actId: null, sourceRevision: 11 });
    expect(by('arrival')).toMatchObject({ parentId: 'act1', actId: 'act1' });
    expect(by('s1')).toMatchObject({ parentId: 'arrival', actId: 'act1' });
    expect(by('inter')).toMatchObject({ parentId: null, actId: null });
    expect(by('s3')).toMatchObject({ parentId: 'inter', actId: null });
    expect(by('act1')).toMatchObject({ kind: 'act', parentId: null, sourceRevision: 3 });
    expect(c.projectWords).toBe(45); // titles (7 words each) are not in it
  });

  it('excludes deleted documents, the scenes of a deleted chapter and deleted acts; a deleted act\'s chapters are still counted', () => {
    const { acts, docs } = book();
    docs.find((d) => d.id === 's2')!.deletedAt = '2026-01-01';
    docs.find((d) => d.id === 'inter')!.deletedAt = '2026-01-01'; // its scene s3 stays "live" in the rows
    acts.find((a) => a.id === 'act2')!.deletedAt = '2026-01-01';
    const c = countManuscript(docs, acts);
    const ids = c.items.map((i) => i.id);
    expect(ids).not.toContain('s2');
    expect(ids).not.toContain('inter');
    expect(ids).not.toContain('s3');
    expect(ids).not.toContain('act2');
    expect(c.excluded.map((e) => `${e.id}:${e.reason}`).sort()).toEqual(['act2:deleted', 'inter:deleted', 's2:deleted', 's3:parent-unavailable']);
    const by = (id: string) => c.items.find((i) => i.id === id)!;
    expect(by('arrival').totalWords).toBe(2 + 4);
    expect(by('return')).toMatchObject({ parentId: null, actId: null, totalWords: 9 });
    expect(c.projectWords).toBe(3 + 6 + 9 + 9);
    expect(checkCountInvariants(c)).toEqual([]);
  });

  it('refuses a repeated id (it would count a document twice) and ignores malformed scene/chapter shapes explicitly', () => {
    expect(() => countManuscript([D('x', 'chapter', 1, 1), D('x', 'chapter', 2, 1)], [])).toThrow(/twice/);
    const c = countManuscript([D('c', 'chapter', 1, 2), D('lost', 'scene', 1, 5)], []);
    expect(c.projectWords).toBe(2);
    expect(c.excluded).toEqual([{ id: 'lost', kind: 'scene', reason: 'invalid-structure' }]);
  });

  it('an empty project and a project of empty chapters count zero', () => {
    expect(countManuscript([], [])).toMatchObject({ projectWords: 0, items: [], excluded: [] });
    expect(countManuscript([D('a', 'chapter', 1, 0)], []).projectWords).toBe(0);
  });

  it('counts a mention scene by its surface text', () => {
    const body = doc(p(t('The '), mentionNode('lore-1', 'Sparrow'), t(' ran.')), p(mentionNode('lore-1', 'the old keeper'), t('!')));
    const c = countManuscript([D('c', 'chapter', 1, 0, { editorJson: body })], []);
    expect(c.projectWords).toBe(6);
  });

  it('is deterministic: the same input twice, and in any row order, gives the same result', () => {
    const { acts, docs } = book();
    const first = countManuscript(docs, acts);
    expect(countManuscript(docs, acts)).toEqual(first);
    expect(countManuscript([...docs].reverse(), [...acts].reverse())).toEqual(first);
  });

  it('never double counts: over seeded random projects the project total equals the independently summed words of the live leaves', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed);
      const acts: CountableAct[] = [];
      const docs: CountableDocument[] = [];
      let expected = 0;
      let slot = 0;
      const nTop = 1 + Math.floor(r() * 7);
      for (let i = 0; i < nTop; i++) {
        slot++;
        const isAct = r() < 0.4;
        const actDeleted = isAct && r() < 0.15;
        const act = isAct ? A(`a${i}`, slot) : null;
        if (act) { act.deletedAt = actDeleted ? 'x' : null; acts.push(act); }
        const nChapters = isAct ? Math.floor(r() * 4) : 1;
        for (let k = 0; k < nChapters; k++) {
          const ownWords = Math.floor(r() * 30);
          const chapterDeleted = r() < 0.12;
          // A deleted act's chapters are moved out of it by storage, so they are loose here; their slot is irrelevant to the sum.
          const cid = `c${i}_${k}`;
          docs.push(D(cid, 'chapter', isAct && !actDeleted ? k + 1 : slot, ownWords, { actId: act && !actDeleted ? act.id : null, deletedAt: chapterDeleted ? 'x' : null }));
          if (!chapterDeleted) expected += ownWords;
          for (let s = 0; s < Math.floor(r() * 4); s++) {
            const sw = Math.floor(r() * 20);
            const sd = r() < 0.15;
            docs.push(D(`s${i}_${k}_${s}`, 'scene', s + 1, sw, { parentId: cid, deletedAt: sd ? 'x' : null }));
            if (!sd && !chapterDeleted) expected += sw;
          }
        }
      }
      const shuffled = [...docs].sort(() => r() - 0.5);
      const c = countManuscript(shuffled, [...acts].sort(() => r() - 0.5));
      expect(checkCountInvariants(c), `seed ${seed}`).toEqual([]);
      expect(c.projectWords, `seed ${seed}`).toBe(expected);
      expect(c.items.reduce((a, i) => a + i.ownWords, 0), `seed ${seed}`).toBe(expected);
      expect(countManuscript(docs, acts), `seed ${seed}`).toEqual(c);
    }
  });

  it('checkCountInvariants reports a tampered result', () => {
    const { acts, docs } = book();
    const c = countManuscript(docs, acts);
    c.items.find((i) => i.id === 'act1')!.totalWords += 1;
    expect(checkCountInvariants(c).length).toBeGreaterThan(0);
  });
});
