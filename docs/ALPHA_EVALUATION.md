# Nocturne alpha evaluation guide (0.1.0-alpha.1, Windows x64)

This is an **unsigned alpha build for evaluation**. It is not a release, nothing has been published, and the project owner has not yet reviewed it. Read "Known limitations" before judging it.

## What you receive

Built by `npm run package` into the git-ignored folder `release/`:

| File | What it is |
| --- | --- |
| `Nocturne-Portable-0.1.0-alpha.1-x64.zip` | The app folder. Unzip anywhere, run `Nocturne.exe`. **This is the build that was tested live** (see below). |
| `Nocturne-Setup-0.1.0-alpha.1-x64.exe` | Per-user NSIS installer (no administrator prompt). Its payload was checked to be byte-identical to the tested folder, but **installing and uninstalling with it has not been tested yet**. |
| `SHA256SUMS.txt` | SHA-256 of both files. Compare before running: `Get-FileHash <file> -Algorithm SHA256`. |

The exact checksums of the build that was verified are recorded in `docs/VALIDATION_LOG.md` (Task 15 section). Rebuilding produces different installer bytes.

## Install and run

**Portable (recommended for this alpha):** unzip the zip to a folder you own (for example `C:\Nocturne`), double-click `Nocturne.exe`. To remove it, close the app and delete the folder.

**Installer:** double-click the setup file. It installs only for your Windows account under `%LOCALAPPDATA%\Programs\Nocturne`, adds Start menu and desktop shortcuts, and registers an uninstaller under Settings > Apps. It does not ask for administrator rights.

### Windows SmartScreen
The build is **not code-signed** (no certificate exists for this project). Windows may show "Windows protected your PC" and name the publisher as unknown. Choose "More info" > "Run anyway" only if you trust where you got the file and the checksum matches. Antivirus software may also scan the first start slowly.

### Updates
There is no automatic update. The app makes no network request on its own: the only requests are the connection tests and model calls you start in the Grove (see below).

## Where your data is

| What | Where |
| --- | --- |
| Books, manuscripts, lore, notes, bookmarks, settings, encrypted API keys, indexes, conversations | `%APPDATA%\Nocturne\NocturneData` (a catalog database plus managed folders: preserved original imports, recovery drafts, removed items) |
| Browser-engine caches | `%APPDATA%\Nocturne` (other folders) |
| Your original book files | untouched where they are; Nocturne keeps its own preserved copy in the data folder |

Set the environment variable `NOCTURNE_DATA_DIR` to a folder before starting to keep the data somewhere else (useful for a throw-away trial: use an empty folder). The portable and installed builds use the same location, so they share data.

**Uninstalling never deletes your data.** To remove everything, uninstall (or delete the portable folder) and then delete `%APPDATA%\Nocturne`. Delete the data folder only if you no longer need your manuscripts: there is no cloud copy and no recovery after that. Back up first by copying the folder while the app is closed.

## Setting up an AI connection (Grove)

Reading, writing and importing work without any AI. AI is optional and is configured in the **Grove**. Nothing is sent anywhere until you add a connection, approve a book or project for an assistant, and press an action.

1. Grove > Connections > add a connection, choose the type, enter the server address, press **Test connection**. Then **Test generation** for the chat model and **Test embedding** for the embedding model; these send only fixed short phrases.
2. Grove > Knowledge: choose the embedding connection and model.
3. Grove > Assistants: create an assistant, pick its connection, and **approve** the books or project parts it may search. Index them (Knowledge tab). Only approved, indexed sources are ever searched.
4. Ask from the reader or Writing Hall with the **Assistant** button. Answers cite passages `[n]`; "Passage found" means the passage exists in your book, **not** that it supports the sentence.

| Server | Type | Address example | Notes |
| --- | --- | --- | --- |
| LM Studio (local) | OpenAI-compatible | `http://127.0.0.1:1234/v1` | Start the LM Studio server and load the chat model and an embedding model yourself. Nocturne never loads or downloads models. Verified with `google/gemma-4-e4b` and `text-embedding-nomic-embed-text-v1.5`. |
| Ollama (local) | Ollama | `http://127.0.0.1:11434` | **Not verified live** in this alpha. |
| Other OpenAI-compatible servers | OpenAI-compatible | their `/v1` address | Needs an API key. **Hosted providers were not tested.** Approved text leaves your computer for non-local addresses; the Grove asks you to confirm the destination first. |

API keys are encrypted by Windows (DPAPI) for your Windows account and stored outside plain settings. Other programs running as you could still ask Windows to decrypt them.

## What works (verified)

Verified on the packaged portable build in a clean throw-away Windows profile (details and exact counts in `docs/VALIDATION_LOG.md`): Academy scene with all layers, animation and hover/keyboard navigation; the four sections; creating and saving a project and restarting; importing real EPUB, PDF and DOCX files; reading an EPUB and a PDF; exporting the manuscript to DOCX and EPUB; a Grove connection to LM Studio with a real streamed, cited answer; encrypted key storage that survives a restart; closing and reopening.

## Known limitations (read before judging)

- **Astronomy Tower: analytics only.** It has two views, **Words** (words per act, chapter and scene, project total) and **Lore usage** (explicit @ mentions, alias matches and title matches per lore entry, with the passages behind each count and a way back). They work offline with no AI. Relationship graphs (Task 10), temporal analysis and Tower assistance (Task 13b) are **not built** and not shown. Charts show at most 40 bars; the tables list every row. A number can be marked "out of date" until you press Refresh. Verified automatically (unpackaged and packaged) at display scale 1, 1.5 and 2, and on a seeded project of 2,000 scenes (about 1 million words) and 300 lore entries, where every displayed number matched an independent recomputation. Screen readers, high-contrast mode and real-OS keyboard input on the Tower were **not** tested.
- Unsigned build; installer install and uninstall **not tested yet**; the installed build was never launched, only the identical portable folder.
- Not tested: screen readers, Windows high-contrast mode, real 100/125/200 % display settings (only forced scale factors), touch, other PCs or GPUs, multiple monitors, Word-authored DOCX files, commercial or very large books, Ollama, hosted AI providers, opening exports in Word or an e-reader.
- AI quality depends on your model. The relevance threshold (0.58) is **provisional**: it screens off-topic questions but not questions on the same subject that the books do not answer; the model's own refusal is what stopped them in testing. There is no conversational memory: every question stands alone. Small local models can give weak rewrites.
- Reader: EPUB scroll mode shows one section at a time; fixed-layout EPUBs are reflowed; PDF links are inert; scanned PDFs cannot be searched (no OCR). At the smallest window size the reader page area is small; use Focus mode.
- Unsaved Grove forms are lost on a crash (closing the window asks first).
- No highlights/notes in books yet, no backup/restore screen (copy the data folder instead).
- The app has no log file. If it fails to start, nothing is written to disk about it.

## What to try (manual checklist)

- [ ] Run the app. Does the Academy look right at your normal Windows scaling and when you resize the window? Hover and Tab through the four buildings; press Enter on one; use the Academy button to return.
- [ ] Preferences: turn on reduced motion. Does the scene stop moving?
- [ ] Writing Hall: create a project, type a few paragraphs, close the window at once and reopen. Is the text there?
- [ ] Import a real EPUB and a real PDF you own, then a Word file. Read each, add a bookmark, search, restart, check the place is remembered.
- [ ] Export the manuscript as DOCX and open it in Word; as EPUB and open it in your reader app.
- [ ] Astronomy Tower: open it for a project with a few scenes and lore entries. Do the Words and Lore usage tables agree with what you expect? Edit a scene, return to the Tower, press Refresh. Open the passages behind a lore count, choose Open passage, and use the way back. Try it with the keyboard only.
- [ ] Grove: connect your local model server, run the three tests, approve and index one book, ask a question the book answers and one it does not. Open the citation. Press Stop during an answer.
- [ ] Disconnect the model server and confirm reading and writing still work.
- [ ] Close the app with unsaved changes and confirm it warns you.
- [ ] Uninstall (installer) or delete the folder (portable) and confirm your data folder is still there.

## Reporting problems and sharing diagnostics safely

Describe what you did, what you expected and what happened; include screenshots with no private text visible. To add technical context run:

```
powershell -ExecutionPolicy Bypass -File scripts\collect-diagnostics.ps1 -AppFolder "<folder that contains Nocturne.exe>"
```

It prints the build info, your Windows version, and the **names and sizes** (not contents) of files in the data folder. It reads no book, manuscript, setting value or key. Read the output before sharing. **Never send** the data folder, the database, your books, screenshots showing API keys, or anything from `%APPDATA%\Nocturne` without checking it first.

## Build it yourself

```
npm install
npm run check          # repo hygiene, typecheck, tests
npm run package        # build + installer + zip + SHA256SUMS in release/
npm run smoke:packaged # the full smoke suite against the packaged exe in a temp profile
```

Requires Windows, Node.js 24 or newer, and a network connection the first time (electron-builder downloads Electron, NSIS and 7-Zip into its cache). The live packaged checks are `node scripts/qa/p15-packaged-live.mjs` (needs LM Studio running with both models loaded; it only reads the model list).
