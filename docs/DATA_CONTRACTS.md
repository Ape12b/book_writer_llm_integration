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
