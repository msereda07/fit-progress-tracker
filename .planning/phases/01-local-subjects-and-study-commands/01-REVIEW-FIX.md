---
phase: 01-local-subjects-and-study-commands
fixed_at: 2026-09-29T16:27:36Z
review_path: .planning/phases/01-local-subjects-and-study-commands/01-REVIEW.md
iteration: 1
findings_in_scope: 4
fixed: 4
skipped: 0
status: all_fixed
---

# Phase 1: Code Review Fix Report

**Fixed at:** 2026-09-29T16:27:36Z
**Source review:** `.planning/phases/01-local-subjects-and-study-commands/01-REVIEW.md`
**Iteration:** 1

**Summary:** Four requested findings fixed in four atomic commits; none skipped. `all_fixed` applies only to the four requested findings, not the full review.

## Fixed Issues

### CR-02: Unrelated TOML treated as a subject manifest

**Files modified:** `src/cli.rs`, `tests/local_cli.rs`
**Commit:** `32da9bf`
**Status:** fixed: requires human verification
**Applied fix:** Discover only `<CODE>.toml` inside `<CODE>-...` folders and reject document codes that disagree with the folder and filename. Regression tests cover unrelated valid and malformed TOML, missing real manifests, code mismatches, and unaffected commands.

### WR-01: Unrelated symlinks abort semester listing

**Files modified:** `src/cli.rs`, `tests/local_cli.rs`
**Commit:** `d6d49b8`
**Status:** fixed: requires human verification
**Applied fix:** Filter year names and directory types before path checks; skip symlinked year and term entries. Test covers listing and shell startup with unrelated and matching-name symlinks.

### WR-02: Nested file with manifest basename cannot be registered

**Files modified:** `src/cli.rs`, `tests/local_cli.rs`
**Commit:** `9db66af`
**Status:** fixed: requires human verification
**Applied fix:** Reject only the actual root manifest path, not every file named `IZP.toml`. Test covers registration of `extras/IZP.toml` and rejection of the root manifest.

### WR-03: Repeated separators rejected by slug builder

**Files modified:** `src/storage/workspace.rs`, `tests/local_cli.rs`
**Commit:** `9ce4dc3`
**Status:** fixed: requires human verification
**Applied fix:** Collapse repeated or leading separators and trim trailing separators while rejecting empty and unsafe names. Test covers subject, section, and note names plus unsafe input.

## Verification

Each fix passed its targeted integration test and `cargo test --all-targets` immediately after application. Final run: 22 CLI tests and 4 manifest roundtrip tests passed (plus zero-test library/binary targets). Existing warnings in unrelated modules remain. Generated `Cargo.lock` changes were reverted after test runs; no Cargo or TUI files were committed.

## Remaining limitation (outside requested scope)

**CR-01** remains an explicitly accepted Phase 1 single-writer limitation: an external editor can write between the last snapshot comparison and manifest replacement. No lock or speculative compare-and-swap was added. A later product decision is needed if concurrent external writers must be supported. This report does **not** claim that the full review is clean.

---

_Fixed: 2026-09-29T16:27:36Z_
_Fixer: the agent (gsd-code-fixer)_
_Iteration: 1_
