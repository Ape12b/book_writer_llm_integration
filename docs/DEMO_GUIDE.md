# Voyage of the Bloodforger — demo guide

This original short novel provides a reproducible project for demonstrating writing, lore and manuscript analytics. It contains no personal manuscript, connection credentials or imported book data.

## Create an isolated demo catalogue

After installing source dependencies, close every app process that uses the destination catalogue. From the repository root:

```powershell
node scripts/demo/install-bloodforger.mjs --data-dir ./app-data/bloodforger-demo --allow-create --select --report ./artifacts/bloodforger-demo.json
$env:NOCTURNE_DATA_DIR = (Resolve-Path ./app-data/bloodforger-demo).Path
npm run dev
```

The installer uses the app's real project, document, lore and mention repositories. It validates input before writing, creates the project transactionally, checks all mention anchors and rebuilds real counts. Repeating it identifies the existing demo instead of duplicating or overwriting author edits. For an existing catalogue it saves a catalog snapshot first and checks that existing project bodies/lore remain unchanged. Prefer the fresh isolated directory above when demonstrating or testing.

The installer script bundles its runner with `rolldown` into the Git-ignored `.preview-tools/bloodforger-installer/` folder before it runs. The locked Vite/electron-vite build dependency tree supplies `rolldown`; the release preparation verified that resolution with `npm ls rolldown`. That temporary folder is a local generated artefact and must not be packaged or committed. This dependency check was performed by the Codex-assisted release pass, after Kiro's file review.

`app-data` and the generated report are ignored by Git. Do not upload a personal catalogue. The source story is [voyage-of-the-bloodforger.json](../scripts/demo/voyage-of-the-bloodforger.json).

## Manuscript

| Chapter | Scenes | Words |
| --- | --- | ---: |
| Captain Ironhand's Conquest | The Chain Across Cinder Strait; A Captain's Measure; The Needle Turns | 950 |
| The Raid on Calypso | Lanterns Under Fire; The Man Behind the Salt Door; A View from the Brig | 981 |
| The Forgotten Isle | A Shore Without Footprints; The Starless Casket; What the Stone Could Not Keep | 1,027 |

The initial unedited project has **2,958 words, 3 chapters, 9 scenes, 19 lore entries and 197 explicit named references**. All 197 anchor to real manuscript passages. Pronouns and inferred identities are not automatically asserted as named references. The existing longest-match rule handles overlapping names and aliases, avoiding duplicate counts inside longer entity names.

Calypso is the harbor attacked in chapter two. The Prisoner guides Captain Ironhand toward the Forgotten Isle. Taking the gods' treasure petrifies the corporeal crew, including the Banshee's borrowed body; her spirit survives. The Spirit Whale remains the voyage's guide. The hope of lifting the curse is preserved without adding a curse-breaking game.

## Short walkthrough

1. Board the ship and open Captain's Quarters. Select **Voyage of the Bloodforger** if needed.
2. Expand its chapters and select a scene. Edit a line, wait for save completion, and return after navigating away.
3. Open Journal, inspect existing lore, and follow links between a scene and its entities. Ideas and references can remain unassigned; assigning one does not establish canon.
4. Open The Lookout. **The Voyage** shows actual chapter word totals; **Star Chart** shows 19 entries and 197 references before editing.
5. Select Captain Ironhand or another entity and open an occurrence in the manuscript. Counts can change after deliberate edits; refresh/rebuild if marked stale.
6. Optionally import a public-domain sample from `sample-books`, select a passage and use **Add to story** to preserve its source in the journal. This does not require AI.
7. Take a breath in The Brig. Meditate opens meditation; Reflect opens the whale experience, with a verse/meaning after completion.

Do not present a saved transcript or fixture response as live AI. A Banshee conversation needs an actual configured model connection; the rest of this walkthrough works offline.
