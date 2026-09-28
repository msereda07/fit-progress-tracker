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

## Notes

- Existing Rust changes and the saved HTML example are uncommitted user work; preserve them.
- `.gitignore` ignores Markdown globally; planning Markdown must be force-staged if committed without changing the rule.
