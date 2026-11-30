import { describe, expect, it } from 'vitest';
import {
  allowedParents, allowedTargets, decideUndecidedDuplicates, diffStagingEdits, excludeItem, includeItem, mergeStagingEdits, moveItem,
  orderedStagingItems, reattachTarget, reclassifyItem, stagingItemsToApply, stagingTree, validateStagingPlan,
  type StagingItem
} from './index';

let n = 0;
function item(p: Partial<StagingItem> & Pick<StagingItem, 'id' | 'target'>): StagingItem {
  return {
    parentId: null, position: n++, kind: 'file', relativePath: `${p.id}.md`, sectionIndex: null, title: p.id, format: 'markdown', byteSize: 10,
    sourceHash: p.id.padEnd(64, '0'), wordCount: 3, preview: 'x', loreType: null, confidence: 'high', reason: { rule: 'classify.folder_keyword', text: 't' },
    exclusion: null, warnings: [], duplicateOf: [], duplicateResolution: null, sceneResolution: null, ...p
  };
}

/** Folder "Book" (chapter) with two scenes, a lore file with a known type, a lore file without one, and a note. */
function plan(): StagingItem[] {
  n = 0;
  return [
    item({ id: 'book', target: 'chapter', kind: 'folder', format: 'folder', sourceHash: null }),
    item({ id: 's1', target: 'scene', parentId: 'book' }),
    item({ id: 's2', target: 'scene', parentId: 'book' }),
    item({ id: 'hero', target: 'lore', loreType: 'character' }),
    item({ id: 'guild', target: 'lore', loreType: null }),
    item({ id: 'idea', target: 'note', confidence: 'low' }),
    item({ id: 'pic', target: 'excluded', format: 'unsupported', exclusion: { code: 'unsupported_format', message: 'no' } })
  ];
}
const codes = (items: StagingItem[]): string[] => validateStagingPlan({ items }).filter((i) => i.severity === 'error').map((i) => `${i.code}:${i.itemId}`);

describe('staging corrections', () => {
  it('a lore entry without a type blocks until one is chosen, custom included', () => {
    const items = plan();
    expect(codes(items)).toEqual(['lore_type_missing:guild']);
    expect(codes(reclassifyItem(items, 'guild', 'lore', 'custom'))).toEqual([]);
  });

  it('an item skipped as a duplicate is not checked for a type or a title', () => {
    const dupe = [{ kind: 'in-plan' as const, itemId: 'x', title: 'x' }];
    const items = plan().map((i) => (i.id === 'guild' ? { ...i, title: ' ', duplicateOf: dupe, duplicateResolution: 'skip' as const } : i));
    expect(codes(items)).toEqual([]);
  });

  it('reclassify refuses what an item cannot become', () => {
    const items = plan();
    expect(allowedTargets(items[5]!, items)).toEqual(['chapter', 'scene', 'lore', 'note', 'excluded']);
    expect(allowedTargets(items[6]!, items)).toEqual(['excluded']);
    expect(allowedTargets(items[0]!, items)).toEqual(['group', 'chapter', 'excluded']);
    expect(() => reclassifyItem(items, 'pic', 'note')).toThrow(/cannot be imported/);
    expect(codes(items.map((i) => (i.id === 'pic' ? { ...i, target: 'note' as const } : i)))).toContain('forced_exclusion:pic');
  });

  it('re-nesting a scene to the top level, or into a chapter, changes validity as the rules say', () => {
    const items = plan();
    const out = moveItem(items, 's2', null);
    expect(codes(out)).toEqual(['scene_without_chapter:s2', 'lore_type_missing:guild']);
    const back = moveItem(out, 's2', 'book');
    expect(codes(back)).toEqual(['lore_type_missing:guild']);
    // last child of the chapter, and positions stay unique among siblings
    const kids = stagingTree(back).filter((r) => r.item.parentId === 'book').map((r) => r.item.id);
    expect(kids).toEqual(['s1', 's2']);
    expect(new Set(back.filter((i) => i.parentId === 'book').map((i) => i.position)).size).toBe(2);
  });

  it('refuses to move an item into itself or its own descendant', () => {
    const items = plan();
    expect(() => moveItem(items, 'book', 's1')).toThrow(/inside itself/);
    expect(() => moveItem(items, 'book', 'book')).toThrow(/inside itself/);
    expect(() => moveItem(items, 's1', 'nowhere')).toThrow(/no longer exists/);
  });

  it('offers only sensible places to move to', () => {
    const items = [...plan(), item({ id: 'grp', target: 'group', kind: 'folder', format: 'folder', sourceHash: null })];
    const sceneParents = allowedParents(items, items[1]!).map((r) => r.item.id);
    expect(sceneParents).toEqual(['book', 'grp']);
    const chapterParents = allowedParents(items, items[0]!).map((r) => r.item.id);
    expect(chapterParents).toEqual(['grp']);
  });

  it('excluding a chapter excludes what is inside it, and including restores the proposal', () => {
    const items = plan();
    const ex = excludeItem(items, 'book');
    expect(ex.count).toBe(3);
    expect(ex.items.filter((i) => i.target === 'excluded').map((i) => i.id)).toEqual(['book', 's1', 's2', 'pic']);
    expect(codes(ex.items)).toEqual(['lore_type_missing:guild']);
    const back = includeItem(ex.items, items, 'book');
    expect(back.count).toBe(3);
    expect(back.items.map((i) => i.target)).toEqual(items.map((i) => i.target));
    // an item the builder had to exclude is never brought back
    expect(includeItem(ex.items, items, 'pic').count).toBe(0);
  });

  it('a skipped duplicate chapter needs a decision about its scenes, and reattach needs an existing chapter', () => {
    const items = plan().map((i) => (i.id === 'guild' ? { ...i, loreType: 'concept' as const } : i));
    const dup = items.map((i) => (i.id === 'book' ? { ...i, duplicateOf: [{ kind: 'project-title' as const, recordKind: 'document' as const, recordId: 'd1', title: 'Book', via: 'title' as const, documentKind: 'chapter' as const }], duplicateResolution: 'skip' as const } : i));
    expect(codes(dup)).toEqual(['scenes_of_skipped_chapter:book']);
    const skip = dup.map((i) => (i.id === 'book' ? { ...i, sceneResolution: 'skip' as const } : i));
    expect(codes(skip)).toEqual([]);
    expect(stagingItemsToApply({ items: skip }).map((i) => i.id)).toEqual(['hero', 'guild', 'idea']);
    const re = dup.map((i) => (i.id === 'book' ? { ...i, sceneResolution: 'reattach' as const } : i));
    expect(codes(re)).toEqual([]);
    expect(stagingItemsToApply({ items: re }).map((i) => i.id)).toEqual(['s1', 's2', 'hero', 'guild', 'idea']);
    expect(reattachTarget(re[0]!)).toEqual({ recordId: 'd1', title: 'Book' });
    // a duplicate that is only a Library original has no chapter to add the scenes to
    const lib = re.map((i) => (i.id === 'book' ? { ...i, duplicateOf: [{ kind: 'library-original' as const, itemId: 'x', title: 'Book', removed: false }] } : i));
    expect(codes(lib)).toEqual(['reattach_unavailable:book']);
    // a duplicate whose existing record is a scene is not a chapter either
    const sceneDup = re.map((i) => (i.id === 'book' ? { ...i, duplicateOf: [{ kind: 'project-title' as const, recordKind: 'document' as const, recordId: 'd2', title: 'Book', via: 'title' as const, documentKind: 'scene' as const }] } : i));
    expect(codes(sceneDup)).toEqual(['reattach_unavailable:book']);
  });

  it('bulk duplicate decisions only touch undecided included items', () => {
    const dupe = [{ kind: 'in-plan' as const, itemId: 'x', title: 'x' }];
    const items = plan().map((i) => (i.id === 'hero' ? { ...i, duplicateOf: dupe, duplicateResolution: 'keep' as const } : i.id === 'idea' ? { ...i, duplicateOf: dupe } : i.id === 'pic' ? { ...i, duplicateOf: dupe } : i));
    const out = decideUndecidedDuplicates(items, 'skip');
    expect(out.find((i) => i.id === 'hero')!.duplicateResolution).toBe('keep');
    expect(out.find((i) => i.id === 'idea')!.duplicateResolution).toBe('skip');
    expect(out.find((i) => i.id === 'pic')!.duplicateResolution).toBeNull();
  });
});

describe('the wire form of corrections', () => {
  it('diff then merge reproduces the corrected plan and nothing else', () => {
    const items = plan();
    const edited = moveItem(reclassifyItem(items, 'guild', 'lore', 'place'), 's1', null).map((i) => (i.id === 'idea' ? { ...i, title: 'Renamed' } : i));
    const edits = diffStagingEdits(items, edited);
    // Siblings of a moved item are renumbered, so a few more items than the ones the user touched may differ in position.
    expect(edits.map((e) => e.id)).toEqual(expect.arrayContaining(['guild', 'idea', 's1', 's2']));
    expect(edits.map((e) => e.id)).not.toContain('book');
    const merged = mergeStagingEdits(items, edits);
    expect(merged).toEqual(edited);
    expect(diffStagingEdits(items, items)).toEqual([]);
  });

  it('merge never takes a path, hash, format or reason from the renderer', () => {
    const items = plan();
    const evil = { ...items[3]!, relativePath: '../../secret.txt', sourceHash: 'f'.repeat(64), format: 'docx', title: 'ok' } as unknown as Record<string, unknown>;
    const merged = mergeStagingEdits(items, [evil]);
    expect(merged[3]!.relativePath).toBe('hero.md');
    expect(merged[3]!.sourceHash).toBe(items[3]!.sourceHash);
    expect(merged[3]!.format).toBe('markdown');
  });

  it('merge refuses unknown, repeated and wrongly typed corrections', () => {
    const items = plan();
    const ok = diffStagingEdits(items, items.map((i) => (i.id === 'idea' ? { ...i, title: 'x' } : i)))[0]!;
    expect(() => mergeStagingEdits(items, [{ ...ok, id: 'nope' }])).toThrow(/unknown item/);
    expect(() => mergeStagingEdits(items, [ok, ok])).toThrow(/repeated item/);
    expect(() => mergeStagingEdits(items, [{ ...ok, target: 'folder' }])).toThrow(/unknown target/);
    expect(() => mergeStagingEdits(items, [{ ...ok, loreType: 'dragon' }])).toThrow(/lore type/);
    expect(() => mergeStagingEdits(items, [{ ...ok, position: -1 }])).toThrow(/position/);
    expect(() => mergeStagingEdits(items, [{ ...ok, title: 'x'.repeat(5000) }])).toThrow(/title/);
    expect(() => mergeStagingEdits(items, 'nope')).toThrow(/not valid/);
    expect(() => mergeStagingEdits(items, new Array(50).fill(ok))).toThrow(/not valid/);
  });
});

describe('invariants under random corrections (seeded)', () => {
  it('ids never change, the tree stays a tree, and validation always answers', () => {
    let seed = 7;
    const rnd = (k: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
    for (let round = 0; round < 40; round++) {
      let items = plan();
      const ids = items.map((i) => i.id).sort();
      for (let step = 0; step < 25; step++) {
        const it = items[rnd(items.length)]!;
        try {
          switch (rnd(5)) {
            case 0: items = reclassifyItem(items, it.id, allowedTargets(it, items)[rnd(allowedTargets(it, items).length)]!, rnd(2) ? 'custom' : null); break;
            case 1: items = moveItem(items, it.id, rnd(3) === 0 ? null : items[rnd(items.length)]!.id); break;
            case 2: items = excludeItem(items, it.id).items; break;
            case 3: items = includeItem(items, plan(), it.id).items; break;
            default: items = items.map((i) => (i.id === it.id ? { ...i, title: `t${rnd(100)}` } : i));
          }
        } catch { /* a refused correction leaves the plan as it was */ }
        expect(items.map((i) => i.id).sort()).toEqual(ids);
        expect(orderedStagingItems(items)).toHaveLength(items.length);
        expect(() => validateStagingPlan({ items })).not.toThrow();
        // A merge of the diff always rebuilds the same plan.
        expect(mergeStagingEdits(plan(), diffStagingEdits(plan(), items))).toEqual(items);
      }
    }
  });
});
