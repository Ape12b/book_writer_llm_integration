// Turns a verified source file into the content of the records a staging plan creates (NF-07, apply). The preview never held
// converted content; apply converts from a copy it just verified against the plan's SHA-256. Markdown and text become headings
// and paragraphs only (see docs/DATA_CONTRACTS.md, "Import staging plan"); Word files reuse the "create editable project" mapping.
import { randomUUID } from 'node:crypto';
import { extractText, type EditorDoc, type EditorNode } from '@nocturne/domain';
import { convertDocx } from '../docx/convert';
import { docxToManuscript, type EditableChapter } from '../docx/to-manuscript';
import { decodeText, parseFrontMatter, takeLeadingHeading } from '../staging/text';

/** What one source file holds, ready to place into records. */
export type SourceContent =
  | { format: 'docx'; chapters: EditableChapter[] }
  | { format: 'markdown' | 'text'; body: string; markdown: boolean };

const block = (type: string, content: EditorNode[], extra: Record<string, unknown> = {}): EditorNode => ({ type, attrs: { id: randomUUID(), ...extra }, ...(content.length ? { content } : {}) });
const text = (t: string): EditorNode => ({ type: 'text', text: t });

/** Headings and paragraphs from Markdown or plain text. A blank line ends a paragraph; other formatting marks stay as typed. */
export function textToBlocks(body: string, markdown: boolean): EditorNode[] {
  const out: EditorNode[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    if (lines.length === 0) return;
    const inline: EditorNode[] = [];
    if (markdown) inline.push(text(lines.join(' ')));
    else lines.forEach((l, i) => { if (i > 0) inline.push({ type: 'hardBreak' }); inline.push(text(l)); });
    out.push(block('paragraph', inline));
    lines = [];
  };
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line === '') { flush(); continue; }
    const h = markdown ? /^(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line) : null;
    if (h) {
      flush();
      // Level 1 is the chapter's own title, so Markdown headings start at 2 and the editor stops at 3 (as for Word files).
      out.push(block('heading', [text(h[2]!)], { level: h[1]!.length === 1 ? 2 : Math.min(3, h[1]!.length) }));
      continue;
    }
    lines.push(line);
  }
  flush();
  return out;
}

const heading1 = (title: string): EditorNode => block('heading', [text(title)], { level: 1 });

/** A document that starts with the record's title as a level 1 heading, as the Writing Hall and "create editable project" do. */
export function titledDoc(title: string, body: EditorNode[]): EditorDoc {
  return { type: 'doc', content: [heading1(title), ...(body.length ? body : [block('paragraph', [])])] };
}

/** The chapter's document with its first heading set to the (possibly renamed) title. */
export function retitle(doc: EditorDoc, title: string): EditorDoc {
  const first = doc.content[0];
  const rest = first && first.type === 'heading' && (first.attrs?.level === 1) ? doc.content.slice(1) : doc.content;
  return { type: 'doc', content: [heading1(title), ...rest] };
}

const withoutTitle = (doc: EditorDoc): EditorNode[] => (doc.content[0]?.type === 'heading' && doc.content[0].attrs?.level === 1 ? doc.content.slice(1) : doc.content);

/** All sections of a Word file as one document: each section's title becomes a level 2 heading. */
export function mergedDoc(title: string, chapters: readonly EditableChapter[]): EditorDoc {
  if (chapters.length === 1) return retitle(chapters[0]!.doc, title);
  const body: EditorNode[] = [];
  for (const c of chapters) body.push(block('heading', [text(c.title)], { level: 2 }), ...withoutTitle(c.doc));
  return titledDoc(title, body);
}

/** Plain text of one chapter without its title (the body of a lore entry or note). */
export const chapterText = (c: EditableChapter): string => extractText({ type: 'doc', content: withoutTitle(c.doc) }).trim();

/** Reads a verified copy of a source file. Mirrors what the plan builder did, so the preview and the result agree. */
export async function readSourceContent(abs: string, format: 'docx' | 'markdown' | 'text', bytes: Buffer | null, fallbackTitle: string, signal?: AbortSignal): Promise<SourceContent> {
  if (format === 'docx') {
    const conv = await convertDocx(abs, signal ? { signal } : {});
    return { format: 'docx', chapters: docxToManuscript(conv, fallbackTitle).chapters };
  }
  const decoded = decodeText(bytes!);
  if (!decoded) throw new Error('not text');
  const markdown = format === 'markdown';
  const fm = markdown ? parseFrontMatter(decoded.text) : { present: false, fields: {} as Record<string, string>, body: decoded.text };
  let body = fm.body;
  if (markdown && !(fm.fields.title ?? '').trim()) body = takeLeadingHeading(body).rest;
  return { format, body, markdown };
}
