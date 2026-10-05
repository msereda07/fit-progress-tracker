---
phase: 04
slug: safe-re-import
status: revision-review-pending
nyquist_compliant: false
wave_0_complete: false
created: 2026-10-05
---

# Phase 4 — Validation Strategy

Final D-13 plan/task ownership below. **Planned**, not new product evidence. Original
04-01 execution recorded two compiled CLI REDs and one blocking semantic failure;
those tests exist in executor worktree, not completed product behavior. No
Cargo/login/personal acceptance ran during planner revision. Prior checker approval
applies to pre-D-13 plans; revised independent review PENDING. Wave 0/Plan 01 remains
incomplete. Standard execute-phase atomic task/SUMMARY commits on isolated execution
branches authorized; no planner staging/commits/install.

## Commands and Evidence Rules

All commands below run at repository root with `TMPDIR=/tmp/opencode` and
`cargo test --locked`. Use existing harness, no new framework/dependencies.

| Suite gate | Exact command |
|---|---|
| Semantic/storage | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_storage --test moodle_markdown` |
| Saved/shared/CLI | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_import --test moodle_live_publish --test moodle_live_cli` |
| Adapter | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_saved --test moodle_live_dom --test moodle_live` |
| Internal transport/CLI | `TMPDIR=/tmp/opencode cargo test --locked --lib should_` |
| Full final gate | `TMPDIR=/tmp/opencode cargo test --locked --all-targets` |

Each task runs named filters then owning full quick suites. Wave 1 requires revised
probe/full Markdown GREEN plus two revised compiled CLI REDs; do not demand all
quick gates GREEN while intentional REDs are owned by 04-02. Wave 2 makes both
CLI controls GREEN; thereafter every wave runs all four quick gates.
Full final gate after 04-09. Default ignored
browser/personal tests stay ignored: never `--ignored`. Runtime is not measured;
executor records actual durations rather than claiming compile+suite under 60s.

For a table below entry `suite::case`, its exact command is
`TMPDIR=/tmp/opencode cargo test --locked --test suite case -- --exact`.
For `lib::case`, command is
`TMPDIR=/tmp/opencode cargo test --locked --lib case` (unique suffix filter for
module-qualified names). **Each listed filter must select exactly 1 test**, not
zero; table-driven assertions cover its variants. Commands are also expanded in
the owning PLAN `<verify><automated>` elements. Test-first RED means compiled
behavior assertion failure, not compilation failure. 04-01-01 intentionally RED
until 04-02-01 makes the same case GREEN. Independent characterization tests may
initially pass; record honestly rather than invent RED.

## Final Task → Suite → Threat Map

Unless noted below, new cases PLANNED/MISSING. Three 04-01 filters exist in
read-only executor worktree with ORIGINAL recorded failures; revised D-13
expectations/full corpus PENDING, not GREEN.

| Final task ID | Owning named cases (1 selected each) | Mandatory assertions | Threat owners |
|---|---|---|---|
| 04-01-01 | moodle_import::should_phase04_legacy_refresh_cli; moodle_import::should_phase04_linkonly_target_cli | Recorded REDs amended: retained first text/target/fragment changes Changed; identical lossy title legacy Unknown with frozen success; first unverified reconciliation then exact repeat; distinct fresh kind/Label/lang/ID matrix RED | T-04-01-BASE, T-04-01-HIST, T-04-02-BASE |
| 04-01-02 | moodle_markdown::should_phase04_semantic_probe | Actual emitted identical LinkOnly/Label collision and language/ID losses Unknown; fresh source-bearing known Same/Changed; independent old proof/retained differences; full syntax/meaning/transport/privacy/resource corpus | T-04-01-SEM, T-04-01-HIST, T-04-01-LOSS |
| 04-02-01 | moodle_storage::should_phase04_source_observation_parity; moodle_storage::should_phase04_content_matrix; moodle_storage::should_phase04_unverified_baselines; rerun moodle_import::should_phase04_legacy_refresh_cli; moodle_import::should_phase04_linkonly_target_cli; moodle_markdown::should_phase04_semantic_probe | Six filters 1 each: production full two-lane parity/codec/binding; complete fresh sidecars/known next captures incl equal-display attrs; exact edits/reviews/A-B-A; legacy candidates never success on repeat/ack; revised gate GREEN BEFORE edits, CLI GREEN by completion | T-04-02-PATH, T-04-02-BASE, T-04-02-HIST, T-04-02-LOSS, T-04-02-REV |
| 04-02-02 | moodle_storage::should_phase04_recovery_matrix; moodle_live_publish::should_phase04_retained_bytes_are_not_observations | Retry/restore/relink not content; edited recovery sibling; old deletion+changed source restoration; retained bytes not fresh evidence | T-04-02-REC |
| 04-03-01 | moodle_storage::should_phase04_organisation_policy | Frozen paths, conditional logical move, personal association/title collision, legacy policy, content+move | T-04-03-MOVE |
| 04-03-02 | moodle_import::should_phase04_root_organisation_cli; rerun moodle_import::should_phase04_linkonly_target_cli | Fresh known rename/reorder/move organisation; targets/authored Label/lang/anchors content; lossy legacy Unknown freezes success despite observed organisation; retained links | T-04-03-ROOT, T-04-03-HIST |
| 04-04-01 | moodle_saved::should_phase04_saved_scope_matrix | Full/shallow/empty/truncated/duplicate/lazy/pagination/unsupported local fixture builders; original guards; omitted/ambiguous/invalid; independent owner-bound detail authority/complete-empty | T-04-04-ABS, T-04-04-CONT |
| 04-04-02 | moodle_live_dom::should_phase04_owner_bound_scope_matrix | Verified full-section modules, rejected-context isolation, inline/detail and repeated summaries; accepted partial detail positive but content unverified | T-04-04-OWN, T-04-04-CONT |
| 04-10-01 | moodle_storage::should_phase04_scope_reconciliation | All possible destination/alternative scopes, legacy, dependent absence, positive alias precedence, optional scope/owner/type enum no-write rejection | T-04-10-ABS, T-04-10-LOAD |
| 04-10-02 | moodle_import::should_phase04_missing_return_cli | Saved complete absence, shallow sibling move, failed-byte return/simultaneous update, retained normal work and independent leaf totals | T-04-10-ABS, T-04-10-STATE |
| 04-11-01 | moodle_import::should_phase04_saved_detail_authority_cli | Actual saved complete→incomplete empty/short/missing-container→complete; clean/edited exact prior bytes/path/version/all baselines/reviews; no false update; complete-empty, first-partial Unknown, positive return and independent success | T-04-11-DETAIL, T-04-11-BASE |
| 04-11-02 | moodle_live_publish::should_phase04_partial_root_retains_content | Entire root/baselines/reviews retained; independent complete artifacts; later full real change; Complete empty and first-partial authority, both material modes | T-04-11-ROOT, T-04-11-BASE |
| 04-05-01 | lib::should_phase04_live_scope_matrix; moodle_live::should_phase04_registry_expansion_is_selected | Actual collector depth/budget/expiry/rejected/failed pages preserve positives and independent complete scopes; selected registry expansion only | T-04-05-ABS, T-04-05-OWN, T-04-05-PRIV |
| 04-05-02 | moodle_live_publish::should_phase04_live_presence_failure; lib::should_phase04_live_detail_authority | Listed 403/404/alias return; actual internal collect_with→finish complete→accepted incomplete→complete and first-partial/Complete empty, exact retention/no false review, later change and independent success; root retention | T-04-05-OWN, T-04-05-ABS, T-04-05-CONT |
| 04-06-01 | moodle_storage::should_phase04_review_targets; moodle_storage::should_phase04_optional_schema_safety | Per-work/artifact/review root/support/bulk conflict exclusion; old conflict; optional types/owner/path/semantic envelope/authority binding; legacy absence; ack/repeat cannot adopt or clear Unknown/candidates | T-04-06-ACK, T-04-06-PATH, T-04-06-ADOPT |
| 04-06-02 | moodle_import::should_phase04_review_ack_cli; moodle_live_cli::should_phase04_manifest_addressing | Per-item clean ack independently of bulk; individual conflict; explicit arbitrary manifest/prefs bypass/exclusivity; shell reload/help; normal badges and progress; sidecar exclusions | T-04-06-ACK, T-04-06-ADDR, T-04-06-DISP |
| 04-07-01 | moodle_markdown::should_phase04_diff_roles | Labeled source-only vs local conflict roles, paths, Markdown/code/link/Unicode hunks, terminal control safety | T-04-07-TERM |
| 04-07-02 | moodle_markdown::should_phase04_diff_limits | Byte/line/cell/output ±1, huge/adversarial/invalid UTF-8/control input, checked overflow/allocations, explicit fallback | T-04-07-DOS, T-04-07-TERM |
| 04-08-01 | moodle_import::should_phase04_saved_summary_once; lib::should_phase04_publish_summary_before_partial_error | Committed summary once, explicit count units/source+stage dedup, old pending/root/support attention, shared report before live partial Err and protected checks retained | T-04-08-REPORT, T-04-08-TERM |
| 04-08-02 | moodle_import::should_phase04_review_diff_cli | Exact old/published version display plus bound typed attr explanation for equal Markdown; Unknown preview not upstream/conflict proof; binary fallback, total bounded reads/output | T-04-08-DIFF, T-04-08-HIST, T-04-08-TERM, T-04-08-READ |
| 04-09-01 | moodle_import::should_phase04_saved_acceptance | Independent subprocess/state/file/link/leaf/sidecar oracles all D-01..D-13; actual legacy loss Unknown/non-adoption, fresh complete observations known | T-04-09-ACCEPT, T-04-09-HIST, T-04-09-PRIV |
| 04-09-02 | lib::should_phase04_live_acceptance; lib::should_phase04_checked_write_orphan_retry; full final gate | Independent collector/trusted stages/dispatch full/partial/status/sidecar binding; D-13 fresh Known/legacy Unknown; deterministic sidecar/manifest failure and orphan retry no adoption/phantom review | T-04-09-ORPH, T-04-09-ACCEPT, T-04-09-HIST, T-04-09-OWN, T-04-09-PRIV |

## Compatibility and Acceptance Boundaries

- D-13 historical bytes compare before incoming upserts. Actual ambiguous authorship
  and lost language/anchors Unknown even on byte repeat. Independently retained
  useful-text/code-body/target first differences Changed; Same requires complete
  old proof (or observed binary equality), not absence of loss marker. First
  unverified fact may reconcile once with history/work exact; identical repeat
  converges. No incoming/manual kind/alias bootstrap.
- Fresh typed corpus retains source_kind/authored roles/code language/exact text,
  heading IDs/anchors/order BEFORE sanitizer/htmd. Markdown is historical partial
  and display/parity evidence, NOT sole fresh comparator. Complete fresh empty and
  absence are known; next complete captures must not stay Unknown. Entire escaped
  punctuation/Unicode/backtick/link/list/table/media/transport matrix required.
- Lost/corrupt/unreadable/unsupported baselines cannot prove historical equality.
  Preserve successful paths/history/state; visibly remain comparison-unverified,
  with separate non-authoritative candidate when useful. Never claim clean update
  or quiet baseline reset. Unsafe metadata types/paths are command errors, not an
  unverified bypass; future valid semantic versions remain explicitly unverified.
- Parser cannot recover absent history. No new deps approved; distinct bounded
  syntax failure requires narrow authorization/audit before installation. Revised
  complete probe/full Markdown GREEN required before Plan 02 publisher edits.
- Unknown candidate comparisons dedup only, never successful history. Ack/repeat/
  organisation/return cannot adopt candidates or advance successful baselines.
- Complete scope certification is conservative for supported markup, not a
  universal Moodle/theme exhaustiveness claim. Unknown theme/shallow/partial
  scope warns and retains last source status. Positive observations remain valid.
- Root partial policy retains entire prior root artifact/baselines while processing
  independent complete artifacts/scopes. No shorter authoritative baseline; first
  partial root explicitly unverified. Later full comparison cannot invent history.
- Activity-detail authority is owner-bound and independent of positive presence
  and DetailFiles inventory. Accepted incomplete Some(empty/short) retains prior
  complete paths/full bytes/all baselines/reviews. Positively Complete empty is a
  genuine content observation. First partial root/detail is explicitly unverified;
  later complete uses Unknown/candidate preservation, not invented historical
  change or silent baseline promotion. Exact saved and actual internal-live
  sequence tests above high-blocking. Original probe RAN/BLOCKED; revised gate
  UNMET/PENDING (not run by planner), Plan 01 incomplete.
- Source movement/aliases require owner-bound evidence and possible destination
  coverage. Old membership alone is not exhaustive. Positive return clears factual
  missing even if detail/file fails; ack never clears missing.

## Resource/Security Gates

Contextual **OWASP ASVS 5.0.0 level-1 applicability**, not certification:
V1 Encoding and Sanitization; V2 Validation and Business Logic; V5 File Handling;
V8 Authorization (selected-source owner boundary); V14 Data Protection;
V16 Security Logging and Error Handling. V6 Authentication/V7 Session Management,
V11 Cryptography/V12 Secure Communication are inherited unchanged, not new auth
or crypto work. No invented compliance IDs or web-only role/account requirements.

Each PLAN has owner-bound STRIDE IDs and exact test mitigation mapping above.
Additional D-13 owners: 04-04-01/02 T-04-04-LOSS selected source attributes/privacy;
04-05-02 T-04-05-LOSS actual live fresh known/legacy Unknown; 04-11-01/02
T-04-11-HIST no partial/legacy completeness inference. Existing named filters,
1 selected each. Machine decision gate must find literal D-13 in must_haves truths
(01/02/03/06/08/09), with HIST/LOSS/ADOPT test owners explicit.
**High-severity failures block dependent plans and phase sign-off:** false absence
or source return, foreign owner/alias, false clean comparison, path/symlink escape,
file/state loss, bulk conflict clearing, phantom review/success after failed
publication/manifest commit, secret disclosure, active terminal controls,
unbounded diff read/work/output, wrong comparison labels, production test bypass.
Tests must assert outputs/state/files and refusal-before-mutation, not mock calls.

Display-only ceilings: 256 KiB/input, 2000 lines/input, 250000 checked LCS cells,
200 output diff lines/32 KiB **per invocation**, three context lines. Labels/notices
included. File reads max+1 before decoding; invalid UTF-8/binary/missing/oversize
shows bounded unavailable reason and paths. Full artifacts are never truncated.
Single-writer checked replacement is inherited, not a claimed multiwriter or
files+TOML transaction. Safe orphan bytes must remain intact through retry.
Separate semantic bounds: 10 MiB fragment/aggregate/legacy Markdown, 32 MiB codec,
10000 blocks, 100000 tokens including organisation, depth 128, text/code 1 MiB,
URL 16384 bytes, anchor/ID 4096 bytes, language 128 bytes. Probe/parity test ±1;
overflow all-or-Unknown ResourceLimit, never truncated Known or stored files.

## Independent Acceptance and Isolation

04-09 uses owned directories under /tmp/opencode, separate capture/output trees,
Drop cleanup and sanitized repo fixtures only. Saved acceptance invokes actual
binary; live acceptance uses cfg(test) internal HTTP/trusted stages and actual
collector/publisher/CLI dispatch, not a browser subprocess or forged StagedFile.
No real SSO, personal destinations, credential/.env or browser-store reads.

Independent oracles directly parse TOML, snapshot bytes/IDs/history/review/source
facts, fold rated leaves including zero/>10/unrated/done overrides and resolve
percent-decoded contained relative links/known anchors. Do not derive expected
answers using production semantic/reconciliation/progress helpers. Optional human
readability check occurs after automated proof; it does not substitute for tests
or reopen the closed Phase 3 protected-access gate.

## Planning Structural Checks

Historical Revision 1 actually executed at repository root: `gsd-sdk query
frontmatter.validate PATH --schema plan` and `gsd-sdk query
verify.plan-structure PATH` for every 04-01 through 04-11 PLAN.
All 11 frontmatter checks returned valid=true/missing=[]; all 11 structure checks
returned valid=true/errors=[]/warnings=[]. Every plan has 2 tasks (22 total).
Self-review covers exact signatures/fields, read_first/automated/done/acceptance
criteria, nonempty MOOD-03/04 requirements, all D-01..D-12 and research coverage,
threat/test ownership and serialized shared writers. These are structural results,
not product tests or independent checker approval. No cargo command ran here.

| Final wave | Plans | Owning tasks sampled | Dependencies |
|---|---|---|---|
| 1 | 04-01 | 2/2 | none; probe GREEN precondition for publisher edits |
| 2 | 04-02 | 2/2 | 04-01 |
| 3 | 04-03 | 2/2 | 04-02 |
| 4 | 04-04 | 2/2 | 04-03 |
| 5 | 04-10 | 2/2 | 04-04 |
| 6 | 04-11 | 2/2 | 04-10 |
| 7 | 04-05 | 2/2 | 04-11 |
| 8 | 04-06,04-07 | 4/4 | 04-05; disjoint file ownership |
| 9 | 04-08 | 2/2 | 04-06,04-07 |
| 10 | 04-09 | 2/2 | 04-08 |

All 22 tasks have named automated filters, requiring exactly one selected test
per filter; every three-task window meets static sampling. Test names are planned
and MISSING until owning task creates them. Old 04-04-03 no longer exists: root
retention is 04-11-02; reconciliation from old 04-04-02 is 04-10-01/02. Four former
refresh fixture paths are replaced by local full/shallow/empty/truncated builders
in saved_scope_matrix; no case removed. New scope_reconciliation and detail
authority filters have explicit owners above. B1/B2 high failures block dependents.
Research design resolutions are recorded; empirical semantic proof stays UNMET.
Actual SDK metadata audit also passed: all dependencies exist and point to earlier
waves; every overlapping files_modified writer has a transitive dependency path;
all requirements arrays are nonempty. Same-wave 04-06/07 are disjoint. No graph or
product files were read/written by this operational check.

SDK environment limitations: state.load and generic verify/frontmatter.extract
fallbacks could not locate packaged core.cjs/gsd-tools.cjs. STATE.md was read
directly; native per-plan validators above succeeded. No independent checker agent
was spawned by the planner itself. The orchestrator subsequently ran a fresh
independent checker: `04-REVIEW.md` records VERIFICATION PASSED for all eleven
plans and twenty-two tasks, with zero blockers/warnings. The machine decision
coverage gate then passed 12/12. That approval is historical, NOT D-13 approval.
Current nyquist_compliant=false until independent revised review; wave_0_complete
remains false. Revised empirical gate UNMET; recorded old failure is preserved.

## Sign-Off

- [x] Every D-01..D-13/inherited/delegated/research-risk item has an owning task.
- [x] Exact final plan/task IDs, suites/commands/counts and threats mapped.
- [x] Every task has automated verification; missing new cases owned before change.
- [x] Compatibility gate precedes publisher changes; no implicit dependency approval.
- [x] Default ignored tests/no personal login policy retained.
- [x] D-13 final structural validators rerun and results recorded below.
- [ ] Independent revised plan review approves Nyquist map.
- [ ] Wave 0 behavioral cases implemented/proved (`wave_0_complete` then true).
- [ ] All owning suites/independent acceptance executed GREEN.

**Approval:** Prior pre-D-13 review historical only; revised independent review and
product gate/sign-off pending. No new execution success claimed.

## Recorded checkpoint and continuation

Read-only evidence from owned worktree 04-01-SUMMARY: approved baseline 312f9b5,
task01 bd0584a compiled REDs 1 each (0.33s/0.21s), experiment 8c3518a semantic
filter 1 FAILED (0.03s), Markdown 9 pass/1 fail, other scoped 24 pass/1 ignored.
Checkpoint SUMMARY 8a0d562 status blocked, requirements-completed empty, 0/11 plans
complete. Remaining corpus NOT proved. These are executor-recorded test runtimes,
not fresh planner runs or build-time estimates. Do not remove original evidence.

After independent revised review, continue standard `/gsd-execute-phase 4` at
existing owned branch/worktree checkpoint, explicitly read primary revised plans,
amend two test-only CLI controls and execute full revised semantic probe (1 GREEN)
then full Markdown GREEN. CLI controls remain compiled RED until Plan 02. Update
owned summary with actual revised outcomes; only then unblock publisher edits.

## D-13 final structural validation — actually run by planner

After final PLAN edits, ran BOTH commands for each 04-01 through 04-11:
`gsd-sdk query frontmatter.validate PATH --schema plan` and
`gsd-sdk query verify.plan-structure PATH`.
Results: 11/11 frontmatter valid=true/missing=[], 11/11 structure
valid=true/errors=[]/warnings=[], two tasks each (22 total). MOOD-03/MOOD-04
requirements remain nonempty/covered; unchanged dependencies yield ten waves
above with disjoint 04-06/07 writers. Literal must_haves truth inspection covers
D-01..D-13; this is self-review, not a rerun of orchestrator machine decision
checker or independent approval. New source_observation_parity filter requires
exactly 1 selected in Plan02; no new tasks/waves added.

SDK init.plan-phase 4 succeeded; state.load failed (packaged core.cjs unavailable),
so primary STATE.md read directly. No install/workaround or shared-state edit.
No Cargo execution, Git operation, product/test/Cargo edit or executor-worktree
write by planner. Revised empirical and independent review gates remain PENDING.
