# GUI handoff for Kiro

## Authoritative references

- `design/navigation/index.html`: semantic destination buttons, isolated building highlights, purpose descriptions, four internal layouts and Academy return navigation. Static sample-data wireframe; no editor, reader, DB or AI backend.
- `design/layers/index.html`: approved animated cartoon scene and inspector. Integrate its scene behavior, not its development controls or whole page, into the production home.
- `design/mockups/academy-stylized-v2.png`: visual composition reference. Its labels are baked into the image, so do not use this flattened screenshot as the interactive production background.
- `design/mockups/writing-screen-v1.png`: layout reference for outline/editor/notes. Restyle its realistic decoration to the preferred angular cartoon art direction.
- `design/asset-manifest.json`: local paths, dimensions, SHA-256 and draft normalized hit polygons. All are portable repository paths.

## Scene layers

Use the six PNG layers from `design/layers` in numerical back-to-front order. Replace the full sky image with `sky/sky-base.png`, the four transparent aurora frames and `sky/clouds.png`. Replace the static water layer with `NocturneWater`. Replace combined animals with independent `NocturneOwl` and `NocturneCat`; do not render the original animals behind them or duplicate creatures appear.

The plain-script modules expose `create() -> {canvas,loaded,draw}` for owl, cat and water. They use 1672 × 941 scene units. Sky coordination currently resides in `sky/sky.js` with inspector-specific controls. Refactor into a scene component with mount/dispose, preloading/failure handling, shared clock, visibility suspension and persistent motion preferences. Change relative image paths into bundled imports or explicit resolved URLs. No runtime reference to author-specific absolute paths is permitted.

Current timings: aurora 24 seconds; owl 20 seconds (classroom -> tower -> vanish/reappear at classroom); cat 24 seconds (three black-and-indigo forms, explosion transitions); water waves 32 seconds. Existing module READMEs describe behavior and limitations. Cat sprites retain some generated edge glow; layers may need cleanup. Window light animation is not implemented.

## Building interactions

The manifest lists Library, Writing Hall, Astronomy Tower and Grove roles and polygons. Coordinates are fractions of the art bounds, not viewport coordinates. Polygons are initial hit regions requiring visual QA. Production highlighting should use an isolated building silhouette (SVG clip/mask plus filtered `05-buildings.png`) so neighboring buildings do not brighten. Use a separate semantic button with accessible name and described-by role card. Do not rely on SVG alone for keyboard behavior.

The reference's polygons and caption positions are deliberately inspectable in `design/navigation/app.js`. Hover/focus adds a glow and updates a persistent description slot; activation navigates. No overlay should capture clicks intended for another destination. Ensure keyboard order Library -> Writing -> Tower -> Grove; direct nav alternatives are always available.

The Grove currently looks like a violet doorway in foliage. The user's updated function is model/assistant/RAG configuration. Name it Grove consistently; do not retain 'Room of Requirement' or hide all configuration when offline.

## Internal layout and return

Library: collection rail -> catalog/reader -> details/contents. Writing: Manuscript/Lore/Brainstorm tabs -> outline/list -> editor -> optional inspector. Tower: entity list -> constellation canvas -> evidence/details. Grove: Connections/Assistants/Knowledge/Chat -> tab-specific configuration/list -> editor/transcript/details.

All share an Academy button in a persistent top bar. Focus mode reveals a compact Academy/Exit focus control on pointer movement or keyboard focus. Opening a source/evidence should retain its return context. Navigation reference edits are sample-only and not persisted; implement durable real controls following the spec rather than copying disabled controls as completed features.

## Asset rights and release hygiene

Generation prompts are included as provenance, not proof that source/reference rights are cleared. Review all asset/source licenses before public release. The supplied stock references were used to communicate ideas; do not ship those originals or reference-video frames without permission. The packaging script includes selected generated mockups and runtime assets, and excludes raw reference images/videos, `.preview-tools`, unrelated Blender files and user data. Review any reference paths mentioned in prompt logs before public publication.
