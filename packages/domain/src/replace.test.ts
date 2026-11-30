import { describe, expect, it } from 'vitest';
import type { EditorDoc, EditorNode } from './records';
import { extractMentions, buildLoreIndex, buildAnchor, mentionNode, resolveAnchor, type LoreRef } from './mentions';
import { appendToLoreBody } from './lore';
import { applyReplacementsToDoc, cleanReplacementText, editsFor, planReplacement, planUndo, type ReplaceDocInput } from './replace';

const lore = (id: string, title: string, aliases: string[] = [], deletedAt: string | null = null): LoreRef => ({ id, title, aliases, deletedAt });
const t = (text: string, marks?: EditorNode['marks']): EditorNode => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (id: string, ...content: (string | EditorNode)[]): EditorNode => ({ type: 'paragraph', attrs: { id }, content: content.map((c) => (typeof c === 'string' ? t(c) : c)) });
const doc = (...content: EditorNode[]): EditorDoc => ({ type: 'doc', content });
const di = (documentId: string, revision: number, ...content: EditorNode[]): ReplaceDocInput => ({ documentId, title: `Doc ${documentId}`, revision, editorJson: doc(...content) });
const SPARROW = lore('sp', 'Warden Sparrow Vale', ['Sparrow', 'the Warden']);

describe('buildAnchor (selection provenance)', () => {
  const d = doc(p('b1', 'The ', t('Warden', [{ type: 'bold' }]), ' kept the lamp.'), p('b2', 'Second paragraph.'));
  const meta = { documentId: 'd1', revision: 4, deletedAt: null, expectedRevision: 4 };
  it('builds the NF-13 anchor from a verified selection', () => {
    const r = buildAnchor(d, meta, { documentId: 'd1', blockId: 'b1', start: 4, end: 10, quote: 'Warden' });
    expect(r).toMatchObject({ ok: true, anchor: { documentId: 'd1', documentRevision: 4, blockId: 'b1', start: 4, end: 10, quote: 'Warden', prefix: 'The ', suffix: ' kept the lamp.' } });
    if (r.ok) expect(resolveAnchor(r.anchor, { documentId: 'd1', revision: 4, deletedAt: null, editorJson: d }).status).toBe('ok');
  });
  it('counts a mention as its written text, like block text everywhere', () => {
    const withMention = doc(p('b1', 'See ', mentionNode('sp', 'Sparrow'), ' now'));
    expect(buildAnchor(withMention, meta, { documentId: 'd1', blockId: 'b1', start: 4, end: 11, quote: 'Sparrow' })).toMatchObject({ ok: true });
  });
  it.each([
    ['revision', { ...meta, expectedRevision: 3 }, { blockId: 'b1', start: 4, end: 10, quote: 'Warden' }],
    ['document-deleted', { ...meta, deletedAt: 'x' }, { blockId: 'b1', start: 4, end: 10, quote: 'Warden' }],
    ['document-mismatch', meta, { documentId: 'other', blockId: 'b1', start: 4, end: 10, quote: 'Warden' }],
    ['block', meta, { blockId: 'nope', start: 4, end: 10, quote: 'Warden' }],
    ['range', meta, { blockId: 'b1', start: 4, end: 999, quote: 'Warden' }],
    ['range', meta, { blockId: 'b1', start: 5, end: 5, quote: 'x' }],
    ['quote', meta, { blockId: 'b1', start: 4, end: 10, quote: 'Warder' }],
    ['quote', meta, { blockId: 'b1', start: 3, end: 4, quote: ' ' }]
  ] as const)('refuses with %s', (reason, m, sel) => {
    expect(buildAnchor(d, m, { documentId: 'd1', ...sel })).toEqual({ ok: false, reason });
  });
});

describe('appendToLoreBody', () => {
  it('joins with one blank line, trims, and uses the text alone for an empty body', () => {
    expect(appendToLoreBody('Old body.\n\n', '  New line.  ')).toBe('Old body.\n\nNew line.');
    expect(appendToLoreBody('', 'Only this.')).toBe('Only this.');
    expect(appendToLoreBody('  \n', 'x\r\ny')).toBe('x\ny');
    expect(appendToLoreBody('body', '   ')).toBeNull();
  });
});

describe('planReplacement', () => {
  it('canonical: lists explicit mentions whose written text differs, never plain text, with context', () => {
    const docs = [di('d1', 2, p('b1', 'He saw ', mentionNode('sp', 'Sparrow'), ' and Warden Sparrow Vale.', ' ', mentionNode('sp', 'Warden Sparrow Vale')))];
    const plan = planReplacement({ mode: 'canonical', loreId: 'sp', docs, lore: [SPARROW] });
    expect(plan.to).toBe('Warden Sparrow Vale');
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({ documentId: 'd1', documentRevision: 2, blockId: 'b1', kind: 'explicit', from: 'Sparrow', to: 'Warden Sparrow Vale', start: 7, end: 14, prefix: 'He saw ' });
    expect(plan.alreadyEqual).toBe(1);
  });
  it('text: plain name/alias matches only, explicit kept and counted, ambiguous listed and never replaced', () => {
    const other = lore('sp2', 'Sparrow Hill', ['Sparrow']);
    const docs = [di('d1', 1, p('b1', 'The Warden Sparrow Vale and the Warden spoke.'), p('b2', 'Sparrow alone.'), p('b3', 'See ', mentionNode('sp', 'Sparrow')))];
    const plan = planReplacement({ mode: 'text', loreId: 'sp', to: 'Warden Corvin', docs, lore: [SPARROW, other] });
    expect(plan.items.map((i) => `${i.kind}:${i.from}->${i.to}`)).toEqual(['name:Warden Sparrow Vale->Warden Corvin', 'alias:the Warden->Warden Corvin']);
    expect(plan.explicitKept).toBe(1);
    expect(plan.ambiguous.map((a) => a.matched)).toEqual(['Sparrow']);
    expect(plan.ambiguous[0]!.others).toEqual(['Sparrow Hill']);
  });
  it('text: spans already equal to the new text are not changes; deleted or missing entries are refused', () => {
    const docs = [di('d1', 1, p('b1', 'Warden Sparrow Vale again.'))];
    expect(planReplacement({ mode: 'text', loreId: 'sp', to: 'Warden Sparrow Vale', docs, lore: [SPARROW] })).toMatchObject({ items: [], alreadyEqual: 1 });
    expect(() => planReplacement({ mode: 'text', loreId: 'sp', to: 'X', docs, lore: [lore('sp', 'W', [], 'gone')] })).toThrow(/not available/);
    expect(() => planReplacement({ mode: 'canonical', loreId: 'nope', docs, lore: [SPARROW] })).toThrow(/not available/);
  });
  it('lists a match across a line break as unsupported instead of changing it', () => {
    const docs = [di('d1', 1, p('b1', 'The Warden', { type: 'hardBreak' }, 'Sparrow Vale left.'))];
    const plan = planReplacement({ mode: 'text', loreId: 'sp', to: 'Corvin', docs, lore: [SPARROW] });
    expect(plan.items.map((i) => i.from)).toEqual([]);
    expect(plan.unsupported.map((u) => u.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/line break/)]));
  });
  it('validates the new text', () => {
    expect(cleanReplacementText('  Corvin ')).toBe('Corvin');
    expect(() => cleanReplacementText('')).toThrow();
    expect(() => cleanReplacementText('a\nb')).toThrow(/one line/);
    expect(() => cleanReplacementText('x'.repeat(301))).toThrow();
  });
  it('is deterministic: the same input gives the same ids, and the plan does not modify the documents', () => {
    const docs = [di('d1', 1, p('b1', 'Warden Sparrow Vale and the Warden.'))];
    const before = JSON.stringify(docs);
    const a = planReplacement({ mode: 'text', loreId: 'sp', to: 'Corvin', docs, lore: [SPARROW] });
    const b = planReplacement({ mode: 'text', loreId: 'sp', to: 'Corvin', docs, lore: [SPARROW] });
    expect(a.items.map((i) => i.id)).toEqual(b.items.map((i) => i.id));
    expect(JSON.stringify(docs)).toBe(before);
  });
});

describe('applyReplacementsToDoc', () => {
  const entries = [SPARROW];
  const plan = (d: EditorDoc, mode: 'canonical' | 'text', to?: string) => planReplacement({ mode, loreId: 'sp', ...(to ? { to } : {}), docs: [{ documentId: 'd1', title: 'D', revision: 1, editorJson: d }], lore: entries });

  it('canonical changes only the written text of the node; loreId and everything else stay', () => {
    const d = doc(p('b1', 'See ', mentionNode('sp', 'Sparrow'), ' go.'), p('b2', mentionNode('sp', 'the warden')));
    const out = applyReplacementsToDoc(d, editsFor(plan(d, 'canonical').items, 'd1', 'sp'));
    expect(out.content[0]!.content![1]).toEqual({ type: 'loreMention', attrs: { loreId: 'sp', text: 'Warden Sparrow Vale' } });
    expect(out.content[1]!.content![0]!.attrs).toEqual({ loreId: 'sp', text: 'Warden Sparrow Vale' });
    expect(JSON.stringify(d)).toContain('"text":"Sparrow"'); // the input is not modified
  });
  it('text replaces plain spans (several per block, right to left), across marks, taking the first character\'s marks', () => {
    const bold = [{ type: 'bold' }];
    const d = doc(p('b1', 'A Warden Sp', t('arrow', bold), ' Vale and the Warden. Sparrow!'));
    const pl = plan(d, 'text', 'Corvin');
    expect(pl.items.map((i) => i.from)).toEqual(['Warden Sparrow Vale', 'the Warden', 'Sparrow']);
    const out = applyReplacementsToDoc(d, editsFor(pl.items, 'd1', 'sp'));
    const text = out.content[0]!.content!.map((c) => c.text).join('');
    expect(text).toBe('A Corvin and Corvin. Corvin!');
  });
  it('text leaves explicit mentions alone', () => {
    const d = doc(p('b1', 'Warden Sparrow Vale and ', mentionNode('sp', 'Sparrow'), '.'));
    const out = applyReplacementsToDoc(d, editsFor(plan(d, 'text', 'Corvin').items, 'd1', 'sp'));
    expect(out.content[0]!.content!.map((c) => (c.type === 'loreMention' ? `[${c.attrs!.text}]` : c.text)).join('')).toBe('Corvin and [Sparrow].');
  });
  it('refuses everything when one edit no longer fits (stale text), and never mutates', () => {
    const d = doc(p('b1', 'Warden Sparrow Vale. Sparrow.'));
    const edits = editsFor(plan(d, 'text', 'Corvin').items, 'd1', 'sp');
    const changed = doc(p('b1', 'Warden Sparrow Vale. Swallow.'));
    const before = JSON.stringify(changed);
    expect(() => applyReplacementsToDoc(changed, edits)).toThrow(/changed after the preview/);
    expect(JSON.stringify(changed)).toBe(before);
    expect(() => applyReplacementsToDoc(doc(p('zz', 'x')), edits)).toThrow(/gone/);
  });
  it('works on blocks without an id (position path ids)', () => {
    const d = doc({ type: 'paragraph', content: [t('Warden Sparrow Vale.')] });
    const out = applyReplacementsToDoc(d, editsFor(plan(d, 'text', 'Corvin').items, 'd1', 'sp'));
    expect(out.content[0]!.content!.map((c) => c.text).join('')).toBe('Corvin.');
  });
  it('after a replace the new text is extracted as the same entry only when it is a name or alias (word counts follow)', () => {
    const d = doc(p('b1', 'Warden Sparrow Vale.'));
    const out = applyReplacementsToDoc(d, editsFor(plan(d, 'text', 'Sparrow').items, 'd1', 'sp'));
    const ex = extractMentions(out, { documentId: 'd1', revision: 2, deletedAt: null }, buildLoreIndex(entries));
    expect(ex.mentions.map((m) => `${m.kind}:${m.matchedText}`)).toEqual(['alias:Sparrow']);
  });
});

describe('planUndo', () => {
  const base = { appliedRevision: 5, deleted: false, snapshotAvailable: true };
  it('restores only documents still exactly as the replace-all left them; refuses the others with a reason', () => {
    const r = planUndo([
      { documentId: 'a', title: 'A', ...base, currentRevision: 5 },
      { documentId: 'b', title: 'B', ...base, currentRevision: 6 },
      { documentId: 'c', title: 'C', ...base, currentRevision: 5, deleted: true },
      { documentId: 'd', title: 'D', ...base, currentRevision: null },
      { documentId: 'e', title: 'E', ...base, currentRevision: 5, snapshotAvailable: false }
    ]);
    expect(r.map((x) => x.action)).toEqual(['restore', 'refuse', 'refuse', 'refuse', 'refuse']);
    expect((r[1] as { reason: string }).reason).toMatch(/edited after the replacement/);
    expect((r[2] as { reason: string }).reason).toMatch(/Recently deleted/);
  });
});
