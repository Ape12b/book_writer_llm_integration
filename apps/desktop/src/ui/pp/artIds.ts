// Asset resolution for Plunder & Prose artwork. Real art is dropped in at `assets/pp/<stem>.<ext>` (see assets/pp/README.md and
// design/plunder_and_prose/asset_requests.json); until a file exists the caller renders a temporary fallback. Resolution is by path stem, so the
// file format can change without touching components.
export const ART_IDS = [
  'harbour_backdrop',
  'librarian_idle', 'librarian_searching', 'librarian_found', 'librarian_shriek',
  'spectral_doorway', 'zombie_pirate', 'monk_cutout', 'lantern',
  'decay_tarnished', 'decay_mouldy', 'decay_haunted', 'emblem_tarnish', 'emblem_seepage'
] as const;
export type ArtId = (typeof ART_IDS)[number];

/** Stem (path under assets/pp/, no extension) for each id. Must match `outputPath` in asset_requests.json (a test checks this). */
export const ART_STEMS: Record<ArtId, string> = {
  harbour_backdrop: 'bg/harbour_backdrop',
  librarian_idle: 'librarian/librarian_idle',
  librarian_searching: 'librarian/librarian_searching',
  librarian_found: 'librarian/librarian_found',
  librarian_shriek: 'librarian/librarian_shriek',
  spectral_doorway: 'props/spectral_doorway',
  zombie_pirate: 'characters/zombie_pirate',
  monk_cutout: 'characters/monk_cutout',
  lantern: 'props/lantern',
  decay_tarnished: 'decay/cover_tarnished',
  decay_mouldy: 'decay/cover_mouldy',
  decay_haunted: 'decay/cover_haunted',
  emblem_tarnish: 'decay/emblem_tarnish',
  emblem_seepage: 'decay/emblem_seepage'
};

const PREFIX = '/assets/pp/';
const EXT = /\.(png|webp|jpe?g|svg)$/i;

/** Pure: `found` maps a module path (any prefix ending in "assets/pp/<stem>.<ext>") to a URL. Returns the URL or null (use the fallback). */
export function resolveArt(id: ArtId, found: Record<string, string>): string | null {
  const stem = ART_STEMS[id];
  for (const [path, url] of Object.entries(found)) {
    const norm = path.replace(/\\/g, '/');
    const at = norm.lastIndexOf(PREFIX);
    if (at >= 0 && norm.slice(at + PREFIX.length).replace(EXT, '') === stem) return url;
  }
  return null;
}

const FOUND = import.meta.glob<string>('../assets/pp/**/*.{png,webp,jpg,jpeg,svg}', { eager: true, query: '?url', import: 'default' });
export const artUrl = (id: ArtId): string | null => resolveArt(id, FOUND);
