// Lore mention identity and anchor contract (NF-13, refinement task 10). Pure functions only: no storage, UI, ai, graph or
// analytics imports. The editor extension (task 11) produces explicit mention nodes, the indexer (task 17) and the evidence
// resolver (task 18) consume this contract and must not redefine any rule below. See docs/DATA_CONTRACTS.md "Mention contract".

import type { EditorDoc, EditorNode } from './records';
import type { LoreEntry } from './lore';
import { AppError } from './errors';

/** Bump when a rule that changes which mentions are found, their ids or their anchors changes. Persisted indexes store it. */
export const MENTION_CONTRACT_VERSION = 2;

/** Inline atom node type for an explicit @ mention in the structured editor document. */
export const MENTION_NODE_TYPE = 'loreMention';
/** A derived (alias/name) match needs at least this many letters or digits in the title/alias. Shorter ones need an explicit mention. */
export const MIN_SURFACE_LENGTH = 3;
/** UTF-16 code units of block text kept before and after a mention as anchor context. */
export const ANCHOR_CONTEXT_LENGTH = 32;
export const MAX_MENTION_TEXT = 300;

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const TEXT_BLOCKS = new Set(['paragraph', 'heading']);
const MAX_DEPTH = 64;

// ---------------------------------------------------------------------------------------------------- types

export interface MentionTarget { kind: 'lore'; loreId: string }

/** `live`: the entry exists and is not in Recently deleted. `deleted`: it is in Recently deleted. `missing`: no such entry in the project. */
export type TargetState = 'live' | 'deleted' | 'missing';

export type MentionKind = 'explicit' | 'alias' | 'name';

/**
 * A place in the TEXT OF ONE BLOCK of one manuscript document revision. Offsets are UTF-16 code units (JavaScript string indexes)
 * into the block text defined by `mentionTextBlocks` (text nodes, hard break as "\n", a mention node as its surface text, any other
 * inline atom as U+FFFC). start is inclusive, end exclusive; `quote === blockText.slice(start, end)`.
 */
export interface MentionAnchor {
  documentId: string;
  /** Document revision the anchor was computed from. */
  documentRevision: number;
  /** attrs.id of the paragraph/heading, or `path-<i>.<j>...` (position path) when the block has no usable unique id. */
  blockId: string;
  start: number;
  end: number;
  quote: string;
  /** Up to ANCHOR_CONTEXT_LENGTH code units of block text before `start` / after `end` (shorter at block edges). */
  prefix: string;
  suffix: string;
}

export interface Mention {
  /** Deterministic; see `mentionId`. The same mention in the same revision always has the same id, so reindexing is idempotent. */
  id: string;
  target: MentionTarget;
  anchor: MentionAnchor;
  kind: MentionKind;
  /** The exact block text of the span: the author's surface text (explicit) or the matched prose (derived, without a possessive suffix). */
  matchedText: string;
  /** State at extraction time. Analytics must recompute it at query time with `targetStateOf`; it is not a stored truth. */
  targetState: TargetState;
}

/** A derived surface form that belongs to more than one live lore entry. It is never counted for any of them. */
export interface AmbiguousMatch {
  id: string;
  anchor: MentionAnchor;
  matchedText: string;
  candidates: { loreId: string; kind: 'alias' | 'name' }[];
}

export interface ExtractionProblem { blockId: string; start: number; reason: string }

export interface ExtractionResult {
  contractVersion: number;
  documentId: string;
  documentRevision: number;
  /** Set when the document is excluded; mentions and ambiguities are then empty. */
  excluded: null | 'document-deleted';
  mentions: Mention[];
  ambiguities: AmbiguousMatch[];
  problems: ExtractionProblem[];
}

export interface DocumentMeta {
  documentId: string;
  revision: number;
  /** Effective deletion: the caller passes a value when the document or its chapter or act is in Recently deleted. */
  deletedAt: string | null;
}

export type LoreRef = Pick<LoreEntry, 'id' | 'title' | 'aliases' | 'deletedAt'>;
/** Looks an entry up by id in the project being inspected. METADATA ONLY: nothing that produces text may call it. */
export type LoreLookup = (loreId: string) => Pick<LoreRef, 'title' | 'aliases' | 'deletedAt'> | null | undefined;

/** `text` is the surface text the author wrote ("Sparrow"); it is the only text the node contributes to the manuscript. */
export interface MentionNodeAttrs { loreId: string; text: string }

// ---------------------------------------------------------------------------------------------------- mention node

/**
 * Creates an explicit mention node. `text` is kept exactly as the author wrote it (no trimming of inner spacing, no canonicalizing);
 * it must not be blank or longer than MAX_MENTION_TEXT. The node stores NO canonical title: renaming lore never touches the node.
 */
export function mentionNode(loreId: string, text: string): EditorNode {
  if (!ID_PATTERN.test(loreId)) throw new AppError('VALIDATION', 'Invalid lore id for a mention.');
  if (text.trim() === '') throw new AppError('VALIDATION', 'A mention needs its written text.');
  if (text.length > MAX_MENTION_TEXT) throw new AppError('VALIDATION', 'The mention text is too long.');
  return { type: MENTION_NODE_TYPE, attrs: { loreId, text } };
}

/** Attributes of a well-formed mention node, else null. */
export function readMentionNode(node: EditorNode): MentionNodeAttrs | null {
  if (node.type !== MENTION_NODE_TYPE) return null;
  const a = node.attrs;
  if (!a || typeof a.loreId !== 'string' || !ID_PATTERN.test(a.loreId) || typeof a.text !== 'string' || a.text.trim() === '' || a.text.length > MAX_MENTION_TEXT) return null;
  return { loreId: a.loreId, text: a.text };
}

export interface MentionTargetDescription {
  state: TargetState;
  /** Current title of the entry (live or deleted); absent when missing. For tooltips, inspector and accessible descriptions ONLY. */
  canonicalTitle?: string;
  aliases?: string[];
  /** True when the written text folds to the same string as the current title (so no replacement is on offer). False when missing. */
  surfaceMatchesCanonical: boolean;
}

/**
 * Metadata about what a mention points at, for tooltips, the inspector and accessible descriptions. It never produces manuscript text:
 * block text, counts, exports and retrieval use the node's `text`. A deleted target still reports its title (it is in Recently deleted).
 */
export function describeMentionTarget(mention: MentionNodeAttrs, lookup: LoreLookup): MentionTargetDescription {
  const e = lookup(mention.loreId);
  if (!e) return { state: 'missing', surfaceMatchesCanonical: false };
  return {
    state: e.deletedAt !== null ? 'deleted' : 'live',
    canonicalTitle: e.title,
    aliases: [...e.aliases],
    surfaceMatchesCanonical: foldSurface(mention.text) === foldSurface(e.title)
  };
}

export interface SurfaceReplacementItem { mentionId: string; anchor: MentionAnchor; from: string; to: string }
export interface SurfaceReplacementPlan { loreId: string; to: string; items: SurfaceReplacementItem[] }

/**
 * Preview for the explicit "replace the written wording with the current name" action (task 12 adds the UI, confirmation and undo).
 * Pure and read-only: lists the EXPLICIT mentions of one LIVE entry in an extraction whose written text differs from its current title.
 * Derived matches are plain prose and never part of the plan. Applying it, and the undo, are not part of this contract.
 */
export function planSurfaceReplacement(extraction: ExtractionResult, loreId: string, lookup: LoreLookup): SurfaceReplacementPlan | null {
  const e = lookup(loreId);
  if (!e || e.deletedAt !== null || e.title.trim() === '') return null;
  const target = foldSurface(e.title);
  const items: SurfaceReplacementItem[] = [];
  for (const m of extraction.mentions) {
    if (m.kind !== 'explicit' || m.target.loreId !== loreId || foldSurface(m.matchedText) === target) continue;
    items.push({ mentionId: m.id, anchor: m.anchor, from: m.matchedText, to: e.title });
  }
  return { loreId, to: e.title, items };
}
// ---------------------------------------------------------------------------------------------------- block text

interface InlineNode { start: number; end: number; loreId: string | null; text: string }
export interface MentionTextBlock {
  blockId: string;
  /** 'attr': a unique valid attrs.id. 'path': synthetic id from the position path (no id, invalid id or duplicate id). */
  idSource: 'attr' | 'path';
  path: number[];
  text: string;
  /** Mention nodes in the block (also malformed ones, loreId null), with their offsets in `text`. */
  nodes: InlineNode[];
}

export const isPathBlockId = (blockId: string): boolean => blockId.startsWith('path-');

/** Text blocks (paragraph and heading at any depth, in document order) with the block text the whole contract is defined on. */
export function mentionTextBlocks(doc: EditorDoc): MentionTextBlock[] {
  const out: MentionTextBlock[] = [];
  const seen = new Set<string>();
  const inline = (n: EditorNode, st: { text: string; nodes: InlineNode[] }, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (n.type === MENTION_NODE_TYPE) {
      const text = typeof n.attrs?.text === 'string' ? n.attrs.text : '';
      const m = readMentionNode(n);
      st.nodes.push({ start: st.text.length, end: st.text.length + text.length, loreId: m ? m.loreId : null, text });
      st.text += text;
    } else if (n.type === 'hardBreak') st.text += '\n';
    else if (typeof n.text === 'string') st.text += n.text;
    else if (n.content?.length) for (const c of n.content) inline(c, st, depth + 1);
    else st.text += '\uFFFC';
  };
  const walk = (n: EditorNode, path: number[], depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (TEXT_BLOCKS.has(n.type)) {
      const st = { text: '', nodes: [] as InlineNode[] };
      for (const c of n.content ?? []) inline(c, st, 0);
      const id = n.attrs?.id;
      let blockId = typeof id === 'string' && ID_PATTERN.test(id) && !isPathBlockId(id) && !seen.has(id) ? id : '';
      const idSource = blockId ? 'attr' : 'path';
      if (!blockId) blockId = `path-${path.join('.')}`;
      seen.add(blockId);
      out.push({ blockId, idSource, path, text: st.text, nodes: st.nodes });
      return;
    }
    (n.content ?? []).forEach((c, i) => walk(c, [...path, i], depth + 1));
  };
  walk(doc, [], 0);
  return out;
}

const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;

function makeAnchor(meta: DocumentMeta, block: MentionTextBlock, start: number, end: number): MentionAnchor {
  const t = block.text;
  let ps = Math.max(0, start - ANCHOR_CONTEXT_LENGTH);
  if (ps > 0 && isLow(t.charCodeAt(ps))) ps++;
  let se = Math.min(t.length, end + ANCHOR_CONTEXT_LENGTH);
  if (se < t.length && isHigh(t.charCodeAt(se - 1))) se--;
  return { documentId: meta.documentId, documentRevision: meta.revision, blockId: block.blockId, start, end, quote: t.slice(start, end), prefix: t.slice(ps, start), suffix: t.slice(end, se) };
}

export type BuildAnchorResult = { ok: true; anchor: MentionAnchor } | { ok: false; reason: 'document-deleted' | 'document-mismatch' | 'revision' | 'block' | 'range' | 'quote' };

/**
 * Builds the anchor for a quote the author selected in one block (NF-09 selection actions). The caller states the document revision the
 * selection was made on and the exact quote; this is the server-side check that both still hold, so provenance is never taken on trust.
 * `block` = no such block id (blocks without a usable id are addressed by their `path-...` id), `range` = start/end outside the block,
 * `quote` = the block text at that range is not the quote, `revision` = the document is no longer at that revision.
 */
export function buildAnchor(doc: EditorDoc, meta: DocumentMeta & { expectedRevision: number }, sel: { documentId: string; blockId: string; start: number; end: number; quote: string }): BuildAnchorResult {
  if (meta.deletedAt !== null) return { ok: false, reason: 'document-deleted' };
  if (meta.documentId !== sel.documentId) return { ok: false, reason: 'document-mismatch' };
  if (meta.revision !== meta.expectedRevision) return { ok: false, reason: 'revision' };
  const block = mentionTextBlocks(doc).find((b) => b.blockId === sel.blockId);
  if (!block) return { ok: false, reason: 'block' };
  if (!Number.isInteger(sel.start) || !Number.isInteger(sel.end) || sel.start < 0 || sel.end <= sel.start || sel.end > block.text.length) return { ok: false, reason: 'range' };
  if (sel.quote.trim() === '' || block.text.slice(sel.start, sel.end) !== sel.quote) return { ok: false, reason: 'quote' };
  return { ok: true, anchor: makeAnchor(meta, block, sel.start, sel.end) };
}

/**
 * Mention ids are readable and deterministic: `m<contractVersion>:<e|a|n>:<documentId>:<blockId>:<start>-<end>:<loreId>`
 * (e explicit, a alias, n name). Ambiguous matches use `x` and no lore id. Same text, same revision, same lore -> same id.
 * An edit before the mention in its block changes its offsets and therefore its id; analytics must treat ids as per-revision keys.
 */
export function mentionId(kind: MentionKind | 'ambiguous', a: Pick<MentionAnchor, 'documentId' | 'blockId' | 'start' | 'end'>, loreId: string | null): string {
  const k = kind === 'explicit' ? 'e' : kind === 'alias' ? 'a' : kind === 'name' ? 'n' : 'x';
  return `m${MENTION_CONTRACT_VERSION}:${k}:${a.documentId}:${a.blockId}:${a.start}-${a.end}${loreId ? `:${loreId}` : ''}`;
}

// ---------------------------------------------------------------------------------------------------- matching rules

/**
 * Single words that are never derived surface forms (English; other languages use explicit mentions). Also what keeps pronouns out:
 * a lore entry titled "He" matches nothing, and nothing ever resolves "he", "she" or "they" to an entry.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'as', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'am', 'it', 'its', 'he', 'him', 'his', 'she', 'her', 'hers', 'they', 'them', 'their', 'theirs', 'we', 'us', 'our',
  'you', 'your', 'i', 'me', 'my', 'mine', 'this', 'that', 'these', 'those', 'who', 'whom', 'whose', 'which', 'what', 'there', 'here',
  'not', 'no', 'yes', 'if', 'then', 'so', 'do', 'does', 'did', 'has', 'have', 'had', 'will', 'would', 'shall', 'should', 'can', 'could',
  'may', 'might', 'must', 'one', 'himself', 'herself', 'themselves', 'itself'
]);

const WORD = /^[\p{L}\p{N}\p{M}]$/u;
const RUN = /[^\p{M}]\p{M}*|\p{M}+/gu;
const isWordCp = (cp: number): boolean => cp >= 0 && WORD.test(String.fromCodePoint(cp));

const foldChunk = (s: string): string =>
  s.normalize('NFC').toLowerCase().normalize('NFC').replace(/[\u2018\u2019\u02BC\u2032]/g, "'").replace(/[\u2010\u2011]/g, '-');

/**
 * Folding used for matching, never for storage: Unicode NFC, then default (locale independent) lower-casing, per base character plus
 * its combining marks, so "e + combining acute" equals "é". Typographic apostrophes become ' and U+2010/2011 become -. Accents are
 * significant (Mira is not Míra). Locale-specific rules (Turkish dotted/dotless i) are NOT applied.
 */
export function foldSurface(s: string): string {
  let out = '';
  for (const m of s.matchAll(RUN)) out += foldChunk(m[0]);
  return out.replace(/\s+/g, ' ').trim();
}

interface Folded { text: string; runOf: number[]; runStart: number[]; runEnd: number[] }
function foldBlock(raw: string): Folded {
  let text = '';
  const runOf: number[] = [], runStart: number[] = [], runEnd: number[] = [];
  let r = 0;
  for (const m of raw.matchAll(RUN)) {
    const f = foldChunk(m[0]);
    const s = m.index;
    runStart.push(s); runEnd.push(s + m[0].length);
    for (let k = 0; k < f.length; k++) runOf.push(r);
    text += f;
    r++;
  }
  return { text, runOf, runStart, runEnd };
}

const cpAt = (t: string, i: number): number => (i < 0 || i >= t.length ? -1 : t.codePointAt(i)!);
function cpBefore(t: string, i: number): number {
  if (i <= 0) return -1;
  const c = t.charCodeAt(i - 1);
  return isLow(c) && i >= 2 && isHigh(t.charCodeAt(i - 2)) ? t.codePointAt(i - 2)! : c;
}

/** A match may not start inside a word or right after an elision/hyphen joiner ("O'Mira", "Anna-Mira" never match "Mira"). */
function leftOk(t: string, i: number): boolean {
  const p = cpBefore(t, i);
  if (p < 0) return true;
  if (isWordCp(p)) return false;
  if (p === 39 || p === 45) return !isWordCp(cpBefore(t, i - 1));
  return true;
}
/**
 * A match may not end inside a word. A possessive ('s or a trailing ') and a trailing hyphen or apostrophe before a non-word are allowed
 * ("Mira's", "Chris'"); a joined continuation is not ("Mira-esque", "Mira'll").
 */
function rightOk(t: string, j: number): boolean {
  const c = cpAt(t, j);
  if (c < 0) return true;
  if (isWordCp(c)) return false;
  if (c === 39) {
    const n1 = cpAt(t, j + 1);
    if (n1 < 0 || !isWordCp(n1)) return true;
    return n1 === 115 && !isWordCp(cpAt(t, j + 2));
  }
  if (c === 45) return !isWordCp(cpAt(t, j + 1));
  return true;
}

function matchAt(t: string, i: number, s: string): number {
  let ti = i;
  for (let si = 0; si < s.length; si++) {
    if (s[si] === ' ') {
      if (ti >= t.length || !/\s/.test(t[ti]!)) return -1;
      while (ti < t.length && /\s/.test(t[ti]!)) ti++;
    } else {
      if (t[ti] !== s[si]) return -1;
      ti++;
    }
  }
  return ti;
}

interface Surface { key: string; owners: Map<string, 'name' | 'alias'>; wordStart: boolean; wordEnd: boolean }

export interface LoreIndex {
  contractVersion: number;
  entries: Map<string, LoreRef>;
  surfaces: Map<string, Surface>;
  byFirst: Map<string, Surface[]>;
}

/** Why a title or alias is not usable for derived matching, or null when it is. */
export function surfaceExclusion(surface: string): 'blank' | 'stopword' | 'too-short' | null {
  const k = foldSurface(surface);
  if (k === '') return 'blank';
  if (STOPWORDS.has(k)) return 'stopword';
  let letters = 0;
  for (const ch of k) if (isWordCp(ch.codePointAt(0)!)) letters++;
  return letters < MIN_SURFACE_LENGTH ? 'too-short' : null;
}

/**
 * Builds the matching index from ONE project's lore entries. Entries in Recently deleted are remembered (so explicit mentions to them are
 * reported as `deleted`) but contribute no derived surface forms. Entry ids not passed in are `missing`.
 */
export function buildLoreIndex(entries: readonly LoreRef[]): LoreIndex {
  const map = new Map<string, LoreRef>();
  for (const e of entries) if (!map.has(e.id)) map.set(e.id, e);
  const surfaces = new Map<string, Surface>();
  const add = (key: string, id: string, kind: 'name' | 'alias'): void => {
    let s = surfaces.get(key);
    if (!s) {
      const first = cpAt(key, 0), last = cpBefore(key, key.length);
      s = { key, owners: new Map(), wordStart: isWordCp(first), wordEnd: isWordCp(last) };
      surfaces.set(key, s);
    }
    if (s.owners.get(id) !== 'name') s.owners.set(id, kind);
  };
  for (const e of map.values()) {
    if (e.deletedAt !== null) continue;
    const forms: [string, 'name' | 'alias'][] = [[e.title, 'name'], ...e.aliases.map((a): [string, 'alias'] => [a, 'alias'])];
    for (const [text, kind] of forms) if (surfaceExclusion(text) === null) add(foldSurface(text), e.id, kind);
  }
  const byFirst = new Map<string, Surface[]>();
  for (const s of [...surfaces.values()].sort((a, b) => b.key.length - a.key.length || (a.key < b.key ? -1 : 1))) {
    const f = s.key[0]!;
    (byFirst.get(f) ?? byFirst.set(f, []).get(f)!).push(s);
  }
  return { contractVersion: MENTION_CONTRACT_VERSION, entries: map, surfaces, byFirst };
}

export function targetStateOf(index: LoreIndex, loreId: string): TargetState {
  const e = index.entries.get(loreId);
  return !e ? 'missing' : e.deletedAt !== null ? 'deleted' : 'live';
}
export const loreLookup = (index: LoreIndex): LoreLookup => (id) => index.entries.get(id);

// ---------------------------------------------------------------------------------------------------- extraction

interface Candidate { start: number; end: number; surface: Surface }

function derivedCandidates(block: MentionTextBlock, index: LoreIndex): Candidate[] {
  if (index.surfaces.size === 0 || block.text === '') return [];
  const f = foldBlock(block.text);
  const t = f.text;
  const reserved = block.nodes;
  const found: Candidate[] = [];
  for (let i = 0; i < t.length; i++) {
    const group = index.byFirst.get(t[i]!);
    if (!group) continue;
    if (i > 0 && f.runOf[i - 1] === f.runOf[i]) continue; // not at a character boundary of the original text
    for (const s of group) {
      if (s.wordStart && !leftOk(t, i)) continue;
      const j = matchAt(t, i, s.key);
      if (j < 0) continue;
      if (j < t.length && f.runOf[j] === f.runOf[j - 1]) continue;
      if (s.wordEnd && !rightOk(t, j)) continue;
      const start = f.runStart[f.runOf[i]!]!, end = f.runEnd[f.runOf[j - 1]!]!;
      if (reserved.some((n) => start < n.end && n.start < end)) continue; // explicit mentions take precedence
      found.push({ start, end, surface: s });
    }
  }
  return found;
}

/**
 * Mentions of lore entries in one manuscript document: explicit mention nodes plus derived name/alias matches.
 *
 * Rules (v1): see the constants and helpers above and docs/DATA_CONTRACTS.md. In short: only the document's editor JSON is scanned (not
 * titles, scene notes, lore, notes or reader sources); a deleted document yields nothing; explicit nodes always yield a mention
 * (state live/deleted/missing) and their surface text is never scanned for derived matches; derived matches use live entries only,
 * case-insensitive NFC folding, word boundaries, the longest match wins over overlapping shorter ones, a surface form shared by several
 * live entries is reported as ambiguous and counted for none; no pronoun resolution and no inference.
 * Output order: block order, then start offset. Deterministic for the same input.
 */
export function extractMentions(doc: EditorDoc, meta: DocumentMeta, index: LoreIndex): ExtractionResult {
  const base = { contractVersion: MENTION_CONTRACT_VERSION, documentId: meta.documentId, documentRevision: meta.revision };
  if (meta.deletedAt !== null) return { ...base, excluded: 'document-deleted', mentions: [], ambiguities: [], problems: [] };
  const mentions: Mention[] = [];
  const ambiguities: AmbiguousMatch[] = [];
  const problems: ExtractionProblem[] = [];
  for (const block of mentionTextBlocks(doc)) {
    const rows: { start: number; m: Mention }[] = [];
    const blockAmbiguous: AmbiguousMatch[] = [];
    for (const n of block.nodes) {
      if (n.loreId === null) { problems.push({ blockId: block.blockId, start: n.start, reason: 'malformed mention node (missing loreId or text); its text is kept, no mention recorded' }); continue; }
      const anchor = makeAnchor(meta, block, n.start, n.end);
      rows.push({ start: n.start, m: { id: mentionId('explicit', anchor, n.loreId), target: { kind: 'lore', loreId: n.loreId }, anchor, kind: 'explicit', matchedText: n.text, targetState: targetStateOf(index, n.loreId) } });
    }
    // Longest span first (then leftmost); an accepted span blocks every overlapping shorter one, even if it is ambiguous.
    const spans = new Map<string, Candidate[]>();
    for (const c of derivedCandidates(block, index)) {
      const k = `${c.start}-${c.end}`;
      (spans.get(k) ?? spans.set(k, []).get(k)!).push(c);
    }
    const ordered = [...spans.values()].sort((x, y) => (y[0]!.end - y[0]!.start) - (x[0]!.end - x[0]!.start) || x[0]!.start - y[0]!.start);
    const taken: { start: number; end: number }[] = [];
    for (const group of ordered) {
      const { start, end } = group[0]!;
      if (taken.some((r) => start < r.end && r.start < end)) continue;
      taken.push({ start, end });
      const owners = new Map<string, 'name' | 'alias'>();
      for (const c of group) for (const [id, kind] of c.surface.owners) if (owners.get(id) !== 'name') owners.set(id, kind);
      const anchor = makeAnchor(meta, block, start, end);
      if (owners.size > 1) {
        blockAmbiguous.push({ id: mentionId('ambiguous', anchor, null), anchor, matchedText: anchor.quote, candidates: [...owners].map(([loreId, kind]) => ({ loreId, kind })).sort((p, q) => (p.loreId < q.loreId ? -1 : 1)) });
        continue;
      }
      const [loreId, kind] = [...owners][0]!;
      rows.push({ start, m: { id: mentionId(kind, anchor, loreId), target: { kind: 'lore', loreId }, anchor, kind, matchedText: anchor.quote, targetState: 'live' } });
    }
    rows.sort((x, y) => x.start - y.start);
    for (const r of rows) mentions.push(r.m);
    ambiguities.push(...blockAmbiguous.sort((x, y) => x.anchor.start - y.anchor.start));
  }
  return { ...base, excluded: null, mentions, ambiguities, problems };
}

// ---------------------------------------------------------------------------------------------------- anchor resolution

export interface AnchorDocument { documentId: string; revision: number; deletedAt: string | null; editorJson: EditorDoc }

export type AnchorStatus = 'ok' | 'moved' | 'stale' | 'missing';
/** Why an anchor is stale: `ambiguous` = quote with full context occurs several times (see `candidates`); `changed` = it occurs nowhere. */
export type AnchorStaleReason = 'ambiguous' | 'changed';
export interface AnchorResolution {
  status: AnchorStatus;
  /** True when the document revision differs from the anchor's (informational; `ok` can still hold). */
  revisionChanged: boolean;
  /** Where the quote is now (ok and moved). */
  blockId?: string;
  start?: number;
  end?: number;
  /** Stale only. */
  reason?: AnchorStaleReason;
  /** Stale and ambiguous: how many places match the quote with its full context (always at least 2). */
  candidates?: number;
}

export function isMentionAnchor(v: unknown): v is MentionAnchor {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  const int = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  return typeof a.documentId === 'string' && int(a.documentRevision) && typeof a.blockId === 'string' && ID_PATTERN.test(a.blockId) && int(a.start) && int(a.end) && (a.end as number) > (a.start as number)
    && typeof a.quote === 'string' && a.quote.length === (a.end as number) - (a.start as number) && typeof a.prefix === 'string' && typeof a.suffix === 'string';
}

/**
 * Re-finds an anchor in the document as it is NOW.
 * - missing: no document, document in Recently deleted, or a different document id.
 * - ok: the same block has exactly the quote at exactly start..end (revisionChanged says whether the revision moved on).
 * - moved: the quote is no longer there, but the quote WITH its full prefix and suffix context occurs exactly once where we look.
 *   Search order: first the original block (a unique match there wins, even if the same passage also occurs in other blocks, because
 *   the block id is the anchor's own evidence); if the original block has none, every other block (the anchor must carry some context,
 *   and the match must be the single one in the whole document).
 * - stale: anything else. `reason: 'ambiguous'` with `candidates` when the full-context match occurs more than once in the searched
 *   scope (several in the original block, or none there and several elsewhere); the nearest occurrence is never chosen. `reason:
 *   'changed'` when it occurs nowhere. Never guesses, never matches on the quote alone.
 */
export function resolveAnchor(anchor: MentionAnchor, current: AnchorDocument | null | undefined): AnchorResolution {
  if (!current || current.deletedAt !== null || current.documentId !== anchor.documentId) return { status: 'missing', revisionChanged: false };
  const revisionChanged = current.revision !== anchor.documentRevision;
  const blocks = mentionTextBlocks(current.editorJson);
  const same = blocks.find((b) => b.blockId === anchor.blockId);
  if (anchor.quote === '' || anchor.end <= anchor.start) return { status: 'stale', revisionChanged, reason: 'changed' };
  if (same && same.text.slice(anchor.start, anchor.end) === anchor.quote) return { status: 'ok', revisionChanged, blockId: same.blockId, start: anchor.start, end: anchor.end };
  const occurrences = (b: MentionTextBlock): number[] => {
    const hits: number[] = [];
    for (let at = b.text.indexOf(anchor.quote); at >= 0; at = b.text.indexOf(anchor.quote, at + 1)) {
      if (b.text.slice(0, at).endsWith(anchor.prefix) && b.text.slice(at + anchor.quote.length).startsWith(anchor.suffix)) hits.push(at);
    }
    return hits;
  };
  if (same) {
    const hits = occurrences(same);
    if (hits.length === 1) return { status: 'moved', revisionChanged, blockId: same.blockId, start: hits[0]!, end: hits[0]! + anchor.quote.length };
    if (hits.length > 1) return { status: 'stale', revisionChanged, reason: 'ambiguous', candidates: hits.length };
  }
  if (anchor.prefix !== '' || anchor.suffix !== '') {
    const all: { block: MentionTextBlock; at: number }[] = [];
    for (const b of blocks) if (b !== same) for (const at of occurrences(b)) all.push({ block: b, at });
    if (all.length === 1) return { status: 'moved', revisionChanged, blockId: all[0]!.block.blockId, start: all[0]!.at, end: all[0]!.at + anchor.quote.length };
    if (all.length > 1) return { status: 'stale', revisionChanged, reason: 'ambiguous', candidates: all.length };
  }
  return { status: 'stale', revisionChanged, reason: 'changed' };
}
