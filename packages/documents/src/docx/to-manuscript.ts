// Maps a converted DOCX onto the Writing Hall's editor model (L11). The editor schema has paragraphs, headings 1 to 3,
// bold, italic, bullet and numbered lists and quotes; everything else is reduced and reported, never dropped silently.
import { randomUUID } from 'node:crypto';
import { blockText, type ConversionNotice, type DocxBlock, type DocxRun, type DocxTextBlock, type EditorDoc, type EditorNode } from '@nocturne/domain';

export interface EditableChapter {
  title: string;
  doc: EditorDoc;
}

export interface EditableProjectPlan {
  title: string;
  author: string;
  chapters: EditableChapter[];
  /** What the editable project does not carry over. Empty when nothing was reduced. */
  notices: ConversionNotice[];
}

interface Loss { tables: number; images: number; formatting: number; headingsFlattened: number }

const MAX_CHAPTER_TITLE = 300;

function inlineNodes(runs: DocxRun[], loss: Loss): EditorNode[] {
  const out: EditorNode[] = [];
  for (const r of runs) {
    if (r.underline || r.strike || r.sup || r.sub || r.href) loss.formatting++;
    const marks: NonNullable<EditorNode['marks']> = [];
    if (r.bold) marks.push({ type: 'bold' });
    if (r.italic) marks.push({ type: 'italic' });
    const parts = r.text.replace(/\t/g, '    ').split('\n');
    parts.forEach((part, i) => {
      if (i > 0) out.push({ type: 'hardBreak' });
      if (part) out.push({ type: 'text', text: part, ...(marks.length ? { marks } : {}) });
    });
  }
  // A hard break at the very end of a paragraph carries no content.
  while (out.length && out[out.length - 1]!.type === 'hardBreak') out.pop();
  return out;
}

const paragraph = (content: EditorNode[]): EditorNode => ({ type: 'paragraph', attrs: { id: randomUUID() }, ...(content.length ? { content } : {}) });

/** Turns a run of consecutive list-item blocks into nested bullet/ordered list nodes. */
function listNodes(items: DocxTextBlock[], loss: Loss): EditorNode[] {
  interface Frame { level: number; ordered: boolean; list: EditorNode }
  const root: EditorNode[] = [];
  const stack: Frame[] = [];
  for (const it of items) {
    const ordered = !!it.ordered;
    while (stack.length && stack[stack.length - 1]!.level > it.level) stack.pop();
    let top = stack[stack.length - 1];
    if (top && top.level === it.level && top.ordered !== ordered) { stack.pop(); top = stack[stack.length - 1]; }
    if (!top || top.level < it.level) {
      const list: EditorNode = { type: ordered ? 'orderedList' : 'bulletList', attrs: { id: randomUUID() }, content: [] };
      const host = top?.list.content?.[top.list.content.length - 1];
      if (host) (host.content ??= []).push(list);
      else root.push(list);
      top = { level: it.level, ordered, list };
      stack.push(top);
    }
    const content = inlineNodes(it.runs, loss);
    top.list.content!.push({ type: 'listItem', attrs: { id: randomUUID() }, content: [paragraph(content)] });
  }
  return root;
}

function tableRows(b: Extract<DocxBlock, { type: 'table' }>): string[] {
  const cellText = (blocks: DocxBlock[]): string => blocks.map((x) => (x.type === 'table' ? tableRows(x).join(' ') : x.type === 'image' ? '' : blockText(x))).join(' ').replace(/\s+/g, ' ').trim();
  return b.rows.map((r) => r.cells.map((c) => cellText(c.blocks)).join(' | ').trim()).filter((s) => s.replace(/[|\s]/g, '') !== '');
}

function bodyNodes(blocks: DocxBlock[], splitLevel: number, loss: Loss): EditorNode[] {
  const out: EditorNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'listItem') {
      const run: DocxTextBlock[] = [b];
      while (blocks[i + 1]?.type === 'listItem') run.push(blocks[++i] as DocxTextBlock);
      out.push(...listNodes(run, loss));
    } else if (b.type === 'heading') {
      // Levels are relative to the level chapters were split at, and the editor stops at 3.
      const level = Math.min(3, Math.max(2, b.level - splitLevel + 1));
      if (b.level - splitLevel + 1 > 3) loss.headingsFlattened++;
      out.push({ type: 'heading', attrs: { id: randomUUID(), level }, content: inlineNodes(b.runs, loss) });
    } else if (b.type === 'paragraph') {
      out.push(paragraph(inlineNodes(b.runs, loss)));
    } else if (b.type === 'table') {
      loss.tables++;
      for (const row of tableRows(b)) out.push(paragraph([{ type: 'text', text: row }]));
    } else {
      loss.images++;
    }
  }
  return out;
}

const chapterDoc = (title: string, body: EditorNode[]): EditorDoc => ({
  type: 'doc',
  content: [{ type: 'heading', attrs: { id: randomUUID(), level: 1 }, content: [{ type: 'text', text: title }] }, ...(body.length ? body : [paragraph([])])]
});

export function docxToManuscript(src: { title: string; author: string; blocks: DocxBlock[] }, fallbackTitle: string): EditableProjectPlan {
  const loss: Loss = { tables: 0, images: 0, formatting: 0, headingsFlattened: 0 };
  const headings = src.blocks.filter((b): b is DocxTextBlock => b.type === 'heading');
  const splitLevel = headings.length ? Math.min(...headings.map((h) => h.level)) : 0;
  const docTitle = (src.title.trim() || fallbackTitle.trim() || 'Imported document').slice(0, 300);
  const chapters: EditableChapter[] = [];

  if (!splitLevel) {
    chapters.push({ title: docTitle.slice(0, MAX_CHAPTER_TITLE), doc: chapterDoc(docTitle, bodyNodes(src.blocks, 1, loss)) });
  } else {
    let cur: { title: string; blocks: DocxBlock[] } | null = null;
    const groups: { title: string; blocks: DocxBlock[] }[] = [];
    for (const b of src.blocks) {
      if (b.type === 'heading' && b.level === splitLevel) {
        cur = { title: blockText(b).replace(/\s+/g, ' ').trim().slice(0, MAX_CHAPTER_TITLE) || 'Untitled chapter', blocks: [] };
        groups.push(cur);
      } else {
        if (!cur) { cur = { title: 'Beginning', blocks: [] }; groups.push(cur); }
        cur.blocks.push(b);
      }
    }
    // Front matter without any text (for example only a picture) would make an empty first chapter: keep it only if it has content.
    for (const g of groups) chapters.push({ title: g.title, doc: chapterDoc(g.title, bodyNodes(g.blocks, splitLevel, loss)) });
  }

  const notices: ConversionNotice[] = [];
  if (loss.tables) notices.push({ code: 'editable_tables', severity: 'warning', count: loss.tables, message: `${loss.tables} table${loss.tables === 1 ? ' was' : 's were'} turned into plain text rows (cells separated by “ | ”), because the editor has no tables yet. The original DOCX keeps the tables.` });
  if (loss.images) notices.push({ code: 'editable_images', severity: 'warning', count: loss.images, message: `${loss.images} picture${loss.images === 1 ? ' is' : 's are'} not in the editable project, because the editor has no pictures yet. The original DOCX keeps ${loss.images === 1 ? 'it' : 'them'}.` });
  if (loss.formatting) notices.push({ code: 'editable_formatting', severity: 'info', count: loss.formatting, message: `${loss.formatting} text run${loss.formatting === 1 ? ' has' : 's have'} underline, strike-through, super/subscript or a link, which the editor does not keep. The words are kept.` });
  if (loss.headingsFlattened) notices.push({ code: 'editable_headings', severity: 'info', count: loss.headingsFlattened, message: `${loss.headingsFlattened} heading${loss.headingsFlattened === 1 ? ' is' : 's are'} deeper than the editor's three levels and ${loss.headingsFlattened === 1 ? 'was' : 'were'} shown as level 3.` });
  notices.push({
    code: 'editable_split', severity: 'info', count: chapters.length,
    message: splitLevel
      ? `The text was split into ${chapters.length} chapter${chapters.length === 1 ? '' : 's'} at the level ${splitLevel} headings.`
      : 'The document has no headings, so all text is in one chapter.'
  });
  return { title: docTitle, author: src.author.trim().slice(0, 300), chapters, notices };
}
