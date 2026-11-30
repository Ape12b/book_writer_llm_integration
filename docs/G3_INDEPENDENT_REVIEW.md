# Independent G3 review — 2026-11-24

Codex inspected capture storage validation, local transaction/idempotency, reader-selection context and assistant attachment wiring. Independently reran:

- Full `npm run check`: 68 test files passed, 1079 tests passed, 18 opt-in live tests skipped. Log: `out-independent-g3-check.log`.
- Built Electron smoke `SMOKE_PHASES=k1,k2`: 59 PASS, zero FAIL, SMOKE PASSED. Isolated temporary data, live-provider flags cleared. Log: `out-independent-g3-smoke.log`. Not a full application or packaged run.

No blocking implementation defect identified in reviewed paths. Capture saves locally without changing grants; source identity and assistant metadata are checked against catalog records. Passing tests cover stale conflict, duplicates, capture from all three readers, assistant answer capture without requests, persistence, source removal, source jump and return. Reviewed generated `k1-dialog-conflict.png`: error and Save/Cancel remain visible, with note content retained.

## Checklist wording correction

The G3 manual checklist says asking an assistant about a passage should make “What was sent” show only the question. That is inaccurate for requests with a selected passage: `AssistantSidebar` attaches selected book text and the sent-context display shows it. The correct acceptance is: the original request accurately lists question, selected passage and any authorized retrieved context; clicking Save idea creates no additional model/network request and does not alter grants. Correct the documentation without changing the intended contextual assistant behavior.

## Limits and recommendation

Assistant-answer-to-reading-location association exists only in memory; capturing an old answer after restart retains assistant provenance but not the original reading snapshot. Keep that explicit and consider persisted associations as a future improvement. Quote verification against full book text and relocation of changed passages are not implemented. Native input, accessibility, scaling, packaged build and new live-provider checks remain unperformed. Earlier PDF/drag flakes remain unresolved.

Recommend accepting implemented G3 with these recorded limits if the owner agrees, correcting the manual checklist, and proceeding to G4 analytics in the approved order. No application code changed, committed or published during review.
