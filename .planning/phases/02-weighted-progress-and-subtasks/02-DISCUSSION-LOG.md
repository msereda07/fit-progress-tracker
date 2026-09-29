# Phase 2: Weighted progress and subtasks - Discussion Log

> Audit trail only. Research, planning and execution agents should read `02-CONTEXT.md` instead.

**Date:** 2026-09-29
**Phase:** 02-weighted-progress-and-subtasks
**Areas discussed:** Subtask completion, Progress display, Subtask grouping, Config rename

## Subtask completion

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Parent `done` with subtasks | Complete all; reject toggle; toggle independently | Parent can be manually done without changing children; some done otherwise means `working` |
| Parent done but children open: bar | Child states only; full completed weight; reject done | Full completed leaf weight while parent override is done |
| Reopen manually done parent | Derive from children; force not done; reset children | Clear override, derive from child states |
| Already-done item gets first child | Working; stay done; ask | Not done when new child is not done |

## Progress display

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Initial view | Subject summary/detail; subject rows only; current subject only | Human-readable subject bar persisted in `<CODE>.toml`; also add bar for parent tasks with children |
| Hand edit then refresh | Recompute on next CLI command; explicit refresh; render only | Recompute for the associated subject on its next command |
| Rated zero weight | Rated with zero weight; unrated; hidden | Rated with zero weight, not counted as unrated |
| Parent bar location | TOML+CLI; TOML only; CLI only | TOML plus CLI listing |

## Subtask grouping

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Depth | One level; unlimited; two levels | Unlimited nesting |
| Ratings in tree | Leaves only; all nodes; parent budget | Leaves only, at every depth |
| CLI target | Stable ID; numbered path; title path | Hierarchical title path plus dynamic `1.2.2` shortcut |
| Duplicate title | Numbered path; parent/title; reject | Title path, avoid ambiguous duplicate names |
| Uniqueness scope | Siblings; entire subject; allow | Unique among siblings only |
| Rated parent gains child | Keep parent rating; remove rating; copy to child | Copy parent's rating to new first child when unrated |
| First child already rated | Keep child; overwrite from parent; ask | Keep child's rating; retain but exclude parent's while children exist |
| Numbering | Per section; whole subject; planner chooses | Restart within each section |

## Config rename

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Old `.fit-progress-tracker.toml` | Migrate; read both; start fresh | Start fresh; do not delete old file |
| `.fpt.toml` location | Workspace root; home; both | Workspace root |
| App fields | Last semester only; CLI preferences; subject index | Last selected semester only; subject info stays in `<CODE>.toml` |
| Config creation | On semester selection; startup; never automatic | On semester selection |

## the agent's Discretion

- Recursive TOML layout, exact names for derived bars, and CLI flag spellings where behavior is already locked.

## Deferred Ideas

- No new capabilities requested beyond the Phase 2 progress/subtask work and existing preference filename correction.
