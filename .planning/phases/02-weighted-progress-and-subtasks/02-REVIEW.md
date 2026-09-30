---
phase: 02-weighted-progress-and-subtasks
reviewed: 2026-09-30T09:54:07Z
depth: deep
files_reviewed: 5
files_reviewed_list:
  - src/storage/manifest.rs
  - src/storage/workspace.rs
  - src/cli.rs
  - tests/local_cli.rs
  - tests/manifest_roundtrip.rs
findings:
  critical: 3
  warning: 1
  info: 0
  total: 4
status: findings
---

# Phase 2: Code Review Report

**Reviewed:** 2026-09-30T09:54:07Z
**Depth:** deep
**Files Reviewed:** 5
**Status:** findings

## Summary

Reviewed the Phase 2 implementation against `5a5dbe6`, the Phase 2 context and five plans. The two focused integration suites pass (39 CLI and 10 roundtrip tests), but do not exercise identifier/title collisions, removal of a parent’s last child, or toggling an already-derived-done parent. No finding assumes concurrent writers, migration from the legacy preference, or changes to excluded dirty files.

## Narrative Findings (AI reviewer)

## Critical Issues

### CR-01 — BLOCKER: A title selector can silently mutate the wrong item

**File:** `/home/msd/Projects/fit-progress-tracker/src/storage/manifest.rs:168-190` (callers: `/home/msd/Projects/fit-progress-tracker/src/cli.rs:603-617`)
**Issue:** `resolve` gives every root ID precedence over every title, even when `--section` is supplied and the ID belongs to a different item **in the same section**. Reproduce with two `[[items]]` in section `week`: `{ id = "manual-1", title = "Alpha" }` and `{ id = "manual-2", title = "manual-1" }`. `done --section week --item manual-1` toggles **Alpha**, not the item titled `manual-1`; `rate` similarly changes the wrong rating. Both names are legal and duplicate-title validation does not detect this collision. A numbered selector works around it only if the user notices the mis-targeting first. This violates the title-path targeting promise and can silently corrupt the student's progress.
**Fix:** Reject ambiguous ID/title selectors instead of silently preferring one, or introduce an explicit ID selector and make unqualified title paths select titles. In particular, compare all matching ID and title candidates before mutation and require a displayed numeric path when they refer to different nodes.

### CR-02 — BLOCKER: Removing the last subtask leaves an authoritative-looking, stale item bar

**File:** `/home/msd/Projects/fit-progress-tracker/src/storage/manifest.rs:388-405` and `/home/msd/Projects/fit-progress-tracker/src/cli.rs:562-577`
**Issue:** `refresh_progress` writes `progress` only on nonempty parents; the leaf arm of `update_parents` never clears an existing derived `progress`. Reproduce by adding a rated child, marking it done (so its parent stores `progress = "[##########] 100%"`), then hand-deleting the sole `[[items.subtasks]]` table and setting the parent's `done = false` while retaining its rating. The next `list-items` refreshes the subject bar but preserves and prints the parent's old `100%` bar alongside a now-unfinished leaf. An empty `subtasks` array produces the same result. This breaks D-06's refresh-after-hand-edit guarantee and presents contradictory progress after ordinary TOML editing.
**Fix:** During refresh, remove the derived `progress` field from nodes that have become leaves (preserving unrelated fields and comments); alternatively, recalculate a leaf bar from its current rating and completion rather than displaying an old parent bar. Add a remove-last-child roundtrip/CLI regression test.

### CR-03 — BLOCKER: `done` reports a parent as reopened when it remains done

**File:** `/home/msd/Projects/fit-progress-tracker/src/storage/manifest.rs:471-495` and `/home/msd/Projects/fit-progress-tracker/src/cli.rs:613-619`
**Issue:** For a parent whose children are all `done = true` and whose own `done` is `false` with no override, `completion_state` returns `done`. `toggle_target` calculates `next = false` but has no override to clear and does not change any child; it returns `false`, and the CLI prints `done=false` although a subsequent `list-items` still reports `state=done` and the bar remains 100%. Repeating the command again prints the same false result. D-03 permits re-deriving from unchanged children; it does not permit reporting a state transition that never occurred.
**Fix:** If completion is derived solely from completed descendants, either reject the parent toggle with guidance to reopen a child or report its actual re-derived state (not `next`). Test a derived-done parent without `done_override` as well as the legacy/override cases.

## Warnings

### WR-01 — WARNING: Numeric-looking titles cannot be addressed by title path

**File:** `/home/msd/Projects/fit-progress-tracker/src/storage/manifest.rs:109-114,124-140`
**Issue:** Any selector whose first dot-separated component consists of digits is forced into numeric parsing. A valid title such as `1.2 Notes` or a nested path such as `1/Read` fails with `invalid numeric item path` even if its full title path exists; a root title `123` instead selects the *123rd* item in its section. This does not modify the wrong item when the user chooses a displayed numeric path, but makes documented title-path selection unreliable for common numbered coursework titles.
**Fix:** Interpret the selector as numeric only when **every** component matches a positive integer and the entire string has numeric-path syntax; otherwise attempt exact title/ID matching. Define and test the ambiguity policy for an all-digit title versus a displayed item number.

---

_Reviewed: 2026-09-30T09:54:07Z_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: deep_
