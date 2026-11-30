// Replace-all across the manuscript (NF-09, refinement task 12). Pure functions: the planner (what would change), the applier (the edited
// editor JSON) and the undo planner. Nothing here reads or writes storage; packages/storage/src/replace.ts runs them in one transaction.
//
// Two explicit actions, both started by the author and both previewed item by item:
// - `canonical` ("Use canonical name in manuscript"): every EXPLICIT mention of one live lore entry whose written text differs from the entry's
//   current title gets the title as its written text. The mention keeps its loreId (task 10.1, planSurfaceReplacement).
// - `text` ("Rename text across manuscript"): every PLAIN-TEXT occurrence of the entry's name or aliases (derived matches of
//   extractMentions) is replaced by the text the author typed. Explicit mentions are never touched by this mode, matches that belong to
//   several entries are never replaced (they are listed as ambiguous), and the lore entry itself is never renamed by either mode.

import type { EditorDoc, EditorNode } from './records';
import { AppError } from './errors';
import {
  MAX_MENTION_TEXT, MENTION_NODE_TYPE, buildLoreIndex, extractMentions, loreLookup, mentionTextBlocks, planSurfaceReplacement, readMentionNode,
  type LoreRef, type MentionKind, type MentionTextBlock
} from './mentions';

export const REPLACE_MODES = ['canonical', 'text'] as const;
export type ReplaceMode = (typeof REPLACE_MODES)[number];
export const isReplaceMode = (v: unknown): v is ReplaceMode => typeof v === 'string' && (REPLACE_MODES as readonly string[]).includes(v);

/** A plan with more changes than this is refused instead of being cut short (nothing is silently left out of a replace-all). */
export const MAX_REPLACE_ITEMS = 5_000;
export const MAX_REPLACE_TEXT = MAX_MENTION_TEXT;

export interface ReplaceDocInput { documentId: string; title: string; revision: number; editorJson: EditorDoc }

/** One change. `id` is the mention id (deterministic per document, block, offsets and entry), so the same preview always has the same ids. */
export interface ReplaceItem {
  id: string;
  documentId: string;
  documentTitle: string;
  documentRevision: number;
  blockId: string;
  start: number;
  end: number;
  kind: MentionKind;
  from: string;
  to: string;
  /** Block text around the span (up to ANCHOR_CONTEXT_LENGTH code units each side): "before" is prefix+from+suffix, "after" is prefix+to+suffix. */
  prefix: string;
  suffix: string;
}

/** A plain-text match that belongs to several lore entries. It is listed, never replaced. */
export interface ReplaceAmbiguous {
  id: string;
  documentId: string;
  documentTitle: string;
  blockId: string;
  start: number;
  end: number;
  matched: string;
  prefix: string;
  suffix: string;
  /** Titles of the OTHER entries the same wording could mean. */
  others: string[];
}

/** A match that cannot be replaced automatically (it runs across a line break, a mention or another inline element). Listed, never replaced. */
export interface ReplaceUnsupported {
  id: string;
  documentId: string;
  documentTitle: string;
  blockId: string;
  start: number;
  end: number;
  matched: string;
  prefix: string;
  suffix: string;
  reason: string;
}

export interface ReplacePlan {
  mode: ReplaceMode;
  loreId: string;
  /** Current title of the entry. */
  loreTitle: string;
  /** What the changed spans become. */
  to: string;
  items: ReplaceItem[];
  ambiguous: ReplaceAmbiguous[];
  unsupported: ReplaceUnsupported[];
  /** `text` mode: explicit mentions of the entry, which this action does not change. `canonical` mode: 0. */
  explicitKept: number;
  /** Spans that already read exactly `to` (nothing to do). */
  alreadyEqual: number;
}

export interface ReplacePlanInput {
  mode: ReplaceMode;
  loreId: string;
  /** `text` mode: the new wording. Ignored in `canonical` mode (the entry's current title is used). */
  to?: string;
  /** Live documents in manuscript order. */
  docs: ReplaceDocInput[];
  /** Every lore entry of the project, live and deleted (deleted ones keep ids resolvable). */
  lore: LoreRef[];
}

/** Trims and validates the new wording of `text` mode. Throws VALIDATION. */
export function cleanReplacementText(to: unknown): string {
  if (typeof to !== 'string') throw new AppError('VALIDATION', 'Type the text that should replace it.', { kind: 'replace_text' });
  const t = to.trim();
  if (t === '') throw new AppError('VALIDATION', 'Type the text that should replace it.', { kind: 'replace_text' });
  if (t.length > MAX_REPLACE_TEXT) throw new AppError('VALIDATION', `At most ${MAX_REPLACE_TEXT} characters.`, { kind: 'replace_text' });
  if (/[\r\n\u2028\u2029]/.test(t)) throw new AppError('VALIDATION', 'The replacement must be on one line.', { kind: 'replace_text' });
  return t;
}

// ---------------------------------------------------------------------------------------------------- block editing

interface Seg { kind: 'text' | 'break' | 'mention' | 'other'; a: number; b: number; node: EditorNode }

/** The direct children of a text block with their offsets in block text (the same offsets mentionTextBlocks uses). */
function segmentsOf(block: EditorNode): Seg[] | null {
  const out: Seg[] = [];
  let at = 0;
  for (const c of block.content ?? []) {
    if (c.type === MENTION_NODE_TYPE) {
      const len = typeof c.attrs?.text === 'string' ? c.attrs.text.length : 0;
      out.push({ kind: 'mention', a: at, b: at + len, node: c });
      at += len;
    } else if (c.type === 'hardBreak') { out.push({ kind: 'break', a: at, b: at + 1, node: c }); at += 1; }
    else if (typeof c.text === 'string') { out.push({ kind: 'text', a: at, b: at + c.text.length, node: c }); at += c.text.length; }
    else return null; // any other inline element: its length depends on its content, so the block is not edited automatically
  }
  return out;
}

const textOfSegs = (segs: Seg[]): string => segs.map((s) => (s.kind === 'break' ? '\n' : s.kind === 'mention' ? String(s.node.attrs?.text ?? '') : s.node.text ?? '')).join('');

/** Why an edit cannot be applied to a block as it is now, or null when it can. */
function editProblem(block: EditorNode, e: { start: number; end: number; from: string; kind: MentionKind; loreId: string }): string | null {
  const segs = segmentsOf(block);
  if (!segs) return 'The paragraph contains an inline element other than text, line breaks and mentions.';
  const text = textOfSegs(segs);
  if (e.start < 0 || e.end <= e.start || e.end > text.length || text.slice(e.start, e.end) !== e.from) return 'The text here changed.';
  const touched = segs.filter((s) => s.a < e.end && s.b > e.start);
  if (e.kind === 'explicit') {
    const m = touched.length === 1 ? touched[0]! : null;
    const attrs = m && m.kind === 'mention' ? readMentionNode(m.node) : null;
    if (!m || !attrs || m.a !== e.start || m.b !== e.end || attrs.loreId !== e.loreId || attrs.text !== e.from) return 'The mention here changed.';
    return null;
  }
  if (touched.some((s) => s.kind === 'mention')) return 'The text runs into a lore mention.';
  if (touched.some((s) => s.kind === 'break')) return 'The text runs across a line break.';
  return touched.length === 0 ? 'The text here changed.' : null;
}

export interface ReplaceEdit { blockId: string; start: number; end: number; from: string; to: string; kind: MentionKind; loreId: string }

function nodeAt(doc: EditorNode, path: number[]): EditorNode | null {
  let n: EditorNode | undefined = doc;
  for (const i of path) n = n?.content?.[i];
  return n ?? null;
}

/**
 * Returns a copy of `doc` with every edit applied, or throws CONFLICT (kind `replace_stale`) naming the first edit that no longer fits.
 * All-or-nothing: the input is never modified and a refused edit means no edit is applied. Explicit edits set the written text of the
 * mention node (loreId and every other attribute unchanged); plain edits replace the characters with `to`, taking the marks of the first
 * replaced character. Edits in one block are applied from the end backwards so earlier offsets stay valid.
 */
export function applyReplacementsToDoc(doc: EditorDoc, edits: ReplaceEdit[]): EditorDoc {
  const copy = JSON.parse(JSON.stringify(doc)) as EditorDoc;
  const blocks = new Map<string, MentionTextBlock>(mentionTextBlocks(copy).map((b) => [b.blockId, b]));
  const byBlock = new Map<string, ReplaceEdit[]>();
  for (const e of edits) (byBlock.get(e.blockId) ?? byBlock.set(e.blockId, []).get(e.blockId)!).push(e);
  const stale = (why: string): AppError => new AppError('CONFLICT', `${why} The text changed after the preview, so nothing was replaced.`, { kind: 'replace_stale' });
  for (const [blockId, list] of byBlock) {
    const info = blocks.get(blockId);
    const block = info ? nodeAt(copy, info.path) : null;
    if (!block) throw stale('A paragraph in the preview is gone.');
    list.sort((x, y) => y.start - x.start);
    for (let i = 1; i < list.length; i++) if (list[i]!.end > list[i - 1]!.start) throw stale('Two changes overlap.');
    for (const e of list) {
      const problem = editProblem(block, e);
      if (problem) throw stale(problem);
      const segs = segmentsOf(block)!;
      if (e.kind === 'explicit') {
        const seg = segs.find((s) => s.kind === 'mention' && s.a === e.start)!;
        seg.node.attrs = { ...seg.node.attrs, text: e.to };
        continue;
      }
      const next: EditorNode[] = [];
      let placed = false;
      for (const s of segs) {
        if (s.b <= e.start || s.a >= e.end) { next.push(s.node); continue; }
        const t = s.node.text ?? '';
        if (s.a < e.start) next.push({ ...s.node, text: t.slice(0, e.start - s.a) });
        if (!placed) {
          placed = true;
          next.push({ type: 'text', text: e.to, ...(s.node.marks?.length ? { marks: JSON.parse(JSON.stringify(s.node.marks)) as EditorNode['marks'] } : {}) });
        }
        if (s.b > e.end) next.push({ ...s.node, text: t.slice(e.end - s.a) });
      }
      block.content = next;
    }
  }
  return copy;
}

// ---------------------------------------------------------------------------------------------------- planner

/**
 * What a replace-all would change, as data. Pure and read-only. Throws VALIDATION when the entry is not a live entry of the lore list, when
 * the text of `text` mode is blank, over-long or multi-line, or when the plan would have more than MAX_REPLACE_ITEMS changes.
 */
export function planReplacement(input: ReplacePlanInput): ReplacePlan {
  const index = buildLoreIndex(input.lore);
  const lookup = loreLookup(index);
  const entry = lookup(input.loreId);
  if (!entry || entry.deletedAt !== null) throw new AppError('VALIDATION', 'This lore entry is not available (it is deleted or missing), so nothing can be replaced for it.', { kind: 'lore_not_live' });
  const to = input.mode === 'canonical' ? entry.title : cleanReplacementText(input.to);
  if (input.mode === 'canonical' && (to.trim() === '' || to.length > MAX_MENTION_TEXT)) throw new AppError('VALIDATION', 'The entry\'s title cannot be used as written text.', { kind: 'replace_text' });
  const titleOf = (id: string): string => lookup(id)?.title ?? id;
  const plan: ReplacePlan = { mode: input.mode, loreId: input.loreId, loreTitle: entry.title, to, items: [], ambiguous: [], unsupported: [], explicitKept: 0, alreadyEqual: 0 };
  for (const d of input.docs) {
    const ex = extractMentions(d.editorJson, { documentId: d.documentId, revision: d.revision, deletedAt: null }, index);
    const blocks = new Map(mentionTextBlocks(d.editorJson).map((b) => [b.blockId, b]));
    const consider = (m: { id: string; anchor: { blockId: string; start: number; end: number; prefix: string; suffix: string }; kind: MentionKind; from: string }): void => {
      const b = blocks.get(m.anchor.blockId);
      const node = b ? nodeAt(d.editorJson, b.path) : null;
      const problem = node ? editProblem(node, { start: m.anchor.start, end: m.anchor.end, from: m.from, kind: m.kind, loreId: input.loreId }) : 'The paragraph could not be found.';
      const base = { id: m.id, documentId: d.documentId, documentTitle: d.title, blockId: m.anchor.blockId, start: m.anchor.start, end: m.anchor.end, prefix: m.anchor.prefix, suffix: m.anchor.suffix };
      if (problem) plan.unsupported.push({ ...base, matched: m.from, reason: problem });
      else plan.items.push({ ...base, documentRevision: d.revision, kind: m.kind, from: m.from, to });
    };
    if (input.mode === 'canonical') {
      const p = planSurfaceReplacement(ex, input.loreId, lookup);
      const explicit = ex.mentions.filter((m) => m.kind === 'explicit' && m.target.loreId === input.loreId);
      plan.alreadyEqual += explicit.length - (p?.items.length ?? 0);
      for (const it of p?.items ?? []) consider({ id: it.mentionId, anchor: it.anchor, kind: 'explicit', from: it.from });
    } else {
      for (const m of ex.mentions) {
        if (m.target.loreId !== input.loreId) continue;
        if (m.kind === 'explicit') { plan.explicitKept++; continue; }
        if (m.matchedText === to) { plan.alreadyEqual++; continue; }
        consider({ id: m.id, anchor: m.anchor, kind: m.kind, from: m.matchedText });
      }
      for (const a of ex.ambiguities) {
        if (!a.candidates.some((c) => c.loreId === input.loreId)) continue;
        plan.ambiguous.push({
          id: a.id, documentId: d.documentId, documentTitle: d.title, blockId: a.anchor.blockId, start: a.anchor.start, end: a.anchor.end,
          matched: a.matchedText, prefix: a.anchor.prefix, suffix: a.anchor.suffix,
          others: a.candidates.filter((c) => c.loreId !== input.loreId).map((c) => titleOf(c.loreId))
        });
      }
    }
    if (plan.items.length > MAX_REPLACE_ITEMS) throw new AppError('VALIDATION', `More than ${MAX_REPLACE_ITEMS} changes. Narrow the request instead of replacing everything at once.`, { kind: 'too_many' });
  }
  return plan;
}

/** The edits of the chosen items of one document, in the shape the applier takes. */
export function editsFor(items: readonly ReplaceItem[], documentId: string, loreId: string): ReplaceEdit[] {
  return items.filter((i) => i.documentId === documentId)
    .map((i) => ({ blockId: i.blockId, start: i.start, end: i.end, from: i.from, to: i.to, kind: i.kind, loreId }));
}

// ---------------------------------------------------------------------------------------------------- undo

export interface UndoItemState {
  documentId: string;
  title: string;
  /** Revision the replace-all produced. */
  appliedRevision: number;
  /** Revision now; null when the document no longer exists. */
  currentRevision: number | null;
  deleted: boolean;
  /** Whether the content before the replacement can still be read (the revision snapshot exists). */
  snapshotAvailable: boolean;
}
export type UndoDecision = { documentId: string; title: string; action: 'restore' } | { documentId: string; title: string; action: 'refuse'; reason: string };

/**
 * One Undo covers every document the replace-all changed. A document is put back only when it is exactly as the replace-all left it
 * (same revision). A document that was edited, deleted or lost its earlier version afterwards is refused with a reason and left alone: undo
 * never overwrites text the replace-all did not write.
 */
export function planUndo(items: readonly UndoItemState[]): UndoDecision[] {
  return items.map((i): UndoDecision => {
    if (i.currentRevision === null) return { documentId: i.documentId, title: i.title, action: 'refuse', reason: 'This document no longer exists, so it was left as it is.' };
    if (i.deleted) return { documentId: i.documentId, title: i.title, action: 'refuse', reason: 'This document is in Recently deleted, so it was left as it is.' };
    if (i.currentRevision !== i.appliedRevision) return { documentId: i.documentId, title: i.title, action: 'refuse', reason: `This document was edited after the replacement (it is at revision ${i.currentRevision}, the replacement made revision ${i.appliedRevision}), so it was left as it is.` };
    if (!i.snapshotAvailable) return { documentId: i.documentId, title: i.title, action: 'refuse', reason: 'The earlier version of this document is not stored, so it was left as it is.' };
    return { documentId: i.documentId, title: i.title, action: 'restore' };
  });
}

// ---------------------------------------------------------------------------------------------------- stored batches

export interface ReplacePreviewRequest { projectId: string; loreId: string; mode: ReplaceMode; to?: string }

export interface ReplacementPreview {
  plan: ReplacePlan;
  /** Lore revision at preview time (informational). */
  loreRevision: number;
  /** Revision of every document that has at least one item: the apply command refuses when any of them moved on. */
  documents: { documentId: string; title: string; revision: number; items: number }[];
}

export interface ReplaceApplyRequest {
  /** Idempotency key: one per opened preview. The same key again returns the first result and writes nothing. */
  requestId: string;
  projectId: string;
  loreId: string;
  mode: ReplaceMode;
  /** The wording the preview showed (`text` mode); in `canonical` mode it must equal the entry's current title. */
  to: string;
  /** Items the author left included. */
  itemIds: string[];
  /** The revisions the preview was made on, for every document of the chosen items. */
  documents: { documentId: string; expectedRevision: number }[];
}

export type ReplaceDocState = 'applied' | 'undone' | 'refused';
export interface ReplaceBatchDocument { documentId: string; title: string; changes: number; state: ReplaceDocState; reason?: string }
export type ReplaceBatchStatus = 'applied' | 'undone' | 'partly_undone';

export interface ReplaceBatchView {
  id: string;
  projectId: string;
  loreId: string;
  /** Title of the entry when the action ran. */
  loreTitle: string;
  mode: ReplaceMode;
  to: string;
  changes: number;
  status: ReplaceBatchStatus;
  documents: ReplaceBatchDocument[];
  appliedAt: string;
  undoneAt: string | null;
}

export interface ReplaceApplyResult {
  /** False when the request id had already been used: this is the earlier batch. */
  created: boolean;
  batch: ReplaceBatchView;
}

export interface ReplaceUndoResult {
  batch: ReplaceBatchView;
  /** Documents put back in this call. */
  restored: number;
  refused: { documentId: string; title: string; reason: string }[];
}
