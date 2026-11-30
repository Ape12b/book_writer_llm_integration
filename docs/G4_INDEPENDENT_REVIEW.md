# Independent G4 review — 2026-11-25

Codex read both pasted task-20 reports and inspected current source, including count aggregation, derived-index freshness contracts, load-failure status, packaging launcher and release cleanup. The current selective-cleaner implementation corresponds to the later resumed report, not the earlier whole-release cleanup description.

Independently ran:

- Full `npm run check`: 82 files passed, 2 skipped; 1269 tests passed, 20 skipped. Output: `out-independent-g4-check.log`.
- Built development Electron Tower smoke `SMOKE_PHASES=t1,t2`: 93 PASS, zero FAIL, SMOKE PASSED. Output: `out-independent-g4-smoke.log`.
- Existing packaged executable Tower smoke, same phases: SMOKE PASSED. Output: `out-independent-g4-packaged.log`. The runner copies the executable to a temporary directory, uses isolated profile/data, and asserts packaged mode; no rebuild or release cleaning was performed.

Live-provider flags cleared. Reviewed generated Tower Words screenshot: navigation, status, filters and chart are readable at that captured size. This is not a screen-reader/real-input/high-contrast/scaling acceptance check. These are focused Tower smoke runs, not full application smoke. The separate hand-counted and million-word QA drivers, performance claims, forced scale runs and native installer were not independently rerun in this review.

No new blocking functional defect identified. Failed-reload status has a warning headline rather than claiming fresh counts. Relationship graphs and temporal analysis remain separately deferred. F1–F3, PDF timeout and drag flake remain open; this passing Tower run does not resolve them.

## Packaging loss and prevention

The previous run reportedly deleted `release/alpha`; contents are unknown and were not recovered here. Current `package.mjs` calls `cleanRelease`, which only removes recognized output names and preserves unknown entries. Its temporary-folder regression (including nested alpha content) passed in the independent check. No need to rerun a destructive production cleanup merely to prove the helper's behavior. Recovery of old contents is a separate unresolved incident; do not say the prevention fix restored them. If needed, inspect OneDrive recovery history promptly.

Recommend accepting implemented G4 with unperformed manual/accessibility checks and known limitations explicitly recorded, subject to owner acceptance. Use specs as the tracker; keep the PM board retired. No application code changed, committed or published during this review.
