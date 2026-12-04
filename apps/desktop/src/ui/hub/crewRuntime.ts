import type { CrewId, CrewStatus } from './crewData';

export interface CrewViewerConfig { character: CrewId; reduced: boolean; paused: boolean }
export interface CrewViewer { configure(config: CrewViewerConfig): void; destroy(): void; getState(): Record<string, unknown> }
export interface CrewViewerModule { createCrewViewer(container: HTMLElement, options: CrewViewerConfig & { baseUrl: string; onStatus(status: CrewStatus): void }): CrewViewer }
interface CrewCacheModule { preloadCrewModels(options: { baseUrl: string; priority: CrewId }): Promise<unknown> }
let viewerModule: Promise<CrewViewerModule> | null = null;
let cacheModule: Promise<CrewCacheModule> | null = null;

export const crewAssetBase = () => new URL('./crew/assets/', document.baseURI).href;
// Native ESM URLs keep App prefetch and the scene factory on the same public model-cache instance.
export function loadCrewViewer(): Promise<CrewViewerModule> {
  return viewerModule ??= import(/* @vite-ignore */ new URL('./crew/scene.js', document.baseURI).href).catch(error => { viewerModule = null; throw error; });
}
export async function preloadCrewGallery(priority: CrewId = 'captain'): Promise<void> {
  cacheModule ??= import(/* @vite-ignore */ new URL('./crew/model-cache.js', document.baseURI).href).catch(error => { cacheModule = null; throw error; });
  const module = await cacheModule;
  await module.preloadCrewModels({ baseUrl: crewAssetBase(), priority });
}
/** CPU/cache work starts only at an idle ticket (or the bounded compatibility timer). */
export function scheduleIdleCrewPreload(preload: () => Promise<unknown> = preloadCrewGallery): () => void {
  let cancelled = false;
  const begin = () => { if (!cancelled) void preload().catch(() => undefined); };
  if (typeof window.requestIdleCallback === 'function') {
    const ticket = window.requestIdleCallback(begin, { timeout: 5000 });
    return () => { cancelled = true; window.cancelIdleCallback(ticket); };
  }
  const timer = setTimeout(begin, 1500);
  return () => { cancelled = true; clearTimeout(timer); };
}
