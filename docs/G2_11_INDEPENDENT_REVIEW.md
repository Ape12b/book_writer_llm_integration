# Independent Task 11 review — 2026-11-24

Codex inspected mention rendering, stored surface text, suggestion logic and IME key guards. Independently ran:

- Full `npm run check`: 63 files passed, 989 tests passed, 18 opt-in live tests skipped. Output: `out-independent-11-check.log`.
- Built Electron smoke `SMOKE_PHASES=m1,m2,m3,m4,m5,m6,m7,m8,m9`: 231 PASS, zero FAIL, SMOKE PASSED. Isolated data, live-provider flags cleared. Output: `out-independent-11-smoke.log`. This is focused manuscript smoke, not the full application or packaged suite; it does not reproduce or resolve the separately reported p1/p2 PDF timeout.

No new blocking implementation defect identified. Surface wording, lifecycle/recovery, mention-aware counts and independently reopened exports passed. Node rendering and plain-text serialization use `text`, while canonical title remains metadata. IME key handling explicitly declines composition events, but real composition remains unverified.

Reviewed generated `m8-mention-tooltip.png`: written aliases remain visible, the selected-mention panel provides actions, and the hover tooltip overlaps the next prose line. Recommend keeping select-first plain click and explicit open action, and the honest checking state before lookup. Tooltip overlap is a polish follow-up: prefer above the mention when space permits, flip/clamp at viewport edges, retain keyboard-accessible information and dismissal. It need not block Task 12.

Copy/paste, native input, accessibility, scaling and packaged checks remain unperformed. NF-09 create/append and replace-all acceptance remain Task 12; do not mark the entire feature Done yet. Recommend proceeding with Task 12 while retaining the PDF timing failure as an unresolved issue. No application source changed, committed or published during review.
