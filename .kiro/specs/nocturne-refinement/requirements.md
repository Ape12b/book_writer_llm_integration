# Refinement requirements — 2026-11-24

This user amendment supersedes graph-first Astronomy Tower delivery for the next refinement. Preserve existing alpha task history; do not implement original Tasks 10 or 13b as part of analytics. Acceptance criteria for every card are in the "Card acceptance criteria" section at the end of this file. This spec (requirements, design, tasks) is the only progress tracker; `docs/pm/` (the Kanban) is an unused reference and is not maintained.

## Tower

Deliver NF-01–03: per-scene/chapter word analytics and per-lore-entry mention counts with evidence drill-down. Existing live editor counts are not a substitute for project-wide analytics. Define counting rules, exclusions, ambiguity and stale-data behavior explicitly.

Use separate modules for analytics queries, mention indexing, evidence/anchor resolution and presentation. Storage and IPC own validation; the UI consumes typed query results. Reuse stable document/lore identities without requiring graph entities. A future relationship module can consume these contracts, but analytics must not import graph rendering, graph persistence or graph algorithms. Persisted indexes require versioning and rebuild support. Derivations must identify the source revisions they describe.

Relationship graphs and temporal analysis remain separately deferred (NF-11–12). No pronoun resolution, semantic relationship extraction or graph UI in the current analytics slice.

## Grove

Deliver NF-04–06 as separate reviewable slices: provider presets, explicit discovery and contextual help. Preserve existing manual/custom configuration and independent generation/embedding tests. Provider definitions should describe endpoint defaults, adapter, authentication, required fields, capability/discovery support and official help links; verify current provider documentation during implementation. Model IDs should come from supported discovery or manual entry, not a universal hardcoded list. Never treat discovery as proof that inference works.

Keep secrets protected, preserve source consent, and do not silently replace populated fields or load models. Use existing connection services behind a provider registry rather than putting provider logic directly in form components.

## Other proposals and process

NF-07–09 are Book Foundry comparison candidates. NF-10 comes from the user's unified reading/writing pitch. Audit existing functionality before adding duplicate implementation. For each selected card, refine design/tasks, implement a bounded change, run relevant validation and move to Review with evidence. Mark Done only after its criteria are met. Do not automatically start deferred work.

---

## Amendment 2026-11-24: execution order and shared contracts (supersedes the Tower-first ordering above)

The owner reordered the refinement. Execute in this order, one group at a time: **G1 Grove connections (NF-04..06) -> G2 Book Foundry-inspired improvements (NF-07, NF-08, NF-13, NF-09) -> G3 reading/writing workflow (NF-10) -> G4 Tower analytics (NF-01..03, last)**. NF-11 (relationship graphs) and NF-12 (temporal analysis) stay Deferred with extension interfaces only. Original alpha task history in `.kiro/specs/nocturne/tasks.md` is preserved; original Tasks 10 and 13b remain deferred.

Reconciliation: NF-01..03 keep their scope but move to G4 and now depend on G2 contracts. NF-09 no longer depends on NF-02; NF-13 (new) defines mention identities and anchors that NF-09 produces and NF-02 consumes. Source classes: NF-07, NF-08, NF-09 are source-confirmed Book Foundry comparison features; NF-04..06, NF-10, NF-13 and NF-01..03 are user requests; NF-12 is a research idea.

### R1 Grove connections (NF-04, NF-05, NF-06)
1. WHEN the user picks LM Studio, Ollama, OpenAI or Custom, the form SHALL prefill editable adapter, endpoint, authentication and model fields from a provider registry, and SHALL NOT overwrite populated fields without asking.
2. Discovery SHALL run only on an explicit Detect/Refresh against the preset default or configured endpoint, with timeout and cancel, no network scanning, and a manual model entry fallback.
3. The UI SHALL report separately: server reachable, model listed, model loaded (only where the runtime exposes it), generation test passed, embedding test passed. Chat and embedding models SHALL stay separate. Capability SHALL NOT be inferred from model names.
4. The app SHALL NOT start runtimes, download models or load models, and SHALL keep secrets in OS-protected storage and keep destination consent.
5. Each of endpoint, API key, model ID and embeddings SHALL have a keyboard-accessible help control with explanation and an official documentation link verified at implementation time.
6. A provider preset beyond the four SHALL be added only with a passing adapter-shape test and verified documentation.

### R2 Book Foundry-inspired improvements (NF-07, NF-08, NF-13, NF-09)
1. Import staging SHALL preview classification (manuscript, lore, brainstorming) and hierarchy, allow correction/exclusion/cancel, and apply atomically; originals, provenance and duplicate handling SHALL be preserved.
2. Acts SHALL be optional above chapters, preserve existing IDs and outlines through migration, support drag reorder with keyboard alternatives, and keep save/recovery and export order correct.
3. Shared contracts (NF-13): versioned MentionTarget/Mention/Anchor types in packages/domain with alias, case, overlap and exclusion rules, revision-aware anchor resolution and stale detection, with no graph or analytics dependency.
4. Inline @ mentions (NF-09) SHALL bind to lore entry IDs, survive renames and aliases without rewriting manuscript text, offer confirmed create/append-lore from selection, and require preview plus single-action undo for any replace-all.

### R3 Unified reading/writing (NF-10)
1. A reading selection or assistant idea SHALL be saved to a chosen project's brainstorming section only after explicit confirmation, editable first, with book/revision/location/quote provenance, duplicate-submission protection, and no AI requirement. Cloud use SHALL respect source approvals; capture SHALL NOT transmit text.

### R4 Tower analytics (NF-01, NF-02, NF-03) - last
As in the Tower section above, plus: consume NF-13 identities and anchors without new identity schemes; separate modules for counting, mention indexing, evidence navigation and presentation; versioned persisted indexes with rebuild; stale-data states; accessible tables with charts; works without an LLM or graph module.

### Process
Progress is tracked only by the checkboxes in `.kiro/specs/nocturne-refinement/tasks.md`. A task is checked only after implementation and relevant validation; a card is complete only when all its tasks are checked and its acceptance criteria are met, with evidence and limitations recorded in docs/VALIDATION_LOG.md. Automated, live and manual results are reported separately. Nothing is committed or published automatically.
## Approval record 2026-11-25
Owner approved scope and order. Decisions: priorities unchanged (group/order fields enforce sequence; analytics last); NF-13 stays a separate card; **a group starts only when the previous group is Done** (never bypassed, never marked Done on unverified work; when manual acceptance needs the owner, report the specific checks). Additional requirements: lore mention identity survives renames; deleted or missing lore targets are handled safely (shown as unresolved/removed, never crash, never lose the text); exports (DOCX, EPUB, and any text export) SHALL write readable names even though the editor resolves names dynamically (resolve at export time; if the entry is missing, use the last known label stored on the mention) [SUPERSEDED 2026-11-26 by R2.7 / task 10.1: exports write the author's surface text and never resolve the live title]. Provider documentation SHALL be re-verified before implementing discovery. Loaded-state information that a runtime does not provide is **unknown, never "not loaded"**. Graphs and temporal analysis stay Deferred. No automatic commit or publish.
## 2026-11-25 tracker decision
The owner dropped the Kanban board. The spec checklist is the only tracker. Group gate unchanged: a group starts only when every task of the previous group is checked and any manual acceptance needing the owner has been reported as specific checks.

## Card acceptance criteria (moved from the retired board, unchanged)

#### NF-04 Connection presets (G1, order 1, P1)
Source: User request. Existing: ConnectionsPanel has manual adapter/endpoint/model/key fields (Ollama and OpenAI-compatible adapters, Task 11). No presets.
- AC1: Offer LM Studio, Ollama, OpenAI and Custom presets from a provider registry (endpoint default, adapter, auth, required fields, discovery/capability support, help links). Selecting a preset prefills EDITABLE fields only.
- AC2: Never overwrite populated fields silently: ask first or fill only empty fields. Save stays explicit.
- AC3: Chat and embedding models stay separate. Reuse credential protection, endpoint validation and consent. OpenAI uses the OpenAI-compatible adapter over https with a key; LM Studio uses the OpenAI-compatible adapter on its local port; Ollama uses the native adapter.
- AC4: No other provider preset is added until adapter support is verified by a test against that provider API shape.

#### NF-05 Detect and select models (G1, order 2, P1, depends: NF-04)
Source: User request. Existing: Test connection lists models and chips fill the model field; generation and embedding tests are separate (Tasks 11-12).
- AC1: Explicit Detect/Refresh against the preset default or configured endpoint only, with timeout and cancel. No scanning of ports or networks and no automatic detection on page open.
- AC2: Show separately: server reachable, model listed, model loaded (only where the runtime reports it, e.g. LM Studio /api/v1/models (current) with /api/v0/models as legacy fallback, Ollama /api/ps; verified 2026-11-24, see docs/TECH_DECISIONS.md "Model discovery"), generation test passed, embedding test passed. Never infer capability from names.
- AC3: Model picker with manual entry fallback, separate for chat and embedding. Explain offline, auth, empty list and not-loaded states.
- AC4: Never start runtimes, download or load models.
- Status (task 4): AC1-AC4 implemented and automatically validated (mock servers; one live read-only check against LM Studio); owner manual checks pending. Spec notes: the old model-name chips from Test connection are removed (Detect models is the single picker); detected models are chosen with a labelled select plus an explicit Use button (arrowing changes nothing); a saved connection does not remember its preset, so LM Studio loaded state is Unknown until the preset is chosen in the form session (Ollama loaded state needs no preset).

#### NF-06 Provider-specific field help (G1, order 3, P1, depends: NF-04)
Source: User request
- AC1: Accessible help buttons (keyboard, labelled, not hover-only) for endpoint, API key, model ID and embeddings, per provider, with official documentation links verified at implementation time.
- AC2: Explain where to find each value and how to enable a local server. Links open through the existing safe external-link path. No secret ever appears in a link, log or help text.
- Status (task 5): AC1 and AC2 implemented and automatically validated; owner manual checks (screen reader, visual review) pending. Spec note: the safe path is now an allowlist of registered documentation pages (previously any https address); the chat model ID and mbedding model fields have separate help.

#### NF-07 Structured import staging (G2, order 4, P2)
Source: Source-confirmed Book Foundry. Existing: DOCX conversion, create-editable-project, EPUB/PDF import, original preservation (Tasks 6-9). No folder staging or classification preview.
- AC1: Preview an import as manuscript, lore and brainstorming with hierarchy and conversion warnings before anything is written.
- AC2: Allow reclassifying, re-nesting, excluding and cancelling; nothing is applied until confirmed, and apply is one transaction.
- AC3: Preserve originals and provenance (source file, hash, location); detect duplicates by hash/title and offer skip/keep both. Extend existing import services.
- Status (task 6): plan builder implemented and automatically validated (read-only; classification, hierarchy, warnings, duplicate detection, limits, cancellation). UI, correction, apply and provenance storage are task 7. See "Task 6 notes" below.

#### NF-08 Acts and drag reorder (G2, order 5, P2)
Source: Source-confirmed Book Foundry. Existing: Chapters and scenes with outline order and rename/move commands; no acts, no drag.
- AC1: Optional acts above chapters (projects without acts behave unchanged) via a migration that preserves stable IDs and existing outlines.
- AC2: Drag-and-drop reorder with keyboard move alternatives and announced results; autosave, recovery and undo remain intact.
- AC3: Exports (DOCX/EPUB) respect act order and report act handling.

#### NF-13 Mention identity and anchor contracts (G2, order 6, P2)
Source: User request. Existing: Lore entries have stable IDs and aliases; scene links are entry-level evidence only. No in-text mention identity.
- AC1: Define versioned domain types: MentionTarget (lore id), Mention (stable id, document id, block id, start/end, quote, matched text, kind explicit|alias, target id), and anchor resolution rules (revision-aware, stale detection). Types live in packages/domain with no graph or analytics imports.
- AC2: Define alias, case, overlap and word-boundary rules and what is excluded (trash, no pronoun resolution).
- AC3: Contract tests with fixtures; documented so NF-02 consumes without changing them.

#### NF-09 Inline lore mentions and selection actions (G2, order 7, P2, depends: NF-13)
Source: Source-confirmed Book Foundry Note: Dependency on NF-02 removed 2026-11-24. This card establishes the shared mention contracts (via NF-13); NF-02 consumes them later.
- AC1: @ lore suggestions in the editor insert a mention bound to the lore entry id, including aliases; a rename of the entry or alias does not change stored mention identity or silently rewrite manuscript text. Interaction (owner decision 2026-11-25, supersedes click opens): a plain click SELECTS a mention and shows its panel; Enter, Ctrl/Cmd+click or the panel's Open lore entry button OPENS the lore entry, with a way back; until the project's lore lookup finishes a mention shows checking, never 
ot found.
- AC2: From selected text: confirmed Create lore and Append to lore actions with provenance back to the quote; no automatic creation.
- AC3: Any replace-all (for example renaming text across the manuscript) shows a preview of every change and is undoable as one action.
- AC4: Existing autosave, draft recovery and revision checks are preserved.

#### NF-10 Reading idea -> project brainstorm (G3, order 8, P2)
Source: User request. Existing: Brainstorm notes exist (title/body/tags) and promotions go note->lore/scene. Reader assistant proposals are for edits only. No reading->brainstorm capture.
- AC1: Save a reading selection or an assistant-generated idea into a chosen writing project brainstorming section after explicit confirmation, with an editable title/body/tags before saving.
- AC2: Preserve provenance: book id and revision, location locator, quote; the note links back to the reader location (resolvable or marked stale).
- AC3: Prevent duplicate submission (idempotency key and disabled-while-saving); direct capture works with no assistant or connection.
- AC4: Cloud assistance for an idea still respects source approvals and destination consent; capturing text never sends it anywhere.

#### NF-01 Tower analytics foundation (G4, order 9, P2, depends: NF-08)
Source: User request Note: Moved to last group 2026-11-24 (was Ready/P1). Depends on acts so counting covers act/chapter/scene.
- AC1: Count words per scene, chapter, act (if any) and project without double counting parent/child text; define tokenization and exclusions; trash excluded.
- AC2: Typed revision-aware queries with stable IDs, incremental updates after committed changes, delete and restore, plus versioned persisted counts with rebuild.
- AC3: Offline, independent of graph storage/rendering and LLMs. Known-count fixtures; existing live editor count is not a substitute.
- Note (task 15, 2026-11-26): analytics derives counts from the document body (`editorJson`) through the shared ordering function, not from the stored `word_count` column, but uses the same tokenizer as the editor so the two agree (checked on the real store). Tokenization, exclusions and limits (including that CJK runs count as one word) are defined in docs/DATA_CONTRACTS.md "Counting contract".
- Note (task 16, 2026-11-26): counts are persisted per document as derived data with the source revision and rules version (migration 15), updated in the same transaction as each document write, and aggregated on read per act/chapter/scene/project. A count that could not be updated, or was made under other rules, is reported stale and never as fresh; the app recounts what is not fresh at every start and the user can rebuild or cancel a rebuild (`analytics:*` commands). The stored `word_count` column of documents with hard breaks is refreshed by a rebuild. The UI (tasks 19-20) is not built yet. See docs/DATA_CONTRACTS.md "Persisted counts".

#### NF-02 Lore mention counts and evidence (G4, order 10, P2, depends: NF-01, NF-09, NF-13)
Source: User request
- AC1: Occurrences and distinct scenes/chapters per lore entry, including zero mentions, consuming the NF-13 mention identities and anchors; no new identity scheme.
- AC2: Separate explicit @ mentions from name/alias matches; flag ambiguity; no pronoun inference. Reindex affected documents incrementally; versioned index with rebuild.
- AC3: Drill from a count to source passages; stale anchors are detected and shown, not hidden.
- Note (task 17, 2026-11-26): the mention index is stored (migration 16) exactly as `extractMentions` produces it, per document, with the document revision, `MENTION_CONTRACT_VERSION` and a fingerprint of the project's live lore titles and aliases; a document is fresh only when all three match, so a lore rename, alias edit, create, delete or restore marks the whole project stale at once and an asynchronous, cancellable reindex repairs it (explicit mentions keep their ids). `analytics:loreMentions` lists every live entry including zero-mention ones with explicit and derived (alias, name) counts apart, distinct scenes/chapters/acts, ambiguous spans apart and never counted, and the explicit mentions of deleted or missing entries apart. `analytics:loreMentionList` gives the stored mention ids and anchors behind a count for the evidence resolver (task 18; not built). The UI (tasks 19-20) is not built. See docs/DATA_CONTRACTS.md "Persisted mention index".
- Note (task 18, 2026-11-27): the evidence resolver (nalytics:mentionEvidence) re-finds each counted mention in the current document (ok / moved / stale changed or ambiguous / missing), returns a bounded excerpt, the act/chapter/scene location, the index freshness and a navigation target, paged and project scoped; the Writing Hall lands on the passage with a visible highlight and a way back to the Tower count, and opens stale or ambiguous passages with an honest notice instead of a wrong highlight. Only an interim evidence list exists in the Tower (tables, filters and charts are task 19). See docs/DATA_CONTRACTS.md "Evidence resolver".

#### NF-03 Tower analytics workspace (G4, order 11, P2, depends: NF-01, NF-02)
Source: User request
- AC1: Charts plus accessible tables in manuscript order with filters and project totals; loading, empty, stale and error states.
- AC2: Lore usage with drill-down to the passage and a way back; Academy return preserved.
- AC3: Modules separated: counting, mention indexing, evidence navigation, presentation. Works with no LLM and no graph module; graph and temporal views plug in later through interfaces.
- Note (task 19, 2026-11-27): the Tower workspace (Words and Lore usage views, charts with table mirrors, filters, sorting, totals, freshness, refresh/cancel, drill-down to passages and back) is built over the existing `analytics:*` commands with a `TowerModuleRegistry`; nothing is registered for NF-11/NF-12. Decisions the criteria did not fix: the project is the app's active project (same picker as the Writing Hall); view state is remembered per project; the chart draws at most 40 bars and says so (the table lists every row); the Lore table is marked out of date as a whole whenever any document's index is stale; sorting Words by words hides act rows. Packaged smoke, person-driven keyboard/screen-reader and scaling QA are task 20. See docs/DATA_CONTRACTS.md "Tower analytics workspace".

#### NF-11 Relationship graphs (Deferred, order 99, P3, depends: NF-01, NF-02)
Source: Deferred original task
- AC1: Requires a separate specification and an explicit owner decision to start. Consumes shared IDs and evidence through interfaces.
- AC2: Analytics must work without graph dependencies. Co-mentions do not establish story relationships.

#### NF-12 Temporal narrative analysis (Deferred, order 100, P3, depends: NF-11)
Source: Research idea
- AC1: Separate story time, narrative order and revision time with evidence and uncertainty.
- AC2: Requires its own discovery and specification; outside current delivery.

## G1 follow-up requirements (owner, before accepting G1)
- R1.7 WHEN the connection form has unsaved changes and the user selects another saved connection or New, THE app SHALL show Save / Discard / Stay. Stay SHALL leave the form, its values and the selection unchanged; Discard SHALL load the target without saving; Save SHALL save then switch, and on save failure SHALL stay on the form with the error and values kept.
- R1.8 Saved connections SHALL store their provider identity (lm-studio, ollama, openai, custom). Connections that existed before this change SHALL read as Custom/unknown until the user explicitly assigns a provider; the app SHALL NOT infer it from address or adapter. Provider-specific discovery (loaded state) and field help SHALL use the stored provider after reopening and restart. Changing the provider is an explicit, saved edit.
Decision (task 5.2, see design.md): the provider is saved on the connection as `unassigned` (shown as Custom / unknown) until the user assigns one. The service rejects a provider that does not fit the server type with a typed error; the form instead sets the provider to Custom with a visible note when the server type is edited away. Discovery by saved id uses the stored provider.

G1 is accepted only after tasks 5.1 and 5.2 are checked and the owner accepts. G2 stays paused until then.- R1.9 (from docs/G1_INDEPENDENT_REVIEW.md) WHEN Save is chosen in the switch/leave guard for an assistant whose save moves it to a farther destination, THE app SHALL resolve the destination confirmation (Confirm / Not now) for that named assistant before completing the requested navigation, or SHALL defer it to a clearly labelled pending state without any modal outliving its form. Not now SHALL keep the grants inactive; the navigation outcome SHALL be unambiguous; no stacked or orphaned dialogs SHALL remain. G2 stays paused until 5.3 is checked and the owner accepts G1.- R1.10 (from docs/G1_53_INDEPENDENT_REVIEW.md) IF the destination confirmation write (assistant:confirmScope) fails, THEN the app SHALL keep the sources withheld and say so. IF the confirmation write succeeds but refreshing the display fails, THEN the app SHALL say the confirmation was saved but the display could not refresh, and SHALL NOT claim the sources are withheld. The navigation outcome for each case SHALL be defined and tested. G2 stays paused until 5.4 is checked and the owner accepts G1.

## G1 accepted by owner (2026-11-25)
The owner accepted G1 (tasks 1-5, 5.1-5.4) with the documented limitations. All G1 manual, provider and accessibility checks listed in docs/VALIDATION_LOG.md remain UNPERFORMED and are not passes. G2 starts now in spec order NF-07, NF-08, NF-13, NF-09. Analytics (G4) stays last; relationship graphs and temporal analysis stay deferred.

## Task 6 notes (NF-07 plan builder, 2026-11-26): decisions the spec did not anticipate (no approved criterion dropped)
- Supported staging input is a folder of `.docx`/`.md`/`.txt` files (recursive) or one such file. EPUB and PDF are not staged; they remain Library imports. Recorded in docs/DATA_CONTRACTS.md ("Import staging plan").
- NF-07 AC1 (preview with hierarchy and conversion warnings before anything is written) is met at plan level by the builder: classification, hierarchy, reused DOCX conversion warnings and duplicate findings, with no writes. The visible preview is task 7.
- NF-07 AC3 duplicate handling: the builder reports duplicates and the plan stores `duplicateResolution` (skip or keep both); an undecided duplicate blocks apply (`validateStagingPlan`), so no default silently skips or keeps. Project-level "same source file" detection needs provenance that does not exist yet; task 7 records it (source file, hash, section) and extends `stagingExistingFromStore`. Until then project duplicates are found by normalized title or alias only.
- Unknown files become brainstorming notes with `confidence: 'low'` ("ask"), never manuscript or lore by guessing; unsupported, oversized, empty, binary, hidden, link and unreadable items are listed as excluded with a reason and cannot be included.
- Count and total-size limits refuse the plan (typed VALIDATION) rather than truncating, so a plan never silently omits files.
- The plan stores no converted content. Apply (task 7) re-reads each source and fails the whole transaction if its SHA-256 differs from the plan.
- Skipping a duplicate chapter leaves its scenes without a chapter: task 7 must skip or reattach them and explain it.
- Scope of task 6 is the builder and contracts only: no IPC, main-process or renderer change, no migration.

## Task 7 notes (NF-07 staging UI and atomic apply, 2026-11-26): decisions the spec did not anticipate (no approved criterion dropped)
- Import lives in a new Writing Hall tab, into the open project or a new project the user titles. Originals are kept as managed files without a Library item; the Library does not list them. Markdown and text keep headings and paragraphs only.
- A lore entry with no derivable type blocks apply until the user chooses one (Custom allowed). A chapter skipped as a duplicate whose scenes are still included needs an explicit choice: skip the scenes or add them to the existing chapter (only when an existing chapter matched).
- A corrected preview is not saveable: leaving or closing asks Discard / Stay. An unmodified preview is discarded silently when the tab is left. Excluding an item also excludes what is inside it, announced.
- Provenance is stored and used for duplicate detection; it is not displayed in the UI yet. No reordering of siblings in the preview (only re-nesting).
- Migration 10 is import staging, so task 8 (acts) uses migration 11.

- R2.5 (from docs/G2_IMPORT_INDEPENDENT_REVIEW.md) WHEN an import apply fails after copying or renaming files, THE app SHALL keep a durable cleanup record of every temporary copy and managed original not yet removed, SHALL forget the record only after cleanup succeeds, and SHALL retry on recovery. Recovery SHALL preserve files referenced by committed source rows, SHALL continue past an individual failed deletion and SHALL NOT abort startup. Database records SHALL stay rolled back. Task 7.1 is implemented and validated (2026-11-26); NF-07 acceptance stays pending owner review.

## NF-07 accepted by owner (2026-11-25)
The owner accepted NF-07 (tasks 6, 7, 7.1). The NF-07 manual checks listed in docs/VALIDATION_LOG.md (screen reader, keyboard walkthrough, native folder dialog, large/OneDrive folders, scaling, packaged-app smoke, real Windows sharing-violation lock) remain UNPERFORMED and are retained as limitations, not passes. Next: task 8 (NF-08 acts).

## Task 8 notes (NF-08 acts migration, commands, ordering, exports, minimal outline UI, 2026-11-26): decisions the spec did not anticipate (no approved criterion dropped)
- Ordering rule (SUPERSEDED by task 8.1 / R2.6, one manuscript-level order): in task 8 chapters in no act came first, then acts. Since 8.1 acts and chapters in no act share one top-level sequence. One function still applies it everywhere.
- Deleting an act keeps its chapters (they leave the act, appended after the chapters in no act). Restoring the act re-attaches those still free; others are reported as skipped.
- Acts and structural edits have no undo and are not revision-journaled (same as existing rename/move); Recently deleted covers act delete. Act commands use an expected revision.
- Empty acts are not exported or shown in the Library preview; the export report says how many were left out.
- Staging (task 7): Act/Part folders still become plain groups; creating acts from them is NOT implemented. Follow-up: add an `act` staging target, validation, apply and provenance for it.
- Not done (task 9): drag reorder, drag announcements. UI is act groups, Add act, rename/move up/down/delete act, chapter "Move to act…", status messages.
- Task 8 status: implemented and automatically validated; manual checks (screen reader, person-driven keyboard walkthrough, high DPI) UNPERFORMED. See docs/VALIDATION_LOG.md.

- R2.6 (owner, 2026-11-25; APPROVED) THE manuscript SHALL have one top-level order containing acts and chapters that are in no act, in any interleaving (for example Prologue, Act I, Interlude, Act II, Epilogue). Chapters inside an act SHALL keep their own order, and scenes SHALL stay inside their chapter. The outline, Library preview, DOCX/EPUB export, knowledge extraction and future analytics SHALL use the same ordering function. Migration SHALL preserve every existing project's order exactly. Move, delete and restore SHALL follow the documented rules in design.md "Ordering amendment (approved 2026-11-25)". Task 9 stays paused until this amendment is approved and implemented.
- R2.6 clarifications (owner approval): act deletion leaves every other item in the same relative order (numeric positions may change); act restore collects eligible former chapters in their recorded original order and leaves the relative order of all other items unchanged. Retrieval SHALL be verified, not assumed: if any indexed content or metadata includes act names, heading paths or positions, the affected derived data SHALL be refreshed on reorder; stable document ids and existing citations SHALL remain valid.
## Task 9 notes (NF-08 drag reorder UI, 2026-11-26)
- Acceptance status per NF-08 criterion is recorded in docs/VALIDATION_LOG.md "Refinement task 9 (NF-08)". Decisions not covered by the spec: Space on an outline row now starts a keyboard move instead of selecting the row (Enter and click select); touch drags start only from the left grip; "after an act" is the bottom quarter of the act heading or the strip below the act group; dropping an unchanged position is a silent no-op with a status message.
## NF-08 accepted by owner (2026-11-25)
The owner accepted NF-08 (tasks 8, 8.1, 9). AC2 clarified: existing text-editor undo must remain intact; structural undo (act changes, chapter/scene moves, drags) is outside the approved scope and does NOT exist; nothing may claim it does. Kept as decided: Space picks up an outline item for a keyboard move, Enter/click select; chapter moves that shift an act's slot do not bump the act revision, act commands do. Retained limitations: an index job running during a reorder commits its old tie-break ordinals until the next rebuild; all NF-08 manual checks (real mouse/touchpad/touch/pen drag, screen reader, person-driven keyboard walkthrough, high DPI, packaged-app smoke, long-outline auto-scroll, exports opened in Word/EPUB readers) remain UNPERFORMED. Next: task 10 (NF-13 mention contracts).

#### Task 10 notes (NF-13, 2026-11-26)
Implemented in `packages/domain/src/mentions.ts`. AC1 text says kind `explicit|alias`; the contract has `explicit | alias | name` (title match vs alias match), as the design already said, and a separate `ambiguities` list. Anchor adds `documentRevision`, `prefix`, `suffix`. AC2 decisions: matching is case-insensitive with NFC folding and accent-sensitive; names shorter than 3 letters/digits and single stopwords never match derived; ambiguous surface forms are reported and counted for no entry; scene notes, titles, lore bodies and deleted documents/lore are excluded from derived matching. Task 11 additions required by the contract and one open owner question (alias mention rendering as live title) are in design.md "Mention contract decisions". No acceptance criterion was dropped.

- R2.7 (owner, 2026-11-25; supersedes the "editor shows the live title" and "exports resolve the live title" parts of the 2026-11-25 approval record) An explicit mention SHALL store the author's written wording as its surface text, separately from the lore entry id. Renaming, re-aliasing or deleting the lore entry SHALL NOT change manuscript text, exports, word counts, retrieval text or anchor offsets; all of these SHALL use the surface text. The current canonical name, or the deleted/missing state, SHALL be shown only as metadata (tooltip, inspector, accessible description). Changing surface text to match the canonical name SHALL be an explicit action with preview and undo (task 12). resolveAnchor() SHALL report an anchor as stale (ambiguous) when its quote plus context occurs more than once in the same block and SHALL NOT pick the nearest occurrence; a unique match still relocates.

#### Task 10.1 notes (NF-13 amendment, 2026-11-26)
Implements R2.7 in packages/domain/src/mentions.ts (MENTION_CONTRACT_VERSION = 2). The mention node is { loreId, text }; no canonical title is cached on it (a cached title would go stale with no safe refresh point; metadata comes from the lore lookup via describeMentionTarget). 
esolveMentionLabel, xportMentionText and 
efreshMentionLabels are removed. 
esolveAnchor returns stale with 
eason: 'ambiguous' and candidates when the full-context match is not unique (original block first, then the rest of the document). The open owner question in the task 10 notes (alias rendering as the live title) is resolved by option 2: the alias stays as written. No data migration: no stored document contained a mention node. Task 11 wiring (editor node, text consumers, exports) and task 12 (explicit replacement with preview and undo) are still to do; planSurfaceReplacement is only the pure preview contract.
#### Task 11 notes (NF-09 inline @ mentions, 2026-11-26)
R2.4 first clause (inline @ mentions bound to lore ids, surviving renames and aliases without rewriting manuscript text) and R2.7 are implemented in the editor, saving/recovery, word counts, search, Library preview, knowledge text and exports. Selection actions (create/append lore) and replace-all with preview and undo remain task 12. Details and decisions: design.md "Task 11 implementation notes", docs/DATA_CONTRACTS.md "Editor behavior of the mention node".

## Task 11 owner decisions (2026-11-25)
- NF-09 interaction wording (supersedes 'click opens'): a plain click SELECTS a mention and shows its panel; Enter, Ctrl/Cmd+click or the panel's Open lore entry button OPENS the lore entry, with a way back.
- Until the project's lore lookup finishes, a mention shows 'checking', never 'not found'.
- Polish follow-up (not scheduled, not done): mention tooltip should prefer above the mention and flip/clamp at viewport edges; today it can cover the line below.
- The PDF smoke timeout ('This PDF took too long to open', p1/p2) recurred in the first full smoke of task 11 and remains UNRESOLVED (cause unknown).
- NF-09 is not complete: AC2 (create/append lore from selection) and AC3 (replace-all with preview and undo) remain pending until task 12 is implemented and validated.

#### Task 12 notes (NF-09 selection actions and replace-all, 2026-11-26)
R2.4 is implemented: Create lore from selection and Append selection to lore (editable confirm dialogs, nothing written until confirmed, provenance to the exact quote, idempotent), and replace-all ("Use canonical name in manuscript", "Rename text across manuscript") with per-item preview, all-or-nothing apply with revision checks, and one Undo that refuses edited documents individually. The lore entry is never renamed by these actions and surface text is preserved everywhere else (R2.7). Details: design.md "Task 12 implementation notes", docs/DATA_CONTRACTS.md.

## G2 accepted by owner (2026-11-26)
The owner accepted G2 (tasks 6-12 incl. 7.1, 8.1, 10.1) with the documented limitations. All G2 manual, optional and accessibility checks remain UNPERFORMED, not passes. Follow-ups recorded in tasks.md (unscheduled): F1 scrollable dialog bodies with visible action footers; F2 warn/block bulk replacement when affected documents have unresolved recovery drafts, preserving the drafts; F3 mention tooltip positioning. Still OPEN: the p1/p2 PDF smoke timeout (cause unknown) and the m6 drag-check flake (act-into-act refused indicator failed once). Passing reruns do not resolve either. Next: G3, task 13.

## Task 13 notes (NF-10 capture command and provenance storage, 2026-11-26)
Backend for R3.1 is implemented; the visible dialogs, project chooser and smoke phase are task 14. NF-10 AC1 (explicit confirmation, editable title/body/tags) is met at command level only: the command takes the confirmed, edited fields and never creates anything by itself; the confirmation dialog is task 14. AC2 (book id and revision, locator, quote; link back, resolvable or marked stale) is met by `note_provenance` plus `capture:provenance` (ok / stale / missing, reader navigation target and a way back). AC3 (duplicate protection, no assistant needed) is met by the idempotency key (the "disabled while saving" half is UI, task 14); `reading` capture needs no connection or assistant. AC4: capture sends nothing (tested) and changes no approval; assistance with a captured note uses the existing approvals.
Decisions the spec did not state (no criterion dropped):
- Same idempotency key with different content is refused (CONFLICT) rather than returning the first result silently, so an edit is never lost without a message. The dialog must use a new key per opening and for changed content.
- A second capture of the same passage under a new key is allowed and reported as `possibleDuplicates`; nothing is dropped and nothing is merged.
- An assistant idea records the assistant, model, connection and destination from the stored answer, and may also carry the book selection the answer was about. It creates no approval, and the saved text is the user's own note.
- The quote is not verified against the book text at capture (storage cannot read EPUB/PDF/DOCX); the book revision, content hash and locator are verified against the catalog. Recorded as a limitation.
- Deleting or purging the source book leaves the note and quote and shows provenance as missing; restoring the book returns it to ok.

## Task 14 notes (NF-10 reader and assistant capture UI, 2026-11-26)

R3.1 is implemented in the UI. AC1: an editable confirm dialog (project, title, body, tags; the quote and source shown read-only) is the only way a note is created; nothing is saved without Save. AC2: the note shows book, location, passage, state (ok / stale / missing, and message-deleted for assistant ideas) and "Open source" with a way back; stale and missing are said plainly, the passage stays. AC3: Save is disabled while saving, one key per dialog content, a double click makes one note, a second capture of the same passage is kept with a non-blocking possible-duplicate notice and a link; with no project the dialog explains and offers to create one; capture works with no assistant, connection or index. AC4: capturing sends nothing (smoke: zero requests to the mock model server and none leaving the renderer) and changes no approval; the dialog says the note is project content and is only usable by an assistant if that project's sources are approved. Kept honest: PDF/DOCX/EPUB selection is described by the reader, so a book whose text moved is found by locator only, not by quote search; the Escape/Discard behaviour for other dialogs and the F1-F3 follow-ups are unchanged.

## G3 accepted by owner (2026-11-26)
The owner accepted G3 (tasks 13, 14) with the documented limitations. Checklist item 3 corrected: 'What was sent' accurately shows the original question, selected passage and authorized context; saving the answer to brainstorm makes no additional network request and changes no source grant. Retained limitation: the reader passage an assistant answer was about is held in memory only, so after a restart older answers are saved without their reading location. All G3 manual, optional and accessibility checks remain UNPERFORMED. Open: p1/p2 PDF smoke timeout and m6 drag flake. Next: G4, task 15 (NF-01 counting service). Relationship graphs and temporal analysis stay deferred.

## NF-10 reading and brainstorming extension (owner approved 2026-12-03)

This amendment records the owner's approved Prose & Plunder plan. It extends the accepted NF-10 capture system; it does not reopen or rewrite the historical acceptance records above. The original L03/G06/product-steering OCR deferral is superseded **only for explicit, selected-region, local English OCR**. Whole-document/library OCR, background extraction and vision-provider integration remain deferred. This implementation is Codex-assisted; it is not attributed to the earlier Kiro implementation.

### Owner-approved journal and Banshee amendment, 2026-12-04

This amendment supersedes conflicting character-presentation and map proposals, without rewriting historical acceptance records. The journal uses a manuscript hierarchy, not a geographical map. Its floating Ideas/References/Lore records retain full editing, provenance, recovery, explicit promotion and multiple planned destinations. Assignment never inserts text or establishes lore. Capture supports any existing writing project and leaves the reader open until explicit navigation.

Cached manuscript summaries are available on hover/focus without inference. Generation and refresh after saved changes are optional and must honor existing model, source and destination permissions, complete bounded scope, cancellation and offline cache behavior. Explore this reference prepares a reviewable text question, with no automatic placement and no new autonomous agent.

The sole active assistant identity is Banshee, shown as a properly animated spectral orb with idle, working, reply-ready and attention states. Replies are text-only. A small chime is optional; pause, reduced motion and refuge states are preserved. The Captain character presentation is retired while goals, deadlines, timers, save/recovery, ship/room environments and historical assets/gallery remain. The Banshee's body is petrified and her spirit remains as guide. New weathering effects, rigs, character video systems, voice, maps and gameplay are outside this amendment.

- **RR-1 — Capture from reading.** A selected EPUB, DOCX or selectable-PDF passage SHALL offer right-click **Add to Brainstorming**, alongside the existing toolbar and Ctrl+Shift+B actions. The original selection SHALL be snapshotted before menu focus changes it, including selections inside EPUB frames; Copy and keyboard menu use SHALL remain available. The same capture form SHALL accept saved authored-manuscript passages. A user SHALL choose any existing destination writing project without changing the current reader route or position merely by saving.
- **RR-2 — Structured ideas.** The original passage and source SHALL remain separate from editable notes/interpretation and optional intended adaptation. Existing notes SHALL retain their content; an absent adaptation SHALL read as empty. An idea MAY have no manuscript placement (**Unassigned**) or multiple explicit placements in the destination project's acts, chapters/scenes or identified sections. Characters, other lore and scenario/event references SHALL reuse existing links. Reference links SHALL NOT silently become intended manuscript placements.
- **RR-3 — Placement integrity.** A placement SHALL use a stored target identity, never its display title as an identifier. New placements SHALL target live records in the note's project; a source passage MAY come from another project. Renaming or removing a target SHALL preserve the note and its saved reference, expose the current/deleted/missing state, and invalidate affected derived note text. Assignment controls SHALL work without an LLM; accessible pickers satisfy the approved “drag or assign” requirement.
- **RR-4 — PDF regions.** A PDF user SHALL be able to select a rectangular region with pointer or keyboard controls and review the image before saving. The saved reference SHALL contain the original PDF identity/revision/hash, page locator, normalized rectangle and rotation, cropped PNG and extraction metadata. Crops SHALL be independently bounded to 4 megapixels and 4 MiB encoded PNG; rejected or oversized work SHALL never be silently truncated. An unavailable or unsuccessful OCR attempt SHALL not prevent saving the selected image and source.
- **RR-5 — Local OCR.** Extraction SHALL operate on the selected image with locally bundled English worker/core/language assets, one cancellable CPU job at a time, without an LLM or remote CDN. Startup, recognition failure and cancellation SHALL release the worker and keep the image available. The user SHALL review/correct extracted text before capture; raw OCR output and the corrected passage SHALL be recorded separately. Corrected passages use the existing 8,000-character quote limit; raw OCR text is separately bounded to 200,000 characters.
- **RR-6 — Durability and permissions.** Note creation, placements and provenance SHALL be committed together with the existing idempotency protections. Region images SHALL be app-owned managed originals included in backup/restore, not disposable derived-cache files. Removing a source or soft-deleting a note SHALL not erase its preserved reference image. Capture, editing and organization SHALL send nothing and SHALL not alter source grants. Knowledge extraction MAY include user-authored adaptation and assignment labels under the existing project approvals; immutable source provenance/images SHALL not be sent implicitly.
- **RR-7 — Assistant and future vision.** The existing assistant MAY draft interpretation/organization suggestions from approved sources. Sending remains explicit; suggestions SHALL not modify notes, placements or manuscript text automatically. Image-only references SHALL be visibly retained for later processing, without presenting current text-only connections as vision-capable. Actual vision submission requires a later compatible capability/attachment/provider contract and explicit user action.
- **RR-8 — Presentation.** The implementation SHALL preserve the approved ocean, antique-gold and spectral-teal language, dark functional surfaces and side-by-side assistant behavior. It SHALL reuse shared reader/capture components and existing note/link infrastructure rather than introduce another agent, scenario subsystem or animation system.

Implementation details are recorded in `docs/DATA_CONTRACTS.md`, section “Reading and brainstorming extension”. Final integration, visual and native-app evidence is tracked separately; this amendment does not claim unperformed checks passed or resolve the historical PDF/drag limitations.
