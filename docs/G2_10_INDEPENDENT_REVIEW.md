# Independent Task 10 review — 2026-11-24

Codex read the mention contract, label/export helpers and anchor resolver. Independently reran full `npm run check` outside the sandbox: 59 files passed, 942 tests passed, 18 opt-in live tests skipped. Log: `out-independent-10-check.log`. No application UI integration was introduced by this task, so no smoke rerun was performed. No live or manual checks.

## Decision recommended before Task 11

Preserve the author's written surface label, including aliases, independently of the referenced lore ID. Current `resolveMentionLabel`, `exportMentionText` and `refreshMentionLabels` replace it with the current canonical title. That follows the earlier live-title design but changes prose on rename/export, conflicting with the user's broader requirement that aliases not silently rewrite manuscript text. Recommend stored surface text as default; show current canonical title in metadata/help. A deliberate rename-text action needs preview and undo. Align editor text, exports, word counts, retrieval and anchors to the same surface text.

## Anchor ambiguity to correct

Source inspection: `resolveAnchor()` finds all quote-plus-context hits in the original block and chooses the closest via `reduce`, even if multiple hits have identical context (ties select the first). It only requires uniqueness when searching other blocks. This is a heuristic location guess, not conservative resolution. Return stale/ambiguous for multiple eligible occurrences in the original block too, unless a stronger identity disambiguates them. Add repeated-passage tests for two matches in one block, including equal-distance candidates, and preserve unique-match relocation tests. This edge is not covered by the current passing tests, which test duplicate matches across separate blocks.

## Matching limitations

Three-letter minimum and English stopword suppression apply only to derived matches; explicit links remain possible for short names such as Li or Jo. Keep this visible in later analytics and avoid claiming derived matching finds every valid name. Distinguish deterministic per-revision mention keys from persistent entity identity (lore ID).

No application code changed. Recommend resolving the surface-label choice and anchor ambiguity before integrating Task 11. Analytics and graphs remain deferred per the existing sequence.
