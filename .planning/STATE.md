---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: ready_to_plan
last_updated: 2026-09-30T16:32:54.520Z
progress:
  total_phases: 6
  completed_phases: 1
  total_plans: 9
  completed_plans: 9
  percent: 17
stopped_at: Phase 2 complete (5/5) — ready to discuss Phase 3
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-29)

**Core value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.
**Current focus:** Phase 3 — saved moodle course import

## Position

- **Milestone:** v1
- **Phase:** 3 of 6 (saved moodle course import)
- **Plans:** 0 created
- **Status:** Ready to plan

## Decisions

- Per-subject TOML `<CODE>.meta` plus ordinary files; source IDs anchor refreshes.
- CLI first; unrated work is excluded from weighted progress and counted separately.
- VUTIS API support for Moodle is unverified; use interactive login fallback if needed.
- [Phase 1]: Use <CODE>.toml in CODE-name subject folders; supersedes earlier .meta note — Explicit user decision in Phase 1 discussion
- [Phase 2]: Workspace .fpt.toml stores only app preferences; each <CODE>.toml owns subject work and progress — Explicit user decision in Phase 2 discussion; old preference file remains untouched

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.
