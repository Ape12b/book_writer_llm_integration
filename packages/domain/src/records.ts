import type { RemovalMode, SourceInfo } from './library';
import { MENTION_NODE_TYPE } from './mentions';

export const PROJECT_STATUSES = ['draft', 'inProgress', 'completed', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ProjectOrigin = 'user' | 'demo';

export interface Project {
  id: string;
  title: string;
  author: string;
  synopsis: string;
  status: ProjectStatus;
  origin: ProjectOrigin;
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
}

export type DocumentKind = 'chapter' | 'scene';
export type RevisionCause = 'manual' | 'autosave' | 'aiAccept' | 'import' | 'recovery';

export interface DocumentRecord {
  id: string;
  projectId: string;
  kind: DocumentKind;
  parentId: string | null;
  /** The act a chapter is in (NF-08); null for chapters in no act and for every scene. */
  actId: string | null;
  orderKey: string;
  title: string;
  editorJson: EditorDoc;
  derivedText: string;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
}

export interface DocumentRevisionRecord {
  id: string;
  documentId: string;
  baseRevision: number;
  revision: number;
  title: string;
  snapshot: EditorDoc;
  cause: RevisionCause;
  createdAt: string;
}

export interface LibraryItem {
  id: string;
  kind: 'imported' | 'authored';
  title: string;
  author: string;
  format: string;
  sourceId: string | null;
  projectId: string | null;
  tags: string[];
  coverRef: string | null;
  readingStatus: 'unread' | 'reading' | 'finished';
  /** When the user last opened the item in the Library reader view; null until then. */
  lastOpenedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
  /** Why the item is in the Removed list; null while it is live. */
  removedKind: RemovalMode | null;
}

/** Outline row: everything the manuscript tree needs, without the document body. */
export interface OutlineItem {
  id: string;
  projectId: string;
  kind: DocumentKind;
  parentId: string | null;
  /** The act a chapter is in (NF-08); null for chapters in no act and for every scene. */
  actId: string | null;
  orderKey: string;
  title: string;
  wordCount: number;
  revision: number;
  updatedAt: string;
}

/** What a successful save returns. Sent instead of the whole document. */
export interface SaveReceipt {
  id: string;
  revision: number;
  wordCount: number;
  updatedAt: string;
  title: string;
}

export interface SearchHit {
  documentId: string;
  title: string;
  kind: DocumentKind;
  snippet: string;
}

/** A Library row plus facts read from the project it points at (same data, no copy). */
export interface LibraryEntry extends LibraryItem {
  projectStatus: ProjectStatus | null;
  projectOrigin: ProjectOrigin | null;
  /** Needed to change the project's status with an expected-revision check. */
  projectRevision: number | null;
  wordCount: number;
  /** Imported items: the managed original file's facts. Null for authored works. */
  source: SourceInfo | null;
  collectionIds: string[];
}

export interface PreviewSection {
  documentId: string;
  kind: DocumentKind;
  /** The act this chapter (or the chapter of this scene) is in; null when there is none. */
  actId: string | null;
  actTitle: string | null;
  title: string;
  revision: number;
  editorJson: EditorDoc;
}

/** The saved revision of an authored work, assembled in manuscript order for the reader. */
export interface AuthoredPreview {
  item: LibraryItem;
  project: Project;
  sections: PreviewSection[];
  wordCount: number;
  generatedAt: string;
}

export interface RecoveryDraftInfo {
  documentId: string;
  projectId: string | null;
  title: string;
  savedAt: string;
  baseRevision: number;
  wordCount: number;
  preview: string;
  /** 'pending': the document exists. 'orphaned': the document no longer exists (deleted or missing). */
  state: 'pending' | 'orphaned';
  /** True when the document changed after the draft was based on it, so a direct restore would conflict. */
  stale: boolean;
}

/** Structured editor document (ProseMirror-style JSON). Block nodes carry stable `attrs.id`. */
export interface EditorNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: EditorNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}
export interface EditorDoc extends EditorNode {
  type: 'doc';
  content: EditorNode[];
}

export function emptyEditorDoc(blockId: string): EditorDoc {
  return { type: 'doc', content: [{ type: 'paragraph', attrs: { id: blockId } }] };
}

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'listItem', 'bulletList', 'orderedList', 'blockquote']);

/** Surface text of an explicit lore mention node (the author's written wording; see mentions.ts), or null when the node is not a mention. */
export function mentionSurfaceText(node: EditorNode): string | null {
  return node.type === MENTION_NODE_TYPE ? (typeof node.attrs?.text === 'string' ? node.attrs.text : '') : null;
}

/** Plain text of a document; blocks are separated by newlines. */
export function extractText(doc: EditorDoc): string {
  const lines: string[] = [];
  const walk = (node: EditorNode, buf: string[]): void => {
    const surface = mentionSurfaceText(node);
    if (surface !== null) { buf.push(surface); return; }
    // A hard break (Shift+Enter) separates words, as in the mention contract's block text. Without it "one<br>two" became "onetwo" (task 15, NF-01).
    if (node.type === 'hardBreak') { buf.push('\n'); return; }
    if (typeof node.text === 'string') buf.push(node.text);
    for (const child of node.content ?? []) {
      if (BLOCK_TYPES.has(child.type) && !child.content?.some((c) => BLOCK_TYPES.has(c.type))) {
        const inner: string[] = [];
        walk(child, inner);
        lines.push(inner.join(''));
      } else {
        walk(child, buf);
      }
    }
  };
  const top: string[] = [];
  walk(doc, top);
  if (top.length) lines.push(top.join(''));
  return lines.join('\n');
}

/**
 * THE word counter of the application (editor, stored `word_count`, imports, DOCX report, export report and Tower analytics all call it).
 * A word is a run that starts with a letter or digit (any script) and continues with letters, digits, combining marks (so decomposed accents stay inside the word), apostrophes (' and U+2019) and hyphen-minus.
 * Everything else separates words. Rules and known limits: docs/DATA_CONTRACTS.md "Counting contract"; pinned by counting.test.ts.
 */
export function countWords(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu);
  return m ? m.length : 0;
}

/** Validates the structural shape and size; does not validate a specific editor schema. */
export function isEditorDoc(value: unknown, maxNodes = 200_000): value is EditorDoc {
  if (!value || typeof value !== 'object') return false;
  const root = value as EditorNode;
  if (root.type !== 'doc' || !Array.isArray(root.content)) return false;
  let count = 0;
  const ok = (n: unknown, depth: number): boolean => {
    if (depth > 64 || !n || typeof n !== 'object') return false;
    if (++count > maxNodes) return false;
    const node = n as EditorNode;
    if (typeof node.type !== 'string') return false;
    if (node.text !== undefined && typeof node.text !== 'string') return false;
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) return false;
      return node.content.every((c) => ok(c, depth + 1));
    }
    return true;
  };
  return root.content.every((c) => ok(c, 1));
}