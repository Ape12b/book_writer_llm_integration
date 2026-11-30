# Nocturne — enchanted reading and writing academy

**Status:** alpha. Library, readers (EPUB/PDF/DOCX), Writing Hall, lore and notes, Grove (model connections, assistants, retrieval with citations) and exports work; the Astronomy Tower graph (Tasks 10 and 13b) is deferred and not built. An unsigned Windows alpha build can be produced with `npm run package` (see below and [docs/ALPHA_EVALUATION.md](docs/ALPHA_EVALUATION.md)). Nothing has been published or submitted. See [tasks](.kiro/specs/nocturne/tasks.md) and the [validation log](docs/VALIDATION_LOG.md).

Start with [KIRO_START_HERE.md](KIRO_START_HERE.md). Open the entire repository in Kiro to access specs, source artwork and animation modules.

- [Requirements](.kiro/specs/nocturne/requirements.md), [architecture](.kiro/specs/nocturne/design.md), [implementation tasks](.kiro/specs/nocturne/tasks.md).
- [GUI asset guide](docs/UI_ASSET_HANDOFF.md), [data contracts](docs/DATA_CONTRACTS.md), [acceptance tests](docs/ACCEPTANCE_TESTS.md).
- [Kiroween release checklist](docs/KIROWEEN_SUBMISSION.md), [actual Kiro usage log](docs/KIRO_USAGE.md), [third-party notices](THIRD_PARTY_NOTICES.md).

## Preview without installation

Open `design/navigation/index.html` in Edge or Chrome. Hover/focus each building, enter a workspace, switch layout tabs and return with Academy. All content is sample-only and the reference does not save data.

Open `design/layers/index.html` for the separate animated academy inspector. It contains aurora/clouds, owl flight/landing/return, same-color cat transformations and water shimmer. Window lights remain static. The older realistic prototype is under `prototype/`.

## Setup, run and test (Windows)

Requires Node.js 24 or newer and npm 11.

```
npm install
node node_modules/electron/install.js   # only if node_modules/electron/dist is missing
npm run dev        # development window
npm run check      # repo hygiene + typecheck + unit tests
npm run smoke      # build, then drive the real app (several restarts) with input events; screenshots in apps/desktop/out/smoke-shots
npm run build      # production bundles in apps/desktop/out
```

`npm run smoke` opens and focuses windows on your desktop for about a minute. Data of an installed or portable build lives in `%APPDATA%\Nocturne\NocturneData`; development runs use the Electron default `userData` folder (`%APPDATA%\@nocturne\desktop`). Set `NOCTURNE_DATA_DIR` to use another folder. Decisions and dependency licenses are in [docs/TECH_DECISIONS.md](docs/TECH_DECISIONS.md).

## Windows alpha build (unsigned)

```
npm run package         # build, installer + portable zip + SHA256SUMS.txt in release/ (git-ignored)
npm run smoke:packaged  # full smoke suite against the packaged exe, in a temp profile
npm run licenses        # refresh the generated dependency table in THIRD_PARTY_NOTICES.md
```

How to install, SmartScreen notes, data location, AI setup, known limitations and a manual checklist: [docs/ALPHA_EVALUATION.md](docs/ALPHA_EVALUATION.md). Packaging decisions: [docs/TECH_DECISIONS.md](docs/TECH_DECISIONS.md) ("Packaging decisions"). No release has been published; the installer's install/uninstall has not been tested yet.

## Reading EPUBs (Task 7)
Import an EPUB in the Library and choose Read. What to expect:
- **Fixed-layout EPUBs are reflowed.** Page designs are not reproduced; the reader shows the text (or the page pictures) as flowing content and says so in a notice at the top: "This is a fixed-layout EPUB. Nocturne does not yet reproduce fixed page designs, so the text is shown reflowed and the original page layout is not preserved."
- **Scroll mode shows one section at a time**, not the whole book: "Scroll shows one section at a time, not the whole book. Use Previous and Next section to move on." Pages mode pages within a section and moves on to the next one after the last page.
- Book fonts, colours and scripts are never applied, remote images are blocked, and your original file is kept unchanged. Search runs in the background and can be cancelled.
- Only a small set of EPUBs has been tested (see `tests/fixtures/epub/README.md`); manual acceptance and wider compatibility testing are still open.

## Reading PDFs (Task 8)
Import a PDF in the Library and choose Open. What to expect:
- **Pages keep their layout.** Nothing reflows. Scroll shows the pages one after another; Pages shows one page at a time. Zoom: fit width, fit page, or 25% to 400% (your choice is remembered). Type a page number in the page box (1 to the page count), or use the contents (the PDF's own outline, when it has one), bookmarks and find.
- **Scanned PDFs display normally, but their text cannot be searched or selected.** The reader says which pages have no text layer. Nocturne does not provide OCR.
- **PDFs are treated as untrusted:** scripts, forms and links inside a PDF do nothing, nothing is fetched from the network, and your original file is kept unchanged. Search runs in the background and can be cancelled.
- Only original test PDFs have been tested so far; manual acceptance and real-world PDFs (very large, JBIG2/JPEG 2000 scans, unusual fonts) are still open.
## Existing checks

```
node --check design/navigation/app.js
node --check design/layers/sky/sky.js
node design/layers/water/verify.cjs
```

These checks do not validate the future application or provide visual sign-off. App setup, build, test and package commands are in the sections above.

## Portable handoff

`design/nocturne-kiro-handoff-v1.zip` contains selected GUI assets, navigation reference, animation source, specifications and documentation, including `.kiro`. Its embedded `HANDOFF_MANIFEST.json` lists file checksums. It excludes inspection tools, raw stock references, unrelated Blender experiments and Git history. It is a development handoff, not a runnable Windows release.

To regenerate the inventory/ZIP: `py tools/package_kiro_handoff.py` (Python + Pillow required only for this authoring helper; not a runtime app dependency).

Project code uses [MIT](LICENSE). Review [third-party/asset notices](THIRD_PARTY_NOTICES.md) before public publication. No GitHub repository publication or hackathon submission has been performed by preparing this handoff.

