# Plunder & Prose audit (phase 1, 2026-12-01)

Scope: what the Codex hub and the concept images provide today, what phase 1 changed, and what later phases must still build. Source of the request: `design/plunder_and_prose/BRIEF.md`. The concept images (`concept_v1/plunder_prose_home.png`, `plunder_prose_write.png`) are visual references only. They could not be opened in this session (no image viewer), so no claim is made that the theme matches them pixel for pixel: visual review against them is UNPERFORMED.

## Implemented before phase 1 (Codex GUI, untracked until now, plus the Nocturne app)

- Opening (`ui/hub/Opening.tsx`, `ui/public/whale/`): whale intro in a sandboxed iframe, Start button revealed by animation progress.
- Hub (`ui/hub/StoryHub.tsx`): header navigation, four cards, island with windmill (Meditate) and monk (Reflect), corner whale and the 60 second whale swim game, help/notices/profile dialogs, footer dock.
- Meditation (1, 5, 15 min, Timeless, ElevenLabs recordings), reflection texts, whale engine. Preserved, not touched in phase 1.
- Real app behind the hub: project picker, manuscript editor and save/recovery, Library and readers (EPUB, PDF, DOCX), Tower analytics, Grove AI setup, SQLite storage with 16 migrations, typed IPC, sandboxed renderer.

## Existed only as design (before phase 1)

Ghost librarian, spectral doorway, zombie pirates, decay overlays, atmosphere levels, goals and schedules, project decay, emblem decay, "Read before the bell", the persistent monk refuge, all haunted nautical art. Concept images only.

## Added in phase 1

Haunting model (`docs/HAUNTING_MODEL.md`), migration 17 and `HauntingRepository`, `haunting:*` commands, atmosphere settings and Preferences group, rebrand, token theme, Take a breath stub, art resolution layer with temporary fallbacks, `asset_requests.json`.

## How the hub connects to the app

| Area | Connection today | Notes for later phases |
| --- | --- | --- |
| Navigation | `Shell.tsx` renders `Opening`, then `StoryHub` on `#/academy`. Hub buttons call `enterRoom(room)` (`writing`, `library`, `tower`, `grove`). `resolveEntry` restores the last route per room. | Internal room ids keep their old names (Write = `writing`, Read = `library`, AI Crew = `grove`). Insights opens an explanatory dialog that links to the Tower; the Tower holds the real analytics. |
| Project picker | `enterRoom` opens `ProjectPicker` when the room needs a project and none is active (`resolveEntry`). `openProject` selects it and routes. | Cover decay (phase 3) belongs on the picker rows and the Library cards: read `haunting:overview` (`projects[].stage`). "Continue writing / Start a short session / Adjust goal / Put project on hold" should hang off a neglected project there. |
| Editor | `Workspace` route `writing`; `document:save` in `commands.ts` now records `edit` and `wordsAdded` activity, best effort. | Focused-minutes activity is not measured by anything yet: use `haunting:record` (`focusedMinutes`) from a session timer, or explicit `sessionCompleted`. |
| Readers | `ui/reader/*`, `ReaderShell.tsx`, bookmarks and positions via `reader:*` commands. | "Read before the bell" must drive `challengeReducer` and restore the exact location through the existing reader state and bookmarks. Not started. |
| Storage | `settings` table holds typed keys (`packages/domain/src/settings.ts`); new tables are in migration 17. | Highest migration was 16, now 17. The schema version test uses `MIGRATIONS.at(-1)`, so the next migration is 18. |
| AI services | Grove and `ChatService` run in the main process. The librarian must use `library:list` (real local search), not the AI services. | No manuscript, library content or reading history may leave the machine for the Google Books link. |
| Navigation guards | `navGuard.ts` (`requestNavigation`, dirty forms) and `combinedSaves.flushAllAndCount` on window close. | Leaving for the monk refuge must go through `requestNavigation` and must not discard edits. Refuge must capture and restore the route, document, scroll and selection (phase 4). |
| External browser | `external-links.ts` allows ONLY registered help pages (`matchHelpUrl`), refuses everything else silently. | Phase 2 must add a narrow, separate gate for a Google Books search URL built in the main process from an encoded query on explicit user activation. The renderer must never pass a free URL. Not done. |

## Needs modification or care

- `StoryHub` is dense single-line code with its own CSS variables. Phase 1 overrides them with `hub/pp-theme.css` rather than rewriting hub.css.
- `ui/public/whale/*` still posts `storysutra:*` messages and a localStorage key `storysutra.atmosphere.v1` for the whale scene's own sound/visual toggles (its in-scene "Atmosphere" button). These are internal ids and were kept. That in-scene toggle is separate from the new app-wide Atmosphere preference and should be reconciled later.
- The Electron smoke tests (`npm run smoke`, `smoke-ui.ts` and the other `smoke-*.ts`) wait for the old Academy scene (`.statusbar[data-scene-status]`), which the Codex hub replaced. They were stale before phase 1. See the results section for what ran.
- Internal ids, data paths (`%APPDATA%\Nocturne`), package names and the `NOCTURNE_*` environment variables are unchanged. A rename would move user data.
- Hub minimum-size layout was not re-inspected visually (UNPERFORMED).

## Phase 1 verification results
- `npm run typecheck`: pass.
- `npm test`: 90 files passed, 2 skipped; 1339 tests passed, 20 skipped, 0 failed (includes the new haunting domain, storage upgrade and command tests, and the art path test).
- `npm run check:repo`: FAILS, pre-existing and unrelated: `scripts\qa\demo-video.mjs: forbidden reference .preview-tools`. Not changed. So `npm run check` stops at that step; its typecheck and test steps were run separately as above.
- `npm run build`: pass.
- `design/plunder_and_prose/phase1_qa.cjs` (real Electron, isolated data): 18 checks passed, 0 renderer errors. Covers title, brand, hub labels, Take a breath, Reflect still opening, Atmosphere defaults and persistence across restart, 960x600 no horizontal overflow, Read workspace theme and Academy control.
- `design/storysutra_hub/integration_qa.cjs`: expectations updated to the new labels and iframe title; NOT re-run (it overwrites Codex QA output in `.preview-tools`). UNPERFORMED.
- `npm run smoke` and the `smoke-*.ts` Electron suites: UNPERFORMED (stale against the hub, see above).
- Screenshot review against the concept images, packaged-app smoke and emblem decay observed in the live UI over real elapsed time: UNPERFORMED. Emblem and decay logic are covered by unit and command tests only.

## Left for later phases
- Phase 2 (librarian): UI, Google Books gate in `external-links.ts`, shriek/doorway behaviour using `gatesFromSettings`.
- Phase 3 (decay UI and goals): goal editor, cover overlays on picker and Library cards, neglected-project actions, focused-minutes measurement.
- Phase 4 (reader challenge and refuge): `Take a breath` in every workspace with context restore; drive `challengeReducer` in the reader, lantern and shadow visuals, bounded scare, audio and timer cleanup.

## Phase 2 (Ghost Librarian) results
- Implemented: see `docs/HAUNTING_MODEL.md` (Ghost Librarian section). The `External browser` row above is now done: `library:searchBooks` and the `openBooksSearch` gate.
- `npm run typecheck`: pass. `npm test`: 92 files passed, 2 skipped; 1359 tests passed, 20 skipped, 0 failed (new: librarian matcher/validator, external gate, command tests). `npm run build`: pass.
- `design/plunder_and_prose/phase2_qa.cjs` (real Electron, isolated data, recording opener, native import dialog stubbed in main): 51 checks passed, 0 renderer errors. Covers empty/whitespace, none (exact text, no sound at Candlelight, quiet reveal), doorway actions, Google open with encoded special characters, one match opening the reader, Escape cancelling the pending open, several matches by keyboard, misspelling labelled and not auto-opened, 960x600 layout, Haunted shriek audio start and release (settle, Escape, unmount), reduced motion, offline failure message and main-side refusal of bad queries.
- Screenshots (`.preview-tools/pp-phase2-qa/*.png`) were written but could NOT be viewed in this session: visual review, including at 960x600, is UNPERFORMED. The imported-book path (a real imported EPUB with the Library list) was not exercised in the QA; seeded authored works were used. The packaged app smoke is UNPERFORMED. The Academy return button did not leave the Reader in one QA attempt (the Reader's own Back to Library works); not investigated.
- Phase 3 needs: cover decay overlays on Library cards/picker, which can reuse `Cover` in `GhostLibrarian.tsx`; the goal editor. Phase 4 needs: a refuge entry that pauses the challenge, and should stop librarian audio when it opens (the librarian already releases audio on unmount).

## Phase 3 (cover decay, goals, emblem) results
- Implemented: see docs/HAUNTING_MODEL.md (Project covers and goals). The audit rows Project picker and Editor above are now done: focused minutes are measured from real typing, and covers decay in the picker, hub, Writing Hall and Library cards.
- `npm run typecheck`: pass. `npm test`: 94 files passed, 2 skipped; 1365 tests passed, 20 skipped, 0 failed. `npm run build`: pass.
- `design/plunder_and_prose/phase3_qa.cjs` (real Electron, isolated data, injected clock file, zone Pacific/Auckland): 88 checks passed, 0 renderer errors. Covers every stage transition by idle time and by missed commitments, due time 09:00 in Auckland (not UTC wall clock), the neglected-project menu and its four actions, goal editor, short session timer, Complete session restoring the cover, hold/resume, archived dormancy, an editing goal met despite net word loss (control day without edits is missed), focused minutes from about 75 seconds of real typing (control day without typing is missed), unchanged document hash, restart persistence, emblem tarnish/seep/restore/switch-off, and 960x600 (no overflow, goal form reachable, picker menu fits).
- A real bug found and fixed by the QA: the Writing Hall panel shared a React `key` with the manuscript view, so switching projects left the old project's panel mounted.
- Screenshots (`.preview-tools/pp-phase3-qa/*.png`) were written but could NOT be viewed in this session: visual review, including at 960x600, is UNPERFORMED. The decay overlays are temporary CSS, not final art.
- UNPERFORMED: packaged-app smoke, running the QA over the real elapsed days, DST-fold behaviour in the UI (covered by domain unit tests only), screen-reader testing of the cover text, the older Electron suites (`npm run smoke`), and `npm run check:repo` (still failing on the earlier unrelated `scripts\qa\demo-video.mjs` reference).
- Phase 4 needs: reader challenge and monk refuge (`Take a breath` pausing the challenge), `PauseReason` wiring, and real art files for `decay_*` and `emblem_*` if produced. Opening the refuge should flush the focus meter (it already flushes when the panel unmounts or the page hides).
