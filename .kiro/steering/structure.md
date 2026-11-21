# Repository steering

Existing approved inputs:

- `design/layers/`: source scene assets and independent sky/owl/cat/water animation modules. `sky/sky.js` currently coordinates an inspector; it is not clean production routing code. Extract/reuse module behavior in a lifecycle-managed scene component.
- `design/navigation/`: building hover and return-navigation reference plus internal layout wireframes.
- `design/asset-manifest.json`: portable paths, image dimensions/checksums and normalized hotspot geometry.
- `design/mockups/`: static design references.
- `prototype/`: original realistic experimental UI; keep as reference.
- `docs/`: implementation contracts, asset notes and acceptance tests.
- `.kiro/specs/nocturne/`: requirements/design/tasks to implement.

Suggested new structure (create during implementation):

```
apps/desktop/                 # application boot, native adapters, IPC, packaging
apps/desktop/src/ui/          # academy, library, writing, tower, grove, shared shell
packages/domain/             # data models, commands, validation, provenance rules
packages/storage/            # SQLite schema, migrations, repositories, backup
packages/documents/          # import, extraction, reader and export adapters
packages/ai/                 # providers, assistant profiles, retrieval, citations
tests/fixtures/              # small original or licensed document fixtures
tests/integration/           # workflows and durability/failure tests
```

Other Blender/frog/cat-model folders are separate experiments, not runtime dependencies. `.preview-tools` contains local decoding dependencies used to inspect reference material; do not package it into the app. Do not reference anything in Downloads or `.codex/generated_images` from production code. All selected production concept assets already live in this repository.

Preserve existing assets and prototypes. Put final app code in new application folders. Keep `.kiro` tracked and include reproducible setup/run/build instructions. Do not commit secrets or user books/databases. Re-check any additional repository instructions before implementing.
