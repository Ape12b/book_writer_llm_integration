# Independent G1 review — 2026-11-24

Reviewed by Codex directly, not delegated to Kiro.

## Automated checks

`npm run check` passed: 49 files, 788 tests passed, 18 opt-in live tests skipped. All `NOCTURNE_LIVE_*` flags were removed from the test process. Added one regression in `tests/integration/assistant.test.ts`: after a locally approved assistant moves to an online connection without consent, source scope is withheld, source-backed chat returns `no_sources`, and the fetch sentinel records zero requests. Initial versions of the new assertion referenced the wrong result field; corrected to `message.note` and reran the full check successfully.

Full Electron smoke execution passed, tracked in `out-independent-smoke.log`. The first sandboxed invocation built successfully but Electron exited with code 2147483651 before phase assertions. The outside-sandbox retry used the runner's temporary app data, with live smoke flags and phase filters cleared. Reviewed the generated `g2-provider-after-restart.png`: the model table and explanatory text are readable at that captured size; this is not a screen-reader or display-scaling check.

## Required modification

The assistant Save-and-switch flow is not coordinated with destination confirmation. `AssistantsPanel.save()` opens a confirmation via `setPending`, then returns success immediately. `navGuard.answerNavigation()` consequently completes the requested navigation/switch without waiting. Within the panel, confirmation may remain while a different assistant is selected; leaving the panel may remove it entirely. This is a source-confirmed UI sequencing defect, not evidence of source leakage.

Make that sequence explicit: resolve the confirmation before completing the requested switch, or deliberately defer confirmation to a clearly labelled pending state without opening an orphaned modal. In either design, Not now must keep grants inactive and the requested navigation must have an unambiguous outcome. Add smoke coverage for dirty assistant → farther destination → another assistant or another page → Save, testing Confirm and Not now, displayed assistant identity, absence of stacked/orphaned dialogs and withheld source scope. Existing assistant switch smoke covers Stay/Discard, while ordinary Save has separate consent checks; the combined path is absent.

## Documentation correction

The manual claim that every unassigned connection reports Unknown is too broad. Unassigned OpenAI-compatible connections do; native Ollama connections intentionally query the Ollama protocol's loaded state. Qualify the manual check accordingly. No behavior change is needed for Ollama.

## Limits

No new live-provider calls, screen-reader verification or physical keyboard walkthrough. Application implementation unchanged; only the regression test and this review were added. G2 acceptance remains the owner's decision.
