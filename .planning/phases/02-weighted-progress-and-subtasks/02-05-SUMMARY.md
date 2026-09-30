---
phase: 02-weighted-progress-and-subtasks
plan: 05
subsystem: storage-cli
tags: [rust, toml_edit, workspace-preference, legacy-isolation]
requires:
  - phase: 02-04
    provides: Selected-subject derived progress and checked manifest writes
provides:
  - Root .fpt.toml containing only the last selected semester
  - Process regressions proving the malformed legacy preference is ignored and untouched
affects: [local-cli, workspace-preferences]
tech-stack:
  added: []
  patterns: [disposable process fixtures, validated checked preference replacement]
key-files:
  created: []
  modified: [src/storage/workspace.rs, tests/local_cli.rs]
key-decisions:
  - "Start fresh at .fpt.toml; never read, migrate, remove or overwrite the legacy preference."
patterns-established:
  - "Semester selection alone creates the root preference; explicit semester flags bypass saved preferences."
requirements-completed: [DATA-04, PROG-03, PROG-04]
duration: 3min
completed: 2026-09-30
---

# Phase 2 Plan 5: Isolated Semester Preference Summary

**Semester selection now persists only `last_semester` in root `.fpt.toml`; malformed legacy preferences remain untouched, while subject-local work and derived progress remain in subject TOML.**

## Performance

- **Duration:** ~3 min
- **Started:** 2026-09-30T09:45:33Z
- **Completed:** 2026-09-30T09:48:42Z
- **Tasks:** 2/2
- **Files modified:** 2

## Accomplishments

- Updated the two Phase 1 shell preference tests and added process tests for an isolated malformed legacy fixture, first selection, semester switch, restart, omitted/explicit semester and malformed new preference preservation.
- Confirmed explicit create/list/item operations do not create a preference; selection creates `.fpt.toml` with exactly one field.
- Changed only the workspace preference constant. Existing validated semester selection and checked/no-clobber writes remain in use; no migration or new config layer was introduced.

## Task Commits

1. **Task 1: Prove corrected preference and legacy isolation with failing process tests** — `a47932f` (`test`; RED: both `legacy_preference` cases failed against the previous filename).
2. **Task 2: Switch workspace preference filename without migration** — `b9f7ad6` (`feat`; GREEN: focused and full suites passed).

## Files Created/Modified

- `tests/local_cli.rs` — disposable fixture and process regression tests, updated shell preference assertions.
- `src/storage/workspace.rs` — `.fpt.toml` preference path for existing reader/writer.

## Decisions Made

- No legacy fallback or migration: only `.fpt.toml` supplies omitted-semester defaults. Keep all subject contents and derived bars in the subject manifest.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Avoid a broken pipe in the malformed-preference process test**
- **Found during:** Task 2 (GREEN verification).
- **Issue:** Shell exits before consuming test input when `.fpt.toml` cannot be parsed; the test helper panicked while writing to closed stdin.
- **Fix:** Launch this early-exit check with empty stdin so the actual error and byte-preservation assertions run.
- **Files modified:** `tests/local_cli.rs`.
- **Verification:** `cargo test --test local_cli legacy_preference` and `cargo test --all-targets` passed.
- **Committed in:** `b9f7ad6`.

**Total deviations:** 1 auto-fixed (test harness bug). **Impact on plan:** No production scope expansion.

## Issues Encountered

- `gsd-sdk query state.load` could not locate its GSD core; planning state was read directly. `STATE.md` and `ROADMAP.md` were not changed under the explicit orchestrator contract.
- Existing warnings from unrelated Rust scaffold files remain unchanged.

## Verification

- `rustfmt --edition 2024 --check src/storage/workspace.rs tests/local_cli.rs` passed.
- `cargo test --test local_cli legacy_preference` (2), `cargo test --test local_cli shell_semester` (2), and `cargo test --all-targets` (1 library, 39 CLI, 10 roundtrip tests) passed.
- `git diff --check` passed. Only intended files entered the two task commits; the real untracked legacy preference, examples and unrelated dirty changes remained untouched.

## Known Stubs

None in files changed by this plan.

## User Setup Required

None.

## Next Phase Readiness

Phase 2 preference isolation, nested work and selected-subject progress are ready for phase verification. The pre-existing single-writer limitation remains unchanged.

## Self-Check: PASSED

- Both scoped files exist; task commits `a47932f` and `b9f7ad6` exist in git history.
- No tracked files were deleted by either task commit. No newly introduced network or authentication boundary; local preference file access is covered by the plan threat register.

---
*Phase: 02-weighted-progress-and-subtasks*
*Completed: 2026-09-30*
