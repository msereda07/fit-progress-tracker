<!-- GSD:project-start source:PROJECT.md -->
## Project

**FIT Learning Tracker**

A local-first CLI for one FIT VUT student to collect course material from Moodle and public FIT course pages into semester/subject folders, then track study progress. It imports a saved Moodle HTML page or a selected semester of live enrolled courses, converts useful pages to Markdown, downloads course files, and stores each subject's sources, items, complexity ratings, subtasks, and completion in a human-editable TOML `<CODE>.toml` file.

**Core Value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.

### Constraints

- **Storage**: Subject folders and `<CODE>.toml` TOML files are human-editable and authoritative for local state — the user requested portable on-disk organization.
- **Config separation**: `.fpt.toml` at workspace root holds only app-level preferences, not subject content — each subject manifest remains the authoritative home for its work and progress.
- **Import scope**: Live Moodle plus saved HTML must both work in v1 — the user explicitly chose both.
- **Privacy**: Interactive fallback must not require storing a password in subject files — subject manifests may be shared or versioned.
- **Preservation**: Refresh must preserve manual edits, local items, and progress — these are the user's work.
<!-- GSD:project-end -->

<!-- GSD:stack-start source:research/STACK.md -->
## Technology Stack

| Concern | Recommendation | Confidence |
|---|---|---|
| Manifest | TOML files named `<CODE>.toml`, parsed and validated in Rust | High: updated user decision in Phase 1 discussion |
| Import | Shared normalized course/section/item model with separate saved-HTML, Moodle-live, and public-web adapters | High: prevents tying storage to a source |
| HTTP | Reuse reqwest/tokio already in Cargo.toml; reuse one authenticated client/session for Moodle files | High for existing deps; medium for auth details |
| HTML | Choose a maintained HTML parser and HTML→Markdown converter only after evaluating saved Moodle example and ISS page; avoid regex-based markup parsing | Medium |
| CLI | Start with native argument parsing or a small CLI library only if subcommands demand it; no TUI dependency needed for first release | High |
| Moodle API | Probe actual site capabilities before choosing an API client or SSO flow; Moodle's external services are site-configured | High |
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

Conventions not yet established. Will populate as patterns emerge during development.
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

Architecture not yet mapped. Follow existing patterns found in the codebase.
<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->
## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->
## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->



<!-- GSD:profile-start -->
## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
