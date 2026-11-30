# Independent Task 8 review — 2026-11-24

Codex read the acts ordering contract and delete/restore implementation, then independently ran:

- Full `npm run check` outside sandbox: 56 files passed, 889 tests passed, 18 opt-in live tests skipped. Log: `out-independent-8-check.log`.
- Built Electron smoke `SMOKE_PHASES=m1,m2,m3,m4,m5` with isolated data and live-provider flags cleared: SMOKE PASSED. Log: `out-independent-8-smoke.log`. This is manuscript/acts smoke, not the entire application or packaged suite.

No blocking implementation defect identified in this review. Tests cover acts across restart, export, delete/restore and existing manuscript saving/recovery. Ordering is deliberately all unassigned chapters first, then acts, with scenes under chapters. This is consistent but cannot represent an unassigned epilogue after acts, or an interlude between acts.

That limitation is a product choice to settle before Task 9. A unified root order of acts and unassigned chapters supports prologue/interlude/epilogue placement and intuitive cross-group drag. It requires an explicit shared ordering design, migration and export/retrieval regression coverage; changing only the UI is insufficient. Keeping the current simpler rule is also valid for an alpha if drag restrictions and destinations are made clear. Do not change the approved order contract silently.

Act/Part folder import as groups, no undo for structural operations, and omitted empty acts remain documented limitations rather than new defects found here. Screen reader, physical keyboard, scaling, packaged smoke and external Word/EPUB viewer checks remain unperformed. No application code changed or commits made.
