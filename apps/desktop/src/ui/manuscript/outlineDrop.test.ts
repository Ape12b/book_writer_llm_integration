// Refinement task 9 (NF-08): the drop-target -> existing-command mapping. The first part is pure; the second applies every produced plan with the
// REAL repositories (SQLite) and checks the stored result, so a wrong index convention cannot hide behind the pure expectations.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { orderManuscript, type EditorDoc } from '@nocturne/domain';
import { openStore, type Store } from '@nocturne/storage';
import { buildModel, currentSlot, describeNow, describeSlot, planDrop, planSlot, slotAnchor, slotsFor, type DropTarget, type OutlineModel, type Place } from './outlineDrop';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const text = (t: string): EditorDoc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** Prologue, Act I (Chapter 1 with Scene 1 and Scene 2, Chapter 2), Interlude, Act II (Chapter 3), Epilogue. Built with the existing commands only. */
function book() {
  const dir = mkdtempSync(join(tmpdir(), 'nocturne-drop-'));
  dirs.push(dir);
  const store: Store = openStore(join(dir, 'data'));
  stores.push(store);
  const created = store.projects.create({ title: 'Book' });
  const pid = created.project.id;
  const ids = new Map<string, string>();
  const mk = (title: string, kind: 'chapter' | 'scene' = 'chapter', parent: string | null = null, actId: string | null = null) => {
    const d = store.documents.create({ projectId: pid, kind, parentId: parent ? ids.get(parent)! : null, actId, title, editorJson: text(title) });
    ids.set(title, d.id);
    return d.id;
  };
  store.documents.rename(created.firstDocumentId, 'Prologue');
  ids.set('Prologue', created.firstDocumentId);
  const act1 = store.acts.create(pid, 'Act I');
  ids.set('Act I', act1.id);
  mk('Chapter 1', 'chapter', null, act1.id); mk('Scene 1', 'scene', 'Chapter 1'); mk('Scene 2', 'scene', 'Chapter 1'); mk('Chapter 2', 'chapter', null, act1.id);
  mk('Interlude');
  const act2 = store.acts.create(pid, 'Act II');
  ids.set('Act II', act2.id);
  mk('Chapter 3', 'chapter', null, act2.id);
  mk('Epilogue');
  const model = () => buildModel(store.documents.outline(pid), store.acts.list(pid));
  const id = (t: string) => ids.get(t)!;
  /** The manuscript as one readable list: acts as "[Act I]", scenes indented. */
  const order = () => orderManuscript(store.documents.outline(pid), store.acts.list(pid)).map((e) => (e.type === 'act' ? `[${e.act.title}]` : e.doc.kind === 'scene' ? `  ${e.doc.title}` : e.doc.title));
  /** Applies a plan through the same command the UI calls. */
  const apply = (p: ReturnType<typeof planDrop>) => {
    if (!p.ok) throw new Error(p.reason);
    if (p.command === 'act:reorder') store.acts.reorder(p.args.id, p.args.expectedRevision, p.args.index);
    else store.documents.move(p.args.id, p.args.parentId, p.args.index, p.args.actId);
  };
  return { store, pid, model, id, order, apply };
}
const START = ['Prologue', '[Act I]', 'Chapter 1', '  Scene 1', '  Scene 2', 'Chapter 2', 'Interlude', '[Act II]', 'Chapter 3', 'Epilogue'];
const drop = (id: string, place: Place): DropTarget => ({ id, place });

describe('drop target -> command (pure)', () => {
  it('maps the Prologue / Act I / Interlude / Act II / Epilogue examples to the existing commands', () => {
    const b = book();
    const m = b.model();
    expect(b.order()).toEqual(START);
    // Act II before Act I: act:reorder to the top-level index of the target, with the act's revision.
    const p1 = planDrop(m, b.id('Act II'), drop(b.id('Act I'), 'before'));
    expect(p1).toMatchObject({ ok: true, noop: false, command: 'act:reorder', args: { id: b.id('Act II'), index: 1, expectedRevision: m.nodes.get(b.id('Act II'))!.revision } });
    // Interlude before Act I (between Prologue and Act I): document:move to top-level slot 1, out of any act.
    expect(planDrop(m, b.id('Interlude'), drop(b.id('Act I'), 'before'))).toMatchObject({ ok: true, command: 'document:move', args: { id: b.id('Interlude'), parentId: null, index: 1, actId: null } });
    // The Epilogue after Act II: the end of the top level.
    expect(planDrop(m, b.id('Epilogue'), drop(b.id('Act II'), 'after'))).toMatchObject({ ok: true, noop: true });
    // Chapter 1 into Act II: the end of Act II's chapters.
    expect(planDrop(m, b.id('Chapter 1'), drop(b.id('Act II'), 'into'))).toMatchObject({ ok: true, command: 'document:move', args: { id: b.id('Chapter 1'), parentId: null, index: 1, actId: b.id('Act II') } });
    // Chapter 2 before Chapter 1 within Act I.
    expect(planDrop(m, b.id('Chapter 2'), drop(b.id('Chapter 1'), 'before'))).toMatchObject({ ok: true, args: { index: 0, actId: b.id('Act I') } });
    // Chapter 2 after Chapter 1 is where it is: nothing to send.
    expect(planDrop(m, b.id('Chapter 2'), drop(b.id('Chapter 1'), 'after'))).toMatchObject({ ok: true, noop: true });
    // A chapter out of an act to the top level, before the Epilogue.
    expect(planDrop(m, b.id('Chapter 3'), drop(b.id('Epilogue'), 'before'))).toMatchObject({ ok: true, args: { id: b.id('Chapter 3'), parentId: null, index: 4, actId: null } });
    // Scene 2 before Scene 1; Scene 1 into Chapter 3 (end); Scene 1 between scenes of another chapter.
    expect(planDrop(m, b.id('Scene 2'), drop(b.id('Scene 1'), 'before'))).toMatchObject({ ok: true, command: 'document:move', args: { id: b.id('Scene 2'), parentId: b.id('Chapter 1'), index: 0 } });
    expect(planDrop(m, b.id('Scene 1'), drop(b.id('Chapter 3'), 'into'))).toMatchObject({ ok: true, args: { id: b.id('Scene 1'), parentId: b.id('Chapter 3'), index: 0 } });
    expect(planDrop(m, b.id('Scene 1'), drop(b.id('Chapter 1'), 'into'))).toMatchObject({ ok: true, noop: false, args: { parentId: b.id('Chapter 1'), index: 1 } });
  });

  it('refuses invalid targets with a reason and never produces a command', () => {
    const b = book();
    const m = b.model();
    const cases: [string, DropTarget, RegExp][] = [
      ['Act II', drop(b.id('Act I'), 'into'), /act cannot go inside another act/i],
      ['Act II', drop(b.id('Chapter 1'), 'before'), /act cannot go inside another act/i],
      ['Act I', drop(b.id('Chapter 1'), 'after'), /inside itself/i],
      ['Act I', drop(b.id('Scene 1'), 'before'), /inside itself/i],
      ['Act II', drop(b.id('Scene 1'), 'before'), /among scenes/i],
      ['Interlude', drop(b.id('Scene 1'), 'after'), /among scenes/i],
      ['Interlude', drop(b.id('Epilogue'), 'into'), /inside a chapter/i],
      ['Chapter 1', drop(b.id('Scene 1'), 'after'), /inside its own scene/i],
      ['Scene 1', drop(b.id('Act I'), 'before'), /top level or in an act/i],
      ['Scene 1', drop(b.id('Epilogue'), 'before'), /stay inside a chapter/i],
      ['Scene 1', drop(b.id('Chapter 3'), 'after'), /stay inside a chapter/i]
    ];
    for (const [dragged, target, reason] of cases) {
      const p = planDrop(m, b.id(dragged), target);
      expect(p.ok, `${dragged} -> ${target.place} ${m.nodes.get(target.id)?.title}`).toBe(false);
      expect(!p.ok && p.reason).toMatch(reason);
    }
    expect(planDrop(m, 'missing', drop(b.id('Act I'), 'before'))).toMatchObject({ ok: false });
    expect(planSlot(m, b.id('Scene 1'), { kind: 'top', index: 0 })).toMatchObject({ ok: false });
    expect(planSlot(m, b.id('Act I'), { kind: 'act', actId: b.id('Act II'), index: 0 })).toMatchObject({ ok: false });
  });

  it('describes positions for the live region', () => {
    const b = book();
    const m = b.model();
    expect(describeNow(m, b.id('Interlude'))).toBe('Interlude, after Act I, slot 3 of 5');
    expect(describeSlot(m, b.id('Interlude'), { kind: 'top', index: 0 })).toBe('Interlude, at the start of the book, slot 1 of 5');
    expect(describeSlot(m, b.id('Chapter 3'), { kind: 'act', actId: b.id('Act I'), index: 1 })).toBe('Chapter 3, in Act I, after Chapter 1, chapter 2 of 3');
    expect(describeSlot(m, b.id('Scene 2'), { kind: 'chapter', chapterId: b.id('Chapter 2'), index: 0 })).toBe('Scene 2, in Chapter 2, at the start of the chapter, scene 1 of 1');
  });

  it('lists the keyboard slots in screen order, starting from the current one, and gives each an indicator anchor', () => {
    const b = book();
    const m = b.model();
    const title = (id: string) => m.nodes.get(id)!.title;
    const text = (s: ReturnType<typeof slotsFor>[number]) => describeSlot(m, b.id('Interlude'), s);
    const slots = slotsFor(m, b.id('Interlude'));
    // top 0 (Prologue after? start), top 1 (before Act I), act I inside slots, top 2 (after Act I) = current ...
    expect(slots.map(text)).toEqual([
      'Interlude, at the start of the book, slot 1 of 5',
      'Interlude, after Prologue, slot 2 of 5',
      'Interlude, in Act I, at the start of the act, chapter 1 of 3',
      'Interlude, in Act I, after Chapter 1, chapter 2 of 3',
      'Interlude, in Act I, after Chapter 2, chapter 3 of 3',
      'Interlude, after Act I, slot 3 of 5',
      'Interlude, in Act II, at the start of the act, chapter 1 of 2',
      'Interlude, in Act II, after Chapter 3, chapter 2 of 2',
      'Interlude, after Act II, slot 4 of 5',
      'Interlude, after Epilogue, slot 5 of 5'
    ]);
    expect(slots.findIndex((s) => JSON.stringify(s) === JSON.stringify(currentSlot(m, b.id('Interlude'))))).toBe(5);
    expect(slotAnchor(m, b.id('Interlude'), slots[5]!)).toEqual({ id: b.id('Act II'), place: 'before' });
    expect(slotAnchor(m, b.id('Interlude'), slots[8]!)).toEqual({ id: b.id('Epilogue'), place: 'before' });
    expect(slotAnchor(m, b.id('Interlude'), slots[9]!)).toEqual({ id: b.id('Epilogue'), place: 'after' });
    expect(title(b.id('Epilogue'))).toBe('Epilogue');
    // An empty act is reachable with "into".
    expect(slotAnchor(m, b.id('Chapter 3'), { kind: 'act', actId: b.id('Act II'), index: 0 })).toEqual({ id: b.id('Act II'), place: 'into' });
    // Scenes only see chapter slots.
    expect(slotsFor(m, b.id('Scene 1')).every((s) => s.kind === 'chapter')).toBe(true);
  });
});

describe('plans applied with the real commands', () => {
  it('act with its chapters, an interlude between acts, a chapter into an act, a scene between chapters', () => {
    const b = book();
    b.apply(planDrop(b.model(), b.id('Act II'), drop(b.id('Act I'), 'before')));
    expect(b.order()).toEqual(['Prologue', '[Act II]', 'Chapter 3', '[Act I]', 'Chapter 1', '  Scene 1', '  Scene 2', 'Chapter 2', 'Interlude', 'Epilogue']);
    b.apply(planDrop(b.model(), b.id('Interlude'), drop(b.id('Act I'), 'before')));
    expect(b.order()).toEqual(['Prologue', '[Act II]', 'Chapter 3', 'Interlude', '[Act I]', 'Chapter 1', '  Scene 1', '  Scene 2', 'Chapter 2', 'Epilogue']);
    b.apply(planDrop(b.model(), b.id('Epilogue'), drop(b.id('Act II'), 'into')));
    expect(b.order()).toEqual(['Prologue', '[Act II]', 'Chapter 3', 'Epilogue', 'Interlude', '[Act I]', 'Chapter 1', '  Scene 1', '  Scene 2', 'Chapter 2']);
    b.apply(planDrop(b.model(), b.id('Scene 2'), drop(b.id('Chapter 3'), 'into')));
    expect(b.order()).toEqual(['Prologue', '[Act II]', 'Chapter 3', '  Scene 2', 'Epilogue', 'Interlude', '[Act I]', 'Chapter 1', '  Scene 1', 'Chapter 2']);
    b.apply(planDrop(b.model(), b.id('Scene 2'), drop(b.id('Scene 1'), 'before')));
    expect(b.order()).toEqual(['Prologue', '[Act II]', 'Chapter 3', 'Epilogue', 'Interlude', '[Act I]', 'Chapter 1', '  Scene 2', '  Scene 1', 'Chapter 2']);
  });

  it('random drops (6 seeds x 200 tries): the item ends where planned, every other item keeps its relative order, nothing is lost', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const b = book();
      const r = rng(seed);
      let applied = 0;
      for (let step = 0; step < 200; step++) {
        const m: OutlineModel = b.model();
        const all = [...m.nodes.keys()];
        const dragged = all[Math.floor(r() * all.length)]!;
        const target = drop(all[Math.floor(r() * all.length)]!, (['before', 'after', 'into'] as const)[Math.floor(r() * 3)]!);
        const p = planDrop(m, dragged, target);
        if (!p.ok || p.noop) continue;
        const before = b.order();
        b.apply(p);
        applied++;
        const after = b.model();
        expect(currentSlot(after, dragged), `seed ${seed} step ${step}`).toEqual(p.slot);
        expect(b.order().slice().sort(), `seed ${seed} step ${step}: nothing lost or duplicated`).toEqual(before.slice().sort());
        // Items that were not moved keep their relative order within the whole top level and within every list.
        expect(listsWithout(after, dragged), `seed ${seed} step ${step}: others keep their relative order`).toEqual(listsWithout(m, dragged));
      }
      expect(applied).toBeGreaterThan(20);
    }
  }, 60_000);
});

/** Every list (top level, each act's chapters, each chapter's scenes) without the moved item, to compare relative order before and after. */
function listsWithout(m: OutlineModel, id: string): Record<string, string[]> {
  const out: Record<string, string[]> = { top: m.top.map((t) => t.id).filter((x) => x !== id) };
  for (const [k, v] of m.actChapters) out['act:' + k] = v.filter((x) => x !== id);
  for (const [k, v] of m.chapterScenes) out['chapter:' + k] = v.filter((x) => x !== id);
  return out;
}