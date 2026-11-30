# Nocturne — Kiro implementation handoff

Build a Windows-first, local-first book reader and writing application around the supplied enchanted academy GUI. Nocturne is the working name. This repository currently contains artwork, animation prototypes, and this specification; it does not yet contain the functional application.

## Start here

1. Open this entire folder in Kiro, not just an image or the `prototype` folder.
2. Read `.kiro/steering/product.md`, `tech.md`, `structure.md`, and `hackathon.md`. Follow `docs/KIROWEEN_SUBMISSION.md` for repository and release gates.
3. Read `.kiro/specs/nocturne/requirements.md`, `design.md`, and `tasks.md` in that order. These are authored Markdown handoff documents using the requirements/design/tasks convention; review and refine them in Kiro before implementation.
4. Open `design/navigation/index.html` in a browser. It demonstrates building hover/focus highlights, role descriptions, four internal screen layouts, and return-to-Academy navigation. It uses sample data and is not a persistence or reading implementation.
5. Open `design/layers/index.html` for the existing animated scene. Read `docs/UI_ASSET_HANDOFF.md` and `design/asset-manifest.json` before changing artwork or animation code.
6. Implement tasks in dependency order. Run the acceptance scenarios in `docs/ACCEPTANCE_TESTS.md`; do not report placeholders as complete features.

## Non-negotiable experience

- Library: imported books plus completed and in-progress authored books; EPUB/PDF/DOCX reading, scrolling/paged modes, full screen, focus mode, bookmarks and position restoration.
- Middle building / Writing Hall: manuscript, lore and brainstorming workspaces for the selected project.
- Astronomy Tower: editable entity/relationship constellations with evidence links into the manuscript and lore.
- Grove: local/online model connections, assistant profiles, source permissions, RAG indexing and cited assistance.
- Hover **or keyboard focus** on a building highlights it and reveals its name and purpose. Click/Enter opens its real workspace.
- A persistent, accessible **Academy** button returns home from every workspace. Preserve work, selection and reading position across navigation.
- The Grove remains accessible when models are offline so connections can be repaired. Its portal/status may become dormant; do not hide configuration access.
- Use the preferred angular cartoon artwork in `design/layers`. Preserve the animated sky, owl journey, same-color cat transformations and gently rippling water. The old realistic `prototype` is a historical reference.

## First implementation milestone

Create the application shell, local database and project storage, real room routing, building interaction, persistent preferences, project creation, manuscript editing/autosave, and Library access to that manuscript. Validate a full close/reopen cycle before adding import formats or AI.

The architecture is Windows-first desktop shell + TypeScript web UI + local storage. `design.md` describes boundaries without locking you into unverified third-party library versions. Evaluate maintained libraries, licenses and Windows packaging in the first technical spike. Keep the supplied HTML/Canvas scene reusable.

## Suggested first prompt to Kiro

> Read KIRO_START_HERE.md and the .kiro steering/spec files. Inspect the existing GUI, navigation reference, animation modules and asset manifest. Summarize the implementation plan and verify desktop library choices, then implement task 1 and its acceptance checks. Reuse the supplied academy artwork and animation behavior. Build genuine hover/focus building highlights, real routes to four internal workspaces, and a persistent Academy return button. Do not replace the academy with a generic dashboard. Do not claim the reference screens or animation inspector implement the functional app. Continue through tasks in dependency order, keeping completion status and verification evidence accurate.

## Included files and limitations

- `.kiro/`: product/technical steering plus detailed requirements, architecture and implementation tasks.
- `docs/`: asset handoff, data contracts and acceptance tests.
- `design/navigation/`: runnable navigation/layout reference; no install or server required.
- `design/layers/`: scene layers, sprites, animation source, generation prompts and module notes.
- `design/mockups/`: selected home/writing concept images. The writing mockup establishes layout; adapt its decoration to the preferred cartoon visual language.
- `prototype/`: older interactive room-popup experiment, not the production shell.

Animation math and source checks have been performed. The full scene has not had automated visual playback verification because local-file browser automation was blocked. Verify visually in Windows before acceptance. Generated layers may need edge/alignment cleanup. Windows installers, real editors/readers, database persistence and live AI/RAG remain to be implemented.


## Refinement PM board — 2026-11-24

Read `docs/pm/README.md`, `docs/pm/board-data.js` and `.kiro/specs/nocturne-refinement/requirements.md` for the current refinement backlog. Open `docs/pm/board.html` for the Kanban view. Tower analytics comes before separately deferred relationship graphs; do not start original Tasks 10 or 13b from older instructions. Implement one selected card at a time and record validation before marking it Done.

