---
phase: 02-weighted-progress-and-subtasks
verified: 2026-09-30T15:50:46Z
status: human_needed
score: 16/16 must-haves verified
overrides_applied: 0
re_verification:
  previous_status: human_needed
  previous_score: 16/16
  gaps_closed:
    - "Hand-edited subtasks = [] now accepts CLI addition of its first child"
  gaps_remaining: []
  regressions: []
human_verification:
  - test: "Complete the nested study workflow in a disposable workspace"
    expected: "Nested title and section-local numbered paths are legible; rating and finishing leaves change the displayed subject/parent bars, while an explicit parent completion leaves child states visible and unchanged."
    why_human: "MVP user-flow legibility and interactive shell usability require a student's judgment."
  - test: "Hand-edit subject TOML in a real editor and exercise the four reviewed edge cases"
    expected: "Comments survive selective refresh and first-child insertion after subtasks = []; the parent's rating remains stored and its done state resets, the child inherits the rating; selector conflicts reject without mutation, last-child removal clears the old bar, and derived-done reopen directs the student to a child."
    why_human: "Real-editor and interactive-shell workflow and diagnostic clarity, including the empty-array fix, have not been approved by a student."
---

# Phase 2: Weighted progress and subtasks — Verification

**Goal:** As a FIT student, I want to split work into subtasks and see a weighted progress bar that does not misrepresent unrated work, so that I can track completed rated work without mistaking unrated work for progress.
**Status:** human_needed — implementation and automated checks pass; hands-on MVP acceptance is outstanding.
**Re-verification:** Yes — after `da9a590`. Previous `human_needed` report scored 16/16 but identified an empty-array hand-edit interoperability limit; that limit is now resolved in code. No Phase 2 student UAT approval is recorded. Phase 1 approval is not Phase 2 approval.

## User Flow Coverage

| Step | Expected | Codebase evidence | Status |
| --- | --- | --- | --- |
| Open CLI and select subject | Commands work from a subject-local TOML, including interactive shell | `src/cli.rs:200-216,233-316,420-422`; `tests/local_cli.rs:62-129` | VERIFIED in code; human walkthrough pending |
| Split work | Add and rediscover arbitrarily deep subtasks by title or section-scoped number, including after hand-editing `subtasks = []` | `manifest.rs:78-85,120-245,597-673`; `cli.rs:504-526,549-588,629-659`; `local_cli.rs:1175-1223,1225-1415,1679-1766` | VERIFIED in code; legibility pending |
| Rate and finish work | Target descendants; completed children roll parents up, explicit parent completion retains child fields | `manifest.rs:250-280,353-387,449-505`; `local_cli.rs:1769-1842,1914-2011` | VERIFIED in code |
| See truthful outcome | Subject/parent bars use completed rated leaf weight / rated leaf weight, count unrated leaves and distinguish no ratings from zero weight | `manifest.rs:302-423`; `cli.rs:169-179,381-400,549-620`; `local_cli.rs:1914-2049` | VERIFIED in code; real-shell presentation pending |

## Goal Achievement — Observable Truths

ROADMAP success criteria are checked independently of the plans. The 13 context decisions add detail; score is 3 roadmap criteria + 13 decisions, without counting duplicate plan wordings twice.

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | ROADMAP SC1: only rated subtasks replace a parent; all children done makes parent done | VERIFIED | `manifest.rs:250-280,353-387` recurses and folds leaves only; `local_cli.rs:1911-1976,1816-1842`. |
| 2 | ROADMAP SC2: completed/total rated weight, bar and unrated count alongside | VERIFIED | `manifest.rs:302-350,410-422`; `cli.rs:556-592`; `local_cli.rs:1914-1976` observes 4/10, 40%, unrated 1 in output and disk. |
| 3 | ROADMAP SC3: no rated contributors show not rated | VERIFIED | `manifest.rs:323-329`; `local_cli.rs:2014-2049` tests empty and unrated-only subjects separately from rated-zero work. |
| 4 | D-01: recursive not done / working / done rollup | VERIFIED | `manifest.rs:250-280`; `local_cli.rs:1769-1813` checks ancestor transitions through an intermediate node. |
| 5 | D-02: manual parent override counts leaves without changing descendants | VERIFIED | `manifest.rs:262-265,353-387,479-498`; `local_cli.rs:1979-2011` verifies effective 10/10 with unfinished stored leaf unchanged. |
| 6 | D-03: reopening clears explicit and legacy override; children retained | VERIFIED | `manifest.rs:479-505`; `manifest_roundtrip.rs:148-187`; purely derived-done parent now rejects a misleading reopen (`local_cli.rs:1816-1842`). |
| 7 | D-04: first child of done leaf resets its state | VERIFIED | `manifest.rs:617-672` treats absent, empty AoT and hand-edited empty array as first-child cases; `local_cli.rs:1175-1223` checks `done=true` → `false`, inherited rating 6 and unfinished child for `subtasks = []`; original creation tests also pass. |
| 8 | D-05: subject and each nonleaf have derived bars in TOML and CLI | VERIFIED | `manifest.rs:389-422`; `cli.rs:556-592,629-659`; `local_cli.rs:1914-1976,2132-2178`. |
| 9 | D-06: selected-subject refresh honors hand edits and preserves unrelated state | VERIFIED | `cli.rs:169-179,181-198,381-400,420-620`; `manifest.rs:282-300,645-672`; `local_cli.rs:1175-1223,2126-2259` checks unknown key, root comment, parent value comments, inline empty-array comment relocated to the first AoT header, neighbor isolation and no-op reread. Documented single-writer race is not resolved or required. |
| 10 | D-07: present zero differs from absent rating; zero denominator is honest | VERIFIED | `manifest.rs:102-110,323-330,369-386`; `local_cli.rs:2014-2049,2132-2178`. |
| 11 | D-08: unlimited nesting and only leaves contribute | VERIFIED | Recursive `validate_tree`, `completion_state`, `fold`, `update_parents`, `list_children`; four-level process tree `local_cli.rs:1263-1322`; inactive ancestor ratings `PROGRESS_TREE` at 1911. No artificial depth bound. |
| 12 | D-09: title path and dynamically numbered section-local selection | VERIFIED | `manifest.rs:112-220`; `cli.rs:557-587,629-655`; `local_cli.rs:1679-1766,1845-1861`. |
| 13 | D-10: sibling uniqueness with equal names in separate branches | VERIFIED | `manifest.rs:37-55,78-98,556-564,622-631`; `local_cli.rs:1324-1469`; `manifest_roundtrip.rs:128-145`. |
| 14 | D-11: first child's inherited rating unless explicitly set, parent's retained | VERIFIED | `manifest.rs:632-640`; `local_cli.rs:1472-1576` covers inherited zero and explicit 7. |
| 15 | D-12: root-only `.fpt.toml` last semester, created on selection | VERIFIED | `workspace.rs:5-50`; `cli.rs:233-254,264-269`; `local_cli.rs:62-129,161-214` checks absence before selection and exactly one preference key. |
| 16 | D-13: legacy preference untouched, ignored, not migrated | VERIFIED | Only workspace preference path is `workspace.rs:5`; malformed legacy fixture remains byte-identical and is ignored in `local_cli.rs:161-233`. `discovery.rs` merely excludes its name from untracked-file display; it does not load/migrate it. |

**Score: 16/16 code-verifiable truths.** No overrides; no Phase 2 requirement mapped without a plan. Human acceptance is still pending.

## Required Artifacts, Key Links, and Data Flow

| Artifact / link | L1/L2 and wiring | Data source / result |
| --- | --- | --- |
| `src/storage/manifest.rs` → `src/cli.rs` | Substantive recursive validation, selectors, checked fold/mutation; `add_subtask:612-672` accepts empty `subtasks` array and converts it to AoT while retaining inline comment; imported at `cli.rs:1` and called at `154-178,522-523,556,603-617` | Actual selected `<CODE>.toml` bytes via `load:21-57`, not static data; `save_progress` publishes only changed derived fields. VERIFIED. |
| `src/storage/workspace.rs` → shell/dispatcher | `cli.rs:236,250,265,309` calls actual preference read/write; `.fpt.toml` constant at `workspace.rs:5` | Selection and omitted-semester fallback use validated root preference. VERIFIED. |
| `tests/local_cli.rs`, `tests/manifest_roundtrip.rs` | Substantive process/disk assertions, Cargo integration targets actually ran | Real CLI subprocesses in isolated workspaces plus TOML parse/checked-write roundtrip. VERIFIED. |
| Selected subject → persisted bars / CLI render | `cli.rs:420-422` loads selected subject, all subject commands call `save_progress` (`426,430,490,523,546,556,609,617`) | `manifest.rs:410-422` reads authoritative ratings/done and writes root/nonleaf bars; stats printed at `cli.rs:438,525,592,611,619`; `list-subjects:381-400` computes in memory without writing. VERIFIED. |

The SDK reports 14/14 declared plan artifacts present/substantive, but reports four Rust CLI→manifest links unverified because it expects a literal file-path string in an import. The actual `use crate::storage::{..., manifest, workspace}` and calls above establish all four links manually; the fifth SDK link (`workspace.rs` → `.fpt.toml`) passes. This is not an orphaned module.

## Behavioral Checks and Review Fixes

| Check | Independent result | Status |
| --- | --- | --- |
| `cargo test --all-targets --locked` (re-verification) | Exit 0: 1 unit, 44 CLI process, 10 manifest roundtrip; 0 failed/ignored. 29 warnings from unrelated legacy logic/models. Lockfile unchanged. | PASS |
| `rustfmt --edition 2024 --check src/storage/manifest.rs tests/local_cli.rs` (re-verification) | Exit 0; no files formatted or edited. Previous verification checked all five Phase 2 Rust files. | PASS |
| `target/debug/fit-progress-tracker --help` | Exit 0; includes `add-subtask`, hierarchical selectors, rate/done, semester and root flags. | PASS |
| CR-01 conflicting ID/title | `manifest.rs:166-219` collects all matching ID/title paths and rejects ambiguity; `local_cli.rs:1580-1620` asserts no mutation and confirms explicit number/legacy ID work; commit `1a7aa09` exists. | VERIFIED |
| CR-02 last-child bar | `manifest.rs:389-407` removes leaf `progress`; `validate_tree:78-85` permits empty array; `local_cli.rs:2077-2129` tests absent/empty children, neighbor bytes, repeat-read. Commit `ca0cc34` exists. | VERIFIED |
| CR-03 derived-done reopen | `manifest.rs:479-488` rejects without override before save; `local_cli.rs:1816-1842` asserts unchanged bytes and reopening child succeeds. Commit `20b9014` exists. | VERIFIED |
| WR-01 numeric-looking titles | `manifest.rs:112-219` considers numeric and title candidates and rejects conflicts; `local_cli.rs:1623-1676` tests `1.2 Notes`, `1/Read`, all-digit collision. Commit `ae6df04` exists. | VERIFIED |
| WR-02 hand-edited empty child array (`da9a590`) | `manifest.rs:78-85` loads `subtasks = []` as a leaf; `612-672` accepts only an actually empty array or AoT, detects first child, inherits rating, resets parent done/override, converts to AoT, moves the inline value comment to the new first-child header and appends the child. `cli.rs:504-526` calls this method then refreshes/saves. `local_cli.rs:1175-1223` runs the real binary, parses the persisted result, asserts comments/unknown key, parent/child rating and done, successful reread and byte-stable second read. | VERIFIED |

The four fix commits each contain both implementation and regression-test changes; there is **no separate test-only RED commit for these four fixes**. The review-fix report's observed-RED assertion cannot be independently established from commit history. This is a process-evidence limit, not evidence that the tested current behavior fails. The five original plans do have separate test-first commits (`2fde7e6`, `c07043f`, `b7bc933`, `aeb27b9`, `a47932f`) before implementation commits. The draft `02-VALIDATION.md` still displays unchecked Wave 0/sign-off boxes; current executed tests above supersede its pre-implementation status but that document has not been signed off.

**Disconfirmation / limitations:** The new regression uses a root parent with `rating = 6`, `done = true`, one private field and inline comments; it does **not** separately exercise a nested parent's empty array, an explicitly rated first child following `subtasks = []`, or `done_override = true` on that hand-edited parent. The same recursive `table_at_mut`, first-child and conversion branches handle those shapes, while existing tests exercise explicit-rating and override behavior on ordinary trees; this is a test-coverage limit, not evidence of a broken path. All-digit item titles colliding with numbered selectors are deliberately rejected rather than silently mis-targeted. Checked compare/rename (`manifest.rs:724-738`) is not an interprocess lock; the accepted single-writer race remains out of scope. No `TBD`/`FIXME`/`XXX` was found in the two files changed by `da9a590`; no Phase 2 probe is declared (prior probe search found none).

## Requirements Coverage

| Requirement | Plans | Status | Evidence |
| --- | --- | --- | --- |
| DATA-04 | 01–05 | SATISFIED | Nested add/rate/done and parent states `manifest.rs:120-280,353-387,449-505,597-673`; empty-array CLI conversion `local_cli.rs:1175-1223`; other process coverage `local_cli.rs:1225-2011`. |
| PROG-03 | 03–05 | SATISFIED | Rated leaf numerator/denominator and unrated coverage `manifest.rs:302-423`; CLI/TOML assertions `local_cli.rs:1914-1976,2132-2178`. |
| PROG-04 | 03–05 | SATISFIED | No rated leaves vs zero rated weight `manifest.rs:323-330`; process assertions `local_cli.rs:2014-2049`. |

No orphaned Phase 2 requirement IDs. Import reconciliation in ROADMAP Phase 4 is deferred there; it is not substituted for this phase's manual TOML refresh.

## Human Verification Required

### 1. Student nested-progress walkthrough

**Test:** In a disposable root, create a subject/section, add a three-level task tree, use a displayed numeric path and a title path to rate/finish different leaves, then explicitly finish and reopen a parent in the interactive shell. Restart and list again.
**Expected:** Section-local numbers and title paths are understandable; progress shows rated completed/total and unrated count; child states remain intact across parent override/reopen and restart.
**Why human:** `02-VALIDATION.md:43-48` explicitly defers legibility and real-shell usability; process tests cannot judge presentation quality.

### 2. Real editor and reviewed-edge diagnostic walkthrough

**Test:** In a disposable subject, hand-edit a leaf rating/completion and comments and inspect refreshed bars and neighboring bytes. Set a completed rated parent's `subtasks = [] # planned work`, then add its first child with the CLI and inspect the TOML and listing. Try ID/title and numeric/title conflicts, deletion of the last child, and `done` on a purely derived-done parent.
**Expected:** Targeted bar refresh preserves unrelated edits/neighbor; first-child insertion works without manual AoT normalization, the parent keeps its rating and becomes unfinished, the child inherits its rating but starts unfinished, and the inline comment survives on the child header. Both conflicts fail without mutation; stale leaf bar disappears; derived-done parent directs reopening a child rather than falsely reporting `done=false`.
**Why human:** Student-facing diagnostics, real-editor and interactive-shell ergonomics, including the new empty-array fix, have not had Phase 2 student sign-off.

## Gaps Summary

No demonstrated blocker in the Phase 2 user-story path. All three roadmap criteria and D-01 through D-13 remain evidenced in source and passing tests. The prior empty-array interoperability limitation is closed by `da9a590`, independently checked in code and the 44-test CLI suite; targeted evidence does not establish every combination of manual fields. Pending real-shell/editor student acceptance makes the status `human_needed`, not `passed`. Unrelated dirty files, `.env` and the actual legacy preference were not read or edited; ROADMAP and REQUIREMENTS were read but not edited, STATE was not edited. Only this report was updated. No commit made.

---

_Verified: 2026-09-30T15:50:46Z — gsd-verifier_
