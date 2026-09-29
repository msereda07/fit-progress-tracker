# Phase 1: Local subjects and study commands - Context

**Gathered:** 2026-09-29
**Status:** Ready for planning

<domain>
## Phase Boundary

Deliver a usable Rust CLI that creates and lists local semester/subject folders and manual study items, persists ratings and completion in one subject-local TOML manifest, and can be used both interactively and as one-shot commands. Moodle/public imports, weighted progress display, and subtasks are later phases.

</domain>

<decisions>
## Implementation Decisions

### Folder location and names
- **D-01:** An optional `--root` chooses the workspace directory; default to the current working directory.
- **D-02:** Semester folders use a nested academic-year and term form, e.g. `2026-2027/winter/` (and a corresponding summer term).
- **D-03:** Subject folders combine the code and human-readable title, e.g. `IZP-Introduction-to-Programming/`; the manifest inside is named `<CODE>.toml`, e.g. `IZP.toml`.
- **D-04:** `<CODE>.toml` replaces the earlier `<CODE>.meta` name **project-wide**, including later saved/live/public imports. PROJECT.md, REQUIREMENTS.md, and research were updated; the remaining `.meta` example in ROADMAP.md is superseded by this explicit user decision. Reconcile the roadmap example before marking planning complete.

### Manual items
- **D-05:** When adding a manual item, let the student choose its type at the time of addition. Support notes and fileless tasks in the Phase 1 CLI; the exact menu labels and support for links are the agent's discretion.
- **D-06:** Hand-created files in a subject folder are discovered when listing; show them separately as untracked, and let the student explicitly register selected files in the subject manifest. Do not register everything automatically.
- **D-07:** A manually created task may have no file at all. A manifest entry referencing a missing file remains visible, with its missing-file state indicated.

### CLI command behavior
- **D-08:** At interactive startup, choose a semester; identify subjects by their code within that selected semester. Allow changing the active semester during the same run.
- **D-09:** Remember the last selected semester for the next invocation. This preference is workspace-level state, separate from subject manifests.
- **D-10:** Offer both a command-driven interactive shell and scriptable one-shot commands. Interactive `add`, `rate`, and `done` prompt for missing arguments; one-shot usage can supply all arguments as flags.

### Hand-editable metadata
- **D-11:** Reload the authoritative TOML before **every** command, including commands in the interactive shell, so external edits are seen immediately. This latest answer supersedes the earlier tentative startup/manual-reload choice.
- **D-12:** On malformed TOML, report the file and parse location, stop the affected command, and leave the file unchanged. Keep records that reference missing files; label them missing without deleting progress.
- **D-13:** CLI writes preserve hand-added TOML comments and ordering where possible rather than replacing the entire file with normalized output.
- **D-14:** CLI rating input accepts integers 1–10. Hand-edited TOML can contain weights above 10; use their full values in later weighted progress. Zero is a valid hand-edited rated weight that contributes zero; negative values are invalid. An absent rating remains unrated.

### the agent's Discretion
- Exact command names, flags, prompt wording, type-menu labels, slug normalization, and location of workspace-level last-semester preference, provided the behavior above holds.
- How to represent a fileless task versus a missing linked file in the manifest and CLI, while preserving the distinction.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project scope and phase acceptance
- `.planning/PROJECT.md` — product constraints and previously agreed behavior, updated to the `.toml` filename.
- `.planning/REQUIREMENTS.md` — Phase 1 requirement IDs DATA-01, DATA-03, PROG-01, PROG-02, CLI-01; D-14 refines its CLI rating bounds for hand-edited TOML.
- `.planning/ROADMAP.md` — Phase 1 goal and success criteria; D-03 and D-04 supersede the example path ending in `IZP/IZP.meta`.

No external specs or ADRs were referenced during discussion.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/models/subject.rs`: an in-memory `Subject`, `Folder`, `Material` sketch; it does not yet implement TOML persistence or a CLI and its required `complexity: u8` conflicts with D-14's optional/unbounded positive weights.
- `Cargo.toml`: existing Rust 2024 package. CLI and TOML dependencies can be selected during planning.

### Established Patterns
- Existing `src/main.rs` enters a ratatui event loop; `src/pages/folder_selection.rs` sketches a folder picker. These are exploratory TUI code, not a working CLI convention. Both contain uncommitted user edits: inspect before any implementation change.

### Integration Points
- The CLI entry point is `src/main.rs`; check `src/lib.rs`, `src/models.rs`, and the current git diff before adapting it.
- `src/pages/` and `src/app.rs` are unrelated TUI scaffolding; avoid broad refactors merely to implement Phase 1.

</code_context>

<specifics>
## Specific Ideas

- Desired shape: `<root>/2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml` plus manually edited Markdown files.
- A student may edit notes and TOML by hand; listing reveals untracked files and offers explicit registration.
- A future UI may show when an optional linked file is absent; Phase 1 already labels missing linked files in CLI output.

</specifics>

<deferred>
## Deferred Ideas

- First-class local import/adoption of existing whole semesters or subject folders: user requested it; determine phase placement in the roadmap before planning it as a capability. Phase 1's discovery of untracked files inside an already-known subject does not itself implement bulk adoption.
- Future TUI presentation of missing-file status: Phase 1 is CLI-first.

</deferred>

---
*Phase: 01-local-subjects-and-study-commands*
*Context gathered: 2026-09-29*
