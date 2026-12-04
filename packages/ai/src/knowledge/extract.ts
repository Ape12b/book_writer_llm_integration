// Extraction: turns one approved source part into text blocks with locators, using the same readers and stores the rest of the app
// uses (manuscript documents, lore, notes, and the EPUB, PDF and DOCX adapters). Nothing is sent anywhere here; this only reads.
// A source that cannot be read in full says so through `limitation` instead of pretending (scanned PDFs have no text and no OCR is run).
import {
  AppError, blockText, extractText, flatTextBlocks,
  type EditorNode, type ExtractedBlock, type ExtractedSource, type IndexSourceRef, type SourceLocator
} from '@nocturne/domain';
import type { DocxService, EpubService, PdfRunner } from '@nocturne/documents';
import type { Store } from '@nocturne/storage';
import { existsSync } from 'node:fs';

export interface ExtractorDeps {
  store: Pick<Store, 'documents' | 'lore' | 'notes' | 'reader' | 'files' | 'knowledge'>;
  epub: Pick<EpubService, 'extractSections'>;
  docx: Pick<DocxService, 'convert' | 'cancel'>;
  pdf: Pick<PdfRunner, 'extract' | 'cancel'>;
}

const cancelled = (): AppError => new AppError('CANCELLED', 'Indexing was cancelled.', { kind: 'cancelled' });
const gone = (): AppError => new AppError('NOT_FOUND', 'The source is no longer available.', { kind: 'source_missing' });

/** Splits text at blank lines, keeping each paragraph's start offset in the original string. */
export function paragraphsWithOffsets(text: string): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = [];
  const re = /\S[\s\S]*?(?=\n\s*\n|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].trim() !== '') out.push({ text: m[0].trim(), offset: m.index });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return out;
}

export async function extractSource(deps: ExtractorDeps, ref: IndexSourceRef, signal: AbortSignal): Promise<ExtractedSource> {
  if (signal.aborted) throw cancelled();
  const { store } = deps;
  if (store.knowledge.sourceTitle(ref) === null) throw gone();
  if (ref.kind === 'project') {
    switch (ref.part) {
      case 'manuscript': return manuscript(deps, ref.targetId, signal);
      case 'lore': return lore(deps, ref.targetId, signal);
      case 'notes': return notes(deps, ref.targetId, signal);
      default: throw new AppError('VALIDATION', 'Choose which part of the project to index.');
    }
  }
  return book(deps, ref.targetId, signal);
}

const none = (blocks: ExtractedBlock[]): ExtractedSource => ({ blocks, limitation: blocks.length === 0 ? 'empty' : null, limitationCount: null });

function manuscript(deps: ExtractorDeps, projectId: string, signal: AbortSignal): ExtractedSource {
  const { documents } = deps.store;
  const outline = documents.outline(projectId);
  const titleOf = new Map(outline.map((o) => [o.id, o.title]));
  const blocks: ExtractedBlock[] = [];
  for (const item of outline) {
    if (signal.aborted) throw cancelled();
    let doc;
    try { doc = documents.get(item.id); } catch { continue; } // removed while indexing: the fingerprint check at the end notices
    const section = item.parentId && titleOf.get(item.parentId) ? `${titleOf.get(item.parentId)} › ${doc.title}` : doc.title;
    const ref = { kind: 'document' as const, id: doc.id, revision: doc.revision };
    doc.editorJson.content.forEach((node: EditorNode) => {
      const text = extractText({ type: 'doc', content: [node] }).trim();
      if (text === '') return;
      const id = typeof node.attrs?.id === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(node.attrs.id) ? node.attrs.id : '_';
      const locator: SourceLocator = { v: 1, kind: 'manuscript', projectId, documentId: doc.id, revision: doc.revision, blockId: id, offset: 0, quote: text.slice(0, 160) };
      blocks.push({ ref, sectionTitle: section, sectionKey: `${doc.id}`, text, locator });
    });
  }
  return none(blocks);
}

function lore(deps: ExtractorDeps, projectId: string, signal: AbortSignal): ExtractedSource {
  const blocks: ExtractedBlock[] = [];
  for (const e of deps.store.lore.list(projectId)) {
    if (signal.aborted) throw cancelled();
    const ref = { kind: 'lore' as const, id: e.id, revision: e.revision };
    const head = `${e.title}${e.type === 'custom' ? (e.customType ? ` (${e.customType})` : '') : ` (${e.type})`}${e.aliases.length > 0 ? `. Also called: ${e.aliases.join(', ')}` : ''}.`;
    const base = { v: 1 as const, kind: 'lore' as const, projectId, entryId: e.id, revision: e.revision };
    blocks.push({ ref, sectionTitle: e.title, sectionKey: e.id, text: head, locator: { ...base, offset: 0, quote: head.slice(0, 160) } });
    for (const p of paragraphsWithOffsets(e.body)) blocks.push({ ref, sectionTitle: e.title, sectionKey: e.id, text: p.text, locator: { ...base, offset: p.offset, quote: p.text.slice(0, 160) } });
  }
  return none(blocks);
}

function notes(deps: ExtractorDeps, projectId: string, signal: AbortSignal): ExtractedSource {
  const blocks: ExtractedBlock[] = [];
  for (const n of deps.store.notes.list(projectId)) {
    if (signal.aborted) throw cancelled();
    const ref = { kind: 'note' as const, id: n.id, revision: n.revision };
    const base = { v: 1 as const, kind: 'note' as const, projectId, noteId: n.id, revision: n.revision };
    blocks.push({ ref, sectionTitle: n.title, sectionKey: n.id, text: `${n.title}.`, locator: { ...base, offset: 0, quote: n.title.slice(0, 160) } });
    // Only user-authored structured content enters the approved notes index. Reading
    // quotations, PDF crops and their provenance retain their separate source gate.
    const text = deps.store.notes.searchText(n.id);
    for (const p of paragraphsWithOffsets(text)) blocks.push({ ref, sectionTitle: n.title, sectionKey: n.id, text: p.text, locator: { ...base, offset: p.offset, quote: p.text.slice(0, 160) } });
  }
  return none(blocks);
}

async function book(deps: ExtractorDeps, itemId: string, signal: AbortSignal): Promise<ExtractedSource> {
  const { store } = deps;
  let s;
  try { s = store.reader.source(itemId); } catch { throw gone(); }
  const abs = store.files.resolve(s.managedPath);
  if (!existsSync(abs)) return { blocks: [], limitation: 'source_missing', limitationCount: null };
  const ref = { kind: 'source' as const, id: s.sourceId, revision: s.sourceRevision };
  const srcRef = { itemId, sourceId: s.sourceId, sourceRevision: s.sourceRevision, title: s.title, author: s.author };
  const blocks: ExtractedBlock[] = [];

  if (s.format === 'epub') {
    const x = await deps.epub.extractSections(abs, srcRef, { signal });
    for (const sec of x.sections) {
      const progression = x.sectionCount > 0 ? sec.spineIndex / x.sectionCount : 0;
      for (const b of sec.blocks) {
        blocks.push({
          ref, sectionTitle: sec.title, sectionKey: sec.spineId, text: b.text,
          locator: { v: 1, kind: 'epub', sourceId: s.sourceId, sourceRevision: s.sourceRevision, spineIndex: sec.spineIndex, spineId: sec.spineId, anchor: b.anchor, offset: 0, progression, quote: b.text.slice(0, 160) }
        });
      }
    }
    return { blocks, limitation: blocks.length === 0 ? 'empty' : x.skipped > 0 ? 'extraction_partial' : null, limitationCount: x.skipped > 0 ? x.skipped : null };
  }

  if (s.format === 'pdf') {
    const stop = (): void => deps.pdf.cancel('extract');
    signal.addEventListener('abort', stop, { once: true });
    let x;
    try { x = await deps.pdf.extract(abs); } catch (e) { if (signal.aborted) throw cancelled(); throw e; } finally { signal.removeEventListener('abort', stop); }
    if (signal.aborted) throw cancelled();
    let withoutText = 0;
    for (const p of x.pages) {
      if (!p.hasText) { withoutText++; continue; }
      blocks.push({
        ref, sectionTitle: '', sectionKey: `p${p.pageIndex}`, text: p.text,
        locator: { v: 1, kind: 'pdf', sourceId: s.sourceId, sourceRevision: s.sourceRevision, pageIndex: p.pageIndex, pageCount: x.pageCount, offset: 0, quote: p.text.slice(0, 160) }
      });
    }
    if (x.pageCount > 0 && blocks.length === 0 && !x.partial && x.skipped === 0) return { blocks, limitation: 'no_text_layer', limitationCount: x.pageCount };
    if (x.partial || x.skipped > 0) return { blocks, limitation: 'extraction_partial', limitationCount: x.skipped > 0 ? x.skipped : null };
    return { blocks, limitation: withoutText > 0 ? 'some_pages_without_text' : null, limitationCount: withoutText > 0 ? withoutText : null };
  }

  if (s.format === 'docx') {
    const stop = (): void => deps.docx.cancel(s.sourceId, s.sourceRevision);
    signal.addEventListener('abort', stop, { once: true });
    let conv;
    try { conv = await deps.docx.convert(abs, srcRef); } catch (e) { if (signal.aborted) throw cancelled(); throw e; } finally { signal.removeEventListener('abort', stop); }
    if (signal.aborted) throw cancelled();
    const flat = flatTextBlocks(conv.blocks);
    let heading = { id: 'start', title: '' };
    for (const f of flat) {
      const text = blockText(f.block).trim();
      if (f.block.type === 'heading') heading = { id: f.block.id, title: text };
      if (text === '') continue;
      blocks.push({
        ref, sectionTitle: heading.title, sectionKey: heading.id, text,
        locator: { v: 1, kind: 'docx', sourceId: s.sourceId, sourceRevision: s.sourceRevision, blockId: f.block.id, blockIndex: f.index, offset: 0, progression: flat.length > 0 ? f.index / flat.length : 0, quote: text.slice(0, 160) }
      });
    }
    return none(blocks);
  }

  return { blocks: [], limitation: 'unsupported_format', limitationCount: null };
}
