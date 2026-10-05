---
phase: 03-moodle-import-and-oauth-access
plan: "01"
subsystem: saved-html-extraction
status: complete
tags: [moodle, scraper, offline]
key-files:
  created: [src/import/mod.rs, src/import/moodle.rs, tests/moodle_saved.rs, tests/support/mod.rs]
  modified: [Cargo.toml, Cargo.lock, src/lib.rs]
metrics:
  tasks: 3
  parser_tests: 4
---

# 03-01 — Saved Moodle extraction

Implemented normalized course/section/activity/file records, bounded HTML reads,
genuine course validation, stable Moodle IDs, selected-course sibling captures and
diagnostics. Course and activity fragments retain the approved IAL content.
Section copies do not duplicate activities. Login/foreign/ambiguous captures fail
or remain source links. Only scraper 0.27.0 and htmd 0.5.5 were added directly.

## Verification

- `cargo test --locked --test moodle_saved`: 4 passed.
- Final `cargo test --locked --all-targets`: 83 passed, 1 explicitly ignored input-dependent acceptance case.
- Real copied IAL acceptance: passed separately; five sections and twelve topics.
- Existing user-owned legacy Rust warnings remain; no auth or secret access.

## Deviations

- A shared std-only `tests/support/mod.rs` avoids duplicating fixture lifecycle code.
- Missing/contradictory/unknown course-context regressions are consolidated into one
  table-driven test. Initial adapter test-first feedback was a missing-module compile
  error, not a behavioral RED; do not claim strict per-task TDD certification.

## Task commits

None: commits were not authorized. Changes are in the working tree.

## Self-Check: PASSED

Saved extraction is verified. Full Phase 3 live/network access remains pending.
