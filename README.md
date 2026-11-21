# Nocturne — enchanted reading and writing academy

**Status:** Tasks 1–3 are complete: foundation, durable local storage, and the academy shell with real routes. The workspace interiors (manuscript editor, readers, graph, AI) are not implemented yet and say so in the app. See [tasks](.kiro/specs/nocturne/tasks.md) and the [validation log](docs/VALIDATION_LOG.md).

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

`npm run smoke` opens and focuses windows on your desktop for about a minute. Data lives in `%APPDATA%\Nocturne\NocturneData` (development runs use the Electron default `userData` folder); set `NOCTURNE_DATA_DIR` to use another folder. Decisions and dependency licenses are in [docs/TECH_DECISIONS.md](docs/TECH_DECISIONS.md). No Windows installer exists yet.

## Existing checks

```
node --check design/navigation/app.js
node --check design/layers/sky/sky.js
node design/layers/water/verify.cjs
```

These checks do not validate the future application or provide visual sign-off. Full app setup/build/test/package commands must be added as Kiro implements it. No Windows installer exists yet.

## Portable handoff

`design/nocturne-kiro-handoff-v1.zip` contains selected GUI assets, navigation reference, animation source, specifications and documentation, including `.kiro`. Its embedded `HANDOFF_MANIFEST.json` lists file checksums. It excludes inspection tools, raw stock references, unrelated Blender experiments and Git history. It is a development handoff, not a runnable Windows release.

To regenerate the inventory/ZIP: `py tools/package_kiro_handoff.py` (Python + Pillow required only for this authoring helper; not a runtime app dependency).

Project code uses [MIT](LICENSE). Review [third-party/asset notices](THIRD_PARTY_NOTICES.md) before public publication. No GitHub repository publication or hackathon submission has been performed by preparing this handoff.

