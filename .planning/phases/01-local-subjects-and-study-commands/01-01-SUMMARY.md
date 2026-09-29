---
phase: 01-local-subjects-and-study-commands
plan: 01
subsystem: local-cli
tags: [rust, toml-edit, filesystem, process-tests]
requires: []
provides:
  - CLI subject creation and discovery in academic-year/term folders
  - No-clobber TOML manifest persistence and checked replacement for later commands
  - Verbatim isolated copy of the previously edited TUI entry point
affects: [01-02, 01-03, 01-04]
tech-stack:
  added: [toml_edit 0.25.15+spec-1.1.0]
  patterns: [native argv dispatcher, safe component validation, no-clobber same-directory temporary publish]
key-files:
  created: [src/legacy_tui_main.rs, src/cli.rs, src/storage/mod.rs, src/storage/workspace.rs, src/storage/manifest.rs, tests/local_cli.rs, Cargo.lock]
  modified: [src/main.rs, src/lib.rs, Cargo.toml, .gitignore]
key-decisions:
  - "Keep TUI source untouched; isolate its unbuildable pages and retain the original main.rs bytes separately."
  - "Use toml_edit with exact numeric version constraint because Cargo ignores semver build metadata."
patterns-established:
  - "Load TOML afresh and compare original bytes before replacing; this is not an interprocess lock."
requirements-completed: [DATA-01, CLI-01]
duration: 5 min
completed: 2026-09-29
---

# Phase 1 Plan 01: Local Subject Creation Summary

**A one-shot Rust CLI now creates and lists human-editable `<CODE>.toml` manifests under validated academic-year/term folders, while preserving the user's TUI main verbatim outside compilation.**

## Performance
- **Started:** 2026-09-29T10:52:44Z
- **Completed:** 2026-09-29T10:57:56Z
- **Tasks:** 3 (two implementation tasks, one read-only provenance audit)
- **Files created/modified:** 10 task files, including Cargo.lock; one narrow gitignore exception for the completion summary

## Accomplishments
- Preserved the pre-edit `src/main.rs` byte-for-byte in `src/legacy_tui_main.rs` using exclusive creation, exact write, flush, file and directory sync, `cmp`, and matching SHA-256 before replacing the entry point. Recorded digest: `ece1cfaa7abecc337a7027547b36ac6ad3d196b2c267c17e7cfdd65293aad7a0`; post-edit hash still matches.
- Confirmed official docs.rs release, crates.io identity, toml-rs repository, and `cargo info` version/source/MSRV 1.85 before adding the dependency.
- Created winter/summer manifests under `YEAR/TERM/CODE-title/CODE.toml`. Two process invocations roundtrip listings; duplicate paths/codes, malformed TOML, traversal and symlink escapes are rejected without changing existing bytes.

## Task Commits
1. **Task 1: isolate binary and establish meaningful RED** — `d6469fd` (`test(01-01)`); binary and test harness compiled first, then the named test failed at the expected unsupported create command.
2. **Task 2: revalidate toml_edit** — read-only check, no files changed and no empty commit created. Official docs.rs and cargo info agreed.
3. **Task 3: safe TOML create/list** — `d19dc32` (`feat(01-01)`); named test GREEN and six integration tests pass.

## Verification
- `cargo check --bin fit-progress-tracker`, `cargo test --test local_cli --no-run`: pass before RED.
- `cargo test --test local_cli create_subject_keeps_existing_manifest`, `cargo test --test local_cli`, `cargo test --all-targets`: pass after implementation (6 process tests).
- `rustfmt --edition 2024 --check --config skip_children=true` on this plan's Rust files: pass.
- `cargo fmt --check`: fails on pre-existing out-of-scope files under `src/logic/`, `src/models/`, and user-edited `src/pages/`. Formatting these would alter unrelated and user-authored files, so they were not changed.
- Remaining warnings in `src/logic` and `src/models` predate this plan; not modified.

## Decisions Made
- `Cargo.toml` staged only the new toml_edit line; the pre-existing uncommitted crossterm addition remains unstaged and unchanged. Cargo.lock was updated by Cargo and committed as a planned dependency artifact; user TUI files and examples remain untouched.
- A same-directory `create_new` temporary file is synced before no-clobber hard-link publication. Future updates compare bytes immediately before rename; a concurrent interprocess writer can still race after comparison.

## Deviations from Plan
### Auto-fixed Issues
**1. [Rule 3 - Blocking] Avoided Cargo semver build-metadata warning**
- **Found during:** Task 3.
- **Issue:** Cargo ignores `+spec-1.1.0` in a dependency requirement and emits a warning.
- **Fix:** Constrained `=0.25.15`; Cargo.lock resolves to the audited `0.25.15+spec-1.1.0` artifact.
- **Files modified:** Cargo.toml.
- **Verification:** `cargo test --all-targets` passes with no build-metadata warning.
- **Committed in:** `d19dc32`.

**Total deviations:** 1 blocking issue corrected. **Impact:** no change to selected crate artifact.

**2. [Rule 3 - Blocking] Allowed plan summaries through the repository Markdown ignore rule**
- **Found during:** Summary close-out.
- **Issue:** The SDK commit could not stage `01-01-SUMMARY.md` because `*.md*` ignores all Markdown.
- **Fix:** Added only a `.planning/phases/*/*-SUMMARY.md` ignore exception, without staging unrelated planning files or changing STATE/ROADMAP.
- **Files modified:** `.gitignore`.
- **Verification:** `git check-ignore` no longer matches this summary; SDK commit stages the requested summary.
- **Committed in:** metadata commit.

**Total deviations after close-out:** 2 blocking issues corrected. **Impact:** only summaries in phase directories become eligible for normal staging.

## Known Stubs
- `src/cli.rs`: `list-sections` and `list-items` advertise help but return an explicit not-implemented error. They are assigned to dependent Phase 1 plans; this plan implements only create/list-semesters/list-subjects.
- `src/storage/manifest.rs`: `replace_checked` is implemented for subsequent item/edit commands but not yet used by the initial create/list path.

## Issues Encountered
- Initial implementation had an `OsStr` versus `String` comparison error; corrected before GREEN in Task 3.
- Running rustfmt over `src/lib.rs` also reformatted child modules; restored only previously clean out-of-scope files and verified original user-edited files remain unchanged.
- Project-wide formatting fails on pre-existing code. Full tests pass; targeted files pass rustfmt.

## Next Phase Readiness
- Ready for plan 01-02 to extend the CLI and local storage. Shared `.planning/STATE.md` and `.planning/ROADMAP.md` intentionally left to the orchestrator.

## Self-Check: PASSED
- Key files and task hashes verified on disk and in git history; post-edit legacy hash matches recorded original.
