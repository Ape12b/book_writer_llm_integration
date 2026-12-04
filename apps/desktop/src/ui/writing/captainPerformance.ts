export type CaptainPerformance = 'idle' | 'deadline' | 'preview';
export const CAPTAIN_REACTION_MS = 2400;

interface PerformanceTimers {
  set(fn: () => void, milliseconds: number): unknown;
  clear(timer: unknown): void;
}

/** One bounded gesture. Cancellation also invalidates queued callbacks from an earlier gesture. */
export function createCaptainPerformance(
  changed: (performance: CaptainPerformance) => void,
  timers: PerformanceTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>) }
) {
  let generation = 0;
  let timer: unknown = null;
  const clear = () => {
    generation++;
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  return {
    play(performance: Exclude<CaptainPerformance, 'idle'>) {
      clear();
      const ticket = generation;
      changed(performance);
      timer = timers.set(() => {
        if (ticket !== generation) return;
        timer = null;
        changed('idle');
      }, CAPTAIN_REACTION_MS);
    },
    stop() { clear(); changed('idle'); },
    /** Unmount cleanup must not publish another state update. */
    dispose() { clear(); }
  };
}
