# Phase 1: Local subjects and study commands - Discussion Log

> Audit trail only. Downstream agents should read `01-CONTEXT.md`, not this log.

**Date:** 2026-09-29
**Phase:** 01-local-subjects-and-study-commands
**Areas discussed:** Folder location, Manual items, CLI commands, Metadata edits

## Folder location

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Workspace root | `--root` or cwd; saved setting; always explicit | Optional `--root`, else cwd |
| Semester folder | supplied name; academic-year scheme; no semester | Academic-year scheme |
| Year and term shape | `2026-27Z`; `2026Z`; `2026-2027/winter` | `2026-2027/winter` |
| Subject folder | uppercase code; code-and-name; custom | Code-and-name |
| Manifest extension | `.meta` retained for imports; `<CODE>.toml` everywhere | `<CODE>.toml` everywhere; supersedes earlier decision |

## Manual items

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Add default | Markdown note; task record; ask each time | Ask each time; student also edits notes and TOML by hand |
| Type choices | note/task/link; note/task; note/file | Student emphasized hand-added notes and metadata; exact menu delegated |
| Discover hand-created files | edit TOML; auto-discover; explicit CLI register | Discover and offer explicit registration |
| Visibility of discovered files | untracked list; hide; register automatically | Show separately as untracked |
| Fileless task | allow; require Markdown; agent decides | Allow; show absent linked files in future UI |

**Notes:** Student also wants to import other local semesters/subjects. Recorded as a separate future capability, not silently added to Phase 1.

## CLI commands

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Subject target | semester+code; path; current folder | Select semester at startup, then subject code |
| Selection persistence | session only; remember; explicit each time | Remember last selection; allow changing during a run |
| Session style | interactive shell; one-shot; both | Both |
| Missing add/rate/done values | prompt; usage error; menus only | Prompt interactively; complete flags for one-shot commands |

## Metadata edits

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Reload timing | each command; startup only; manual | Initially startup/manual, then explicitly corrected to each command |
| Parse error | stop with location; repair; skip bad entries | Stop with location, preserve file |
| Missing linked file | keep and mark; delete; hide | Keep and mark missing |
| CLI writes | preserve comments/order; normalize; agent decides | Preserve comments/order |
| Rating above 10 in TOML | reject; clamp; treat unrated | Count full value for very difficult material |
| CLI rating above 10 | allow all positive; TOML only; strict maximum | TOML only; CLI remains 1–10 |
| Zero/negative weight | reject both; zero unrated; allow zero | Zero allowed as rated weight; negative rejected |

## the agent's Discretion

- Exact CLI command spelling, prompt text, and item-type menu details.
- Representation of fileless tasks and missing optional file references.

## Deferred Ideas

- Import/adopt whole existing local semesters and subjects.
- Future TUI indication of missing linked files.
