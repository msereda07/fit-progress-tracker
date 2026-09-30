---
phase: 02
slug: weighted-progress-and-subtasks
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-09-29
---

# Phase 2 — Validation Strategy

## Test Infrastructure

| Property | Value |
|---|---|
| Framework | Rust built-in tests, process integration tests |
| Config | `Cargo.toml`; existing `tests/local_cli.rs`, `tests/manifest_roundtrip.rs` |
| Quick run | `cargo test --test manifest_roundtrip` |
| Full suite | `cargo test --all-targets` |
| Baseline | Phase 1 verified 23 CLI and 4 manifest tests; check again during execution |

## Sampling Rate

- After each behavior task: run the relevant named test plus manifest roundtrip tests.
- After each wave and before phase verification: run `cargo test --all-targets`.
- Check comment/order preservation and file bytes after hand edits, not merely displayed output.

## Per-Task Verification Map

| Requirement | Checkable behavior | Test file | Command | Status |
|---|---|---|---|---|
| DATA-04 | Recursive nested subtasks, derived working/done, explicit parent override with leaves unchanged; title/number path targeting, sibling name collisions | `tests/manifest_roundtrip.rs`, `tests/local_cli.rs` | `cargo test --test manifest_roundtrip subtasks` | ❌ Wave 0 |
| PROG-03 | Leaf-only rated numerator/denominator; parent override, zero/>10 manual ratings, unrated count; derived subject and task bars refresh only on command targeting subject, preserving comments | `tests/manifest_roundtrip.rs`, `tests/local_cli.rs` | `cargo test --test local_cli weighted_progress` | ❌ Wave 0 |
| PROG-04 | No rated leaves: `not rated`; rated zero-only remains distinct and never divides by zero | `tests/manifest_roundtrip.rs`, `tests/local_cli.rs` | `cargo test --test local_cli not_rated` | ❌ Wave 0 |
| D-12/D-13 | `.fpt.toml` is created on semester selection; old `.fit-progress-tracker.toml` remains untouched and is never used | `tests/local_cli.rs` | `cargo test --test local_cli legacy_preference` | ❌ Wave 0 |

## Wave 0 Requirements

- [ ] Add recursive/override/weight tests to `tests/manifest_roundtrip.rs` and process-level subtask/progress tests to `tests/local_cli.rs`.
- [ ] Add preference-name regression test without modifying or deleting an existing legacy preference file.
- [ ] Keep the already passing Phase 1 tests; update filename expectations only where `.fpt.toml` supersedes the old name.

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|---|---|---|---|
| Readability of nested paths and bars | DATA-04 / PROG-03 | Assess CLI legibility in a real shell | Create a three-level subtask tree; list it and inspect numbered/title paths and bars. |

## Validation Sign-Off

- [ ] Each plan task has an executable verify command or a Wave 0 prerequisite.
- [ ] Full suite green, no skipped tests hidden by a filter.
- [ ] TOML formatting and notes retained; other subjects' files unchanged on progress read.
- [ ] Set `nyquist_compliant: true` only after behavioral tests run and pass.

**Approval:** pending implementation
