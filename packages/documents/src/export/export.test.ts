import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { blockText, flatTextBlocks, type DocxTextBlock, type EditorDoc, type EditorNode, type ExportManuscript } from '@nocturne/domain';
import { makePng } from '../../../../tests/fixtures/docx/build-docx-fixtures.mjs';
import { convertDocx } from '../docx/convert';
import { tokenize } from '../epub/markup';
import { EpubService } from '../epub/service';
import { ZipArchive } from '../zip';
import { writeDocx } from './docx-writer';
import { writeEpub } from './epub-writer';
import { ExportService } from './service';

const dir = mkdtempSync(join(tmpdir(), 'nocturne-export-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const tmp = (ext: string): string => join(dir, `x${++n}.${ext}`);

const PNG = makePng(30, 20, [20, 90, 160]);
const id = (): { id: string } => ({ id: randomUUID() });
const t = (text: string, ...marks: string[]): EditorNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const p = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: id(), content: c });
const h = (level: number, text: string): EditorNode => ({ type: 'heading', attrs: { ...id(), level }, content: [t(text)] });
const li = (...c: EditorNode[]): EditorNode => ({ type: 'listItem', attrs: id(), content: c });
const doc = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });

const MANUSCRIPT: ExportManuscript = {
  projectId: '11111111-2222-4333-8444-555555555555',
  title: 'The Lantern Gate',
  author: 'Mira Vale',
  modifiedAt: '2026-11-22T10:00:00.123Z',
  chapters: [
    {
      id: 'c1', title: 'The Lantern Gate',
      doc: doc(
        h(1, 'The Lantern Gate'),
        p(t('The gate was '), t('bold', 'bold'), t(' and '), t('slanted', 'italic'), t('.')),
        { type: 'bulletList', attrs: id(), content: [li(p(t('Brass key')), { type: 'bulletList', attrs: id(), content: [li(p(t('Spare key')))] }), li(p(t('Candle')))] },
        { type: 'orderedList', attrs: id(), content: [li(p(t('First step'))), li(p(t('Second step')))] },
        { type: 'blockquote', attrs: id(), content: [p(t('Light the way.'))] },
        { type: 'image', attrs: { src: `data:image/png;base64,${PNG.toString('base64')}`, alt: 'A gate sketch' } },
        p(t('After the picture.')),
        h(2, 'A deeper heading')
      ),
      scenes: [{ id: 's1', title: 'Dusk', doc: doc(p(t('Dusk fell.')), h(1, 'Inside the scene')) }]
    },
    { id: 'c2', title: 'Empty Chapter', doc: doc({ type: 'paragraph', attrs: id() }), scenes: [] },
    {
      id: 'c3', title: 'Final & <Chapter>',
      doc: doc(p(t('Ampersand & angle <b> stay text.')), { type: 'codeBlock', attrs: id(), content: [t('let x = 1;')] }, p({ type: 'text', text: 'marked', marks: [{ type: 'highlight' }] })),
      scenes: []
    }
  ]
};
// What a correct file must show, in order (levels are chapter 1, scene 2, body headings moved below them).
const EXPECTED_HEADINGS: [number, string][] = [[1, 'The Lantern Gate'], [3, 'A deeper heading'], [2, 'Dusk'], [3, 'Inside the scene'], [1, 'Empty Chapter'], [1, 'Final & <Chapter>']];

/** Every start tag has a matching end tag in order (a well-formedness check without a full XML parser). */
function assertBalanced(xml: string, label: string): void {
  const stack: string[] = [];
  for (const tok of tokenize(xml, new Set())) {
    if (tok.type === 'start' && !tok.selfClosing) stack.push(tok.name);
    else if (tok.type === 'end') {
      const top = stack.pop();
      if (top !== tok.name) throw new Error(`${label}: expected </${top}> but found </${tok.name}>`);
    }
  }
  if (stack.length) throw new Error(`${label}: unclosed <${stack.at(-1)}>`);
}
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

describe('DOCX export (W07, L12), reopened independently', () => {
  it('writes a package whose every part reads back with correct checksums and balanced XML', async () => {
    const { bytes } = await writeDocx(MANUSCRIPT);
    const path = tmp('docx');
    writeFileSync(path, bytes);
    const zip = ZipArchive.open(path);
    try {
      expect(zip.entries.map((e) => e.path)).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/media/image1.png']));
      for (const e of zip.entries) {
        const data = zip.read(e.path); // size and CRC are verified here
        if (e.path.endsWith('.xml') || e.path.endsWith('.rels')) assertBalanced(data.toString('utf8'), e.path);
      }
      expect(zip.read('word/media/image1.png').equals(PNG)).toBe(true);
      // Raw check that does not use the importer: headings by their Word style, in document order.
      const xml = zip.readText('word/document.xml');
      const heads = [...xml.matchAll(/<w:p><w:pPr><w:pStyle w:val="Heading(\d)"\/><\/w:pPr>(.*?)<\/w:p>/g)]
        .map((m) => [Number(m[1]), [...m[2]!.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((x) => x[1]).join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')] as [number, string]);
      expect(heads).toEqual(EXPECTED_HEADINGS);
      const order = (s: string): number => xml.indexOf(s);
      expect(order('After the picture.')).toBeGreaterThan(order('<w:drawing>'));
      expect(order('<w:drawing>')).toBeGreaterThan(order('Light the way.'));
      expect(order('Dusk fell.')).toBeGreaterThan(order('A deeper heading'));
      expect(zip.readText('docProps/core.xml')).toContain('<dc:title>The Lantern Gate</dc:title>');
    } finally {
      zip.close();
    }
  });

  it('reopens through the DOCX importer with the same headings, text, list structure and picture, in order', async () => {
    const path = tmp('docx');
    writeFileSync(path, (await writeDocx(MANUSCRIPT)).bytes);
    const c = await convertDocx(path);
    expect(c.title).toBe('The Lantern Gate');
    expect(c.author).toBe('Mira Vale');
    expect(c.toc.map((x) => [x.level, x.title])).toEqual(EXPECTED_HEADINGS);
    const flat = flatTextBlocks(c.blocks).map((f) => f.block);
    const find = (s: string): DocxTextBlock => flat.find((b) => blockText(b).includes(s))!;
    const lead = find('The gate was');
    expect(lead.runs.filter((r) => r.bold).map((r) => r.text)).toEqual(['bold']);
    expect(lead.runs.filter((r) => r.italic).map((r) => r.text)).toEqual(['slanted']);
    expect([find('Brass key'), find('Spare key'), find('Candle')].map((b) => [b.type, b.level, b.ordered])).toEqual([['listItem', 0, false], ['listItem', 1, false], ['listItem', 0, false]]);
    expect([find('First step'), find('Second step')].map((b) => b.ordered)).toEqual([true, true]);
    const img = c.blocks.find((b) => b.type === 'image');
    expect(img).toMatchObject({ type: 'image', alt: 'A gate sketch', mediaType: 'image/png' });
    if (img?.type !== 'image' || !img.dataUri) throw new Error('picture expected');
    expect(Buffer.from(img.dataUri.split(',')[1]!, 'base64').equals(PNG)).toBe(true);
    // Reading order: quote, then picture, then the text after it.
    const seq = c.blocks.map((b) => (b.type === 'image' ? 'IMG' : blockText(b as DocxTextBlock)));
    expect(seq.indexOf('Light the way.')).toBeLessThan(seq.indexOf('IMG'));
    expect(seq.indexOf('IMG')).toBeLessThan(seq.indexOf('After the picture.'));
    expect(find('Ampersand').runs.map((r) => r.text).join('')).toBe('Ampersand & angle <b> stay text.');
    expect(c.report.notices.map((x) => x.code)).not.toContain('unsupported_objects');
  });

  it('reports what it could not write, and keeps the words', async () => {
    const { model } = await writeDocx(MANUSCRIPT);
    const msgs = model.notices.map((x) => x.message).join('\n');
    expect(msgs).toMatch(/“codeBlock” element/);
    expect(msgs).toMatch(/“highlight” formatting/);
    expect(msgs).toMatch(/1 chapter has no text yet/);
    expect(msgs).toMatch(/Scene notes, lore entries and brainstorming notes are not part of the manuscript/);
    expect(model.counts).toMatchObject({ chapters: 3, scenes: 1, images: 1 });
    const f = tmp('docx');
    writeFileSync(f, (await writeDocx(MANUSCRIPT)).bytes);
    const c = await convertDocx(f);
    expect(flatTextBlocks(c.blocks).some((f) => blockText(f.block) === 'let x = 1;')).toBe(true);
  });
});

describe('EPUB export (W07, L12), reopened through the existing EPUB adapter', () => {
  async function build(): Promise<{ path: string; svc: EpubService; ref: { itemId: string; sourceId: string; sourceRevision: number; title: string; author: string } }> {
    const { bytes } = await writeEpub(MANUSCRIPT);
    const path = tmp('epub');
    writeFileSync(path, bytes);
    return { path, svc: new EpubService(), ref: { itemId: 'i', sourceId: randomUUID(), sourceRevision: 1, title: '', author: '' } };
  }

  it('has a stored mimetype entry first, intact parts and balanced XML', async () => {
    const { path } = await build();
    const zip = ZipArchive.open(path);
    try {
      expect(zip.entries[0]).toMatchObject({ path: 'mimetype', method: 0 });
      expect(zip.readText('mimetype')).toBe('application/epub+zip');
      for (const e of zip.entries) {
        const data = zip.read(e.path);
        if (/\.(xhtml|opf|ncx)$/.test(e.path)) assertBalanced(data.toString('utf8'), e.path);
      }
      expect(zip.read('OEBPS/images/image1.png').equals(PNG)).toBe(true);
      expect(zip.readText('OEBPS/content.opf')).toContain('<meta property="dcterms:modified">2026-11-22T10:00:00Z</meta>');
    } finally {
      zip.close();
    }
  });

  it('opens with the book title, author, reading order and contents with chapters and scenes', async () => {
    const { path, svc, ref } = await build();
    const info = svc.openBook(path, ref);
    expect(info).toMatchObject({ title: 'The Lantern Gate', author: 'Mira Vale', language: 'en', layout: 'reflowable', tocSource: 'nav' });
    expect(info.spine).toHaveLength(4); // title page + 3 chapters
    expect(info.spine.every((s) => s.problem === null)).toBe(true);
    expect(info.toc.map((e) => [e.level, e.title])).toEqual([[0, 'The Lantern Gate'], [1, 'Dusk'], [0, 'Empty Chapter'], [0, 'Final & <Chapter>']]);
    expect(info.toc.filter((e) => e.spineIndex === null)).toEqual([]);
  });

  it('renders each chapter with its headings, text and picture in order', async () => {
    const { path, svc, ref } = await build();
    const ch1 = svc.chapter(path, ref, 1);
    const heads = [...ch1.html.matchAll(/<h([1-6])[^>]*>(.*?)<\/h\1>/g)].map((m) => [Number(m[1]), m[2]!.replace(/<[^>]+>/g, '')]);
    expect(heads).toEqual([[1, 'The Lantern Gate'], [3, 'A deeper heading'], [2, 'Dusk'], [3, 'Inside the scene']]);
    const html = ch1.html.replace(/ data-nb="\d+"/g, '');
    expect(html.indexOf('Light the way.')).toBeLessThan(html.indexOf('<img'));
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('After the picture.'));
    expect(html).toMatch(/<strong>bold<\/strong>/);
    expect(html).toMatch(/<em>slanted<\/em>/);
    expect(html).toMatch(/<ol>[\s\S]*First step[\s\S]*Second step[\s\S]*<\/ol>/);
    expect(html).toMatch(/<ul>[\s\S]*Brass key[\s\S]*<ul>[\s\S]*Spare key[\s\S]*<\/ul>[\s\S]*Candle/);
    const src = /<img[^>]*src="data:image\/png;base64,([^"]+)"/.exec(html);
    expect(src && Buffer.from(src[1]!, 'base64').equals(PNG)).toBe(true);
    expect(ch1.stats).toMatchObject({ missingImages: 0, blockedRemote: 0 });
    const last = svc.chapter(path, ref, 3);
    expect(last.html).toContain('Ampersand &amp; angle &lt;b&gt; stay text.');
    expect(last.html).toContain('let x = 1;');
  });
});

// A project with acts (NF-08, one manuscript-level order): Prologue, Act One (two chapters, the first with a scene), Interlude (with a scene),
// Act Two (one chapter) and Epilogue, plus one empty act.
const PROLOGUE = { id: 'loose', title: 'Prologue', doc: doc(p(t('Before any act.'))), scenes: [] };
const INTERLUDE = { id: 'loose2', title: 'Interlude', doc: doc(p(t('Between the acts.'))), scenes: [{ id: 'is1', title: 'Tide', doc: doc(p(t('Tide text.'))) }] };
const EPILOGUE = { id: 'loose3', title: 'Epilogue', doc: doc(p(t('After everything.'))), scenes: [] };
const ACT_ONE = {
  id: 'act1', title: 'Act One',
  chapters: [
    { id: 'k1', title: 'The Gate', doc: doc(p(t('Gate text.')), h(1, 'Inside heading')), scenes: [{ id: 'ks1', title: 'Dusk', doc: doc(p(t('Dusk text.'))) }] },
    { id: 'k2', title: 'The Road', doc: doc(p(t('Road text.'))), scenes: [] }
  ]
};
const ACT_TWO = { id: 'act2', title: 'Act Two & <More>', chapters: [{ id: 'k3', title: 'The End', doc: doc(p(t('End text.'))), scenes: [] }] };
const WITH_ACTS: ExportManuscript = {
  ...MANUSCRIPT,
  chapters: [PROLOGUE, INTERLUDE, EPILOGUE],
  acts: [ACT_ONE, ACT_TWO],
  top: [
    { type: 'chapter', chapter: PROLOGUE }, { type: 'act', act: ACT_ONE }, { type: 'chapter', chapter: INTERLUDE },
    { type: 'act', act: ACT_TWO }, { type: 'chapter', chapter: EPILOGUE }
  ],
  emptyActs: 1
};
// Acts and chapters in no act are heading 1 (so an interlude is never nested under the previous act); chapters inside an act are 2 and
// their scenes 3; scenes of a chapter in no act are 2. Headings inside the text move down below the title they sit under.
const ACT_HEADINGS: [number, string][] = [
  [1, 'Prologue'], [1, 'Act One'], [2, 'The Gate'], [3, 'Inside heading'], [3, 'Dusk'], [2, 'The Road'], [1, 'Interlude'], [2, 'Tide'],
  [1, 'Act Two & <More>'], [2, 'The End'], [1, 'Epilogue']
];

describe('export with acts (NF-08), reopened independently', () => {
  it('DOCX: act titles are heading 1 above chapter headings, in manuscript order, and the report counts them', async () => {
    const built = await writeDocx(WITH_ACTS);
    const path = tmp('docx');
    writeFileSync(path, built.bytes);
    const zip = ZipArchive.open(path);
    try {
      for (const e of zip.entries) {
        const data = zip.read(e.path);
        if (e.path.endsWith('.xml') || e.path.endsWith('.rels')) assertBalanced(data.toString('utf8'), e.path);
      }
      const xml = zip.readText('word/document.xml');
      const heads = [...xml.matchAll(/<w:p><w:pPr><w:pStyle w:val="Heading(\d)"\/>(?:<w:pageBreakBefore\/>)?<\/w:pPr>(.*?)<\/w:p>/g)]
        .map((m) => [Number(m[1]), [...m[2]!.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((x) => x[1]).join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')] as [number, string]);
      expect(heads).toEqual(ACT_HEADINGS);
      // Chapters inside an act still start a new page (heading 1 does that by style; those chapters are heading 2).
      expect(xml.match(/<w:pStyle w:val="Heading2"\/><w:pageBreakBefore\/>/g)).toHaveLength(3);
      const order = (s: string): number => xml.indexOf(s);
      const reading = ['Before any act.', 'Gate text.', 'Dusk text.', 'Road text.', 'Between the acts.', 'Tide text.', 'End text.', 'After everything.'].map(order);
      expect(reading.every((x, i) => x >= 0 && (i === 0 || x > reading[i - 1]!))).toBe(true);
    } finally { zip.close(); }
    const c = await convertDocx(path);
    expect(c.toc.map((x) => [x.level, x.title])).toEqual(ACT_HEADINGS);
    expect(built.model.counts).toMatchObject({ acts: 2, chapters: 6, scenes: 2 });
    const msgs = built.model.notices.map((x) => x.message).join('\n');
    expect(msgs).toMatch(/2 acts are written as heading 1, chapter titles inside an act as heading 2 and their scene titles as heading 3/);
    expect(msgs).toMatch(/3 chapters are in no act and stay in place between the acts, written as heading 1/);
    expect(msgs).toMatch(/1 act holds no chapters and was left out/);
    expect(msgs).not.toMatch(/Chapter titles are written as heading 1 and scene titles as heading 2/);
  });

  it('EPUB: act files, chapters nested inside their act in the contents, reading order intact, report counts acts', async () => {
    const { bytes, model } = await writeEpub(WITH_ACTS);
    const path = tmp('epub');
    writeFileSync(path, bytes);
    const zip = ZipArchive.open(path);
    try {
      for (const e of zip.entries) {
        const data = zip.read(e.path);
        if (/\.(xhtml|opf|ncx)$/.test(e.path)) assertBalanced(data.toString('utf8'), e.path);
      }
      const nav = zip.readText('OEBPS/nav.xhtml');
      // Raw nesting check that does not use the reader: the acts hold their chapters; Prologue, Interlude and Epilogue are top-level entries
      // between them, so the Interlude is a sibling of the acts and never nested under Act One.
      expect(nav).toMatch(/<ol>\s*<li><a href="chapter-1\.xhtml#chapter-\d+">Prologue<\/a><\/li>/);
      expect(nav).toMatch(/<li><a href="act-1\.xhtml#act-\d+">Act One<\/a><ol><li><a href="chapter-2\.xhtml#chapter-\d+">The Gate<\/a><ol><li><a href="chapter-2\.xhtml#scene-\d+">Dusk<\/a><\/li><\/ol><\/li><li><a href="chapter-3\.xhtml#chapter-\d+">The Road<\/a><\/li><\/ol><\/li>\s*<li><a href="chapter-4\.xhtml#chapter-\d+">Interlude<\/a><ol><li><a href="chapter-4\.xhtml#scene-\d+">Tide<\/a><\/li><\/ol><\/li>\s*<li><a href="act-2\.xhtml#act-\d+">Act Two &amp; &lt;More&gt;<\/a><ol><li><a href="chapter-5\.xhtml#chapter-\d+">The End<\/a><\/li><\/ol><\/li>\s*<li><a href="chapter-6\.xhtml#chapter-\d+">Epilogue<\/a><\/li>\s*<\/ol>/);
      expect(zip.readText('OEBPS/toc.ncx')).toContain('<meta name="dtb:depth" content="3"/>');
      const opf = zip.readText('OEBPS/content.opf');
      expect(opf.match(/<itemref idref="c\d+"\/>/g)).toHaveLength(8); // Prologue, Act One, Gate, Road, Interlude, Act Two, End, Epilogue (the title page has its own itemref)
    } finally { zip.close(); }
    const svc = new EpubService();
    const ref = { itemId: 'i', sourceId: randomUUID(), sourceRevision: 1, title: '', author: '' };
    const info = svc.openBook(path, ref);
    expect(info.tocSource).toBe('nav');
    expect(info.spine.every((s) => s.problem === null)).toBe(true);
    expect(info.toc.map((e) => [e.level, e.title])).toEqual([
      [0, 'Prologue'], [0, 'Act One'], [1, 'The Gate'], [2, 'Dusk'], [1, 'The Road'], [0, 'Interlude'], [1, 'Tide'], [0, 'Act Two & <More>'], [1, 'The End'], [0, 'Epilogue']
    ]);
    expect(info.toc.filter((e) => e.spineIndex === null)).toEqual([]);
    const text = info.spine.map((_, i) => (i === 0 ? '' : svc.chapter(path, ref, i).html.replace(/<[^>]+>/g, ' '))).join('|');
    const at = (s: string): number => text.indexOf(s);
    expect([at('Before any act.'), at('Act One'), at('Gate text.'), at('Dusk text.'), at('Road text.'), at('Between the acts.'), at('Tide text.'), at('Act Two'), at('End text.'), at('After everything.')]
      .every((x, i, a) => x >= 0 && (i === 0 || x > a[i - 1]!))).toBe(true);
    expect(model.counts).toMatchObject({ acts: 2, chapters: 6, scenes: 2 });
  });

  it('a manuscript without acts is written exactly as before (no act wording, same levels and counts)', async () => {
    for (const none of [MANUSCRIPT, { ...MANUSCRIPT, acts: [], emptyActs: 0 }]) {
      const { model } = await writeDocx(none);
      expect(model.counts).toMatchObject({ acts: 0, chapters: 3, scenes: 1, images: 1 });
      expect(model.outline.map((o) => [o.kind, o.level])).toEqual([['chapter', 1], ['scene', 2], ['chapter', 1], ['chapter', 1]]);
      const msgs = model.notices.map((x) => x.message).join('\n');
      expect(msgs).toContain('Chapter titles are written as heading 1 and scene titles as heading 2.');
      expect(msgs).not.toMatch(/\bact\b|acts/i);
    }
    const a = await writeEpub(MANUSCRIPT);
    const b = await writeEpub({ ...MANUSCRIPT, acts: [], emptyActs: 0 });
    const names = (buf: Buffer): string[] => { const f = tmp('epub'); writeFileSync(f, buf); const z = ZipArchive.open(f); try { return z.entries.map((e) => e.path); } finally { z.close(); } };
    expect(names(b.bytes)).toEqual(names(a.bytes));
    expect(names(a.bytes).filter((n) => n.includes('act-'))).toEqual([]);
  });

  it('a project without acts is byte-for-byte the same whether or not the ordered top level is supplied (regression)', async () => {
    const top = MANUSCRIPT.chapters.map((chapter) => ({ type: 'chapter' as const, chapter }));
    const plain = await writeDocx(MANUSCRIPT);
    expect((await writeDocx(MANUSCRIPT)).bytes.equals(plain.bytes)).toBe(true); // the writer is deterministic, so the comparison below means something
    expect((await writeDocx({ ...MANUSCRIPT, top })).bytes.equals(plain.bytes)).toBe(true);
    const epub = await writeEpub(MANUSCRIPT);
    expect((await writeEpub({ ...MANUSCRIPT, top })).bytes.equals(epub.bytes)).toBe(true);
    expect(plain.model.outline.map((o) => [o.kind, o.level])).toEqual([['chapter', 1], ['scene', 2], ['chapter', 1], ['chapter', 1]]);
  });

  it('the job report carries the number of acts', async () => {
    const folder = mkdtempSync(join(dir, 'acts-'));
    const s = new ExportService({ load: () => WITH_ACTS });
    const first = s.start(WITH_ACTS.projectId, 'docx', join(folder, 'book.docx'));
    let j = s.get(first.id);
    for (let i = 0; i < 400 && j.state === 'running'; i++) { await new Promise((r) => setTimeout(r, 5)); j = s.get(first.id); }
    expect(j).toMatchObject({ state: 'succeeded', total: 8 }); // 6 chapters + 2
    expect(j.report).toMatchObject({ format: 'docx', acts: 2, chapters: 6, scenes: 2 });
  });

  it('without `top` (older callers) chapters in no act come first, then the acts, as before the amendment', async () => {
    const { top: _top, ...legacy } = WITH_ACTS;
    const { model } = await writeDocx(legacy);
    expect(model.outline.filter((o) => o.kind !== 'scene').map((o) => o.title)).toEqual(['Prologue', 'Interlude', 'Epilogue', 'Act One', 'The Gate', 'The Road', 'Act Two & <More>', 'The End']);
  });
});

describe('export jobs (progress, cancellation, failure)', () => {
  const svcFor = (extra: ConstructorParameters<typeof ExportService>[0] extends infer O ? Partial<O> : never = {}): ExportService =>
    new ExportService({ load: () => MANUSCRIPT, ...extra });
  const settle = async (s: ExportService, jobId: string): Promise<ReturnType<ExportService['get']>> => {
    for (let i = 0; i < 400; i++) {
      const j = s.get(jobId);
      if (j.state !== 'running') return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('export did not finish');
  };
  const leftovers = (folder: string): string[] => readdirSync(folder).filter((f) => f.endsWith('.tmp'));

  it('writes the file, reports progress through every chapter and a report with counts', async () => {
    const folder = mkdtempSync(join(dir, 'ok-'));
    const dest = join(folder, 'book.epub');
    const s = svcFor();
    const first = s.start(MANUSCRIPT.projectId, 'epub', dest);
    expect(first).toMatchObject({ state: 'running', fileName: 'book.epub' });
    const done = await settle(s, first.id);
    expect(done).toMatchObject({ state: 'succeeded', done: done.total });
    expect(done.report).toMatchObject({ format: 'epub', chapters: 3, scenes: 1, images: 1 });
    expect(done.report!.bytes).toBe(readFileSync(dest).length);
    expect(leftovers(folder)).toEqual([]);
  });

  it('cancelling before the file is written leaves no file and no temporary file, and the old file untouched', async () => {
    const folder = mkdtempSync(join(dir, 'cancel-'));
    const dest = join(folder, 'book.docx');
    writeFileSync(dest, 'older export');
    let s!: ExportService;
    let jobId = '';
    s = svcFor({ beforeWrite: () => { s.cancel(jobId); } });
    jobId = s.start(MANUSCRIPT.projectId, 'docx', dest).id;
    expect(await settle(s, jobId)).toMatchObject({ state: 'cancelled', error: null });
    expect(readFileSync(dest, 'utf8')).toBe('older export');
    expect(leftovers(folder)).toEqual([]);
  });

  it('a write failure (disk full) fails with a clear message, removes the temporary file and keeps the old file', async () => {
    const folder = mkdtempSync(join(dir, 'full-'));
    const dest = join(folder, 'book.docx');
    writeFileSync(dest, 'older export');
    const s = svcFor({
      writeFile: (tempPath) => {
        writeFileSync(tempPath, 'partial');
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
    });
    const j = await settle(s, s.start(MANUSCRIPT.projectId, 'docx', dest).id);
    expect(j.state).toBe('failed');
    expect(j.error).toMatch(/not enough free space/);
    expect(readFileSync(dest, 'utf8')).toBe('older export');
    expect(leftovers(folder)).toEqual([]);
    expect(existsSync(dest)).toBe(true);
  });

  it('refuses a destination whose extension does not match the format and a project that cannot be read', async () => {
    const s = svcFor();
    expect(() => s.start(MANUSCRIPT.projectId, 'docx', join(dir, 'book.epub'))).toThrow(/must end in \.docx/);
    expect(() => s.start(MANUSCRIPT.projectId, 'docx', 'relative.docx')).toThrow();
    const bad = new ExportService({ load: () => { throw Object.assign(new Error('x'), { code: 'NOT_FOUND' }); } });
    const j = await settle(bad, bad.start(MANUSCRIPT.projectId, 'docx', join(dir, 'never.docx')).id);
    expect(j.state).toBe('failed');
    expect(existsSync(join(dir, 'never.docx'))).toBe(false);
  });
});
