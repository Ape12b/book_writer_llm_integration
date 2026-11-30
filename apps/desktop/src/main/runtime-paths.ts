import { join } from 'node:path';

/** Dev-server URL for the renderer. Only an unpackaged run honors ELECTRON_RENDERER_URL; an installed build always loads its bundled UI. */
export function rendererDevUrl(isPackaged: boolean, env: Record<string, string | undefined>): string | undefined {
  if (isPackaged) return undefined;
  return env.ELECTRON_RENDERER_URL || undefined;
}

/** Electron userData folder of an installed build, kept apart from the unpackaged development profile. */
export function packagedUserDataDir(appData: string): string {
  return join(appData, 'Nocturne');
}
