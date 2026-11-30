// Turns a saved manuscript into a flat, format-neutral list of blocks that both the DOCX and the EPUB writer render.
// Chapter structure: chapter title = heading 1, scene title = heading 2, headings written inside the text are pushed down
// below them (chapter body +1, scene body +2, at most 6). When the project has acts (NF-08) the act title is heading 1 and so is a chapter in
// no act (Prologue, Interlude, Epilogue, scenes heading 2); chapters inside an act are heading 2 and their scenes heading 3, and the text
// headings shift with them. A project without acts is written exactly as before. A first heading that repeats the chapter or scene title is that
// title, not a second heading. Anything the writers cannot represent is counted for the export report.
import { AppError, countWords, extractText, mentionSurfaceText, type EditorNode, type ExportManuscript, type ExportNotice } from '@nocturne/domain';

export interface Inline { text?: string; br?: true; bold?: true; italic?: true; underline?: true; strike?: true }

export interface ExportImage { mediaType: 'image/png' | 'image/jpeg' | 'image/gif'; bytes: Buffer; alt: string; width: number; height: number }

export type XBlock =
  | { t: 'heading'; level: number; inl: Inline[]; anchor?: string; /** A chapter title below an act title: starts a new page, as heading 1 does when there are no acts. */ pageBreak?: true }
  | { t: 'p'; inl: Inline[] }
  | { t: 'quote'; inl: Inline[] }
  | { t: 'li'; ordered: boolean; depth: number; list: number; inl: Inline[] }
  | { t: 'img'; img: ExportImage };

export interface ExportModel {
  title: string;
  author: string;
  blocks: XBlock[];
  /** For navigation: where each chapter and scene starts. `index` is the position of its heading in `blocks`. */
  outline: { kind: 'act' | 'chapter' | 'scene'; level: number; title: string; index: number; anchor: string }[];
  counts: { acts: number; chapters: number; scenes: number; words: number; images: number };
  notices: ExportNotice[];
}

const KNOWN_MARKS = new Set(['bold', 'italic', 'underline', 'strike']);

/** PNG, JPEG and GIF headers carry the pixel size; the writers need it to size the picture. */
export function imageInfo(b: Buffer): { mediaType: ExportImage['mediaType']; width: number; height: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    return { mediaType: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length > 10 && b.subarray(0, 3).toString('latin1') === 'GIF') {
    return { mediaType: 'image/gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mediaType: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

class Builder {
  blocks: XBlock[] = [];
  outline: ExportModel['outline'] = [];
  words = 0;
  images = 0;
  listSeq = 0;
  anchors = 0;
  unknownNodes = new Map<string, number>();
  unknownMarks = new Map<string, number>();
  badImages = 0;
  emptyChapters = 0;

  inline(nodes: EditorNode[] | undefined, out: Inline[] = []): Inline[] {
    for (const n of nodes ?? []) {
      if (n.type === 'hardBreak') { out.push({ br: true }); continue; }
      // A lore mention is written as the author's surface text (never the lore title, never the id); no lore lookup happens at export time.
      const surface = mentionSurfaceText(n);
      const written = surface ?? (typeof n.text === 'string' ? n.text : null);
      if (written !== null) {
        const i: Inline = { text: written };
        for (const m of n.marks ?? []) {
          if (m.type === 'bold') i.bold = true;
          else if (m.type === 'italic') i.italic = true;
          else if (m.type === 'underline') i.underline = true;
          else if (m.type === 'strike') i.strike = true;
          else if (!KNOWN_MARKS.has(m.type)) this.unknownMarks.set(m.type, (this.unknownMarks.get(m.type) ?? 0) + 1);
        }
        if (written) out.push(i);
        continue;
      }
      // An inline node the writers do not know: keep the words it contains.
      this.unknownNodes.set(n.type, (this.unknownNodes.get(n.type) ?? 0) + 1);
      this.inline(n.content, out);
    }
    return out;
  }

  private hasText(inl: Inline[]): boolean { return inl.some((i) => i.br ? false : (i.text ?? '').trim() !== ''); }

  private image(n: EditorNode): void {
    const src = typeof n.attrs?.src === 'string' ? n.attrs.src : '';
    const m = /^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/=]+)$/.exec(src);
    const bytes = m ? Buffer.from(m[2]!, 'base64') : null;
    const info = bytes && bytes.length <= MAX_IMAGE_BYTES ? imageInfo(bytes) : null;
    if (!bytes || !info || info.width < 1 || info.height < 1) { this.badImages++; return; }
    this.images++;
    this.blocks.push({ t: 'img', img: { ...info, bytes, alt: typeof n.attrs?.alt === 'string' ? n.attrs.alt.slice(0, 500) : '' } });
  }

  private list(n: EditorNode, depth: number): void {
    const ordered = n.type === 'orderedList';
    const id = ++this.listSeq;
    for (const item of n.content ?? []) {
      if (item.type !== 'listItem') { this.node(item, 0); continue; }
      for (const c of item.content ?? []) {
        if (c.type === 'bulletList' || c.type === 'orderedList') this.list(c, depth + 1);
        else {
          const inl = this.inline(c.type === 'paragraph' || c.type === 'heading' ? c.content : [c]);
          if (this.hasText(inl)) { this.blocks.push({ t: 'li', ordered, depth: Math.min(depth, 8), list: id, inl }); }
        }
      }
    }
  }

  /** `shift` is added to heading levels found in the text. */
  node(n: EditorNode, shift: number): void {
    switch (n.type) {
      case 'paragraph': { const inl = this.inline(n.content); if (this.hasText(inl)) this.blocks.push({ t: 'p', inl }); break; }
      case 'heading': {
        const inl = this.inline(n.content);
        if (this.hasText(inl)) this.blocks.push({ t: 'heading', level: Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1)) + shift), inl });
        break;
      }
      case 'blockquote':
        for (const c of n.content ?? []) {
          if (c.type === 'paragraph') { const inl = this.inline(c.content); if (this.hasText(inl)) this.blocks.push({ t: 'quote', inl }); }
          else this.node(c, shift);
        }
        break;
      case 'bulletList': case 'orderedList': this.list(n, 0); break;
      case 'image': this.image(n); break;
      default: {
        this.unknownNodes.set(n.type, (this.unknownNodes.get(n.type) ?? 0) + 1);
        if (n.content?.length) for (const c of n.content) this.node(c, shift);
        else if (typeof n.text === 'string' && n.text) this.blocks.push({ t: 'p', inl: [{ text: n.text }] });
      }
    }
  }

  /** Writes an act: only its title, as a heading. Its chapters follow. */
  act(title: string, level: number): void {
    const anchor = `act-${++this.anchors}`;
    this.outline.push({ kind: 'act', level, title, index: this.blocks.length, anchor });
    this.blocks.push({ t: 'heading', level, inl: [{ text: title }], anchor });
  }

  /** Writes a chapter or scene: its title as a heading (unless the text starts with that heading) and then its body. */
  section(title: string, doc: { content: EditorNode[] }, kind: 'chapter' | 'scene', level: number): void {
    const body = doc.content;
    const first = body[0];
    const firstText = first?.type === 'heading' ? this.inline(first.content).map((i) => i.text ?? '').join('') : null;
    const dup = firstText !== null && norm(firstText) === norm(title);
    const anchor = `${kind}-${++this.anchors}`;
    const index = this.blocks.length;
    this.blocks.push({ t: 'heading', level, inl: [{ text: title }], anchor, ...(kind === 'chapter' && level > 1 ? { pageBreak: true as const } : {}) });
    this.outline.push({ kind, level, title, index, anchor });
    const before = this.blocks.length;
    (dup ? body.slice(1) : body).forEach((n) => this.node(n, level));
    if (this.blocks.length === before && kind === 'chapter') this.emptyChapters++;
    this.words += countWords(extractText({ type: 'doc', content: body }));
  }
}

export async function buildModel(m: ExportManuscript, signal?: AbortSignal, onChapter?: (done: number, total: number) => void): Promise<ExportModel> {
  const b = new Builder();
  const acts = m.acts ?? [];
  const hasActs = acts.length > 0;
  const total = m.chapters.length + acts.reduce((n, a) => n + a.chapters.length, 0);
  let scenes = 0;
  let done = 0;
  // `level` is the heading level of the chapter title; its scenes are one below. Acts and chapters in no act are both level 1, so an
  // interlude between two acts never sits under the previous act in a navigation pane.
  const chapter = async (ch: ExportManuscript['chapters'][number], level: number): Promise<void> => {
    if (signal?.aborted) throw new AppError('CANCELLED', 'The export was cancelled');
    b.section(ch.title, ch.doc, 'chapter', level);
    for (const s of ch.scenes) { b.section(s.title, s.doc, 'scene', level + 1); scenes++; }
    onChapter?.(++done, total);
    await new Promise<void>((r) => setImmediate(r)); // lets a cancel request in between chapters
  };
  // Order as the domain ordering function made it. Without `top` (older callers): chapters in no act first, then the acts.
  const top: NonNullable<ExportManuscript['top']> = m.top ?? [
    ...m.chapters.map((chapter) => ({ type: 'chapter' as const, chapter })),
    ...acts.map((act) => ({ type: 'act' as const, act }))
  ];
  for (const item of top) {
    if (item.type === 'chapter') { await chapter(item.chapter, 1); continue; }
    b.act(item.act.title, 1);
    for (const ch of item.act.chapters) await chapter(ch, 2);
  }
  const notices: ExportNotice[] = [];
  const note = (severity: ExportNotice['severity'], message: string, count: number): void => { notices.push({ severity, message, count }); };
  note('info', 'Scene notes, lore entries and brainstorming notes are not part of the manuscript and are not exported.', 1);
  if (hasActs) {
    note('info', `${acts.length} act${acts.length === 1 ? ' is' : 's are'} written as heading 1, chapter titles inside an act as heading 2 and their scene titles as heading 3 (in the EPUB contents, those chapters sit inside their act). Headings inside the text are moved down to sit under them.`, acts.length);
    if (m.chapters.length > 0) note('info', `${m.chapters.length} chapter${m.chapters.length === 1 ? ' is' : 's are'} in no act and stay${m.chapters.length === 1 ? 's' : ''} in place between the acts, written as heading 1 like the acts, with scene titles as heading 2.`, m.chapters.length);
  } else {
    note('info', 'Chapter titles are written as heading 1 and scene titles as heading 2. Headings inside the text are moved down to sit under them.', 1);
  }
  if (m.emptyActs) note('info', `${m.emptyActs} act${m.emptyActs === 1 ? ' holds' : 's hold'} no chapters and ${m.emptyActs === 1 ? 'was' : 'were'} left out.`, m.emptyActs);
  for (const [type, n] of b.unknownNodes) note('warning', `${n} “${type}” element${n === 1 ? '' : 's'} cannot be written in this format. The words were kept as plain text.`, n);
  for (const [type, n] of b.unknownMarks) note('warning', `“${type}” formatting on ${n} piece${n === 1 ? '' : 's'} of text is not exported. The words are kept.`, n);
  if (b.badImages) note('warning', `${b.badImages} picture${b.badImages === 1 ? ' was' : 's were'} left out because ${b.badImages === 1 ? 'it is' : 'they are'} not a PNG, JPEG or GIF image or ${b.badImages === 1 ? 'is' : 'are'} too large.`, b.badImages);
  if (b.emptyChapters) note('info', `${b.emptyChapters} chapter${b.emptyChapters === 1 ? ' has' : 's have'} no text yet; only the title is exported.`, b.emptyChapters);
  if (total === 0) note('warning', 'This project has no chapters, so the file contains only the title.', 1);
  return {
    title: m.title, author: m.author, blocks: b.blocks, outline: b.outline,
    counts: { acts: acts.length, chapters: total, scenes, words: b.words, images: b.images }, notices
  };
}

/** XML 1.0 forbids most control characters; they can appear in pasted text. */
// eslint-disable-next-line no-control-regex
export const xmlSafe = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
export const esc = (s: string): string => xmlSafe(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const inlineText = (inl: Inline[]): string => inl.map((i) => (i.br ? '\n' : i.text ?? '')).join('');
