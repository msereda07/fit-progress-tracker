# Phase 1: Local subjects and study commands - Research

**Researched:** 2026-09-29
**Domain:** Rust 2024 local-first CLI, editable TOML and filesystem persistence
**Confidence:** MEDIUM — primary API documentation and official registry provenance checked; slopcheck unavailable; existing workspace does not compile before narrow TUI isolation.

<user_constraints>
## User Constraints (from CONTEXT.md)

### Implementation Decisions

#### Folder location and names
- **D-01:** An optional `--root` chooses the workspace directory; default to the current working directory.
- **D-02:** Semester folders use a nested academic-year and term form, e.g. `2026-2027/winter/` (and a corresponding summer term).
- **D-03:** Subject folders combine the code and human-readable title, e.g. `IZP-Introduction-to-Programming/`; the manifest inside is named `<CODE>.toml`, e.g. `IZP.toml`.
- **D-04:** `<CODE>.toml` replaces the earlier `<CODE>.meta` name **project-wide**, including later saved/live/public imports. PROJECT.md, REQUIREMENTS.md, ROADMAP.md and research now agree on the nested `<CODE>.toml` path.

#### Manual items
- **D-05:** When adding a manual item, let the student choose its type at the time of addition. Support notes and fileless tasks in the Phase 1 CLI; the exact menu labels and support for links are the agent's discretion.
- **D-06:** Hand-created files in a subject folder are discovered when listing; show them separately as untracked, and let the student explicitly register selected files in the subject manifest. Do not register everything automatically.
- **D-07:** A manually created task may have no file at all. A manifest entry referencing a missing file remains visible, with its missing-file state indicated.

#### CLI command behavior
- **D-08:** At interactive startup, choose a semester; identify subjects by their code within that selected semester. Allow changing the active semester during the same run.
- **D-09:** Remember the last selected semester for the next invocation. This preference is workspace-level state, separate from subject manifests.
- **D-10:** Offer both a command-driven interactive shell and scriptable one-shot commands. Interactive `add`, `rate`, and `done` prompt for missing arguments; one-shot usage can supply all arguments as flags.

#### Hand-editable metadata
- **D-11:** Reload the authoritative TOML before **every** command, including commands in the interactive shell, so external edits are seen immediately. This latest answer supersedes the earlier tentative startup/manual-reload choice.
- **D-12:** On malformed TOML, report the file and parse location, stop the affected command, and leave the file unchanged. Keep records that reference missing files; label them missing without deleting progress.
- **D-13:** CLI writes preserve hand-added TOML comments and ordering where possible rather than replacing the entire file with normalized output.
- **D-14:** CLI rating input accepts integers 1–10. Hand-edited TOML can contain weights above 10; use their full values in later weighted progress. Zero is a valid hand-edited rated weight that contributes zero; negative values are invalid. An absent rating remains unrated.

### the agent's Discretion
- Exact command names, flags, prompt wording, type-menu labels, slug normalization, and location of workspace-level last-semester preference, provided the behavior above holds.
- How to represent a fileless task versus a missing linked file in the manifest and CLI, while preserving the distinction.

### Deferred Ideas (OUT OF SCOPE)
- First-class local import/adoption of existing whole semesters or subject folders: user requested it; determine phase placement in the roadmap before planning it as a capability. Phase 1's discovery of untracked files inside an already-known subject does not itself implement bulk adoption.
- Future TUI presentation of missing-file status: Phase 1 is CLI-first.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| DATA-01 | Student can keep each imported subject in a chosen semester folder with one human-editable TOML `<CODE>.toml` manifest beside the course files. | Directory layout, format-preserving document and atomic persistence below; import itself is later. |
| DATA-03 | Student can add local Markdown notes and manually created study items to a subject without an external source. | Manual note/task schema; explicit register and untracked scan. |
| PROG-01 | Student can assign or change a 1–10 complexity rating on any study item or subtask. | Phase 1 item rating only; subtask creation is Phase 2; schema leaves room for future subtasks. |
| PROG-02 | Student can toggle done/not-done on items or subtasks through CLI. | Phase 1 item completion toggle; subtask support follows Phase 2. |
| CLI-01 | Student can use CLI commands to create and list local semesters, subjects, sections and items, add manual content, rate items, and mark them done. | One-shot and interactive dispatcher; implement explicit local sections, without import. |
</phase_requirements>

## Summary

Use a *format-preserving document as the writable source of truth*, not deserialize/serialize replacement. `toml_edit` documents preserving comments, whitespace and relative order, but explicitly excludes dotted-key order and missing trailing newline. Its `DocumentMut` supports in-place mutations, and `TomlError` reports a location. [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/struct.TomlError.html]

Keep CLI, persistence and filesystem discovery in a new isolated path rather than replacing the exploratory TUI wholesale. Baseline `cargo test --no-run` **fails** in existing `src/pages/folder_selection.rs` and `src/pages/config.rs`, before binary compilation; `src/main.rs`, `src/app.rs`, `src/pages/*` and `Cargo.toml` contain uncommitted user changes. The resolved narrow build boundary requires precise baseline diff review and preservation of user edits, not a wholesale rewrite or an additional approval gate. [VERIFIED: local `git diff` and `cargo test --no-run`, 2026-09-29; 01-01 plan]

**Phase 1 selection:** Use `toml_edit` [VERIFIED: official crates.io/docs.rs identity and `cargo info` version/source] for surgical TOML updates, stdlib exclusive create/same-directory checked replacement and native argv parsing; reuse the same dispatcher inside a plain stdin shell. `tempfile` and `clap` remain researched alternatives, not Phase 1 installs. Recheck the selected release against official sources immediately before installation; escalate actual identity/version concerns, not slopcheck unavailability alone. [CITED: https://crates.io/crates/toml_edit] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/]

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| One-shot flags and interactive prompts | CLI/client | — | Input is parsed at process boundary. [ASSUMED] |
| Domain validation, item identity, completion | Application/domain | — | Same rules for both entry modes. [ASSUMED] |
| TOML read/update and preferences | Local storage adapter | Filesystem | Manifest is authoritative; preference is workspace-only. [VERIFIED: CONTEXT.md D-09–D-14] |
| Untracked file discovery and existence status | Local filesystem adapter | Application/domain | Compare actual files with manifest paths without changing manifest. [VERIFIED: CONTEXT.md D-06–D-07] |

## Project Constraints (from AGENTS.md)

- Human-editable authoritative per-subject `<CODE>.toml` and portable on-disk organization; never replace user notes or manual state. [VERIFIED: AGENTS.md lines 4–15]
- Saved HTML **and** live Moodle imports must both work in v1, but belong to later phases. [VERIFIED: AGENTS.md lines 12–15; ROADMAP.md]
- Do not put passwords in subject manifests; preserve progress/local edits on refresh. [VERIFIED: AGENTS.md lines 14–15]
- Reuse existing `reqwest`/`tokio` for future HTTP; no TUI dependency needed for first CLI release; defer Moodle API and HTML parser choices. [VERIFIED: AGENTS.md lines 18–28]
- Before repository edits normally enter a GSD workflow; user explicitly authorized only this research artifact, no other edits and no commit. [VERIFIED: AGENTS.md lines 49–59; user request]
- No project skills at `.claude/skills/` or `.agents/skills/` found in this workspace. [VERIFIED: project skills glob, 2026-09-29]

## Standard Stack

| Component | Version verified 2026-09-29 | Purpose | Evidence / status |
|-----------|------------------------------|---------|-------------------|
| Rust stable / Cargo | 1.96.0 installed; edition 2024 requires Rust 1.85+ | Runtime/compiler and built-in `cargo test` harness | [VERIFIED: local `rustc --version`, `cargo --version`, `Cargo.toml`] [CITED: https://doc.rust-lang.org/edition-guide/rust-2024/index.html] |
| `toml_edit` [VERIFIED: registry provenance] | 0.25.15+spec-1.1.0; published 2026-09-11; MSRV 1.85 | Parse/update formatting-aware subject manifest | [CITED: https://crates.io/crates/toml_edit] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] [VERIFIED: `cargo info toml_edit`; reconfirm exact version before install] |
| `tempfile` [ASSUMED] | 3.27.0; published 2026-09-17; MSRV 1.63 | Temporary files in destination directory, persist | [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html] [VERIFIED: `cargo info tempfile`] |
| `clap` [ASSUMED] with `derive` | 4.6.7; published 2026-09-14; MSRV 1.85 | Typed one-shot commands/help; fallible parse for shell | [CITED: https://docs.rs/clap/4.6.7/clap/trait.Parser.html] [VERIFIED: `cargo info clap`] |
| `std::io`, `std::fs`, `std::path` | Rust 1.96 stdlib | Prompting, basic shell, file enumeration, paths | [CITED: https://doc.rust-lang.org/std/io/index.html] [CITED: https://doc.rust-lang.org/std/fs/index.html] |

**Phase 1 install:** After official provenance/version revalidation, add only `toml_edit` 0.25.15+spec-1.1.0 to Cargo.toml, retaining the user's existing dependencies and untracked Cargo.lock. Do not add `tempfile` or `clap`; use stdlib for their Phase 1 responsibilities. [CITED: https://crates.io/crates/toml_edit] [VERIFIED: Phase 1 plan selection]

**CLI selection:** Native argv parsing with one shared dispatcher avoids an additional Phase 1 dependency; implement flag/help/subcommand validation and exercise both entry modes. For line-oriented shell, use `read_line` and a documented/tested tokenizer or command-specific prompt sequence; do not claim quoting support unless implemented and tested. `clap` remains an alternative, not an install task. [CITED: https://docs.rs/clap/4.6.7/clap/trait.Parser.html] [VERIFIED: Phase 1 plans]

## Package Legitimacy Audit

`pip` and `python3 -m pip` are absent; `slopcheck` is absent and did not run. This is **not** evidence of a suspicious package. For the sole Phase 1 install, `toml_edit`, official crates.io/docs.rs and `cargo info` establish the crate identity, toml-rs source and selected version; revalidate before installation and stop/escalate on an actual identity/source/version discrepancy. `tempfile` and `clap` are not planned installs. [CITED: https://crates.io/crates/toml_edit] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] [VERIFIED: local `cargo info` reported in original research]

| Crate | Registry / release | Age / downloads | Source repo | slopcheck | Disposition |
|-------|--------------------|-----------------|-------------|-----------|-------------|
| `toml_edit` [VERIFIED: registry provenance] | crates.io / 0.25.15+spec-1.1.0 (2026-09-11) | age/downloads not independently audited | github.com/toml-rs/toml; docs.rs lists toml-rs maintainers | unavailable | automated official-source/version recheck before sole Phase 1 install; escalate actual concerns |
| `tempfile` [ASSUMED] | crates.io / 3.27.0 (2026-09-17) | age/downloads not independently audited | github.com/Stebalien/tempfile | unavailable | not installed in Phase 1 |
| `clap` [ASSUMED] | crates.io / 4.6.7 (2026-09-14) | age/downloads not independently audited | github.com/clap-rs/clap | unavailable | not installed in Phase 1 |

**Packages removed [SLOP]:** none detected (tool unavailable, NOT a clean result). **Packages flagged [SUS]:** none detected (tool unavailable). [VERIFIED: local shell probe]

## Architecture Patterns

### System Architecture Diagram

```text
argv --root + subcommand ──┐
                            ├─> CLI parse + command resolution ──> shared dispatch
stdin shell line + prompts ─┘                                  │
                                                               ├─> list? ──> load latest TOML + scan files ──> print tracked / missing / untracked
                                                               └─> mutation? ──> load latest TOML ──> validate ──> update selected key/table
                                                                                         │
                                                                                         └─> compare original snapshot ──> write temp in same dir ──> persist ──> CLI response
storage boundary: <root>/<year>/<term>/<CODE>-<title>/<CODE>.toml + study files
workspace boundary: <root>/.fit-progress-tracker.toml (last semester only)
```

The preference filename and compare-before-persist convention are recommendations, not locked user choices. [ASSUMED]

### Component responsibilities and exact integration paths

| Path | Responsibility / planner action |
|------|----------------------------------|
| `src/main.rs` | Inspect/preserve current diff, replace only broken entry body with thin CLI call in Wave 0; do not edit TUI source files. [VERIFIED: local diff; resolved Open Question 1] |
| `src/lib.rs` | Add `pub mod cli;` in Wave 0 and `pub mod storage;` with storage implementation; remove only `pub mod pages;` to isolate broken TUI compilation, retaining logic/models and all page source. [VERIFIED: local read and compile; resolved Open Question 1] |
| `src/cli.rs` or `src/cli/mod.rs` (new) | Typed parser, one-shot/shell coordinator, prompt missing interactive arguments, share dispatch. [ASSUMED] |
| `src/storage.rs` or `src/storage/manifest.rs` (new) | Load `DocumentMut`, validate, mutate only selected entries, persist; report filename and parser span. [ASSUMED] |
| `src/storage/workspace.rs` (new) | Resolve `--root`, semester/subject paths, workspace preference; validate code/term/path components. [ASSUMED] |
| `src/storage/discovery.rs` (new) | Compare manifest relative paths with actual files, excluding manifest and workspace preference; do not mutate on list. [ASSUMED] |
| `src/models/subject.rs` | Existing private `Subject`/`Material` is only sketch (`complexity: u8`); prefer isolated validated storage projection rather than broad refactor now. [VERIFIED: local read] |
| `src/pages/`, `src/app.rs` | User-edited unfinished TUI: keep files and edits untouched; isolate compilation at lib.rs export after inspecting baseline diff. [VERIFIED: local diff and compile; 01-01 plan] |
| `Cargo.toml`, `Cargo.lock` | Cargo.toml has user addition of `crossterm`; Cargo.lock is untracked; review before touching either. [VERIFIED: git status/diff] |
| `.planning/ROADMAP.md:24` | Example corrected during Phase 1 planning revision to `2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml` per D-03/D-04; no execution edit. [VERIFIED: planning revision] |

### Manifest convention (proposed, not yet user-approved)

```toml
code = "IZP"
title = "Introduction to Programming"

[[sections]]
id = "intro"
title = "Introduction"

[[items]]
id = "manual-001"
section = "intro"
kind = "task"
title = "Read chapter 1"
done = false
# rating absent = unrated; path absent = intentionally fileless

[[items]]
id = "manual-002"
section = "intro"
kind = "note"
title = "Lecture notes"
path = "lecture-notes.md"
rating = 0 # hand edit accepted, CLI input still 1..=10
done = false
```

`path` omitted ≠ path present but missing on disk; preserve unknown keys/tables; use a stable item ID independent of label/path. Avoid treating every directory as a section or every Markdown file as auto-registered. Validate `rating` as nonnegative `i64` in TOML; CLI parser separately enforces 1..=10. Capacity beyond TOML's signed integer range is not guaranteed. [VERIFIED: CONTEXT.md D-05–D-14] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/enum.Item.html] [ASSUMED]

### Read–modify–write transaction

Read manifest **fresh on every command**; for mutations retain its original bytes, validate before creating/modifying files, alter only the targeted `DocumentMut` entry, and serialize once. Just before publish, read destination again and refuse writes if changed; report conflict and invite retry. A compare alone is NOT an interprocess lock: a writer racing between compare and replace remains possible, so never claim a multiprocess guarantee. Phase 1 plans use stdlib same-directory random temporary file opened with `create_new`, `write_all`, `sync_all`, no-clobber publishing for new files and checked replacement for existing manifests; do not use plain `fs::write` to truncate a destination. Consider syncing the containing directory where durability across sudden power loss is required. The researched `tempfile::persist`/`persist_noclobber` APIs below are alternatives, not Phase 1 dependencies; neither by itself guarantees both durability and conflict freedom. [VERIFIED: CONTEXT.md D-11–D-13; 01-01 plan] [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html]

### Shell state

Only active semester + root live in shell memory; selecting another semester persists the preference at workspace level. Startup chooses a semester (preselect saved value if valid); one-shot commands require explicit semester or documented use of saved preference. Process each line through shared dispatch, reload manifest per command, prompt only in interactive mode, print normal help/errors rather than terminating the entire shell. [VERIFIED: CONTEXT.md D-08–D-11] [ASSUMED]

## Don't Hand-Roll

| Problem | Don't build | Use instead | Why |
|---------|-------------|-------------|-----|
| Comment/order-aware TOML parse/edit | Regex substitution or reserialize `HashMap` | `toml_edit` [VERIFIED: registry provenance] `DocumentMut` | Documented formatting preservation and parse diagnostics. [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] |
| Temporary filename and safe replace | Predictable `.tmp` with truncate/copy | Phase 1 stdlib same-directory exclusive temp and checked replacement; `tempfile` is an uninstalled researched alternative | Never truncate a destination; report changed snapshots rather than silently overwrite. [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html] |
| One-shot subcommand parsing and `--help` | Independent parser per command | Phase 1 native argv plus shared dispatcher; `clap` is an uninstalled researched alternative | One-shot/shell use identical validation, with tested flags and help. [CITED: https://docs.rs/clap/4.6.7/clap/trait.Parser.html] |

## Runtime State Inventory

This phase replaces the proposed `.meta` name project-wide; checks concern the *repository*, not an unspecified student's actual workspace. [VERIFIED: CONTEXT.md D-04]

| Category | Items Found | Action Required |
|----------|-------------|-----------------|
| Stored data | No repository `*.meta` or subject `*.toml` found by glob (Cargo.toml only). External student workspaces not inspected. | No in-repo migration; do **not** assume external manifests absent. If external `.meta` exists, confirm scope with user before designing migration; never overwrite. [VERIFIED: local glob] |
| Live service config | None in scope: only local CLI; no repo-connected running service config found in reviewed files. External machines/services unverified. | No service migration planned; do not claim remote inventory completed. [VERIFIED: `src/logic.rs`, project scope] |
| OS-registered state | No OS registration evidenced in repo; OS scheduled jobs not queried. | None for Phase 1; confirm if user runs an installed binary externally. [ASSUMED] |
| Secrets/env vars | No `.meta` runtime secret references found in searched Rust/planning/TOML files; `src/logic/secrets.rs` exists but is not a subject-manifest migration. Untracked external `.env` unverified. | No subject secret migration; never write credentials to manifests. [VERIFIED: local content search; AGENTS.md] |
| Build artifacts / installed packages | `target/` exists due to `cargo test --no-run`; untracked `Cargo.lock`; no installed prior CLI verified. | Cargo will rebuild changed code; preserve `Cargo.lock`; no rename of installed package required on present evidence. [VERIFIED: local cargo output and git status] |

## Common Pitfalls

1. **Accidental overwrite of human-edited manifest:** deserialization drops comments/unknown keys; stale shell state loses edits. Avoid by rereading `DocumentMut` each command, updating the single field and checking a byte snapshot before persist; test external edits between commands and between read/commit. [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] [VERIFIED: CONTEXT.md D-11–D-13] [ASSUMED]
2. **Atomic rename mistaken for durability or conflict safety:** `persist` replaces regardless of editor changes and does not sync; `persist_noclobber` has cross-platform atomicity caveat. Avoid separate `fs::write` to destination; test collision/failed writes and document remaining race. [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html]
3. **Comment survival overpromised:** `toml_edit` expressly does not preserve dotted-key order or lack of final newline; replacing an entire `Item` can change decorations. Prefer field-level edits and a fixture with inline comment on the *modified* rating/done value. [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/]
4. **Collision with user's files:** Slugs, subject-code matches, generated notes, and manifest names can collide. Detect existing path and fail or require explicit registration; never truncate user content. `persist_noclobber` is for new files. [VERIFIED: CONTEXT.md D-03, D-06, D-13] [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html]
5. **Conflating fileless and missing:** `path` omitted means no attachment; `path` present and not found means warning, not deletion. Exclude manifest, temp files and preference from untracked listing; reject absolute/parent-escape paths and symlinks resolving outside subject. [VERIFIED: CONTEXT.md D-06–D-07] [ASSUMED]
6. **CLI rating bound applied to hand edits:** `u8`/`1..=10` at manifest parse breaks `0` and `>10`. Validate nonnegative TOML `i64` independently of CLI range and distinguish absent from zero. [VERIFIED: CONTEXT.md D-14; `src/models/subject.rs`]
7. **Build assumed green:** baseline has 45 compile errors in the user-edited TUI library, before changes; `src/main.rs` itself also references a nonexistent public `AppState`. Plan an explicit reviewed isolation/build step before meaningful tests. [VERIFIED: local `cargo test --no-run`, git diff]
8. **Old roadmap name (resolved):** ROADMAP.md:24 now uses the D-03/D-04 `2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml` example; no execution-time roadmap edit. [VERIFIED: planning revision]

## Code Examples

These are focused API sketches from official documentation, **not compiled in this repository**. The `tempfile` and `clap` sketches illustrate researched alternatives, not Phase 1 installs. [ASSUMED]

```rust
// Source: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/
use toml_edit::{DocumentMut, value};
let original = "title = 'Keep my style' # student\n";
let mut doc: DocumentMut = original.parse()?;
doc["done"] = value(true);
let edited = doc.to_string(); // still check actual existing-field comments in tests
```

```rust
// Source: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html
use std::io::Write;
let mut temp = tempfile::NamedTempFile::new_in(destination.parent().unwrap())?;
temp.write_all(edited.as_bytes())?;
temp.as_file_mut().sync_all()?;
temp.persist(destination)?; // for existing target ONLY, overwrites; no automatic directory sync
```

```rust
// Source: https://docs.rs/clap/4.6.7/clap/trait.Parser.html
use clap::{Parser, Subcommand};
#[derive(Parser)]
struct Cli {
    #[arg(long)] root: Option<std::path::PathBuf>,
    #[command(subcommand)] command: Option<Command>, // None enters shell
}
#[derive(Subcommand)]
enum Command { List { #[arg(long)] semester: Option<String> } }
// One-shot: Cli::parse(); shell: Cli::try_parse_from(["fit-progress-tracker", "list", "--semester", "2026-2027/winter"])?;
```

## State of the Art

| Old approach | Current recommendation | When checked | Impact |
|--------------|------------------------|--------------|--------|
| Replace whole TOML with serialization | Mutate `DocumentMut` field/table only | docs.rs 0.25.15 checked 2026-09-29 | Preserve most student formatting. [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] |
| Incomplete TUI for primary entry | Minimal CLI plus text shell | Project decision 2026-09-29 | Do not rely on broken ratatui experiment. [VERIFIED: CONTEXT.md; local compile] |
| `<CODE>.meta` | `<CODE>.toml` | Context D-04 2026-09-29 | No new `.meta` files; ROADMAP.md example reconciled during planning. [VERIFIED: CONTEXT.md D-04] |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | The selected `toml_edit` release still matches official crates.io/docs.rs and cargo info when installed; other researched crates are not Phase 1 dependencies. | Standard Stack / Audit | Stop installation and escalate a concrete discrepancy. |
| A2 | Workspace preference filename `.fit-progress-tracker.toml` is suitable; shell starts using saved semester if valid. | Architecture | User preference differs; adjust before locking interface. |
| A3 | `[[items]]`/`[[sections]]`, `path` omission and manual ID syntax are acceptable portable schema. | Architecture | Future importer compatibility or user expectations differ. |
| A4 | Best-effort compare-before-commit plus atomic replacement meets single-user conflict expectations without multiprocess locks. | Architecture | Concurrent editor/writer can race; require explicit locking protocol. |
| A5 | No OS jobs or external workspaces with legacy manifests require migration. | Runtime State Inventory | Data migration must be scoped separately; do not delete old data. |
| A6 | `clap`-derive parsing plus a simple stdin shell is the minimal interaction contract; shell quoting syntax still to be specified. | Stack / shell | Shell inputs with spaces fail without tokenizer or prompts. |
| A7 | The `cargo add` feature syntax given works for this exact Cargo version; TOML dependency stanza is supported by docs. | Stack | Use manual dependency edit after reviewing diff. |

## Open Questions — Resolution

1. **RESOLVED — Narrow TUI isolation:** Capture status/diff and preserve all uncommitted TUI files and Cargo.lock. Remove only `pub mod pages;` from `src/lib.rs` and replace only the broken `src/main.rs` entry body with a callable CLI entry; keep `src/app.rs` and `src/pages/*` untouched. Compile the isolated binary and process-test harness before demanding behavior RED. [VERIFIED: local compile/diff; 01-01 Task 1]
2. **RESOLVED — External `.meta` migration:** No in-repo legacy subject manifests were found. External student workspaces were not inventoried; defer migration unless real external data is found, at which point confirm scope with the user before any conversion. Never overwrite or erase an existing `.meta` file. D-04 governs all newly created manifests. [VERIFIED: local glob; CONTEXT.md D-04]
3. **RESOLVED — Writer conflict boundary:** Phase 1 uses fresh reads and compare-before-commit with same-directory checked replacement and errors when bytes change; no silent overwrite of observed changes. A multiprocess writer lock is deferred, and compare/replace is explicitly not an interprocess atomic guarantee; document that race. [VERIFIED: CONTEXT.md D-11–D-13; 01-01/01-03 plans]
4. **RESOLVED — PROG-01/02 subtasks:** Phase 1 implements rating/toggle for items, with schema preserving unknown/future subtask tables; subtask creation and subtask-specific clauses belong to Phase 2 (DATA-04). Do not claim Phase 1 tests cover subtask behavior. [VERIFIED: REQUIREMENTS.md; ROADMAP.md; 01-03 plan]

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|-------------|-----------|---------|----------|
| Rust / Cargo | compile/test | ✓ | 1.96.0 | — [VERIFIED: local command] |
| crates.io access | dependency installation | ✓ for `cargo search/info` | registry current to 2026-09-29 | offline cached copies may not include all crates [VERIFIED: local cargo commands] |
| `ctx7` CLI | optional primary-doc lookup | ✗ | — | official docs.rs pages fetched [VERIFIED: local probe] |
| `slopcheck`/pip | optional package scanner | ✗ | — | official crates.io/docs.rs/cargo info provenance recheck for selected toml_edit; escalate actual concerns [VERIFIED: local probe] |
| Test harness | `cargo test` | ✓ but build blocked | Cargo 1.96 | isolate broken user TUI before phase tests [VERIFIED: cargo test --no-run] |

**Unavailable scanner:** slopcheck; official-source identity/version checks guard the selected dependency, without a human gate solely for missing tooling. **Baseline build blocker:** existing TUI compile errors require the narrow isolation above, not a wholesale rewrite. [VERIFIED: local commands; planning revision]

## Validation Architecture

### Test Framework

| Property | Value |
|----------|-------|
| Framework | Rust built-in `#[test]`/Cargo 1.96.0, integration process tests using `std::process::Command` and `env!("CARGO_BIN_EXE_fit-progress-tracker")`; stdlib temp_dir with collision-safe unique directory and RAII cleanup. [CITED: https://doc.rust-lang.org/cargo/guide/tests.html] [VERIFIED: 01-01 plan] |
| Config file | `Cargo.toml` (no dedicated test config) [VERIFIED: local glob/read] |
| Quick run | `cargo test --lib manifest -- --nocapture` (after compile isolation and unit tests exist) [ASSUMED] |
| Full suite | `cargo test --all-targets` (currently fails before running tests) [VERIFIED: local `cargo test --no-run`] |

### Phase Requirements → Test Map

| Req | Concrete behavior | Test type / suggested exact file | Automated command | Exists? |
|-----|-------------------|----------------------------------|-------------------|---------|
| DATA-01 | `--root` and default cwd, nested `2026-2027/winter`, code-title folder + `IZP.toml`; existing directory/manifest not overwritten | integration `tests/local_cli.rs::create_subject_keeps_existing_manifest` | `cargo test --test local_cli create_subject_keeps_existing_manifest` | ❌ Wave 0 |
| DATA-03 | note file creation doesn't overwrite existing bytes; task without `path`; disk file listed untracked, explicit register makes it tracked | integration `tests/local_cli.rs::manual_note_task_and_register_are_explicit` | `cargo test --test local_cli manual_note_task_and_register_are_explicit` | ❌ Wave 0 |
| PROG-01 | CLI 0/11 rejected; hand-edited zero/11 accepted; negative rejected; absent is unrated; comments/order untouched after rating | integration `tests/manifest_roundtrip.rs::rating_validation_and_comment_preservation` | `cargo test --test manifest_roundtrip rating_validation_and_comment_preservation` | ❌ Wave 0 |
| PROG-02 | done → not done across process restart; external TOML edits between shell lines visible; failed parse leaves byte-identical file | integration `tests/local_cli.rs::toggle_done_sees_external_edits_and_parse_failure` | `cargo test --test local_cli toggle_done_sees_external_edits_and_parse_failure` | ❌ Wave 0 |
| CLI-01 | help lists commands; shell selection/change semester and persisted preference; create/list local sections/items, missing linked file labeled and fileless task not labeled missing | integration `tests/local_cli.rs::shell_semester_switch_and_listing` | `cargo test --test local_cli shell_semester_switch_and_listing` | ❌ Wave 0 |

**Add focused edge tests:** same-directory temp persist failed/collision (`tests/manifest_roundtrip.rs::write_failure_keeps_original`), duplicate IDs/codes, `../` / absolute path and symlink escape (`tests/local_cli.rs::rejects_escaping_path`), and existing comment directly adjacent to the mutated field (`tests/manifest_roundtrip.rs::edit_preserves_nearby_inline_comment`). Test malformed TOML reports path and location, unchanged bytes; include missing file retaining rating/done and concurrent-edit conflict simulation. [VERIFIED: CONTEXT.md D-06–D-14] [CITED: https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/] [ASSUMED]

### Sampling Rate
- Per task: targeted `cargo test --test local_cli <name>` or `cargo test --test manifest_roundtrip <name>` after Wave 0 and compilation unblock. [ASSUMED]
- Per wave: `cargo test --all-targets` and `cargo fmt --check`; on a clean new branch also check `git diff -- src/main.rs src/app.rs src/pages Cargo.toml` to guard existing work. [VERIFIED: local user diff] [ASSUMED]
- Phase gate: full suite green and human walkthrough of shell prompts/one-shot help; no claim of current green baseline. [ASSUMED]

### Wave 0 Gaps
- [ ] **Apply the resolved narrow compile isolation** for already broken `src/pages/*` before tests can run; record existing user diff and compile binary/harness before named behavior RED. [VERIFIED: local cargo output; 01-01 plan]
- [ ] `tests/local_cli.rs` — process-level flows, temp workspace, restart and stdin shell.
- [ ] `tests/manifest_roundtrip.rs` — hand-edited TOML and atomic/error behavior.
- [ ] `src/cli.rs` or `src/cli/mod.rs` and `src/storage/manifest.rs` unit tests for validations; no existing tests found. [VERIFIED: local test glob]

## Security Domain

OWASP ASVS is a **web application** verification standard; this local-only CLI is not a web app. Map categories analogically, not as a certification claim. [CITED: https://owasp.org/www-project-application-security-verification-standard/]

| ASVS area (analogy) | Applies? | Phase control |
|---------------------|----------|---------------|
| Authentication / sessions | No local login in Phase 1 | Never add credentials to manifests; auth deferred. [VERIFIED: AGENTS.md; ROADMAP.md] |
| Access control | Local filesystem permissions | Respect OS file permissions; do not silently rewrite other workspaces. [ASSUMED] |
| Input validation | Yes | Validate semester/year/term/code, item ID and relative paths; reject traversal, absolute paths, negative weights, malformed TOML. [VERIFIED: CONTEXT.md D-12–D-14] [ASSUMED] |
| Cryptography | No new cryptography in Phase 1 | Do not implement crypto; avoid storing passwords. [VERIFIED: AGENTS.md] |

| Threat pattern | STRIDE | Mitigation |
|----------------|--------|------------|
| `../` or symlink escape outside subject/root | Tampering | Reject untrusted path components; canonicalize existing parents and verify containment before reading/writing; refuse symlink targets. [ASSUMED] |
| Overwrite note or manifest using generated slug or existing path | Tampering | New-file no-clobber; reject collisions; preserve data and report conflict. [CITED: https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html] |
| Password accidentally committed in shared manifest | Information disclosure | No credentials in subject TOML/preference; defer authentication. [VERIFIED: AGENTS.md lines 14–15] |

## Sources

### Primary (HIGH confidence)
- https://docs.rs/toml_edit/0.25.15+spec-1.1.0/toml_edit/ — preservation promise and explicit limits, published 2026-09-11; `DocumentMut`, `Item`, `TomlError`, `ArrayOfTables` APIs checked.
- https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html — `new_in`, `persist`, `persist_noclobber`, atomicity/durability caveats; published 2026-09-17.
- https://docs.rs/clap/4.6.7/clap/trait.Parser.html and https://docs.rs/clap/4.6.7/clap/_derive/_tutorial/ — derive, `try_parse_from`, subcommands, custom validation; published 2026-09-14.
- https://doc.rust-lang.org/edition-guide/rust-2024/index.html — Rust 2024 starts at 1.85.
- https://owasp.org/www-project-application-security-verification-standard/ — web-app scope (used as analogy).
- Local `Cargo.toml`, `src/lib.rs`, `src/main.rs`, `src/models/subject.rs`, `src/pages/mod.rs`, `src/pages/folder_selection.rs`, `src/pages/config.rs`, `git status`, `git diff` and `cargo test --no-run` — exact integration and failing baseline as of 2026-09-29.

### Secondary (MEDIUM confidence)
- None necessary for core recommendation; `cargo search`/`cargo info` confirmed registry version, MSRV and official source repositories independently of documentation (2026-09-29), **not** slopcheck legitimacy.

## Metadata

**Confidence breakdown:** Stack MEDIUM (official APIs and selected crate registry provenance verified; slopcheck missing); architecture MEDIUM (locked product decisions and resolved plan-level schema/build boundary); pitfalls HIGH for documented formatting/persist limitations and observed compile errors, MEDIUM for untested filesystem race/security design.
**Research date:** 2026-09-29
**Valid until:** 2026-10-06 for crate versions; recheck before install.
