# Acceptance scenarios

Use small original/licensed fixtures. Record build/OS, setup, steps, expected/actual outcome and evidence. These are acceptance plans, not claims that tests already ran.

| ID | Scenario and expected result | Requirements |
| --- | --- | --- |
| AC01 | Hover each building; only it brightens and role card appears. Moving away clears hover. No route changes until activation. | A01–A04 |
| AC02 | Tab through all four destinations; same highlights/descriptions; Enter opens correct real workspace. Activate Academy from every tab and nested reader/evidence/chat view. Focus returns to originating destination. | A04–A08 |
| AC03 | Resize and test Windows scaling at 100/150/200%. Hotspots remain on the correct buildings, cards readable, no overlap preventing entry. Disable art loading: text navigation works. | A03/A08/A10/P02 |
| AC04 | Create project, type a scene, immediately change room, reopen, close/restart. Content/order persists. Simulate failed disk commit: no false Saved, recovery survives restart and retry is possible. | W01–W03/W08/P01 |
| AC05 | Reorder scenes and rename a chapter. Open an old evidence link/bookmark. Identity is preserved or stale location clearly reported. Promote a brainstorm note; source remains and provenance is retained. | W04–W05/T06 |
| AC06 | Import EPUB, PDF and DOCX fixtures; metadata/covers/content are real. Duplicate import offers reuse/new copy. Cancel a large import; no usable-looking partial book remains. Unsupported/encrypted/corrupt file has clear error. | L01–L06/L13 |
| AC07 | EPUB: font/width change, scroll/paged switch and restart retain logical position. PDF: page count, zoom and layout stay correct. DOCX: headings/images/lists readable and conversion notice visible. | L04–L09 |
| AC08 | Reader fullscreen and focus mode work independently; Escape exits topmost state safely. Page shortcuts do not interfere with inputs/selection. Academy remains reachable. | A09/L07 |
| AC09 | Bookmark each format, reopen and navigate. Read authored project, edit it, preview fresh saved revision. Editable DOCX conversion does not change original imported file. | L08–L11 |
| AC10 | Export DOCX/EPUB and independently open outputs; correct title, chapter order and basic formatting. Recoverable removal/restore and backup/restore preserve relations. | L12/W07/P01 |
| AC11 | Create entities/relations manually, save positions, filter and reopen. Lore rename updates node. Click evidence -> correct scene -> return graph -> same selection/viewport. Keyboard list works without graph canvas. | T01–T07 |
| AC12 | Test real local and online connections plus bad endpoint/key/model. Error text is useful and secret-free. Offline mode still permits all non-AI work and Grove configuration. | G01–G03/G08 |
| AC13 | Index only source A; ask a known question; answer cites A and opens exact passage. Unapproved source B must not appear in retrieval or network payload. Revoke A while a request is pending; prevent unauthorized submission. | G04–G07/G10 |
| AC14 | Edit/delete source after indexing; stale/deleted chunks are excluded. Switch embedding model/dimension; rebuild is required. Cancel indexing and retry without losing content or duplicating chunks. | G05–G06 |
| AC15 | Stream response then stop. Prompt and draft survive timeout/rate-limit. Apply a proposal only after review; undo works. Edit underlying text before accept: stale proposal cannot overwrite it. Reject graph proposal: excluded from established knowledge. | W06/T04/G08–G09 |
| AC16 | Enable OS/app reduced motion; animated sky/owl/cat/water become static. Pause/speed preferences work. Navigate home repeatedly: no accumulating listeners/loops. Visually inspect glow, sprite alignment, flight landing, transformations, water shore and reflections. | A01/A08/P02 |
| AC17 | Load EPUB containing scripts/external resources/path traversal and malicious instructions in retrieval fixtures. No script/native execution, unapproved network request, archive escape or instruction-driven source escalation. | L13/G09/P03 |
| AC18 | Install packaged app on clean Windows profile; no checkout/Downloads/.codex dependency. Launch offline, create/reopen work, open fixtures. Run submission checks; verify public repo/build manually and log actual Kiro usage. | P04–P05 |

Automation should cover domain/storage/adapters and critical UI paths; use manual screenshots and a packaged-app smoke run for visual/installer behavior. Browser automation blocked on local files is a verification limitation, not a passing result.
