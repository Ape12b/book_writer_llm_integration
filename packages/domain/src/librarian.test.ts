import { describe, expect, it } from 'vitest';
import { AppError } from './errors';
import { BOOKS_SEARCH_HOSTS, boundedDistance, buildBooksSearchUrl, matchLibrary, normalizeText, parseBooksQuery, validateBooksSearchUrl } from './librarian';

const e = (id: string, title: string, author = '', tags: string[] = []) => ({ id, title, author, tags });
const SHELF = [
  e('1', 'The Moonlit Harbour', 'Ada Verne', ['sea']),
  e('2', 'Éowyn’s Lantern', 'N. Quill'),
  e('3', 'Harbour Lights', 'Mara Stoke'),
  e('4', 'Catalogue of Storms', 'Ivo Reed'),
  e('5', 'Tidal Grammar', 'Ada Verne')
];

describe('normalizeText', () => {
  it('folds case, diacritics and punctuation', () => {
    expect(normalizeText('  Éowyn’s  TALE! ')).toBe('eowyn s tale');
    expect(normalizeText('Straße Œuvre Łódź')).toBe('strasse oeuvre lodz');
    expect(normalizeText('   ')).toBe('');
  });
});

describe('boundedDistance', () => {
  it('counts edits, swaps and gives up past the bound', () => {
    expect(boundedDistance('harbour', 'harbor', 2)).toBe(1);
    expect(boundedDistance('lantren', 'lantern', 2)).toBe(1);
    expect(boundedDistance('abcdef', 'uvwxyz', 2)).toBe(3);
    expect(boundedDistance('a', 'abcdef', 2)).toBe(3);
  });
});

describe('matchLibrary', () => {
  const ids = (q: string) => matchLibrary(q, SHELF).map((m) => m.entry.id);
  it('returns nothing for empty or whitespace queries', () => {
    expect(ids('')).toEqual([]);
    expect(ids('   \t ')).toEqual([]);
    expect(ids('!!!')).toEqual([]);
  });
  it('matches exactly regardless of case and diacritics', () => {
    expect(matchLibrary('EOWYN’S lantern', SHELF)).toMatchObject([{ entry: { id: '2' }, kind: 'exact' }]);
    expect(matchLibrary('eowyns lantern', SHELF)).toMatchObject([{ entry: { id: '2' }, kind: 'similar' }]);
  });
  it('finds by author, tag and partial words, ranking an exact title first', () => {
    expect(ids('ada verne')).toEqual(['1', '5']);
    expect(ids('sea')).toEqual(['1']);
    expect(matchLibrary('harbour lights', SHELF)[0]).toMatchObject({ entry: { id: '3' }, kind: 'exact' });
    expect(ids('harbour')).toEqual(['3', '1']);
  });
  it('tolerates small spelling variants and labels them similar', () => {
    expect(matchLibrary('The Moonlit Harbor', SHELF)).toMatchObject([{ entry: { id: '1' }, kind: 'similar' }]);
    expect(matchLibrary('lantren', SHELF)).toMatchObject([{ entry: { id: '2' }, kind: 'similar' }]);
  });
  it('does not invent matches for short words or distant spellings', () => {
    expect(ids('cot')).toEqual([]);
    expect(ids('tidel')).toEqual(['5']);
    expect(ids('xylophone')).toEqual([]);
    expect(ids('harbours lantern')).toEqual([]);
  });
  it('does not match inside words', () => {
    expect(ids('alog')).toEqual([]);
  });
});

describe('book search address', () => {
  it('encodes reserved characters, quotes and unicode in the query', () => {
    const q = 'Tom & Jerry #1 "Mist" ünï 日本 100% a+b';
    const url = buildBooksSearchUrl(q);
    expect(url.startsWith('https://www.google.com/search?tbm=bks&q=')).toBe(true);
    const tail = url.slice(url.indexOf('&q=') + 3);
    expect(tail).not.toMatch(/[&#"\s]/);
    expect(tail).toContain('%26');
    expect(tail).toContain('%23');
    expect(tail).toContain('%22');
    expect(tail).toContain('%25');
    expect(tail).toContain('%2B');
    expect(new URL(url).searchParams.get('q')).toBe(q);
    expect(new URL(url).hash).toBe('');
  });
  it('rejects empty, oversized, control-character and non-string queries', () => {
    for (const bad of ['', '   ', 'a'.repeat(201), 'a\nb', 'a\u0000b', 'a\u202eb', 'x\ty', 42, null, undefined, { q: 'x' }, '\ud800']) {
      expect(() => buildBooksSearchUrl(bad)).toThrow(AppError);
    }
    expect(parseBooksQuery('  a   b ')).toBe('a b');
    expect(parseBooksQuery('a'.repeat(200))).toHaveLength(200);
  });
  it('accepts only https Books search addresses on the fixed hosts', () => {
    expect(BOOKS_SEARCH_HOSTS).toEqual(['www.google.com', 'books.google.com']);
    expect(validateBooksSearchUrl('https://books.google.com/books?q=moby')).toBe('https://books.google.com/books?q=moby');
    for (const bad of [
      'http://www.google.com/search?tbm=bks&q=x', 'https://evil.example/search?tbm=bks&q=x', 'https://www.google.com.evil.example/search?tbm=bks&q=x',
      'https://google.com/search?tbm=bks&q=x', 'https://user:pw@www.google.com/search?tbm=bks&q=x', 'https://www.google.com:444/search?tbm=bks&q=x',
      'https://www.google.com/search?tbm=bks&q=x#frag', 'https://www.google.com/search?q=x', 'https://www.google.com/search?tbm=bks&q=x&extra=1',
      'https://www.google.com/maps?tbm=bks&q=x', 'https://www.google.com/search?tbm=bks&q=', 'file:///C:/x', 'javascript:alert(1)', '',
      'https://www.google.com/search?tbm=bks&q=' + 'a'.repeat(2100), 42
    ]) {
      expect(() => validateBooksSearchUrl(bad), String(bad).slice(0, 60)).toThrow(AppError);
    }
  });
});
