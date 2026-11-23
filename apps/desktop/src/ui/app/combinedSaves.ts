import { drafts } from '../lore/registry';
import { readerFlush } from '../reader/registry';
import { saves } from '../manuscript/registry';
import type { RegistrySnapshot } from '../manuscript/saveController';

/**
 * One save state for the whole window: manuscript documents (`saves`) and lore, notes and scene notes (`drafts`).
 * "Saved" only when both are saved; Save failed wins over everything else.
 */
let cache: { a: RegistrySnapshot; b: ReturnType<typeof drafts.getSnapshot>; value: RegistrySnapshot } | null = null;

export const combinedSaves = {
  subscribe(fn: () => void): () => void {
    const u1 = saves.subscribe(fn);
    const u2 = drafts.subscribe(fn);
    return () => { u1(); u2(); };
  },
  getSnapshot(): RegistrySnapshot {
    const a = saves.getSnapshot();
    const b = drafts.getSnapshot();
    if (cache && cache.a === a && cache.b === b) return cache.value;
    const states = [a.state, b.state].filter((s) => s !== 'idle');
    const state: RegistrySnapshot['state'] = states.length === 0 ? 'idle'
      : states.includes('failed') ? 'failed'
      : states.includes('saving') ? 'saving'
      : states.includes('dirty') ? 'dirty'
      : 'saved';
    const value = { state, unresolved: a.unresolved + b.unresolved, failed: a.failed + b.failed, tick: a.tick + b.tick };
    cache = { a, b, value };
    return value;
  },
  /** Saves everything pending, then reports how many records still have unsaved edits. */
  async flushAllAndCount(): Promise<number> {
    await Promise.all([saves.flushAll(), drafts.flushAll(), readerFlush.flushAll()]);
    return saves.unresolvedFor().length + drafts.unresolved().length;
  }
};
