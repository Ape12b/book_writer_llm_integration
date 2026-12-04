# Implementation Plan: Nocturne refinement (approved 2026-11-25; G1 accepted; G2 in progress)

## Overview

Order is strict by group. Card IDs (NF-xx) and their acceptance criteria are in requirements.md ("Card acceptance criteria"). This file is the only progress tracker; check a task only after implementation and relevant validation, and record evidence and limitations in docs/VALIDATION_LOG.md. A group starts only when the previous group is fully checked and any owner manual acceptance has been reported as specific checks. Original alpha tasks are in `.kiro/specs/nocturne/tasks.md`.


## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2", "3", "5"] },
    { "id": 2, "tasks": ["4"] },
    { "id": 2.1, "tasks": ["5.1"] },
    { "id": 2.2, "tasks": ["5.2"] },
    { "id": 2.3, "tasks": ["5.3"] },
    { "id": 2.4, "tasks": ["5.4"] },
    { "id": 3, "tasks": ["6"] },
    { "id": 4, "tasks": ["7"] },
    { "id": 4.1, "tasks": ["7.1"] },
    { "id": 5, "tasks": ["8"] },
    { "id": 5.1, "tasks": ["8.1"] },
    { "id": 6, "tasks": ["9"] },
    { "id": 7, "tasks": ["10"] },
    { "id": 7.1, "tasks": ["10.1"] },
    { "id": 8, "tasks": ["11"] },
    { "id": 9, "tasks": ["12"] },
    { "id": 10, "tasks": ["13"] },
    { "id": 11, "tasks": ["14"] },
    { "id": 12, "tasks": ["15"] },
    { "id": 13, "tasks": ["16"] },
    { "id": 14, "tasks": ["17"] },
    { "id": 15, "tasks": ["18"] },
    { "id": 16, "tasks": ["19"] },
    { "id": 17, "tasks": ["20"] }
  ]
}
```

Waves show dependency order only. Group order G1 -> G2 -> G3 -> G4 is enforced by the owner's plan: do not start a later group until every task of the earlier group is checked and the owner has accepted it. G2 onward runs strictly sequentially (6 -> 20).

## Tasks
### G1 Grove connections

- [x] 1. NF-04 Provider registry and presets — Add the registry (LM Studio, Ollama, OpenAI, Custom) as data, preset selector, fill-empty-only rule with confirmation, tests for adapter shape per provider. Requirements R1.1, R1.4, R1.6.
- [x] 2. NF-04 Chat/embedding separation in the form — Keep chat and embedding model selection separate, preserve credentials/consent, update smoke phase g1/g2. Requirements R1.3, R1.4.
- [x] 3. NF-05 Discovery command — `connection:discover` with timeout/cancel, loaded state where the runtime reports it (verify in current docs), typed errors, mock-server tests plus opt-in live test against LM Studio. Requirements R1.2, R1.3.
- [x] 4. NF-05 Model picker UI — Detect/Refresh button, listed/loaded/tested states shown separately, manual fallback, offline/auth/empty/not-loaded messages. Requirements R1.2, R1.3.
- [x] 5. NF-06 Field help — FieldHelp component and per-provider content with verified official links; keyboard/screen-reader checks. Requirements R1.5.
- [x] 5.1 G1 follow-up: guarded connection switching — Switching between saved connections (and to New) with unsaved form changes uses the Save / Discard / Stay dialog; Stay keeps the form and selection unchanged; Save failure keeps the user on the form. Validate switching, cancelled switching, saving, reopening and restart. Requirements R1.7.
- [x] 5.2 G1 follow-up: persisted provider identity — Store provider id on saved connections (migration with upgrade test); existing connections stay Custom/unknown until the user explicitly assigns a provider; discovery loaded-state and field help use the stored provider after reopening and restart. Requirements R1.8.
- [x] 5.3 G1 follow-up: assistant Save-and-switch consent sequencing — From docs/G1_INDEPENDENT_REVIEW.md: when a dirty assistant is saved via the switch/leave guard and the save moves it to a farther destination, resolve destination confirmation before completing navigation (or defer it to a labelled pending state with no modal outliving its form). Cover switching to another assistant and leaving the page, each with Confirm and Not now; correct assistant identified; no stacked or orphaned dialogs; unconfirmed sources stay withheld. Keep the review's consent regression test. Correct the G1 manual checklist (unassigned OpenAI-compatible => Unknown; native Ollama may report loaded state). Requirements R1.9.
- [x] 5.4 G1 follow-up: separate consent write from refresh failure — From docs/G1_53_INDEPENDENT_REVIEW.md: in AssistantsPanel confirmDestination(), report an assistant:confirmScope failure (sources stay withheld, fail closed) separately from a refresh failure after a successful confirmation (confirmation saved, display could not refresh; never claim sources are withheld). Fault-injection coverage for both paths checking persisted grant state, message accuracy and navigation outcome. Requirements R1.10.

### G2 Book Foundry-inspired improvements

G1 accepted by the owner 2026-11-25 with manual/accessibility checks recorded as unperformed. Execute G2 sequentially: 6, 7 (NF-07), 8, 9 (NF-08), 10 (NF-13), 11, 12 (NF-09).

- [x] 6. NF-07 Staging plan builder — Non-writing plan with classification, hierarchy, warnings, duplicate detection; unit tests with fixtures. Requirements R2.1.
- [x] 7. NF-07 Staging UI and atomic apply — Preview/correct/exclude/cancel, one-transaction apply, provenance, original preserved, restart/failure tests. Requirements R2.1.
- [x] 7.1 NF-07 follow-up: durable import rollback cleanup — From docs/G2_IMPORT_INDEPENDENT_REVIEW.md: when apply rolls back, keep a durable cleanup record for every temporary copy and renamed original not yet removed; forget it only after cleanup succeeds; recovery retries unowned files, preserves originals referenced by committed source rows, and a failed deletion neither aborts startup nor drops remaining cleanup work. Regression: inject failure after rename, simulate a deletion failure, clear the lock, restart/recover, verify cleanup completes and database records stay rolled back. Requirements R2.5.
- [x] 8. NF-08 Acts migration and commands — Migration 11 (migration 9 is provider identity, task 5.2; migration 10 is import staging, task 7), act CRUD, reorder commands, ordering function used by outline and exports, upgrade fixtures. Requirements R2.2.
- [x] 8.1 NF-08 amendment: one manuscript-level order (APPROVED 2026-11-25 with clarifications in design.md) — Acts and unassigned chapters share one top-level sequence (e.g. Prologue, Act I, Interlude, Act II, Epilogue); chapters inside acts keep their own order; scenes unchanged. Migration 12 preserves existing order. Predictable move/delete/restore rules, same ordering contract for outline, preview, exports, retrieval and future analytics, and regression coverage as described in design.md "Ordering amendment (proposed)". Requirements R2.6.
- [x] 9. NF-08 Drag reorder UI — Drag plus keyboard alternatives and announcements, autosave/recovery preserved, export order tests. Requirements R2.2.
- [x] 10. NF-13 Mention contracts — Versioned types, matching rules, anchor resolution, contract tests, documentation in DATA_CONTRACTS.md. Requirements R2.3.
- [x] 10.1 NF-13 amendment: preserved surface text and unambiguous anchors — Explicit mentions keep the author's written wording as surface text, separate from lore identity; renaming lore never changes manuscript text or exports; the current canonical name appears only in metadata/tooltips; explicit replacement needs preview and undo (task 12). Editor text, exports, word counts, retrieval text and anchor offsets all use the surface text. resolveAnchor() returns stale (ambiguous) when the quote plus context matches more than once in the same block, never the nearest occurrence; add repeated-passage and equal-distance tests and keep unique-match relocation tests. Update the contract version, DATA_CONTRACTS.md, design, requirements and validation evidence. Requirements R2.7.
- [x] 11. NF-09 Inline @ mentions — Editor extension, mention node bound to lore ids, rename and alias behavior, draft recovery round-trip. Requirements R2.4.
- [x] 12. NF-09 Selection actions and replace-all — Confirmed create/append lore with provenance, preview planner, single-action undo. Requirements R2.4.

### G3 Unified workflow

G2 accepted by the owner 2026-11-26 with documented limitations and unperformed manual checks.

- [x] 13. NF-10 Capture command and provenance storage — Migration, idempotent save, provenance record, tests for duplicates and failure. Requirements R3.1.
- [x] 14. NF-10 Reader and assistant capture UI — Editable confirm dialog from reader selection and assistant answers, project chooser, no-AI path, consent checks, smoke phase. Requirements R3.1.

### G4 Astronomy Tower analytics (last)

G4 accepted by the owner with documented limitations; manual/accessibility checks are recorded as UNPERFORMED, not passed (see docs/VALIDATION_LOG.md, task 20). G3 accepted by the owner 2026-11-26 with documented limitations. G4 runs sequentially 15 -> 20. Relationship graphs (NF-11) and temporal analysis (NF-12) stay deferred.

- [x] 15. NF-01 Counting service — Tokenization rules, exclusions, per-act/chapter/scene/project aggregation without double counting, fixtures. Requirements R4.
- [x] 16. NF-01 Persisted counts and updates — Versioned derived table with source revisions, incremental updates, delete/restore, rebuild, large-project benchmark. Requirements R4.
- [x] 17. NF-02 Mention indexer — Consume NF-13 contracts, explicit vs alias/name matches, zero-mention entries, incremental reindex, rebuild. Requirements R4.
- [x] 18. NF-02 Evidence resolver — Count-to-passage drill-down, stale anchor states, navigation with a way back. Requirements R4.
- [x] 19. NF-03 Analytics workspace — Accessible tables, charts, filters, totals, loading/empty/stale/error states, module registry for future graph/temporal tabs. Requirements R4.
- [x] 20. NF-03 Integrated QA — Real Electron run, keyboard and scaling, packaged smoke, docs and board evidence. Requirements R4.


### Follow-ups recorded by the owner (unscheduled; not part of the group gate)

F1 (open). Scrollable dialog bodies with visible action footers — Long dialogs (e.g. create lore from selection, replace-all preview, staging) scroll their body while the action buttons stay visible in a footer, at any window size and at 150%/200% scaling. Keyboard focus order unchanged.
F2 (open). Bulk replacement and unresolved recovery drafts — Before replace-all applies, detect affected documents that have unresolved recovery drafts from earlier sessions; warn and block those documents (or the whole apply) until the draft is resolved, and never delete or alter the drafts. Tests for warn, block, and draft preservation.
F3 (open). Mention tooltip positioning — Prefer above the mention, flip or clamp at viewport edges so it never covers the line being read.
### Remaining work (prioritized; proposed, nothing started)

Not scheduled and not part of any group gate. The owner decides order and start. Reliability first, then usability.

**Open items kept open by the owner**

- F1, F2, F3 above stay open.
- PDF-open timeout (smoke p1/p2): intermittent, passed in the last run but unresolved.
- Drag reorder flakiness (task 9 smoke): unresolved.
- Loss of git-ignored `release/alpha`: `apps/desktop/scripts/package.mjs` clears all of `release/` before each build. Recovery from the OneDrive recycle bin is unconfirmed.

**Reliability (do first)**

1. R-1 Packaging must not delete prior releases: build into a versioned/timestamped folder or clear only its own output; test that an existing `release/<other>` survives.
2. R-2 PDF-open timeout: reproduce, find the cause, fix or make it fail with a typed error; stabilize p1/p2.
3. R-3 Drag reorder flakiness: find the cause, stabilize the smoke phase; keep the keyboard alternative as the tested path.
4. R-4 F2 replace-all vs unresolved recovery drafts: warn/block, never alter drafts (data-loss risk).

**Usability**

5. R-5 F1 scrollable dialog bodies with visible footers at 100/150/200%.
6. R-6 F3 mention tooltip placement above, with edge flip/clamp.

**Verification debt (owner/person-driven; stay UNPERFORMED until done)**

7. R-7 Screen reader pass, real OS keyboard walkthrough, high-contrast mode, real 100%/200% Windows scale, hand use of the installed app, visual review. Record each as a specific result; do not mark passed without doing them.

**Housekeeping**

8. R-8 Kanban stays retired; do not update `docs/pm/board-data.js` statuses.
9. R-9 Release tasks from `docs/KIROWEEN_SUBMISSION.md` (repository hygiene, Kiro work record, public-access check) remain owner-authorized steps. No commit or publish yet.

## Notes

### Deferred (not scheduled)

- NF-11 Relationship graphs and NF-12 temporal analysis: separate specs and an explicit owner decision required. Original Tasks 10 and 13b remain unchecked in the alpha spec.

## Plunder & Prose integration (Codex GUI + Kiro integration)
Added 2026-12-01. This section records the owner-requested re-theme and feature work in `design/plunder_and_prose/BRIEF.md`. It does not change the status of any task above or in `.kiro/specs/nocturne/tasks.md`; the alpha task history is preserved.
**Attribution.** The Plunder & Prose GUI, art direction, opening whale, hub island, windmill meditation menu, ElevenLabs recordings, reflection content and whale swimming game were made with Codex (images, 3D and recordings by the owner's tools) and were supplied untracked in `apps/desktop/src/ui/hub/`, `ui/public/` and `docs/STORYSUTRA_GUI_INTEGRATION.md`. The integration below (audit, haunting model, storage, commands, librarian, cover decay, goals, atmosphere settings, reader challenge, refuge, QA scripts, packaging fix, docs) was done by Kiro Crew worker sessions. Nothing from the Codex list is claimed as Kiro work.
**Done (verified in the real Electron app unless noted)**
- [x] PP-1 Audit and shared model: `docs/PLUNDER_PROSE_AUDIT.md`, pure haunting model `packages/domain/src/haunting.ts` (decay, emblem, atmosphere gates, `challengeReducer`), migration 17, `haunting:*` commands. `design/plunder_and_prose/phase1_qa.cjs`.
- [x] PP-2 Ghost Librarian over the real Library search, with the gated Google Books handoff. `phase2_qa.cjs`.
- [x] PP-3 Project cover decay, goals, hold and emblem decay. `phase3_qa.cjs`.
- [x] PP-4 Read before the bell in the shared reader shell (EPUB, PDF, DOCX): timed or checkpoint, pauses (blur, sleep, dialog, refuge, whale, user), reactions by atmosphere, scare only for Cursed plus explicit opt-in. Pure rules unit-tested (`readChallenge.test.ts`); behaviour in `phase4_qa.cjs`.
- [x] PP-5 Take a breath from every workspace (Meditate, Reflect, Quiet whale swimming) as an overlay over the mounted workspace, restoring route, scroll, selection and focus, with approved engines and recordings unchanged. `phase4_qa.cjs`.
- [x] PP-6 Packaging safety (closes R-1 for the candidate flow): `npm run package -- --out=<folder inside release/>` clears only that folder's own build outputs, refuses folders outside `release/`; test `apps/desktop/scripts/release-clean.test.ts`. A separate candidate was built in `release/plunder-prose-candidate-1`.
**Open (stays open; do not mark done without the evidence)**
- [ ] PP-7 Final art: every entry in `design/plunder_and_prose/asset_requests.json` is `requested`; the app shows temporary CSS/SVG art (`data-art="temporary"`). New request this phase: `lantern`.
- [ ] PP-8 Visual review against `design/plunder_and_prose/concept_v1` at 1440x1000 and 960x600 by a person: UNPERFORMED (the screenshots exist; this session had no way to look at them).
- [ ] PP-9 Owner verification still required (see R-7): screen reader pass, real OS keyboard walkthrough, high contrast, real 100%/200% scale, hand use of the candidate, real sleep/wake of the computer during a challenge (only simulated with a shifted clock).
- [ ] PP-10 The authored-work preview in the Library has no "Read before the bell" (it has no reported reading position). Checkpoints are positions the reader reports, never comprehension.
- [ ] PP-11 The whale scene keeps its own "Atmosphere" mix panel (`storysutra.atmosphere.v1`); it is not tied to the app-wide level because that needs engine edits. Documented in `docs/HAUNTING_MODEL.md`.
- [ ] PP-12 Packaged candidate is unsigned; installer not built for the candidate (it would share the app id with an installed alpha). ElevenLabs recording redistribution terms and whale/intro audio licences are the owner's to confirm before any public release.

## Reading and brainstorming extension (owner approved 2026-12-03; Codex-assisted)

The approved scope extends the already accepted NF-10 tasks 13/14. The earlier task statuses, acceptance records and unresolved limitations remain unchanged. Selected-region CPU English OCR is a scoped amendment to the original OCR deferral; whole-library/background OCR and actual vision-provider integration remain deferred.

**Implementation now present (final integration validation recorded separately):**

- Shared selection context menu, preserving existing toolbar/keyboard capture and EPUB-frame selection snapshots; authored-manuscript capture uses saved document revision and starting block identity.
- Existing any-project capture form extended with optional intended adaptation and manuscript placements. Original quotations, region images and source records remain separate from editable notes.
- Brainstorming editor exposes notes/interpretation, adaptation, Unassigned/multiple destinations, existing character/scenario/reference links, and a collapsible existing-assistant pane that drafts a request for review.
- Additive migration 18: `note_details`, `note_placements`, `note_capture_details`, plus placement-target change invalidation. Existing manuscript and note content is not rewritten.
- Bounded PDF region selection/preview, locally bundled English OCR with cancellation and image-only fallback, durable hash-addressed PNG attachments and backup coverage.
- Knowledge extraction includes authorized user-authored fields, assignment labels and live character/scenario/reference labels; reference mutations invalidate affected note revisions. Capture itself does not grant or widen assistant access. Image-only references remain available locally for a future compatible vision connection.

**Final verification checklist (evidence and limits in `design/plunder_and_prose/reading_refinement/README.md`):**

- [x] RR-V1 Cross-project captures and unchanged reader location verified in isolated browser review; original-source preservation, idempotency and restart persistence verified with native repository integration tests. Packaged UI is not claimed.
- [x] RR-V2 Assignment creation/removal and subsequent note autosave verified; target rename/delete/reorder and missing section handling covered by integration tests. Reference add/remove also rebases the note draft and reached Saved in browser review.
- [ ] RR-V3 Partial: real PDF rendering, pointer/numeric selection, actual English OCR, corrected text and startup cancellation/image-only save verified in browser. Geometry/rotation, worker failure and timeout covered by automated tests; physical/native zoom/rotation and keyboard-only walkthrough remain unperformed.
- [x] RR-V4 Source/attachment removal and backup/restore verified in integration tests. Capture paths and local OCR use no external destination or source-grant mutation; existing permission tests passed.
- [ ] RR-V5 Partial: EPUB/PDF/DOCX/authored menus and four desktop layouts verified; assistant drafts remain reviewable and offline notes work. Live-provider response, screen-reader and native keyboard/scaling review remain unperformed. Screenshots and limitations recorded.

This checklist does not imply a new owner acceptance or a completed native/package smoke run. Root integration will add the actual validation evidence; browser-only fixtures remain isolated from the user's desktop data.

## Journal and Banshee amendment (owner approved 2026-12-04; Codex-assisted)

- [x] Reuse existing capture/lore/note editors in an open-book journal, with hierarchy, Ideas/Lore/References/Appearances, floating editable cards, pointer/keyboard multi-assignment and unassigned fallback.
- [x] Preserve original references, any-project capture, source navigation, offline authoring, autosave/recovery and explicit lore promotion. External reference handoffs select the References page.
- [x] Add migration 19 and typed journal APIs; preserve old capture hashes/recovery; distinguish planned placements from indexed manuscript mentions and disclose bounded lists.
- [x] Add opt-in cached summaries, complete bounded sequential generation, freshness, cancellation and source/destination checks. Add typed preserved-reference discussion with explicit Send and original-source approval.
- [x] Replace active assistant presentations with one animated SVG/CSS Banshee and optional quiet chime. Retire Captain reactions/portraits while keeping neutral goals and session controls. Preserve source assets and historical gallery; update Banshee continuity honestly.
- [x] Browser review: four desktop journal sizes without horizontal overflow; cross-project capture and exact-card handoff, keyboard/pointer assignments, source preservation, goals/timer/focus controls, local search, single assistant presentation and animation pause.
- [x] Integrated verification: 1,502 automated tests passed (20 skipped), 68 native assistant checks passed, and the final 67-check native capture/restart run passed. Production build and workspace/preview TypeScript passed. Earlier native manuscript/reader smoke attempts were blocked by foreground-focus acquisition and are not counted as passes.
- [ ] Configured live-provider, packaged installer, OS scaling and screen-reader walkthroughs remain separate. Native validation results and remaining limits are recorded in `design/plunder_and_prose/journal_spirit_review/README.md`; no submission is implied.
