import type { EditorDoc, SaveReceipt } from '@nocturne/domain';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'failed';

export interface SaveFailure {
  code: string;
  message: string;
  /** True when main reported that the edit is held in the recovery journal. */
  recoverable: boolean;
  conflict: boolean;
}

export interface SaveRequest {
  id: string;
  expectedRevision: number;
  editorJson: EditorDoc;
}

export interface SaveDeps {
  save(req: SaveRequest): Promise<SaveReceipt>;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** Turns whatever a failed command threw into the facts the UI needs. */
export function describeFailure(err: unknown): SaveFailure {
  const safe = (err as { safe?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.safe;
  const code = safe?.code ?? 'STORAGE';
  return {
    code,
    message: safe?.message ?? (err instanceof Error ? err.message : 'Save failed'),
    recoverable: safe?.details?.recoverable === true,
    conflict: code === 'CONFLICT'
  };
}

/**
 * Autosave for one document. Edits are debounced, only one save is in flight, and edits made while a
 * save runs are saved right after it. "saved" is reported only when the save acknowledged by the main
 * process covers the newest edit. A failed save is never retried silently in a loop: it stays "failed"
 * until the next edit or an explicit retry.
 */
export class SaveController {
  state: SaveState = 'saved';
  failure: SaveFailure | null = null;
  receipt: SaveReceipt | null = null;
  /** Newest document content handed to the controller (null until the first edit). */
  latest: EditorDoc | null = null;

  private version = 0;
  private savedVersion = 0;
  private running: Promise<void> | null = null;
  private timer: unknown = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly documentId: string,
    readonly projectId: string,
    private revisionValue: number,
    private readonly deps: SaveDeps
  ) {}

  get revision(): number {
    return this.revisionValue;
  }
  get hasUnsaved(): boolean {
    return this.version !== this.savedVersion;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Records the newest content and schedules a save. */
  edit(doc: EditorDoc): void {
    this.latest = doc;
    this.version++;
    if (this.state !== 'saving') this.setState('dirty');
    this.clearTimer();
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      void this.persist();
    }, this.deps.debounceMs ?? 800);
  }

  /** Saves now if anything is unsaved, then waits for any in-flight save. Resolves after the attempt. */
  async flush(): Promise<void> {
    this.clearTimer();
    if (this.hasUnsaved) await this.persist();
    else if (this.running) await this.running;
  }

  /** Waits for a save that is already running; does not start one. */
  async settled(): Promise<void> {
    if (this.running) await this.running;
  }

  retry(): Promise<void> {
    return this.flush();
  }

  dispose(): void {
    this.clearTimer();
    this.listeners.clear();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }

  private setState(s: SaveState): void {
    this.state = s;
    for (const l of [...this.listeners]) l();
  }

  private persist(): Promise<void> {
    if (this.running) return this.running;
    const run = (async () => {
      while (this.hasUnsaved && this.latest) {
        const sent = this.version;
        this.setState('saving');
        try {
          const r = await this.deps.save({ id: this.documentId, expectedRevision: this.revisionValue, editorJson: this.latest });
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
    })().finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }
}

export interface RegistrySnapshot {
  /** 'idle' means no document has been edited in this session. */
  state: SaveState | 'idle';
  unresolved: number;
  failed: number;
  /** Bumped on every change so the snapshot identity only changes when something did. */
  tick: number;
}

/**
 * Process-wide set of document save controllers. It outlives editor components so that navigating
 * away (or switching project) never abandons an in-flight or failed save.
 */
export class SaveRegistry {
  private readonly map = new Map<string, { controller: SaveController; unsub: () => void }>();
  private readonly listeners = new Set<() => void>();
  private snapshot: RegistrySnapshot = { state: 'idle', unresolved: 0, failed: 0, tick: 0 };

  constructor(private readonly deps: SaveDeps) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): RegistrySnapshot => this.snapshot;

  get(documentId: string): SaveController | undefined {
    return this.map.get(documentId)?.controller;
  }

  /** The controller for a document, creating one from a freshly loaded revision when none holds unsaved edits. */
  open(documentId: string, projectId: string, loadedRevision: number): SaveController {
    const existing = this.map.get(documentId);
    if (existing && existing.controller.state !== 'saved') return existing.controller;
    if (existing) this.drop(documentId);
    const controller = new SaveController(documentId, projectId, loadedRevision, this.deps);
    const unsub = controller.subscribe(() => this.recompute());
    this.map.set(documentId, { controller, unsub });
    this.recompute();
    return controller;
  }

  drop(documentId: string): void {
    const e = this.map.get(documentId);
    if (!e) return;
    e.unsub();
    e.controller.dispose();
    this.map.delete(documentId);
    this.recompute();
  }

  /** Waits for in-flight saves of one document (or all), so a reload sees what was saved. */
  async settled(documentId?: string): Promise<void> {
    const list = documentId ? [this.get(documentId)] : [...this.map.values()].map((e) => e.controller);
    await Promise.all(list.map((c) => c?.settled()));
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.map.values()].map((e) => e.controller.flush()));
  }

  unresolvedFor(projectId?: string): SaveController[] {
    return [...this.map.values()].map((e) => e.controller)
      .filter((c) => c.state !== 'saved' && (!projectId || c.projectId === projectId));
  }

  private recompute(): void {
    const all = [...this.map.values()].map((e) => e.controller);
    const failed = all.filter((c) => c.state === 'failed').length;
    const unresolved = all.filter((c) => c.state !== 'saved').length;
    const state: RegistrySnapshot['state'] = all.length === 0 ? 'idle'
      : failed ? 'failed'
      : all.some((c) => c.state === 'saving') ? 'saving'
      : all.some((c) => c.state === 'dirty') ? 'dirty'
      : 'saved';
    this.snapshot = { state, unresolved, failed, tick: this.snapshot.tick + 1 };
    for (const l of [...this.listeners]) l();
  }
}
