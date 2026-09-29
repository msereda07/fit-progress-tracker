---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: Ready for `/gsd-plan-phase 1`
last_updated: "2026-09-29T09:42:41.967Z"
progress:
  total_phases: 6
  completed_phases: 0
  total_plans: 0
  completed_plans: 0
  percent: 0
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-29)

**Core value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.
**Current focus:** Phase 1 — Local subjects and study commands

## Position

- **Milestone:** v1
- **Phase:** 1 of 6 (pending planning)
- **Plans:** 0 created
- **Status:** Ready for `/gsd-plan-phase 1`

## Decisions

- Per-subject TOML `<CODE>.meta` plus ordinary files; source IDs anchor refreshes.
- CLI first; unrated work is excluded from weighted progress and counted separately.
- VUTIS API support for Moodle is unverified; use interactive login fallback if needed.
- [Phase 1]: Use <CODE>.toml in CODE-name subject folders; supersedes earlier .meta note — Explicit user decision in Phase 1 discussion

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.
