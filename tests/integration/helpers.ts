import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { EditorDoc } from '@nocturne/domain';
import { openStore, type Store } from '@nocturne/storage';

const dirs: string[] = [];
export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'nocturne-test-'));
  dirs.push(d);
  return d;
}
export function cleanupTempDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}
export function newStore(dir = join(tempDir(), 'data')): { store: Store; dir: string } {
  return { store: openStore(dir), dir };
}
export const doc = (text: string): EditorDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', attrs: { id: randomUUID() }, content: [{ type: 'text', text }] }]
});
export async function expectAppError(fn: () => unknown, code: string): Promise<Record<string, unknown>> {
  try {
    fn();
  } catch (e) {
    const err = e as { code?: string; details?: Record<string, unknown> };
    if (err.code !== code) throw new Error(`expected ${code}, got ${err.code}: ${String(e)}`);
    return err.details ?? {};
  }
  throw new Error(`expected ${code} but nothing was thrown`);
}