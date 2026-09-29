# Phase 2: Weighted progress and subtasks - Context

**Gathered:** 2026-09-29
**Status:** Ready for planning

<domain>
## Phase Boundary

Extend the existing subject-local Rust CLI with nested subtasks, derived completion states, and complexity-weighted subject/task progress. Persist human-readable derived bars in each subject's `<CODE>.toml` while leaving manually authored item/rating state authoritative. This phase also applies the explicit workspace preference filename correction to `.fpt.toml`; no new import or TUI work is in scope.

</domain>

<decisions>
## Implementation Decisions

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

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Scope and previous decisions
- `.planning/ROADMAP.md` — Phase 2 boundary and three success criteria.
- `.planning/REQUIREMENTS.md` — DATA-04, PROG-03, PROG-04; v1 scope and traceability.
- `.planning/PROJECT.md` — local-first subject manifests, preservation constraint and weighted progress core value.
- `.planning/phases/01-local-subjects-and-study-commands/01-CONTEXT.md` — locked local folder/CLI conventions and previous TOML rating semantics, especially D-03/D-09/D-11/D-13/D-14.

No external ADR or spec was referenced during this discussion.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/storage/manifest.rs`: `toml_edit::DocumentMut`, `[[items]]` and `[[sections]]`, rating validation (`Option<i64>` with zero and >10 allowed from hand edits), field-preserving updates, checked writes; extend rather than replace the manifest authority.
- `src/cli.rs`: shared one-shot/interactive command dispatcher, `list-items`, `rate` and `done` already reload the subject manifest per command; add subtask selection and progress display on this path.
- `src/storage/workspace.rs`: root/semester handling and existing last-semester preference; currently uses `.fit-progress-tracker.toml`, which D-12/D-13 supersede.

### Established Patterns
- Data lives in `YEAR/TERM/CODE-title/<CODE>.toml`; untracked files are listed without auto-registration. `src/legacy_tui_main.rs` preserves old exploratory TUI code; Phase 2 stays CLI-first.
- Existing TOML rewrite is a checked single-writer replace, not a concurrent-editor guarantee. Preserve comments and manually added keys. User's uncommitted Rust changes outside this scope and untracked `.fit-progress-tracker.toml` are not disposable.

### Integration Points
- Extend `src/storage/manifest.rs` and `src/cli.rs` for nested task addressing/rollup; `src/storage/workspace.rs` for the app preference filename. Reuse the real CLI integration tests in `tests/local_cli.rs` and TOML roundtrip checks in `tests/manifest_roundtrip.rs`.

</code_context>

<specifics>
## Specific Ideas

- Example bar as seen by a student: `[          ] 0%` in `<CODE>.toml` and in CLI output; a task with subtasks has its own bar too.
- Example nested command targets: a title path like `Project/Research/Read` or a dynamically listed numeric path such as `1.2.2` within a chosen section.
- Workspace app settings are deliberately minimal; `.fpt.toml` should not become a central subject index or hold credentials.

</specifics>

<deferred>
## Deferred Ideas

- Moodle/public import and refresh are later phases. Do not infer Moodle access from the separately verified VUT OAuth sample endpoint.
- The existing single-writer compare/rename race with an uncooperative concurrent editor is documented Phase 1 behavior; no multi-writer sync feature was requested in this phase.

</deferred>

---
*Phase: 02-weighted-progress-and-subtasks*
*Context gathered: 2026-09-29*
