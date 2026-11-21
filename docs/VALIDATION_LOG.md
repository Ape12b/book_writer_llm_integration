# Validation log

Commands, outcomes and limitations per task. Entries describe what was actually run.

## Task 1: Foundation (2026-11-21, Windows, Node 24.18.0, npm 11.16.0)

| Check | Command | Result |
| --- | --- | --- |
| Install and lockfile | `npm install` then `node node_modules/electron/install.js` | Passed. 0 vulnerabilities reported. `package-lock.json` created. Electron's binary was not downloaded by `npm install` in this environment; the second command fetched it. |
| Typecheck | `npm run typecheck` | Passed (`tsc -b`, TypeScript 7.0.2). |
| Unit tests | `npm test` | 3 passed, 1 todo (integration placeholder, skipped). |
| Repo hygiene | `npm run check:repo` | Passed: `.kiro` not ignored, lockfile and LICENSE present, no forbidden path references or secret patterns in app code. |
| Electron smoke | `npm run smoke` | Passed. Built main, preload and renderer; launched a hidden Electron 45.4.1 window; typed `app:info` call returned over IPC; `node:sqlite` 3.54.1 foreign keys and rollback worked; renderer saw no `require` or `process`. |

Limitations: no visual check of the window, no packaged installer, no WAL check on a file database, existing handoff checks (`node --check ...`) were not re-run. Nothing in Task 1 implements user features.
## Task 2: Durable data foundation (2026-11-21, Windows, Node 24.18.0, Electron 45.4.1)

| Check | Command | Result |
| --- | --- | --- |
| Full check | `npm run check` | Passed: repo hygiene, `tsc -b`, 29 tests in 3 files. |
| Packaged-flow smoke with restart | `npm run smoke` | Passed. Two separate Electron processes share a temp data directory. Process 1 creates a project twice with the same request id (one project results), sets a setting, and an invalid setting is rejected. Process 2 reads the project and setting back. Data directory is deleted afterwards. |

What the tests in `tests/integration/durability.test.ts` cover:
- Migrations: fresh schema, reopen, failed migration rolls back and keeps the old version, newer database refused, backup callback invoked before upgrade.
- WAL, foreign keys and `synchronous=FULL` on a file database.
- Project creation (project, authored Library item and first chapter in one transaction), idempotent request id, title validation, rename with revision check, archive, FK and Library-item shape constraints, nested transaction rollback.
- Close and reopen: content, word counts, revision history, settings and workspace state persist.
- Expected-revision conflict returns current content and never overwrites; the losing edit stays in the recovery journal.
- Failed commit: a trigger aborts the revision insert mid-transaction. The document update rolls back, no success is returned, the draft survives, and after reopening `recover()` applies it with cause `recovery`. A closed database connection also leaves a recoverable draft.
- A newer draft is not cleared by an older save; a corrupt draft file is ignored.
- Managed files: traversal and absolute-path rejection, Windows filename sanitizing, hash-addressed originals, atomic writes without leftovers, stale temp cleanup.
- Backup and restore: round trip into a fresh directory, checksum tamper detection, refusal to restore over non-empty data or a newer schema, missing originals reported.
- Demo project: only on request, flagged `origin='demo'`, idempotent.

Limitations:
- The pre-migration safety copy inside `openStore` is not exercised end to end because only schema version 1 exists. The callback path is tested with `migrate`.
- Failure injection is a SQL trigger and a closed connection, not a real full disk or a power loss.
- The smoke test runs the unpackaged app. There is no installer yet.
- The renderer UI does not yet expose documents, recovery or backup; those commands arrive with Tasks 3 and 4.
- Revision snapshots are kept without pruning.

## Task 2 review fixes (2026-11-21)

Three defects found in review of Task 2 were fixed. Task 2 stays checked, but its first validation entry above overstated restore safety and post-commit behavior until these fixes.

| Defect | Fix | Regression tests |
| --- | --- | --- |
| `restoreBackup` deleted a predictable `<target>.restoring` directory | Staging is created with `mkdtemp` as `.<name>.restoring-XXXXXX` next to the target. Only that directory is removed on failure. A pre-existing `<target>.restoring` is never read or deleted. | Neighbour directory with a file survives both a successful and a failed restore; no `.restoring-` leftovers remain. |
| `DocumentService.save` and `recover` treated draft-cleanup errors as save failures after the database commit | Commit and cleanup are separate. After commit the save returns success; a cleanup failure increments `cleanupFailures` and leaves the draft. New `reconcile()` (also run by `pendingDrafts()`) compares each draft with committed revisions by content hash. A draft already committed as a later revision is removed; never-committed drafts stay `pending`; drafts for missing documents are `orphaned` and kept. | Save succeeds with a failing cleanup and the leftover is cleared after restart; uncommitted and orphaned drafts are kept; `recover()` with failing cleanup; a real conflict still reports failure. |
| `restoreBackup` copied the whole `originals/` directory and trusted the manifest's schema version | Only manifest-listed files are copied. Manifest entries must be `catalog.sqlite` or under `originals/`, with no duplicates. Any file present in the backup but not in the manifest rejects the restore. The restored database's own `PRAGMA user_version` must equal the manifest value and be between 1 and the supported version. | Unlisted file in `originals/`, unlisted top-level file, manifest entry outside the allowed paths, database version 999 with an honest manifest, manifest 1 with a database at 999, manifest version 0. |

Results: `npm run check` passed (repo checks, `tsc -b`, 38 tests). `npm run smoke` passed (two-process restart).

Known remaining limits:
- Reconcile treats a draft as committed when a later revision has byte-identical content. A deliberate re-save of identical text therefore also clears its draft; no content is lost in that case.
- `createBackup` can leave a partial destination folder if it fails midway. A restore of such a folder is rejected because its manifest is written last.
- Restore into a directory that another process creates between the empty-check and the rename is not guarded.

## Task 3: Real academy shell (2026-11-21, Windows, Electron 45.4.1)

| Check | Command | Result |
| --- | --- | --- |
| Full check | `npm run check` | Passed: repo checks, `tsc -b`, 56 tests in 5 files (adds route parsing and entry resolution, hotspot and manifest equality, scene clock lifecycle, ported animation math). |
| UI smoke | `npm run smoke` | Passed: the earlier IPC restart checks plus 68 UI checks in four separate Electron processes, using real mouse, keyboard and text input events. Screenshots go to `apps/desktop/out/smoke-shots/` (git-ignored). |

UI checks (`apps/desktop/src/main/smoke-ui.ts`):
- AC01: hovering each building glows only that building and shows its card. Hover never navigates, and leaving clears the highlight.
- AC03 (partial): the stage keeps 1672:941 and fits the window at 1440x900, 1000x700, 1920x1080 and 960x1100. Hover hits the correct building at each size. Blocking every PNG shows the text fallback, and its buttons navigate.
- AC02: Tab order is Library, Writing, Tower, Grove. Focus shows the same highlight and card. Enter opens the workspace and moves focus to its heading. The Academy button returns home and focuses the originating building. Every opened workspace has a visible Academy button.
- A07: Writing Hall and Tower with no project open the picker. Cancel returns to the Academy. A double-clicked Create makes one project and opens its manuscript route.
- A05: the Writing tab is restored on re-entry, also after an app restart. The active project name survives a restart.
- AC16 (partial): after 5 Academy-to-Library round trips no animation frame is scheduled inside a workspace, and at most one loop runs on the Academy. The reduced-motion preference applies immediately and survives a restart.
- Escape closes the Preferences dialog without navigating.

Visual review: I inspected the screenshots myself. Layers composite in the right order with no duplicate owl or cat, since `06-animals.png` is not drawn. The water, aurora, owl and cat render. The highlight affects only the chosen building. The first screenshots showed role cards covering the Writing Hall entrance and hiding the Grove portal entirely, so I moved the cards beside the buildings and re-checked.

Defects found and fixed during this task:
- With the pointer resting on one building, keyboard focus on another did not move the highlight. The most recent interaction now wins, and Chromium's pointer events without real movement are ignored.
- The first smoke version showed its window inactive. Chromium then updated `activeElement` without firing focus events, so keyboard-focus checks were weaker than they looked. The smoke now requires `document.hasFocus()`.

Not verified:
- Windows display scaling at 150% and 200%; only window sizes were varied.
- Touch input and the persistent touch labels.
- The OS "reduce animations" setting; only the in-app preference was tested.
- Animation motion was not watched over time: owl landing, cat transformations, water near the shore and aurora blending were judged from still frames only.
- Screen-reader output. Hotspots have names and descriptions, but no screen reader was run.
- Focus mode and fullscreen. They belong to the reader and editor (Tasks 4 and 7).

What the workspaces contain: Library, Reader, Writing Hall, Tower and Grove are real routes with headings, tabs, project scope and the Academy button. Their content says honestly that it is not built yet and names the task. The Grove status reads "not configured" because no connection support exists yet (Task 11).