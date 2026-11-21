/** Environment hooks, injected so lifecycle behaviour is testable without a browser. */
export interface ClockHost {
  requestFrame(cb: (nowMs: number) => void): number;
  cancelFrame(id: number): void;
  isHidden(): boolean;
  onVisibilityChange(cb: () => void): () => void;
}

export interface ClockState {
  paused: boolean;
  reducedMotion: boolean;
  speed: number;
  ready: boolean;
}

/**
 * One shared elapsed-time source for all scene layers. The frame loop only runs while time can
 * actually advance (ready, not paused, not reduced motion, page visible); otherwise nothing is scheduled.
 */
export class SceneClock {
  elapsed = 0;
  private state: ClockState = { paused: false, reducedMotion: false, speed: 1, ready: false };
  private frameId: number | null = null;
  private last: number | null = null;
  private unsubscribe: (() => void) | null = null;
  private disposed = false;
  /** Number of frame callbacks currently scheduled (0 or 1). Exposed for lifecycle tests. */
  get scheduled(): number {
    return this.frameId === null ? 0 : 1;
  }

  constructor(private readonly host: ClockHost, private readonly onFrame: (elapsed: number, state: ClockState) => void) {
    this.unsubscribe = host.onVisibilityChange(() => {
      this.last = null;
      this.sync();
    });
  }

  get running(): boolean {
    const s = this.state;
    return !this.disposed && s.ready && !s.paused && !s.reducedMotion && !this.host.isHidden();
  }

  update(patch: Partial<ClockState>): void {
    this.state = { ...this.state, ...patch };
    this.onFrame(this.state.reducedMotion ? 0 : this.elapsed, this.state); // always show the current frame immediately
    this.sync();
  }

  private sync(): void {
    if (this.running) {
      if (this.frameId === null) {
        this.last = null;
        this.frameId = this.host.requestFrame(this.tick);
      }
    } else if (this.frameId !== null) {
      this.host.cancelFrame(this.frameId);
      this.frameId = null;
    }
  }

  private tick = (now: number): void => {
    this.frameId = null;
    if (!this.running) return;
    const dt = this.last === null ? 0 : Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.elapsed += dt * this.state.speed;
    this.onFrame(this.elapsed, this.state);
    this.frameId = this.host.requestFrame(this.tick);
  };

  dispose(): void {
    this.disposed = true;
    if (this.frameId !== null) this.host.cancelFrame(this.frameId);
    this.frameId = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}

export const browserHost: ClockHost = {
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  isHidden: () => document.hidden,
  onVisibilityChange: (cb) => {
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  }
};