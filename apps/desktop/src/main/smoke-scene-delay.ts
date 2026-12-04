/** Delays only the bundled ship/crew models; cleanup always resolves held Electron callbacks. */
export function createSceneModelDelay(milliseconds = 1000) {
  const records: { url: string; heldAt: number; releasedAt: number | null }[] = [];
  const pending = new Map<ReturnType<typeof setTimeout>, (result: { cancel: boolean }) => void>();
  let disposed = false;
  return {
    records,
    request(url: string, callback: (result: { cancel: boolean }) => void) {
      let matched = false;
      try { const parsed = new URL(url); matched = /^(file:|https?:)$/.test(parsed.protocol) && /\/(ship\/assets\/spectral-pinnace|crew\/assets\/(captain|prisoner|banshee))\.glb$/.test(parsed.pathname); } catch { /* Not a model URL. */ }
      if (disposed || !matched) { callback({ cancel: disposed }); return; }
      const record = { url, heldAt: Date.now(), releasedAt: null as number | null }; records.push(record);
      const timer = setTimeout(() => { pending.delete(timer); record.releasedAt = Date.now(); callback({ cancel: false }); }, milliseconds);
      pending.set(timer, callback);
    },
    dispose() {
      disposed = true;
      for (const [timer, callback] of pending) { clearTimeout(timer); callback({ cancel: true }); }
      pending.clear();
    }
  };
}
