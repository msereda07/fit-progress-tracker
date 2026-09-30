---
phase: 02-weighted-progress-and-subtasks
plan: 01
subsystem: storage-cli
tags: [rust, toml_edit, subtasks, local-cli]
requires:
  - phase: 01-local-subjects-and-study-commands
    provides: Editable subject TOML, section-scoped items and checked manifest replacement
provides:
  - Recursive subtask creation and listing via the real CLI
  - Section-local title uniqueness and guarded nested TOML validation
affects: [02-02, 02-03, weighted-progress]
tech-stack:
  added: []
  patterns: [nested TOML arrays of tables, checked subject-local mutations, process-level RED/GREEN tests]
key-files:
  created: []
  modified: [src/storage/manifest.rs, src/cli.rs, tests/local_cli.rs, tests/manifest_roundtrip.rs]
key-decisions:
  - "Keep [[items]] roots and attach recursive [[items.subtasks]] arrays to the selected parent."
  - "Match exact title paths inside a required section, retaining existing root IDs; reject duplicate titles before publication."
patterns-established:
  - "Validate the whole tree on load, then mutate the chosen table in place and use replace_checked."
requirements-completed: [DATA-04]
duration: 10min
completed: 2026-09-30
---

# Phase 2 Plan 1: Recursive Subtask Creation and Listing Summary

**Students can add and list arbitrarily nested subtasks in a subject's editable TOML; parent ratings and hand edits survive, while duplicate titles and malformed trees fail without a write.**

## Performance

- **Duration:** ~10 min
- **Started:** 2026-09-30T08:53:21Z
- **Completed:** 2026-09-30T09:03:16Z
- **Tasks:** 2/2
- **Files modified:** 4

## Accomplishments

- Added `add-subtask --section ID --item ID-or-title-path --title TITLE [--rating 1..10]` to both one-shot and interactive dispatch; recursive `list-items` shows full title paths while retaining existing file status and untracked output.
- First unrated child inherits its parent's stored rating, including zero; an explicit child rating wins. Inserting an unfinished first child resets an already-done parent without changing its stored rating or unrelated TOML/comments.
- Enforced exact same-section root title uniqueness for add and register, and immediate sibling uniqueness for nested children, including hand-edited manifests. Malformed nested types, ratings and completion fields reject before publication.
- RED process tests failed because `add-subtask` and duplicate-title checks did not exist; GREEN passed the focused tests and all-target suite (26 CLI tests, 6 roundtrip tests, no failures).

## Task Commits

1. **Task 1: Specify failing nested-subtask CLI happy path** — `2fde7e6` (`test`, observed RED).
2. **Task 2: Implement nested creation and visible list path** — `6d4a662` (`feat`, observed GREEN).

## Files Created/Modified

- `src/storage/manifest.rs` — recursive load validation, sibling/root uniqueness and in-place child insertion.
- `src/cli.rs` — subtask command, shell prompts/help and recursive display.
- `tests/local_cli.rs` — real binary restart, preservation, collisions and zero/explicit-rating cases.
- `tests/manifest_roundtrip.rs` — nested TOML attachment, comment/order and invalid-tree fixtures.

## Decisions Made

- Nested arrays of tables preserve the Phase 1 `[[items]]` layout and let TOML remain the authoritative, human-editable study store.
- Hierarchical title selection requires a section; legacy top-level IDs remain supported. Child file links, numbered selectors, progress bars and derived completion belong to later Phase 2 plans.

## Deviations from Plan

None - plan executed as scoped. The library-facing insertion method additionally rejects negative ratings before constructing a child, consistent with existing manifest validation.

## Issues Encountered

- `gsd-sdk query state.load` could not find its installed GSD core. Directly read `STATE.md`; this plan does not update shared state by explicit orchestration contract.
- Existing unused/dead-code warnings in unrelated legacy Rust files remain out of scope; `cargo test --all-targets` passed.

## User Setup Required

None.

## Next Phase Readiness

Subtask structure and title paths are available for later completion/weighted-progress plans. This plan does not claim DATA-04's future rate/done-on-subtask behavior or derived progress is implemented yet; phase verification must check those downstream plans.

## Self-Check: PASSED

- All four scoped files exist and both task hashes are present in git history.
- RED and GREEN are distinct commits; focused and full suites passed after implementation.
- Only plan-scoped files entered task commits; the pre-existing dirty files and legacy preference were left untouched. `STATE.md` and `ROADMAP.md` were not changed by this executor.

---
*Phase: 02-weighted-progress-and-subtasks*
*Completed: 2026-09-30*
