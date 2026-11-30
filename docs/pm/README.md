> **UNUSED REFERENCE (2026-11-25).** The Kanban board is no longer maintained. The only progress tracker is .kiro/specs/nocturne-refinement/tasks.md; acceptance criteria were moved into that spec's requirements.md. Ignore the workflow instructions below.

# Nocturne refinement Kanban

Open `board.html` directly in a browser. Filter cards, inspect acceptance criteria, and change status. Changes persist only in that browser; Export downloads the updated board as JSON. Give that export to Kiro to reconcile into `board-data.js`, the repository source of truth. Opening the board never writes repository files.

Ready means ready to plan, not already implemented. Use Ready → In progress → Review → Done, recording validation evidence before Done. All cards are proposals; none claim implementation. Start with one selected card, rather than dispatching the entire board.

Comparison is based on Book Foundry source at `D:/book_app` and Nocturne source. Installed Book Foundry executable parity is not verified. Staging, act hierarchy and inline lore actions are source-confirmed comparison candidates. Nocturne already has readers, writing, lore, brainstorming, model connection tests and RAG. Book Foundry research proposals are not treated as built features.

Nocturne's connection panel currently uses manual fields, Save, then Test connection to list models. Listed model chips can populate model selection; generation and embedding tests are separate. Presets, local discovery and field help are proposed improvements.

Kiro: read `.kiro/specs/nocturne-refinement/requirements.md` and `docs/pm/board-data.js`. Preserve original task history. Original Tasks 10 and 13b remain deferred. Analytics is the next Tower scope, independently of graphs.

## Plan of 2026-11-24 (proposed, awaiting owner approval)

Execution order: G1 Grove (NF-04, 05, 06) -> G2 Book Foundry-inspired (NF-07, 08, NF-13 contracts, NF-09) -> G3 Reading->brainstorm (NF-10) -> G4 Tower analytics (NF-01, 02, 03, last). NF-11 and NF-12 stay Deferred. The earlier "analytics first" guidance is superseded. NF-09 no longer depends on NF-02; NF-13 (shared mention identity and anchor contracts) is new and NF-02 consumes it. `sourceClass` separates source-confirmed Book Foundry features (NF-07, 08, 09), user requests, and research ideas (NF-12). Specs: `.kiro/specs/nocturne-refinement/` (requirements, design, tasks). Original alpha tasks in `.kiro/specs/nocturne/tasks.md` are untouched.