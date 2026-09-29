---
phase: 01-local-subjects-and-study-commands
plan: 03
subsystem: local-cli
tags: [rust, toml-edit, local-first, process-tests]
requires:
  - phase: 01-02
    provides: stable manual item IDs, fresh manifest loading and checked replacement
provides:
  - Durable 1–10 CLI item ratings with nonnegative i64 hand-edited disk ratings
  - Completion toggles across processes with targeted comment-preserving TOML edits
affects: [01-04, phase-2-progress]
tech-stack:
  added: []
  patterns: [field-level DocumentMut value decoration preservation, fresh validated reads before checked writes]
key-files:
  created: [tests/manifest_roundtrip.rs]
  modified: [src/cli.rs, src/storage/manifest.rs, tests/local_cli.rs]
key-decisions:
  - "CLI ratings accept only decimal integers 1–10; disk ratings retain full nonnegative i64 value, including zero."
  - "Existing TOML value decoration is copied when editing rating or done so inline comments survive."
patterns-established:
  - "Mutate one item by stable ID on a newly loaded document and reject changed byte snapshots before same-directory replacement."
requirements-completed: [PROG-01, PROG-02, DATA-01]
duration: 4 min
completed: 2026-09-29
---

# Phase 1 Plan 03: Durable Ratings and Completion Summary

**Item ratings and completion now persist across CLI processes without replacing hand-edited TOML comments, unknown keys or unrelated item state.**

## Performance
- **Duration:** 4 min
- **Started:** 2026-09-29T15:25:25Z
- **Completed:** 2026-09-29T15:29:22Z
- **Tasks:** 2
- **Files modified:** 4

## Accomplishments
- Added `rate --item ID --rating 1..10` and `done --item ID` to the one-shot CLI; `list-items` shows unrated/zero/above-ten ratings and done state, including for missing linked files.
- Reject invalid CLI ratings without writing; validate disk ratings as nonnegative signed TOML integers while preserving zero and values above ten. Parse errors retain filename and parser line/column diagnostics.
- Preserve inline comments and arbitrary hand-added TOML keys through field-level updates; reject changed snapshots, missing item IDs and malformed manifests without overwriting the user's bytes.

## Task Commits
1. **Task 1: rating** — `fef0001` (RED tests), `3193bc5` (GREEN implementation).
2. **Task 2: completion** — `f5982c7` (RED tests), `7819b2b` (GREEN implementation).

## Files Created/Modified
- `src/cli.rs` — rate/done commands and item progress labels.
- `src/storage/manifest.rs` — disk rating validation and targeted formatting-aware rating/done updates.
- `tests/local_cli.rs` — independent process, malformed input, missing file and external-edit checks.
- `tests/manifest_roundtrip.rs` — hand-edited TOML, inline comment, checked-write conflict and failed-write checks.

## Verification
- `cargo test --test manifest_roundtrip`: PASS (4 tests).
- `cargo test --test local_cli`: PASS (13 tests).
- `cargo test --all-targets`: PASS (17 integration tests; existing unrelated warnings remain).
- Targeted `rustfmt --edition 2024 --check --config skip_children=true` on four changed Rust files: PASS.
- `cargo fmt --check`: FAIL only on pre-existing out-of-scope formatting in `src/logic/` and `src/models/`; these files were left untouched, consistent with plans 01-01/01-02.

## Decisions Made
- Store disk weights without narrowing to `u8` or applying CLI bounds to hand edits; weighted progress is Phase 2 work.
- Reuse the existing same-directory checked replacement; it compares bytes before rename but does not provide an interprocess lock against a writer racing between compare and rename.

## Deviations from Plan

None - plan executed as written. Existing project-wide formatting failure was already reported by prior plans and is out of scope.

## Issues Encountered
- The existing exploratory logic/models files fail global `cargo fmt --check`; targeted formatting for changed files passes. Their unrelated compiler warnings remain untouched.

## User Setup Required
None.

## Next Phase Readiness
- Ready for 01-04 or Phase 2 progress calculation. No subtask creation was added in this plan.
- Shared `STATE.md` and `ROADMAP.md` intentionally remain owned by the orchestrator.

## Self-Check: PASSED
- Four task hashes verified in `git log`; all four task files exist and targeted/full tests passed.

---
*Phase: 01-local-subjects-and-study-commands*
*Completed: 2026-09-29*
