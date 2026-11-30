// Builds a StagingPlan (NF-07). READ-ONLY by construction: this module opens files for reading only, never creates, renames,
// deletes or changes anything, and never touches the database (existing data comes in through `StagingExistingData`).
// A test asserts that no write API appears in this folder and that a build leaves the source tree and the data folder
// byte-for-byte unchanged.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath, readdir, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import {
  AppError, DEFAULT_STAGING_LIMITS, MAX_BODY, MAX_TITLE, STAGING_PLAN_VERSION, STAGING_RULESET_VERSION, STAGING_TARGETS, countWords,
  type EditorDoc, type EditorNode, type StagingExclusion, type StagingFormat, type StagingItem, type StagingLimits, type StagingPlan,
  type StagingStats, type StagingTarget, type StagingWarning
} from '@nocturne/domain';
import { detectDocument } from '../detect';
import { failureKindOf } from '../errors';
import { convertDocx, type ConvertedDocx } from '../docx/convert';
import { docxToManuscript, type EditableProjectPlan } from '../docx/to-manuscript';
import { attachDuplicates, type StagingExistingData } from './duplicates';
import {
  SINGLE_DOCX_CLASSIFICATION, classifyFile, frontMatterKind, isContainerFolderName, titleFromName, type Classification
} from './rules';
import { decodeText, frontMatterType, parseFrontMatter, previewOf, takeLeadingHeading } from './text';

export interface BuildStagingPlanInput {
  /** Absolute path of the folder or the single file the user chose. Comes from the native picker in the main process. */
  path: string;
  /** Project the plan is for; null (default) when a new project will be created. */
  projectId?: string | null;
  existing?: StagingExistingData;
  limits?: Partial<StagingLimits>;
  signal?: AbortSignal;
  /** Called with the number of folders and files looked at so far. */
  onProgress?: (entries: number) => void;
  /** Test seams: fixed plan id and time. */
  planId?: string;
  now?: Date;
}

const TEXT_EXTENSIONS: Record<string, StagingFormat> = { '.md': 'markdown', '.markdown': 'markdown', '.txt': 'text', '.docx': 'docx' };
const IGNORED_NAMES = new Set(['thumbs.db', 'desktop.ini', '.ds_store', 'node_modules']);
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const byName = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

// ---- Path safety ----------------------------------------------------------------------------------------------------

/** True for one file or folder name that is safe to join onto a directory: no separators, no `.`/`..`, no NUL. */
export function isSafeSegment(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
}

/** A relative path as stored in a plan: `/` separated, no empty, `.` or `..` segments, not absolute, no drive or NUL. */
export function isSafeRelativePath(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.includes('\\') || rel.includes('\0')) return false;
  return rel.split('/').every(isSafeSegment);
}

/** True when `candidate` is `root` or below it. Both must be real (symlink-resolved) absolute paths. */
export function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export const stagingItemId = (relativePath: string, sectionIndex: number | null): string =>
  `stg-${createHash('sha256').update(`${relativePath}\n${sectionIndex ?? ''}`).digest('hex').slice(0, 16)}`;

// ---- Internal tree --------------------------------------------------------------------------------------------------

interface Node {
  item: StagingItem;
  children: Node[];
  /** Folder names from the root down to this node's own folder (for files); unused for folders. */
  segments: string[];
  /** Files only: what the rules proposed before the structure pass chooses chapter or scene. */
  classification: Classification | null;
  sectioned: boolean;
  /** Characters of text per record, for the "too long for a lore entry or note" check. */
  textLength: number;
  containerFolder: boolean;
}

interface Ctx {
  realRoot: string;
  limits: StagingLimits;
  signal: AbortSignal | undefined;
  onProgress: ((n: number) => void) | undefined;
  entries: number;
  totalBytes: number;
  single: boolean;
}

const cancelled = (): AppError => new AppError('CANCELLED', 'Building the import preview was cancelled. Nothing was changed.');
const check = (ctx: Ctx): void => { if (ctx.signal?.aborted) throw cancelled(); };

function newItem(p: { relativePath: string; parentId: string | null; kind: StagingItem['kind']; sectionIndex?: number | null; title: string; format: StagingFormat; byteSize?: number }): StagingItem {
  const sectionIndex = p.sectionIndex ?? null;
  return {
    id: stagingItemId(p.relativePath, sectionIndex), parentId: p.parentId, position: 0, kind: p.kind, relativePath: p.relativePath, sectionIndex,
    title: p.title, format: p.format, byteSize: p.byteSize ?? 0, sourceHash: null, wordCount: 0, preview: '', target: 'group', loreType: null,
    confidence: 'high', reason: { rule: 'structure.folder_group', text: '' }, exclusion: null, warnings: [], duplicateOf: [], duplicateResolution: null, sceneResolution: null
  };
}

function node(item: StagingItem, segments: string[] = []): Node {
  return { item, children: [], segments, classification: null, sectioned: false, textLength: 0, containerFolder: false };
}

function exclude(n: Node, code: StagingExclusion['code'], message: string): Node {
  n.item.target = 'excluded';
  n.item.exclusion = { code, message };
  n.item.confidence = 'high';
  n.item.reason = { rule: `exclude.${code}`, text: message };
  return n;
}

const warn = (code: StagingWarning['code'], severity: StagingWarning['severity'], message: string, count = 1): StagingWarning => ({ code, severity, message, count });

async function hashFile(path: string, ctx: Ctx): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    check(ctx);
    h.update(chunk as Buffer);
  }
  return h.digest('hex');
}

const sameFile = (a: Stats, b: Stats): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs;

function textOf(doc: EditorDoc, skipFirst: boolean): string {
  const out: string[] = [];
  const walk = (n: EditorNode): void => {
    if (typeof n.text === 'string') out.push(n.text);
    else if (n.type === 'hardBreak') out.push(' ');
    for (const c of n.content ?? []) walk(c);
    if (n.type === 'paragraph' || n.type === 'heading') out.push('\n');
  };
  (skipFirst ? doc.content.slice(1) : doc.content).forEach(walk);
  return out.join('');
}

function why(err: unknown): { code: StagingExclusion['code']; message: string } {
  const kind = failureKindOf(err);
  const detail = err instanceof AppError ? err.message.replace(/\s+/g, ' ').slice(0, 200) : 'its contents could not be read';
  if (kind === 'encrypted') return { code: 'encrypted', message: `This file is protected (${detail}). Nocturne does not remove passwords or DRM.` };
  if (kind === 'too_large') return { code: 'too_large', message: `This file is too large to convert (${detail}).` };
  if (kind === 'missing_file') return { code: 'unreadable', message: `This file could not be opened (${detail}).` };
  if (kind === 'unsafe_archive') return { code: 'parse_failed', message: `This file's internal structure is unsafe, so it was not read (${detail}).` };
  return { code: 'parse_failed', message: `This file could not be read as a Word document (${detail}). Open and re-save it in Word, or exclude it.` };
}

// ---- Scanning -------------------------------------------------------------------------------------------------------

async function scanDirectory(ctx: Ctx, dirAbs: string, folders: string[], parent: Node | null, depth: number): Promise<Node[]> {
  check(ctx);
  const names = await readdir(dirAbs);
  const entries: { name: string; st: Stats | null }[] = [];
  for (const name of names) {
    check(ctx);
    if (++ctx.entries > ctx.limits.maxEntries) {
      throw new AppError('VALIDATION', `This folder holds more than ${ctx.limits.maxEntries} files and folders. Choose a smaller folder, or split it, so that nothing is left out of the preview.`, { limit: ctx.limits.maxEntries });
    }
    ctx.onProgress?.(ctx.entries);
    let st: Stats | null = null;
    try { st = await lstat(join(dirAbs, name)); } catch { st = null; }
    entries.push({ name, st });
  }
  // Folders first, then files, each in natural name order, so the same tree always gives the same plan.
  entries.sort((a, b) => Number(!a.st?.isDirectory()) - Number(!b.st?.isDirectory()) || byName(a.name, b.name));

  const out: Node[] = [];
  for (const { name, st } of entries) {
    check(ctx);
    const rel = [...folders, name].join('/');
    const parentId = parent?.item.id ?? null;
    const lower = name.toLowerCase();
    const isIgnored = IGNORED_NAMES.has(lower) || name.startsWith('.') || name.startsWith('~$');
    const ext = extname(name).toLowerCase();

    if (!isSafeSegment(name)) {
      const placeholder = [...folders, `(unsafe name ${createHash('sha256').update(name).digest('hex').slice(0, 8)})`].join('/');
      out.push(exclude(node(newItem({ relativePath: placeholder, parentId, kind: 'file', title: 'Unsafe name', format: 'unsupported' })), 'unreadable', 'Its name is not a safe file name, so it was not read.'));
      continue;
    }
    if (!st) {
      out.push(exclude(node(newItem({ relativePath: rel, parentId, kind: 'file', title: titleFromName(name), format: 'unsupported' })), 'unreadable', 'It could not be inspected (permission denied or removed while scanning).'));
      continue;
    }
    if (st.isSymbolicLink()) {
      // Links and Windows junctions are never followed: they may point outside the chosen folder.
      out.push(exclude(node(newItem({ relativePath: rel, parentId, kind: 'file', title: titleFromName(name), format: 'unsupported' })), 'link', 'This is a shortcut, symbolic link or junction. Nocturne does not follow links out of the chosen folder, so it was not read. Copy the real file or folder into the chosen folder to include it.'));
      continue;
    }
    if (isIgnored) {
      out.push(exclude(node(newItem({ relativePath: rel, parentId, kind: st.isDirectory() ? 'folder' : 'file', title: titleFromName(name), format: st.isDirectory() ? 'folder' : 'unsupported' })), 'ignored', 'Hidden, temporary and system files and folders are not imported.'));
      continue;
    }
    if (st.isDirectory()) {
      const dirNode = node(newItem({ relativePath: rel, parentId, kind: 'folder', title: titleFromName(name), format: 'folder' }), folders);
      dirNode.containerFolder = isContainerFolderName(name);
      if (depth + 1 > ctx.limits.maxDepth) {
        exclude(dirNode, 'too_deep', `Folders nested more than ${ctx.limits.maxDepth} levels deep are not read.`);
        out.push(dirNode);
        continue;
      }
      let real: string;
      try { real = await realpath(join(dirAbs, name)); } catch { out.push(exclude(dirNode, 'unreadable', 'This folder could not be opened.')); continue; }
      if (!isInsideRoot(ctx.realRoot, real)) { out.push(exclude(dirNode, 'link', 'This folder resolves to a place outside the chosen folder, so it was not read.')); continue; }
      dirNode.children = await scanDirectory(ctx, join(dirAbs, name), [...folders, name], dirNode, depth + 1);
      out.push(dirNode);
      continue;
    }
    if (!st.isFile()) {
      out.push(exclude(node(newItem({ relativePath: rel, parentId, kind: 'file', title: titleFromName(name), format: 'unsupported', byteSize: 0 })), 'unsupported_format', 'This is not an ordinary file.'));
      continue;
    }
    out.push(await scanFile(ctx, join(dirAbs, name), name, ext, rel, folders, parentId, st));
  }
  return out;
}

async function scanFile(ctx: Ctx, abs: string, name: string, ext: string, rel: string, folders: string[], parentId: string | null, st: Stats): Promise<Node> {
  const stem = basename(name, extname(name));
  const format: StagingFormat = TEXT_EXTENSIONS[ext] ?? 'unsupported';
  const n = node(newItem({ relativePath: rel, parentId, kind: 'file', title: titleFromName(stem), format, byteSize: st.size }), folders);
  if (format === 'unsupported') {
    return exclude(n, 'unsupported_format', ext
      ? `Files of type ${ext.replace(/[^.a-z0-9]/g, '').slice(0, 12)} are not imported here. Staging reads Word (.docx), Markdown (.md) and plain text (.txt) files. Convert it to one of those, or import it into the Library.`
      : 'Files without an extension are not imported. Staging reads Word (.docx), Markdown (.md) and plain text (.txt) files.');
  }
  if (st.size === 0) return exclude(n, 'empty', 'The file is empty.');
  const cap = format === 'docx' ? ctx.limits.maxDocxBytes : ctx.limits.maxTextBytes;
  if (st.size > cap) {
    return exclude(n, 'too_large', `The file is ${(st.size / 1048576).toFixed(1)} MB; the limit for ${format === 'docx' ? 'Word' : 'text'} files here is ${(cap / 1048576).toFixed(0)} MB. Split it or import it into the Library instead.`);
  }
  let real: string;
  try { real = await realpath(abs); } catch { return exclude(n, 'unreadable', 'The file could not be opened.'); }
  if (!isInsideRoot(ctx.realRoot, real)) return exclude(n, 'link', 'The file resolves to a place outside the chosen folder, so it was not read.');
  if ((ctx.totalBytes += st.size) > ctx.limits.maxTotalBytes) {
    throw new AppError('VALIDATION', `The files to read add up to more than ${Math.round(ctx.limits.maxTotalBytes / 1048576)} MB. Choose a smaller folder so that nothing is left out of the preview.`, { limit: ctx.limits.maxTotalBytes });
  }

  try {
    if (format === 'docx') await readDocx(ctx, n, abs, name, stem, folders, st);
    else await readText(ctx, n, abs, ext, stem, folders, st);
  } catch (err) {
    if (err instanceof AppError && err.code === 'CANCELLED') throw err;
    if (err && typeof err === 'object' && 'code' in err && ['ENOENT', 'EACCES', 'EPERM', 'EBUSY'].includes(String((err as { code: unknown }).code))) {
      return exclude(n, 'unreadable', 'The file could not be read (it may be open in another program or no longer exist).');
    }
    const w = why(err);
    return exclude(n, w.code, w.message);
  }
  // A file that changed while it was read would give a hash that does not match its text.
  try {
    if (!n.item.exclusion && !sameFile(st, await lstat(abs))) {
      n.children = [];
      n.sectioned = false;
      n.item.warnings = [];
      return exclude(n, 'changed', 'The file changed while the preview was being built. Build the preview again.');
    }
  } catch {
    return exclude(n, 'changed', 'The file disappeared while the preview was being built. Build the preview again.');
  }
  return n;
}

async function readText(ctx: Ctx, n: Node, abs: string, ext: string, stem: string, folders: string[], _st: Stats): Promise<void> {
  const buf = await readFile(abs, ctx.signal ? { signal: ctx.signal } : undefined);
  check(ctx);
  const decoded = decodeText(buf);
  if (!decoded) { exclude(n, 'not_text', 'The file contains binary data, so it is not a text file.'); return; }
  const hash = createHash('sha256').update(buf).digest('hex');
  const markdown = ext === '.md' || ext === '.markdown';
  const fm = markdown ? parseFrontMatter(decoded.text) : { present: false, fields: {} as Record<string, string>, body: decoded.text };
  const typeValue = markdown ? frontMatterType(fm) : null;
  const warnings: StagingWarning[] = [];
  if (decoded.invalidEncoding) warnings.push(warn('invalid_encoding', 'warning', 'Some bytes are not valid UTF-8 and were shown as replacement characters. Save the file as UTF-8 to keep every character.'));
  if (typeValue && !frontMatterKind(typeValue)) warnings.push(warn('front_matter_unreadable', 'info', `The front matter type "${typeValue.slice(0, 40)}" is not one Nocturne knows (character, place, organization, object, event, concept, lore, note, chapter, scene), so it was ignored.`));
  let body = fm.body;
  let title = (markdown && fm.fields.title ? fm.fields.title : '').trim();
  if (markdown && !title) {
    const lead = takeLeadingHeading(body);
    if (lead.title) { title = lead.title; body = lead.rest; }
  }
  if (!body.trim()) { exclude(n, 'empty', 'The file has no text.'); n.item.sourceHash = hash; return; }
  n.item.sourceHash = hash;
  n.item.title = title || titleFromName(stem);
  n.item.wordCount = countWords(body);
  n.item.preview = previewOf(body);
  n.item.warnings = warnings;
  n.textLength = body.length;
  n.classification = classifyFile({ folders, stem, frontMatterValue: typeValue });
}

async function readDocx(ctx: Ctx, n: Node, abs: string, name: string, stem: string, folders: string[], _st: Stats): Promise<void> {
  const hash = await hashFile(abs, ctx);
  // Identify by content, not extension: this reports encrypted, macro-enabled and mislabelled files in words.
  const detected = detectDocument(abs, name);
  if (detected.format !== 'docx') { exclude(n, 'parse_failed', `This file is named .docx but is a ${detected.format.toUpperCase()} file.`); return; }
  const conv: ConvertedDocx = await convertDocx(abs, ctx.signal ? { signal: ctx.signal } : {});
  check(ctx);
  const editable: EditableProjectPlan = docxToManuscript(conv, titleFromName(stem));
  const chapters = editable.chapters.map((c) => ({ title: c.title, text: textOf(c.doc, true) }));
  const words = chapters.reduce((a, c) => a + countWords(c.text), 0);
  n.item.sourceHash = hash;
  if (words === 0) { exclude(n, 'empty', 'The Word document has no text (it may contain only pictures or tables that cannot be read).'); return; }

  n.item.warnings = [
    ...conv.report.notices.filter((x) => x.severity === 'warning').map((x) => ({ code: x.code, severity: x.severity, message: x.message, count: x.count })),
    // What the editor cannot carry over, reused from the DOCX-to-project mapping (without its split notice).
    ...editable.notices.filter((x) => x.code !== 'editable_split').map((x) => ({ code: x.code, severity: x.severity, message: x.message, count: x.count }))
  ];
  n.item.wordCount = words;
  n.classification = ctx.single ? SINGLE_DOCX_CLASSIFICATION : classifyFile({ folders, stem });

  const manuscript = n.classification.kind === 'manuscript';
  if (manuscript && chapters.length >= 2) {
    if (chapters.length > ctx.limits.maxSectionsPerFile) {
      n.item.warnings.push(warn('editable_split', 'info', `The document has ${chapters.length} top-level headings, more than the ${ctx.limits.maxSectionsPerFile} sections shown here, so it is kept as one chapter.`, chapters.length));
      n.item.title = (editable.title || titleFromName(stem)).slice(0, MAX_TITLE);
      n.item.preview = previewOf(chapters.map((c) => c.text).join(' '));
      n.textLength = chapters.reduce((a, c) => a + c.text.length, 0);
      return;
    }
    n.sectioned = true;
    n.item.title = (editable.title || titleFromName(stem)).slice(0, MAX_TITLE);
    chapters.forEach((c, i) => {
      const sec = node(newItem({ relativePath: n.item.relativePath, parentId: n.item.id, kind: 'section', sectionIndex: i, title: c.title.slice(0, MAX_TITLE), format: 'docx', byteSize: 0 }), folders);
      sec.item.sourceHash = hash;
      sec.item.wordCount = countWords(c.text);
      sec.item.preview = previewOf(c.text);
      sec.item.position = i;
      if (c.title.length > MAX_TITLE) sec.item.warnings.push(warn('title_shortened', 'info', `The heading was longer than ${MAX_TITLE} characters and was shortened.`));
      sec.textLength = c.text.length;
      n.children.push(sec);
    });
    return;
  }
  const only = chapters.length === 1 ? chapters[0]! : null;
  n.item.title = (only ? only.title : editable.title || titleFromName(stem)).slice(0, MAX_TITLE) || titleFromName(stem);
  n.item.preview = previewOf(chapters.map((c) => c.text).join(' '));
  n.textLength = chapters.reduce((a, c) => a + c.text.length, 0);
}

// ---- Structure pass -------------------------------------------------------------------------------------------------

const tooLong = (item: StagingItem, textLength: number): void => {
  if (textLength <= MAX_BODY) return;
  const asRecord = item.target === 'lore' || item.target === 'note';
  item.warnings.push(warn('too_long_for_record', asRecord ? 'warning' : 'info',
    `The text is ${textLength.toLocaleString('en-US')} characters. A lore entry or note holds at most ${MAX_BODY.toLocaleString('en-US')}; as a chapter or scene it is fine.`));
};

/** Chooses chapter / scene / group for every node, top down. See "Hierarchy rules" in docs/DATA_CONTRACTS.md. */
function structure(nodes: Node[], inChapter: boolean): void {
  for (const n of nodes) {
    const it = n.item;
    if (it.exclusion) continue;
    if (it.kind === 'folder') {
      const direct = n.children.filter((c) => c.item.kind === 'file' && !c.item.exclusion && !c.sectioned && c.classification?.kind === 'manuscript').length;
      let childInChapter = inChapter;
      if (!n.containerFolder && direct > 0 && !inChapter) {
        it.target = 'chapter';
        it.reason = { rule: 'structure.folder_chapter', text: `The folder directly holds ${direct} manuscript file${direct === 1 ? '' : 's'}, so it is proposed as a chapter and ${direct === 1 ? 'that file becomes its scene' : 'those files become its scenes'}.` };
        childInChapter = true;
      } else {
        it.target = 'group';
        it.reason = { rule: 'structure.folder_group', text: n.containerFolder
          ? 'A folder named like "Manuscript", "Chapters", "Act" or "Part" only groups its contents; it creates no record.'
          : direct > 0
            ? 'A folder inside a chapter only groups its contents; its manuscript files become scenes of the enclosing chapter.'
            : 'A folder only groups its contents; it creates no record.' };
        if (direct > 0 && inChapter) it.warnings.push(warn('nesting_flattened', 'info', 'This folder is inside a chapter folder. A chapter holds scenes but not other chapters, so its manuscript files become scenes of the enclosing chapter.'));
      }
      structure(n.children, childInChapter);
      continue;
    }
    const cls = n.classification!;
    if (n.sectioned) {
      it.target = 'group';
      it.confidence = cls.confidence;
      it.reason = { rule: 'structure.docx_sections', text: `${cls.reason.text} It has ${n.children.length} top-level headings, so each becomes its own ${inChapter ? 'scene of the enclosing chapter' : 'chapter'}.` };
      for (const s of n.children) {
        s.item.target = inChapter ? 'scene' : 'chapter';
        s.item.confidence = cls.confidence;
        s.item.reason = { rule: 'structure.docx_sections', text: `Section ${s.item.sectionIndex! + 1} of "${it.title.slice(0, 60)}", split at the top-level headings.` };
        tooLong(s.item, s.textLength);
      }
      continue;
    }
    it.confidence = cls.confidence;
    it.reason = cls.reason;
    if (cls.kind === 'manuscript') {
      it.target = inChapter ? 'scene' : 'chapter';
      it.reason = { rule: cls.reason.rule, text: `${cls.reason.text} ${inChapter ? 'It becomes a scene of the enclosing chapter.' : 'It becomes a chapter.'}` };
    } else {
      it.target = cls.kind;
      it.loreType = cls.kind === 'lore' ? cls.loreType : null;
    }
    tooLong(it, n.textLength);
  }
}

function flatten(nodes: Node[], out: StagingItem[]): void {
  nodes.forEach((n, i) => {
    if (n.item.kind !== 'section') n.item.position = i;
    if (n.item.title.length > MAX_TITLE) {
      n.item.title = n.item.title.slice(0, MAX_TITLE);
      n.item.warnings.push(warn('title_shortened', 'info', `The title was longer than ${MAX_TITLE} characters and was shortened.`));
    }
    out.push(n.item);
    flatten(n.children, out);
  });
}

function statsOf(items: StagingItem[]): StagingStats {
  const byTarget = Object.fromEntries(STAGING_TARGETS.map((t) => [t, 0])) as Record<StagingTarget, number>;
  let folders = 0, files = 0, bytes = 0, withWarnings = 0, withDuplicates = 0, lowConfidence = 0;
  for (const i of items) {
    byTarget[i.target]++;
    if (i.kind === 'folder') folders++;
    else if (i.kind === 'file') { files++; bytes += i.byteSize; }
    if (i.warnings.length) withWarnings++;
    if (i.duplicateOf.length) withDuplicates++;
    if (i.confidence === 'low' && i.target !== 'excluded' && i.target !== 'group') lowConfidence++;
  }
  return { folders, files, bytes, byTarget, withWarnings, withDuplicates, lowConfidence };
}

// ---- Entry point ----------------------------------------------------------------------------------------------------

/**
 * Reads a folder (or one file) and proposes how to import it. Supported input:
 * - a folder of `.docx`, `.md`/`.markdown` and `.txt` files, searched recursively (links and junctions are not followed,
 *   nothing outside the chosen folder is read);
 * - a single `.docx` (split at its top-level headings), `.md` or `.txt` file.
 * Writes nothing anywhere. Throws CANCELLED when `signal` aborts, VALIDATION when a count or size limit would force
 * leaving something out silently, NOT_FOUND / UNSUPPORTED_FORMAT for an unusable chosen path.
 */
export async function buildStagingPlan(input: BuildStagingPlanInput): Promise<StagingPlan> {
  const limits: StagingLimits = { ...DEFAULT_STAGING_LIMITS, ...input.limits };
  if (typeof input.path !== 'string' || !isAbsolute(input.path)) throw new AppError('VALIDATION', 'Choose a folder or file to import.');
  if (input.signal?.aborted) throw cancelled();

  let realPath: string;
  let rootStat: Stats;
  try {
    realPath = await realpath(input.path);
    rootStat = await stat(realPath);
  } catch {
    throw new AppError('NOT_FOUND', 'The chosen folder or file could not be opened. Check that it still exists and that you can read it.');
  }
  const single = !rootStat.isDirectory();
  if (single && !rootStat.isFile()) throw new AppError('UNSUPPORTED_FORMAT', 'Choose a folder or a Word, Markdown or text file.');

  const ctx: Ctx = {
    realRoot: single ? dirname(realPath) : realPath, limits, signal: input.signal, onProgress: input.onProgress, entries: 0, totalBytes: 0, single
  };
  let top: Node[];
  if (single) {
    const name = basename(realPath);
    const ext = extname(name).toLowerCase();
    if (!TEXT_EXTENSIONS[ext]) throw new AppError('UNSUPPORTED_FORMAT', 'Choose a Word (.docx), Markdown (.md) or plain text (.txt) file, or a folder of them.');
    ctx.entries = 1;
    top = [await scanFile(ctx, realPath, name, ext, name, [], null, rootStat)];
  } else {
    top = await scanDirectory(ctx, realPath, [], null, 0);
  }
  check(ctx);
  structure(top, false);
  const items: StagingItem[] = [];
  flatten(top, items);
  attachDuplicates(items, input.existing);

  return {
    version: STAGING_PLAN_VERSION,
    ruleset: STAGING_RULESET_VERSION,
    id: input.planId ?? randomUUID(),
    createdAt: (input.now ?? new Date()).toISOString(),
    projectId: input.projectId ?? null,
    input: { mode: single ? 'file' : 'folder', rootName: basename(realPath) },
    limits,
    items,
    stats: statsOf(items)
  };
}
