// Mapping of NF-13 block-text offsets to ProseMirror positions for the evidence landing (NF-02, task 18).
import { describe, expect, it } from 'vitest';
import { Schema } from '@tiptap/pm/model';
import { findTextBlock, rangeInBlock } from './evidenceHighlight';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', attrs: { id: { default: null } } },
    blockquote: { group: 'block', content: 'block+' },
    text: { group: 'inline' },
    hardBreak: { group: 'inline', inline: true, selectable: false },
    loreMention: { group: 'inline', inline: true, atom: true, attrs: { loreId: { default: '' }, text: { default: '' } } }
  }
});
const t = (s: string) => schema.text(s);
const mention = (text: string) => schema.nodes.loreMention!.create({ loreId: 'l1', text });
const p = (id: string | null, ...c: ReturnType<typeof t>[]) => schema.nodes.paragraph!.create({ id }, c);
const doc = schema.nodes.doc!.create(null, [
  p('a', t('Hello '), mention('Sparrow'), t(' and '), schema.nodes.hardBreak!.create(), t('Mira Vale.')),
  schema.nodes.blockquote!.create(null, [p('b', t('Quoted Mira.'))]),
  p(null, t('No id here.'))
]);
const textOf = (from: number, to: number) => doc.textBetween(from, to, '');

describe('evidence landing positions', () => {
  it('finds blocks by attrs.id at any depth and by path-<i>.<j> when there is no id', () => {
    expect(findTextBlock(doc, 'a')?.node.attrs.id).toBe('a');
    expect(findTextBlock(doc, 'b')?.node.attrs.id).toBe('b');
    expect(findTextBlock(doc, 'path-1.0')?.node.attrs.id).toBe('b');
    expect(findTextBlock(doc, 'path-2')?.node.textContent).toBe('No id here.');
    for (const bad of ['zzz', 'path-9', 'path-1', 'path-x.y', 'path-0.0']) expect(findTextBlock(doc, bad)).toBeNull();
  });

  it('maps plain text offsets and checks the words there', () => {
    const b = findTextBlock(doc, 'b')!;
    const r = rangeInBlock(b, 7, 11, 'Mira')!;
    expect(textOf(r.from, r.to)).toBe('Mira');
    expect(rangeInBlock(b, 7, 11, 'Mara')).toBeNull(); // different words: never highlight a wrong place
  });

  it('counts a mention as its written text and a hard break as one character', () => {
    const a = findTextBlock(doc, 'a')!;
    // block text: "Hello Sparrow and \nMira Vale."
    const whole = rangeInBlock(a, 6, 13, 'Sparrow')!; // the mention atom, exactly
    expect(doc.textBetween(whole.from, whole.to, '', (n) => (n.type.name === 'loreMention' ? String(n.attrs.text) : '\n'))).toBe('Sparrow');
    const after = rangeInBlock(a, 19, 28, 'Mira Vale')!;
    expect(textOf(after.from, after.to)).toBe('Mira Vale');
    expect(rangeInBlock(a, 8, 11, 'arr')).toBeNull(); // inside an atom: cannot be highlighted partially
  });

  it('refuses nonsense offsets', () => {
    const b = findTextBlock(doc, 'b')!;
    for (const [s, e] of [[-1, 3], [5, 5], [3, 2], [0, 999], [1.5, 3]] as const) expect(rangeInBlock(b, s, e, 'x')).toBeNull();
  });
});
