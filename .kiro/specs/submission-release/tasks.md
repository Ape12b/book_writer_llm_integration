# Prose & Plunder — submission release review

This is a release request prepared by Codex for a final review in Kiro. It is not evidence that Kiro has performed the review. Preserve earlier development records and distinguish Kiro's actual contribution from Codex's work.

## Authorized scope

Prepare the current Windows desktop application for the Kiroween submission. Refine release documentation and packaging only; do not add application features. The intended source repository is the existing `origin` remote. Publication remains pending verification of that destination, authentication, the exact release manifest and a sensitive-data review.

## Files to inspect

- `README.md` and `KIRO_START_HERE.md`
- `.kiro/steering/` and `.kiro/specs/nocturne-refinement/`
- `docs/KIRO_USAGE.md`, `docs/KIROWEEN_SUBMISSION.md`, `docs/ALPHA_EVALUATION.md`
- `apps/desktop/package.json`, `apps/desktop/electron-builder.yml`
- `apps/desktop/scripts/package.mjs`, `release-clean.mjs`, `release-clean.test.ts`, `smoke.mjs`
- `package.json`, `package-lock.json`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `.gitignore`
- `scripts/demo/` and `sample-books/README.md`

Do not read or attach personal application profiles, credentials, environment files, conversation transcripts, downloaded personal files, `.aws`, `.codex`, `.preview-tools`, databases or logs. Do not invoke a live model, load a local model or start extra 3D scenes for validation. Do not overwrite or discard existing working-tree changes.

## Review tasks

The narrated demonstration is currently being recorded. In this first pass, review and update documentation/packaging source only. Do not rebuild or change `apps/desktop/out`, launch app windows, run native smoke tests or publish anything. Record the proposed build command and remaining checks for the next pass.

- [ ] Replace stale public-facing Nocturne/academy descriptions with the current Prose & Plunder rooms and actual capabilities. Keep package identifiers, IPC names, migrations and data-folder compatibility stable.
- [ ] Document reproducible Windows development, verification, packaging and portable-app startup steps. Describe unsigned-build and untested installer limits accurately.
- [ ] Describe optional model connections, source approval and the offline reading/writing/journal/analytics workflow. Do not describe a prerecorded or fixture response as a live AI answer.
- [ ] Document the original Voyage of the Bloodforger demo: 3 chapters, 9 scenes, 2,958 words, 19 lore entities and 197 explicit named references. Explain how to create an isolated demo profile without distributing a personal catalogue.
- [ ] Review the existing package file allowlist. Exclude personal data, inspection tools, generated QA screenshots, source maps and authoring intermediates. Preserve runtime art, bundled OCR, codecs, notices and root `.kiro` source evidence.
- [ ] Run appropriate checks and produce installer/portable artifacts in a new folder inside `release/`, preserving sibling builds. Coordinate before rebuilding shared `apps/desktop/out` while the narrated demo is being filmed.
- [ ] Record only the review and checks actually completed in `docs/KIRO_USAGE.md`, including any remaining blockers. Do not backdate work or attribute Codex's recent changes to Kiro.
- [ ] Before publication, report the exact file manifest, destination, sensitive-data scan and artifact checksums. Never upload personal profiles, secrets or raw third-party references.

## Release facts

The current application uses The Hold, Captain's Quarters, The Lookout, Main Deck / AI Crew and The Brig. The Banshee's body is petrified; her spirit is the text-only assistant. The map and advanced character animation are out of scope. The intro and ship remain cinematic. Local storage remains the working source of truth. Cloud storage and bidirectional synchronization are not implemented.

The official event page requires a public, open-source GitHub repository containing functional source/assets/instructions and the root `.kiro` directory. Its demo must show the actual application on its intended device, stay under three minutes and be public on YouTube. Final contest submission, legal declarations and public video upload remain owner actions unless separately authorized for a verified destination.
