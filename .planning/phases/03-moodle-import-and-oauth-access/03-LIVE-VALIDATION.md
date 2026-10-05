---
phase: 03
slug: moodle-import-and-oauth-access
status: actual-live-automation-passed-human-artifact-review-pending
nyquist_compliant: false
wave_0_complete: false
created: 2026-10-04
---

# Live Moodle validation and source coverage

Supplement only. `03-VALIDATION.md` and summaries 03-01–04 retain the saved evidence (83 passed, one ignored acceptance; real copied IAL acceptance passed separately). No new tests/browser/network execution has occurred during this planning pass. Warm test feedback target <60 seconds; cold Cargo resolution/build and interactive login are separately measured, not promised under that bound.

## Native execution evidence — 03-05/06

2026-10-04: HTTP/browser primitives are implemented and fixture-verified. Fresh
all-targets run: **109 passed, 2 ignored**. HTTP unit/public tests: 13 + 2; browser
unit/public tests: 9 + 2. Unit suite completed in 2.78 seconds; final warm compile
2.40 seconds. Std-only fake browser, controlled HTTP/WS servers and lifecycle cases
run without actual Chrome or credentials. New dependent live suites do not exist yet.

Independent review fixes verified with regressions: mislabeled login/XML HTML and
legitimate file examples; conflicting SVG/PDF/ZIP/HTML evidence; cumulative redirect,
body/control and trickled CDP deadlines; waiting-output failure; retained profile when
shutdown is unconfirmed. Final targeted reviewer closed all identified issues.

Real `should_prove_real_ial_session` exists. Run with
`TMPDIR=/tmp/opencode` so both owned Chrome profile and file staging remain beneath
the approved temporary area. No subject publication occurs in this gate. Fixture
proof does not certify LIVE-04; 03-08 onward remains blocked until actual proof.

Actual 03-07 attempt: the command ran with TMPDIR=/tmp/opencode, Chrome/CDP started,
then `browser: login-timeout` after 602.31 seconds. No protected HTTP course or file
was reached. No owned fpt-session profile remained in the inspected temporary
parent. The student's actual SSO/page outcome is not known; confirmation is pending.
See `03-07-CHECKPOINT.md`. This failed actual gate is recorded separately from the
109 passing automated tests and must not be presented as live authorization success.

Successful fresh retry supersedes that attempt: **1 passed in 21.54 seconds**,
`course=verified`, `pdf_bytes=1370677 protected=true protection_warning=false`,
`cleanup=complete`. The student confirmed the login. 03-07 is complete and 03-08
onward is unblocked. Final real local import/reimport/selection 03-13 is pending.

Strict per-task TDD certification stays false: first API scaffolds failed compilation
for absent modules, while later policy/review regressions demonstrated behavioral
RED/GREEN. Full-phase validation scaffold and final live acceptance remain pending.

## Task graph / ownership

Native 03-08–12 are implemented, preserving saved behavior. Fresh full suite:
137 passed, 3 ignored. Useful type/endpoint binding, known-section href ownership,
identical-success recovery and retained old-note link regressions failed before
fixes and now pass; independent targeted reviewer ran 29 tests and closed the four
identified issues. Actual 03-13 temporary import/reimport/restoration and deployed
selection/human artifact review remain pending. Summaries record scope/deviations.

Completed: 03-01 wave 1; 03-02/03-03 wave 2; 03-04 wave 3. New waves continue those values, not restart completed plans.

| Plan | Wave | Needs | Creates / automated feedback | Checkpoint |
|---|---:|---|---|---|
| 03-05 | 4 | completed 03-04 | HTTP/session/stage primitives, exact Cargo additions; moodle_http + import::http unit tests | no |
| 03-06 | 5 | 03-05 | owned CDP browser/cookie handoff + ignored actual proof harness; moodle_browser + import::browser tests | no |
| 03-07 | 6 | 03-06 | real course/PDF session evidence, permission to continue dependent live work | blocking human-verify |
| 03-08 | 7 | 03-07, completed 03-01/03-03/03-04 | reusable string DOM + concrete shared model/publication entry; moodle_live_dom + saved regressions | no |
| 03-09 | 8 | 03-08, completed 03-02/03-04 | source-proven sequential publication; moodle_live_publish + saved tests | no |
| 03-10 | 8 | 03-08, 03-07 | bounded one-course collector; moodle_live + import::live tests | no |
| 03-11 | 9 | 03-09,03-10 | explicit URL CLI end-to-end; moodle_live_cli + fake-browser process test | no |
| 03-12 | 10 | 03-11 | authenticated term/single-course selection; moodle_frontpage + live CLI | no |
| 03-13 | 11 | 03-12 | actual temporary one-course import/reimport evidence | blocking human-verify |

Only 03-09/10 share a wave: 09 owns saved.rs/storage/import.rs/markdown.rs/publication tests; 10 owns live.rs/mod.rs/collector tests. No shared writes. Checkpoint-only plans deliberately contain one task, isolating human gates from implementation.

## Verification map

Every new executable task creates its tests before implementation. Use definitions and concrete seed snippets in `03-LIVE-CONTRACTS.md`; no production unimplemented functions or auth stubs.

| Task | Automated command | Required observable assertion |
|---|---|---|
| 05.1 | `cargo test --locked --test moodle_http` | URL/code/limit errors static; cookie path/expiry/origin scoped |
| 05.2 | `cargo test --locked --lib import::http` | redirect per-hop policy, DNS address pinning, fake external cookies absent, MIME/magic, streamed oversized/interrupted body removes partial stage |
| 06.1 | `cargo test --locked --lib import::browser` | envelope/session ID, events/flood/timeout/close, exact owned loopback endpoints |
| 06.2 | `cargo test --locked --test moodle_browser --test browser_session` | fake child/profile cleanup, cookie domain/path/expiry, actual test ignored by default |
| 07.1 | `cargo test --locked --test browser_session should_prove_real_ial_session -- --ignored --exact --nocapture` | student login; actual course302503 and protected PDF magic; anonymous control denied; cleanup + redacted evidence |
| 08.1 | `cargo test --locked --test moodle_live_dom --test moodle_saved` | string parser explicit URL, data-id/cmid/course/type binds, assignment/root files |
| 08.2 | `cargo test --locked --test moodle_import --test moodle_markdown --test moodle_storage` | existing saved entry via shared publication, no manufactured live capture/local scan |
| 09.1 | `cargo test --locked --test moodle_live_publish && cargo test --locked --lib import::saved` | exact external URL->stage provenance, different same-basename file refused, direct summary file single work, failure retains source |
| 09.2 | `cargo test --locked --test moodle_live_publish --test moodle_import --test moodle_storage --test moodle_markdown && cargo test --locked --lib import::saved` | edited/noop/version/restore/aliases/cycles/manifest conflict, sequential file loads |
| 10.1 | `cargo test --locked --lib import::live` | page traversal depths0/1/2,100page/10MiB budgets, membership/type checks |
| 10.2 | `cargo test --locked --test moodle_live` | mixed binary/public failures continue; zero protected => partial; expiry stops auth fetches |
| 11.1 | `cargo test --locked --test moodle_live_cli && cargo test --locked --lib cli::` | real CLI rejects conflicting flags before browser; fake child lifecycle/error; cfg(test) whole-pipeline success |
| 11.2 | `cargo test --locked --test moodle_live_cli --test local_cli --test manifest_roundtrip --test moodle_import && cargo test --locked --lib cli::` | partial/non-success, cancellation/redaction/progress isolation; saved options unchanged |
| 12.1 | `cargo test --locked --test moodle_frontpage` | real scoped term card selectors; digit codes; unsafe/course duplicates handled |
| 12.2 | `cargo test --locked --test moodle_live_cli --test moodle_frontpage --test local_cli && cargo test --locked --lib cli::` | one choice active semester mismatch, Czech CODE-title, duplicate code/EOF, no bulk |
| 13.1 | `cargo test --locked --all-targets` plus ignored `should_import_and_reimport_real_ial` | full automated regression then genuine actual import/reimport, human artifact inspection |

For filtered `--lib` commands confirm selected test count >0; for --exact commands exactly one. Record RED/GREEN counts/durations in new SUMMARYs; do not alter saved strict-TDD history. Fixtures bind loopback only under cfg(test) internal constructors, no production permissive network/reset flags. Every listener/child has termination deadlines, only owned dirs cleaned.

## Early real-session gate (03-07)

Future execution command: `cargo test --locked --test browser_session should_prove_real_ial_session -- --ignored --exact --nocapture`.

Test uses actual BrowserSession/MoodleSession under `/tmp/opencode`, selected course `https://moodle.vut.cz/course/view.php?id=302503`, attachment `https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf?forcedownload=1`. Student logs in/MFA ONLY in dedicated window; no passwords pasted into CLI. Anonymous control must not retrieve accepted course/PDF. Authenticated course must match selected context; actual file nonempty `%PDF-` completed bytes. Output only `moodle_course=verified`, `moodle_file=verified bytes=N`, `anonymous_control=denied`, `cleanup=complete` or safe failed stage. No raw responses/HTML/cookies/profile logs. Profile and downloaded PDF removed, no subject publication. Failure/cancellation/expiry blocks 03-08 onward; mock success/browser launch does not count. If site route changed, report missing protected evidence and request a verified course-linked replacement, never guess token/ID.

## Final real acceptance (03-13)

Execution evidence, 2026-10-04:
- `should_import_and_reimport_real_ial`: exactly 1 actual test passed in 114.41s,
  three new student SSO sessions, genuine CLI imports, annotations/comments/subtasks/
  manual state preserved, removed PDF restored and all local links checked.
- `should_select_real_ial_into_active_local_semester`: exactly 1 actual test passed
  in 42.73s; observed current winter term/IAL card selected through CLI prompts into
  an owned local summer semester, exactly one subject and no `.fpt.toml` write.
- Retained subjects: `/tmp/opencode/fpt-moodle-376914-0/IAL-subject` and
  `/tmp/opencode/fpt-moodle-382408-0/2026-2027/summer/IAL-Algoritmy`.
- Student artifact/Obsidian visual review is **pending**, not assumed from SSO login.
  See 03-13-SUMMARY. Full phase closure waits for that human checkpoint.

Harness `tests/browser_session.rs::should_import_and_reimport_real_ial` added by 03-11. Command: `cargo test --locked --test browser_session should_import_and_reimport_real_ial -- --ignored --exact --nocapture`.

It allocates owned `/tmp/opencode/fpt-live-acceptance-<unique>` destination, runs real explicit CLI command with IAL URL/depth1, verifies protected control/actual bytes and valid local relative links. Edit an imported note with a recognizable annotation; add personal TOML field/comment, rating/done/subtask and manual item via actual storage/CLI helpers; snapshot full output after edits. Reimport with fresh owned browser login; same upstream means no new work/version and annotations/state intact, changed real upstream may legitimately version but never erase personal bytes/state. Test deterministic change/version/no-op in fixture tests, not by assuming upstream froze. Delete one tracked downloaded file in TEMP output and third import restores same path/state. Student opens generated Markdown, verifies useful Czech text and portable targets; scans sanitized evidence, not auth state. Acceptance temp subject may remain for review with an explicit printed path, but browser profiles/staging must be removed. Original subject tree never destination. Record actual protected count/failure count/relative artifact paths/status, not account data. Phase cannot complete until both real gates pass.

## Multi-source coverage audit

Approved design/context supersede old research OAuth-only restriction, old package proposal (serde/sha2/dotenvy), ten-redirect suggestion and consolidation-only layout. These are explicit supersessions, not unplanned omissions. IFJ login capture remains negative; genuine IAL saved acceptance is recorded in completed plans.

| Source | ID / item | Plans | Status / note |
|---|---|---|---|
| GOAL | saved + one authenticated course locally usable | completed01–04;05–13 | COVERED; real gates pending execution |
| REQ | DATA-02 | completed02–04;08–12 | COVERED stable sources/relative paths |
| REQ | MOOD-01 | completed01–04;08–09 | COVERED saved regression preserved |
| REQ | MOOD-02 |05,09–11,13| COVERED all direct files, visible failures |
| REQ | LIVE-04 |05–07,10–13| COVERED browser/session and actual protected proof |
| CONTEXT | D-01,D-02 |12| COVERED authenticated term->one course, active semester/code |
| CONTEXT | D-03,D-04 |05–07| COVERED secret ban; historical OAuth probe already recorded; browser supersession honored |
| CONTEXT | D-05,D-06 |completed01–04;08–10| COVERED useful types/single work, layout updated by D14 |
| CONTEXT | D-07 |08,10,11| COVERED selected course verified/depth |
| CONTEXT | D-08,D-09 |05,09–11,13| COVERED public/protected mixed files, failures, live blocked without protected file |
| CONTEXT | D-10,D-11,D-12,D-13 |completed02–04;09,11,13| COVERED state/identity/collision/version/restore |
| CONTEXT | D-14,D-15,D-16 |completed01–04;08–09,13| COVERED scraper/htmd, approved saved behavior/local links/input preservation |
| CONTEXT | D-17,D-18,D-19 |05–13| COVERED browser brought forward, no password/state leak, shared adapters/no bulk |
| RESEARCH | Responsibility map/DOM not regex/shared model |08–12| COVERED actual saved code informs contracts |
| RESEARCH | Source URLs/functional queries/aliases/single work |08–09| COVERED no filename/hash guesses |
| RESEARCH | Byte baseline/versions/checked writes/partial failure |completed02–04;09,11| COVERED exact bytes instead of superseded hash crate |
| RESEARCH | MIME/error purpose/extensionless/media candidates |05,08,10| COVERED transport validation not extension-only |
| RESEARCH | Finite budgets/streaming/disk/cycle limits |05,09–10| COVERED approved5redirects/512MiB/10MiB/100pages |
| RESEARCH | Credential separation/per-hop URL/DNS pinning/TLS/path safety |05–06,09| COVERED STRIDE implementation/test maps |
| RESEARCH | Grouped frontpage and Czech filesystem code/title |12| COVERED actual selectors/active destination |
| RESEARCH | Test harness/real protected controls/redacted evidence |05–07,10–13| COVERED no mocks replace acceptance |
| RESEARCH | Dependency legitimacy |05–06| COVERED user-approved exact design additions; review actual lockfile transitives; no fabricated slopcheck verdict |

Exclusions: missing-source reconciliation/conflict UI Phase4, recursive external HTML Phase5, bulk semester Phase6. No requirements moved or silently deferred. No blockers to writing plans; actual browser-to-HTTP access remains unverified and deliberately gates implementation.

## Planning-only structural checks

Executed SDK `frontmatter.validate --schema plan` and `verify.plan-structure` for every new plan03-05–13: all valid, no missing fields, errors or warnings. Seven implementation plans have two tasks each; two isolated blocking checkpoint plans have one task each. Requirement frontmatter is nonempty throughout; parallel09/10 file ownership is disjoint. Total16 new tasks across8 new execution waves, continuing completedwaves1–3.

SDK `state.load` failed because its GSD core.cjs was unavailable; STATE.md was read directly. `history-digest` succeeded; completed03-01–04 summaries and actual saved code supplied the authoritative implementation context. This does not block plan validators or authorize installation of another SDK/package.

Intentional format/decomposition deviations: GSD locations/frontmatter/XML override skill docs defaults; user-required early browser/HTTP proof precedes shared-pipeline refactoring rather than an initial fullimport E2E. Actual integration gates are isolated checkpoint plans. No executed saved plans, existing validation, ROADMAP or STATE rewritten. No product/test commands, dependencies, browser launch, authenticated requests, secret reads or git mutations performed by planning.
