// Pointer drag and keyboard pick-up/move/drop for the Writing Hall outline (NF-08, refinement task 9).
// The hook only gathers input and shows where a drop would land. What a drop means is decided by `outlineDrop.ts`, and what it does is one of
// the existing commands, run by `commit` (ManuscriptView). Pointer events (not HTML5 drag and drop) are used so that Escape can cancel, the
// outline can scroll while dragging, injected test input behaves like a real pointer, and nothing depends on the OS drag image.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { describeSlot, planDrop, planSlot, resolveTarget, sameSlot, slotAnchor, slotsFor, currentSlot, type DropPlan, type DropTarget, type OutlineModel, type Slot } from './outlineDrop';

export type OkPlan = Extract<DropPlan, { ok: true }>;

export interface DragView {
  id: string;
  mode: 'pointer' | 'keyboard';
  x: number;
  y: number;
  target: DropTarget | null;
  /** Set when the target is refused; shown next to the pointer. */
  reason: string | null;
  /** What dropping here would do, for the ghost label and the keyboard hint. */
  label: string;
}

export interface DndOptions {
  model: OutlineModel;
  enabled: boolean;
  /** Runs the one existing command for a plan. Resolves after the outline reloaded (also when the command failed). */
  commit(plan: OkPlan, id: string): Promise<void>;
  /** Transient message for the polite live region (pick-up, arrow moves, cancel). */
  announce(text: string): void;
  /** Result message shown in the outline's status line (drop done, refused, unchanged). */
  notify(text: string): void;
}

const START_DISTANCE = 5;
const EDGE = 28;

export function useOutlineDnd(opts: DndOptions) {
  const o = useRef(opts);
  o.current = opts;
  const [drag, setDrag] = useState<DragView | null>(null);
  const active = useRef<{ cancel(): void } | null>(null);
  const suppressClick = useRef(false);

  const title = (id: string) => o.current.model.nodes.get(id)?.title ?? 'Item';

  const focusRow = useCallback((id: string) => {
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-drop-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: false }), 60);
  }, []);

  const finish = useCallback(async (plan: DropPlan, id: string) => {
    if (!plan.ok) { o.current.notify(`Not moved: ${plan.reason}`); return; }
    if (plan.noop) { o.current.notify(`“${title(id)}” stays where it is.`); return; }
    await o.current.commit(plan, id);
  }, []);

  // ---- pointer ----------------------------------------------------------------------------------------------------------------
  const hitTest = (x: number, y: number, dragId: string): DropTarget | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const row = el?.closest<HTMLElement>('[data-drop-id],[data-drop-tail]');
    if (!row) return null;
    if (row.dataset.dropTail) return { id: row.dataset.dropTail, place: 'after' };
    const id = row.dataset.dropId!;
    const kind = o.current.model.nodes.get(id)?.kind;
    const dragKind = o.current.model.nodes.get(dragId)?.kind;
    const r = row.getBoundingClientRect();
    const f = r.height > 0 ? (y - r.top) / r.height : 0.5;
    if (kind === 'act' || (kind === 'chapter' && dragKind === 'scene')) return f < 0.25 ? { id, place: 'before' } : f > 0.75 ? { id, place: 'after' } : { id, place: 'into' };
    return { id, place: f < 0.5 ? 'before' : 'after' };
  };

  const verdict = (dragId: string, target: DropTarget | null): Pick<DragView, 'reason' | 'label'> => {
    if (!target) return { reason: null, label: 'Drop on the outline to move' };
    const r = resolveTarget(o.current.model, dragId, target);
    if (!r.ok) return { reason: r.reason, label: r.reason };
    const p = planSlot(o.current.model, dragId, r.slot);
    return p.ok && p.noop ? { reason: null, label: 'Original position' } : { reason: null, label: describeSlot(o.current.model, dragId, r.slot) };
  };

  const onRowPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>, id: string) => {
    suppressClick.current = false;
    if (!o.current.enabled || e.button !== 0 || !e.isPrimary || active.current) return;
    // A finger scrolls the outline; only the grip at the left edge of a row starts a drag by touch.
    if (e.pointerType === 'touch' && e.clientX - e.currentTarget.getBoundingClientRect().left > 32) return;
    const sx = e.clientX, sy = e.clientY;
    const pid = e.pointerId;
    let started = false;
    let cancelled = false;
    let last = { x: sx, y: sy };
    let timer: number | null = null;

    const update = () => {
      if (!started || cancelled) return;
      const target = hitTest(last.x, last.y, id);
      setDrag({ id, mode: 'pointer', x: last.x, y: last.y, target, ...verdict(id, target) });
    };
    const scrollTick = () => {
      const nav = document.querySelector<HTMLElement>('nav.outline');
      if (!nav || !started || cancelled) return;
      const r = nav.getBoundingClientRect();
      const before = nav.scrollTop;
      if (last.y < r.top + EDGE) nav.scrollTop -= 14;
      else if (last.y > r.bottom - EDGE) nav.scrollTop += 14;
      if (nav.scrollTop !== before) update();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', abort, true);
      window.removeEventListener('keydown', key, true);
      if (timer !== null) window.clearInterval(timer);
      active.current = null;
    };
    const cancel = (announce: boolean) => {
      if (cancelled) return;
      cancelled = true;
      setDrag(null);
      if (announce && started) o.current.announce(`Move cancelled. “${title(id)}” stays where it was. Nothing changed.`);
      window.removeEventListener('keydown', key, true);
      if (timer !== null) { window.clearInterval(timer); timer = null; }
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid || cancelled) return;
      last = { x: ev.clientX, y: ev.clientY };
      if (!started) {
        if (Math.hypot(last.x - sx, last.y - sy) < START_DISTANCE) return;
        started = true;
        suppressClick.current = true;
        timer = window.setInterval(scrollTick, 40);
      }
      ev.preventDefault();
      update();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const wasCancelled = cancelled;
      stop();
      if (started) window.setTimeout(() => { suppressClick.current = false; }, 400); // the click that follows this release is swallowed
      if (!started || wasCancelled) { setDrag(null); return; }
      setDrag(null);
      const target = hitTest(ev.clientX, ev.clientY, id);
      if (!target) { o.current.notify(`“${title(id)}” was not moved: it was dropped outside the outline.`); return; }
      void finish(planDrop(o.current.model, id, target), id).finally(() => focusRow(id));
    };
    const abort = (ev: PointerEvent) => { if (ev.pointerId === pid) { cancel(true); stop(); } };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation(); // Escape must not also leave focus mode or close something else
      cancel(true);
    };
    active.current = { cancel: () => { cancel(true); stop(); } };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', abort, true);
    window.addEventListener('keydown', key, true);
  }, [finish, focusRow]);

  // ---- keyboard ---------------------------------------------------------------------------------------------------------------
  const kb = useRef<{ id: string; slot: Slot } | null>(null);
  const kbCleanup = useRef<(() => void) | null>(null);

  const showKb = (id: string, slot: Slot, lead: string) => {
    const m = o.current.model;
    const text = describeSlot(m, id, slot);
    const orig = sameSlot(slot, currentSlot(m, id));
    setDrag({ id, mode: 'keyboard', x: 0, y: 0, target: slotAnchor(m, id, slot), reason: null, label: text });
    o.current.announce(`${lead}${text}.${orig ? ' Original position.' : ''}`);
  };

  const endKb = useCallback(() => { kbCleanup.current?.(); kbCleanup.current = null; kb.current = null; setDrag(null); }, []);

  const pickUp = useCallback((id: string) => {
    if (!o.current.enabled || kb.current || active.current) return;
    const m = o.current.model;
    const cur = currentSlot(m, id);
    if (!cur) return;
    kb.current = { id, slot: cur };
    document.querySelector<HTMLElement>(`[data-drop-id="${CSS.escape(id)}"]`)?.focus();
    showKb(id, cur, `Picked up “${title(id)}”. Use Up and Down to choose a place, Space or Enter to drop, Escape to cancel. Now: `);
    const keydown = (ev: KeyboardEvent) => {
      const st = kb.current;
      if (!st) return;
      const slots = slotsFor(o.current.model, st.id);
      let idx = slots.findIndex((s) => sameSlot(s, st.slot));
      if (idx < 0) idx = Math.max(0, slots.findIndex((s) => sameSlot(s, currentSlot(o.current.model, st.id))));
      const handled = () => { ev.preventDefault(); ev.stopPropagation(); };
      const go = (to: number, edge: string) => {
        handled();
        if (to === idx || to < 0 || to >= slots.length) { o.current.announce(edge); return; }
        st.slot = slots[to]!;
        showKb(st.id, st.slot, '');
      };
      if (ev.key === 'ArrowUp') go(idx - 1, 'Already at the first place.');
      else if (ev.key === 'ArrowDown') go(idx + 1, 'Already at the last place.');
      else if (ev.key === 'Home') go(0, 'Already at the first place.');
      else if (ev.key === 'End') go(slots.length - 1, 'Already at the last place.');
      else if (ev.key === 'Escape') {
        handled();
        const t = title(st.id);
        endKb();
        o.current.announce(`Move cancelled. “${t}” stays where it was. Nothing changed.`);
        focusRow(st.id);
      } else if (ev.key === ' ' || ev.key === 'Enter') {
        handled();
        const { id: movedId, slot } = st;
        endKb();
        o.current.announce('');
        void finish(planSlot(o.current.model, movedId, slot), movedId).finally(() => focusRow(movedId));
      } else if (ev.key === 'Tab') {
        const t = title(st.id);
        endKb();
        o.current.announce(`Move cancelled. “${t}” stays where it was. Nothing changed.`);
      }
    };
    const keyup = (ev: KeyboardEvent) => { if (ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); } }; // no click from the Space that picked up or dropped
    // Clicking anywhere else abandons the move.
    const down = () => {
      const st = kb.current;
      if (!st) return;
      const t = title(st.id);
      endKb();
      o.current.announce(`Move cancelled. “${t}” stays where it was. Nothing changed.`);
    };
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('keyup', keyup, true);
    window.addEventListener('pointerdown', down, true);
    kbCleanup.current = () => {
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('pointerdown', down, true);
      window.setTimeout(() => window.removeEventListener('keyup', keyup, true), 300);
    };
  }, [finish, focusRow]);

  // Leaving the page area or unmounting never leaves a half-finished move behind.
  useEffect(() => () => { active.current?.cancel(); kbCleanup.current?.(); }, []);
  useEffect(() => { if (!opts.enabled) { active.current?.cancel(); if (kb.current) endKb(); } }, [opts.enabled, endKb]);

  const rowProps = (id: string) => ({
    'data-drop-id': id,
    'aria-describedby': 'outline-dnd-help',
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => onRowPointerDown(e, id),
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === ' ' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && o.current.enabled) { e.preventDefault(); pickUp(id); }
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLElement>) => { if (e.key === ' ') e.preventDefault(); },
    onClickCapture: (e: ReactMouseEvent<HTMLElement>) => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); } }
  });

  /** The value of `data-drop` for the list item of a row: where the indicator is drawn on it. */
  const dropAttr = (id: string): 'before' | 'after' | 'into' | 'invalid' | undefined => {
    if (!drag || !drag.target || drag.target.id !== id) return undefined;
    return drag.reason ? 'invalid' : drag.target.place;
  };

  return { drag, rowProps, pickUp, dropAttr, sourceMode: (id: string): 'pointer' | 'keyboard' | undefined => (drag?.id === id ? drag.mode : undefined) };
}
