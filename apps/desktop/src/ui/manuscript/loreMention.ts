// Inline @ lore mentions for the manuscript editor (NF-09, refinement task 11).
//
// The document node is the contract node of packages/domain/src/mentions.ts: `loreMention` with attrs exactly { loreId, text }, inline, atom,
// no content. `text` is the author's written wording and is the ONLY text the node contributes (editor text, saving, counts, exports,
// retrieval). The current lore title, alias list and target state are shown as metadata (tooltip, accessible label, panel) and never
// written into the document, so renaming, re-aliasing or deleting lore cannot change manuscript text.
//
// The @ suggestion is a small ProseMirror plugin (no extra dependency). It never converts plain text into mentions by itself: a mention is
// created only when the author picks a row.
import { Extension, Node as TipTapNode, mergeAttributes } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { MENTION_NODE_TYPE, loreLookup, buildLoreIndex, type LoreEntry, type LoreLookup } from '@nocturne/domain';
import { ATOM_CHAR, findTrigger, presentMention, suggestionItems, type MentionPresentation, type SuggestItem } from './mentionLogic';

export const SUGGEST_LIST_ID = 'lore-suggest-list';
export const suggestOptionId = (i: number): string => `lore-suggest-opt-${i}`;

// ---------------------------------------------------------------------------------------------------- lore of the project

/** What the editor knows about the project's lore: live entries (for suggestions and tooltips) and deleted ones (for the deleted state). */
export class LoreContext {
  private live: LoreEntry[] = [];
  private lookupFn: LoreLookup | null = null;
  private readonly listeners = new Set<() => void>();
  /** Set when the last read failed and nothing was ever read: mentions then claim nothing about their targets. */
  error: string | null = null;
  constructor(private readonly read: () => Promise<{ live: LoreEntry[]; deleted: LoreEntry[] }>) {}

  /** Null until the lore has been read once. A mention then says "checking" instead of wrongly saying "not found". */
  get lookup(): LoreLookup | null { return this.lookupFn; }
  get entries(): readonly LoreEntry[] { return this.live; }

  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private notify(): void { for (const fn of [...this.listeners]) fn(); }

  async refresh(): Promise<void> {
    try {
      const { live, deleted } = await this.read();
      this.live = live;
      this.lookupFn = loreLookup(buildLoreIndex([...live, ...deleted]));
      this.error = null;
    } catch (e) {
      // Keep what was known before; with nothing known, the state stays "unknown" (never "missing").
      this.error = e instanceof Error ? e.message : 'The lore could not be read.';
    }
    this.notify();
  }
}

// ---------------------------------------------------------------------------------------------------- text offsets

/** Text of a leaf node when the text of a block is read for offsets: a mention is its surface text, a hard break is a newline. */
export const leafText = (n: PMNode): string => (n.type.name === MENTION_NODE_TYPE ? String(n.attrs.text ?? '') : '\n');

/** Offset in the TEXT of the block (mention = surface text) of a ProseMirror offset inside that block. */
export const textOffsetIn = (parent: PMNode, parentOffset: number): number => parent.textBetween(0, parentOffset, '', leafText).length;

// ---------------------------------------------------------------------------------------------------- the node

export interface LoreMentionOptions { context: LoreContext; onOpen: (loreId: string) => void; /** F2 on a selected mention: edit its written text. */ onEdit: () => void }

export const LoreMention = TipTapNode.create<LoreMentionOptions>({
  name: MENTION_NODE_TYPE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,
  priority: 1000,

  addOptions() { return { context: new LoreContext(async () => ({ live: [], deleted: [] })), onOpen: () => undefined, onEdit: () => undefined }; },

  addAttributes() {
    return {
      loreId: { default: null, parseHTML: (el) => el.getAttribute('data-lore-id'), renderHTML: (a) => ({ 'data-lore-id': String(a.loreId ?? '') }) },
      text: { default: '', parseHTML: (el) => el.getAttribute('data-text') ?? el.textContent ?? '', renderHTML: (a) => ({ 'data-text': String(a.text ?? '') }) }
    };
  },

  parseHTML() { return [{ tag: 'span[data-lore-mention]' }]; },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-lore-mention': '', class: 'lore-mention' }, HTMLAttributes), String(node.attrs.text ?? '')];
  },

  /** Plain-text copy and `getText` give the written wording. */
  renderText({ node }) { return String(node.attrs.text ?? ''); },

  addKeyboardShortcuts() {
    // With a mention selected (arrow keys select an inline atom first), Enter opens its lore entry. The default Enter would
    // delete the selected node and split the paragraph, so it is always handled here.
    const open = (): boolean => {
      const sel = this.editor.state.selection;
      if (!(sel instanceof NodeSelection) || sel.node.type.name !== MENTION_NODE_TYPE) return false;
      const lookup = this.options.context.lookup;
      const p = presentMention({ loreId: String(sel.node.attrs.loreId), text: String(sel.node.attrs.text) }, lookup);
      if (p.openable) this.options.onOpen(String(sel.node.attrs.loreId));
      return true;
    };
    const edit = (): boolean => {
      const sel = this.editor.state.selection;
      if (!(sel instanceof NodeSelection) || sel.node.type.name !== MENTION_NODE_TYPE) return false;
      this.options.onEdit();
      return true;
    };
    return { Enter: open, 'Mod-Enter': open, F2: edit };
  },

  addNodeView() {
    const { context, onOpen } = this.options;
    return ({ node }) => {
      let current = node;
      let pres: MentionPresentation = presentMention({ loreId: '', text: '' }, null);
      const dom = document.createElement('span');
      dom.className = 'lore-mention';
      dom.contentEditable = 'false';
      dom.setAttribute('data-lore-mention', '');
      dom.setAttribute('aria-roledescription', 'lore mention');
      const render = (): void => {
        const loreId = String(current.attrs.loreId ?? '');
        const text = String(current.attrs.text ?? '');
        pres = presentMention({ loreId, text }, context.lookup);
        if (dom.textContent !== text) dom.textContent = text;
        dom.setAttribute('data-lore-id', loreId);
        dom.setAttribute('data-lore-state', pres.state);
        dom.setAttribute('data-tip', pres.tooltip); // shown by CSS on hover (a native title tooltip cannot be reviewed in a screenshot)
        dom.setAttribute('role', pres.openable ? 'link' : 'img');
        dom.setAttribute('aria-label', `${text}. ${pres.tooltip}${pres.openable ? ' Press Enter to open.' : ''}`);
      };
      // Plain click selects the mention (so its panel shows); Ctrl or Command + click opens the entry directly.
      dom.addEventListener('click', (e) => {
        if ((e.ctrlKey || e.metaKey) && pres.openable) { e.preventDefault(); onOpen(String(current.attrs.loreId)); }
      });
      const off = context.subscribe(render);
      render();
      return {
        dom,
        update(n) { if (n.type !== current.type) return false; current = n; render(); return true; },
        destroy() { off(); }
      };
    };
  }
});

// ---------------------------------------------------------------------------------------------------- the @ suggestion

interface SuggestState { active: boolean; from: number; to: number; query: string; items: SuggestItem[]; index: number; dismissedAt: number | null }
type SuggestMeta = { type: 'move'; delta: number } | { type: 'dismiss' } | { type: 'refresh' };
const suggestKey = new PluginKey<SuggestState>('loreSuggest');
const inactive = (dismissedAt: number | null = null): SuggestState => ({ active: false, from: 0, to: 0, query: '', items: [], index: 0, dismissedAt });

/** What the React list shows. Coordinates are viewport coordinates of the end of the typed query. */
export interface SuggestView { items: SuggestItem[]; index: number; query: string; left: number; top: number; bottom: number }

function detect(state: EditorState): { from: number; to: number; query: string } | null {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || !sel.empty) return null;
  const $from = sel.$from;
  if (!$from.parent.isTextblock) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, ATOM_CHAR);
  const t = findTrigger(before);
  return t ? { from: $from.start() + t.at, to: sel.from, query: t.query } : null;
}

export const isSuggestOpen = (state: EditorState): boolean => suggestKey.getState(state)?.active === true;

/** Editor element attributes while the suggestion list is open: the editor acts as the combobox that owns the listbox (ARIA 1.2). */
export function suggestAttributes(state: EditorState): Record<string, string> {
  const s = suggestKey.getState(state);
  if (!s?.active) return {};
  return {
    role: 'combobox', 'aria-expanded': 'true', 'aria-haspopup': 'listbox', 'aria-autocomplete': 'list',
    'aria-controls': SUGGEST_LIST_ID, 'aria-activedescendant': suggestOptionId(s.index)
  };
}

/** Replaces the typed "@query" with a mention whose text is exactly the chosen title or alias. Returns false when no list is open. */
export function chooseSuggestion(view: EditorView, item: SuggestItem): boolean {
  const s = suggestKey.getState(view.state);
  const type = view.state.schema.nodes[MENTION_NODE_TYPE];
  if (!s?.active || !type) return false;
  const node = type.create({ loreId: item.loreId, text: item.surface });
  // A separate undo step: undo removes the mention and gives back the typed "@query" text.
  const tr = closeHistory(view.state.tr).replaceWith(s.from, s.to, node);
  tr.setSelection(TextSelection.create(tr.doc, s.from + 1)).scrollIntoView();
  view.dispatch(tr);
  view.focus();
  return true;
}

export interface LoreSuggestOptions { context: LoreContext; onChange: (view: SuggestView | null) => void }

export const LoreSuggest = Extension.create<LoreSuggestOptions>({
  name: 'loreSuggest',
  priority: 1000,
  addOptions() { return { context: new LoreContext(async () => ({ live: [], deleted: [] })), onChange: () => undefined }; },

  addProseMirrorPlugins() {
    const { context, onChange } = this.options;
    return [
      new Plugin<SuggestState>({
        key: suggestKey,
        state: {
          init: () => inactive(),
          apply(tr, prev, _old, state) {
            const meta = tr.getMeta(suggestKey) as SuggestMeta | undefined;
            let dismissedAt = prev.dismissedAt === null ? null : tr.mapping.map(prev.dismissedAt);
            if (meta?.type === 'dismiss' && prev.active) dismissedAt = prev.from;
            if (!tr.docChanged && !tr.selectionSet && !meta) return prev;
            const found = detect(state);
            if (!found) return inactive(); // the @ is gone or the cursor left it: a dismissal ends
            if (dismissedAt === found.from) return inactive(dismissedAt);
            const items = suggestionItems(context.entries, found.query);
            if (items.length === 0) return inactive(dismissedAt);
            let index = prev.active && prev.query === found.query ? Math.min(prev.index, items.length - 1) : 0;
            if (meta?.type === 'move') index = (index + meta.delta + items.length) % items.length;
            return { active: true, from: found.from, to: found.to, query: found.query, items, index, dismissedAt };
          }
        },
        props: {
          handleKeyDown(view, event) {
            const s = suggestKey.getState(view.state);
            if (!s?.active || event.isComposing || view.composing) return false; // never take keys from an IME composition
            const send = (m: SuggestMeta): void => { view.dispatch(view.state.tr.setMeta(suggestKey, m)); };
            switch (event.key) {
              case 'ArrowDown': send({ type: 'move', delta: 1 }); return true;
              case 'ArrowUp': send({ type: 'move', delta: -1 }); return true;
              case 'Enter': case 'Tab': return chooseSuggestion(view, s.items[s.index]!);
              case 'Escape': event.stopPropagation(); send({ type: 'dismiss' }); return true; // the typed text stays as it is
              default: return false;
            }
          },
          handleDOMEvents: {
            blur(view) {
              if (suggestKey.getState(view.state)?.active) view.dispatch(view.state.tr.setMeta(suggestKey, { type: 'dismiss' } satisfies SuggestMeta));
              return false;
            }
          }
        },
        view(editorView) {
          let wasActive = false;
          let lastTrigger = -1;
          const push = (): void => {
            // The lore is read again the moment someone types an @ (once per @), so the rows are never older than that.
            const found = detect(editorView.state);
            if (!found) lastTrigger = -1;
            else if (found.from !== lastTrigger) { lastTrigger = found.from; void context.refresh(); }
            const s = suggestKey.getState(editorView.state);
            if (!s?.active) { if (wasActive) { wasActive = false; onChange(null); } return; }
            wasActive = true;
            const c = editorView.coordsAtPos(s.to);
            onChange({ items: s.items, index: s.index, query: s.query, left: c.left, top: c.top, bottom: c.bottom });
          };
          // When the lore arrives while an @ is typed, the rows are computed again.
          const off = context.subscribe(() => {
            if (detect(editorView.state)) editorView.dispatch(editorView.state.tr.setMeta(suggestKey, { type: 'refresh' } satisfies SuggestMeta));
          });
          push();
          return { update: push, destroy() { off(); onChange(null); } };
        }
      })
    ];
  }
});
