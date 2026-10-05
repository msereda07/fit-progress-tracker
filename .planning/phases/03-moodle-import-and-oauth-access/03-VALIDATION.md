---
phase: 03
slug: moodle-import-and-oauth-access
status: validated-saved-slice
nyquist_compliant: false
wave_0_complete: true
created: 2026-10-02
---

# Phase 3 saved-HTML slice — Validation Strategy

Status: **saved-slice automation passed**. The planning strategy below is retained as historical intent. Actual test names and results in this execution record supersede its prescribed names and pending scaffold labels. Full Phase 3/live validation remains pending.

## Execution evidence

- `cargo test --locked --all-targets`: 83 passed, 1 ignored (real-input acceptance).
- Explicit `acceptance_should_import_copied_real_ial`: 1 passed, output retained at
  `/tmp/fpt-moodle-94257-0/IAL-3.md` with `IAL.toml` beside it.
- `moodle_saved`: 4 tests; `moodle_storage`: 4; `moodle_markdown`: 9;
  `moodle_import`: 11 normal process tests plus the separately run acceptance.
- Existing local_cli 44, manifest_roundtrip 10 and library progress test 1 passed.
- Final warm all-targets finished compilation in 2.97 seconds; process tests took
  0.72 seconds. Real copied acceptance took 1.24 seconds on the final successful run.
- Targeted rustfmt and git diff whitespace checks passed. Legacy library emits
  29 existing warnings; no warning-free build claim.
- Independent review findings were reproduced/fixed with behavioral regressions;
  targeted final reviewer found no important remaining issues.

Actual case mapping:

| Planned task | Executed suite / coverage |
|---|---|
| 01.1 | Exact approved parser/converter pins compile in final all-targets |
| 01.2–3 | moodle_saved: genuine course/IDs, login/code errors, table-driven missing/contradictory/unknown context, ambiguous captures |
| 02.1–2 | moodle_storage: source state/comments, no-clobber versions/edit no-op/restoration, unsafe paths, symlinks and checked editor conflict |
| 03.1–2 | moodle_markdown: content, encoded relative links, scope/ambiguity/subpaths, external files, emitted anchors, cycles and nested headings |
| 04.1–2 | moodle_import: CLI/preferences, preserved state, alias transitions/conflicts, source disappearance, destination-only downloads, malformed metadata, transport-query identity, cycle/version convergence, unreferenced material and restoration |

Test-first deviations: the first end-to-end process case demonstrated behavioral
RED before wiring, while initial parser/storage/renderer cases failed compilation
for missing modules. Later bugfix cases demonstrated behavioral RED/GREEN. Therefore
`nyquist_compliant` stays false rather than falsely certifying strict planned
per-task TDD and every prescribed exact test name. Scaffolds and saved-slice
automation are complete. User Obsidian UI inspection and live proof remain separate.

## Scope and infrastructure

| Property | Contract |
|---|---|
| Framework | Rust built-in test harness and std-only process/filesystem fixtures |
| Config | Cargo.toml / Cargo.lock; no added test framework |
| Existing suites | tests/local_cli.rs, tests/manifest_roundtrip.rs |
| Planned suites | tests/moodle_saved.rs, tests/moodle_storage.rs, tests/moodle_markdown.rs, tests/moodle_import.rs |
| Quick regression | `cargo test --locked --test manifest_roundtrip --test local_cli` |
| Saved-slice sweep (after all four test files exist) | `cargo test --locked --test moodle_saved --test moodle_storage --test moodle_markdown --test moodle_import --test local_cli --test manifest_roundtrip` |
| Final regression | `cargo test --locked --all-targets` |
| Feedback expectation | Focused warm command target under 30 seconds, maximum target under 60 seconds; not measured yet. Cold dependency resolution/build is separately reported, not promised under 60 seconds. |

Only DATA-02, saved-input MOOD-01 and local-reuse/copy MOOD-02 are sampled here. Live/network downloads, OAuth, protected-page/file proof and tests/moodle_http.rs are **outside this approved slice**. Full MOOD-02 and LIVE-04 remain pending; offline results cannot unblock Phase 3.

## Sampling and RED/GREEN feedback

- Before each behavior implementation, create its real test/fixture, compile declarations if needed, and run the focused command to observe a behavioral RED. Compile failures or zero selected tests do not count as RED/GREEN evidence.
- After every task, run its exact verification command below. No task commits are authorized; sampling is task-based, not commit-based.
- After wave 1 run moodle_saved plus the existing quick regression. After wave 2 run moodle_saved, moodle_storage and moodle_markdown plus existing regression. After wave 3 run the saved-slice sweep and all-targets.
- Check the test harness reports at least one selected test for every filter; for exact new regression commands it must report exactly one. Record command, selected test count, outcome and duration in the corresponding plan SUMMARY during authorized execution.
- Report actual failures and observed latency. If a warm command exceeds 60 seconds, keep the full regression and add a narrower named-case feedback command; do not drop behavioral checks or claim the target was met.
- Do not change compliance/status fields to green until scaffolds, task verification and required slice acceptance have execution evidence. No watch mode, sleeps/race-based tests, production reset hooks or tests against original personal destinations.

## Per-task verification map — all nine tasks

Every command is an execution instruction, not a reported result. New suite files currently do not exist. Configuration-only 01.1 uses compilation; all other tasks add test-first assertions in their owning suite.

| Task | Plan / wave | Requirements | Threat / secure behavior | Type | Exact automated command | Test file / status |
|---|---|---|---|---|---|---|
| 03-01-01 | 01 / 1 | DATA-02, MOOD-01 | T-03-SC: approved exact pins, ordinary lockfile inspection; no new permission gates | Compile/contracts | `cargo check --locked --lib` | Cargo/lib exist; pending |
| 03-01-02 | 01 / 1 | DATA-02, MOOD-01 | T-03-01-S/I: genuine context, login rejection, sanitized source URLs, no writes | Parser integration | `cargo test --locked --test moodle_saved course_` | tests/moodle_saved.rs; scaffold pending |
| 03-01-03 | 01 / 1 | DATA-02, MOOD-01 | T-03-01-T/D: body course marker required, known module, bounded scan, no symlinks | Parser/filesystem + regression | `cargo test --locked --test moodle_saved && cargo test --locked --test manifest_roundtrip --test local_cli` | moodle_saved pending; legacy suites exist |
| 03-02-01 | 02 / 2 | DATA-02, MOOD-01, MOOD-02 local | T-03-02-E/R: metadata/path/owner validation, one work, comments/state preserved | TOML/filesystem + regression | `cargo test --locked --test moodle_storage metadata_ && cargo test --locked --test manifest_roundtrip --test local_cli` | tests/moodle_storage.rs pending; legacy suites exist |
| 03-02-02 | 02 / 2 | DATA-02, MOOD-01, MOOD-02 local | T-03-02-T/T2: no clobber, immutable baselines, restore/version/no-op, checked edit conflict | Filesystem state machine | `cargo test --locked --test moodle_storage && cargo test --locked --test manifest_roundtrip --test local_cli` | moodle_storage pending; legacy suites exist |
| 03-03-01 | 03 / 2 | DATA-02, MOOD-01, MOOD-02 local | T-03-03-I/E: scoped content, encoded portable links; all intra-cycle/self edges source-only, acyclic edges local | Renderer/policy integration | `cargo test --locked --test moodle_markdown render_` | tests/moodle_markdown.rs; scaffold pending |
| 03-03-02 | 03 / 2 | DATA-02, MOOD-01, MOOD-02 local | T-03-03-T/S: owner-scoped unique matching, no global aliases/symlinks/invented references | Matching/filesystem | `cargo test --locked --test moodle_markdown && cargo test --locked --test moodle_saved` | moodle_markdown/moodle_saved pending |
| 03-04-01 | 04 / 3 | DATA-02, MOOD-01, MOOD-02 local | T-03-04-T/S: explicit destination, preflight no writes, only successful paths, honest offline report | Real child-process | `cargo test --locked --test moodle_import happy_ && cargo test --locked --test moodle_import invalid_` | tests/moodle_import.rs; scaffold pending |
| 03-04-02 | 04 / 3 | DATA-02, MOOD-01, MOOD-02 local | T-03-04-T/D/T2: user-state preservation, cycle convergence, original tree intact, no fabricated self-study source | Process/filesystem + regression | `cargo test --locked --test moodle_import && cargo test --locked --test local_cli --test manifest_roundtrip --test moodle_saved --test moodle_storage --test moodle_markdown` | new suites pending; legacy suites exist; ignored acceptance separate below |

## Required focused regression names

All names below are prescribed new tests, not existing/passing claims. Marker negatives are independent mutations of the accepted fixture; keep the source link, reject detail/files, emit the exact diagnostic and preserve input bytes.

| Behavior | Exact focused command | Required evidence |
|---|---|---|
| Known module, missing body marker | `cargo test --locked --test moodle_saved capture_should_reject_missing_course_marker_for_known_module -- --exact` | `missing-course-context`; navigation/filename does not repair membership |
| Contradicted course | `cargo test --locked --test moodle_saved capture_should_reject_contradicted_course_marker -- --exact` | `foreign-course`; known cmid does not override course-999 |
| Unknown module | `cargo test --locked --test moodle_saved capture_should_reject_unknown_module -- --exact` | `unknown-module`; course marker alone does not authorize module |
| All intra-cycle edges | `cargo test --locked --test moodle_markdown render_should_keep_all_intra_cycle_edges_online -- --exact` | Both directions of root/activity and activity/activity, even with verified old targets |
| Self-edge | `cargo test --locked --test moodle_markdown render_should_keep_self_edge_online -- --exact` | Original sanitized source URL, cycle diagnostic |
| Acyclic localization | `cargo test --locked --test moodle_markdown render_should_localize_acyclic_edges -- --exact` | Actual verified relative links, including edge leaving cyclic component |
| Unreferenced material not matched | `cargo test --locked --test moodle_markdown match_should_ignore_unreferenced_self_study_pdf -- --exact` | No FileReference/map entry or changed bytes; referenced lecture positives still match |
| Root/activity convergence | `cargo test --locked --test moodle_import cycle_should_stabilize_root_activity -- --exact` | First -> repeat -> upstream change -> repeat; exact tree/manifest equality on repeats |
| Activity/activity convergence | `cargo test --locked --test moodle_import cycle_should_stabilize_activity_activity -- --exact` | Same four-run sequence; root outside component localizes, intra-cycle URLs stay online |
| Self-cycle convergence | `cargo test --locked --test moodle_import cycle_should_stabilize_self_edge -- --exact` | Same sequence; no repeated version cascade |
| Acyclic version control | `cargo test --locked --test moodle_import should_stabilize_after_activity_version_changes_root_links -- --exact` | Root local links follow actual final path and next identical import is byte/tree no-op |
| Unreferenced PDF preservation | `cargo test --locked --test moodle_import should_preserve_unreferenced_self_study_pdf -- --exact` | Same-tree bytes intact; separate output does not copy/register it; exactly three referenced lecture file rows |

For all process convergence tests, snapshot every regular destination path and byte sequence, including authoritative TOML, histories and baselines; there must be no leaked owned temporary files. Verify current note local targets by single percent-decoding and resolving from the note parent; every local target must exist safely under destination. Also assert retained IDs/user state and deterministic visible diagnostics, not just matching file counts.

## Wave 0 / test-first prerequisites — pending

Scaffolding is integrated into existing owning tasks, not an additional implementation plan or execution now:

- [ ] 03-01.1 compiles shared contracts and exact approved dependencies after authorization.
- [ ] 03-01.2 creates tests/moodle_saved.rs and course/login sanitized fixtures before parser behavior; 03-01.3 adds sibling fixtures and the three marker regressions.
- [ ] 03-02.1 creates tests/moodle_storage.rs and std-only isolated FixtureDir before upserts/validation; 03-02.2 adds publication branches.
- [ ] 03-03.1 creates tests/moodle_markdown.rs before conversion/cycle policy; 03-03.2 adds matching/unreferenced-material cases.
- [ ] 03-04.1 creates tests/moodle_import.rs real-process harness before CLI wiring; 03-04.2 adds all convergence and copied-acceptance assertions.
- [ ] No framework install, HTTP fixture, live session, credential read or OAuth probe is required/authorized for this slice.

## Ignored copied-input acceptance — pending authorized execution

Command: `cargo test --locked --test moodle_import acceptance_should_import_copied_real_ial -- --ignored --exact --nocapture`.

Use `#[ignore = "requires read-only local IAL collection; runs only against temp copy"]`. This test must allocate its own temporary directory, copy only regular files/directories from the supplied tree, skip symlinks, and import only against the copy. Never pass the original tree as destination. Preserve the allocated acceptance copy for optional visual review; ordinary automated tests clean up only their allocated directories.

Input: `/home/msd/uni/3sem/Algoritmy(IAL_26-27Z)/Kurz_ Algoritmy (IAL 26_27Z) _ E-LEARNING VUT.html`.

Assert five sections, twelve topics, Czech educational/assignment text, three referenced lecture PDFs and valid generated/local links. Check the copied empty personal IAL.md survives unchanged and the importer allocates a distinct root. Snapshot the entire original tree before/after. Compare copied `Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf` to its original bytes before import, after import and after repeat. It remains unreferenced user material: no invented Moodle URL, FileReference, artifact association or progress row. Its presence in the copy proves harness copying/preservation, not importer discovery. Repeat import must preserve exact output tree bytes.

Default moodle_import suite does not run this ignored test. Missing local input is an explicitly reported acceptance prerequisite, not a passing result or reason to test against the original destination. This gate does not substitute for the separate full-phase live/protected-file gate.

## Human review after automation

The only visual check is 03-04 Task 2's end-of-slice human-check: open Markdown in the printed retained temporary acceptance copy and inspect Czech section/topic order, inline homework brief, nested notes and portable links. Automated content/link assertions remain mandatory. No blocking package decision or auth checkpoint is introduced.

## Validation sign-off — pending execution

- [x] All nine tasks mapped to exact automated commands; no three consecutive tasks lack feedback.
- [x] Four suite scaffolds assigned to their test-first owner tasks; no extra framework required.
- [x] Focused cycle, marker, unreferenced-PDF and ignored copied-input cases prescribed.
- [ ] Behavioral RED/GREEN evidence and nonzero selected-test counts recorded.
- [ ] Warm feedback durations measured and target met or narrower sampling added.
- [ ] Saved-slice sweep, all-targets and ignored copied-input acceptance pass.
- [ ] Visual review outcome recorded separately from automated results.
- [ ] Set nyquist_compliant/wave_0_complete only after execution evidence, not during planning.

Approval/status: **saved-slice automation passed; historical strict-TDD checklist not fully certified**. Full Phase 3 is not complete.
