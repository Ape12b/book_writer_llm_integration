# Independent NF-07 review — 2026-11-24

Codex inspected Tasks 6–7 implementation and independently ran:

- `npm run check`: 54 files passed, 859 tests passed, 18 opt-in live tests skipped. Initial sandboxed invocation failed only two junction-fixture creations with EPERM; outside-sandbox rerun passed. Log: `out-independent-g2-check.log`.
- Built Electron smoke `SMOKE_PHASES=n1,n2`: 70 PASS, zero FAIL, SMOKE PASSED. Isolated data, no live-provider calls. Log: `out-independent-g2-smoke.log`. This is not a full application smoke or packaged-app run.

## Reproduced defect: rollback forgets cleanup that failed

In `packages/documents/src/staging-service/service.ts`, apply's catch swallows errors deleting temporary and final originals, then unconditionally calls `store.staging.forget(h.id)`. Its comment promises next-start cleanup, but `StagingRepository.recover()` discovers pending final paths from that now-deleted row. A file lock or other temporary delete failure leaves managed originals permanently untracked by this recovery mechanism.

Independent temporary diagnostic used the real test world and corrected fixture plan in `tests/integration/staging-apply.test.ts`. Injected an exception at `hooks.atStage('renamed')`, and replaced `store.files.deleteFile` with a throwing function during apply. Restored deletion after failure. Observed: `getRun(id)` was null, originals remained, `recover().filesRemoved` was zero, and the files still remained. Diagnostic passed, confirming the defect. Initial diagnostic assertion incorrectly expected an unredacted exception; adjusted to the service's generic rejection. Removed the temporary test afterwards because an assertion enshrining faulty behavior should not remain in the suite. Output retained in `out-independent-g2-cleanup.log`.

Required fix: retain a durable cleanup record for any paths not removed, and forget it only when cleanup succeeds. Cover temporary copies as well as renamed originals. Recovery must retry pending unowned files, preserve files referenced by committed source rows, and avoid aborting app startup or dropping remaining cleanup work when one deletion still fails. Add a permanent regression expecting successful cleanup after a simulated temporary lock clears and restart/recovery occurs. Preserve transactional record rollback.

No application implementation changed. Existing source safety, staging validation and happy-path apply smoke passed. Manual accessibility, native picker, OneDrive placeholder, scaling and packaged-app checks remain unperformed. Recommend fixing the cleanup defect before considering NF-07 accepted; unrelated G2 planning need not be discarded.
