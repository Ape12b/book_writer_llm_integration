import { describeFailure, type SaveFailure, type SaveState } from '../manuscript/saveController';

/** What the UI needs to show a draft's state, whatever kind of record it holds. */
export interface DraftView {
  readonly state: SaveState;
  readonly failure: SaveFailure | null;
  subscribe(fn: () => void): () => void;
  retry(): Promise<void>;
}

export interface DraftSave<V, R extends { revision: number }> {
  (value: V, expectedRevision: number): Promise<R>;
}

/**
 * Autosave for one lore entry, note or scene note. Same contract as the manuscript SaveController:
 * debounced, one save in flight, "saved" only after the main process acknowledged the newest edit, and a
 * failed save keeps the text (`latest`) and stays "failed" until the next edit or an explicit retry.
 */
export class DraftController<V, R extends { revision: number } = { revision: number }> {
  state: SaveState = 'saved';
  failure: SaveFailure | null = null;
  receipt: R | null = null;
  latest: V | null = null;

  private version = 0;
  private savedVersion = 0;
  private running: Promise<void> | null = null;
  private timer: unknown = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly key: string,
    readonly projectId: string,
    private revisionValue: number,
    private readonly saveFn: DraftSave<V, R>,
    private readonly opts: { debounceMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (h: unknown) => void } = {}
  ) {}

  get revision(): number { return this.revisionValue; }
  get hasUnsaved(): boolean { return this.version !== this.savedVersion; }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  edit(value: V): void {
    this.latest = value;
    this.version++;
    if (this.state !== 'saving') this.setState('dirty');
    this.clearTimer();
    const set = this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => { this.timer = null; void this.persist(); }, this.opts.debounceMs ?? 800);
  }

  async flush(): Promise<void> {
    this.clearTimer();
    if (this.hasUnsaved) await this.persist();
    else if (this.running) await this.running;
  }

  async settled(): Promise<void> {
    if (this.running) await this.running;
  }

  retry(): Promise<void> { return this.flush(); }

  dispose(): void {
    this.clearTimer();
    this.listeners.clear();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    (this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }

  private setState(s: SaveState): void {
    this.state = s;
    for (const l of [...this.listeners]) l();
  }

  private persist(): Promise<void> {
    if (this.running) return this.running;
    const run = (async () => {
      while (this.hasUnsaved && this.latest !== null) {
        const sent = this.version;
        this.setState('saving');
        try {
          const r = await this.saveFn(this.latest, this.revisionValue);
          this.revisionValue = r.revision;
          this.receipt = r;
          this.failure = null;
          this.savedVersion = sent;
        } catch (err) {
          this.failure = describeFailure(err);
          this.setState('failed');
          return;
        }
      }
      this.setState('saved');
    })().finally(() => { if (this.running === run) this.running = null; });
    this.running = run;
    return run;
  }
}

export interface DraftSnapshot { state: SaveState | 'idle'; unresolved: number; failed: number; tick: number }

interface AnyDraft {
  readonly key: string;
  readonly projectId: string;
  state: SaveState;
  hasUnsaved: boolean;
  subscribe(fn: () => void): () => void;
  flush(): Promise<void>;
  settled(): Promise<void>;
  dispose(): void;
}

/**
 * Process-wide set of draft controllers. It outlives the editor components, so switching tabs, entries,
 * rooms or projects never abandons an in-flight or failed save.
 */
export class DraftRegistry {
  private readonly map = new Map<string, { controller: AnyDraft; unsub: () => void }>();
  private readonly listeners = new Set<() => void>();
  private snapshot: DraftSnapshot = { state: 'idle', unresolved: 0, failed: 0, tick: 0 };

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): DraftSnapshot => this.snapshot;

  get<V, R extends { revision: number }>(key: string): DraftController<V, R> | undefined {
    return this.map.get(key)?.controller as DraftController<V, R> | undefined;
  }

  /** The controller for a record: the held one when it still has unsaved or failed edits, else a fresh one from the loaded revision. */
  open<V, R extends { revision: number }>(
    key: string, projectId: string, loadedRevision: number, save: DraftSave<V, R>
  ): DraftController<V, R> {
    const existing = this.map.get(key);
    if (existing && existing.controller.state !== 'saved') return existing.controller as DraftController<V, R>;
    if (existing) this.drop(key);
    const controller = new DraftController<V, R>(key, projectId, loadedRevision, save);
    const unsub = controller.subscribe(() => this.recompute());
    this.map.set(key, { controller, unsub });
    this.recompute();
    return controller;
  }

  drop(key: string): void {
    const e = this.map.get(key);
    if (!e) return;
    e.unsub();
    e.controller.dispose();
    this.map.delete(key);
    this.recompute();
  }

  async settled(): Promise<void> {
    await Promise.all([...this.map.values()].map((e) => e.controller.settled()));
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.map.values()].map((e) => e.controller.flush()));
  }

  unresolved(): string[] {
    return [...this.map.values()].filter((e) => e.controller.state !== 'saved').map((e) => e.controller.key);
  }

  private recompute(): void {
    const all = [...this.map.values()].map((e) => e.controller);
    const failed = all.filter((c) => c.state === 'failed').length;
    const unresolved = all.filter((c) => c.state !== 'saved').length;
    const state: DraftSnapshot['state'] = all.length === 0 ? 'idle'
      : failed ? 'failed'
      : all.some((c) => c.state === 'saving') ? 'saving'
      : all.some((c) => c.state === 'dirty') ? 'dirty'
      : 'saved';
    this.snapshot = { state, unresolved, failed, tick: this.snapshot.tick + 1 };
    for (const l of [...this.listeners]) l();
  }
}
