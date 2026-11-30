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
