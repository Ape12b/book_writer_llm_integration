# Canonical data and service contracts

All IDs are stable UUIDs. All mutable domain records have `createdAt`, `updatedAt`, `revision`, optional `deletedAt`. Validate foreign keys, project scope and expected revisions at the application-service boundary. Implement these as typed schemas and migrations; this document is not an existing database.

| Record | Required fields / relations |
| --- | --- |
| Project | id, title, author, synopsis, status=draft/inProgress/completed/archived |
| LibraryItem | id, kind=imported/authored, title, author, format, sourceId OR projectId, tags, coverRef, readingStatus |
| SourceFile | id, contentHash, originalName, managedPath, mediaType, byteSize, extractionStatus, sourceRevision |
| Collection / CollectionItem | id/name; unique collectionId+libraryItemId membership |
| Document | id, projectId, kind=chapter/scene, parentId, orderKey, title, editorJson, derivedText, revision |
| DocumentRevision | id, documentId, baseRevision, snapshot, cause=manual/autosave/aiAccept/import/recovery |
| LoreEntry | id, projectId, entityId optional, type, title, aliases, body, tags |
| BrainstormNote | id, projectId, title, body, tags, relatedIds |
| Entity | id, projectId, type, name, aliases, summary, loreEntryId optional, status=established/proposed/rejected, provenance |
| Relationship | id, projectId, sourceEntityId, targetEntityId, directed, type, description, validFromDocId/validToDocId optional, status, provenance |
| EvidenceAnchor | id, ownerType/id, sourceId OR documentId, sourceRevision, locator, quote/context, resolution=resolved/stale/missing |
| GraphLayout | projectId, viewId, entityId, x/y, pinned; saved viewport separate |
| ReaderState | libraryItemId, locator, mode=scroll/paged, preferences, lastOpenedAt |
| Bookmark | id, libraryItemId, label, locator, sourceRevision |
| Connection | id, name, adapterType, localOrOnline, endpoint, modelId, credentialRef optional, capabilities; no secret bytes |
| AssistantProfile | id, name, role, instructions, connectionId/modelId, supported settings, defaultScope |
| SourceGrant | id, profileId/contextId, projectId/sourceId/documentIds, destination scope, allowed, revision |
| IndexChunk | id, source/documentId, revision, text, locator, embeddingRef/modelId/dimension, grant scope |
| IndexJob | id, scope, status, progress, errors, cancellationRequested, indexVersion |
| Conversation / Message | projectId optional, profileId, requestId, role, text, status, retrievedChunkIds/citations, revisions captured |
| ProposedEdit | id, projectId, documentId, baseRevision, targetAnchor, proposedPatch, status, requestId |
| WorkspaceState / Settings | route/tab, active IDs, reading/editor locations, pane sizes, motion/theme preferences |

## Locator discriminated union

- EPUB: source ID/revision, spine item identifier and renderer-supported logical CFI or equivalent stable text anchor.
- PDF: source ID/revision, zero-based page index, optional normalized viewport/selection coordinates and text quote.
- DOCX-derived: source ID/revision, normalized block ID and text offset/quote.
- Manuscript/lore: project/document or entry ID, block ID, revision, optional text offset/quote.

Do not confuse display page numbers (one based) with persisted page indexes. Store the locator kind/version explicitly. Invalid resolution returns a typed status, never a fabricated page.

## Typed application commands

`createProject`, `openProject`, `saveDocument(expectedRevision)`, `reorderDocuments`, `createLoreEntry`, `promoteBrainstormNote`, `importBook`, `cancelJob`, `openReader`, `saveReaderState`, `exportManuscript`, `upsertEntity`, `upsertRelationship`, `resolveEvidence`, `testConnection`, `saveConnection`, `upsertAssistant`, `grantSourceAccess`, `revokeSourceAccess`, `indexSources`, `retrieveContext`, `sendChat`, `cancelRequest`, `acceptProposedEdit(expectedRevision)`.

Commands return success data or structured errors such as VALIDATION, CONFLICT, STORAGE, UNSUPPORTED_FORMAT, PARSE, PERMISSION, PROVIDER_UNAVAILABLE, AUTH, RATE_LIMIT, CONTEXT_LIMIT, CANCELLED. IPC payloads are schema validated. Errors contain safe detail and request IDs, never API keys or unrequested manuscript excerpts.

## Integrity rules

One authored Library item points to one project; it is a view of canonical content. Relationship endpoints must belong to the same project. Lore/entity links are reciprocal and updated transactionally. Deleting a document preserves stale evidence metadata. Source grants are checked when retrieving and when transmitting. Rejected proposals cannot enter established-knowledge retrieval. Revision conflicts return a conflict object for review; no last-writer-wins data loss. Secrets are referenced, not serialized into backups.

## Implemented in Task 5 (migration 2)

LoreEntry (`entityId` reserved, null until Task 10), BrainstormNote, SceneNote (one per document, revisioned), EntityLink (one row per pair, endpoints in canonical order, so both sides see the same record; document-to-document links are rejected; deleted endpoints stay listed and flagged) and Promotion (note, note revision and title at promotion time, target kind lore/scene, UNIQUE per note and kind). Commands: `lore:*`, `note:*` (including `note:promote`), `promotion:forNote/forTarget`, `link:list/add/remove`, `sceneNote:get/save`. `promoteBrainstormNote` above is `note:promote`.

## Implemented in Task 6 (migration 3)

Collection / CollectionItem (unique name case-insensitively; membership unique per pair; deleting a collection removes only the grouping), SourceFile additions (`originalModifiedAt`, `metadata` with language, publisher, identifier, EPUB layout, notices), LibraryItem additions (`lastOpenedAt`, `removedKind` = catalog / original / project) and an ImportJob journal (`import_jobs`: state running / succeeded / duplicate / failed / cancelled, stage, byte progress, managed path written before the rename, failure kind, duplicate refs; the local source path is kept only while a retry is possible). Commands: `library:list/get/update/markOpened/removed/remove/restore/purge`, `import:choose/jobs/cancel/retry/dismiss`, `collection:*`. `importBook` above is `import:choose` (the main process shows the picker); `cancelJob` is `import:cancel`. Managed layout: `originals/<hash>/<name>` for the first copy, `originals/<hash>/<sourceId>/<name>` for further copies; `trash/<sourceId>/<name>` for trashed originals.

## Recovery files for lore entries, notes and scene notes (Task 5/6 durability follow-up)
`recovery/records/<kind>-<recordId>.json`, kind = `lore` | `note` | `sceneNote` (the id of a scene note is its document id). One latest draft per record. Content: `version: 1`, `kind`, `recordId`, `projectId`, `baseRevision` (0 for a scene note that did not exist), `title` (display), `fields` (the COMPLETE editable record: lore `type, customType, title, aliases, body, tags`; note `title, body, tags`; scene note `body`), `contentHash` (SHA-256 of the canonical fields), `savedAt`. Save protocol (`RecordDraftService`): write the file atomically (temp, fsync, rename) before the database transaction, remove it only after the commit and only if it still holds the committed text. If the file cannot be written the save is refused (`recoverable: false`). Files are untrusted on read: file name, kind, ids, field shapes and limits, base revision and checksum are validated; anything else is reported as a corrupt file (never deleted automatically, removed only by an explicit `recordRecovery:discardCorrupt`). Listing (`recordRecovery:list`) classifies each draft: `pending` (record live, same revision), `conflict` (live, revision moved on), `deleted` (in Recently deleted), `missing`; a draft whose text is already stored is removed as a leftover of a committed save. Explicit actions: `apply` (pending only), `applyOverStored` (conflict, confirmed in the UI), `restoreAndApply` (deleted; restore and apply in one transaction), `saveAsNew` (new lore entry or note titled "Recovered: ..."; a scene note becomes a note), `exportText`, `discard`.

## Implemented in Task 7 (migration 4)

ReaderState (`reader_state`, one row per imported library item): `sourceId`, `sourceRevision` (the stored original it was made for), `locator` (nullable), `mode` = scroll/paged, `progress` 0..1 (approximate, sections weighted equally), revision. Reading status stays on `library_items.reading_status` (unread/reading/finished); the first saved position moves unread to reading, finished is changed only explicitly. Bookmark (`bookmarks`): UUID id, library item, `sourceId`/`sourceRevision`, `label` (0 to 200 chars), `locator`, `progress`, revision, `deletedAt` (removal is recoverable through `bookmark:restore`). Both cascade only when the library item row is purged. Reader text preferences are the setting `reader.prefs` (font family serif/sans/mono, size 12 to 40 px, line height 1.2 to 2.4, width narrow/medium/wide, theme dark/light/sepia).

EPUB locator, version 1: `{ v: 1, kind: 'epub', sourceId, sourceRevision, spineIndex, spineId, anchor: int | null, offset: int, progression: 0..1, quote }`; `anchor` is the start-tag index in the section's original XHTML. Validated by `parseLocator` at the command boundary and on read (an invalid stored locator reads as "no saved place"). Resolution (`resolveEpubLocator`): ok / moved (same idref at another index) / stale (other source, other revision or idref gone; carries a reason and the nearest section).

Commands: `epub:open`, `epub:chapter`, `epub:find`, `reader:getState`, `reader:saveState`, `reader:setStatus`, `bookmark:list/add/rename/remove/restore`. `openReader` above is `epub:open`; `saveReaderState` is `reader:saveState`.

## EPUB reader behaviour that users are told about (Task 7 follow-up)
These two sentences are defined once in `packages/domain/src/reader.ts` (`FIXED_LAYOUT_NOTICE`, `SCROLL_MODE_NOTE`), shown in the app, and checked by tests and smoke. If you change them, change them here, in `docs/VALIDATION_LOG.md` and in `README.md` too.
- **Fixed-layout EPUBs are reflowed.** A book whose package says `rendition:layout = pre-paginated` is shown as flowing text with the notice "This is a fixed-layout EPUB. Nocturne does not yet reproduce fixed page designs, so the text is shown reflowed and the original page layout is not preserved." (listed under "About this book" at the top of the reader). Page designs, spreads and absolute positioning are not reproduced. A fixed-layout book made only of page pictures (for example `idpf-page-blanche.epub`) shows one picture per section and has no text to search or anchor to; its saved place is the section and the progression inside it.
- **Scroll mode shows one section at a time.** "Scroll shows one section at a time, not the whole book. Use Previous and Next section to move on." appears next to the progress line in Scroll mode and as the tooltip of the Scroll button. There is no continuous scroll across sections; Pages mode pages within one section and moves to the neighbouring section after the first or last page.
- **Search (`epub:find`, `epub:findCancel`).** Request `{ itemId, query }` (2 to 100 characters after whitespace is collapsed; the renderer never names a path). Response `EpubFindResult`: `{ query, sourceId, sourceRevision, hits, truncated, skipped, slow }`; each hit has `spineIndex`, `spineId` (the package `idref`), `title`, `index` (occurrence number inside the section) and the words around it. A hit is only valid for the returned source revision. It runs in a cancellable worker thread (see `docs/TECH_DECISIONS.md`). Failures are typed: `CANCELLED` (details `reason`: `superseded` or `cancelled`), `TIMEOUT` (details `phase`: `open` or `total`), `WORKER_FAILED`, `NOT_FOUND` (stored file missing), `PARSE`/`UNSUPPORTED_FORMAT` (book unreadable), `VALIDATION`. `skipped` counts sections that could not be searched; `slow` counts the part of that caused by the per-section time limit.

## Implemented in Task 8: PDF reader (no new migration)
Reader state and bookmarks reuse migration 4 unchanged: `locator_json` now holds either locator kind (`parseLocator` in `packages/domain/src/reader.ts` accepts `epub` and `pdf`; a stored location that no longer validates is treated as "no saved place"). New setting `reader.pdfZoom` (`{ mode: 'fitWidth' | 'fitPage' | 'percent', percent: 25..400 }`, default fit width), validated like every setting.

**`PdfLocator`** `{ v: 1, kind: 'pdf', sourceId, sourceRevision, pageIndex, pageCount, offset, quote }`: `pageIndex` is zero-based (the UI shows one-based numbers), `offset` is the fraction (0..1) of the page height at the top of the view, so it survives zoom and window size; no pixel positions are stored. `pageCount` is the count when the place was saved; `pageIndex < pageCount` is enforced on write. `quote` is up to 160 characters of text at the top of the view, empty for a page without a text layer. `resolvePdfLocator(loc, { sourceId, sourceRevision, pageCount })` returns `ok` (page, offset) or `stale` with a `reason` and the nearest page to show (different copy: page 1; changed revision: nearest page; page beyond the end: last page; changed page count: nearest page). Stale places show the explanation in the reader and a warning on the bookmark; the offset is dropped.
Progress is `(pageIndex + offset) / pageCount`. Reading mode (`scroll` or `paged`) is stored per book in `reader_state.mode`; zoom is global (setting).

**Commands.** `pdf:open { itemId }` returns `PdfBookInfo` `{ itemId, sourceId, sourceRevision, title, author, pageCount, sizes[], outline[], outlineTruncated, textMap, analysis, byteSize }`. `sizes` are points after page rotation; `outline` entries are `{ id, title, level, pageIndex | null }`; `textMap` has one character per page (`T` has a text layer, `N` none, `?` not checked); `analysis` is `partial` when some pages could not be checked in time. `pdf:openCancel`. `pdf:bytes { itemId, sourceRevision }` returns `{ sourceId, sourceRevision, data: Uint8Array }`; `CONFLICT` when the stored revision differs. `pdf:asset { kind, filename }` returns one PDF.js support file by allowlisted name (`NOT_FOUND` for anything else, `VALIDATION` for a bad kind). `pdf:find { itemId, query }` returns `PdfFindResult` `{ query, sourceId, sourceRevision, hits, truncated, skipped, slow, pagesWithoutText }` (hit: `pageIndex`, `index` = occurrence on that page, `before`, `match`, `after`); `pdf:findCancel`. Typed failures: `CANCELLED` (details `reason`: `superseded` or `cancelled`), `TIMEOUT`, `WORKER_FAILED`, `NOT_FOUND` (stored file missing), `PARSE` (damaged or not a PDF), `UNSUPPORTED_FORMAT` (password-protected or over 512 MB; also a non-PDF item), `VALIDATION`.

## PDF reader behaviour that users are told about (Task 8)
Defined in `packages/domain/src/pdf.ts` (`pdfTextNotices`, `NO_TEXT_PAGE_NOTE`, `OCR_NOTE`), shown in the app and checked by tests and smoke. If you change them, change them here and in `docs/VALIDATION_LOG.md`.
- **Pages keep their layout; nothing reflows.** Text size and font controls are hidden for PDFs. Zoom (fit width, fit page, 25% to 400%) changes the size of the page, not its layout.
- **Scanned or image-only pages.** "None of this document's N pages has a text layer (a scanned or image-only PDF). The pages display normally, but their text cannot be searched or selected. Nocturne does not provide OCR." For a mixed document: "K of N pages have no text layer (pages 3, 5). They display normally, but ..." (up to 12 page numbers, then "and M more"). Each such page also carries a note, and a search reports how many pages could not be searched. If the check was cut short: "The text check covered only X of N pages, so search may miss text on the other Y."
- **Links, forms and scripts in a PDF do nothing.** No annotation layer is created, so a link inside a page cannot be clicked; use contents, the page box or search.
- **Selection** works on pages with a text layer (transparent text over the page). Highlighting of search hits covers matches inside the one page that was opened from the result list.

## Implemented in Task 9 (migration 5)

- `DocxLocator` joins `ReaderLocator`: `{ v: 1, kind: 'docx', sourceId, sourceRevision, blockId, blockIndex, offset, progression, quote }`. `resolveDocxLocator` returns `ok` (same revision, block found), `moved` (found again by its quote), or `stale` (nearest block, with a reason). Stored in `reader_state` and `bookmarks` like the other kinds.
- `ConversionReport` (`v`, converter id, counts, notices with code/severity/count/message) is produced on every conversion; `StoredConversionReport` (table `conversion_reports`: project id UNIQUE, library item, source id and revision, original name, report JSON, editable-project notices JSON) is stored only when a project is created from a DOCX.
- Commands: `docx:open`, `docx:cancel`, `docx:createProject` (idempotent per `clientRequestId`), `project:conversionReport`, `export:start` (shows the native Save dialog; returns null if cancelled), `export:status`, `export:cancel`. The renderer never supplies a file path.
- Export reads the saved revision of every chapter and scene (`loadExportManuscript`); unsaved editor text is flushed first, and any edits that could not be saved are reported in the UI as not included.
