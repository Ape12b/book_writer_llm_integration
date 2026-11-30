# Independent Task 10.1 review — 2026-11-24

Codex inspected contract version 2, preserved node surface text, metadata-only canonical-title lookup and ambiguous-anchor handling. Independently reran full `npm run check` outside sandbox: 59 test files passed, 949 tests passed, 18 opt-in live tests skipped. Output: `out-independent-101-check.log`.

The requested fixes are implemented. Mention text is preserved independently of lore identity and canonical title, with rename/deletion and alias tests. Relocation no longer chooses a nearest occurrence when several quote-plus-context matches exist in the original block; it returns stale/ambiguous. Repeated and equal-distance cases pass. Original exact-location resolution and uniquely supported relocation remain intact.

No blocking modification identified. No cached canonical title is required for manuscript rendering because stored surface text survives a missing target. Version-1 nodes are rejected rather than migrated; current repository search shows mention nodes only in the domain module and tests, consistent with the feature not yet having an editor writer.

No smoke rerun was needed for this domain-only slice; editor, save/recovery, word count, export and retrieval integration remain Task 11 and must not be represented as complete. No live or manual checks performed. Recommend proceeding to Task 11 with integration acceptance coverage. No application code changed or commits made during review.
