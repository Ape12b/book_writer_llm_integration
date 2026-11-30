// React parts of the inline @ lore mention (NF-09): the suggestion listbox and the panel for a selected mention.
import { useEffect, useReducer, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { MAX_MENTION_TEXT, MENTION_NODE_TYPE, type ReplaceMode } from '@nocturne/domain';
import type { SuggestItem } from './mentionLogic';
import { presentMention } from './mentionLogic';
import { SUGGEST_LIST_ID, suggestOptionId, type LoreContext, type SuggestView } from './loreMention';

export function MentionSuggestList({ view, onPick }: { view: SuggestView; onPick(item: SuggestItem): void }) {
  // Opens below the cursor, or above it when there is no room below.
  const flip = view.bottom + 260 > window.innerHeight && view.top > 260;
  const style = { left: Math.max(8, Math.min(view.left, window.innerWidth - 340)), ...(flip ? { bottom: window.innerHeight - view.top + 4 } : { top: view.bottom + 4 }) };
  const selected = view.items[view.index];
  return (
    <>
      <ul id={SUGGEST_LIST_ID} role="listbox" aria-label="Lore entries to mention" className="mention-suggest" style={style} data-testid="mention-suggest">
        {view.items.map((it, i) => (
          <li key={it.key} id={suggestOptionId(i)} role="option" aria-selected={i === view.index} aria-label={it.description}
            data-surface={it.surface} data-kind={it.kind} data-lore-id={it.loreId}
            // The mouse never moves focus out of the text, so the typed @ stays where it is.
            onMouseDown={(e) => { e.preventDefault(); onPick(it); }}>
            <span className="mention-surface">{it.surface}</span>
            <span className="mention-meta">{it.kind === 'alias' ? `alias of ${it.title}` : it.typeLabel}</span>
          </li>
        ))}
      </ul>
      <div className="sr-only" role="status" aria-live="polite">{view.items.length} matching lore {view.items.length === 1 ? 'entry' : 'entries'}{selected ? `. ${selected.description}` : ''}</div>
    </>
  );
}

/** The mention that is selected as a whole (arrow keys or a click select it), with its metadata and the two actions on it. */
export function MentionPanel({ editor, context, onOpen, editRequest, onReplace }: { editor: Editor; context: LoreContext; onOpen(loreId: string): void; editRequest: number; onReplace?(loreId: string, loreTitle: string, mode: ReplaceMode): void }) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => context.subscribe(bump), [context]);
  const sel = editor.state.selection;
  const node = sel instanceof NodeSelection && sel.node.type.name === MENTION_NODE_TYPE ? sel.node : null;
  const pos = node ? sel.from : -1;
  const text = node ? String(node.attrs.text) : '';
  const loreId = node ? String(node.attrs.loreId) : '';

  // Another mention (or none) selected: leave edit mode.
  useEffect(() => { setEditing(false); setProblem(null); }, [pos]);
  // F2 on a selected mention opens the editor for its written text.
  useEffect(() => { if (editRequest > 0 && node) { setDraft(text); setEditing(true); } }, [editRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editing) { input.current?.focus(); input.current?.select(); } }, [editing]);

  if (!node) return null;
  const pres = presentMention({ loreId, text }, context.lookup);

  const apply = (): void => {
    const next = draft.trim();
    if (next === '') { setProblem('The written text cannot be empty.'); return; }
    if (next.length > MAX_MENTION_TEXT) { setProblem(`At most ${MAX_MENTION_TEXT} characters.`); return; }
    // Only the written text changes; the entry it points to (loreId) stays as it is.
    if (next !== text) {
      const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, text: next });
      editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
    }
    setEditing(false);
    editor.commands.focus();
  };

  return (
    <div role="group" aria-label="Lore mention" className="mention-panel" data-testid="mention-panel" data-lore-state={pres.state}>
      <span className="mention-panel-text">
        <strong data-testid="mention-panel-text">{text}</strong>{' '}
        <span className="muted" data-testid="mention-panel-state">{pres.tooltip}</span>
      </span>
      <button type="button" data-action="mention-open" disabled={!pres.openable} onClick={() => onOpen(loreId)}>Open lore entry</button>
      <button type="button" data-action="mention-edit" onClick={() => { setDraft(text); setEditing(true); }}>Edit written text</button>
      {onReplace && pres.state === 'live' && pres.canonicalTitle && (
        <>
          <button type="button" data-action="mention-use-canonical" onClick={() => onReplace(loreId, pres.canonicalTitle!, 'canonical')}>Use canonical name in manuscript…</button>
          <button type="button" data-action="mention-rename-text" onClick={() => onReplace(loreId, pres.canonicalTitle!, 'text')}>Rename text across manuscript…</button>
        </>
      )}
      {editing && (
        <form className="mention-edit" onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <label htmlFor="mention-edit-text">Written text (the lore entry stays the same)</label>
          <input id="mention-edit-text" ref={input} value={draft} maxLength={MAX_MENTION_TEXT} aria-invalid={problem ? 'true' : undefined} aria-describedby={problem ? 'mention-edit-problem' : undefined}
            onChange={(e) => { setDraft(e.target.value); setProblem(null); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); editor.commands.focus(); } }} />
          <button type="submit">Apply</button>
          <button type="button" onClick={() => { setEditing(false); editor.commands.focus(); }}>Cancel</button>
          {problem && <span id="mention-edit-problem" role="alert" className="error">{problem}</span>}
        </form>
      )}
    </div>
  );
}
