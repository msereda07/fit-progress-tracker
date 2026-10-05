---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: executing
last_updated: "2026-10-05T19:12:24.303Z"
progress:
  total_phases: 7
  completed_phases: 3
  total_plans: 33
  completed_plans: 22
  percent: 43
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-29)

**Core value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.
**Current focus:** Phase 4 / 04-02 classified publication and review; D-13 proof GREEN

## Position

- **Milestone:** v1
- **Phase:** 4 — Safe re-import; Phase 3 closed
- **Plans:** Phase 4: 1/11 complete; Wave 1 proof accepted, Wave 2 owns two planned CLI REDs
- **Status:** Executing Phase 4 — Wave 2

## Decisions

- Per-subject TOML `<CODE>.meta` plus ordinary files; source IDs anchor refreshes.
- CLI first; unrated work is excluded from weighted progress and counted separately.
- VUTIS API support for Moodle is unverified; use interactive login fallback if needed.
- [Phase 1]: Use <CODE>.toml in CODE-name subject folders; supersedes earlier .meta note — Explicit user decision in Phase 1 discussion
- [Phase 2]: Workspace .fpt.toml stores only app preferences; each <CODE>.toml owns subject work and progress — Explicit user decision in Phase 2 discussion; old preference file remains untouched
- [Phase 3]: One saved-HTML and one live Moodle course import via local VUT OAuth are required; failed Moodle access blocks Phase 3 — User reprioritized Moodle scraping ahead of refresh/public pages; bulk semester and interactive fallback remain Phase 6
- [Phase 3]: Same-source reimport versions changed pages/files side by side, retains one progress item pointing to newest copy; hand-created files are never overwritten — User decision in Phase 3 discussion; full missing-source reconciliation remains Phase 4
- [Phase 3]: Browser-based Moodle/VUT SSO explicitly approved after failed VUT-Bearer access. Supersedes OAuth-only restriction and moves interactive login forward from Phase 6; genuine protected course/file proof still required.
- [Phase 4.1]: Implement the approved Obsidian plugin/UI after Safe re-import; use design/fit-tracker-obsidian.fig and OBS-01 through OBS-08. — Explicit user request to integrate the plugin and approved UI into the plan after Phase 4.

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- 2026-10-02: Native saved-HTML implementation complete, independent review fixes verified. Final all-targets: 83 passed, 1 ignored; explicit copied IAL acceptance passed. Four plan summaries record scope and deviations. No commits authorized. Phase 3 remains open for network downloads and LIVE-04.
- 2026-10-04: Read-only OAuth/API/course/file probe complete. VUT grant/API controls pass; all tested Moodle endpoints redirect to SSO even with VUT Bearer. Obligations lead is a definitions catalog, not enrollment. See `03-LIVE-ACCESS-PROBE.md`; a supported Moodle bridge or explicit Phase 3 auth-scope change is needed before live adapter execution.
- 2026-10-04: User approved `03-BROWSER-SSO-DESIGN.md` and its scoped dependency changes. Plans 03-05–13, `03-LIVE-CONTRACTS.md` and `03-LIVE-VALIDATION.md` are written; final GSD review and all nine structural validators pass. Native execution preference remains selected. Actual session proof (03-07) and final real temporary import/reimport/selection acceptance (03-13) remain pending; no live implementation or browser login has run.
- 2026-10-04: Native 03-05/06 implementation verified: 109 tests pass, 2 ignored. Independent review fixes cover content/protection classification, cumulative HTTP/CDP deadlines and guarded browser/profile cleanup. Summaries written, no commits. Real 03-07 login is the next blocking step; later live adapter plans have not started.
- 2026-10-04: Actual ignored Chrome test attempted with TMPDIR=/tmp/opencode. CDP startup succeeded; course readiness timed out after 602.31 seconds. No protected HTTP page/PDF proof reached. Owned fpt-session profile absent after cleanup. `03-07-CHECKPOINT.md` records the blocked gate; need confirmation of the student's browser/SSO outcome before retrying or changing readiness logic. 03-08 onward has not started.
- 2026-10-04: Student confirmed passing login; fresh actual test passed in 21.54 seconds: course verified, 1370677-byte protected PDF, no protection warning, cleanup complete. 03-07-SUMMARY records evidence and unblocks 03-08 onward; final actual local acceptance remains 03-13.
- 2026-10-04: Shared DOM/publication, collector, explicit live CLI and single-course picker implemented; fresh all-targets 137 passed, 3 ignored. Four review findings reproduced/fixed; targeted reviewer independently ran 29 tests and closed them. Five new summaries written, no commits. Final real 03-13 temporary import/reimport/restoration and deployed selection/artifact review are pending.
- 2026-10-04: Actual three-login IAL CLI import/reimport/restoration passed in 114.41s; actual picker winter-source/local-summer check passed in 42.73s. Retained outputs documented in 03-13-SUMMARY. Human Markdown/Obsidian artifact approval remains pending before closing 03-13/Phase 3. No original subject destination and no commits.
- 2026-10-04: User explicitly closed Phase 3, resolving human artifact sign-off. New request: preserve folder structure, add linked section/item notes, size Obsidian graph items by rating, and design direct Obsidian one-time SSO plus a control panel. New design scope; no vault/plugin/auth changes during planning.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.

## Accumulated Context

### Roadmap Evolution

- Phase 3 edited: Prioritized saved Moodle HTML plus one OAuth-authenticated live course; keep bulk semester import in Phase 6, public pages and safe refresh later
