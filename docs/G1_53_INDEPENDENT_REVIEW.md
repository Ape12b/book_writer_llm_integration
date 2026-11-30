# Independent task 5.3 review — 2026-11-24

Codex reran `npm run check`: 49 test files passed, 788 tests passed, 18 opt-in live tests skipped. Reran built Electron smoke phases `g1,g2,g3,s1,s2` with isolated data, live flags cleared, and explicit `SMOKE_PHASES`: passed. Logs: `out-independent-53-check.log` and `out-independent-53-smoke.log`. This was a focused smoke run, not a rerun of the entire application suite. No new live-provider calls or manual accessibility checks.

The original Save-and-switch consent sequencing defect is addressed: save awaits an explicit outcome, the guard hides its modal, and smoke covers switching/leaving with Confirm, Not now and Escape, including persistence after restart.

## Remaining modification: separate consent write from refresh failure

In `AssistantsPanel.tsx`, `confirmDestination()` wraps both `assistant:confirmScope` and `refresh()` in the same catch. If the confirmation commits and refresh subsequently fails, the catch resolves the save with an error claiming “Its sources stay withheld.” That claim is false when the consent write already succeeded. The user explicitly approved access, so this is inaccurate state/error reporting, not an unconsented transmission finding.

Separate the consent mutation outcome from the UI refresh outcome. After successful confirmation, a refresh failure must report that confirmation was saved but the display could not refresh; do not claim grants remain withheld. Preserve fail-closed handling when the confirmation mutation itself fails. Add fault-injection coverage for both paths, checking persisted grant state, navigation outcome and message accuracy.

No application code modified during this review. G2 remains paused pending acceptance.
