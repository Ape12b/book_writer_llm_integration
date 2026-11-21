# Technical decisions

Recorded 2026-11-21 (Task 1). Versions come from the npm registry at that date; runtime facts come from official Electron and Node.js documentation and release data. Re-verify at Task 15 (release). "Verified" means exercised in this repository, not only read.

## Chosen now

| Area | Decision | License | Basis |
| --- | --- | --- | --- |
| Desktop shell | Electron 45.4.1 | MIT | Reuses the supplied HTML/Canvas scene unchanged. Electron's security checklist (context isolation, sandbox, no Node in renderer, CSP, navigation and window-open limits, IPC sender validation) is implemented in `apps/desktop/src/main/index.ts`. Verified by `npm run smoke`: sandboxed renderer sees no `require`/`process`. |
| Build tooling | electron-vite 6.0.0, Vite 8.3.8, `@vitejs/plugin-react` 6.3.0 | MIT | electron-vite peer range accepts Vite 8. Build verified. |
| UI | React 19.3.1 + TypeScript 7.0.2 | MIT / Apache-2.0 | Many panes and routes. The academy scene stays plain Canvas. |
| Tests | Vitest 5.1.1 | MIT | Domain/storage/adapters run in plain Node. |
| SQLite | Built-in `node:sqlite` (Electron 45.4.1 embeds Node 24.22.3, SQLite 3.54.1) | n/a (runtime) | No native module to rebuild or ship. Node documents it as release candidate (stability 1.2), so the storage package hides it behind its own interface and `better-sqlite3` 13.2.0 (MIT, needs native prebuild/rebuild) is the fallback. Verified in Electron and Vitest: foreign keys on, transaction rollback works. WAL, foreign keys and `synchronous=FULL` on a file database are verified in Task 2 tests. |
| Credentials | Electron `safeStorage` async API (`encryptStringAsync` / `decryptStringAsync`) | n/a | The synchronous API is deprecated and removed in Electron 46. On Windows keys are protected by DPAPI: other Windows users cannot read them, but other apps running as the same user can. Ciphertext stored in the catalog DB, never plaintext. Implemented in Task 11. |
| Workspace layout | npm workspaces: `apps/desktop`, `packages/domain`, `packages/storage`, `tests` | n/a | Matches `structure.md`. Workspace packages are bundled through aliases, so they are not published dependencies. `packages/documents` and `packages/ai` are created when Tasks 6 and 11 start. |

## Candidates, not yet adopted (decide in the task that needs them)

| Need | Candidate | License | Notes |
| --- | --- | --- | --- |
| Rich-text editor (Task 4) | TipTap 3.35.0 over ProseMirror 1.25.13 | MIT | Structured JSON documents and stable block IDs need a spike. |
| PDF (Task 8) | pdfjs-dist 6.5.438 | Apache-2.0 | Provides page rendering and text layer. |
| EPUB (Task 7) | Own adapter over zip extraction (fflate 0.8.3, MIT) and sanitizer; `epubjs` 0.3.93 (BSD-2-Clause) only if a spike shows it is acceptable | | Untrusted content needs strict path and size limits. `epubjs` is old; confirm maintenance first. |
| DOCX import (Task 9) | mammoth 1.13.0 | BSD-2-Clause | Reading conversion with messages for unsupported content. |
| DOCX/EPUB export (Task 9) | docx 9.16.0 | MIT | Verify by reopening outputs independently. |
| HTML sanitizing | DOMPurify 3.4.18 | MPL-2.0 OR Apache-2.0 | Choose the Apache-2.0 option for notices. Needs a DOM, so run it in the renderer or a worker. |
| Vector search (Task 12) | Persisted vectors with bounded brute-force search first; `sqlite-vec` 0.1.9 (MIT OR Apache-2.0) only after a scale check | | Extension loading must be enabled explicitly in `node:sqlite`. |
| Installer (Task 15) | electron-builder 26.18.0 (NSIS) | MIT | Not installed. Verify on a clean Windows profile. |
| Electron fuses (Task 15) | `@electron/fuses` 2.1.3 | MIT | Disable `runAsNode` and similar before release. |

## Licensing implications

- All adopted packages are MIT or Apache-2.0. Electron bundles Chromium and other components with their own licenses; the packaged app must ship Electron's `LICENSE` and `LICENSES.chromium.html`. Add to the notices when packaging (Task 15).
- Project code stays MIT (root `LICENSE`). The owner still has to confirm the copyright holder before publication.
- Supplied artwork provenance is unresolved. See `THIRD_PARTY_NOTICES.md`.

## Specification notes and conflicts found

1. `design/asset-manifest.json` room routes are `/library`, `/writing`, `/tower`, `/grove`, while `design.md` requires `/writing/:projectId/...`, `/tower/:projectId`, `/grove/{tab}`. Decision: keep the manifest as hotspot data and treat its route as the section root. The router redirects roots to the last-used project or tab (Task 3).
2. `hackathon.md` and `KIROWEEN_SUBMISSION.md` say rules were verified on November 21, 2026 and give a December 4, 2026 deadline. I did not re-verify the Devpost pages in Task 1. Recheck at Task 15.
3. The repository root also contains unrelated experiments (`cat_model/`, `frog_2d/`, `frog_scene/`, `frog_*.py`, `sketch_reference/`, `.preview-tools/`, `prototype/`). They are untracked, there are no commits yet, and `.preview-tools` is git-ignored. Before the first commit decide whether to commit or ignore the others. `scripts/check-repo.mjs` blocks production code from referencing them.
4. `design/*.zip` is git-ignored but `README.md` describes the handoff ZIP as a deliverable. The ZIP can be regenerated, so this is not a blocker.
5. The Grove spec says the status may go dormant while its navigation stays available. Honored in the design for Task 3. No conflict.
6. Task 1 lists "choose project license before public submission". MIT is the existing proposal; owner confirmation is still open and tracked in `docs/KIROWEEN_SUBMISSION.md`.
## Storage decisions (Task 2)

- The catalog is `catalog.sqlite` in the data directory (`%APPDATA%\Nocturne\NocturneData` by default via Electron `userData`; override with `NOCTURNE_DATA_DIR`). Schema versions use `PRAGMA user_version` and each migration runs in its own transaction.
- Editor content is stored as structured JSON with block ids, plus derived plain text and word count. Every save adds an immutable `document_revisions` row in the same transaction.
- Recovery drafts are files under `recovery/`, one latest draft per document, written with fsync and atomic rename before the database commit. They are independent of the database so a database failure cannot lose them.
- Order keys are zero-padded counters for now. Reordering (Task 4) renumbers siblings in one transaction.
- Restore only writes into an empty or new directory and verifies checksums, integrity and foreign keys before the new directory replaces the staging one.
- Credentials are not part of any backup. No credential storage exists yet.
## Academy shell decisions (Task 3)

- Routing uses the URL hash (`#/writing/<id>/lore`). It works from `file://` in the packaged app, never reloads the process, and keeps history. Route parsing is in `packages/domain/src/routes.ts`; malformed links fall back to the Academy.
- The owl, cat and water modules were ported to TypeScript under `apps/desktop/src/ui/academy/scene/` with the same math, timings and sprite sheets. Image URLs are injected instead of resolved relative to an HTML file, and a single `SceneClock` replaces the inspector's loop. The originals in `design/layers` are unchanged and remain the reference. Unit tests check timings and loop points.
- Scene images are imported straight from `design/layers` and bundled by Vite into `out/renderer/assets`. `06-animals.png` is not used, to avoid duplicate creatures.
- Hotspot polygons are copied from `design/asset-manifest.json`; a test fails if they drift apart. Highlighting uses an SVG clip of `05-buildings.png` with the reference's glow filter. Each hotspot is a separate semantic button.
- Remembered room context (`lastByRoom`) is stored in `workspace_state` and the active project in settings, so both survive a restart.