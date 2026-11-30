import { describe, expect, it } from 'vitest';
import type { EditorDoc, EditorNode } from './records';
import {
  MENTION_CONTRACT_VERSION, buildLoreIndex, describeMentionTarget, extractMentions, foldSurface, loreLookup, mentionNode, mentionTextBlocks,
  planSurfaceReplacement, readMentionNode, resolveAnchor, surfaceExclusion, targetStateOf, type AnchorDocument, type DocumentMeta, type LoreRef, type MentionAnchor
} from './mentions';

const DOC = 'doc-1';
const meta = (revision = 1, deletedAt: string | null = null): DocumentMeta => ({ documentId: DOC, revision, deletedAt });
const lore = (id: string, title: string, aliases: string[] = [], deletedAt: string | null = null): LoreRef => ({ id, title, aliases, deletedAt });
const p = (id: string, ...content: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : c)) });
const doc = (...content: EditorNode[]): EditorDoc => ({ type: 'doc', content });
const run = (d: EditorDoc, entries: LoreRef[], m = meta()) => extractMentions(d, m, buildLoreIndex(entries));
const texts = (d: EditorDoc, entries: LoreRef[]) => run(d, entries).mentions.map((x) => `${x.kind}:${x.target.loreId}:${x.matchedText}`);

const MIRA = lore('mira', 'Mira Vale', ['Mira', 'the Keeper']);

describe('contract version and mention node', () => {
  it('has a version and validates nodes', () => {
    expect(MENTION_CONTRACT_VERSION).toBe(2);
    expect(mentionNode('mira', 'Sparrow')).toEqual({ type: 'loreMention', attrs: { loreId: 'mira', text: 'Sparrow' } });
    expect(mentionNode('mira', ' Mira  Vale ').attrs!.text).toBe(' Mira  Vale '); // the author's wording is kept as written
    expect(() => mentionNode('mira', 'x'.repeat(301))).toThrow();
    expect(() => mentionNode('bad id!', 'x')).toThrow();
    expect(() => mentionNode('mira', '  ')).toThrow();
    expect(readMentionNode({ type: 'loreMention', attrs: { loreId: 'mira', label: 'Old v1 shape' } })).toBeNull();
    expect(readMentionNode({ type: 'text' })).toBeNull();
  });
});

describe('derived matching rules', () => {
  it('matches names and aliases case-insensitively and reports the kind', () => {
    const d = doc(p('b1', 'MIRA Vale met the keeper and mira.'));
    expect(texts(d, [MIRA])).toEqual(['name:mira:MIRA Vale', 'alias:mira:the keeper', 'alias:mira:mira']);
  });
  it('handles possessives, typographic apostrophes and hyphen joins', () => {
    const d = doc(p('b1', "Mira's lamp, Mira\u2019s cloak, Chris' book, Mira-esque, O'Mira, Anna-Mira, Mira'll, “Mira”, Mira-"));
    const r = run(d, [lore('mira', 'Mira'), lore('chris', 'Chris')]);
    expect(r.mentions.map((m) => m.matchedText)).toEqual(['Mira', 'Mira', 'Chris', 'Mira', 'Mira']);
    expect(r.mentions.map((m) => m.anchor.start)).toEqual([0, 13, 27, d.content[0]!.content!.map((c) => c.text).join('').indexOf('“Mira”') + 1, d.content[0]!.content!.map((c) => c.text).join('').lastIndexOf('Mira')]);
  });
  it('matches hyphenated and apostrophe names literally', () => {
    expect(texts(doc(p('b1', "Anne-Marie met D'Arcy.")), [lore('a', 'Anne-Marie'), lore('d', "D\u2019Arcy")])).toEqual(['name:a:Anne-Marie', 'name:d:D\'Arcy']);
  });
  it('longest match wins over overlapping shorter titles and aliases', () => {
    const entries = [lore('tower', 'Tower'), lore('astro', 'Astronomy Tower'), lore('old', 'Old Astronomy')];
    expect(texts(doc(p('b1', 'The Astronomy Tower and the Tower.')), entries)).toEqual(['name:astro:Astronomy Tower', 'name:tower:Tower']);
    // equal-length overlap: leftmost wins
    expect(texts(doc(p('b1', 'Old Fox Den')), [lore('x', 'Old Fox'), lore('y', 'Fox Den')])).toEqual(['name:x:Old Fox']);
  });
  it('flags ambiguity instead of picking, and an ambiguous span still blocks shorter matches inside it', () => {
    const entries = [lore('a', 'Mira Vale'), lore('b', 'Vale', ['Mira Vale']), lore('c', 'Mira')];
    const r = run(doc(p('b1', 'Mira Vale arrived.')), entries);
    expect(r.mentions).toEqual([]);
    expect(r.ambiguities).toHaveLength(1);
    expect(r.ambiguities[0]!.candidates).toEqual([{ loreId: 'a', kind: 'name' }, { loreId: 'b', kind: 'alias' }]);
    expect(r.ambiguities[0]!.anchor.quote).toBe('Mira Vale');
  });
  it('a deleted entry does not make a live one ambiguous and is not matched', () => {
    const entries = [lore('a', 'Mira'), lore('b', 'Mira', [], '2026-01-01')];
    expect(texts(doc(p('b1', 'Mira')), entries)).toEqual(['name:a:Mira']);
    expect(texts(doc(p('b1', 'Mira')), [lore('b', 'Mira', [], '2026-01-01')])).toEqual([]);
  });
  it('is Unicode aware: NFC/NFD, accents, case of accented names, astral characters', () => {
    const nfd = 'Zoe\u0301 spoke'; // decomposed
    const r = run(doc(p('b1', nfd, ' and ÉLODIE, but not Miré.')), [lore('z', 'Zo\u00e9'), lore('e', 'Élodie'), lore('m', 'Mira')]);
    expect(r.mentions.map((m) => [m.target.loreId, m.anchor.start, m.anchor.end, m.matchedText])).toEqual([['z', 0, 4, 'Zoe\u0301'], ['e', 15, 21, 'ÉLODIE']]);
    expect(foldSurface('Zoe\u0301')).toBe(foldSurface('ZO\u00c9'));
    expect(foldSurface('Mira\u2019s')).toBe("mira's");
    expect(texts(doc(p('b1', 'The 𐐀𐐁𐐂 returns')), [lore('g', '𐐀𐐁𐐂')])).toEqual(['name:g:𐐀𐐁𐐂']);
  });
  it('matches across a line break or repeated spaces in multi-word titles', () => {
    expect(texts(doc(p('b1', 'The Keeper', { type: 'hardBreak' }, 'of  Lanterns')), [lore('k', 'Keeper of Lanterns')])).toEqual(['name:k:Keeper\nof  Lanterns']);
  });
  it('excludes stopwords, short forms and blanks; never resolves pronouns', () => {
    expect(surfaceExclusion('He')).toBe('stopword');
    expect(surfaceExclusion('The')).toBe('stopword');
    expect(surfaceExclusion('Li')).toBe('too-short');
    expect(surfaceExclusion('  ')).toBe('blank');
    expect(surfaceExclusion('The Tower')).toBeNull();
    const entries = [lore('mira', 'Mira', ['she', 'Li', 'her'])];
    expect(texts(doc(p('b1', 'Mira left. She said Li would wait for her.')), entries)).toEqual(['name:mira:Mira']);
  });
});

describe('explicit mentions', () => {
  it('always yield a mention bound to the id, win over derived at the same span, and keep their label text out of derived scanning', () => {
    const d = doc(p('b1', 'Hello ', mentionNode('mira', 'Mira'), "'s friend Mira and ", mentionNode('mira', 'Sparrow'), ' with Lady ', mentionNode('other', 'Mira Vale')));
    const r = run(d, [MIRA, lore('other', 'Other')]);
    expect(r.mentions.map((m) => [m.kind, m.target.loreId, m.matchedText, m.anchor.start])).toEqual([
      ['explicit', 'mira', 'Mira', 6], ['alias', 'mira', 'Mira', 20], ['explicit', 'mira', 'Sparrow', 29], ['explicit', 'other', 'Mira Vale', 47]
    ]);
    expect(r.ambiguities).toEqual([]);
  });
  it('rename keeps identity: ids and targets do not depend on the title', () => {
    const d = doc(p('b1', 'See ', mentionNode('mira', 'Mira Vale'), '.'));
    const before = run(d, [lore('mira', 'Mira Vale')]);
    const after = run(d, [lore('mira', 'Mira of the Reeds')]);
    expect(after.mentions.map((m) => m.id)).toEqual(before.mentions.map((m) => m.id));
    expect(after.mentions[0]!.target).toEqual({ kind: 'lore', loreId: 'mira' });
  });
  it('reports deleted and missing targets without losing the mention', () => {
    const d = doc(p('b1', mentionNode('gone', 'Old Name'), ' ', mentionNode('absent', 'Nobody')));
    const r = run(d, [lore('gone', 'New', [], '2026-01-01')]);
    expect(r.mentions.map((m) => [m.target.loreId, m.targetState, m.matchedText])).toEqual([['gone', 'deleted', 'Old Name'], ['absent', 'missing', 'Nobody']]);
  });
  it('records malformed nodes as problems but keeps their text for offsets', () => {
    const bad: EditorNode = { type: 'loreMention', attrs: { text: 'Xyz' } };
    const r = run(doc(p('b1', bad, ' Mira')), [lore('mira', 'Mira')]);
    expect(r.problems).toHaveLength(1);
    expect(r.mentions.map((m) => m.anchor.start)).toEqual([4]);
  });
  it('counts the label as text of the block (words)', () => {
    expect(mentionTextBlocks(doc(p('b1', 'a ', mentionNode('m', 'Mira Vale'), ' b')))[0]!.text).toBe('a Mira Vale b');
  });
});

describe('exclusions', () => {
  it('a deleted document yields nothing', () => {
    const r = run(doc(p('b1', 'Mira')), [lore('mira', 'Mira')], meta(3, '2026-01-01'));
    expect(r).toMatchObject({ excluded: 'document-deleted', mentions: [], ambiguities: [] });
  });
  it('scans paragraphs and headings at any depth, with stable or path-derived block ids', () => {
    const d = doc(
      { type: 'bulletList', content: [{ type: 'listItem', content: [p('li1', 'Mira here')] }] },
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Mira' }] },
      p('dup', 'x'), p('dup', 'Mira twice')
    );
    const r = run(d, [lore('mira', 'Mira')]);
    expect(r.mentions.map((m) => m.anchor.blockId)).toEqual(['li1', 'path-1', 'path-3']);
  });
});

describe('deterministic ids', () => {
  it('reindexing the same revision gives identical output; ids encode document, block, offsets, target and kind', () => {
    const d = doc(p('b1', 'Mira and ', mentionNode('mira', 'Mira Vale')));
    const a = run(d, [MIRA]);
    const b = run(JSON.parse(JSON.stringify(d)), [MIRA]);
    expect(b).toEqual(a);
    expect(a.mentions.map((m) => m.id)).toEqual(['m2:a:doc-1:b1:0-4:mira', 'm2:e:doc-1:b1:9-18:mira']);
    expect(new Set(a.mentions.map((m) => m.id)).size).toBe(2);
  });
});

describe('surface text is authoritative; lore metadata is separate', () => {
  const live = (title: string, aliases: string[] = []) => loreLookup(buildLoreIndex([lore('mira', title, aliases)]));
  const block = (d: EditorDoc) => mentionTextBlocks(d)[0]!.text;
  const d = doc(p('b1', 'Hello ', mentionNode('mira', 'Sparrow'), ' and ', mentionNode('mira', 'Mira Vale'), '.'));

  it('rename keeps identity AND keeps text: block text, word-count input and anchors never change', () => {
    expect(block(d)).toBe('Hello Sparrow and Mira Vale.');
    const before = run(d, [lore('mira', 'Mira Vale')]);
    const after = run(d, [lore('mira', 'Mira of the Reeds')]);
    expect(after).toEqual({ ...before, mentions: before.mentions.map((m) => ({ ...m })) }); // identical extraction: ids, offsets, quotes
    expect(after.mentions.map((m) => [m.matchedText, m.anchor.start, m.anchor.end])).toEqual([['Sparrow', 6, 13], ['Mira Vale', 18, 27]]);
    const a = before.mentions[0]!.anchor;
    expect(resolveAnchor(a, { documentId: DOC, revision: 1, deletedAt: null, editorJson: d })).toMatchObject({ status: 'ok', start: 6, end: 13 });
  });
  it('an alias-inserted mention keeps the alias as its text, whatever the entry is later called', () => {
    const alias = doc(p('b1', 'They called her ', mentionNode('mira', 'the Keeper'), '.'));
    expect(block(alias)).toBe('They called her the Keeper.');
    expect(run(alias, [lore('mira', 'Renamed', ['the Keeper'])]).mentions.map((m) => [m.kind, m.matchedText])).toEqual([['explicit', 'the Keeper']]);
    expect(run(alias, [lore('mira', 'Renamed', [])]).mentions.map((m) => [m.kind, m.matchedText])).toEqual([['explicit', 'the Keeper']]); // alias removed
  });
  it('deleted and missing targets keep their surface text; metadata reports the state', () => {
    const attrs = { loreId: 'mira', text: 'Sparrow' };
    expect(block(doc(p('b1', mentionNode('mira', 'Sparrow'))))).toBe('Sparrow');
    expect(describeMentionTarget(attrs, loreLookup(buildLoreIndex([lore('mira', 'Mira Vale', ['Sparrow'], '2026-01-01')])))).toEqual({ state: 'deleted', canonicalTitle: 'Mira Vale', aliases: ['Sparrow'], surfaceMatchesCanonical: false });
    expect(describeMentionTarget(attrs, () => undefined)).toEqual({ state: 'missing', surfaceMatchesCanonical: false });
    expect(describeMentionTarget(attrs, () => null).canonicalTitle).toBeUndefined();
    expect(targetStateOf(buildLoreIndex([lore('mira', 'M', [], 'x')]), 'mira')).toBe('deleted');
  });
  it('describeMentionTarget: live entries, canonical match folds case and accents', () => {
    expect(describeMentionTarget({ loreId: 'mira', text: 'Sparrow' }, live('Mira Vale', ['Sparrow']))).toEqual({ state: 'live', canonicalTitle: 'Mira Vale', aliases: ['Sparrow'], surfaceMatchesCanonical: false });
    expect(describeMentionTarget({ loreId: 'mira', text: 'MIRA vale' }, live('Mira Vale')).surfaceMatchesCanonical).toBe(true);
    expect(describeMentionTarget({ loreId: 'mira', text: 'Mira' }, live('Mira of the Reeds')).surfaceMatchesCanonical).toBe(false);
  });
  it('derived matching is unaffected by an explicit node\'s canonical title or surface', () => {
    // "Mira Vale" typed as plain prose still derives; the explicit node's text never does, and the entry title is not scanned inside it
    const mixed = doc(p('b1', 'Mira Vale and ', mentionNode('mira', 'Sparrow'), ' and Tower'));
    const r = run(mixed, [lore('mira', 'Mira Vale'), lore('t', 'Tower')]);
    expect(r.mentions.map((m) => [m.kind, m.matchedText])).toEqual([['name', 'Mira Vale'], ['explicit', 'Sparrow'], ['name', 'Tower']]);
    const renamed = run(mixed, [lore('mira', 'Sparrow Queen'), lore('t', 'Tower')]);
    expect(renamed.mentions.map((m) => [m.kind, m.matchedText])).toEqual([['explicit', 'Sparrow'], ['name', 'Tower']]);
  });
  it('planSurfaceReplacement previews explicit mentions of a live entry whose wording differs, and changes nothing', () => {
    const idx = buildLoreIndex([lore('mira', 'Mira Vale'), lore('o', 'Other')]);
    const ex = extractMentions(doc(p('b1', 'Mira Vale, ', mentionNode('mira', 'Sparrow'), ', ', mentionNode('mira', 'mira vale'), ', ', mentionNode('o', 'Zed'))), meta(), idx);
    const plan = planSurfaceReplacement(ex, 'mira', loreLookup(idx))!;
    expect(plan.to).toBe('Mira Vale');
    expect(plan.items.map((i) => [i.from, i.to])).toEqual([['Sparrow', 'Mira Vale']]);
    expect(plan.items[0]!.anchor.quote).toBe('Sparrow');
    expect(planSurfaceReplacement(ex, 'gone', loreLookup(idx))).toBeNull();
    expect(planSurfaceReplacement(ex, 'mira', loreLookup(buildLoreIndex([lore('mira', 'Mira Vale', [], 'x')])))).toBeNull();
  });
});

describe('anchor resolution', () => {
  const text = 'It was a quiet night when Mira Vale crossed the bridge to the old tower.';
  const build = (t: string, rev: number, extra: EditorNode[] = []): AnchorDocument => ({ documentId: DOC, revision: rev, deletedAt: null, editorJson: doc(p('b1', t), ...extra) });
  const anchor = () => run(build(text, 1).editorJson, [lore('mira', 'Mira Vale')], meta(1)).mentions[0]!.anchor;

  it('ok: same place, even when the revision changed elsewhere', () => {
    expect(anchor()).toMatchObject({ quote: 'Mira Vale', start: 26, end: 35 });
    expect(resolveAnchor(anchor(), build(text, 1))).toEqual({ status: 'ok', revisionChanged: false, blockId: 'b1', start: 26, end: 35 });
    expect(resolveAnchor(anchor(), build(text, 5, [p('b2', 'new paragraph')]))).toMatchObject({ status: 'ok', revisionChanged: true });
  });
  it('moved: text inserted before it in the block, or the block text moved to another block', () => {
    const r = resolveAnchor(anchor(), build('Long ago. ' + text, 2));
    expect(r).toEqual({ status: 'moved', revisionChanged: true, blockId: 'b1', start: 36, end: 45 });
    const other: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('zz', 'Intro.'), p('b9', text)) };
    expect(resolveAnchor(anchor(), other)).toEqual({ status: 'moved', revisionChanged: true, blockId: 'b9', start: 26, end: 35 });
  });
  it('stale: the quote changed or vanished, the context changed, or the move is ambiguous', () => {
    expect(resolveAnchor(anchor(), build(text.replace('Mira Vale', 'Mira of Vale'), 2)).status).toBe('stale');
    expect(resolveAnchor(anchor(), build('Nothing here.', 2)).status).toBe('stale');
    expect(resolveAnchor(anchor(), build('Another night. It was a quiet night when Mira Vale crossed the bridge to the old tower.', 2, [p('c', text)])).status).toBe('moved');
    const two: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('x1', text), p('x2', text)) };
    expect(resolveAnchor(anchor(), two).status).toBe('stale');
    // quote alone (no context match) is never enough
    expect(resolveAnchor(anchor(), build('Mira Vale is here.', 2)).status).toBe('stale');
  });
  it('missing: document deleted, absent, or a different document', () => {
    expect(resolveAnchor(anchor(), { ...build(text, 1), deletedAt: '2026-01-01' }).status).toBe('missing');
    expect(resolveAnchor(anchor(), null).status).toBe('missing');
    expect(resolveAnchor(anchor(), { ...build(text, 1), documentId: 'other' }).status).toBe('missing');
  });
  it('stale + ambiguous: the same passage twice in one block is never resolved to the nearest occurrence', () => {
    const doubled = 'Long ago. ' + text + ' ' + text;
    const r = resolveAnchor(anchor(), build(doubled, 2));
    expect(r).toEqual({ status: 'stale', revisionChanged: true, reason: 'ambiguous', candidates: 2 });
    expect(r.start).toBeUndefined();
  });
  it('stale + ambiguous: equal-distance candidates on both sides of the old offset', () => {
    const a: MentionAnchor = { documentId: DOC, documentRevision: 1, blockId: 'b1', start: 10, end: 14, quote: 'Mira', prefix: 'X ', suffix: ' Y' };
    const eq: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('b1', 'X Mira Y' + '.'.repeat(8) + 'X Mira Y')) };
    expect(resolveAnchor(a, eq)).toEqual({ status: 'stale', revisionChanged: true, reason: 'ambiguous', candidates: 2 });
    // one candidate left: it relocates
    const one: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('b1', 'X Mira Y' + '.'.repeat(8) + 'X Mirb Y')) };
    expect(resolveAnchor(a, one)).toEqual({ status: 'moved', revisionChanged: true, blockId: 'b1', start: 2, end: 6 });
  });
  it('stale + ambiguous: the passage repeated across two blocks, three blocks, and counted exactly', () => {
    const two: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('x1', text), p('x2', text)) };
    expect(resolveAnchor(anchor(), two)).toEqual({ status: 'stale', revisionChanged: true, reason: 'ambiguous', candidates: 2 });
    const three: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('x1', text), p('x2', 'Mid. ' + text), p('x3', text)) };
    expect(resolveAnchor(anchor(), three)).toMatchObject({ status: 'stale', reason: 'ambiguous', candidates: 3 });
  });
  it('rule: a unique full-context match in the ORIGINAL block wins even if other blocks repeat the passage; otherwise the whole document must have exactly one', () => {
    const inBlock: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('b1', 'Long ago. ' + text), p('x1', text)) };
    expect(resolveAnchor(anchor(), inBlock)).toEqual({ status: 'moved', revisionChanged: true, blockId: 'b1', start: 36, end: 45 });
    const gone: AnchorDocument = { documentId: DOC, revision: 2, deletedAt: null, editorJson: doc(p('b1', 'Rewritten.'), p('x1', text)) };
    expect(resolveAnchor(anchor(), gone)).toEqual({ status: 'moved', revisionChanged: true, blockId: 'x1', start: 26, end: 35 });
    expect(resolveAnchor(anchor(), build('Rewritten.', 2))).toEqual({ status: 'stale', revisionChanged: true, reason: 'changed' });
  });
  it('an explicit mention keeps its anchor after a rename, because the manuscript text did not change', () => {
    const d = doc(p('b1', 'Hello ', mentionNode('mira', 'Sparrow'), ' there'));
    const a = run(d, [lore('mira', 'Mira Vale')]).mentions[0]!.anchor;
    expect(resolveAnchor(a, { documentId: DOC, revision: 2, deletedAt: null, editorJson: d })).toMatchObject({ status: 'ok', start: 6, end: 13 });
  });  it('context never splits a surrogate pair', () => {
    const t = '😀'.repeat(30) + 'Mira' + '😀'.repeat(30);
    const a = run(doc(p('b1', t)), [lore('mira', 'Mira')]).mentions[0]!.anchor;
    expect(a.prefix.codePointAt(0)).toBe(0x1f600);
    expect(a.suffix.endsWith('\ud83d')).toBe(false);
  });
});
