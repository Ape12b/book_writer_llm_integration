# Independent Tasks 8.1 and 9 review — 2026-11-24

Codex read the amendment implementation and drag input/command flow, then independently ran:

- Full `npm run check` outside sandbox: 58 files passed, 915 tests passed, 18 opt-in live tests skipped. Log: `out-independent-9-check.log`.
- Built Electron smoke `SMOKE_PHASES=m1,m2,m3,m4,m5,m6,m7`: SMOKE PASSED. Live-provider flags cleared; temporary isolated app data. Log: `out-independent-9-smoke.log`. This is focused manuscript/acts/drag smoke, not a full application or packaged run.

No new blocking implementation defect identified. Migration/order, move mapping, random repository invariants, persistence, manuscript saving/recovery and export tests passed. Real pointer devices, screen readers, high DPI and long-outline edge scrolling remain unverified.

Product decisions: recommend retaining Space for keyboard pickup with the visible button and announced instructions; Enter/click remain selection. The approved 8.1 amendment explicitly excluded structural undo, so any acceptance criterion should be clarified to preserve existing text-editor undo, not claim structural undo was delivered. Keep structural undo as a separate future task only if requested. Act revision behavior can remain as documented: indirect slot shifts from chapter moves do not invalidate act metadata edits; this is not a guarantee of whole-outline concurrency protection.

The reported index-build/reorder race is a known minor limitation: a running build can publish older tie-break ordinals until rebuild, without changing passage identity, vectors or citation targets. Do not claim tie-break order is always current; retain the limitation for a future focused fix.

Recommend accepting NF-08 with these limits recorded and proceeding to mention contracts, subject to owner approval. No application source changed, committed or published during this review.
