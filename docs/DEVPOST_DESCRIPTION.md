# Prose & Plunder — Devpost description

## Inspiration

Writing a novel rarely happens in one place. A useful passage stays in a reader, a character idea disappears into a notes app, and the manuscript lives somewhere else. We wanted those pieces to stay connected.

Kiroween gave us a world for that idea: a cursed pirate ship whose rooms serve different parts of the creative process. The Hold holds your books. Captain’s Quarters holds your manuscript and journal. The Lookout helps you see the story as a whole. A surviving Banshee spirit guides the voyage.

## What it does

Prose & Plunder is a Windows desktop workspace for reading, writing and worldbuilding.

- Read EPUB, PDF and Word (DOCX) documents in a focused reader.
- Capture a passage, preserve its source and add your own interpretation to any writing project.
- Keep references, brainstorming ideas and established lore distinct. Drag reference cards onto manuscript sections to plan where they belong.
- Organize a manuscript into acts, chapters and scenes, with formatting, focus mode and persistent local saves.
- Explore real word counts and named lore references in The Lookout, then open the exact manuscript passage behind a result.
- Use the animated Banshee for local book search or optional text assistance through a configured model connection.
- Step into The Brig for meditation or a short whale-swimming reflection break.

Core reading, writing, note organization and analytics work without an LLM connection.

## How we built it

**Kiro built the application’s functional foundation.** We used Kiro to implement the desktop shell, manuscript editing, document readers, lore management, AI connections and retrieval, and persistent storage. This was the working core that the cinematic experience was built around.

Kiro’s spec-driven workflow gave that implementation structure. Requirements, technical designs and implementation tasks in the root `.kiro` directory made features reviewable and testable. Steering documents helped maintain the separation between the interface, domain logic and native services as the project grew. Kiro also completed a final documentation review and updated its own development record.

The application uses Electron, React, TypeScript and SQLite. Three.js renders the ship and character gallery; a lightweight Canvas animation gives the Banshee’s wisp its movement. Blender and Tripo 3D supported the visual assets.

Codex assisted with initial planning and prototypes, later journal and integration refinements, visual polish, verification and release preparation. We recorded these contributions separately so the project’s Kiro usage remains clear and factual.

## Challenges we ran into

The biggest challenge was making the world useful while keeping the workspace readable. Cinematic navigation needed to give way to quiet reading and writing surfaces.

Connecting research to a manuscript also required care: a reference must retain its original source, an idea must remain separate from established lore, and assigning a card must not silently rewrite the story.

Other challenges included scanned PDF capture, reliable lore indexing, model-connection setup, failed-save recovery and keeping 3D loading and animation within a sensible graphics budget.

## Accomplishments that we’re proud of

We built a complete workflow from reading a passage to capturing it, interpreting it and assigning it to a real manuscript scene.

Our original demo, *Voyage of the Bloodforger*, contains three chapters, nine scenes and 19 lore entries. Its 197 explicitly linked named references resolve to real manuscript passages, giving the analytics a reproducible foundation.

The packaged application passed 69 manuscript checks, including save failure, retry and recovery after restart. We also delivered a public source repository and downloadable Windows builds, with Kiro’s implementation and review work documented.

## What we learned

A memorable interface works best when its world supports the task. The ship makes navigation meaningful; the document still needs space to breathe.

We also learned that useful AI assistance depends on clear context and a reliable application underneath it. Reading, saving, organizing and retrieving material need to work even when no model is connected.

Kiro’s specifications and steering helped us manage those foundations, while incremental testing exposed problems that a polished screenshot could never reveal.

## What’s next for Prose and Plunder

Our next priorities are clearer onboarding, stronger keyboard accessibility, better large-manuscript performance and broader document testing.

We also want to improve source-grounded assistance and add optional versioned cloud backups, while keeping local storage primary and the core creative workflow available offline.
