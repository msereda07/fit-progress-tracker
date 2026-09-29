# Phase 1: Local subjects and study commands - Pattern Map

**Mapped:** 2026-09-29
**Files analyzed:** 12 candidate implementation/config/test paths (one conditional)
**Analogs found:** 9 structural/partial matches / 12; no working CLI, TOML storage, or test analog exists.

## Scope and preservation boundary

Phase 1 covers local semester/subject creation and listing, sections, manual notes and fileless tasks, explicit registration of untracked files, rating and completion, and a one-shot plus interactive CLI. Live/saved Moodle import, weighted display, subtasks, and bulk adoption of existing semesters are **not** Phase 1 work. The `<CODE>.toml` manifest is authoritative; refresh and shell commands must see external edits. The proposed exact command vocabulary, module layout, schema, and preference filename in RESEARCH.md are suggestions, not settled repository conventions.

`git status --short` at mapping time: modified `Cargo.toml`, `src/app.rs`, `src/main.rs`, `src/pages/config.rs`, `src/pages/folder_selection.rs`, `src/pages/mod.rs`; untracked `Cargo.lock` and `examples/`. `src/lib.rs` and `src/models/subject.rs` have no diff. The existing TUI work belongs to the user: preserve it; any removal/gating of its export or replacement of the main entry needs an explicitly reviewed narrow implementation plan. Research reports baseline `cargo test --no-run` fails in TUI pages and main references a nonexistent public `AppState`; this map did not rerun compilation. ROADMAP.md's `.meta` example is superseded by D-04; do not change that artifact in this mapping request.

## File Classification

Paths below are **candidate** plan targets, not a requirement to create every optional file. `src/storage/mod.rs` is the module root if the three suggested storage files are used; choose `src/storage.rs` instead only if it does not conflict with that layout.

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `src/main.rs` (modify, after diff review) | controller / binary entry | request-response, event-driven shell | `src/main.rs` | entry-point only; current implementation broken |
| `src/lib.rs` (modify) | config / module wiring | request-response | `src/lib.rs` | exact wiring, not CLI behavior |
| `src/cli.rs` or `src/cli/mod.rs` (new) | controller | request-response, event-driven shell | `src/main.rs`; `src/pages/mod.rs` | partial, TUI input is not CLI parsing |
| `src/storage/mod.rs` (new, if nested storage layout) | config / module wiring | request-response | `src/logic.rs` | exact wiring only |
| `src/storage/manifest.rs` (new) | service / storage adapter | file-I/O, CRUD | `src/logic/secrets.rs` | weak: stub interface, not real persistence |
| `src/storage/workspace.rs` (new) | service / storage adapter | file-I/O, CRUD | `src/pages/folder_selection.rs` | weak: broken exploratory directory scan |
| `src/storage/discovery.rs` (new) | utility / storage adapter | file-I/O, transform | `src/pages/folder_selection.rs` | weak: directory scan only |
| `Cargo.toml` (modify after reviewing user diff) | config | batch / build | `Cargo.toml` | exact dependency declaration |
| `Cargo.lock` (untracked; preserve, update only through reviewed dependency workflow) | config | batch / build | none | generated, not hand-copyable |
| `tests/local_cli.rs` (new) | test | request-response, file-I/O | none | no Rust tests |
| `tests/manifest_roundtrip.rs` (new) | test | file-I/O, CRUD | none | no Rust tests |
| `src/pages/mod.rs` (conditional narrow compile-isolation review, **not** a feature dependency) | config / TUI module wiring | event-driven | `src/pages/mod.rs` | same wiring, user-modified; do not copy TUI into CLI |

`src/models/subject.rs` is a **review-only** model sketch, not a recommended Phase 1 modification: its required `complexity: u8` is incompatible with optional/zero/>10 hand-edited TOML ratings. If a separately approved model change is planned, use `src/models/subject.rs:4-29` only for domain naming, not its storage or rating shape. `src/app.rs` and `src/pages/config.rs` are read-only integration context; don't refactor them to implement CLI.

## Pattern Assignments

### `src/main.rs` (binary controller, request-response / shell)

**Analog:** `src/main.rs:1-8` is the existing binary boundary, but it is exploratory TUI code, not a functional CLI template:

```rust
use fit_progress_tracker::AppState;
use ratatui::{crossterm::event::Event, Display};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let display = Display::default().await?;
    let mut state = AppState::new();
```

**Integration:** Cargo package `fit-progress-tracker` maps to Rust crate `fit_progress_tracker` (`Cargo.toml:1-4`). Keep a thin binary entry calling public library CLI code, but do **not** copy the TUI `Display` loop. Current `src/main.rs:24-34` references private/nonexistent page symbols and indexes `events[0]`; the code is not a reliable event/error pattern. Review its uncommitted diff before touching it. Phase 1 plans use native argv parsing; the `clap` sketch in research is an alternative, not an install task or a human approval gate.

### `src/lib.rs` (module wiring)

**Analog and import/export pattern:** `src/lib.rs:1-3`:

```rust
pub mod pages;
pub mod logic;
pub mod models;
```

Add `pub mod cli; pub mod storage;` only after deciding module filenames. Existing `pub mod pages;` compiles the broken TUI library even when the new CLI code is isolated; plan a narrow, reviewed solution for test compilation without deleting the user's page files. `src/logic.rs:1-3` supplies the child-module convention:

```rust
pub mod vutis;
pub mod llm;
pub mod secrets;
```

### `src/cli.rs` or `src/cli/mod.rs` (CLI controller, request-response and interactive shell)

**Partial analog:** `src/pages/mod.rs:13-30` separates actions from handling, but only for TUI events:

```rust
enum Action {
    FolderSelected(String),
    FolderUpdated(String),
    Cancel,
    NavigateToHome,
}

pub trait Page {
    fn draw(&mut self, f: &mut Frame, area: Rect);
    fn handle_input(&mut self, event: &Event) -> Option<Action>;
    fn update(&mut self, action: Action) -> Option<Action>;
}
```

**Use only the dispatch separation**: one-shot parsing and shell prompts should feed the same command handler. Do not copy `Page`, ratatui, `Event`, or `Action` visibility (the enum is private). `src/pages/config.rs:34-41` demonstrates a match on an action producing a next action, but it is only a TUI sketch. There is no CLI parsing, stdin prompt, semester preference, or reload-before-every-command analog. Implement those from CONTEXT.md D-08–D-12 and the research shell/CLI API sketches, with no password/auth in Phase 1.

### `src/storage/mod.rs` (optional module root)

**Analog:** `src/logic.rs:1-3` above. If using `src/storage/manifest.rs`, `workspace.rs`, and `discovery.rs`, declare those modules in the storage module root and export only the boundary needed by `cli`. No existing storage aggregator or transaction abstraction exists.

### `src/storage/manifest.rs` (manifest persistence, file-I/O / CRUD)

**Nearest interface only:** `src/logic/secrets.rs:2-9`:

```rust
use crate::models::Error;
use crate::models::OAuth2Credentials;
use crate::models::ApiKeyCredentials ;

pub trait Secrets<T>{
    fn read(&self) -> Result<T, Error>;
    fn write(&mut self, creds: T) -> Result<(), Error>;
}
```

**Do not copy its implementation:** `src/logic/secrets.rs:12-21` returns `Ok(self.clone())` and `Ok(())` instead of performing I/O; it manages credentials, which must never go into subject manifests. There is **no** TOML parse/edit/persist analog. Use the `toml_edit::DocumentMut` and `tempfile::NamedTempFile` *external API sketches* at `01-RESEARCH.md:209-229`, not invented local code: load fresh per command, validate missing vs fileless paths and nonnegative optional `i64` rating, edit only targeted fields, retain unknown keys/comments, report malformed TOML with filename and position, and avoid clobbering editor changes. CLI input 1–10 is a separate validation boundary from hand-edited 0 and >10.

### `src/storage/workspace.rs` (root, semester, subject paths and preference, file-I/O / CRUD)

**Weak analog:** `src/pages/folder_selection.rs:81-88`:

```rust
impl FolderSelectionPage {
    fn new() -> Self {
        let folders: Vec<String> = std::fs::read_dir(std::path::CURRENT_DIR_STRING).unwrap_or_default().map(|entry| entry.path().to_string_lossy().to_string()).collect();
        Self {
            folders,
            current_index: 0,
        }
    }
}
```

This is **not copyable** as written: it uses an invalid/nonportable path constant, assumes a different directory entry API, and hides read failures. Use only the idea of explicit directory enumeration. Implement validated `--root` (default cwd), nested `year/term/CODE-title/CODE.toml`, collision handling, and separate workspace-level last-semester preference per D-01–D-04/D-09. There is no existing preference persistence or safe path construction pattern.

### `src/storage/discovery.rs` (file discovery, file-I/O / transform)

**Weak analog:** the same `src/pages/folder_selection.rs:81-88` scan above. Compare actual subject files against manifest-linked paths without auto-registering files; distinguish no `path` from present path whose file is missing. Exclude the subject manifest and temporary files from untracked listing. Do **not** use the analogous `unwrap_or_default()` error swallowing; return contextual errors and validate relative paths/symlink containment (see `01-RESEARCH.md:198-205,319-331`). There is no working tracked-vs-untracked comparator in this repo.

### `Cargo.toml` and `Cargo.lock` (build config)

**Analog:** `Cargo.toml:1-10`:

```toml
[package]
name = "fit-progress-tracker"
version = "0.1.0"
edition = "2024"

[dependencies]
ratatui = "0.30.0"
crossterm = "0.3.0"
reqwest = "0.13.2"
tokio = "1.49.0"
```

`crossterm` is an **uncommitted user addition**. Do not overwrite/remove it or normalize unrelated deps. Revised Phase 1 research selects only `toml_edit` after official-source/version revalidation; `clap` and `tempfile` remain uninstalled alternatives (`01-RESEARCH.md:81-105`). `Cargo.lock` is untracked; preserve it and review any generated diff, never hand-copy its contents.

### `tests/local_cli.rs` (process integration test)

**Analog:** none: `tests/**/*.rs` has no matches and no in-tree `#[test]` fixture exists. Follow research's Cargo integration-test proposal (`01-RESEARCH.md:283-315`) rather than copying the TUI. Exercise process restart, `--root`/default cwd, year/term paths, CLI flags and interactive stdin, persisted semester switch, external edits between shell commands, missing linked files versus fileless tasks, explicit registration, and no-clobber behavior. Research proposes `std::process::Command` and `env!("CARGO_BIN_EXE_fit-progress-tracker")`; `tempfile` requires the same human dependency review.

### `tests/manifest_roundtrip.rs` (file-I/O / CRUD integration test)

**Analog:** none. Follow `01-RESEARCH.md:298-304`: hand-write TOML fixtures with comments, unknown fields and ordering; test 0/11 accepted from disk, negative rejected, 0/11 rejected as CLI input, absent/unrated distinction, field-adjacent inline comment preservation, malformed TOML path/location and unchanged original bytes, and failed/colliding writes. Do not use the `src/models/subject.rs:23-29` `u8` rating to build fixtures; it would mask the required hand-editable states.

### `src/pages/mod.rs` (conditional integration-only review)

**Analog:** itself, `src/pages/mod.rs:1-5` module declarations and `src/lib.rs:1` export. The user added `Action` variants at `src/pages/mod.rs:13-18`. If the planner chooses to gate the legacy TUI to unblock `cargo test`, trace whether `src/main.rs` or other modules still import `pages` first. **Do not** delete/edit `src/pages/*` as part of feature work without explicit reconciliation of the existing user diff. `src/app.rs:1-20` is also user-modified and currently disconnected from any working CLI; it is not a CLI service analog.

## Shared Patterns / Integration Rules

### Library-versus-binary imports

**Source:** `src/lib.rs:1-3`, `src/logic.rs:1-3`, `src/main.rs:1-2`. Library modules use `crate::...` (`src/logic/secrets.rs:2-4`); the binary imports the package crate as `fit_progress_tracker::...`. New CLI/storage code belongs behind explicit library exports, not an implicit binary-local `pages` path.

### Error handling and validation

**Existing examples are placeholders, not standards:** `src/logic/vutis/moodle.rs:16-34` declares `Result<(), String>` but ignores returned `Result` from `parse_sems`/`extend_folders`; `src/logic/secrets.rs:6-9` declares a read/write contract but does not persist. No reliable error formatting, transaction, schema validation, logging, auth guard, or central error wrapper exists to copy. Plan explicit contextual file/parse errors and propagate `Result`; don't use `unwrap_or_default()` from `src/pages/folder_selection.rs:83` for failing filesystem reads. There is no Phase 1 authentication requirement; keep secrets out of manifests (`AGENTS.md:12-15`).

### Domain sketch versus authoritative data

**Source:** `src/models/subject.rs:15-29,54-67`:

```rust
pub enum Entry {
    Folder(Folder),
    Material(Material),
}
pub struct Material {
    name: String,
    material_type: MaterialType,
    complexity: u8,
    expected_date: String,
    completed: bool,
}
// impl Material, lines 65-67:
// fn toggle_completed(&mut self) { self.completed = !self.completed; }
```

Completion toggle is a useful **concept**, not a persisted command implementation. The fields are private, there is no optional rating, ID, attachment path, sections manifest, or TOML round-trip. Prefer an isolated validated projection with stable item identity; preserve future import extensibility without broad model/TUI rewrites.

## No Analog Found

| File / Capability | Role | Data Flow | Reason |
|---|---|---|---|
| `src/storage/manifest.rs` implementation | service | file-I/O, CRUD | Only placeholder secrets read/write; no TOML editing, safe persist, conflict check, or diagnostics. |
| `src/storage/workspace.rs` preference and safe paths | service | file-I/O, CRUD | Only broken UI directory enumeration; no path validation or preference store. |
| `src/storage/discovery.rs` tracked/untracked comparator | utility | file-I/O, transform | No manifest-aware listing exists. |
| `src/cli.rs` parser, shell, prompts | controller | request-response, event-driven | Current UI handles keyboard events, not argv or stdin. |
| `tests/local_cli.rs`, `tests/manifest_roundtrip.rs` | test | request-response / file-I/O | No Rust test files or fixtures present. |
| `Cargo.lock` generation | config | batch | Generated lockfile; not a code pattern. |

Use RESEARCH.md's cited API sketches for these gaps, subject to its explicitly stated package checks. Match quality in the classification table means **structural proximity**, not that the snippets compile or implement the desired contract.

## Metadata

**Analog search scope:** `src/**/*.rs`, `tests/**/*.rs`, `Cargo.toml`, current `git status`, staged/unstaged diffs for relevant Rust/config files; project context from CONTEXT.md, RESEARCH.md, AGENTS.md.
**Rust sources inventoried:** 20; **read for extraction/context:** 12 Rust sources plus `Cargo.toml`; zero existing test files.
**Pattern extraction date:** 2026-09-29.
**Out-of-scope edits:** none; this artifact alone was written.
