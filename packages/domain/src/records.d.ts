export declare const PROJECT_STATUSES: readonly ['draft', 'inProgress', 'completed', 'archived'];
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
    marks?: {
        type: string;
        attrs?: Record<string, unknown>;
    }[];
    text?: string;
}
export interface EditorDoc extends EditorNode {
    type: 'doc';
    content: EditorNode[];
}
export declare function emptyEditorDoc(blockId: string): EditorDoc;
/** Plain text of a document; blocks are separated by newlines. */
export declare function extractText(doc: EditorDoc): string;
export declare function countWords(text: string): number;
/** Validates the structural shape and size; does not validate a specific editor schema. */
export declare function isEditorDoc(value: unknown, maxNodes?: number): value is EditorDoc;
