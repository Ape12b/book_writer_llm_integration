import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AppError, blockText, flatTextBlocks, isEditorDoc, resolveDocxLocator,
  type DocxDocument, type DocxLocator, type DocxTextBlock
} from '@nocturne/domain';
import { buildObservatoryDocx, OBSERVATORY } from '../../../../tests/fixtures/docx/build-docx-fixtures.mjs';
import { buildZip } from '../fixtures';
import { convertDocx } from './convert';
import { docxToManuscript } from './to-manuscript';

const dir = mkdtempSync(join(tmpdir(), 'nocturne-docx-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const put = (bytes: Buffer): string => { const p = join(dir, `f${++n}.docx`); writeFileSync(p, bytes); return p; };
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/docx/observatory-notes.docx');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const MIN = (body: string, extra: { name: string; data: string | Buffer }[] = []): Buffer => buildZip([
  { name: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
  { name: 'word/document.xml', data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>` },
  ...extra
]);

describe('committed fixture', () => {
  it('is exactly what the fixture script builds', () => {
    expect(sha(readFileSync(FIXTURE))).toBe(sha(buildObservatoryDocx()));
  });
});

describe('DOCX reading conversion (L06)', () => {
  it('keeps headings, emphasis, lists, tables and images in document order', async () => {
    const c = await convertDocx(FIXTURE);
    expect(c.title).toBe('Notes from the Observatory');
    expect(c.author).toBe('Ines Marrow');
    expect(c.language).toBe('en-GB');
    expect(c.toc.map((t) => [t.level, t.title])).toEqual(OBSERVATORY.headings);
    const kinds = c.blocks.map((b) => (b.type === 'listItem' ? `li${b.level}${b.ordered ? 'o' : 'b'}` : b.type === 'heading' ? `h${b.level}` : b.type));
    expect(kinds.slice(0, 16)).toEqual(['paragraph', 'h1', 'paragraph', 'paragraph', 'h2', 'li0b', 'li1b', 'li0b', 'li0o', 'li0o', 'li0o', 'table', 'paragraph', 'image', 'h1', 'paragraph']);
    // The first paragraph is the Title style: shown bold, not a heading.
    expect(c.blocks[0]).toMatchObject({ type: 'paragraph' });
    const para = c.blocks[2] as DocxTextBlock;
    expect(para.runs.filter((r) => r.bold).map((r) => r.text)).toEqual(['already warm']);
    expect(para.runs.filter((r) => r.italic).map((r) => r.text)).toEqual(['everything']);
    expect(para.runs.find((r) => r.href)).toMatchObject({ text: 'almanac', href: 'https://example.org/almanac' });
    const table = c.blocks.find((b) => b.type === 'table');
    expect(table && table.type === 'table' && table.rows.map((r) => r.cells.map((cell) => cell.blocks.map((x) => (x.type === 'paragraph' ? blockText(x) : '')).join('')))).toEqual([['Star', 'Magnitude'], ['Vega', '0.03']]);
    expect(table && table.type === 'table' && table.rows[0]!.cells[0]!.header).toBe(true);
    const imgs = c.blocks.filter((b) => b.type === 'image');
    const good = imgs.filter((b) => b.type === 'image' && b.dataUri);
    expect(good.map((b) => b.type === 'image' && [b.alt, b.mediaType])).toEqual([['Star chart', 'image/png'], ['Evening sky', 'image/png']]);
    const first = good[0]!;
    if (first.type !== 'image' || !first.dataUri) throw new Error('image expected');
    expect(Buffer.from(first.dataUri.split(',')[1]!, 'base64').equals(OBSERVATORY.png)).toBe(true);
    // Order: the picture comes right after the sentence it followed.
    const idx = c.blocks.findIndex((b) => b.type === 'image');
    expect(blockText(c.blocks[idx - 1] as DocxTextBlock)).toBe('The chart is below.');
  });

  it('uses the right text for tracked changes and lists the unsupported objects in a report', async () => {
    const c = await convertDocx(FIXTURE);
    const text = flatTextBlocks(c.blocks).map((f) => blockText(f.block)).join('\n');
    expect(text).toContain('Added words stay.');
    expect(text).not.toContain('Removed words go');
    expect(text).not.toContain('Boxed text');
    expect(text).not.toContain('Check this line'); // the comment body is not in the text
    const byCode = Object.fromEntries(c.report.notices.map((x) => [x.code, x]));
    expect(byCode.not_print_layout!.message).toMatch(/not its exact print layout/);
    expect(byCode.comments).toMatchObject({ severity: 'warning', count: 1 });
    expect(byCode.track_changes).toMatchObject({ severity: 'warning', count: 2 });
    expect(byCode.footnotes).toMatchObject({ count: 1 });
    expect(byCode.headers_footers).toMatchObject({ count: 1 });
    expect(byCode.text_boxes).toMatchObject({ count: 1 });
    expect(byCode.unsupported_objects).toMatchObject({ count: 1 }); // the chart
    expect(byCode.equations).toMatchObject({ count: 1 });
    expect(byCode.images_unsupported).toMatchObject({ count: 1 }); // the EMF
    expect(byCode.images_external).toMatchObject({ count: 1 });
    expect(byCode.links_removed).toMatchObject({ count: 1 }); // javascript:
    expect(byCode.columns_sections).toMatchObject({ count: 1 });
    expect(byCode.images_floating).toMatchObject({ count: 1 });
    // Unshowable pictures stay in the flow as a visible placeholder with the reason.
    const placeholders = c.blocks.filter((b) => b.type === 'image' && b.dataUri === null);
    expect(placeholders).toHaveLength(2);
    expect(placeholders.every((b) => b.type === 'image' && (b.problem ?? '').length > 10)).toBe(true);
    expect(c.report.counts).toMatchObject({ headings: 3, listItems: 6, tables: 1, images: 4 });
  });

  it('drops a script: link but keeps its text, and never keeps a non-http target', async () => {
    const c = await convertDocx(FIXTURE);
    const bad = flatTextBlocks(c.blocks).find((f) => blockText(f.block).startsWith('One bad link'))!.block;
    expect(bad.runs.some((r) => r.href)).toBe(false);
    expect(blockText(bad)).toContain('click me');
    const all = JSON.stringify(c.blocks);
    expect(all).not.toContain('javascript:');
    expect(all).not.toContain('example.invalid');
  });

  it('gives stable, unique block ids: the same file twice gives the same ids', async () => {
    const a = await convertDocx(FIXTURE);
    const b = await convertDocx(FIXTURE);
    const ids = (x: typeof a): string[] => {
      const out: string[] = [];
      const walk = (l: typeof a.blocks): void => { for (const k of l) { out.push(k.id); if (k.type === 'table') k.rows.forEach((r) => r.cells.forEach((cell) => walk(cell.blocks))); } };
      walk(x.blocks);
      return out;
    };
    expect(ids(a)).toEqual(ids(b));
    expect(new Set(ids(a)).size).toBe(ids(a).length);
    expect(ids(a).every((id) => /^[A-Za-z0-9_.-]{1,100}$/.test(id))).toBe(true);
  });

  it('does not change the original file', async () => {
    const before = sha(readFileSync(FIXTURE));
    await convertDocx(FIXTURE);
    expect(sha(readFileSync(FIXTURE))).toBe(before);
  });

  it('resolves a stored locator by id, then by words, and otherwise says why it is stale', async () => {
    const c = await convertDocx(FIXTURE);
    const flat = flatTextBlocks(c.blocks);
    const target = flat.find((f) => blockText(f.block).startsWith('The telescope'))!;
    const doc = { sourceId: 'S', sourceRevision: 1, blocks: c.blocks } as unknown as DocxDocument;
    const loc: DocxLocator = { v: 1, kind: 'docx', sourceId: 'S', sourceRevision: 1, blockId: target.block.id, blockIndex: target.index, offset: 4, progression: 0.1, quote: blockText(target.block).slice(0, 30) };
    expect(resolveDocxLocator(loc, doc)).toMatchObject({ status: 'ok', blockId: target.block.id, offset: 4 });
    const renamed = resolveDocxLocator({ ...loc, blockId: 'gone' }, { ...doc, sourceRevision: 2 });
    expect(renamed).toMatchObject({ status: 'moved', blockId: target.block.id });
    const lost = resolveDocxLocator({ ...loc, blockId: 'gone', quote: 'words that exist nowhere' }, doc);
    expect(lost.status).toBe('stale');
    expect(lost.reason).toMatch(/no longer/);
    expect(resolveDocxLocator({ ...loc, sourceId: 'OTHER' }, doc).status).toBe('stale');
  });
});

describe('hostile and damaged files', () => {
  it('does not expand entities and keeps unknown references as written', async () => {
    const xml = '<!DOCTYPE d [<!ENTITY a "AAAA"><!ENTITY b "&a;&a;&a;&a;">]><w:p><w:r><w:t>x &b; &amp; &#65;</w:t></w:r></w:p>';
    const c = await convertDocx(put(MIN(xml)));
    expect(blockText(c.blocks[0] as DocxTextBlock)).toBe('x &b; & A');
  });

  it('a picture path that climbs out of the archive is reported as missing, never read', async () => {
    const body = '<w:p><w:r><w:drawing><wp:inline xmlns:wp="x" xmlns:a="a"><a:blip r:embed="rId9"/></wp:inline></w:drawing></w:r></w:p>';
    const rels = '<Relationships><Relationship Id="rId9" Type="x/image" Target="../../../secret.png"/></Relationships>';
    const c = await convertDocx(put(MIN(body, [{ name: 'word/_rels/document.xml.rels', data: rels }])));
    expect(c.blocks[0]).toMatchObject({ type: 'image', dataUri: null });
  });

  it('refuses a picture whose bytes are not an image', async () => {
    const body = '<w:p><w:r><w:drawing><a:blip xmlns:a="a" r:embed="rId9"/></w:drawing></w:r></w:p>';
    const rels = '<Relationships><Relationship Id="rId9" Type="x/image" Target="media/a.png"/></Relationships>';
    const c = await convertDocx(put(MIN(body, [{ name: 'word/_rels/document.xml.rels', data: rels }, { name: 'word/media/a.png', data: '<svg onload="alert(1)"/>' }])));
    expect(c.blocks[0]).toMatchObject({ type: 'image', dataUri: null });
    expect(c.report.notices.some((x) => x.code === 'images_unsupported')).toBe(true);
  });

  it('can be cancelled', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(convertDocx(FIXTURE, { signal: ctl.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('reports a damaged file with a parse error and a file without text as such', async () => {
    await expect(convertDocx(put(Buffer.from('this is not a zip file at all')))).rejects.toBeInstanceOf(AppError);
    await expect(convertDocx(put(buildZip([{ name: 'readme.txt', data: 'hi' }])))).rejects.toMatchObject({ code: 'PARSE' });
  });

  it('keeps every paragraph of a document below the block limit and does not report truncation', async () => {
    const body = Array.from({ length: 30 }, (_, i) => `<w:p><w:r><w:t>Paragraph ${i}</w:t></w:r></w:p>`).join('');
    const c = await convertDocx(put(MIN(body)));
    expect(c.blocks).toHaveLength(30);
    expect(c.report.notices.some((x) => x.code === 'document_truncated')).toBe(false);
  });
});

describe('creating an editable project (L11)', () => {
  it('splits at the top heading level and maps what the editor can hold', async () => {
    const c = await convertDocx(FIXTURE);
    const plan = docxToManuscript(c, 'fallback');
    expect(plan.title).toBe('Notes from the Observatory');
    expect(plan.chapters.map((x) => x.title)).toEqual(['Beginning', 'Chapter One: The Long Night', 'Chapter Two: Morning']);
    for (const ch of plan.chapters) expect(isEditorDoc(ch.doc)).toBe(true);
    const one = plan.chapters[1]!.doc.content;
    expect(one[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
    expect(one.find((x) => x.type === 'heading' && x.attrs?.level === 2)?.content?.[0]?.text).toBe('Instruments');
    const bullets = one.find((x) => x.type === 'bulletList')!;
    expect(bullets.content).toHaveLength(2); // sextant (with nested lens cap) and star chart
    expect(bullets.content![0]!.content!.some((x) => x.type === 'bulletList')).toBe(true);
    expect(one.find((x) => x.type === 'orderedList')!.content).toHaveLength(3);
    const bold = one.find((x) => x.type === 'paragraph' && x.content?.some((t) => t.marks?.some((m) => m.type === 'bold')));
    expect(bold).toBeTruthy();
    const codes = plan.notices.map((x) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['editable_tables', 'editable_images', 'editable_formatting', 'editable_split']));
    expect(JSON.stringify(plan.chapters)).toContain('Star | Magnitude');
  });

  it('puts a document without headings into one chapter named after the document', () => {
    const plan = docxToManuscript({ title: '', author: '', blocks: [{ id: 'p-1', type: 'paragraph', level: 0, runs: [{ text: 'Hello' }] }] }, 'My file');
    expect(plan.chapters.map((x) => x.title)).toEqual(['My file']);
    expect(plan.notices.some((x) => x.message.includes('no headings'))).toBe(true);
  });
});
