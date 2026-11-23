/**
 * Reading-position saves register here so closing the window waits for them (see `combinedSaves.flushAllAndCount`).
 * A reading position is not "unsaved edits": a failed position save never blocks closing, but it is retried and shown in the reader.
 */
const flushers = new Set<() => Promise<void>>();

export const readerFlush = {
  register(fn: () => Promise<void>): () => void {
    flushers.add(fn);
    return () => { flushers.delete(fn); };
  },
  async flushAll(): Promise<void> {
    await Promise.all([...flushers].map((f) => f().catch(() => undefined)));
  }
};
