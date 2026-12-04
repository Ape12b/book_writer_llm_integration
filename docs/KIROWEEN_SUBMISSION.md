# Kiroween 2026 release gate

## Current release preparation — December 4, 2026

The historical checklist and November status table below are preserved. This update records the later Codex-assisted release pass, separate from Kiro's file-based review in `docs/KIRO_USAGE.md`.

- The [source repository](https://github.com/Ape12b/book_writer_llm_integration) is public. Unauthenticated GitHub access and the published `master` commit were verified after the owner's explicit visibility approval.
- Root `.kiro` remains tracked, including the original specs/steering and the bounded submission review. The current source and all three pre-existing commits were scanned for common credential patterns and private profile/database/environment paths; no matches were found. This does not certify binary-media rights.
- TypeScript, production compilation, repository hygiene and safe release-output checks passed. The full source suite had 1,599 passes, 20 skips and two Windows sandbox junction-creation failures; all 30 staging tests, including those two, then passed outside the sandbox.
- The rebuilt Windows package passed **69 native packaged manuscript checks**, including typing/autosave, structure, focus, project switching, simulated failed-save retry and explicit recovery after restart. A stale picker-text selector and recovery-modal bootstrap in the test harness were corrected without changing runtime app behavior.
- Installer and portable ZIP artifacts and `SHA256SUMS.txt` are available in the [public Windows evaluation release](https://github.com/Ape12b/book_writer_llm_integration/releases/tag/kiroween-2026). All three download URLs returned HTTP 200 without authentication; GitHub's SHA-256 digests and the published checksum file matched the local artifacts. The archive contains required ship/crew/OCR resources and excludes personal catalogues, environment files, source maps and QA captures.
- Kiro completed a genuine new documentation/metadata review and recorded the files read, edits made and limits in its own usage record. It did not run the build, tests, package, sensitive-data scan or publication.
- Clean-machine installer installation/uninstallation remains **untested**. This is an unsigned evaluation build with no automatic updater. Native packaged checks use isolated local profiles, not another PC.
- The narrated demo is a local **2 minute 50 second** first cut for owner review. Public YouTube upload, final Devpost submission and legal/eligibility declarations are not completed by preparing this release.

## Official requirements and historical checklist

Verified November 21, 2026. Recheck official pages before submission; this checklist is not an eligibility ruling.

## Official requirements

From the [official rules](https://kiroween.devpost.com/rules):

- Deadline: December 4, 2026, 2 p.m. Pacific / 5 p.m. Eastern. Build period began October 30; projects must be new, with incorporated pre-existing work disclosed.
- Use Kiro substantively and describe its actual contribution.
- Provide a public GitHub repository, all functional source/assets/instructions, and a detectable open-source license. Track root `.kiro` and its contents; do not ignore it.
- Provide working-app/test-build access and testing instructions, available free for judges through January 29, 2027.
- Provide an English description, selected category, and public YouTube demo under three minutes showing real operation on the intended device. Use third-party material only with applicable rights/permission.
- Confirm entrant eligibility/team rules and any selected bonus requirements directly in the rules.

The [event overview](https://kiroween.devpost.com/) describes Costume Contest as emphasizing a polished haunting interface that improves function. This is the planned category, not an eligibility guarantee. Demonstrate reading, writing, graph navigation and cited help as one useful experience.

## Project-specific release work

- [ ] Owner confirms eligibility, project start date and selected category; no assumptions from this handoff.
- [ ] Create/publish the intended GitHub repository and verify its visibility from a signed-out session. Do not substitute a ZIP alone.
- [ ] MIT is the current proposed code license in root LICENSE. Confirm owner/copyright and third-party compatibility before publishing; root license must be detected by GitHub.
- [ ] Commit the actual `.kiro` files; run `git check-ignore` and `git ls-files .kiro` to verify they are included. No fake hooks, fabricated agent logs or backdated usage claims.
- [ ] Complete README installation/dev/build/test steps and real Windows release-download links. Test an installer on a clean profile. Keep dependencies reproducible with a lockfile.
- [ ] Audit tracked files for keys, personal books/databases, raw downloaded reference art/videos, `.preview-tools` and unrelated experiments. Repository-wide publication is not authorized merely by preparing this handoff.
- [ ] Review generated asset provenance and all reference/licensing questions. Resolve `THIRD_PARTY_NOTICES.md`; never infer permission from an image being downloadable.
- [ ] Fill `docs/KIRO_USAGE.md` with dated, actual work and links to specs/commits/checks. Distinguish this Codex-created handoff and artwork from later Kiro implementation.
- [ ] Prepare original sample text and a tested grounded question. A canned response must not stand in for real RAG. Provide a clear local/online setup path and document judge access without exposing personal API keys.
- [ ] Prepare English submission description, actual feature limitations and working demo. Owner handles legal declarations, final submissions and any public posts.
- [ ] Keep a final checklist with real repo URL, release URL, demo URL, version/commit and outstanding issues. Never mark these complete using placeholders.

## Build-prep status (factual, 2026-11-24; Task 15 first slice)

Nothing below is a publication, submission or legal declaration. Every checkbox above stays unchecked. Details and evidence: `docs/VALIDATION_LOG.md` ("Task 15: Windows build preparation"), `docs/ALPHA_EVALUATION.md`.

Done locally (not published):
- An unsigned Windows alpha (0.1.0-alpha.1) can be built with `npm run package`: per-user installer, portable zip and SHA-256 sums in the git-ignored `release/`. The packaged executable passed the full smoke suite and a live run against LM Studio in a temp profile.
- Dependency license inventory generated from the real production dependency tree (`THIRD_PARTY_NOTICES.md`, `THIRD_PARTY_LICENSES.txt` inside the package).
- `.gitignore` covers `release/`, `out/`, `.preview-tools/`, databases and env files (checked with `git check-ignore`); `.kiro` is not ignored and 8 files are tracked.

| Item | Status | Needs |
| --- | --- | --- |
| Eligibility, start date, category | Not done | Owner |
| Public GitHub repository, signed-out visibility check | Not done; no repository was created or pushed | Owner |
| LICENSE copyright holder, third-party compatibility | Not done | Owner |
| Tracked `.kiro` committed | 8 files tracked; current edits uncommitted | Owner (commit) |
| README install/build/test steps | Written; real release-download links do not exist | Owner (after publishing) |
| Installer tested on a clean profile | **Not done.** Installer built; its install/uninstall was not run. The same files were tested as a portable folder in an isolated profile, not on a clean machine | Owner or a later session with permission to install |
| Repository audit for keys, personal files, raw references | Scan done (no key patterns, no databases tracked); many source folders are still untracked and some experiments/art are tracked (see the log); asset provenance not resolved | Owner decisions |
| `docs/KIRO_USAGE.md` with dated real work | Not done in this slice | Owner/Kiro record |
| Original sample text and tested grounded question | A grounded question on a repository fixture was verified live; no judge-facing sample set prepared | Owner |
| Judge access to a test build for the required period | Not done | Owner |
| English description, demo video (public YouTube, under 3 minutes), final submission, legal declarations | Not done | Owner |
| Final checklist with real repository, release and demo URLs | Not done; no URLs exist | Owner |

## Review note (file-based, after the table above was written)

The table above is the 2026-11-24 record and is kept as written. Several of its statements are now out of date: the owner reports the repository is public, the product is now named Prose & Plunder, and `docs/KIRO_USAGE.md` now has entries. A later file-only review did not verify the repository's visibility, the tracked `.kiro` file count, any installer, or any URL, so none of the checkboxes above are ticked here. The owner must re-verify each item against the live repository and the official rules before submission.
