import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ART_IDS, ART_STEMS, resolveArt } from './artIds';
const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../../design/plunder_and_prose/asset_requests.json', import.meta.url)), 'utf8')) as { assets: Record<string, unknown>[] };
describe('art resolution', () => {
  it('returns null when no file exists (fallback is used)', () => {
    expect(resolveArt('monk_cutout', {})).toBeNull();
  });
  it('finds a dropped-in file by stem regardless of extension or module prefix', () => {
    expect(resolveArt('monk_cutout', { '../assets/pp/characters/monk_cutout.webp': '/x/monk.webp' })).toBe('/x/monk.webp');
    expect(resolveArt('harbour_backdrop', { '../assets/pp/bg/harbour_backdrop.png': '/h.png', '../assets/pp/bg/other.png': '/o.png' })).toBe('/h.png');
    expect(resolveArt('librarian_idle', { '../assets/pp/librarian/librarian_found.png': '/f.png' })).toBeNull();
  });
  it('asset_requests.json lists every id once with its exact output path and the required fields', () => {
    expect(manifest.assets.map((a) => a.id).sort()).toEqual([...ART_IDS].sort());
    for (const a of manifest.assets) {
      expect(a.outputPath).toMatch(new RegExp(`^apps/desktop/src/ui/assets/pp/${ART_STEMS[a.id as keyof typeof ART_STEMS].replace('/', '\\/')}\\.png$`));
      for (const k of ['screen', 'dimensions', 'transparency', 'referenceImages', 'prompt', 'variants', 'status']) expect(a[k], `${a.id}.${k}`).toBeDefined();
      expect(String(a.prompt).length).toBeGreaterThan(200);
      expect(a.status).toBe('requested');
    }
  });
});
