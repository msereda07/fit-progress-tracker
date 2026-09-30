---
phase: 02-weighted-progress-and-subtasks
fixed_at: 2026-09-30T14:16:48Z
review_path: .planning/phases/02-weighted-progress-and-subtasks/02-REVIEW.md
iteration: 1
findings_in_scope: 4
fixed: 4
skipped: 0
status: all_fixed
---

# Phase 02: Code Review Fix Report

**Fixed at:** 2026-09-30T14:16:48Z
**Source review:** `.planning/phases/02-weighted-progress-and-subtasks/02-REVIEW.md`
**Iteration:** 1

**Summary:** 4 findings in scope; 4 fixed; 0 skipped. All four are logic changes: **fixed: requires human verification** in addition to passing automated regression tests.

## Fixed Issues

### CR-01: Root ID/title collisions

**Files modified:** `src/storage/manifest.rs`, `tests/local_cli.rs`
**Commit:** `1a7aa09`
**Applied fix:** Resolve all section-matching root IDs and titles before selecting a node; reject conflicts with numeric-path guidance. Regression covers `done`, `rate`, `add-subtask`, unchanged bytes on rejection, unambiguous legacy ID and numbered selection.
**Verification:** TDD RED observed; then `cargo test --all-targets` passed (40 CLI, 10 roundtrip, 1 unit). **Fixed: requires human verification.**

### CR-02: Stale parent bar after deleting last child

**Files modified:** `src/storage/manifest.rs`, `tests/local_cli.rs`
**Commit:** `ca0cc34`
**Applied fix:** Clear derived leaf `progress` during selected-subject refresh and accept hand-edited empty `subtasks = []`; keep unrelated fields/comments and other subjects unchanged. Regression covers absent and empty subtasks, zero remaining children, persisted bytes and idempotent refresh.
**Verification:** TDD RED observed; then `cargo test --all-targets` passed (41 CLI, 10 roundtrip, 1 unit). **Fixed: requires human verification.**

### CR-03: Derived-done parent falsely reported reopened

**Files modified:** `src/storage/manifest.rs`, `tests/local_cli.rs`
**Commit:** `20b9014`
**Applied fix:** Reject toggling a parent done only because its descendants are done, with guidance to reopen a child, before any write; existing explicit override/legacy clearing remains. Regression verifies repeated rejection leaves original bytes intact, then reopening the child works.
**Verification:** TDD RED observed; then `cargo test --all-targets` passed (42 CLI, 10 roundtrip, 1 unit). **Fixed: requires human verification.**

### WR-01: Numeric-looking titles and numeric-selector collisions

**Files modified:** `src/storage/manifest.rs`, `tests/local_cli.rs`
**Commit:** `ae6df04`
**Applied fix:** Only full positive-integer dotted selectors qualify as numeric; resolve numeric and title candidates together, rejecting conflicting nodes while retaining section-scoped numbered paths. Regression covers `1.2 Notes`, `1/Read`, all-digit title collisions and unchanged bytes.
**Verification:** TDD RED observed; then `cargo test --all-targets` passed (43 CLI, 10 roundtrip, 1 unit). **Fixed: requires human verification.**

## Remaining issues / verification limits

- No review findings skipped. Semantics of the four logic fixes still require human verification; the automated tests and per-fix all-target suite passed, but no end-to-end verifier phase was run.
- Existing compiler warnings in unrelated code remain. Repository-wide `cargo fmt --check` reports pre-existing formatting differences in unrelated files (and previously added long test lines); no unrelated files were reformatted.
- `Cargo.lock` was rewritten by Cargo during tests and restored in the isolated worktree; it is not part of any fix commit. Pre-existing dirty files in the user's checkout were not staged.

---

_Fixed: 2026-09-30T14:16:48Z_
_Fixer: the agent (gsd-code-fixer)_
_Iteration: 1_
