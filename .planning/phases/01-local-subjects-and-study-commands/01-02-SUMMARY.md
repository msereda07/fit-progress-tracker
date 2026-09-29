---
phase: 01-local-subjects-and-study-commands
plan: 02
subsystem: local-cli
tags: [rust, toml-edit, filesystem, process-tests]
requires:
  - phase: 01-01
    provides: subject manifest, CLI dispatcher, checked TOML writes
provides:
  - Explicit sections, Markdown notes, and pathless manual study tasks
  - Safe recursive discovery of untracked and missing subject files and selected-file registration
affects: [01-03, 01-04, local-import]
tech-stack:
  added: []
  patterns: [read-before-write TOML mutation, exclusive note creation, safe relative path enumeration]
key-files:
  created: [src/storage/discovery.rs]
  modified: [src/cli.rs, src/storage/manifest.rs, src/storage/mod.rs, tests/local_cli.rs]
key-decisions:
  - "Section IDs use a readable lowercase slug; item IDs use the first free manual-N identity independent of title and path."
  - "Skip symlinks during discovery and reject them for registration or linked-file classification."
patterns-established:
  - "Pathless task is FILELESS; linked missing file is MISSING; disk-only regular file is UNTRACKED until explicitly registered."
requirements-completed: [DATA-01, DATA-03, CLI-01]
duration: 8 min
completed: 2026-09-29
---

# Phase 1 Plan 02: Manual Items and File Discovery Summary

**Section and item commands now persist Markdown notes and fileless tasks while listing untracked files separately from missing linked records; registration accepts only a selected safe existing file.**

## Performance
- **Duration:** 8 min
- **Started:** 2026-09-29T15:15:20Z
- **Completed:** 2026-09-29T15:22:42Z
- **Tasks:** 2
- **Files modified:** 5 source/test files

## Accomplishments
- Added process-tested `add-section`, `list-sections`, `add --kind note|task`, `list-items`, and `register` commands.
- Freshly read `toml_edit` documents preserve existing comments and fields on selected updates; generated notes are created with `create_new` and duplicate slugs cannot replace manual files.
- Recursive scans classify tracked, missing, fileless, and untracked files without writing on list; unsafe paths and symlinks cannot read or write outside the subject.

## Task Commits
1. **Task 1: explicit sections, notes and tasks** — `8a143d7` (RED), `d1824fd` (GREEN).
2. **Task 2: discovery and registration** — `3fbdb6c` (RED), `0649270` (GREEN).

## Files Created/Modified
- `src/cli.rs` — routes commands through fresh manifest loads and exclusive note creation.
- `src/storage/manifest.rs` — appends section and item records without normalizing existing fields.
- `src/storage/discovery.rs` — validates relative paths, scans regular files recursively, classifies link states.
- `src/storage/mod.rs` — exports discovery.
- `tests/local_cli.rs` — process-restart, no-clobber, hand-edit, missing/untracked, traversal and symlink checks.

## Verification
- `cargo test --test local_cli manual_items`: PASS (3 tests).
- `cargo test --test local_cli rejects_escaping_path`: PASS.
- `cargo test --test local_cli`: PASS (10 tests).
- `cargo test --all-targets`: PASS (10 integration tests; pre-existing warnings in logic/models).
- Targeted `rustfmt --edition 2024 --check --config skip_children=true` on changed Rust files: PASS.
- `cargo fmt --check`: FAIL only on previously unformatted `src/logic/` and `src/models/`; unchanged and deferred. See `deferred-items.md`.
- Tests inspect disposable subject notes and manifest bytes across separate CLI invocations.

## Decisions Made
- Use slug collision rejection rather than silently reusing user notes. Section IDs are stable while item IDs do not depend on title or file path.
- Symlink entries are omitted from disk discovery; linked symlinks and registered symlinks are rejected. Comparisons and safe-path checks are best-effort single-writer checks, not a multiprocess locking guarantee.

## Deviations from Plan
### Auto-fixed Issues
**1. [Rule 1 - Bug] Initialized empty TOML arrays after reload**
- **Found during:** Task 1 GREEN.
- **Issue:** `toml_edit` serializes empty arrays of tables as absent keys, so new subjects had no `sections` key on disk.
- **Fix:** Initialize absent `sections` and `items` as empty in-memory arrays after parsing without writing during list.
- **Files modified:** `src/storage/manifest.rs`.
- **Verification:** The previously failing process flow passed and `cargo test --all-targets` passed.
- **Committed in:** `d1824fd`.

**2. [Rule 2 - Missing Critical] Report note recovery location on incomplete exclusive writes**
- **Found during:** Task 2 review of Task 1's note creation path.
- **Issue:** A partial failed write could leave a newly allocated note whose bytes differ from the initial contents.
- **Fix:** Remove only byte-identical newly created notes; otherwise report the path for manual recovery.
- **Files modified:** `src/cli.rs`.
- **Verification:** Targeted process suite and full all-targets suite pass.
- **Committed in:** `0649270`.

**Total deviations:** 2 (1 bug, 1 missing critical recovery path). **Impact:** no change to the planned interface.

## Issues Encountered
- Project-wide formatting fails in untouched scaffold files; scoped formatting passes. Existing compiler warnings remain untouched.

## User Setup Required
None.

## Next Phase Readiness
- Ready for 01-03 to add item rating and completion to the stable IDs and format-preserving manifest. Shared STATE.md and ROADMAP.md remain owned by the orchestrator.

---
*Phase: 01-local-subjects-and-study-commands*
*Completed: 2026-09-29*

## Self-Check: PASSED
- `src/storage/discovery.rs`, `src/cli.rs`, `src/storage/manifest.rs`, `src/storage/mod.rs`, and `tests/local_cli.rs` exist; all four task commit hashes were verified in `git log` before summary creation.
