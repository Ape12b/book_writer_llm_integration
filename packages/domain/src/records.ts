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
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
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

/** Plain text of a document; blocks are separated by newlines. */
export function extractText(doc: EditorDoc): string {
  const lines: string[] = [];
  const walk = (node: EditorNode, buf: string[]): void => {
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

export function countWords(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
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