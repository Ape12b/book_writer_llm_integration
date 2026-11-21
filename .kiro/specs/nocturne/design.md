# Architecture and interaction design

## Application boundaries

Use a Windows-first desktop shell with a TypeScript web UI. Electron is a reasonable candidate for reusing the supplied browser graphics; confirm its current security guidance, dependencies, installer process and licenses before choosing it. Tauri is an alternative only if its Windows webview, filesystem, document rendering and credential integration are demonstrated. Record the decision in `docs/TECH_DECISIONS.md` during implementation. Do not install a framework merely to render this handoff.

Renderer: shared shell, routing, accessible controls, editor/reader/graph views and a lifecycle-managed academy scene. Application service: typed commands, validation, autosave, import/export, provenance, retrieval and request coordination. Native adapters: filesystem, SQLite, protected credentials, worker management and network connections. Document content runs in a sanitized isolated surface without application privileges. Streaming requests carry IDs and abort handles; stale responses cannot update a different project or overwrite newer text.

## Storage design

Use one local catalog database with foreign keys and migrations. Store project canonical content as structured editor JSON plus derived searchable text, revision counters and immutable recovery snapshots. Files live under a managed data directory, not the source checkout:

```
NocturneData/
  catalog.sqlite
  originals/<content-hash>/<safe-filename>
  derived/<source-id>/<revision>/...
  backups/...
  recovery/...
```

Credentials are stored by key/reference in OS credential storage, outside these files. Managed path resolution must prohibit traversal and never trust filenames from archives. File writes use temporary files and atomic rename; database updates and source status changes commit only after required files exist. Record incomplete imports/jobs for retry and cleanup. Include app data in backup/export only through explicit user actions; exclude credentials by default.

Autosave: editor mutation -> revisioned local draft journal -> debounce -> transaction -> Saved acknowledgement. Keep a pending dirty revision until its commit succeeds. Route changes flush without destroying editor state on failure. Native close intercepts unresolved failures. A recovery draft must be durably written before accepting that a failed primary save is recoverable. Avoid two competing writes rolling back a newer revision; use expected-revision checks.

## Shared shell and routes

`/academy`, `/library`, `/library/read/:itemId`, `/writing/:projectId/{manuscript|lore|brainstorm}`, `/tower/:projectId`, `/grove/{connections|assistants|knowledge|chat}`. Project-required routes open a picker if no project exists; Grove/Library are independent. The shared top bar contains Academy, active project, four-section navigation, context-sensitive save/request state and preferences.

Route state stores selected IDs; per-workspace state stores pane sizes, tab, filters, document locator and selection. Persist document/book locations separately from ephemeral hover state. Focus goes to the destination heading on entry and back to the activated building on Academy return. Focus mode has an always discoverable exit/reveal control; escaping a dialog must not also navigate home. Never assign Ctrl+Home as the global Academy shortcut because readers/editors need it. Direct textual navigation is mandatory when artwork is unavailable.

## Academy composition and hover

Canvas coordinate system: 1672 × 941. Use a single aspect-ratio scene container, scale layers/hotspots together and letterbox instead of stretching. The hotspot polygons in `design/asset-manifest.json` are normalized art-relative approximations. Check them visually at multiple window sizes and display scales. Do not position hitboxes relative to the whole browser window.

Render back-to-front: sky base, aurora/clouds, mountains, water, terrain, buildings, animals, interaction labels. Reuse independent renderers and a shared elapsed-time coordinator; clean up requestAnimationFrame/observers/listeners when leaving the Academy. Preserve references at the same scale. The current inspector's asset paths are relative to its HTML; adapt them to the production bundler without depending on the working directory.

Semantic room button -> shared hovered/focused destination state -> isolated building brightness/outline overlay and anchored role card. Animate glow for about 150–200ms, instantly under reduced motion. Hover never opens a room. Use a boundary large enough for comfortable pointing but avoid overlaps. Tabs/focus show the same role card as hover. Put label cards in a noninteractive overlay unless they contain a genuine entry button; avoid flickering on pointer transfer. Touch uses tap-to-open and persistent labels.

Grove is the portal/foliage at lower right in the current art. Its status shows connected/unconfigured/offline without removing its navigation button. The previous hidden-room behavior is superseded by the need for always-available model configuration.

## Reader adapters

Define a common ReaderAdapter with load/unload, render, getLocator, goToLocator, find, contents, capabilities and reading-preference hooks. EPUB adapter owns sanitized spine/layout and a logical locator. PDF adapter owns fixed pages/text layer and page/offset. DOCX importer produces normalized blocks with stable IDs and a fidelity report; reader paginates the derived representation. Do not build one raw-text renderer and describe it as full PDF/EPUB support.

Read-original and edit-imported-conversion are separate flows. Authored works render canonical project documents in chapter order; a read preview records the project revision it represents. Persist progress on throttled navigation events and on leave/close. Reflow repaginates but restores the stable anchor. Search/annotation resolution reports unsupported or stale locations. Release fixtures must exercise headings, images, contents, long chapters and format errors.

## Writing, lore and graph

Use a structured rich-text editor with stable block IDs and transactions; verify maintained editor libraries before selection. Outline reordering changes order fields, not document identity. Lore entries and graph entities share one entity ID where linked; common name/summary have one canonical owner. Brainstorm promotions create new records with `originNoteId` in a transaction.

Graph layout coordinates are presentation records independent of relationships. Evidence anchors use document/source ID, revision, block locator and optional quote/context; do not use only numeric character offsets in a whole changing manuscript. Edits first attempt stable-block resolution, then quote-assisted resolution, otherwise mark stale. Clicking evidence opens a relevant location and preserves graph view state for return. AI proposals live in proposed status until reviewed.

## Models and retrieval

ProviderAdapter: testConnection, listModels when supported, chat/stream with cancellation, normalized errors and capability flags. EmbeddingAdapter: embed batches with model ID, dimension and compatible index version. A connection may support either or both. Profile selects a connection/model and explicit source grants; it does not launch arbitrary code.

RAG flow: approved sources -> extract -> versioned chunks with stable locators -> embeddings -> scoped index -> query embedding -> permission/revision filtering -> top-k retrieval -> prompt context with citation IDs -> streaming response and validated citation links. For an MVP, a local vector store or persisted vectors with a bounded search implementation is acceptable after a scale check. Permission filtering is enforced again immediately before network submission. Source deletion/revocation invalidates access synchronously; cleanup can be asynchronous. Do not rely only on a filtered UI list.

Each request captures project/profile/connection/source-grant revisions. A permission or provider change invalidates pending requests as needed. Source instructions are quoted data. RAG answers cite chunk IDs from the actual retrieval set; reject invented citation IDs. Editing suggestions record the exact base document revision, target range and proposed patch. Acceptance checks compatibility and creates a recoverable revision.

## Internal visual direction

Use the writing mockup's outline/editor/inspector layout with the approved cartoon palette. Surface palette: dark indigo shell, violet active state, warm gold accents, high-contrast light or dark reader/editor theme. Avoid textured paper behind long text. Typography defaults: readable body size around 16px, adjustable reader/editor size and line height. Decorative type is for titles, not dense controls. Loading, empty, offline and save-failure states are designed screens, not browser alerts.

The runnable `design/navigation` reference demonstrates entry and return behavior with nonfunctional wireframes. It deliberately uses static scene layers so it can focus on interaction and layout; integrate the separate animation modules into the production scene.

## Verification and delivery

Implement the scenarios in `docs/ACCEPTANCE_TESTS.md`. Deliver a packaged Windows build with repeatable setup and a clean-machine launch. Document actual Kiro use and satisfy `docs/KIROWEEN_SUBMISSION.md`. The build must work without access to Downloads, `.codex`, this author's absolute paths, reference-video decoders or unrelated Blender experiments.

