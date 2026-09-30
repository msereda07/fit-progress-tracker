# Phase 2: Weighted progress and subtasks - Research

**Researched:** 2026-09-30
**Domain:** Rust CLI, recursive human-editable TOML, weighted progress
**Confidence:** HIGH for existing integration and TOML APIs; MEDIUM for proposed representation (not yet exercised in this repository)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

### Subtask completion and overrides
- **D-01:** A parent with some completed descendants is `working`; with none done it is `not done`; with all done it is `done`. This works at every nesting depth.
- **D-02:** The user may explicitly mark a parent `done` without changing any descendant completion states. While overridden, its rated leaf descendants count as completed in both its own and the subject's progress, even if their individual states still show unfinished. Children still replace the parent's own weight, so the parent is never double-counted.
- **D-03:** Marking that parent not done again clears the manual done override and re-derives `not done`, `working`, or `done` from its descendants; it does not reset any child state.
- **D-04:** Adding the first subtask to an already-done item resets that parent's completion to `not done` if the new subtask is not done. Existing descendants (if any) determine `working`/`done` normally thereafter.

### Derived progress display
- **D-05:** Persist a human-readable derived progress bar plus percentage (e.g. `[          ] 0%`) in each subject's `<CODE>.toml`; store a corresponding derived bar on every parent task with subtasks. Also show subject and task bars in the CLI; the exact TOML field names and bar width are the agent's discretion.
- **D-06:** Ratings and completion in `<CODE>.toml` are authoritative; stored bars are derived, not editable progress state. On the next CLI command associated with that subject, recompute and update the relevant bars after manual TOML changes, preserving other hand edits/comments. No unrelated subject needs refreshing.
- **D-07:** A present zero rating counts as rated, not unrated, and adds zero to both numerator and denominator. Omitted rating is unrated and excluded from weighted totals; always display unrated coverage beside the subject bar. When total rated weight is zero, avoid dividing by zero and distinguish zero-rated work from no rated work rather than claiming completion.

### Subtask tree and targeting
- **D-08:** Permit arbitrarily nested subtasks. Only ratings on **leaves** contribute to weighted progress at every depth; ancestors with children contribute no independent weight.
- **D-09:** Support CLI selection via hierarchical title paths (`task/subtask/subtask`) and via displayed numbered paths (`1.2.2`) generated dynamically from current TOML order. Numbering restarts in each subject section; a section selector disambiguates same numbers across sections. Internal stable IDs may be used for persistence, but a student need not type them.
- **D-10:** Reject duplicate titles among siblings; identical titles in different branches are allowed and require the parent path (or numbered path) for disambiguation.
- **D-11:** When a rated item gains its first child, copy its rating onto that child **if the child was not already rated**. If the child has its own rating, retain it. Preserve the parent's original hand-authored rating in TOML but exclude it from progress while descendants exist.

### Workspace versus subject metadata
- **D-12:** `.fpt.toml` at the workspace root contains app-level variables only; for now that means the last selected semester. Create it only on semester selection. All course/subject items, ratings, subtasks and derived progress bars belong in their own `CODE-title/<CODE>.toml` files, not in `.fpt.toml`.
- **D-13:** The existing `.fit-progress-tracker.toml` preference from Phase 1 is legacy. Start fresh with `.fpt.toml` instead of reading or migrating it; do not delete or overwrite the old file. This is a filename/ownership correction to an existing Phase 1 preference, not a new app configuration subsystem.

### the agent's Discretion
- TOML encoding of recursive subtasks, stable internal IDs, progress-bar width and field names, and CLI subcommand spelling, while preserving human-editable TOML and the locked behavior above.
- How to render the progress state when all rated leaf weights are zero; it must neither divide by zero nor call rated zero-weight items unrated.

### Deferred Ideas (OUT OF SCOPE)
- Moodle/public import and refresh are later phases. Do not infer Moodle access from the separately verified VUT OAuth sample endpoint.
- The existing single-writer compare/rename race with an uncooperative concurrent editor is documented Phase 1 behavior; no multi-writer sync feature was requested in this phase.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|---|---|---|
| DATA-04 | Student can add, rate, and complete subtasks; rated subtasks replace the parent as progress contributors, and the parent is done when all subtasks are done. | Nested `[[items.subtasks]]`, recursive selector, leaf fold, explicit parent override. |
| PROG-03 | Student can see each subject's completed rated weight divided by total rated weight, with the unrated-item count alongside the progress bar. | Shared recursive aggregate, subject bar plus coverage on each subject command. |
| PROG-04 | Student sees an explicit 'not rated' state rather than a percentage when a subject has no rated progress contributors. | Distinguish `rated_leaves == 0` from `rated_leaves > 0 && total_weight == 0`. |
</phase_requirements>

## Summary

Extend the existing `DocumentMut` manifest and one-shot/shell dispatcher, not the dormant TUI or a second progress database. [VERIFIED: codebase `src/storage/manifest.rs:10-41`, `src/cli.rs:281-540`, `Cargo.toml:6-11`] Encode children as nested arrays of tables so hand edits remain readable and the current top-level `[[items]]` shape remains valid. TOML specifies that nested arrays of tables attach to the most recently defined parent array element and retain order. [CITED: https://toml.io/en/v1.0.0#array-of-tables] This is a recommended implementation encoding, not a pre-existing project fact. [ASSUMED]

Derive both completion and progress from a single recursive walk over rated leaves, with inherited parent-done override applied only to *effective progress*, never written into child `done`. Store derived bars in `<CODE>.toml` but skip writes when the recalculated document is byte-identical; subject commands reread, derive, selectively update, and use the existing checked replace. [VERIFIED: codebase `src/storage/manifest.rs:19-41,70-99,228-245`, `src/cli.rs:395-397`; `02-CONTEXT.md:D-01..D-08`] Change only the workspace preference filename constant and tests: old preference stays untouched and is never read. [VERIFIED: codebase `src/storage/workspace.rs:5-50`; `02-CONTEXT.md:D-12..D-13`]

**Primary recommendation:** One recursive manifest walker for validation, selection, rollup and bar refresh; preserve existing `toml_edit` and checked writes. [VERIFIED: codebase `src/storage/manifest.rs`; CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html]

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Subtask selection and presentation | Local CLI | Subject manifest | CLI translates visible paths to manifest entries. [VERIFIED: codebase `src/cli.rs:385-535`] |
| Completion/weighted fold and derived bar | Local domain/storage | Local CLI | Manifest owns authoritative state and in-place edits; CLI prints derived result. [VERIFIED: codebase `src/storage/manifest.rs`, `02-CONTEXT.md:D-05..D-08`] |
| Last selected semester | Workspace preferences | Local CLI | Preference is not subject data. [VERIFIED: codebase `src/storage/workspace.rs:5-50`, `02-CONTEXT.md:D-12`] |

## Project Constraints (from AGENTS.md)

- Human-editable subject folders and `<CODE>.toml` are authoritative for local state; root `.fpt.toml` contains app preferences only. [VERIFIED: codebase `AGENTS.md:12-13`]
- Maintain planned v1 saved-HTML and live Moodle scope, but do not add import/TUI code in this phase. [VERIFIED: codebase `AGENTS.md:14,24-29`, `02-CONTEXT.md:84-89`]
- Do not store passwords in subject manifests; preserve manual edits, local items and progress on future refresh. [VERIFIED: codebase `AGENTS.md:15-16`]
- Follow existing patterns; project conventions are not yet specified. [VERIFIED: codebase `AGENTS.md:32-41`]
- Use a GSD workflow before file changes; user explicitly requested this research file only, no source edits or commit. [VERIFIED: codebase `AGENTS.md:50-60`; user request] No project skill index found in `.claude/skills/` or `.agents/skills/` during this research. [VERIFIED: codebase glob]

## Standard Stack

| Library/tool | Version | Purpose | Why |
|---|---|---|---|
| `toml_edit` | pinned `=0.25.15` (docs.rs published 2026-09-11; registry search returned `0.25.15+spec-1.1.0`) | Editable `DocumentMut`, `Table`, `ArrayOfTables`; retained comments | Already installed in `Cargo.toml`; avoid format-normalizing deserialize/serialize. [VERIFIED: codebase `Cargo.toml:11`, `src/storage/manifest.rs:6,70-79`; CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/struct.DocumentMut.html] |
| Rust standard library / Cargo | rustc/cargo `1.96.0` (local probe) | integer arithmetic, path traversal and tests | Existing CLI needs no new package. [VERIFIED: local `rustc --version`, `cargo --version`; codebase `Cargo.toml`] |

**Installation:** none; no additional package recommended. [VERIFIED: codebase `Cargo.toml:6-11`; local `cargo search toml_edit --limit 1`] **Package legitimacy audit:** not triggered: this phase installs no external packages. `slopcheck` unavailable and not installed; existing dependency is not being newly approved by an audit. [VERIFIED: local CLI probe]

## Architecture Patterns

### System Architecture Diagram

```text
one-shot command / interactive shell + --root + selected semester
  → dispatch → resolve only chosen subject → load CODE.toml (parse + validate tree)
  → [invalid TOML/schema? error; original untouched]
  → resolve section + title path / numeric path / legacy ID
  → [ambiguous or absent? error; original untouched]
  → mutate authoritative rating/done/tree if requested
  → recursive leaf fold (inherited override; rated count + unrated count)
  → update subject and parent derived bars in DocumentMut
  → [serialized bytes changed? replace_checked selected CODE.toml : no write]
  → render subject/task bars + states and untracked-file listing as appropriate
semester selection → workspace::save_semester → .fpt.toml (never subject progress)
```

**Mapping:** `src/storage/manifest.rs`: recursive `Table` traversal, validation, selection, update, weighted fold, format; `src/cli.rs`: dispatch, section/target flags, command-local load→refresh→commit→print; `src/storage/workspace.rs`: preference constant; `tests/manifest_roundtrip.rs`: parser and byte-preservation tests; `tests/local_cli.rs`: actual process/shell behavior. `src/storage/discovery.rs:58-95` only scans top-level `items` for file status: either print nested fileless tasks directly or extend scanning for nested `path` entries without breaking existing top-level zip ordering. [VERIFIED: codebase `src/storage/discovery.rs:58-95`, `src/cli.rs:499-515`]

### Recursive TOML encoding

Recommend keep root `[[items]]` with `section`, `id`, `title`, `kind`, optional `rating`, and leaf `done`; encode descendants as `[[items.subtasks]]`, then `[[items.subtasks.subtasks]]`. Store `progress = "[#####     ] 50%"` on root and each non-leaf, and `done_override = true` only on explicitly overridden parents. Store derived state as output/display, not an authoritative child completion flag; on a parent `done` field, if present from preexisting/hand-edited manifest, define its precedence explicitly: a bare `done = true` on a parent is an explicit override, but an automatically derived `done = true` must NOT be written as the override. Recommend **never write derived parent `done`**, keeping `done` only as leaf authoring/legacy parent explicit input and `done_override` for new parent commands. [ASSUMED; design recommendation constrained by `02-CONTEXT.md:D-01..D-04,D-06`] Preserve a parent's original `rating` when it gets children; copy onto first unrated child, even when rating is `0`; no additional count for parent. [VERIFIED: codebase `02-CONTEXT.md:D-07,D-11`]

```toml
code = "IZP"
title = "Intro"
progress = "[#####     ] 50%"
[[sections]]
id = "week"
title = "Week"
[[items]]
id = "manual-1"
section = "week"
kind = "task"
title = "Project"
rating = 4 # preserved, inactive while subtasks exist
progress = "[#####     ] 50%"
[[items.subtasks]]
title = "Research"
done = true
rating = 4
[[items.subtasks]]
title = "Write"
done = false
rating = 4
```

This example is proposed layout, **not tested roundtrip output**. Nested TOML header attachment and ordering are specified officially; verify exact `DocumentMut::to_string()` placement and comment retention with a new roundtrip test before relying on it. [CITED: https://toml.io/en/v1.0.0#array-of-tables; https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html; ASSUMED for specific formatting]

### Fold and selection algorithm

- Use one `Stats { rated_leaves, unrated_leaves, rated_weight: i128, completed_weight: i128, any_done, all_done }`, or checked `i64` accumulation that returns an error on overflow (TOML permits 64-bit signed integers). Check sums before writing so malformed/oversized hand edits leave bytes untouched. [CITED: https://toml.io/en/v1.0.0#integer; VERIFIED: codebase `src/storage/manifest.rs:44-51`; ASSUMED for accumulator choice]
- Leaf: validate optional rating (`None` vs `Some(0)`), count one contributor; effective completion = `inherited_override || leaf.done`; numerator includes rating only if effective done. State uses **actual** leaf done, not inherited override. Parent: ignore own rating, recurse into children, aggregate stats, derive `done` if every descendant leaf is done, `working` if some done, `not done` otherwise; explicit override makes effective weighted descendants done while child displayed statuses stay actual. Recommend display parent `done` during override; when cleared, derive from children. [VERIFIED: codebase `02-CONTEXT.md:D-01..D-08`; ASSUMED for internal stats representation]
- On first child of formerly done leaf: migrate its previous `done` to no automatic override, create unfinished child, derive not done; add first child rating from parent only if child has no explicit rating. On later children, retain siblings/override unless command semantics intentionally clear an existing manual override; D-04 specifically requires reset on the **first** child. [VERIFIED: codebase `02-CONTEXT.md:D-02..D-04,D-11`]
- `rated_leaves == 0`: show `not rated` (subject bar text may read `[          ] not rated`), unrated count includes leaves only. `rated_leaves > 0 && rated_weight == 0`: show `[          ] 0% (zero rated weight)` even if every leaf done; never claim 100%. Positive total: integer percentage `completed_weight * 100 / rated_weight` using safe wider type; display e.g. `rated 4/8, unrated 2`. [VERIFIED: codebase `02-CONTEXT.md:D-07`, `.planning/REQUIREMENTS.md:38-39`; ASSUMED for chosen formatting]
- Keep root `items` order filtered by section for top-level `1`, `2`, ... and child order for `.1`, `.2`, ... . Require `--section` for numeric targets because numbers restart per section; for title path require same section if multiple sections have matching paths; fail with candidates rather than silently choose. Match exact title components; existing `--item` ID remains accepted to retain Phase 1 scripting, and `--item` may accept path when accompanied by `--section`. Reject sibling duplicate titles on add AND on load of hand-edited trees, before any auto-refresh write. [VERIFIED: codebase `02-CONTEXT.md:D-09..D-10`, `src/cli.rs:517-535`; ASSUMED for flag spelling and exact-match policy]
- Scope section membership from the top-level item, not repeated on child. Validate nested `subtasks` is an array of tables, names are nonempty, any IDs used are unique in their addressing domain, and nested ratings/done have correct types. Existing legacy fixtures contain minimal items (`id`, `done`, sometimes no title/section/kind): keep compatibility on unrelated commands or give contextual errors only when path/tree operations require fields. [VERIFIED: codebase `tests/local_cli.rs:545-574,1055-1079`; ASSUMED for validation boundary]

### Preserve comments and limit write surface

`DocumentMut` exposes mutable tables and AoT `get_mut`/`push`; existing `set_field` explicitly carries `Value::decor` forward. Use that helper for changed `progress`, `rating`, and completion fields; mutate existing nodes in place, never rebuild all tables or call `fmt()`/`sort_values()`. Only call `replace_checked` if `doc.to_string().as_bytes() != original`; otherwise read commands still show current derived values without rewriting the user's file. Validate and recalculate *before* printing a success line or publishing a change; do not refresh other manifests while `selected_manifest` scans their identity. [CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html; https://docs.rs/toml_edit/0.25.15/toml_edit/struct.DocumentMut.html; VERIFIED: codebase `src/storage/manifest.rs:70-79,231-245`, `src/cli.rs:166-182`]

**Critical:** `selected_manifest()` loads *every* candidate subject to find the chosen code; run refresh only after `load_subject(&path)` for the selected path, never during discovery. `list-subjects` iterates every manifest; D-06 does not require refreshing all of them. Show progress derived in memory there, without writing unrelated subjects. `list-items` was previously read-only; update its Phase 1 no-write fixture expectation only where a stale/missing derived bar really changes, and assert a second identical read does not rewrite bytes. [VERIFIED: codebase `src/cli.rs:166-182,366-397,499-515`, `tests/local_cli.rs:805-812,903-922`; ASSUMED for changed test expectation]

## Don't Hand-Roll

| Problem | Don't build | Use instead | Why |
|---|---|---|---|
| TOML syntax/comments | Regex parser or serializer replacing whole document | Existing pinned `toml_edit::DocumentMut`/`ArrayOfTables` | Existing tests enforce comment preservation. [VERIFIED: codebase `tests/manifest_roundtrip.rs:25-73`; CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/struct.DocumentMut.html] |
| Manifest replacement | New write-on-read IO protocol | `manifest::replace_checked` when changed | Existing single-writer checked write handles detected editor changes. [VERIFIED: codebase `src/storage/manifest.rs:228-245`] |
| Terminal bar package | Extra rendering dependency | `std::fmt`/`String` with constant width | Bar is static text in TOML and CLI. [VERIFIED: codebase `02-CONTEXT.md:D-05`; ASSUMED for formatting choice] |

## Runtime State Inventory

| Category | Items Found | Action Required |
|---|---|---|
| Stored data | Legacy workspace `.fit-progress-tracker.toml` exists untracked; contents intentionally not read. Existing subject TOMLs may exist outside this checkout. [VERIFIED: local `git status --short`; codebase `src/storage/workspace.rs:5`] | Start fresh at `.fpt.toml`; **no data migration**, never read/remove/overwrite old file. Existing subject manifests get derived fields lazily when selected; no bulk migration. [VERIFIED: codebase `02-CONTEXT.md:D-06,D-13`] |
| Live service config | None identified: phase local CLI paths call local filesystem; no live service is involved in selection or progress. [VERIFIED: codebase `src/cli.rs:1-5,185-201,304-540`] | None; do not inspect external Moodle systems for this phase. |
| OS-registered state | None identified in researched CLI/workspace path; invokes binary directly. [VERIFIED: codebase `tests/local_cli.rs:35-60`, `src/cli.rs:185-201`] | None; host-wide registrations not enumerated. |
| Secrets/env vars | No preference env key in `workspace.rs` or `cli.rs`; `.env` was **not opened**. [VERIFIED: codebase `src/storage/workspace.rs:1-50`, `src/cli.rs:185-201`] | None in researched path; do not read or migrate secrets. |
| Build artifacts | Rust `target/` may cache binaries but preference filename is in compiled `workspace.rs`; no installed external package state discovered. [VERIFIED: codebase `src/storage/workspace.rs:5`, `tests/local_cli.rs:35-42`; ASSUMED for cache presence] | Rebuild binary via Cargo during implementation tests; no artifact migration. |

## Common Pitfalls

1. **Parent weight counted with descendants:** leaf-only traversal, test rated parent with deeper child and zero-weight child. [VERIFIED: codebase `02-CONTEXT.md:D-08,D-11`]
2. **Override conflated with derived `done`:** never persist auto-derived `done=true` as a new override; clear explicit override on parent's second toggle without touching children. [VERIFIED: codebase `02-CONTEXT.md:D-01..D-04`; ASSUMED for representation]
3. **Zero mistaken for absent:** `Option<i64>` and rated-leaf count must remain separate from total weight; distinguish not rated vs rated-zero in CLI/TOML. [VERIFIED: codebase `src/storage/manifest.rs:44-51`, `02-CONTEXT.md:D-07`]
4. **Wrong AoT ownership or formatting:** `[[items.subtasks]]` attaches to most recent `[[items]]`; write nested sample roundtrip test for additions after an intervening `[[items]]`, multiple siblings and comments. [CITED: https://toml.io/en/v1.0.0#array-of-tables]
5. **Target collision:** section-local numeric paths and same titles in different branches must not use global find-by-title; malformed selectors and duplicates must fail before write. [VERIFIED: codebase `02-CONTEXT.md:D-09..D-10`]
6. **Unnecessary write on every subject command:** update only changed derived fields; don't rewrite unrelated subject TOML while scanning subjects. Single-writer race remains known and deferred. [VERIFIED: codebase `02-CONTEXT.md:D-06`, `01-VERIFICATION.md:99-102`]
7. **Preference regression:** Phase 1 tests name `.fit-progress-tracker.toml`; update tests to `.fpt.toml` and add explicit legacy isolation, without touching real untracked file. [VERIFIED: codebase `tests/local_cli.rs:62-149`, `src/storage/workspace.rs:5`]

## Code Examples

```rust
// Existing project pattern (src/storage/manifest.rs:70-79,231-245), not a new API:
// modify only selected Table fields, preserving value decor; compare before checked write.
// Pseudocode for planner; the recursive fold is new, not claimed as compiled code.
let (mut doc, original) = manifest::load(&path)?;
let report = refresh_selected_subject(&mut doc)?;
if doc.to_string().as_bytes() != original {
    manifest::replace_checked(&path, &original, &doc)?;
}
print_report(report);
```

```rust
// API shape verified: https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html
// Conceptual child insertion; error handling/borrow scopes omitted intentionally.
let children = parent.get_mut("subtasks").and_then(toml_edit::Item::as_array_of_tables_mut);
// If absent: parent["subtasks"] = toml_edit::Item::ArrayOfTables(toml_edit::ArrayOfTables::new());
// Then children.push(toml_edit::Table::new());
```

## State of the Art

| Old approach | Current approach | Impact |
|---|---|---|
| Flat `[[items]]`, ID-only `rate`/`done`, no bars. [VERIFIED: codebase `src/storage/manifest.rs:54-99`, `src/cli.rs:499-535`] | Nested AoTs with dynamic paths; leaf-only aggregate and comment-preserving derived bars. [VERIFIED: codebase `02-CONTEXT.md:D-05..D-11`; ASSUMED for encoding] | Preserve old IDs and manifests. |
| `.fit-progress-tracker.toml` preference. [VERIFIED: codebase `src/storage/workspace.rs:5`] | `.fpt.toml` start fresh, leave legacy file. [VERIFIED: codebase `02-CONTEXT.md:D-12..D-13`] | No automatic preference migration. |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | Nested AoTs and `done_override` field are preferred encoding; auto-derived parent `done` is not persisted. | Architecture | Need adjust schema on first roundtrip fixture; avoid losing legacy `done=true` semantics. |
| A2 | Use `--section` with existing `--item` accepting paths, exact title components, and reject duplicate titles on load. | Selection | CLI spelling/legacy hand-edited fixtures may need adjustment. |
| A3 | For all-rated-zero use `0% (zero rated weight)` and no-positives `not rated`; use a 10-cell bar. | Fold | Presentation may need different wording, never claim completion. |
| A4 | Build artifact presence and byte-no-op policy on derived reads. | Runtime / preserve | Test must verify serializer canonicalization does not trigger repeated writes. |

No user approval gate is implied by these implementation discretion choices; verify behavior with tests. [VERIFIED: codebase `02-CONTEXT.md:37-40`; user request]

## Open Questions

1. **RESOLVED — Legacy parent `done=true` in hand-edited TOML:** Treat a hand-edited parent `done=true` with descendants as explicit override per D-02; CLI insertion of the first unfinished child clears the old leaf `done` per D-04. Never write derived parent `done=true`; `done_override=true` represents new CLI overrides. Test both paths. No approval gate.
2. **RESOLVED — Title containing `/`:** A slash in a hand-edited title cannot be unambiguously represented as a title-path component; reject that title-path with a diagnostic directing the student to the displayed section-local numeric path. Keep the title itself and its TOML untouched; do not ban such titles from disk. This is selector syntax at planner discretion per D-09. No approval gate.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|---|---|---|---|---|
| `rustc` / `cargo` | Compile/tests | yes | 1.96.0 | — |
| `toml_edit` | TOML updates | pinned in project and found on crates search | 0.25.15 | existing pinned dependency |
| `ctx7` | optional docs lookup | no | — | official docs.rs / TOML specification consulted |

**Missing dependencies with no fallback:** none. **Missing with fallback:** `ctx7` → official documentation. [VERIFIED: local version/search/availability probes]

## Validation Architecture

### Test Framework

| Property | Value |
|---|---|
| Framework | Built-in Rust `#[test]`, Cargo 1.96.0; no extra framework. [VERIFIED: codebase `tests/local_cli.rs:62`, `tests/manifest_roundtrip.rs:27`; local `cargo --version`] |
| Config file | `Cargo.toml`; tests already in `tests/local_cli.rs` and `tests/manifest_roundtrip.rs`. [VERIFIED: codebase paths] |
| Quick run | `cargo test --test manifest_roundtrip` |
| Full suite | `cargo test --all-targets` (Phase 1 verification reported 23 CLI + 4 roundtrip tests at that time; **not rerun in this research**). [VERIFIED: codebase `01-VERIFICATION.md:86-91`] |

### Phase Requirements → Test Map

| Req ID | Behavior / concrete test | Type | Automated command | File exists? |
|---|---|---|---|---|
| DATA-04 | Three-level tree; only leaf ratings contribute; all children done derives parent done, partial working; parent explicit done counts unfinished rated leaf but does not alter child fields; toggle off re-derives; first child of done parent resets and inherits rating only when child unrated; sibling title rejection and paths. | unit/roundtrip + CLI | `cargo test --test manifest_roundtrip -- subtasks` and `cargo test --test local_cli -- subtask` | Existing files yes; new tests Wave 0 |
| PROG-03 | Mixed rated/unrated (including 0 and >10), multiple sections and nested branches produce exact numerator/denominator, percent, bars and unrated count; hand-edit then next selected command refreshes only that manifest, retaining comments. | process/roundtrip | `cargo test --test local_cli -- weighted_progress` and `cargo test --test manifest_roundtrip -- progress` | Existing files yes; new tests Wave 0 |
| PROG-04 | No rated leaves -> `not rated`; rated zero-only -> distinct non-completion `0% (zero rated weight)`; no divide by zero, parent ratings ignored when child unrated. | unit + process | `cargo test --test local_cli -- not_rated` and `cargo test --test manifest_roundtrip -- zero_weight` | Existing files yes; new tests Wave 0 |

**Additional regression tests:** update `shell_semester_switch_and_listing_survive_restart_without_subject_preference` and `shell_semester_rejects_malformed_preference_and_invalid_selection` to new filename; add `legacy_preference_is_untouched_and_not_used` covering legacy malformed bytes + selected semester; shell hand-edit followed by read-only subject command refresh, repeat command no diff; mismatched/invalid nested rating leaves original bytes; two subjects and section-number reuse; nested `path` status if permitted; checked-write conflict. [VERIFIED: codebase `tests/local_cli.rs:62-149,229-283`, `tests/manifest_roundtrip.rs:40-73`; ASSUMED for test names]

### Sampling Rate
- Per task: `cargo test --test manifest_roundtrip` (add CLI-specific filter as relevant).
- Per wave/phase: `cargo test --all-targets`.
- No manual-only acceptance required solely because of hypothetical risk; automated on-disk bytes and subprocess output suffice for scoped behaviors. [VERIFIED: codebase `02-CONTEXT.md:6-10`; user request]

### Wave 0 Gaps
- [ ] Add focused recursive-manifest/override/overflow/comment tests in existing `tests/manifest_roundtrip.rs` (DATA-04, PROG-03, PROG-04).
- [ ] Add on-disk CLI/shell/section-selector/preference-isolation cases in existing `tests/local_cli.rs` (DATA-04, PROG-03, PROG-04).
- [ ] Adjust Phase 1 no-write expectations only for derived-field updates; retain repeat-read no-op assertion.

## Security Domain

`security_enforcement` is true in `.planning/config.json:49-51`. This phase is a local filesystem CLI, not an HTTP authentication feature. [VERIFIED: codebase `.planning/config.json:49-51`, `src/cli.rs:185-201`]

### Applicable ASVS Categories

| ASVS category | Applies | Standard control |
|---|---|---|
| V2 Authentication / V3 Session Management | no | No auth or sessions in scoped local commands. [VERIFIED: codebase `src/cli.rs:281-540`] |
| V4 Access Control | local file boundary | Reuse `workspace::safe_path`, selected subject code/section scoping; no privilege system added. [VERIFIED: codebase `src/storage/workspace.rs:103-130`, `src/cli.rs:166-182`] |
| V5 Input Validation | yes | Validate TOML type/rating/duplicate siblings, numeric paths, section, overflow before write. [VERIFIED: codebase `src/storage/manifest.rs:19-51`, `02-CONTEXT.md:D-09..D-10`; ASSUMED for overflow approach] |
| V6 Cryptography | no | No cryptography in this phase. [VERIFIED: codebase `02-CONTEXT.md:6-10`] |

### Known Threat Patterns

| Pattern | STRIDE | Mitigation |
|---|---|---|
| Hand-edited invalid/malicious path or TOML | Tampering | Reject before mutation, keep original bytes; reuse safe-path checks for any nested linked files. [VERIFIED: codebase `src/storage/discovery.rs:8-20`, `tests/local_cli.rs:903-965`] |
| Ambiguous selector writes wrong branch/section | Tampering | Require unique resolved target, section-local numbering and sibling validation. [VERIFIED: codebase `02-CONTEXT.md:D-09..D-10`] |
| Racing editor after byte check | Tampering | Known single-writer limit; do not claim interprocess locking or expand phase to solve it. [VERIFIED: codebase `src/storage/manifest.rs:228-245`, `01-VERIFICATION.md:99-102`] |

## Sources

### Primary (HIGH confidence)
- `02-CONTEXT.md` D-01..D-13; `01-CONTEXT.md` D-03,D-09,D-11,D-13,D-14; `REQUIREMENTS.md` DATA-04, PROG-03, PROG-04; `ROADMAP.md` Phase 2; `AGENTS.md` — locked product/phase constraints. [VERIFIED: codebase]
- `src/cli.rs`, `src/storage/{manifest,workspace,discovery}.rs`, `tests/{local_cli,manifest_roundtrip}.rs`, `Cargo.toml`, `.planning/config.json`, `01-VERIFICATION.md` — actual integration paths and test baseline. [VERIFIED: codebase]
- https://docs.rs/toml_edit/0.25.15/toml_edit/struct.DocumentMut.html — editable document and formatting APIs (version page dated 2026-09-11). [CITED: docs.rs]
- https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html — `iter`, `get_mut`, `push`; read 2026-09-30. [CITED: docs.rs]
- https://docs.rs/toml_edit/0.25.15/toml_edit/struct.Table.html — table field access, formatting; read 2026-09-30. [CITED: docs.rs]
- https://toml.io/en/v1.0.0#array-of-tables and https://toml.io/en/v1.0.0#integer — parent attachment, ordering, integer range (spec published 2021-01-11). [CITED: toml.io]

### Gaps

- Context7 CLI not available, so official docs.rs and TOML spec used instead; no separate WebSearch tool available. Nested writer exact formatting and overflow implementation remain to be proved by tests, not asserted as observed. [VERIFIED: local `command -v ctx7`; ASSUMED for untested output]

## Metadata

**Confidence breakdown:** Stack HIGH (pinned dependency and docs); architecture MEDIUM (official TOML representation but recommended override protocol unimplemented); pitfalls HIGH for existing flows, MEDIUM for nested edge cases.
**Research date:** 2026-09-30. **Valid until:** 2026-10-30 for pinned crate and local code snapshot; recheck if code changes.
