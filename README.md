# Prose & Plunder

A haunted pirate ship for reading, writing and building fictional worlds. Cinematic rooms lead into practical desktop workspaces, with local storage and optional, permission-scoped AI assistance.

**[Download the Windows evaluation build](https://github.com/Ape12b/book_writer_llm_integration/releases/tag/kiroween-2026)** — installer, portable ZIP and verified SHA-256 checksums.

Built for **Kiroween 2026** using Kiro's spec-driven implementation, steering and later Codex-assisted integration and visual refinement. [Actual development evidence](docs/KIRO_USAGE.md) distinguishes these contributions. The original internal package name is Nocturne; it remains in storage paths and package identifiers for compatibility.

## Explore the ship

- **The Hold:** import EPUB, PDF and DOCX books, read with remembered positions, find and bookmarks, and capture passages or PDF regions with source provenance.
- **Captain's Quarters:** write and autosave manuscripts with an act/chapter/scene outline, goals and writing sessions, DOCX/EPUB exports, lore and an interactive journal. References can stay unassigned or link to manuscript sections and lore without becoming canon automatically.
- **The Lookout:** inspect real word counts, chapter structure, goals and indexed lore appearances. Follow entity references back into the manuscript. These are manuscript statistics, not invented historical analytics.
- **Main Deck / AI Crew:** configure optional local or hosted model connections and reusable assistant presets. The text-only Banshee uses the existing connections; source access is explicit, and normal chat does not require an open book or a custom preset.
- **The Brig:** meditate or reflect through the whale experience, with a verse and meaning after completion.
- **The Cursed Crew:** inspect the Captain, Prisoner and Banshee in a shared 3D gallery and watch the supplied origin film. The Banshee's petrified body and surviving spirit are distinct.

Reading, writing, journal organization and manuscript analytics work without an LLM connection. Reduced motion, scene pause and readable dark document defaults are available. No cloud account is required.

## Run from source on Windows

Requires **Windows x64, Node.js 24+ and npm 11+**.

```powershell
npm ci
node node_modules/electron/install.js  # only if Electron's runtime is missing
npm run dev
```

The build prepares local English OCR assets from locked dependencies. There is no model download or GPU inference step. The ship and crew use bundled graphics assets; the app keeps one active 3D scene at a time.

```powershell
npm run typecheck
npm test -- --maxWorkers=2
npm run build
npm run check:repo
```

`npm run smoke` opens the real Electron application in temporary profiles. It is a developer check and temporarily focuses application windows. Its reports do not substitute for installer testing or tests on another PC.

## Windows evaluation build

Build an unsigned per-user installer and portable ZIP into a separate, ignored release folder:

```powershell
npm run package --workspace @nocturne/desktop -- --out=kiroween-submission
```

The package contains built application code, runtime assets and license notices. It excludes personal projects, books, credentials, development profiles and QA screenshots. `SHA256SUMS.txt` records generated distributable checksums. Before opening a downloaded installer or extracting the portable ZIP, place the release artifacts and the checksum file in the same directory and run:

```powershell
node scripts/verify-release.mjs 'C:\path\to\SHA256SUMS.txt'
```

This read-only check reports a missing artifact or mismatched SHA-256 digest and exits non-zero; it does not execute the installer. Use the checksum manifest from the official release. A matching hash detects transmission changes but is not a code-signing or publisher-trust guarantee. The verifier itself has an isolated regression test: `node --test scripts/verify-release.test.mjs`.

For a portable build, extract the entire ZIP before running the executable; keep its resources alongside it. The build is unsigned, so Windows may identify the publisher as unknown. There is no automatic updater. Current release and review status is recorded in [the submission checklist](docs/KIROWEEN_SUBMISSION.md); the older [alpha evaluation record](docs/ALPHA_EVALUATION.md) describes an earlier build and is retained as historical evidence.

## Try the Bloodforger demo

The original **Voyage of the Bloodforger** manuscript contains three chapters, nine scenes, 2,958 words, 19 lore entries and 197 explicit named references. The [demo guide](docs/DEMO_GUIDE.md) explains how to create an isolated catalogue using the same storage and indexing code as the app. It contains no personal project data or API keys.

[Classic sample books](sample-books/README.md) provide three public-domain works in each supported reading format, with source and edition notices. They are optional imports, not a copy of the developer's personal library.

## Your data and optional AI

Local files are the working source of truth. Installed/portable builds retain the compatible `%APPDATA%\Nocturne\NocturneData` location; source runs use `%APPDATA%\@nocturne\desktop\NocturneData`. `NOCTURNE_DATA_DIR` selects a separate catalogue. Close the app before copying its data folder for a local backup. Uninstalling does not remove manuscripts or books.

Connect a model in **Main Deck / AI Crew → Connections**. Supported adapters include OpenAI-compatible servers and Ollama; actual capabilities and response quality depend on the configured provider/model. Local reading and writing remain available if the connection fails. Model credentials use the operating system's secure storage. Never commit a data catalogue, API key or private book to this repository.

Selecting a preset is optional. Source-backed assistance requires relevant permissions and indexing; capturing a passage does not silently approve the entire book for a model. Conversation-history sharing is a separate setting. Hosted requests send approved context to the configured provider. No hosted credentials, live model or paid subscription are bundled for judges.

## Scope and limitations

- Windows evaluation application, unsigned installer, no automatic updates. Clean-machine installer acceptance and provider compatibility need assessment separate from source tests.
- EPUB fixed layouts are reflowed; scroll mode works within one book section. PDFs retain page layout. DOCX is converted for reading rather than reproduced with exact Word print pagination.
- Scanned PDF regions can use bundled English CPU OCR. Results need review; image-only capture remains available. This is not a live vision-model service.
- Analytics count manuscript text and indexed lore mentions. Spatial star placement has no analytical meaning. There is no geographical map generator, inferred relationship graph or invented writing-history trend.
- The active Banshee assistant is text-only. Advanced rigging, lip-sync, voice conversion and a curse-breaking game are outside this release.
- Google Drive backup, bidirectional synchronization and simultaneous multi-device editing are not implemented. Local folder backup remains the storage fallback.

## Architecture and Kiro evidence

- [Start in Kiro](KIRO_START_HERE.md)
- [Original requirements, architecture and tasks](.kiro/specs/nocturne/)
- [Refinement requirements, design and tasks](.kiro/specs/nocturne-refinement/)
- [Kiro steering](.kiro/steering/) and [actual Kiro usage](docs/KIRO_USAGE.md)
- [Data contracts](docs/DATA_CONTRACTS.md), [technical decisions](docs/TECH_DECISIONS.md), [acceptance tests](docs/ACCEPTANCE_TESTS.md)
- [Submission release review](.kiro/specs/submission-release/tasks.md)

Root `.kiro` is intentionally tracked. Original specs and initial GUI prototypes were prepared with Codex; Kiro subsequently implemented substantial application features against those requirements. Later journal, assistant, gallery and polish changes are recorded as Codex-assisted. Preparing a handoff is not described as a completed Kiro session.

## License and assets

Project-owned code and documentation use [MIT](LICENSE). Dependencies, fonts, supplied assets, audio, film and sample book editions retain their own provenance and notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and asset folders. Raw downloaded style references and inspection frames are not production assets. An open-source code license does not relicense third-party material.

