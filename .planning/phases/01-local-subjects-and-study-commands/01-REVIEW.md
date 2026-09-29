---
phase: 01-local-subjects-and-study-commands
reviewed: 2026-09-29T15:40:59Z
depth: deep
files_reviewed: 9
files_reviewed_list:
  - src/main.rs
  - src/lib.rs
  - src/cli.rs
  - src/storage/mod.rs
  - src/storage/workspace.rs
  - src/storage/manifest.rs
  - src/storage/discovery.rs
  - tests/local_cli.rs
  - tests/manifest_roundtrip.rs
findings:
  critical: 2
  warning: 3
  info: 0
  total: 5
status: findings
---

# Phase 1: Code Review Report

**Reviewed:** 2026-09-29T15:40:59Z
**Depth:** deep
**Files Reviewed:** 9
**Status:** findings

## Summary

Reviewed the Phase 1 CLI/TOML path against `881b6cc..HEAD`, the Phase 1 context and acceptance criteria. The 17 CLI and 4 manifest integration tests pass. The findings below concern newly implemented files only; pre-existing dirty TUI/Cargo/examples changes were not attributed to this phase.

## Narrative Findings (AI reviewer)

## Critical Issues

### CR-01 [BLOCKER]: Checked replacement can erase another writer's manifest edit

**File:** `src/storage/manifest.rs:231-241` (callers: `src/cli.rs:355,417,450,481,487`; `src/storage/workspace.rs:48`)
**Issue:** The second byte comparison and `rename` are separate operations. Reproducible interleaving: writer A loads `IZP.toml` and prepares a rating; A's comparison at line 238 sees the old bytes; writer B saves a new note/hand edit to `IZP.toml`; A renames its old-derived temporary file over B's version at line 241. Both commands can report success, but B's work is lost. This is explicitly acknowledged in the code and plan, yet conflicts with the requirement to preserve student edits. Existing conflict tests change the file *before* the comparison and cannot catch this case.
**Fix:** Serialize writers with an exclusive lock held across load, mutation, comparison and replacement; if external editors must be supported without the lock, use a versioned compare-and-swap publication scheme and retry/reject on conflict. Add an interleaving test in which the second writer publishes after A's last check.

### CR-02 [BLOCKER]: An unrelated TOML file prevents subject operations or is mistaken for a manifest

**File:** `src/cli.rs:98-115,126-138,275-283`
**Issue:** `subject_manifests` treats *every* direct `.toml` file in *every* semester subject directory as a subject manifest. To reproduce: create `IZP-Intro/IZP.toml`, then put `IZP-Intro/settings.toml` containing ordinary settings or invalid TOML. `list-subjects`, `rate --subject IZP` and even `create-subject --code IFJ` parse `settings.toml` and fail. If a directory contains only `settings.toml` with `code = "IZP"` and an item, `selected_manifest` instead selects that unrelated file, and `done`/`rate` modifies it. Subject folders explicitly contain user-created material; a `.toml` note must not become the authoritative manifest.
**Fix:** Discover only `<CODE>.toml` files matching validated subject-folder codes, and check that the document's `code` matches the filename and directory code before selecting or mutating it. Leave other TOML files to file discovery.

## Warnings

### WR-01 [WARNING]: An unrelated symlink anywhere under the workspace aborts semester discovery

**File:** `src/cli.rs:302-306`
**Issue:** `list-semesters` calls `safe_path` on every root entry before determining whether it is an academic-year directory. For example, with the default cwd as root, a normal `latest -> 2026-2027` symlink alongside a valid `2026-2027/winter` makes `list-semesters` fail; shell startup calls `list-semesters` at line 176 and exits before the student can choose the valid semester. This is not an attempted traversal: the symlink is never used as a semester.
**Fix:** Filter entries by the academic-year naming rule and directory type before checking the candidate year/term paths; skip unrelated or symlink entries rather than aborting discovery.

### WR-02 [WARNING]: Registration rejects legitimate nested files named like the subject manifest

**File:** `src/cli.rs:440-442`
**Issue:** The second condition compares only basenames. `register --path extras/IZP.toml` fails even if `extras/IZP.toml` is a regular student file distinct from the real root-level `IZP.toml`. The requirement permits registering selected files from section/subdirectories and excludes only the subject's actual manifest.
**Fix:** Remove the `file.file_name() == path.file_name()` condition; equality with the selected manifest's full path is sufficient after `relative_file` validation.

### WR-03 [WARNING]: Common titles with repeated separators fail instead of producing a slug

**File:** `src/storage/workspace.rs:83-92`
**Issue:** `slug("Week  One")`, `slug("Week--One")`, or a title ending in a space returns `title contains unsafe characters`: after the first separator the next one falls through to `Err`. This blocks `create-subject`, `add-section`, and note creation for otherwise safe human-entered titles, even though the slug builder already tries to collapse separators and trim trailing `-`.
**Fix:** Treat additional separators as no-ops when `result` is empty or already ends in `-`; trim the final separator and reject only an otherwise empty slug or genuinely unsafe characters.

---

_Reviewed: 2026-09-29T15:40:59Z_
_Reviewer: the agent (gsd-code-reviewer)_
_Depth: deep_
