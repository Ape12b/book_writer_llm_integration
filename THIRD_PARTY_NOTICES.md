# Third-party and asset inventory

Root LICENSE licenses project-owned code/documentation. It does not grant rights to downloaded third-party reference files, dependencies, fonts, book content or brand assets. Resolve this inventory before publication.

| Material | Current provenance | Release action |
| --- | --- | --- |
| Academy layers, mockups, sky and creature sprites | Generated with built-in imagegen; prompts retained | Review provenance/reference rights and list selected generated assets |
| Downloaded stock castle/explosion images and cat/owl motion references | User-supplied style/motion references; some frames extracted for inspection | Not included in handoff ZIP/runtime; obtain permission before any redistribution |
| Reference frames/converted images under design/mockups | Inspection artifacts | Excluded from bundle and ignored by Git; never use as runtime assets |
| `.preview-tools` packages | AVIF/video decoders installed for reference inspection | Excluded from source handoff/runtime; not app dependencies |
| Electron 45.4.1, electron-vite 6.0.0, Vite 8.3.8, @vitejs/plugin-react 6.3.0, React and React DOM 19.3.1, TypeScript 7.0.2, Vitest 5.1.1 | npm registry; exact versions in `package-lock.json` | MIT, except TypeScript (Apache-2.0). Electron's distribution also contains Chromium and Node.js under their own licenses; ship Electron's `LICENSE` and `LICENSES.chromium.html` with the installer. Generate the full transitive list from the lockfile before release |
| Future editor/reader/model SDKs | Candidates in `docs/TECH_DECISIONS.md`; not installed | Record exact package/version/license/notices when adopted |
| Demo books/manuscript | To be created | Use original or appropriately licensed fixtures; do not ship personal books |

No publication or comprehensive rights clearance has been performed by creating this file.
