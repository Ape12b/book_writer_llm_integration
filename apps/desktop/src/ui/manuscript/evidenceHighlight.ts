// Landing on a mention in the Writing Hall (NF-02, refinement task 18). The evidence resolver gives a block id and offsets in the TEXT of that block
// (packages/domain `mentionTextBlocks`: text, hard break = "\n", a lore mention = its written text, any other inline atom = one character). This file
// turns those offsets into ProseMirror positions and draws a highlight that is NOT a selection: nothing is selected, so a stray key cannot replace the
// passage. The highlight is a decoration; it never enters the document, the undo history or the saved text.
//
// Safety rule: the words found at the computed range must equal the quote the resolver found in the saved document. If the editor's text differs (for
// example unsaved edits), no range is returned and the caller says so; a wrong place is never highlighted.
import { Extension } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { MENTION_NODE_TYPE } from '@nocturne/domain';
import { leafText } from './loreMention';

export interface HitRange { from: number; to: number }

const hitKey = new PluginKey<HitRange | null>('evidenceHit');

/** Sets or clears (null) the highlight. One transaction; not added to the undo history. */
export function setEvidenceHit(view: EditorView, range: HitRange | null): void {
  view.dispatch(view.state.tr.setMeta(hitKey, range ?? 'clear').setMeta('addToHistory', false));
}

export const EvidenceHighlight = Extension.create({
  name: 'evidenceHighlight',
  addProseMirrorPlugins() {
    return [new Plugin<HitRange | null>({
      key: hitKey,
      state: {
        init: () => null,
        apply(tr, old) {
          const meta = tr.getMeta(hitKey) as HitRange | 'clear' | undefined;
          if (meta) return meta === 'clear' ? null : { from: meta.from, to: meta.to };
          if (!old) return null;
          if (!tr.docChanged) return old;
          const from = tr.mapping.map(old.from, 1), to = tr.mapping.map(old.to, -1);
          return to > from ? { from, to } : null;
        }
      },
      props: {
        decorations(state) {
          const r = hitKey.getState(state);
          return r && r.to <= state.doc.content.size ? DecorationSet.create(state.doc, [Decoration.inline(r.from, r.to, { class: 'evidence-hit', 'data-evidence-hit': 'true' })]) : null;
        },
        // The highlight is a pointer to a place, not state to keep: any click or key inside the text ends it.
        handleDOMEvents: {
          mousedown: (view) => { if (hitKey.getState(view.state)) setEvidenceHit(view, null); return false; },
          keydown: (view) => { if (hitKey.getState(view.state)) setEvidenceHit(view, null); return false; }
        }
      }
    })];
  }
});

/** The text block with this id (`attrs.id`) or, for `path-<i>.<j>` ids (blocks without a usable id), at that child-index path; with its start position. */
export function findTextBlock(doc: PMNode, blockId: string): { node: PMNode; pos: number } | null {
  if (blockId.startsWith('path-')) {
    const path = blockId.slice(5).split('.').map(Number);
    if (path.some((n) => !Number.isInteger(n) || n < 0)) return null;
    let node = doc;
    let pos = 0;
    for (const idx of path) {
      if (idx >= node.childCount) return null;
      let off = 0;
      for (let i = 0; i < idx; i++) off += node.child(i).nodeSize;
      pos = (node === doc ? 0 : pos + 1) + off;
      node = node.child(idx);
    }
    return node.isTextblock ? { node, pos } : null;
  }
  let found: { node: PMNode; pos: number } | null = null;
  doc.descendants((n, pos) => {
    if (found) return false;
    if (n.isTextblock) { if (n.attrs.id === blockId) found = { node: n, pos }; return false; }
    return true;
  });
  return found;
}

const unitLength = (n: PMNode): number => (n.isText ? n.text!.length : n.type.name === MENTION_NODE_TYPE ? String(n.attrs.text ?? '').length : 1);

/**
 * ProseMirror range of the text offsets [start, end) of a text block, or null when they do not map to whole text/atom boundaries
 * (an offset inside a mention atom cannot be highlighted partially) or when the words there are not `quote`.
 */
export function rangeInBlock(block: { node: PMNode; pos: number }, start: number, end: number, quote: string): HitRange | null {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
  let from = -1, to = -1;
  let t = 0;
  block.node.forEach((child, offset) => {
    const len = unitLength(child);
    const at = block.pos + 1 + offset;
    if (from < 0 && start >= t && start < t + len) {
      if (child.isText) from = at + (start - t);
      else if (start === t) from = at;
    }
    if (to < 0 && end > t && end <= t + len) {
      if (child.isText) to = at + (end - t);
      else if (end === t + len) to = at + child.nodeSize;
    }
    t += len;
  });
  if (from < 0 || to <= from) return null;
  const words = block.node.textBetween(from - block.pos - 1, to - block.pos - 1, '', leafText);
  return words === quote ? { from, to } : null;
}
