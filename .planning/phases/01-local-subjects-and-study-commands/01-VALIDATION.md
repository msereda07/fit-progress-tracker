---
phase: 01
slug: local-subjects-and-study-commands
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-09-29
---

# Phase 1 — Validation Strategy

## Test Infrastructure

| Property | Value |
|---|---|
| Framework | Rust built-in test harness and process-level integration tests |
| Config file | `Cargo.toml` |
| Quick run | `cargo test --test local_cli` (once created) |
| Full suite | `cargo test --all-targets && cargo fmt --check` |
| Initial blocker | Existing TUI scaffold fails compilation; isolate only the affected build boundary after inspecting user edits |

## Sampling Rate

- After each behavior-adding task, run the narrow relevant test; after each plan wave run the full suite.
- Before phase verification, exercise create/list/add/rate/done across two process invocations in a disposable workspace.
- No watch-mode tests; expected quick feedback once the baseline build is repaired.

## Per-Task Verification Map

| Requirement | Behavior | Test file | Automated command | File exists |
|---|---|---|---|---|
| DATA-01 | Root, year/term and `CODE-name/CODE.toml` created without clobbering | `tests/local_cli.rs` | `cargo test --test local_cli create_subject` | No — Wave 0 |
| DATA-03 | Manual note, fileless task, untracked discovery and explicit registration | `tests/local_cli.rs` | `cargo test --test local_cli manual_items` | No — Wave 0 |
| PROG-01 | CLI range 1–10; hand-edited zero and >10 survive; invalid negative rejected | `tests/manifest_roundtrip.rs` | `cargo test --test manifest_roundtrip rating` | No — Wave 0 |
| PROG-02 | Done toggles and persists across restart; external edit visible in shell | `tests/local_cli.rs` | `cargo test --test local_cli completion` | No — Wave 0 |
| CLI-01 | Shell selection and change, saved semester, help, missing-file labeling | `tests/local_cli.rs` | `cargo test --test local_cli shell` | No — Wave 0 |

## Wave 0 Requirements

- [ ] Review the uncommitted `src/main.rs`, `src/app.rs`, `src/pages/*`, `Cargo.toml` changes before isolating the broken TUI build.
- [ ] Add `tests/local_cli.rs` and `tests/manifest_roundtrip.rs` with disposable workspaces; include comments/order, malformed TOML, filename collisions, path escapes.

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|---|---|---|---|
| Interactive prompt clarity | CLI-01 | Human-readable prompt quality | Launch app in a disposable workspace; choose semester, add an item without flags, switch semester and quit. |

## Validation Sign-Off

- [ ] Planned tasks have automated checks or Wave 0 prerequisites.
- [ ] Full suite green and `cargo fmt --check` passes.
- [ ] `nyquist_compliant: true` set only after tests exist and have run.

**Approval:** pending implementation
