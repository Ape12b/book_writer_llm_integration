import { useEffect, useReducer, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import UniqueID from '@tiptap/extension-unique-id';
import { countWords, extractText, type EditorDoc } from '@nocturne/domain';
import { call } from '../app/api';
import { downloadText, saves } from './registry';
import type { SaveController } from './saveController';

const BLOCK_TYPES = ['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem'];

/** Rich text limited to what the product promises: headings, paragraphs, bold, italic, lists, quotes. */
const extensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    code: false, codeBlock: false, strike: false, horizontalRule: false, underline: false, link: false
  }),
  UniqueID.configure({ types: BLOCK_TYPES, attributeName: 'id' })
];

function useRerender(editor: Editor | null): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on('transaction', bump);
    return () => { editor.off('transaction', bump); };
  }, [editor]);
}

function useController(c: SaveController): SaveController {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => c.subscribe(bump), [c]);
  return c;
}

export const SAVE_LABEL = { saved: 'Saved', saving: 'Saving…', dirty: 'Unsaved changes', failed: 'Save failed' } as const;

export interface LoadedDoc {
  id: string;
  projectId: string;
  title: string;
  kind: 'chapter' | 'scene';
  editorJson: EditorDoc;
  controller: SaveController;
}

/** Loads a document for editing, preferring unsaved text still held by its save controller. */
export async function loadForEditing(id: string, projectId: string): Promise<LoadedDoc> {
  await saves.settled(id);
  const held = saves.get(id);
  const d = await call('document:get', { id });
  if (held && held.state !== 'saved' && held.latest) {
    return { id, projectId, title: d.title, kind: d.kind, editorJson: held.latest, controller: held };
  }
  return { id, projectId, title: d.title, kind: d.kind, editorJson: d.editorJson, controller: saves.open(id, projectId, d.revision) };
}

export function DocEditor({ doc, title, onWords, onSaved }: {
  doc: LoadedDoc;
  title: string;
  onWords(words: number): void;
  onSaved(receipt: { id: string; wordCount: number; revision: number; updatedAt: string }): void;
}) {
  const controller = useController(doc.controller);
  const [words, setWords] = useState(() => countWords(extractText(doc.editorJson)));
  const editor = useEditor({
    extensions,
    content: doc.editorJson,
    editorProps: { attributes: { id: 'editor-body', role: 'textbox', 'aria-multiline': 'true', 'aria-label': `Text of ${title}`, class: 'prose' } },
    onUpdate: ({ editor: e }) => {
      const json = e.getJSON() as EditorDoc;
      controller.edit(json);
      const n = countWords(extractText(json));
      setWords(n);
      onWords(n);
    }
  }, [doc.id]);
  useRerender(editor);

  // Tell the outline about each acknowledged save (updates its word count).
  useEffect(() => controller.subscribe(() => {
    if (controller.state === 'saved' && controller.receipt) onSaved(controller.receipt);
  }), [controller, onSaved]);

  // Leaving this document never abandons an edit: the save is sent now and tracked by the registry.
  useEffect(() => () => { void doc.controller.flush(); }, [doc.controller]);

  if (!editor) return null;
  const btn = (label: string, active: boolean, run: () => void, enabled = true) => (
    <button type="button" aria-pressed={active} disabled={!enabled} onClick={run}>{label}</button>
  );
  const chain = () => editor.chain().focus();
  const failed = controller.state === 'failed' ? controller.failure : null;

  return (
    <div className="editor-pane">
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        {btn('Bold', editor.isActive('bold'), () => chain().toggleBold().run())}
        {btn('Italic', editor.isActive('italic'), () => chain().toggleItalic().run())}
        {btn('Heading', editor.isActive('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
        {btn('Bulleted list', editor.isActive('bulletList'), () => chain().toggleBulletList().run())}
        {btn('Numbered list', editor.isActive('orderedList'), () => chain().toggleOrderedList().run())}
        {btn('Quote', editor.isActive('blockquote'), () => chain().toggleBlockquote().run())}
        <span className="toolbar-gap" />
        <button type="button" disabled={!editor.can().undo()} onClick={() => chain().undo().run()}>Undo</button>
        <button type="button" disabled={!editor.can().redo()} onClick={() => chain().redo().run()}>Redo</button>
        <span className="muted word-count" data-testid="word-count">{words.toLocaleString()} {words === 1 ? 'word' : 'words'}</span>
        <span className={`save-state save-${controller.state}`} role="status" data-save-state={controller.state}>{SAVE_LABEL[controller.state]}</span>
      </div>
      {failed && (
        <div className="save-alert" role="alert">
          <strong>Your latest edits are not saved.</strong>{' '}
          {failed.conflict
            ? 'This document changed since it was opened. Your text is kept; export it, then reopen the document.'
            : failed.recoverable
              ? 'They are kept in a recovery copy on this computer and can be restored if you close the app.'
              : 'A recovery copy could not be written either. Export the text now.'}
          <span className="muted"> ({failed.message})</span>
          <div className="dialog-actions">
            <button type="button" onClick={() => void controller.retry()}>Retry save</button>
            <button type="button" onClick={() => downloadText(`${title}.txt`, extractText(controller.latest ?? doc.editorJson))}>Export unsaved text</button>
          </div>
        </div>
      )}
      <div className="editor-scroll">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
