import { describe, expect, it } from 'vitest';
import { bodyToParagraphs, matchesQuery, normalizeList, orderEndpoints, parseListField, type LinkEndpointType } from './lore';

describe('normalizeList / parseListField', () => {
  it('trims, drops blanks and case-insensitive duplicates, keeps the first spelling', () => {
    expect(normalizeList(['  Owl ', 'owl', '', 'Keeper  of   Lanterns', 'OWL', 5, null])).toEqual(['Owl', 'Keeper of Lanterns']);
    expect(parseListField('a, b;A\n c ,')).toEqual(['a', 'b', 'c']);
  });
  it('is idempotent and caps item count and length', () => {
    const messy = ['x'.repeat(200), ...Array.from({ length: 80 }, (_, i) => ` T${i} `), 'dup', 'DUP'];
    const once = normalizeList(messy);
    expect(normalizeList(once)).toEqual(once);
    expect(once.length).toBe(50);
    expect(once[0]!.length).toBe(80);
    expect(normalizeList('not a list')).toEqual([]);
  });
});

describe('orderEndpoints', () => {
  const kinds: LinkEndpointType[] = ['document', 'lore', 'note'];
  it('gives the same order for (a,b) and (b,a), for every pair of endpoint kinds and ids', () => {
    const ids = ['a', 'b', 'zz'];
    for (const t1 of kinds) for (const t2 of kinds) for (const i1 of ids) for (const i2 of ids) {
      const x = { type: t1, id: i1 }, y = { type: t2, id: i2 };
      expect(orderEndpoints(x, y)).toEqual(orderEndpoints(y, x));
    }
  });
});

describe('matchesQuery / bodyToParagraphs', () => {
  it('requires every word, case-insensitively, across fields', () => {
    expect(matchesQuery('owl KEEPER', 'The Keeper', 'night owl')).toBe(true);
    expect(matchesQuery('owl moon', 'The Keeper', 'night owl')).toBe(false);
    expect(matchesQuery('', 'anything')).toBe(true);
    expect(matchesQuery(undefined, 'anything')).toBe(true);
  });
  it('splits a note body into non-empty trimmed paragraphs', () => {
    expect(bodyToParagraphs('One\r\n\r\n  Two  \nThree\n')).toEqual(['One', 'Two', 'Three']);
    expect(bodyToParagraphs('   ')).toEqual([]);
  });
});
