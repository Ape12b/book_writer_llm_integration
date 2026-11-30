// Exports write a lore mention as the author's surface text (NF-09, refinement task 11). Files are reopened independently
// (DOCX importer, EPUB adapter) and compared with the editor text.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { blockText, extractText, flatTextBlocks, mentionNode, type EditorDoc, type EditorNode, type ExportManuscript } from '@nocturne/domain';
import { convertDocx } from '../docx/convert';
import { EpubService } from '../epub/service';
import { ZipArchive } from '../zip';
import { writeDocx } from './docx-writer';
import { writeEpub } from './epub-writer';

const dir = mkdtempSync(join(tmpdir(), 'nocturne-mention-export-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const t = (text: string, ...marks: string[]): EditorNode => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const p = (...c: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, content: c });
const doc = (...c: EditorNode[]): EditorDoc => ({ type: 'doc', content: c });
const LORE_ID = randomUUID();
const body = doc(
  p(t('The gate opened for '), mentionNode(LORE_ID, 'Sparrow'), t(' &amp; <b> at dusk.')),
  { type: 'bulletList', attrs: { id: randomUUID() }, content: [{ type: 'listItem', attrs: { id: randomUUID() }, content: [p(mentionNode(LORE_ID, 'the Keeper of Lanterns'), t(' waited'))] }] },
  p(mentionNode(LORE_ID, 'Sparrow Vale'))
);
const M: ExportManuscript = {
  projectId: '11111111-2222-4333-8444-555555555555', title: 'Mentions', author: 'A. Writer', modifiedAt: '2026-11-26T10:00:00.000Z',
  chapters: [{ id: 'c1', title: 'One', doc: body, scenes: [{ id: 's1', title: 'Two', doc: doc(p(mentionNode(LORE_ID, 'Sparrow'), t(' again'))) }] }]
};
const ref = { itemId: 'i', sourceId: randomUUID(), sourceRevision: 1, title: '', author: '' };

describe('mention export (surface text)', () => {
  it('DOCX: reopened, the mention text is exactly the written wording; no id, no canonical title', async () => {
    const { bytes, model } = await writeDocx(M);
    const f = join(dir, 'm.docx');
    writeFileSync(f, bytes);
    const zip = ZipArchive.open(f);
    try {
      const xml = zip.readText('word/document.xml');
      expect(xml).not.toContain(LORE_ID);
      expect(xml).not.toContain('loreMention');
    } finally { zip.close(); }
    const c = await convertDocx(f);
    const lines = flatTextBlocks(c.blocks).map((x) => blockText(x.block));
    expect(lines).toContain('The gate opened for Sparrow &amp; <b> at dusk.');
    expect(lines).toContain('the Keeper of Lanterns waited');
    expect(lines).toContain('Sparrow Vale');
    expect(lines).toContain('Sparrow again');
    expect(model.notices.some((n) => /loreMention/.test(n.message))).toBe(false); // not reported as an unknown element
  });

  it('EPUB: reopened, the mention text is the written wording', async () => {
    const { bytes } = await writeEpub(M);
    const f = join(dir, 'm.epub');
    writeFileSync(f, bytes);
    const svc = new EpubService();
    const info = svc.openBook(f, ref);
    const html = info.spine.map((_, i) => svc.chapter(f, ref, i).html).join('\n');
    expect(html).toContain('The gate opened for Sparrow &amp;amp; &lt;b&gt; at dusk.');
    expect(html).toContain('the Keeper of Lanterns waited');
    expect(html).toContain('Sparrow Vale');
    expect(html).toContain('Sparrow again');
    expect(html).not.toContain(LORE_ID);
  });

  it('the export word count equals the word count of the editor text', async () => {
    const { model } = await writeDocx(M);
    const words = (d: EditorDoc): number => (extractText(d).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
    expect(model.counts.words).toBe(words(body) + words(M.chapters[0]!.scenes[0]!.doc));
  });
});
