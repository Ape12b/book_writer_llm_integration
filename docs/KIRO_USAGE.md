# Kiro development evidence

Status: implementation in progress. The original handoff, specs and generated GUI/animation prototypes were prepared with Codex and imagegen. Do not attribute them to Kiro.

For each meaningful Kiro development step, record the items in the table. Keep notes concise and factual. Link real artifacts, explain limitations and include only sanitized evidence.

| Date | Actual Kiro surface/feature | Requirement/task | What Kiro implemented or improved | Verification | Commit/files |
| --- | --- | --- | --- | --- | --- |
| 2026-11-21 | Kiro IDE agent session, reading `.kiro/steering` and `.kiro/specs/nocturne` | Task 1 (P05) | Checked dependency choices against Electron and Node documentation and the npm registry. Created the npm workspace, Electron/Vite/React shell with security hardening, typed IPC boundary, SQLite spike, repo hygiene script, `docs/TECH_DECISIONS.md`, `docs/VALIDATION_LOG.md`. | See `docs/VALIDATION_LOG.md` (typecheck, tests, repo check, Electron smoke) | Uncommitted (no commits exist yet). Files: `apps/desktop`, `packages/*`, `scripts/check-repo.mjs`, `docs/TECH_DECISIONS.md` |
| 2026-11-21 | Kiro IDE agent session following .kiro/specs/nocturne/tasks.md | Task 2 (W01, W03, P01) | Implemented the SQLite schema and migrations, managed file store, project/document repositories with expected-revision checks, file-based recovery journal, backup/restore, settings, demo project, and validated IPC commands. Wrote durability tests including failed-commit and restart cases. | 
pm run check (29 tests) and two-process restart smoke in docs/VALIDATION_LOG.md | Uncommitted. Files: packages/storage, packages/domain, pps/desktop/src/main/commands.ts, 	ests/integration |
| 2026-11-21 | Kiro IDE agent session, user-requested review | Task 2 fixes | Fixed restore staging directory handling, separated post-commit draft cleanup from save failure with a reconcile step, and made restore copy only manifest-listed files and check the database's real schema version. | 9 new regression tests; 
pm run check (38 tests) and 
pm run smoke pass | Uncommitted. Files: packages/storage/src/backup.ts, ecovery.ts, documents.ts, 	ests/integration/durability.test.ts |
| 2026-11-21 | Kiro IDE agent session following the spec and design/navigation reference | Task 3 (A01–A10) | Ported the supplied sky, owl, cat and water modules into a lifecycle-managed scene with a shared clock. Built manifest-backed hotspots with isolated highlights and role cards, hash routes for the four rooms, project picker, Academy return with focus restoration, preferences and the no-art fallback. Wrote an input-event UI smoke test with screenshots, then fixed a focus-versus-hover bug and role-card placement found by it. | 
pm run check (56 tests), 
pm run smoke (68 UI checks), screenshot review | Uncommitted. Files: pps/desktop/src/ui/**, pps/desktop/src/main/smoke-ui.ts, packages/domain/src/routes.ts |
