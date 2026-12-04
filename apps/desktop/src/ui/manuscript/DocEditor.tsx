import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { EditorContent, Extension, useEditor, type Editor } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import UniqueID from '@tiptap/extension-unique-id';
import { MENTION_NODE_TYPE, countWords, extractText, type EditorDoc, type ReplaceMode, type SelectionLoreResult } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { downloadText, saves } from './registry';
import type { SaveController } from './saveController';
import { LoreContext, LoreMention, LoreSuggest, chooseSuggestion, leafText, suggestAttributes, textOffsetIn, type SuggestView } from './loreMention';
import { MentionPanel, MentionSuggestList } from './MentionUi';
import { AppendLoreDialog, CreateLoreDialog, type SelectionAction } from './SelectionDialogs';
import { selectionProblem } from './selectionLogic';
import { EvidenceHighlight, findTextBlock, rangeInBlock, setEvidenceHit } from './evidenceHighlight';
import { jumpRecordFor } from '../knowledge/jump';
import { Popover } from '../components/Primitives';
import { PageToneField, usePageTone } from '../reader/PageTone';
import './editor-polish.css';
import { openBanshee } from '../assistant/bansheeStore';
import { openCapture } from '../capture/captureStore';
import { cleanContext } from '../capture/captureLogic';

const BLOCK_TYPES = ['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem'];

/** Rich text limited to what the product promises: headings, paragraphs, bold, italic, lists, quotes (and inline lore mentions, added per editor). */
const baseExtensions = [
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

/** A selection inside ONE paragraph or heading, as offsets into that block's text (a hard break counts as one character, like the stored text). */
export interface EditorSelection { documentId: string; blockId: string; start: number; end: number; text: string }

function readSelection(e: Editor, documentId: string): EditorSelection | 'multi' | null {
  const { empty, $from, $to } = e.state.selection;
  if (empty) return null;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return 'multi';
  const id = $from.parent.attrs.id as unknown;
  if (typeof id !== 'string' || id === '') return 'multi';
  // Offsets are offsets in the TEXT of the block (a lore mention counts as its written text), which is what the saved document and the assistant use.
  const text = $from.parent.textBetween($from.parentOffset, $to.parentOffset, '', leafText);
  const start = textOffsetIn($from.parent, $from.parentOffset);
  return text.trim() === '' ? null : { documentId, blockId: id, start, end: start + text.length, text };
}

type ActionKind = 'create' | 'append';
interface ActionState { kind: ActionKind; act: SelectionAction; from: number; to: number }

export function DocEditor({ doc, title, onWords, onSaved, onSelection, onOpenLore, onReplace }: {
  doc: LoadedDoc;
  title: string;
  /** Opens a lore entry of this project (the Writing Hall lore tab). The Manuscript tab brings the author back to this document. */
  onOpenLore?(loreId: string): void;
  /** Starts a replace-all for a lore entry (NF-09): "Use canonical name" or "Rename text across manuscript". */
  onReplace?(loreId: string, loreTitle: string, mode: ReplaceMode): void;
  /** Reports the selected text so the assistant can offer it (null: nothing selected; 'multi': the selection spans several paragraphs). */
  onSelection?(s: EditorSelection | 'multi' | null): void;
  onWords(words: number): void;
  onSaved(receipt: { id: string; wordCount: number; revision: number; updatedAt: string }): void;
}) {
  const controller = useController(doc.controller);
  const [words, setWords] = useState(() => countWords(extractText(doc.editorJson)));
  const app = useApp();
  const pageTone = usePageTone();
  const projectId = doc.projectId;
  // What the editor knows about the project's lore: suggestions for @, and the target state shown on each mention (metadata only).
  const lore = useMemo(() => new LoreContext(async () => {
    const [live, deleted] = await Promise.all([call('lore:list', { projectId }), call('lore:listDeleted', { projectId })]);
    return { live, deleted };
  }), [projectId, doc.id]);
  useEffect(() => {
    void lore.refresh();
    const again = (): void => { void lore.refresh(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [lore, app.dataVersion]);
  const openLoreRef = useRef(onOpenLore);
  openLoreRef.current = onOpenLore;
  const [suggest, setSuggest] = useState<SuggestView | null>(null);
  const [editRequest, setEditRequest] = useState(0);
  // Selection actions (NF-09, task 12): the confirm dialog, the context menu and the result line.
  const [action, setAction] = useState<ActionState | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; selection:EditorSelection } | null>(null);
  const [note, setNote] = useState<{ text: string; loreId?: string } | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const startRef = useRef<(k: ActionKind) => void>(() => undefined);
  const extensions = useMemo(() => [
    ...baseExtensions,
    LoreMention.configure({ context: lore, onOpen: (id: string) => openLoreRef.current?.(id), onEdit: () => setEditRequest((n) => n + 1) }),
    LoreSuggest.configure({ context: lore, onChange: setSuggest }),
    EvidenceHighlight,
    // Keyboard commands for the two selection actions. Ctrl+Shift+L / Ctrl+Shift+K are not used by the editor; AltGr combinations are avoided.
    Extension.create({
      name: 'selectionActions',
      addKeyboardShortcuts() {
        return { 'Mod-Shift-l': () => { startRef.current('create'); return true; }, 'Mod-Shift-k': () => { startRef.current('append'); return true; } };
      }
    })
  ], [lore]);
  const editor = useEditor({
    extensions,
    content: doc.editorJson,
    editorProps: {
      handleDOMEvents: {
        // Right click (or the context-menu key) with a usable selection offers the two actions; otherwise the normal menu behaviour is kept.
        contextmenu: (view, event) => {
          const e = editorRef.current;
          const snapshot=e?readSelection(e,doc.id):null;
          if (!e || !snapshot || snapshot==='multi' || selectionProblem(snapshot) !== null) return false;
          event.preventDefault();
          const at = view.coordsAtPos(view.state.selection.to);
          const mouse = (event as MouseEvent).button === 2 && ((event as MouseEvent).clientX !== 0 || (event as MouseEvent).clientY !== 0);
          setMenu({... (mouse ? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY } : { x: at.left, y: at.bottom + 4 }),selection:snapshot});
          return true;
        }
      },
      attributes: (state) => {
        const open = suggestAttributes(state);
        const base: Record<string, string> = { id: 'editor-body', role: 'textbox', 'aria-multiline': 'true', 'aria-label': `Text of ${title}`, class: 'prose' };
        if (!open.role) return base;
        // While the @ list is open the editor is the combobox that owns it (a combobox has no aria-multiline).
        delete base['aria-multiline'];
        return { ...base, ...open };
      }
    },
    onSelectionUpdate: ({ editor: e }) => { onSelection?.(readSelection(e, doc.id)); },
    onUpdate: ({ editor: e }) => {
      const json = e.getJSON() as EditorDoc;
      controller.edit(json);
      const n = countWords(extractText(json));
      setWords(n);
      onWords(n);
    }
  }, [doc.id]);
  useRerender(editor);
  editorRef.current = editor;

  // Landing on a mention opened from the Astronomy Tower (NF-02, task 18): the caret goes to the start of the passage and the words are highlighted
  // (a decoration, not a selection). If the words in this editor are not the words the resolver found (unsaved edits), nothing is highlighted and it says so.
  useEffect(() => {
    if (!editor) return;
    const j = jumpRecordFor(doc.id);
    if (!j || j.start === undefined || j.end === undefined || !j.blockId || !j.quote) return;
    const block = findTextBlock(editor.state.doc, j.blockId);
    const range = block ? rangeInBlock(block, j.start, j.end, j.quote) : null;
    if (!range) { setNote({ text: 'The passage could not be located in the text open here (it may have unsaved changes), so nothing is highlighted.' }); return; }
    editor.commands.setTextSelection(range.from);
    setEvidenceHit(editor.view, range);
    editor.commands.focus();
    const t = window.setTimeout(() => document.querySelector('[data-evidence-hit]')?.scrollIntoView({ block: 'nearest' }), 60);
    return () => window.clearTimeout(t);
  }, [editor, doc.id]);

  /** Starts a selection action: the latest text is saved first (provenance points at a saved revision), then the confirm dialog opens. */
  startRef.current = (kind: ActionKind) => {
    void (async () => {
      const ed = editorRef.current;
      if (!ed) return;
      setMenu(null);
      setNote(null);
      await controller.flush();
      const sel = readSelection(ed, doc.id);
      const problem = selectionProblem(sel);
      if (problem) { setNote({ text: problem }); return; }
      if (controller.state !== 'saved' || controller.hasUnsaved) {
        setNote({ text: `Your latest edits are not saved yet${controller.failure ? ` (${controller.failure.message})` : ''}. Resolve the save problem first; nothing was created or changed.` });
        return;
      }
      const s = sel as EditorSelection;
      const { from, to } = ed.state.selection;
      let plain = true;
      ed.state.doc.nodesBetween(from, to, (n) => { if (n.isInline && !n.isText) plain = false; });
      setAction({ kind, from, to, act: { source: { documentId: doc.id, expectedRevision: controller.revision, blockId: s.blockId, start: s.start, end: s.end, quote: s.text }, documentTitle: title, plainText: plain } });
    })();
  };

  async function finishAction(a: ActionState, r: SelectionLoreResult, asMention: boolean): Promise<void> {
    setAction(null);
    const ed = editorRef.current;
    let text = a.kind === 'create'
      ? `${r.created ? 'Created' : 'Already created:'} lore entry “${r.entry.title}” from the selected text.`
      : `${r.created ? 'Appended the selected text to' : 'Already appended to'} “${r.entry.title}”.`;
    await lore.refresh(); // a new entry must be known before a mention of it is drawn
    if (asMention && ed) {
      const type = ed.state.schema.nodes[MENTION_NODE_TYPE];
      const quote = a.act.source.quote;
      if (type && ed.state.doc.textBetween(a.from, a.to, '', leafText) === quote) {
        // The selected words stay exactly as written (surface text); this is one editor step, so Undo in the editor takes it back.
        const tr = closeHistory(ed.state.tr).replaceWith(a.from, a.to, type.create({ loreId: r.entry.id, text: quote }));
        tr.setSelection(TextSelection.create(tr.doc, a.from + 1));
        ed.view.dispatch(tr);
        text += ' The selected text is now a mention of it.';
      } else text += ' The text changed meanwhile, so it was not turned into a mention.';
    }
    setNote({ text, loreId: r.entry.id });
    ed?.commands.focus();
  }
  const closeAction = (): void => { setAction(null); editorRef.current?.commands.focus(); };

  // When a selection dialog is gone the text gets the focus back (after the dialog closed, which would otherwise give it to the button).
  const hadAction = useRef(false);
  useEffect(() => {
    if (action) { hadAction.current = true; return; }
    if (!hadAction.current) return;
    hadAction.current = false;
    const t = window.setTimeout(() => editorRef.current?.commands.focus(), 0);
    return () => window.clearTimeout(t);
  }, [action]);

  // The context menu: first item focused, arrows move, Escape closes and gives the focus back to the text, a click elsewhere closes.
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const away = (e: Event): void => { if (!menuRef.current?.contains(e.target as Node)) setMenu(null); };
    window.addEventListener('mousedown', away, true);
    return () => window.removeEventListener('mousedown', away, true);
  }, [menu]);

  // Tell the outline about each acknowledged save (updates its word count).
  useEffect(() => controller.subscribe(() => {
    if (controller.state === 'saved' && controller.receipt) onSaved(controller.receipt);
  }), [controller, onSaved]);

  // Leaving this document never abandons an edit: the save is sent now and tracked by the registry.
  useEffect(() => () => { void doc.controller.flush(); }, [doc.controller]);

  if (!editor) return null;
  const shortLabels: Record<string, string> = { Bold: 'B', Italic: 'I', Heading: 'H2', 'Bulleted list': '• List', 'Numbered list': '1. List', Quote: '“ ”' };
  const btn = (label: string, active: boolean, run: () => void, enabled = true) => (
    <button type="button" aria-label={label} title={label} aria-pressed={active} disabled={!enabled} onClick={run}>{shortLabels[label] ?? label}</button>
  );
  const chain = () => editor.chain().focus();
  const failed = controller.state === 'failed' ? controller.failure : null;
  // Why the two selection actions are off right now (null: usable). The buttons say it in their tooltip; the shortcuts report it in the result line.
  const selectionBlocked = selectionProblem(readSelection(editor, doc.id)) ?? null;
  const explain=(snapshot:EditorSelection|'multi'|null=readSelection(editor,doc.id))=>{
    if(!snapshot||snapshot==='multi')return;
    setMenu(null);
    openBanshee({place:{kind:'project',projectId},placeTitle:app.activeProject?.title??title,mode:'discuss',action:'explain',selection:{kind:'manuscript',...snapshot}});
  };
  const capture=(snapshot:EditorSelection|'multi'|null=readSelection(editor,doc.id))=>{
    if(!snapshot||snapshot==='multi')return;
    setMenu(null);
    void(async()=>{
      try{
        await controller.flush();
        if(controller.state!=='saved'||controller.hasUnsaved)throw new Error('Save the latest edits before adding this passage to a story.');
        let block='';editor.state.doc.descendants(node=>{if(node.isTextblock&&node.attrs.id===snapshot.blockId){block=node.textBetween(0,node.content.size,'',leafText);return false;}});
        if(block.slice(snapshot.start,snapshot.end)!==snapshot.text)throw new Error('The passage changed. Select it again.');
        openCapture({kind:'manuscript',sourceTitle:app.activeProject?.title??title,locationLabel:title,source:{kind:'manuscript',documentId:doc.id,documentRevision:controller.revision,blockId:snapshot.blockId,quote:snapshot.text,prefix:cleanContext(block.slice(Math.max(0,snapshot.start-120),snapshot.start)),suffix:cleanContext(block.slice(snapshot.end,snapshot.end+120))}});
      }catch(error){setNote({text:error instanceof Error?error.message:'The passage could not be saved.'});}
    })();
  };

  return (
    <div className="editor-pane">
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        {btn('Bold', editor.isActive('bold'), () => chain().toggleBold().run())}
        {btn('Italic', editor.isActive('italic'), () => chain().toggleItalic().run())}
        {btn('Heading', editor.isActive('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
        {btn('Bulleted list', editor.isActive('bulletList'), () => chain().toggleBulletList().run())}
        {btn('Numbered list', editor.isActive('orderedList'), () => chain().toggleOrderedList().run())}
        {btn('Quote', editor.isActive('blockquote'), () => chain().toggleBlockquote().run())}
        <Popover label="Selection" className="editor-selection-actions">
        <button type="button" disabled={selectionBlocked!==null} onClick={()=>explain()}>Explain selection</button>
        <button type="button" disabled={selectionBlocked!==null} onClick={()=>capture()}>Add to story…</button>
        <button type="button" data-action="create-lore-from-selection" aria-keyshortcuts="Control+Shift+L" disabled={selectionBlocked !== null} title={selectionBlocked ?? 'Create a lore entry from the selected text (Ctrl+Shift+L)'}
          onClick={() => startRef.current('create')}>Create lore from selection</button>
        <button type="button" data-action="append-selection-to-lore" aria-keyshortcuts="Control+Shift+K" disabled={selectionBlocked !== null} title={selectionBlocked ?? 'Append the selected text to a lore entry (Ctrl+Shift+K)'}
          onClick={() => startRef.current('append')}>Append selection to lore…</button>
        </Popover>
        <button type="button" disabled={!editor.can().undo()} onClick={() => chain().undo().run()}>Undo</button>
        <button type="button" disabled={!editor.can().redo()} onClick={() => chain().redo().run()}>Redo</button>
        <Popover label="Page tone" className="editor-tone-control">
          <PageToneField id="writer-page-tone" theme={pageTone.theme} onChange={theme => { void pageTone.setTheme(theme); }}/>
        </Popover>
      </div>
      {pageTone.error && <p className="error action-note" role="alert">The page tone could not be saved. {pageTone.error}</p>}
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
      {note && (
        <p className="action-note" role="status" data-testid="selection-note">
          {note.text}{' '}
          {note.loreId && <button type="button" className="secondary" data-action="open-created-lore" onClick={() => onOpenLore?.(note.loreId!)}>Open lore entry</button>}
          <button type="button" className="secondary" onClick={() => setNote(null)}>Dismiss</button>
        </p>
      )}
      <MentionPanel editor={editor} context={lore} onOpen={(id) => onOpenLore?.(id)} editRequest={editRequest} onReplace={onReplace} />
      <div className="editor-scroll pp-page-tone" data-page-tone={pageTone.theme}>
        <EditorContent editor={editor} />
      </div>
      <footer className="doc-status" aria-label="Document status">
        <span className="muted word-count" data-testid="word-count">{words.toLocaleString()} {words === 1 ? 'word' : 'words'}</span>
        <span className={`save-state save-${controller.state}`} role="status" data-save-state={controller.state}>{SAVE_LABEL[controller.state]}</span>
      </footer>
      {suggest && <MentionSuggestList view={suggest} onPick={(item) => { chooseSuggestion(editor.view, item); }} />}
      {menu && (
        <div ref={menuRef} className="selection-menu" role="menu" aria-label="Selection actions" style={{ left: Math.min(menu.x, window.innerWidth - 280), top: Math.max(8,Math.min(menu.y, window.innerHeight - 190)) }} data-testid="selection-menu"
          onKeyDown={(e) => {
            const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus(); }
            else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); setMenu(null); editor.commands.focus(); }
          }}>
          <button type="button" role="menuitem" data-action="menu-explain-selection" onClick={()=>explain(menu.selection)}>Explain selection</button>
          <button type="button" role="menuitem" data-action="menu-add-to-story" onClick={()=>capture(menu.selection)}>Add to story…</button>
          <button type="button" role="menuitem" data-action="menu-create-lore" onClick={() => startRef.current('create')}>Create lore from selection…</button>
          <button type="button" role="menuitem" data-action="menu-append-lore" onClick={() => startRef.current('append')}>Append selection to lore…</button>
        </div>
      )}
      {action?.kind === 'create' && <CreateLoreDialog projectId={projectId} action={action.act} onClose={closeAction} onDone={(r, o) => void finishAction(action, r, o.asMention)} />}
      {action?.kind === 'append' && <AppendLoreDialog projectId={projectId} action={action.act} onClose={closeAction} onDone={(r) => void finishAction(action, r, false)} />}
    </div>
  );
}
