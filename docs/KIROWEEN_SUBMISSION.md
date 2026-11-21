# Kiroween 2026 release gate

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
