# Walking Skeleton — FIT Learning Tracker

**Phase:** 1
**Generated:** 2026-09-29

## Capability Proven End-to-End

A student runs a local CLI to create a subject, writes and reads its subject-local TOML, and lists that subject in a terminal across invocations.

## Architectural Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Framework | Rust 2024 Cargo binary; line-oriented CLI | The product is a local terminal application, not a web service. |
| Data layer | Human-editable `<root>/<year>/<term>/<CODE>-<title>/<CODE>.toml`, edited with `toml_edit::DocumentMut` | Authoritative portable files; preserve comments and relative order. D-04 supersedes ROADMAP.md's obsolete `.meta` example; do not create `.meta`. |
| Authentication | None locally; no credentials in manifests | No remote integrations in this phase. |
| Deployment | `cargo run -- --root <workspace> ...` locally | End-to-end interaction is terminal → filesystem → terminal; no server or database. |
| Directory layout | Thin `src/main.rs` → `src/cli.rs` → `src/storage/{workspace,manifest,discovery}.rs`; process tests in `tests/` | Isolate existing unfinished TUI without deleting user work. |

## Stack Touched in Phase 1

- [ ] Preserve and review user-edited Rust and untracked Cargo.lock before touching build inputs.
- [ ] Build/test boundary isolates unfinished TUI while retaining its source.
- [ ] One-shot command and interactive shell share the same dispatch path.
- [ ] Real TOML read and write under the selected root; no synthetic database or frontend.
- [ ] `cargo run -- --root <workspace> ...` documents and exercises the complete local loop.

## Out of Scope (Deferred to Later Slices)

- Weighted progress and subtasks (Phase 2); saved Moodle (Phase 3); reconciliation (Phase 4); public pages (Phase 5); live Moodle (Phase 6).
- Bulk adoption of existing semester/subject trees and a TUI are deferred decisions, not implied by discovery of untracked subject files.

## Subsequent Slice Plan

- Phase 2 adds subtasks and weighted progress using signed, nonnegative optional TOML ratings (including 0 and >10 from manual edits).
- Phase 3 adds saved Moodle import into the same `<CODE>.toml` layout.
- Phases 4–6 add safe refresh, public resources, and live semester import without changing the local storage contract.

## Source Coverage Audit

| Source | IDs / concern | Plan | Status |
|---|---|---|---|
| GOAL | Create folder, add personal material, persist ratings/completion | 01–04 | COVERED |
| REQ | DATA-01, CLI-01 | 01, 02, 04 | COVERED |
| REQ | DATA-03 | 02 | COVERED |
| REQ | PROG-01, PROG-02 | 03 | COVERED |
| CONTEXT | D-01–D-04 | 01 | COVERED |
| CONTEXT | D-05–D-07 | 02 | COVERED |
| CONTEXT | D-08–D-10 | 04 | COVERED |
| CONTEXT | D-11–D-14 | 01, 03, 04 | COVERED |
| RESEARCH | Broken TUI/build boundary; preserve user diff and Cargo.lock | 01 | COVERED |
| RESEARCH | Format-preserving edits, parse locations, safe persistence/conflict detection | 01, 03 | COVERED |
| RESEARCH | Safe paths, no-clobber, missing/untracked files, secrets exclusion | 01, 02 | COVERED |
| RESEARCH | Shared shell/one-shot dispatcher and process tests | 01–04 | COVERED |
| RESEARCH | Registry-package legitimacy audit | 01 | COVERED |

Deferred bulk adoption/TUI and later-phase import, refresh, subtasks and weighted-display items are excluded intentionally.
