---
phase: 01-local-subjects-and-study-commands
plan: 04
subsystem: local-cli
tags: [rust, toml-edit, stdin-shell, process-tests]
requires:
  - phase: 01-03
    provides: one-shot commands, validated semester paths and checked manifest updates
provides:
  - Active semester selection and switching with separate workspace-level preference
  - Prompted shell add/rate/done and shared one-shot dispatcher with fresh disk reads
affects: [phase-2-progress, local-import]
tech-stack:
  added: []
  patterns: [shared argv/shell dispatcher, validated workspace preference, process-level stdin interleaving]
key-files:
  created: []
  modified: [src/cli.rs, src/storage/workspace.rs, tests/local_cli.rs]
key-decisions:
  - "Use .fit-progress-tracker.toml at workspace root for validated last-semester selection; explicit one-shot --semester takes priority."
  - "Shell tokenizes quoted arguments without evaluating commands and uses the existing validated dispatcher for each operation."
patterns-established:
  - "Keep only root and active semester in shell memory; reload manifests on every operation."
requirements-completed: [CLI-01, DATA-01, DATA-03, PROG-01, PROG-02]
duration: 6 min
completed: 2026-09-29
---

# Phase 1 Plan 04: Interactive Study Shell Summary

**A command-driven Rust shell now remembers the active semester outside subject TOML, prompts for missing study inputs, and reads fresh manifests for every command.**

## Performance
- **Duration:** 6 min
- **Started:** 2026-09-29T15:31:28Z
- **Completed:** 2026-09-29T15:37:20Z
- **Tasks:** 2
- **Files modified:** 3

## Accomplishments
- The shell lists available semesters, validates first selection, preselects the saved semester on restart, and switches semesters without exiting. Explicit one-shot semester flags override the saved preference.
- Workspace preference uses the existing no-clobber creation and checked replacement, rejects malformed TOML with path and parser location, and never touches subject preferences or credentials.
- Missing add/rate/done flags prompt only in shell mode. Quoted arguments and escaped quotes are tokenized without shell execution; one-shot commands remain noninteractive. Parse errors leave the shell available for a retry after disk repair.
- Process tests verify restart, explicit override, prompt flow, shell help, live external edits, parse-error recovery, and preservation of subject TOML.

## Task Commits
1. **Task 1: active semester and preference** — `46577b7` (RED tests), `25101c3` (GREEN implementation).
2. **Task 2: prompts and fresh-disk dispatch** — `b6b06d2` (RED tests), `5e8c775` (GREEN implementation).

## Files Created/Modified
- `src/cli.rs` — shell startup, tokenizer, prompts, semester switch, and shared dispatch.
- `src/storage/workspace.rs` — validated workspace-only last-semester preference.
- `tests/local_cli.rs` — independent stdin process and external-edit tests.

## Verification
- `cargo test --test local_cli shell_semester`: PASS (2 tests).
- `cargo test --test local_cli shell_prompts` and `cargo test --test local_cli shell_reloads`: PASS.
- `cargo test --all-targets`: PASS (17 local CLI and 4 manifest integration tests).
- Scoped rustfmt check on the three changed Rust files and `git diff --check`: PASS.
- `cargo fmt --check`: FAIL on pre-existing unformatted `src/logic/` and `src/models/` files, as reported in plans 01-01 through 01-03; no unrelated code or user TUI edits were changed.

## Decisions Made
- Workspace selection lives only at root and is checked before replacing existing data. It does not create semesters or adopt external folders.
- Commands run through one dispatcher; the shell retains no manifest document between commands. This does not change the existing best-effort, single-writer compare-before-replace concurrency boundary.

## Deviations from Plan

None - plan executed as written. The existing project-wide formatting failure is outside this plan's files.

## Issues Encountered
- The full formatting check remains blocked by unrelated pre-existing source formatting. All files touched by this plan pass scoped rustfmt.
- Existing warnings from unrelated unfinished logic/models modules remain unchanged.

## User Setup Required
None.

## Next Phase Readiness
- Phase 1 local CLI and shell flows are ready for phase-level verification. No STATE.md or ROADMAP.md update was made; the orchestrator owns them.

---
*Phase: 01-local-subjects-and-study-commands*
*Completed: 2026-09-29*

## Self-Check: PASSED
- All three touched files and this summary exist; all four task commit hashes appear in git history. The only outstanding changes are the pre-existing STATE.md, Cargo.toml, user TUI files and examples.
