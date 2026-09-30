---
phase: 02-weighted-progress-and-subtasks
plan: 04
subsystem: storage-cli
tags: [rust, toml_edit, lazy-refresh, validation, hand-edits]
requires:
  - phase: 02-03
    provides: Recursive rated-leaf fold, derived bars and checked selected-subject writes
provides:
  - Process-level byte assertions for selected refresh, comment preservation and neighbor isolation
  - Whole-tree linked-path and section validation before derived progress publication
affects: [02-05, local-cli, progress-refresh]
tech-stack:
  added: []
  patterns: [preflight disk input before checked replacement, byte-stable repeated read]
key-files:
  created: []
  modified: [src/storage/manifest.rs, src/cli.rs, tests/local_cli.rs, tests/manifest_roundtrip.rs]
key-decisions:
  - "Reuse the existing Phase 2 plan 03 checked refresh and value-decor preservation instead of building a second write path."
  - "Validate nested linked paths and section fields on manifest load; preflight displayed root fields before list-items publishes bars."
patterns-established:
  - "Read-only selected commands may publish derived fields only after validation; list-subjects stays in memory."
requirements-completed: [PROG-03, PROG-04, DATA-04]
duration: 5min
completed: 2026-09-30
---

# Phase 2 Plan 4: Targeted Derived-Bar Refresh Summary

**Selected-subject reads recover stale subject and nested-parent bars after hand edits, without touching neighboring manifests or replacing unchanged bytes; malformed paths and sections now fail before publication.**

## Performance

- **Duration:** ~5 min
- **Started:** 2026-09-30T09:35:25Z
- **Completed:** 2026-09-30T09:40:12Z
- **Tasks:** 2/2
- **Files modified:** 4

## Accomplishments

- Added subprocess assertions for a hand-edited three-level tree, including present-zero versus omitted rating, comment and unknown-key preservation, exact expected selected bytes, unchanged IFJ bytes and repeat-read byte stability.
- Verified list-subjects computes current progress without publishing to either subject. Verified list-sections, add-section, add, register, rate and done combine selected refresh with their existing command lifecycle.
- Validated linked paths at every nesting level and section fields before any selected refresh; list-items checks all displayed root fields before its checked write.
- `cargo test --test local_cli weighted_refresh`, `cargo test --test manifest_roundtrip progress` and `cargo test --all-targets` passed (37 CLI, 10 roundtrip and 1 library tests). Existing unrelated legacy Rust warnings remain.

## Task Commits

1. **Task 1: Specify selected hand-edit refresh and invalid-input behavior** — `aeb27b9` (`test`; RED observed for unsafe nested path on list-items and manifest load).
2. **Task 2: Validate whole selected document before checked refresh** — `6d054d7` (`feat`; GREEN).

## Files Created/Modified

- `src/storage/manifest.rs` — preflight section fields and recursively validate linked file paths against the subject directory.
- `src/cli.rs` — verify root fields used by list-items before derived progress can be published; existing checked, byte-compared write remains authoritative.
- `tests/local_cli.rs` — real binary tests for selective refresh, exact bytes, neighboring subject, command coverage and malformed input.
- `tests/manifest_roundtrip.rs` — ensure unsafe child path cannot pass manifest load or rewrite student bytes.

## Decisions Made

- Keep Phase 03's `save_progress` and `set_field` path: it already handles stale bar values, inline comments, byte equality and checked replacement; re-implementing it would add a second write path.
- Treat unsafe nested linked paths as invalid on load, not just during list-items discovery, so no selected command can publish derived fields over them.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing Critical] Validate hand-edited linked paths and section fields before refresh**
- **Found during:** Task 1 (RED process tests).
- **Issue:** list-items ignored unsafe nested paths; list-sections could publish progress before discovering an invalid section id.
- **Fix:** Validate all linked paths recursively and section fields at load; preflight list-items root display fields before write.
- **Files modified:** `src/storage/manifest.rs`, `src/cli.rs`.
- **Verification:** Focused RED failed on invalid path; focused GREEN and all-target suite passed, with exact original-byte assertions.
- **Committed in:** `6d054d7`.

**Total deviations:** 1 auto-fixed (1 missing critical). **Impact on plan:** Prevented publication over invalid hand-edited input without changing the storage or locking architecture.

## Issues Encountered

- Plan 03 already implemented lazy selected-subject bar refresh. The new stale-bar test passed on baseline; RED instead demonstrated the missing invalid nested-path guard. No claim of a stale-bar failure is made.
- `ctx7` is unavailable; reused existing project `toml_edit` APIs and the research's pinned-library findings. No packages installed.
- Per explicit user instruction, this executor did not modify STATE.md, ROADMAP.md or REQUIREMENTS.md; the orchestrator owns those updates.

## Known Stubs

None in plan-modified code. Existing unrelated scaffold modules and warnings were not modified.

## User Setup Required

None.

## Next Phase Readiness

Selected commands validate before refreshing only their target; Phase 02-05 may proceed with preference isolation. The documented single-writer compare/rename race is unchanged.

## Self-Check: PASSED

- SUMMARY and all four scoped files exist; both task commits are present in git history.
- Focused RED failed for the intended invalid linked path; GREEN focused and all-target suites passed. `git diff --check` passed.
- No tracked files were deleted; unrelated dirty user files remain unstaged and untouched.

---
*Phase: 02-weighted-progress-and-subtasks*
*Completed: 2026-09-30*
