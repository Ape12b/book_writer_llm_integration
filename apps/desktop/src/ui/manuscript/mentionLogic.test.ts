import { describe, expect, it } from 'vitest';
import { findTrigger, presentMention, suggestionItems, type SuggestableLore } from './mentionLogic';

const lore = (id: string, title: string, aliases: string[] = [], deletedAt: string | null = null): SuggestableLore => ({ id, title, aliases, type: 'character', customType: '', deletedAt });

describe('@ trigger', () => {
  it('opens at the start of a block, after a space and after an opening bracket or quote', () => {
    expect(findTrigger('@')).toEqual({ at: 0, query: '' });
    expect(findTrigger('He met @Spa')).toEqual({ at: 7, query: 'Spa' });
    expect(findTrigger('(@Mi')).toEqual({ at: 1, query: 'Mi' });
    expect(findTrigger('said “@Ke')).toEqual({ at: 6, query: 'Ke' });
  });
  it('allows spaces inside the query for multi-word titles, but not a leading space', () => {
    expect(findTrigger('x @Keeper of La')).toEqual({ at: 2, query: 'Keeper of La' });
    expect(findTrigger('x @ ')).toBeNull();
  });
  it('does not open inside an e-mail address or a word, after a second @, across an atom, or past 40 characters', () => {
    expect(findTrigger('write to a@b')).toBeNull();
    expect(findTrigger('x @a@b')).toBeNull();
    expect(findTrigger('x @ab\uFFFCcd')).toBeNull();
    expect(findTrigger(`x @${'a'.repeat(41)}`)).toBeNull();
    expect(findTrigger('no trigger here')).toBeNull();
  });
});

describe('suggestion list', () => {
  const entries = [
    lore('1', 'Sparrow the Keeper', ['Sparrow', 'the old keeper']),
    lore('2', 'Mira Vale', ['Mira']),
    lore('3', 'Spar Harbor'),
    lore('4', 'Gone', ['Sparky'], '2026-01-01T00:00:00.000Z')
  ];
  it('offers titles and aliases of live entries; the picked surface form is the exact stored text', () => {
    const items = suggestionItems(entries, 'spar');
    expect(items.map((i) => [i.loreId, i.kind, i.surface])).toEqual([['3', 'title', 'Spar Harbor'], ['1', 'title', 'Sparrow the Keeper'], ['1', 'alias', 'Sparrow']]);
    expect(items.find((i) => i.surface === 'Sparrow')!.description).toBe('Sparrow, alias of Sparrow the Keeper, Character');
  });
  it('ranks exact, then prefix, then a word start, then contains; matches aliases that are not title prefixes', () => {
    expect(suggestionItems(entries, 'keeper').map((i) => i.surface)).toEqual(['Sparrow the Keeper', 'the old keeper']);
    expect(suggestionItems(entries, 'mira').map((i) => i.surface)).toEqual(['Mira', 'Mira Vale']);
    expect(suggestionItems(entries, 'rrow').map((i) => i.surface)).toEqual(['Sparrow the Keeper', 'Sparrow']);
  });
  it('never offers deleted entries, and shows nothing for an unmatched query', () => {
    expect(suggestionItems(entries, 'sparky')).toEqual([]);
    expect(suggestionItems(entries, 'zzz')).toEqual([]);
  });
  it('lists titles first for an empty query and caps the list', () => {
    const many = Array.from({ length: 20 }, (_, i) => lore(String(i), `Entry ${String(i).padStart(2, '0')}`, ['alias ' + i]));
    const items = suggestionItems(many, '');
    expect(items).toHaveLength(8);
    expect(items.every((i) => i.kind === 'title')).toBe(true);
  });
  it('lists two entries that share one title as two rows, and an alias equal to its own title once', () => {
    const items = suggestionItems([lore('a', 'Ash'), lore('b', 'Ash', ['ASH', 'Cinder'])], 'ash');
    expect(items.map((i) => [i.loreId, i.surface])).toEqual([['a', 'Ash'], ['b', 'Ash']]);
  });
  it('skips a blank or over-long surface form', () => {
    expect(suggestionItems([lore('a', 'x'.repeat(301), ['  ', 'ok name'])], '')).toEqual([expect.objectContaining({ surface: 'ok name' })]);
  });
});

describe('mention presentation', () => {
  const mention = { loreId: 'l1', text: 'Sparrow' };
  const look = (title: string, deletedAt: string | null = null) => (id: string) => (id === 'l1' ? { title, aliases: [], deletedAt } : null);
  it('live: shows the current title and, when different, how it was written', () => {
    const p = presentMention(mention, look('Sparrow the Keeper'));
    expect(p).toMatchObject({ state: 'live', openable: true, writtenAsDiffers: true, canonicalTitle: 'Sparrow the Keeper' });
    expect(p.tooltip).toBe('Lore entry: Sparrow the Keeper (written as “Sparrow”)');
    expect(presentMention(mention, look('sparrow')).tooltip).toBe('Lore entry: sparrow');
  });
  it('deleted and missing keep the surface text and say so; neither can be opened', () => {
    const d = presentMention(mention, look('Sparrow the Keeper', '2026-01-01T00:00:00.000Z'));
    expect(d).toMatchObject({ state: 'deleted', openable: false });
    expect(d.tooltip).toContain('Lore entry deleted');
    const m = presentMention({ loreId: 'gone', text: 'Ghost' }, look('x'));
    expect(m).toMatchObject({ state: 'missing', openable: false });
    expect(m.tooltip).toBe('Lore entry not found. The written text “Ghost” is kept.');
  });
  it('claims nothing while the lore is not read', () => {
    expect(presentMention(mention, null)).toMatchObject({ state: 'unknown', openable: false });
  });
});
