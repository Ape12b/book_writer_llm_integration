# Haunting model (Plunder & Prose)

One pure, shared module decides every "haunted" effect, so no component keeps its own timer or thresholds.

- Code: `packages/domain/src/haunting.ts` (pure, no clock, no storage, no DOM). Tests: `packages/domain/src/haunting.test.ts`.
- Storage: `packages/storage/src/haunting.ts`, migration 17. Tests: `tests/integration/haunting.test.ts`.
- Commands: `haunting:*` in `apps/desktop/src/main/commands.ts`. Tests: `apps/desktop/src/main/haunting-commands.test.ts`.
- Nothing here reads or changes manuscript content. Decay stages are computed on demand and never stored.

## Time

Every function takes `now` as epoch milliseconds. Production passes `Date.now()` at the command layer (`CommandContext.now` lets tests inject a clock). Stored timestamps are UTC ISO strings. Goal schedules (weekdays and a local `HH:MM` due time) are evaluated in the zone from the `haunting.timeZone` setting (`local` follows the computer, otherwise an IANA name such as `Europe/London`). Zone arithmetic uses `Intl` only. Over a daylight-saving gap the due time moves forward; in a fold it settles on the later instant.

## Atmosphere

Setting `atmosphere.prefs`: `{ level: candlelight | haunted | cursed, ambience, characterSounds, jumpScares }`. Defaults: `candlelight`, all three switches off.

| Effect | Allowed when |
| --- | --- |
| Ambience | `ambience` is on (any level) |
| Character sounds | level is Haunted or Cursed AND `characterSounds` is on |
| Jump scares | level is Cursed AND `jumpScares` is explicitly on |
| Haunted visuals (shadows, dimming lanterns) | level is Haunted or Cursed |
| Static effects | reduced motion is on: effects must not move or flash, and a scare becomes a still image |

`atmosphereGates(prefs, reducedMotion)` returns these flags. Components call `gatesFromSettings` (`apps/desktop/src/ui/pp/atmosphere.ts`) and never read the level directly. The Preferences dialog (Atmosphere group) edits the settings through the normal `settings:set` command. `atmosphere.emblemDecay` (default on) switches emblem decay off.

## Project decay

Stages: `fresh` -> `tarnished` -> `mouldy` -> `haunted`. `evaluateDecay({ project, events, goals, now, timeZone, thresholds })` returns the stage, the reason (`fresh`, `idle`, `missed`, `paused`, `archived`), idle days, missed commitments and the last missed due time.

Rules:

1. Archived projects (`status = archived`) and projects on hold (`project_hold` row) are always `fresh`. Taking a project off hold records a session completion, so it does not return already decayed.
2. Idle: days since the newest meaningful activity (or since creation). The stage is the higher of the idle stage and the missed-commitment stage.
3. Missed commitments: for each active goal, every scheduled occurrence whose due time (plus grace) has passed, and which is later than the goal's creation and the last restore, and has no qualifying activity on the same local calendar day. At most 60 days are walked.
4. A completed session (`sessionCompleted`) restores the cover: earlier commitments no longer count and the idle clock restarts. This is the explicit completion for goals that cannot be measured reliably.
5. Activity from the future is ignored. Net word loss is never failure: amounts are clamped to zero or more, and an `edit` event satisfies an editing goal.

Documented defaults (`DEFAULT_DECAY_THRESHOLDS`, setting `haunting.thresholds`; both ladders must strictly increase):

| | tarnished | mouldy | haunted |
| --- | --- | --- | --- |
| Idle days | 3 | 7 | 21 |
| Missed commitments | 1 | 3 | 6 |

Grace after a due time: 3 hours.

Goal kinds and what meets one occurrence (same local day): `newWords` (sum of `wordsAdded` >= target), `focusedWriting` (sum of `focusedMinutes` >= target), `editing` (`edit` units >= target, or any words added), `research` (`research` units >= target), `explicit` (only a `sessionCompleted`). Any `sessionCompleted` for the goal (or with no goal) meets any kind.

Activity kinds (`activity_events`): `wordsAdded`, `focusedMinutes`, `edit`, `research`, `sessionCompleted`. A document save records one `edit` and, when the word count grew, `wordsAdded` (best effort: a failure never fails the save). Events of the same kind within five minutes are added into one row.

## Emblem decay

`evaluateEmblem({ lastActiveAt, now, enabled })` returns `bright`, `tarnished` (5 days) or `seeping` (14 days; restrained green, nothing worse). `bright` when disabled or before first use. `haunting.lastActiveAt` is written only by `haunting:touch`, which the app calls when a workspace is opened. The stage is computed when the app opens and when the window regains focus (`haunting:overview`). There is no background service or scheduled task, and desktop icons are not touched.

## Challenge pause reducer ("Read before the bell")

`challengeReducer(state, event)` with events `start`, `pause(reason)`, `resume(reason)`, `complete`, `cancel`, each carrying `at` (epoch ms). Reasons: `blur`, `sleep`, `dialog`, `refuge`, `whale`, `user`. Timing and escalation advance only while `status = running` and no reason is active (`isChallengeTicking`). `challengeElapsed(state, now)` counts active time only. Dialogs stack (each pause needs a resume); other reasons are on/off. A clock that moves backwards adds nothing. `complete` and `cancel` are terminal. The reader UI that drives this is a later phase.

## Storage (migration 17)

`project_goals` (kind, positive integer target, weekdays, local due time, revision, archived_at), `project_hold` (one row = on hold), `activity_events` (kind, non-negative amount, optional goal id, UTC time). No foreign keys to documents. Rebuildable by dropping: nothing here is authoritative manuscript data.

## Commands

`haunting:overview`, `haunting:touch`, `haunting:goals`, `haunting:saveGoal` (revision-checked), `haunting:archiveGoal`, `haunting:setPaused`, `haunting:record`. All payloads are validated at the boundary.

## Ghost Librarian (phase 2)
- Code: `packages/domain/src/librarian.ts` (pure matcher and address validator, tests beside it), UI `apps/desktop/src/ui/library/GhostLibrarian.tsx`, command `library:searchBooks`, gate `openBooksSearch` in `apps/desktop/src/main/external-links.ts`.
- Search reuses `library:list` (every live Library entry); there is no second index. The matcher folds case, diacritics and punctuation, then ranks `exact` title, `contains` (whole phrase in title, author or tag), `words` (every word found, or a word prefix of 3+ letters) and `similar` (bounded spelling edits: 0 edits under 4 letters, 1 for 4 to 7, 2 for 8+). Empty or whitespace queries match nothing.
- Outcomes: one certain match shows its card and opens the reader after 1.2 s (Escape or Close cancels; "Open now" skips the wait). A single `similar` match is labelled "closest match" and waits for the user. Several matches show a radio choice. None shows exactly "Not on my shelves… yet." followed by a line saying it is only absent from this library.
- Covers: the importer never fills `coverRef` and no command serves cover images, so a labelled shelf placeholder (format badge and title) is shown. A later phase that stores covers can replace `Cover` in `GhostLibrarian.tsx`.
- Doorway: when `gatesFromSettings` allows character sounds, a short Web Audio shriek (about 0.6 s, quiet, synthesized, nothing fetched) and the `librarian_shriek` art for 0.9 s; otherwise a quiet fade. Reduced motion (or paused animation) removes movement and the shriek art swap. The audio context is closed on Escape, Close, a new search and unmount.
- External search: the renderer sends only `{ query }`. Main validates it (non-empty, at most 200 characters, no control or bidi characters, no lone surrogates), builds `https://www.google.com/search?tbm=bks&q=<encoded>`, re-validates it (https, host `www.google.com` or `books.google.com`, no credentials, port or fragment, only the expected parameters, at most 2048 characters) and opens it through the existing `shell.openExternal` opener. This gate is separate from the help-page allowlist, which still refuses it. A failed open returns `opened: false` and the UI shows a calm offline message. The privacy sentence is on screen before the button is used.
- Test hook: in an unpackaged run, `NOCTURNE_TEST_OPENER_LOG=<file>` records the address instead of opening a browser and `NOCTURNE_TEST_OPENER_FAIL=1` makes the open fail. A packaged build ignores both.
## Project covers and goals (phase 3)
- UI: `ui/pp/CoverDecay.tsx` (overlay plus a visible caption and a screen-reader sentence, so the stage is never colour alone), `ui/pp/ProjectHaunting.tsx` (Writing Hall panel), `ui/pp/GoalEditor.tsx`, `ui/pp/HubProjectStatus.tsx`, `ui/app/DecaySettings.tsx` (Preferences group "Project covers"), context `ui/pp/hauntingContext.ts`. Covers appear in the project picker, the Writing Hall panel, the hub footer (active project) and Library cards of authored works. Overlays are temporary CSS marked `data-art="temporary"` (ids `decay_tarnished`, `decay_mouldy`, `decay_haunted` in `asset_requests.json`); a file at the asset path replaces them. Decay is visual only: nothing reads, hides, locks or changes manuscript content.
- When it is evaluated: on app open, on window focus and visibility change (`useHaunting`), and when the project picker, the Library or the Writing Hall panel mounts (`refresh`). The clock is the command layer's (`CommandContext.now`), never a UI timer. The only timers are the short-session countdown display and nothing else.
- Neglected projects (`isNeglected`: tarnished or worse) open a menu in the picker: Continue writing, Start a short session, Adjust goal, Put project on hold. A project on hold shows Continue writing and Resume project. Hold and resume use `haunting:setPaused` and persist (`project_hold`). Start a short session and Adjust goal open the Writing Hall panel with the timer running or the goal editor open.
- Complete session (`sessionCompleted`) restores the cover at once and is the way to finish work the app cannot measure (research, offline). The short-session timer (5, 10, 15, 25 minutes) only counts down; when it ends the panel says time is up and the user still presses Complete session.
- Goal editor: kind (new words, focused writing, editing, research, other), target (not for "other"), days of the week and a due time in the zone shown beside it (`haunting.timeZone`). Saved with `haunting:saveGoal` (revision-checked, created at the injectable clock). Goals are removed by archiving.
- Editing goals are met by edit activity (saves), not net words: cutting words is never a failed day.
- Focused minutes: `ProjectHaunting` listens for `input` events in the manuscript editor (`#editor-body`) while the window has focus and the page is visible. `ui/pp/focusMeter.ts` (pure) adds the gap between inputs when it is at most 45 seconds, keeps the remainder, and hands out whole minutes (at most 60 per take). Minutes are recorded with `haunting:record` at most every 30 seconds (and when the page is hidden or the panel closes), fire and forget: a failure never blocks a save.
- Defaults (all editable under Preferences > Project covers, "Restore defaults" resets): idle days 3 / 7 / 21, missed commitments 1 / 3 / 6, grace 3 hours, time zone `local`, emblem 5 / 14 days (emblem days are fixed, only the on/off switch is a setting). Thresholds are validated as strictly increasing at the settings boundary.
- Emblem: unchanged from phase 1 (`evaluateEmblem`, `haunting:touch` on entering a workspace, recomputed on focus and visibility, switch `atmosphere.emblemDecay`). No background service, scheduled task or desktop icon change exists.
- Test clock: in an unpackaged run `NOCTURNE_TEST_CLOCK_FILE=<file>` (epoch ms or ISO, read on every call) replaces the clock for the haunting commands (`apps/desktop/src/main/test-clock.ts`). A packaged build ignores it. Stored `created_at` of projects still uses the real clock.
## Read before the bell (phase 4)
- Code: pure rules in `apps/desktop/src/ui/pp/readChallenge.ts` (tests beside it), wiring and UI in `ui/pp/ReadBeforeBell.tsx`, mounted by `ui/reader/ReaderShell.tsx`. `ReaderShell` is shared by the EPUB, PDF and DOCX readers, so all three offer the challenge. The authored-work preview in the Library (`ReaderView`) is a static page without position tracking and does not offer it. Real-app QA: `design/plunder_and_prose/phase4_qa.cjs`.
- Explicit start only. The "Read before the bell" toolbar button opens a form (not a `<dialog>`, so it does not pause anything): **Timed** (5, 10, 15 or 25 minutes) or **Checkpoint** (reach 5, 10 or 25 percent further into the book within 5 to 25 minutes). Nothing starts, listens or ticks until Start is pressed.
- What it can observe, and what the screen says it cannot: the active time the window stayed open and in front, and the reader's own reported position (the same `progress` value each reader already saves with `reader:saveState`: spine position for EPUB, page and offset for PDF, block position for DOCX). A checkpoint is "the furthest reported position reached the target". The form states that the bell cannot tell whether you read or understood anything. Scrolling, jumping with the contents panel or following a bookmark all count as reaching a position, and that is stated as a limit, not hidden.
- Verdicts (`judge`): Timed completes when the interval has run. Checkpoint completes as soon as the target is reached and is missed if the interval ends first. Dimming (`dread`) follows active time and is eased by progress toward the checkpoint.
- Pauses use the shared `challengeReducer`; the hook adds exactly one managed `setInterval` (1 s) while a challenge or its scare is on screen. Reasons: `blur` (window blur not caused by focus moving into the book's own frame, or the page hidden), `dialog` (one stacked pause per open `<dialog>`, found with a `MutationObserver`), `refuge` and `whale` (the refuge store, see below), `sleep` (a gap of more than 30 s between ticks is cut out of the count: paused at the last tick, resumed now), `user` (Pause button, Ctrl+Shift+Y). A clock that moves backwards adds nothing. End challenge: button, Ctrl+Shift+X, or Escape while focus is inside the strip. Time is read from `Date.now()` in the renderer.
- Reactions (`gatesFromSettings` is the only gate): Candlelight shows the timer and a calm note only, no dimming or shadows. Haunted and Cursed show restrained visuals: two lanterns dim from full light to 40 percent, a faint edge vignette (at most 42 percent at the corners, transparent over the page centre) and two shadow figures that creep in from the bottom corners (never over the central reading column; `pointer-events: none`; hidden from assistive technology because the strip carries the same facts as text). A missed checkpoint adds a plain note and leaves the shadows until the note is closed. The jump scare exists only when the gates say Cursed AND jump scares are explicitly on: one small card in a corner (`role="alert"`, no flashing, a single fade-in), dismissed by its button, by Escape, or on its own after 4 s, never repeated within a challenge. With reduced motion (or paused animation) every transition is off and the scare is a still card with no animation and no sound. The shriek sound plays only when character sounds are also allowed and motion is not reduced.
- Completing restores the lights at once. Leaving the reader, cancelling or completing removes the interval, the window and document listeners and the observer (checked in QA by counting them). The reader is never scrolled, re-opened or re-positioned by the bell: the reading place is exactly where the user left it, and the reader keeps saving it as before. No bookmark is created by the challenge.
- Temporary art: `lantern` (new request in `asset_requests.json`), plus the existing `librarian_idle`, `zombie_pirate` and `librarian_shriek` ids. All render through `Art.tsx` with `data-art="temporary"` until files exist.
## Take a breath (phase 4)
- A Shell-level monk button in the top bar of every workspace (Library, Reader, Writing Hall, Astronomy Tower, Grove); the hub keeps its own. It is a plain button (Tab, Enter, Escape), and it never navigates, so navigation guards cannot block it or lose data.
- Choices: Meditate (the windmill picker and the 1, 5, 15 and Timeless sessions), Reflect (the monk's reflection dialog) and Quiet whale swimming (the 60-second game). They are the approved hub components, mounted unchanged in `ui/pp/RefugeLayer.tsx` as a full-window layer over the workspace. Only the entry point and the close handlers differ (closing a session returns to the windmill menu, closing the menu leaves the refuge).
- The workspace stays mounted underneath and is made `inert` while the layer is open, so the editor, its unsaved edits, the autosave controller and the recovery journal are untouched. `ui/pp/refuge.ts` records the route, every scrolled element (including inside the book frame), the DOM selection (including inside the book frame) and the last focused content control when the button is used, and puts them back on return (scroll is applied last because editors scroll a restored selection into view). The refuge store (`open`, `whale`) is what pauses "Read before the bell" with reasons `refuge` and `whale`. Opening the refuge stops any librarian shriek still sounding (`stopAllShrieks`).
- Preserved untouched: the meditation sessions and their ElevenLabs recordings, the reflection text and attribution, and the whale engine files. `design/plunder_and_prose/preserved_hashes.mjs` lists SHA-256 hashes of `ui/public` and `ui/hub` and compares them with the accepted v9 source snapshot; the only differences are the earlier branding edits (`whale/app.js` wordmark, `whale/index.html`, `Opening.tsx`, `StoryHub.tsx`, `pp-theme.css` and the windmill folder, which v9 predates). The four recordings are also checked against `release/elevenlabs_meditation_brian/manifest.json` in the phase 4 QA.
- The whale scene's own "Atmosphere" panel (`whale/index.html`, controls pace, energy, gold, flow, mist, music and calls, saved by `whale/app.js` under `storysutra.atmosphere.v1` in that frame's localStorage) is a scene-specific visual and audio mix. It is NOT the app-wide atmosphere level (Candlelight, Haunted, Cursed). It was left separate: reconciling would mean editing the whale engine files, which this phase must not touch, and the two settings mean different things. The key holds only slider values (no secrets). The app-wide reduced-motion setting already reaches the scene (`still=1`, `swim-config`).