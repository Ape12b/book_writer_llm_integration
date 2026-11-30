# Independent Task 12 review — 2026-11-24

Codex inspected replace preview/apply/undo repository and editor-settling UI, then independently ran:

- Full `npm run check`: 66 files passed, 1038 tests passed, 18 opt-in live tests skipped. Log: `out-independent-12-check.log`.
- Built Electron smoke `SMOKE_PHASES=m1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11`: 306 PASS, zero FAIL, SMOKE PASSED. Isolated temporary data, live-provider flags cleared. Log: `out-independent-12-smoke.log`. Not a full application or packaged run; PDF p1/p2 were not included.

No blocking correctness defect identified in reviewed paths. Revision validation and recomputation occur inside the apply transaction, with undo checking each document's applied revision before restoration. Passing coverage includes selection provenance, replace/undo conflicts and rollback, restart, counts/fingerprint and exports. Skipped/refused undo outcomes are visible rather than overwriting later edits.

Reviewed `m10-create-dialog.png`: Create/Cancel actions are below the visible dialog at the tested large viewport. Recommend a bounded polish follow-up: scroll the dialog body but keep its action footer visible; validate keyboard focus, smaller windows and 150%/200% scaling. This is a usability issue, not an observed inaccessible action or data-loss defect (scrolling reaches actions).

Retain limitations: replacement ignores older-session recovery drafts, newest available batch is shown for undo, no redo, formatting is lost when turning a formatted range into an atom. Pending recovery drafts must remain available and must not be silently removed or overwritten by bulk operations. A future follow-up should warn/block when affected documents have unresolved recovery work. That behavior was not newly exercised here.

PDF timeouts and intermittent invalid-drop smoke assertion remain unresolved; this passing focused run does not establish their cause or fix them. Accessibility, native input and packaged checks remain unperformed. Recommend accepting implemented G2 with these explicit limitations if the owner agrees, recording dialog polish and recovery-draft handling as follow-ups. No application code changed or commits made.
