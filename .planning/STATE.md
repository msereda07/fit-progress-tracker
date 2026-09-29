---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: planning
last_updated: "2026-09-29T21:58:46.041Z"
progress:
  total_phases: 6
  completed_phases: 1
  total_plans: 4
  completed_plans: 4
  percent: 17
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-29)

**Core value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.
**Current focus:** Phase 2 — weighted progress and subtasks

## Position

- **Milestone:** v1
- **Phase:** 2 of 6 (weighted progress and subtasks)
- **Plans:** 0 created
- **Status:** Ready to plan Phase 2 (context captured)

## Decisions

- Per-subject TOML `<CODE>.meta` plus ordinary files; source IDs anchor refreshes.
- CLI first; unrated work is excluded from weighted progress and counted separately.
- VUTIS API support for Moodle is unverified; use interactive login fallback if needed.
- [Phase 1]: Use <CODE>.toml in CODE-name subject folders; supersedes earlier .meta note — Explicit user decision in Phase 1 discussion
- [Phase 2]: Workspace .fpt.toml stores only app preferences; each <CODE>.toml owns subject work and progress — Explicit user decision in Phase 2 discussion; old preference file remains untouched

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.
