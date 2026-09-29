---
phase: 01-local-subjects-and-study-commands
verified: 2026-09-29T17:26:24Z
status: passed
score: 19/19 must-haves verified
overrides_applied: 0
re_verification:
  previous_status: human_needed
  previous_score: 19/19
  gaps_closed: []
  gaps_remaining: []
  regressions: []
---

# Phase 1: Local subjects and study commands — Verification

**Phase goal:** As a FIT student, I want to use the CLI to create semester/subject folders, add personal study items, and keep ratings and completion in subject-local TOML manifests, so that my study work survives restarts.
**Status:** passed — automated checks and both student-approved hands-on MVP checks support the scoped user story.
**Re-verification:** Yes — prior `human_needed` report had 19/19 verified; both pending UAT checks have now passed. No implementation gap was closed or overridden in this rerun.

Previously recorded `cli.rs` and `local_cli.rs` line ranges below are historical references from before commit `37bcfca`; the help fix inserted 21 lines in `cli.rs` and 20 lines in `local_cli.rs`. Explicitly updated re-verification references use current lines. The underlying command/storage paths were rechecked in the current source.

## User Flow Coverage

| Step | Expected | Evidence in implementation | Status |
| --- | --- | --- | --- |
| Open CLI / choose workspace and semester | `--root` or cwd; winter/summer selection, remembered across invocations | `src/main.rs:2`, `src/cli.rs:164-180,197-258`, `src/storage/workspace.rs:7-50`; process tests `tests/local_cli.rs:62-149,300-330` | VERIFIED |
| Create subject and section | Nested `YEAR/TERM/CODE-title/CODE.toml`; list by code | `src/cli.rs:289-363,377-390`, `src/storage/manifest.rs:10-17,120-134`; `tests/local_cli.rs:265-298,679-697` | VERIFIED |
| Add personal material | Note is a real Markdown file; task is fileless; selected pre-existing files require registration | `src/cli.rs:392-477`, `src/storage/discovery.rs:8-95`; `tests/local_cli.rs:679-903` | VERIFIED |
| Rate and complete | 1–10 CLI rating, item completion toggle, visible on listing | `src/cli.rs:478-514`, `src/storage/manifest.rs:44-99`; `tests/local_cli.rs:949-1033` | VERIFIED |
| Restart / keep study work | Each process and shell command rereads authoritative TOML; note bytes and hand edits retained | `src/cli.rs:151-163,395-396`, `src/storage/manifest.rs:19-42,228-245`; `tests/local_cli.rs:229-283,699-794,1013-1053`, `tests/manifest_roundtrip.rs:27-73`; `01-HUMAN-UAT.md:15-28` | VERIFIED; student walkthrough passed |

## Goal Achievement — Observable Truths

The three ROADMAP success criteria are included independently; plan truths add detail. The plan-04 help/reload truth is covered by criteria 3 and D-11 rather than double-counted.

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | ROADMAP SC1: create the example `IZP.toml` and note, then list subject/items | VERIFIED | `cli.rs:289-390,392-495`; `local_cli.rs:265-298,679-775` exercises separate create/add/list commands and checks actual note bytes. |
| 2 | ROADMAP SC2: add manual item, rate 1–10, mark done and see after restart | VERIFIED | `cli.rs:392-514`; `local_cli.rs:949-1033`; independently launched CLI processes read persisted TOML. |
| 3 | ROADMAP SC3: CLI help documents local create/list/add/rate/done | VERIFIED | `cli.rs:6-27,281-285` prints readable command list for `help` and `--help`; `local_cli.rs:209-227` verifies matching formatted output; reran `target/debug/fit-progress-tracker --help` successfully. |
| 4 | D-01: `--root` or cwd | VERIFIED | `cli.rs:164-176`; `local_cli.rs:300-330`. |
| 5 | D-02: nested year/term, winter and summer | VERIFIED | `workspace.rs:53-70`, `cli.rs:91-96,322-343`; `local_cli.rs:300-330`. |
| 6 | D-03: code-title folder and `<CODE>.toml` | VERIFIED | `cli.rs:309-320`; exact example asserted `local_cli.rs:265-298`. |
| 7 | D-04: `.toml` rather than `.meta` | VERIFIED | `cli.rs:120,317-319`; actual path asserted `local_cli.rs:265-298`. Import adapters are later phases. |
| 8 | Existing manifest/subject path not truncated by create | VERIFIED | `cli.rs:299-319`, `manifest.rs:218-226`; `local_cli.rs:295-298,620-644`. |
| 9 | D-05: choose note or fileless task, list both in section | VERIFIED | `cli.rs:392-455`, `manifest.rs:136-180`; `local_cli.rs:679-775`. |
| 10 | D-06: untracked hand-created files shown separately, registered selectively | VERIFIED | `discovery.rs:22-55,58-95`, `cli.rs:456-495`; `local_cli.rs:776-828`. Listing does not write. |
| 11 | D-07: fileless task distinct from missing linked file, retain record | VERIFIED | `discovery.rs:64-79`, `cli.rs:478-490`; `local_cli.rs:883-903,993-1033`. |
| 12 | D-11: reload TOML before each subject command, including shell | VERIFIED | `cli.rs:253,260-280,374-376` loads per dispatch; `local_cli.rs:209-263` edits a running shell's manifest. |
| 13 | D-12: malformed TOML reports path/location, stops command without changing it; missing links retain progress | VERIFIED | `manifest.rs:19-42`, `cli.rs:253-255`; `local_cli.rs:478-509,883-903,993-1059`. |
| 14 | D-13: preserve hand-added comments, ordering and unknown keys on rating/done | VERIFIED | `manifest.rs:70-79,81-99,231-245`; exact-string comparisons `manifest_roundtrip.rs:25-38,56-73`. |
| 15 | D-14: CLI 1–10; disk 0/>10 full value, negative invalid, absent unrated | VERIFIED | `cli.rs:487-503`, `manifest.rs:31-51`; `local_cli.rs:949-991`, `manifest_roundtrip.rs:40-54`. Weighted arithmetic belongs to Phase 2. |
| 16 | Item completion toggles across processes | VERIFIED | `manifest.rs:90-99`, `cli.rs:509-513`; `local_cli.rs:993-1033`. |
| 17 | D-08: select and switch active semester without exiting, subjects scoped by code | VERIFIED | `cli.rs:197-258,145-161`; `local_cli.rs:62-118`. |
| 18 | D-09: remember semester in workspace preference, not subject TOML | VERIFIED | `workspace.rs:5-50`, `cli.rs:200-219,228-235`; `local_cli.rs:94-117`. |
| 19 | D-10: shell prompts missing add/rate/done fields, one-shot accepts complete flags | VERIFIED | `cli.rs:44-66,245-253,260-280`; `local_cli.rs:153-207`. |

**Score: 19/19 verified in code/tests; 2/2 hands-on UAT checks approved by the student (`01-HUMAN-UAT.md:11-34`).** No failed must-have was overridden.

## Required Artifacts, Links and Data Flow

| Artifact | Exists/substantive | Wired and data source | Result |
| --- | --- | --- | --- |
| `src/main.rs`, `src/lib.rs`, `src/cli.rs` | Yes: executable entry, exported dispatcher, real handlers and shell | `main.rs:2` calls `cli::run`; dispatch calls storage and renders loaded records (`cli.rs:374-495`) | VERIFIED |
| `src/storage/manifest.rs` | Yes: parse, validate, field edits, publish/checked replace | Called by `cli.rs:130-142,319,375-380,407-513`; bytes from real `<CODE>.toml`, not a fixture in production | VERIFIED |
| `src/storage/discovery.rs` | Yes: recursive actual-file scan and missing/fileless classification | `cli.rs:458,479` consumes filesystem results, prints `TRACKED`/`MISSING`/`UNTRACKED` (`cli.rs:480-495`) | VERIFIED |
| `src/storage/workspace.rs` | Yes: validated semester preference and path rules | `cli.rs:91-95,200-235,329-339`; preference reread from workspace TOML | VERIFIED |
| `tests/local_cli.rs`, `tests/manifest_roundtrip.rs` | Yes: 23 process and 4 persistence tests actually executed | Cargo integration targets exercise production binary/library | VERIFIED |
| `src/legacy_tui_main.rs` | Exists, archived original TUI source as intended | Deliberately outside compilation, not a runtime feature; no missing link | VERIFIED for archival purpose |

The SDK artifact check passed 12/12 plan artifact declarations. Its key-link check reported 0/7 because it searched for literal target paths (`storage/manifest.rs`, etc.) rather than Rust module calls; manual trace above verifies all seven actual links: main→CLI, CLI→manifest (create/list, add/register, rate/done, shell), CLI→discovery, CLI→workspace. The shell stores only root/semester, not cached manifest documents. No hardcoded empty props or static data feed the CLI listings.

## Requirements Coverage

| ID | Plans | Status | Scope/evidence |
| --- | --- | --- | --- |
| DATA-01 | 01-01, 01-02, 01-03, 01-04 | SATISFIED for local subjects | Portable subject-local `<CODE>.toml` beside Markdown; `cli.rs:309-320,392-455`, `local_cli.rs:265-298,679-775`. Importing external subjects is explicitly Phases 3/6. |
| DATA-03 | 01-02, 01-04 | SATISFIED | Note and task, selected registration, untracked/missing handling; `local_cli.rs:679-903`. |
| PROG-01 | 01-03, 01-04 | SATISFIED for Phase 1 items | `manifest.rs:81-88`, `cli.rs:496-508`; subtask creation/handling specifically scheduled Phase 2. |
| PROG-02 | 01-03, 01-04 | SATISFIED for Phase 1 items | `manifest.rs:90-99`, `cli.rs:509-514`; subtasks scheduled Phase 2. |
| CLI-01 | 01-01, 01-02, 01-04 | SATISFIED | Subject/semester/section/item create/list, add, rate, done, shell and help: `cli.rs:6,197-520`. |

All five Phase 1 requirement IDs appear in plans; none is orphaned. Literal imported-subject and subtask clauses are not being represented as Phase 1 implementations: ROADMAP Phases 3/6 own imports; Phase 2 explicitly owns subtasks and weighted progress. D-14's future full-weight arithmetic is likewise not implemented here and is not required for this phase's user-story outcome.

## Behavioral Spot-Checks / Review Fixes

| Check | Observed result | Status |
| --- | --- | --- |
| `cargo test --all-targets` (re-verification) | Exit 0; 23/23 CLI integration and 4/4 TOML roundtrip tests pass; 0 unit tests. 27 warnings originate in legacy `src/logic` / `src/models`, not this CLI path. | PASS |
| `target/debug/fit-progress-tracker --help` (re-verification) | Exit 0; formatted multiline list includes local commands, root, shell and one-shot usage. `help`/`--help` parity is covered by `local_cli.rs:209-227`; fix present in commit `37bcfca` (`cli.rs:6-27,281-285`). | PASS |
| CR-02, commit `32da9bf` | `cli.rs:98-142` selects filename matching folder code and checks document code; `local_cli.rs:511-592` tests unrelated/malformed TOML, absent manifest and mismatches. Commit exists in git history. | VERIFIED |
| WR-01, commit `d6d49b8` | `cli.rs:325-340` filters year and directory types before safe-path validation; `local_cli.rs:332-358` tests unrelated and candidate symlinks during list/shell. | VERIFIED |
| WR-02, commit `9db66af` | `cli.rs:458-467` excludes only selected manifest path; `local_cli.rs:830-881` registers nested `extras/IZP.toml`, rejects root manifest. | VERIFIED |
| WR-03, commit `9ce4dc3` | `workspace.rs:83-101` collapses repeated separators, trims endings; `local_cli.rs:424-475` tests subject/section/note and unsafe input. | VERIFIED |

**Probe execution:** SKIPPED — no phase plan declares a probe and no Phase 1 conventional probe applies. No `<human-check>` block is deferred in the four plans.

## Disconfirmation / Scope Notes

- CR-01 remains real: `manifest.rs:228-245` compares then renames, so a second uncooperative writer could race between comparison and replacement. The plans and `01-RESEARCH.md:168-172,265-269` explicitly accept a single-writer Phase 1 boundary. The checked conflict test (`manifest_roundtrip.rs:40-54`) proves detection of changes *before* the final comparison, not concurrent compare/rename safety. This is a documented limitation, not a claim of concurrent editor support or a Phase 1 blocker under the scoped acceptance. Revisit if such support becomes a requirement.
- One potentially misleading test: `local_cli.rs:993-1033` exercises separate processes and edits between them; it does not establish crash/power-loss durability or a concurrent writer guarantee. Directory sync is attempted in `manifest.rs:241-245`; no crash injection test exists. Power-loss and multiprocess behavior are outside the stated Phase 1 acceptance.
- Error-path coverage exists for malformed TOML, missing item, snapshot conflict and failed path (`local_cli.rs:1035-1059` in the original report; `manifest_roundtrip.rs:40-85`); real editor/terminal clarity was subsequently approved by the student in `01-HUMAN-UAT.md`.
- Phase-modified CLI/storage/test files have no `TBD`, `FIXME`, `XXX`, placeholder or empty-handler markers. Pre-existing unrelated compiler warnings were not treated as Phase 1 debt. No in-scope blocker or orphaned runtime artifact found.
- `.planning/ROADMAP.md`, `.planning/STATE.md`, `Cargo.toml`, TUI source and examples were already dirty at verification start; none was edited here. The requested verification report may be ignored by the repository's Markdown ignore rule; it is present on disk and intentionally not committed.

## Human Verification — Approved

**Student confirmation:** `01-HUMAN-UAT.md:11-34` records 2 total, 2 passed, 0 issues, 0 pending, 0 skipped and 0 blocked, after the help-format feedback was fixed in commit `37bcfca`. This is user-supplied hands-on acceptance, not a claim that automated tests reproduced the editor experience.

### 1. Complete the student CLI flow

**Test:** In a disposable root, create `2026-2027/winter/IZP-Introduction-to-Programming`, add a section, add a note and a task, rate an item and run `done`; exit, reopen, list subject/items and inspect the Markdown file.
**Expected:** The exact folder/manifest and note exist, the item remains rated and done after restart, and help/prompts are understandable.
**Why human:** MVP user-story walkthrough and interactive usability cannot be established by process tests alone.
**Result:** PASSED — student confirmed the full CLI create/add/rate/done/restart walkthrough and the reformatted help/prompts (`01-HUMAN-UAT.md:11-17`).

### 2. Use a real text editor between shell commands

**Test:** While the shell is open, hand-edit `<CODE>.toml` to add an unknown field/comment and edit the Markdown note; list/rate/done again. Optionally introduce malformed TOML and repair it.
**Expected:** New edits appear on the next command; comment/field/note content stays; malformed input identifies file and location without destroying work, and the shell permits retry.
**Why human:** Verifies actual editor interaction and diagnostic clarity in the student's environment.
**Result:** PASSED — student confirmed real editor changes between shell commands, including preservation and malformed-TOML recovery (`01-HUMAN-UAT.md:19-21`).

## Gaps Summary

No Phase 1 scoped implementation gaps remain. The student approved both hands-on checks, and the help-feedback fix is present and regression-tested. CR-01 remains a documented **single-writer limitation**, not a solved concurrency guarantee: the final byte comparison and rename in `manifest.rs:238-241` can race with an uncooperative second writer (`01-REVIEW-FIX.md:54-56`).

---

_Re-verified: 2026-09-29T17:26:24Z — gsd-verifier; no commit made._
