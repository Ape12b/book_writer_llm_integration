# Start in Kiro — Prose & Plunder

Open this entire repository in Kiro. The application is implemented; the older Nocturne/academy specifications are development history, not instructions to rebuild an empty shell.

1. Read [README.md](README.md) for the current application, Windows setup, supported features and limitations.
2. Read `.kiro/steering/` and `.kiro/specs/nocturne-refinement/` for constraints and the current refinement record. Original `.kiro/specs/nocturne/` documents preserve the initial design and implementation sequence.
3. Follow [.kiro/specs/submission-release/tasks.md](.kiro/specs/submission-release/tasks.md) for the bounded final release review. Preserve existing work and internal package/data compatibility. Do not read or publish private application profiles, credentials or conversation transcripts.
4. Use [docs/DEMO_GUIDE.md](docs/DEMO_GUIDE.md) to create the original Bloodforger project in an isolated catalogue. The demo exercises real manuscript, lore and analytics code; no live model is required.
5. Use [docs/KIROWEEN_SUBMISSION.md](docs/KIROWEEN_SUBMISSION.md) for delivery status and official requirements, [docs/KIRO_USAGE.md](docs/KIRO_USAGE.md) for actual development attribution, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for runtime licenses/provenance.

## Current rooms

The Hold contains the library and readers. Captain's Quarters contains the manuscript and journal. The Lookout contains manuscript analytics. Main Deck / AI Crew configures optional model connections. The Brig provides Meditate and Reflect. The Banshee's surviving spirit is the single text-only assistant; the historical crew gallery is separate.

Preserve local storage, recovery, export/import, provenance, source approvals, reduced motion and existing art. No geographical map, new autonomous agent, character rigging, voice system, cloud synchronization or curse-breaking game belongs in the release-polish scope.

## Verification

```powershell
npm ci
npm run typecheck
npm test -- --maxWorkers=2
npm run check:repo
npm run build
npm run package --workspace @nocturne/desktop -- --out=kiroween-submission
```

Native smoke checks open application windows in temporary profiles. Coordinate them with any screen recording. Windows junction tests require ordinary filesystem permissions unavailable inside some sandboxes; a permissions failure is not a passing test, so rerun those cases in a suitable local test environment and record the result.

Do not claim a live model response, clean-machine installer acceptance, Kiro session, publication or contest submission unless it actually occurred. The original handoff/specs and later Codex work must not be relabeled as Kiro implementation. Keep new Kiro review evidence factual and separate from prior work.
