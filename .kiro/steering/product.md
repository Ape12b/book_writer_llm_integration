# Product steering

## Current refinement amendment (2026-11-24)

For the next Astronomy Tower release, implement analytics (words per scene/chapter and lore mention counts), independently of relationship graphs. Original Tasks 10 and 13b remain deferred. Read `.kiro/specs/nocturne-refinement/requirements.md` and the PM Kanban at `docs/pm/board-data.js` before planning refinement work. Connection presets, model discovery and contextual field help are also backlog proposals. Preserve the existing alpha task history.

Nocturne is an enchanted academy for reading, writing and understanding books. The user's approved information architecture is Library, Writing Hall (middle building), Astronomy Tower, and Grove. Follow `.kiro/specs/nocturne/requirements.md` as the functional source of truth.

Preserve the supplied angular 2D cartoon academy style: indigo shadows, turquoise/emerald sky, violet architecture and warm gold accents. Use original academy names/lore. Do not introduce franchise names or copied branding.

The GUI is not merely a backdrop. Semantic building hotspots highlight on pointer hover and keyboard focus, expose a role description, and navigate into useful workspaces. Every workspace has a visible Academy return control. Provide a direct text navigation alternative and reduced motion. Productivity screens use readable, calm panels with restrained decoration.

The Grove owns AI setup and source/index management; contextual help is also accessible while writing, reading and inspecting the graph. Offline AI must not prevent reading/writing or Grove configuration. AI changes are proposals until the user accepts them. No automatic whole-library transmission to cloud providers.

Local durability is core functionality: books, manuscript content, lore, brainstorm notes, graph records, bookmarks and preferences survive restart. Never silently discard failed saves. Imported source files remain preserved separately from editable conversions.

Do not expand scope to multiplayer, cloud synchronization, training/fine-tuning models, arbitrary code-executing autonomous agents, DRM removal or OCR in the first release. Future features should not weaken delivery of the four core sections.
