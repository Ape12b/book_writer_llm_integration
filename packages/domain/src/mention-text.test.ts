// Text consumers and lore mention nodes (NF-09, refinement task 11): a mention is its surface text everywhere text is read.
import { describe, expect, it } from 'vitest';
import { blockPlainText, findTextBlock, replaceInBlock } from './chat';
import { buildLoreIndex, extractMentions, mentionNode, mentionTextBlocks } from './mentions';
import { countWords, extractText, type EditorDoc, type EditorNode } from './records';

const t = (text: string, ...marks: string[]): EditorNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const m = (loreId: string, text: string): EditorNode => mentionNode(loreId, text);
const p = (id: string, ...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: c });
const doc = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });

describe('extractText and countWords', () => {
  it('writes a mention as its surface text, counts it as words, and never reads the id or a title', () => {
    const d = doc(p('a', t('The '), m('lore-1', 'Sparrow'), t(' ran.')), p('b', m('lore-1', 'the old keeper'), t('!')));
    expect(extractText(d)).toBe('The Sparrow ran.\nthe old keeper!');
    expect(countWords(extractText(d))).toBe(6);
    expect(extractText(d)).not.toContain('lore-1');
  });
  it('a mention inside a list item or a quote is read too, and a malformed mention contributes nothing', () => {
    const d = doc({ type: 'bulletList', content: [{ type: 'listItem', content: [p('x', m('l', 'Mira'))] }] }, { type: 'blockquote', content: [p('y', t('a '), { type: 'loreMention', attrs: { loreId: 'l' } })] });
    expect(extractText(d)).toBe('Mira\na ');
  });
  it('documents without mentions are unchanged', () => {
    expect(extractText(doc(p('a', t('plain '), t('text', 'bold'))))).toBe('plain text');
  });
  it('block text of the contract equals extractText (explicit mention = surface text)', () => {
    const d = doc(p('a', t('x '), m('l', 'Sparrow'), { type: 'hardBreak' }, t('y')));
    expect(mentionTextBlocks(d)[0]!.text).toBe('x Sparrow\ny');
    expect(blockPlainText(d.content[0]!)).toBe('x Sparrow\ny');
  });
});

describe('blockPlainText and findTextBlock', () => {
  const d = doc(p('a', t('Hello '), m('l', 'Sparrow'), t(', this is it.')), p('bad', t('x'), { type: 'image' }), p('mal', { type: 'loreMention', attrs: { loreId: 'l' } }));
  it('includes the surface text of a mention', () => {
    expect(findTextBlock(d, 'a')!.text).toBe('Hello Sparrow, this is it.');
  });
  it('still refuses blocks with other inline content or a malformed mention (never guessed)', () => {
    expect(findTextBlock(d, 'bad')).toBeNull();
    expect(findTextBlock(d, 'mal')).toBeNull();
  });
});

describe('replaceInBlock with mentions', () => {
  const base = (): EditorDoc => doc(p('a', t('Hello '), m('l1', 'Sparrow'), t(' ran '), t('fast', 'bold'), t(' today.')));
  const kinds = (d: EditorDoc): string[] => d.content[0]!.content!.map((n) => (n.type === 'loreMention' ? `@${n.attrs!.text as string}` : (n.text as string)));

  it('applies a change after the mention and keeps the node, with its offsets counted in surface text', () => {
    const out = replaceInBlock(base(), 'a', 18, 22, 'fast', 'slowly');
    expect(findTextBlock(out, 'a')!.text).toBe('Hello Sparrow ran slowly today.');
    expect(kinds(out)).toEqual(['Hello ', '@Sparrow', ' ran ', 'slowly', ' today.']);
    expect(out.content[0]!.content![1]).toEqual({ type: 'loreMention', attrs: { loreId: 'l1', text: 'Sparrow' } });
  });
  it('keeps an unchanged mention inside the range (common prefix and suffix are left alone)', () => {
    const out = replaceInBlock(base(), 'a', 0, 29, 'Hello Sparrow ran fast today.', 'Hello Sparrow ran slowly today.');
    expect(kinds(out)).toEqual(['Hello ', '@Sparrow', ' ran ', 'slowly', ' today.']);
    // the bold mark of the replaced word is kept as before
    expect(JSON.stringify(out.content[0]!.content)).toContain('"marks":[{"type":"bold"}]');
  });
  it('keeps the mention when the change is a pure insertion or deletion next to it', () => {
    const ins = replaceInBlock(base(), 'a', 0, 14, 'Hello Sparrow ', 'Hello Sparrow, ');
    expect(kinds(ins)).toEqual(['Hello ', '@Sparrow', ',', ' ran ', 'fast', ' today.']);
    const del = replaceInBlock(base(), 'a', 6, 18, 'Sparrow ran ', 'Sparrow ');
    expect(findTextBlock(del, 'a')!.text).toBe('Hello Sparrow fast today.');
    expect(kinds(del).filter((k) => k.startsWith('@'))).toEqual(['@Sparrow']);
  });
  it('refuses, and does not modify the document, when the new wording replaces the mention', () => {
    const d = base();
    const before = JSON.stringify(d);
    let err: { code?: string; details?: { kind?: string }; message?: string } | null = null;
    try { replaceInBlock(d, 'a', 0, 13, 'Hello Sparrow', 'Hi there'); } catch (e) { err = e as typeof err; }
    expect(err).toMatchObject({ code: 'CONFLICT', details: { kind: 'mention_in_range' } });
    expect(err!.message).toContain('Sparrow');
    expect(JSON.stringify(d)).toBe(before);
  });
  it('refuses when the range cuts through the mention text, or the text is inserted inside it', () => {
    expect(() => replaceInBlock(base(), 'a', 6, 10, 'Spar', 'Star')).toThrow(/lore mention/);
    expect(() => replaceInBlock(base(), 'a', 6, 10, 'Spar', 'Spar')).not.toThrow(); // identical text: nothing changes
    expect(() => replaceInBlock(base(), 'a', 3, 9, 'lo Spa', 'lo Spaxx')).toThrow(/lore mention/);
  });
  it('a replacement identical to the old text changes nothing', () => {
    const d = base();
    expect(replaceInBlock(d, 'a', 0, 13, 'Hello Sparrow', 'Hello Sparrow')).toEqual(d);
  });
  it('still reports a stale proposal when the text at the range differs', () => {
    expect(() => replaceInBlock(base(), 'a', 6, 13, 'Sparrow', 'Mira')).toThrow(/lore mention/);
    expect(() => replaceInBlock(base(), 'a', 6, 13, 'Sparrom', 'Mira')).toThrow(/changed after/);
  });
  it('a document without mention in the range keeps the old behaviour', () => {
    const d = doc(p('a', t('Hello '), t('brave', 'bold'), t(' new world.')));
    expect(findTextBlock(replaceInBlock(d, 'a', 6, 15, 'brave new', 'bold'), 'a')!.text).toBe('Hello bold world.');
  });
});

describe('derived retrieval text equals mention text', () => {
  it('extractMentions anchors quote the same surface text the editor shows', () => {
    const d = doc(p('a', t('Hello '), m('l1', 'Sparrow'), t('.')));
    const idx = buildLoreIndex([{ id: 'l1', title: 'Sparrow the Keeper', aliases: ['Sparrow'], deletedAt: null }]);
    const r = extractMentions(d, { documentId: 'd', revision: 1, deletedAt: null }, idx);
    expect(r.mentions).toHaveLength(1);
    expect(r.mentions[0]!.anchor.quote).toBe('Sparrow');
    expect(extractText(d).slice(r.mentions[0]!.anchor.start, r.mentions[0]!.anchor.end)).toBe('Sparrow');
  });
});
