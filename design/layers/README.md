# Nocturne layer pack

Open `index.html` directly in Edge or Chrome to toggle and solo layers, inspect the assembly, and download individual PNGs. No server or dependencies required.

All six files have the same 1672 × 941 canvas. Position them at the same origin and scale them together. Back-to-front order:

1. `01-sky.png` — opaque sky, stars and aurora.
2. `02-mountains.png` — distant mountain range; transparent above the peaks.
3. `03-water.png` — lake and reflections; transparent elsewhere.
4. `04-terrain.png` — land, shore, paths, rocks, trees and lanterns; transparent sky and lake opening.
5. `05-buildings.png` — library, writing classroom, divination tower and hidden chamber.
6. `06-animals.png` — owl and cat, on transparent backgrounds.

Keep real text, navigation, interactive hotspots and buttons above the image stack as application controls. These are static concept assets reconstructed from a flattened reference using the built-in imagegen tool. They preserve the intended layout but are not exact original source layers; shore boundaries and occlusion may need final art cleanup before production. Buildings are grouped in one layer and animals are grouped in another. The viewer now replaces the owl with an independent animated sprite while keeping the cat static. Disappearing buildings will require splitting the building group into individual sprites or masks. The sky includes the aurora; independently animating the aurora needs an additional split.

The earlier prototype remains unchanged. This directory is the new layer pack and inspection viewer. The inspector now includes an animated sky built from a fixed star field, four transparent aurora frames, and drifting clouds. See `sky/README.md` for timing, controls, and integration details.

## Validation

Verified matching dimensions for all files and real alpha channels (range 0–255) for all five transparent layers. The sky is an opaque RGB image. No baked-in interface labels or buttons are retained in the generated layers.

`prompts.json` records the complete generation prompt set and the tool used.

The owl animation is implemented in owl/owl.js with generated poses, a flight and landing path, and a magical return. See owl/README.md. Cat, water and window-light animation are pending later steps.

Water animation is now implemented in water/water.js: gentle ripples, moving painted building reflections, and masked shimmer. See water/README.md. Window lights remain static.
