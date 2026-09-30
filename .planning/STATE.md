---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: planning
last_updated: "2026-09-30T22:36:12.258Z"
progress:
  total_phases: 6
  completed_phases: 2
  total_plans: 9
  completed_plans: 9
  percent: 33
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-29)

**Core value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.
**Current focus:** Phase 3 — Moodle import and OAuth access

## Position

- **Milestone:** v1
- **Phase:** 3 of 6 (Moodle import and OAuth access)
- **Plans:** 0 created
- **Status:** Ready to plan Phase 3 (context captured)

## Decisions

- Per-subject TOML `<CODE>.meta` plus ordinary files; source IDs anchor refreshes.
- CLI first; unrated work is excluded from weighted progress and counted separately.
- VUTIS API support for Moodle is unverified; use interactive login fallback if needed.
- [Phase 1]: Use <CODE>.toml in CODE-name subject folders; supersedes earlier .meta note — Explicit user decision in Phase 1 discussion
- [Phase 2]: Workspace .fpt.toml stores only app preferences; each <CODE>.toml owns subject work and progress — Explicit user decision in Phase 2 discussion; old preference file remains untouched
- [Phase 3]: One saved-HTML and one live Moodle course import via local VUT OAuth are required; failed Moodle access blocks Phase 3 — User reprioritized Moodle scraping ahead of refresh/public pages; bulk semester and interactive fallback remain Phase 6
- [Phase 3]: Same-source reimport versions changed pages/files side by side, retains one progress item pointing to newest copy; hand-created files are never overwritten — User decision in Phase 3 discussion; full missing-source reconciliation remains Phase 4

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.

## Accumulated Context

### Roadmap Evolution

- Phase 3 edited: Prioritized saved Moodle HTML plus one OAuth-authenticated live course; keep bulk semester import in Phase 6, public pages and safe refresh later
