// The Astronomy Tower's module registry (NF-03, refinement task 19): the one extension point for views inside the Tower.
//
// A module is a tab: an id, a label, a component and an availability rule. The Tower workspace lists whatever is registered; it knows nothing about a
// particular module. The built-in modules are Words and Lore usage (`builtinModules.tsx`).
//
// FUTURE MODULES (NF-11 relationship graphs, NF-12 temporal analysis; both DEFERRED, nothing is registered for them and no placeholder is shown):
// a later module lives in its own folder, imports `towerRegistry` from `./registry` in ITS entry file and calls `register({...})`. The dependency points
// one way: a graph or temporal module may import the analytics contracts in `@nocturne/domain` (counting, mention index, evidence resolver) and
// `evidenceNav`; the analytics code (this folder, `packages/domain` analytics files, `packages/storage` count/mention files) never imports a graph or
// temporal module. `modules.test.ts` fails when a file of this folder imports one. Co-mention does not establish a story relationship (NF-11 AC2).
//
// Pure: only a type import of React's component type; no storage, IPC or UI code.
import type { ComponentType } from 'react';

/** What the Tower tells a module about where it is shown. */
export interface TowerModuleProps {
  projectId: string;
  projectTitle: string;
  go(path: string): void;
}

export interface TowerAvailability { available: boolean; /** Said to the user when the module cannot be used. */ reason?: string }

/** Facts the Tower knows when it decides whether a module can be used. */
export interface TowerContext { projectId: string }

export interface TowerModule {
  /** Stable lowercase id, 2 to 32 characters of a-z, 0-9 and `-`. Saved in the workspace state as the selected tab. */
  id: string;
  label: string;
  /** One sentence for the tab's description. */
  description: string;
  /** Lower comes first; ties are ordered by id. */
  order: number;
  available(ctx: TowerContext): TowerAvailability;
  component: ComponentType<TowerModuleProps>;
}

const ID = /^[a-z][a-z0-9-]{1,31}$/;

export class TowerModuleRegistry {
  private readonly modules = new Map<string, TowerModule>();

  /** Adds a module. A repeated id, a malformed id or an empty label is a programming error and throws; nothing is replaced silently. */
  register(module: TowerModule): void {
    if (!ID.test(module.id)) throw new Error(`Invalid Tower module id: ${JSON.stringify(module.id)}`);
    if (!module.label.trim()) throw new Error(`Tower module ${module.id} needs a label`);
    if (this.modules.has(module.id)) throw new Error(`Tower module already registered: ${module.id}`);
    this.modules.set(module.id, module);
  }

  unregister(id: string): boolean { return this.modules.delete(id); }

  get(id: string): TowerModule | undefined { return this.modules.get(id); }

  /** Registered modules in display order with their availability. A module whose availability check throws is listed unavailable, not dropped. */
  list(ctx: TowerContext): { module: TowerModule; availability: TowerAvailability }[] {
    return [...this.modules.values()]
      .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((module) => {
        let availability: TowerAvailability;
        try { availability = module.available(ctx); } catch { availability = { available: false, reason: 'This view could not check whether it can be used.' }; }
        return { module, availability };
      });
  }

  /** The tab to show: the wanted one if it is registered and available, else the first available one, else null. */
  resolveTab(wanted: string | null | undefined, ctx: TowerContext): string | null {
    const listed = this.list(ctx);
    const hit = listed.find((l) => l.module.id === wanted && l.availability.available);
    return hit?.module.id ?? listed.find((l) => l.availability.available)?.module.id ?? null;
  }
}
