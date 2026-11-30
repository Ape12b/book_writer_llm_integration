import { describe, expect, it } from 'vitest';
import type { LoreEntry, ReplaceItem } from '@nocturne/domain';
import { countsLabel, documentsToCheck, findLoreToAppend, groupByDocument, mentionableQuote, selectionProblem, titleFromQuote } from './selectionLogic';

const entry = (id: string, title: string, aliases: string[] = [], deletedAt: string | null = null): LoreEntry => ({
  id, projectId: 'p', entityId: null, type: 'character', customType: '', title, aliases, body: '', tags: [], createdAt: '', updatedAt: '', revision: 1, deletedAt
});
const item = (id: string, documentId: string, rev = 1): ReplaceItem => ({ id, documentId, documentTitle: documentId.toUpperCase(), documentRevision: rev, blockId: 'b', start: 0, end: 1, kind: 'explicit', from: 'a', to: 'b', prefix: '', suffix: '' });

describe('titleFromQuote', () => {
  it('uses the words on one line, cut at a word boundary without trailing punctuation', () => {
    expect(titleFromQuote('  The   Warden\nof the Gate ')).toBe('The Warden of the Gate');
    const long = 'The old keeper of the lantern gate walked slowly up the winding stair, carrying the last lamp of the year.';
    const t = titleFromQuote(long);
    expect(t.length).toBeLessThanOrEqual(80);
    expect(long.startsWith(t)).toBe(true);
    expect(t).not.toMatch(/[\s,.]$/);
  });
});

describe('selectionProblem / mentionableQuote', () => {
  it('names what is wrong with a selection', () => {
    expect(selectionProblem(null)).toMatch(/Select text/);
    expect(selectionProblem('multi')).toMatch(/several paragraphs/);
    expect(selectionProblem({ text: '   ' })).toMatch(/Select text/);
    expect(selectionProblem({ text: 'x'.repeat(5001) })).toMatch(/longer than/);
    expect(selectionProblem({ text: 'Warden' })).toBeNull();
  });
  it('allows a mention only for short plain text', () => {
    expect(mentionableQuote('Warden', true).ok).toBe(true);
    expect(mentionableQuote('Warden', false).ok).toBe(false);
    expect(mentionableQuote('x'.repeat(301), true).ok).toBe(false);
  });
});

describe('findLoreToAppend', () => {
  const list = [entry('1', 'Warden Sparrow Vale', ['Sparrow']), entry('2', 'Sparrow Hill'), entry('3', 'Sparrow', []), entry('4', 'Gone', ['Sparrow'], 'x'), entry('5', 'Moon')];
  it('searches titles and aliases, ranks exact then prefix, never lists deleted entries', () => {
    expect(findLoreToAppend(list, 'sparrow').map((e) => e.id)).toEqual(['3', '2', '1']);
    expect(findLoreToAppend(list, '').map((e) => e.id)).toEqual(['5', '3', '2', '1']);
    expect(findLoreToAppend(list, 'nothing')).toEqual([]);
  });
});

describe('replace preview helpers', () => {
  it('groups by document in plan order, checks the revisions of documents with included items only, and labels counts', () => {
    const items = [item('a', 'd1', 3), item('b', 'd1', 3), item('c', 'd2', 5), item('d', 'd3', 7)];
    expect(groupByDocument(items).map((g) => [g.documentId, g.items.length])).toEqual([['d1', 2], ['d2', 1], ['d3', 1]]);
    expect(documentsToCheck(items, new Set(['b', 'd']))).toEqual([{ documentId: 'd1', expectedRevision: 3 }, { documentId: 'd3', expectedRevision: 7 }]);
    expect(documentsToCheck(items, new Set())).toEqual([]);
    expect(countsLabel(1, 1)).toBe('1 change in 1 document');
    expect(countsLabel(3, 2)).toBe('3 changes in 2 documents');
  });
});
