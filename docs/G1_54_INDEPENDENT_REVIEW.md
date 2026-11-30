# Independent task 5.4 review — 2026-11-24

Codex inspected `confirmDestination()` and `assistantConsent.ts`, then independently reran:

- `npm run check`: 50 files passed, 792 tests passed, 18 opt-in live tests skipped.
- Built Electron smoke with `SMOKE_PHASES=g1,g2,g3,s1,s2`: passed. Full output retained at `out-independent-54-smoke.log`; check output at `out-independent-54-check.log`.

Live-provider flags were cleared. Smoke used the runner's isolated temporary data and ran outside the sandbox because sandboxed Electron startup failed in the earlier review. This was a focused smoke run, not the entire application smoke suite.

The requested error-path correction is implemented. Confirmation mutation failure and subsequent list refresh failure now have separate outcomes. A successful confirmation retains the returned server view if refreshing fails and does not claim sources remain withheld. The smoke fault scenarios and restart assertions passed, covering both failures during assistant switching and Academy navigation. The previous zero-request-before-consent regression remains in the passing integration suite.

No further blocking modification identified in this review. The documented second Save after failed confirmation means continuing with the assistant saved and sources withheld; this is a UI limitation, not permission escalation. A deferred refresh warning is not visible after leaving the panel; reopening reloads state.

Screen-reader behavior, physical input, display scaling and new live-provider checks were not performed. Do not mark these as passed. Recommend accepting the implementation with those limitations recorded, subject to owner acceptance; this review does not change G1 acceptance or start G2. No application code changed and nothing committed or published.
