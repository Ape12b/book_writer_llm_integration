import { describe, expect, it } from 'vitest';
import { applyRelevancePolicy, DEFAULT_RELEVANCE, replaceInBlock, toSafeBlocks, validateChatSend, wordDiff, findTextBlock, type SafeBlock } from './chat';
import type { EditorDoc } from './records';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';

describe('relevance policy', () => {
  const p = (...scores: number[]) => scores.map((score, i) => ({ score, id: i }));
  it('keeps nothing when the best passage is below the threshold (the live negative question: 0.532)', () => {
    const o = applyRelevancePolicy(p(0.532, 0.516, 0.502, 0.49, 0.478));
    expect(o.verdict).toBe('none');
    expect(o.kept).toEqual([]);
    expect(o.rejected).toHaveLength(5);
    expect(o.bestScore).toBe(0.532);
  });
  it('keeps the best passage and those within the band (the live positive questions: best 0.617 to 0.769)', () => {
    const o = applyRelevancePolicy(p(0.45, 0.72, 0.66, 0.5));
    expect(o.verdict).toBe('supported');
    expect(o.kept.map((x) => x.score)).toEqual([0.72, 0.66]);
    expect(o.rejected.map((x) => x.score)).toEqual([0.5, 0.45]);
  });
  it('treats an empty result as no support and honours a changed policy', () => {
    expect(applyRelevancePolicy([]).verdict).toBe('none');
    expect(applyRelevancePolicy(p(0.532), { minTopScore: 0.5, band: 0.1 }).verdict).toBe('supported');
    expect(DEFAULT_RELEVANCE.minTopScore).toBeGreaterThan(0.532);
    expect(DEFAULT_RELEVANCE.minTopScore).toBeLessThan(0.617);
  });
});

describe('request validation', () => {
  const base = { profileId: ID, place: { kind: 'project', projectId: ID2 }, mode: 'ask', question: ' Who? ', useSources: true, attachment: { kind: 'none' } };
  it('accepts a plain question and trims it', () => {
    expect(validateChatSend(base).question).toBe('Who?');
  });
  it('requires a selection for explain and rewrite, a question for ask, and refuses rewrite in the reader', () => {
    expect(() => validateChatSend({ ...base, mode: 'explain' })).toThrow(/Select/);
    expect(() => validateChatSend({ ...base, question: '  ' })).toThrow(/question/);
    expect(() => validateChatSend({ ...base, place: { kind: 'book', itemId: ID2 }, mode: 'rewrite', attachment: { kind: 'bookSelection', itemId: ID2, text: 'x' } })).toThrow(/never for imported books/);
  });
  it('bounds the selection and rejects a mismatched place', () => {
    expect(() => validateChatSend({ ...base, mode: 'explain', attachment: { kind: 'manuscriptRange', projectId: ID2, documentId: DOC, documentRevision: 1, blockId: 'b1', start: 0, end: 3, text: 'x'.repeat(9000) } })).toThrow(/at most/);
    expect(() => validateChatSend({ ...base, mode: 'explain', attachment: { kind: 'bookSelection', itemId: ID2, text: 'x' } })).toThrow(/reader/);
  });
});

describe('safe rendering of model output', () => {
  const flat = (b: SafeBlock[]): string => JSON.stringify(b);
  it('keeps raw HTML as literal text: there is no element, attribute or script in the result', () => {
    const b = toSafeBlocks('<script>alert(1)</script> <img src=x onerror=alert(1)> **bold**');
    expect(b).toHaveLength(1);
    const inline = (b[0] as { inline: { t: string; text?: string }[] }).inline;
    expect(inline.map((i) => i.t)).toEqual(['text', 'b']);
    expect(inline[0]!.text).toContain('<script>');
  });
  it('shows a markdown image as an inert note and never as an image', () => {
    const b = toSafeBlocks('![beacon](https://evil.example/track.png?d=secret)');
    expect(flat(b)).toContain('"t":"image"');
    expect(flat(b)).not.toContain('"t":"link"');
  });
  it('turns links into inert link records (text and address, nothing to click)', () => {
    const b = toSafeBlocks('see [docs](javascript:void0) and [home](https://example.com)');
    const inline = (b[0] as { inline: { t: string; url?: string }[] }).inline.filter((i) => i.t === 'link');
    expect(inline.map((i) => i.url)).toEqual(['javascript:void0', 'https://example.com']);
  });
  it('turns [n] into a citation only for numbers that exist', () => {
    const b = toSafeBlocks('Fact [1] and [7].', new Set([1]));
    const kinds = (b[0] as { inline: { t: string; n?: number }[] }).inline;
    expect(kinds.filter((i) => i.t === 'cite').map((i) => i.n)).toEqual([1]);
  });
  it('parses lists, headings and fenced code', () => {
    const b = toSafeBlocks('# Title\n\n- a\n- b\n\n1. one\n\n```\n<b>x</b>\n```');
    expect(b.map((x) => x.t)).toEqual(['h', 'ul', 'ol', 'code']);
    expect((b[3] as { text: string }).text).toBe('<b>x</b>');
  });
});

describe('word diff', () => {
  it('marks removed and added words and reproduces both texts', () => {
    const d = wordDiff('The quick brown fox', 'The slow brown dog');
    expect(d.filter((x) => x.op !== 'add').map((x) => x.text).join('')).toBe('The quick brown fox');
    expect(d.filter((x) => x.op !== 'del').map((x) => x.text).join('')).toBe('The slow brown dog');
    expect(d.some((x) => x.op === 'del' && x.text.includes('quick'))).toBe(true);
    expect(d.some((x) => x.op === 'add' && x.text.includes('slow'))).toBe(true);
  });
});

describe('replacing text inside a block', () => {
  const doc = (): EditorDoc => ({
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { id: 'p1' }, content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'brave', marks: [{ type: 'bold' }] }, { type: 'text', text: ' new world.' }] },
      { type: 'paragraph', attrs: { id: 'p2' }, content: [{ type: 'text', text: 'Other.' }] }
    ]
  });
  it('replaces a range across formatting, keeps the marks of the first replaced character, and leaves other blocks alone', () => {
    const d = doc();
    const out = replaceInBlock(d, 'p1', 6, 15, 'brave new', 'bold');
    expect(findTextBlock(out, 'p1')!.text).toBe('Hello bold world.');
    expect(JSON.stringify(out.content[0]!.content)).toContain('"marks":[{"type":"bold"}]');
    expect(findTextBlock(out, 'p2')!.text).toBe('Other.');
    expect(findTextBlock(d, 'p1')!.text).toBe('Hello brave new world.'); // the input is not modified
  });
  it('refuses when the text at the range is not what the suggestion was made for (stale), or the block is gone', () => {
    const d = doc();
    expect(() => replaceInBlock(d, 'p1', 6, 15, 'brave NEW', 'x')).toThrow(/changed after/);
    expect(() => replaceInBlock(d, 'nope', 0, 1, 'H', 'x')).toThrow(/no longer exists/);
  });
  it('turns newlines in the replacement into hard breaks', () => {
    const out = replaceInBlock(doc(), 'p2', 0, 5, 'Other', 'A\nB');
    expect(out.content[1]!.content!.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text', 'text']);
  });
});
