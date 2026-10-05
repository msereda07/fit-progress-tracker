# Phase 4 — Independent D-13 Compatibility Revision Review

## VERIFICATION PASSED

**Reviewed:** 2026-10-05, independent review of the revised primary plans.
**Phase:** 04 Safe re-import
**Plans checked:** 11; 22 tasks; 10 waves.
**Findings:** 0 BLOCKER, 0 WARNING.
**Disposition:** Revised plans pass pre-execution review. This is not empirical gate completion, product verification, or phase completion. **Phase 4 remains 0/11 complete.**

The previous quota-failed dispatch supplied no review evidence. This report replaces the historical pre-D-13 approval after independently reading the revised contracts and the actual blocked experiment.

## Scope and actual evidence

Read AGENTS.md, PROJECT.md, ROADMAP.md, REQUIREMENTS.md, config.json, primary Phase 4 CONTEXT (D-01 through D-13), .continue-here.md, COMPATIBILITY-REVISION, the complete RESEARCH and PATTERNS documents, all eleven PLANs, VALIDATION, SOURCE-AUDIT, and the prior REVIEW. Loaded the required GSD gates, planning-thinking and checker-calibration references, plus testing and minimal-solution skills. Project skill discovery found no SKILL.md under either .claude/skills or .agents/skills.

Read-only inspection of `/tmp/opencode/fpt-04-01` covered tests/support/semantic_probe.rs, tests/moodle_markdown.rs, the Phase 4 controls/helper in tests/moodle_import.rs, and the committed 04-01-SUMMARY.md. Relevant primary source inspection covered normalized records, renderer/sanitizer, root/detail extraction, shared note publication and storage history/publication/loading.

No Cargo command, behavioral test, application, login, credential/browser-store or personal-data inspection ran. No Git operation or executor-worktree write occurred. The only repository write in this review is this primary 04-REVIEW.md. Product, tests, dependencies, shared state and roadmap remain untouched. Atomic isolated executor task/SUMMARY commits are the current execution protocol; that does not authorize planner/reviewer Git mutation.

## Structural checks actually executed

At the primary repository root:

```sh
gsd-sdk query init.phase-op 4
gsd-sdk query phase.list-plans 4
for n in 01 02 03 04 05 06 07 08 09 10 11; do
  gsd-sdk query frontmatter.validate ".planning/phases/04-safe-re-import/04-$n-PLAN.md" --schema plan
  gsd-sdk query verify.plan-structure ".planning/phases/04-safe-re-import/04-$n-PLAN.md"
done
```

Results: **11/11** frontmatter checks returned valid=true and missing=[]; **11/11** structure checks returned valid=true, errors=[], warnings=[]. Each plan has two tasks with Files, Action, Verify and Done.

Also executed SDK plan.task-structure and frontmatter.get queries through a read-only Python/subprocess metadata audit for every plan. Extracted must_haves, requirements, dependencies and declared files. Assertions passed for nonempty truths/artifacts/key_links and requirement arrays, both roadmap requirements, all dependency references, acyclicity, exact wave assignments and transitive serialization of every overlapping file writer. Literal D-ID extraction from must_haves.truths passed **13/13: D-01 through D-13**, individually, not by crediting a range expression. Total tasks asserted: 22.

A scoped `rg -c` element-count check returned eight matching lines per plan (two task, read_first, automated and acceptance_criteria elements apiece, confirmed by prose inspection). A second count search found no watch flags or literal `<automated>MISSING` elements; its no-match exit is expected, not a behavioral failure. Read-first inputs and test ownership were reviewed, not inferred from schema validity alone.

## D-13: sound and non-vacuous compatibility boundary

### Historical loss is real; the old approval is superseded

The owned experiment asserts actual render_course OLD byte equality for generated empty-inline LinkOnly versus authored Label linked h3 (moodle_markdown.rs:49–71), and actual NEW equality after their different title/text edits (72–77). The preliminary probe correctly returns Unknown, then fails the contradictory mandatory Known assertion (78–90). Its generic activity Known result is not evidence of complete historical attributes. The remaining promised corpus was not proved.

The recorded SUMMARY reports the two exact compiled CLI REDs, one selected blocking semantic failure, nine existing Markdown passes and 24 other scoped passes/one ignored test. Those are historical executor results, not reruns here. SUMMARY status is blocked and requirements-completed is empty; its existence cannot complete Plan 01.

Primary markdown.rs:253–292 retains only ol.start among generic supported-tag attributes, losing code language and heading IDs before conversion. render_course:342–354 distinguishes Label fragment content from generated headings; render_activity:365–377 has a separately generated scaffold. The selected normalized fragments still retain markup for forward extraction (moodle.rs:487–511,649–671). A new parser cannot recover facts absent from old bytes.

### Revised proof requirements actually address the failure

Plan 01 tasks 01/02 require both actual legacy title comparisons to be Unknown, missing old language/anchor facts to be Unknown, and incoming/manual kind or swapped/foreign proof to be refused. They preserve the existing Label target-plus-title Changed control rather than weakening it to title-only Unknown. The first useful assignment-body change, code-body difference and independently aligned meaningful target/fragment differences remain required Changed cases. Partial equality cannot become full Same.

The fresh lane reads current kind and selected DOM before sanitizer/htmd. It must prove generated rename Same, authored Label text/link Changed, meaningful generated targets/fragments Changed, code-language and authored-anchor presence/value changes Changed even with equal rendered Markdown, and exact known repeats Same. Formatting and organisation controls coexist with ordered payload/list/table/code/link preservation, transport qualifications, privacy sentinels and resource-limit cases. Unconditional Unknown cannot pass this matrix.

Plan 01 remains test-only. Its complete revised probe and full Markdown suite must be GREEN before ANY Plan 02 publisher edit. The two CLI controls remain compiled behavioral REDs until Plan 02; compilation failure or zero selection cannot satisfy either gate. Plan 02 independently ports the algorithm and owns production source_observation_parity, codec/storage matrices and both saved CLI controls. Later saved/internal-live acceptance uses independent persisted-state/file oracles, not the prototype or production comparator as its expected-result oracle.

### Exact production handoff is coherent

Plan 02 is the canonical contract referenced by subsequent plans. It owns StudyObservation/StudyBlock/typed tokens, partial LegacyEvidence, private historical proof loading, observe_note, project_legacy, compare_legacy and compare_known. Old and new targets qualify independently; url_key/local mappings do not establish semantic equality. Generated labels/positions/associations are organisation, while authored payload order, labels, language, anchors and targets remain meaningful.

Assessment uses the ORIGINAL validated historical document before title/URL/alias/section upserts. Its exact parameter sequence is subject, doc, input, kind, incoming Projection, MaterialProvenance, ContentAuthority. Publication takes subject, mutable provisional doc, input, incoming Projection, assessment. Plans 03 and 11 explicitly consume these signatures. Plan 02 defines ContentAuthority and RetainedIncomplete now; Plan 04 adds owner-bound authority keys/evidence, and Plan 11 wires them without redefining the enum or changing the signature.

The study-source-v1 codec is canonical UTF-8 TOML in immutable .fit-semantic-ID-N.bin sidecars, with explicit enum fields, ordered tokens and stable-keyed blocks. Artifact, owner, semantic kind and publication_ref bind evidence to successful one-based version position or candidate ID—not filename suffix. Optional manifest types/contained paths validate before reads/mutation; bounded regular loading and envelope/token/ownership validation precede comparison. Legacy absence/old rendered-only study-v1 stays partial; safe missing/corrupt/foreign/future evidence is Unknown, while unsafe paths/types refuse before mutation. Bounds are explicit: 10 MiB educational/legacy input, 32 MiB sidecar, 10000 blocks, 100000 tokens including organisation, depth 128, text/code 1 MiB, URL 16384 bytes, anchor/ID 4096 bytes, language 128 bytes. Probe/production parity require boundaries and overflow to fail closed, not truncated Known.

### Lifecycle does not adopt unverified history

New COMPLETE imports publish bound known evidence; subsequent complete observations can be known Same/Changed. A demonstrably retained legacy difference can publish a genuine new revision carrying complete fresh evidence. Existing Unknown freezes successful version/path/source-rendered-semantic baselines/reviews and personal work; candidates remain separate. Typed semantics PLUS source/render bytes deduplicate candidates, including equal-display attribute changes. Candidate-to-candidate knowledge cannot resolve legacy-success-to-candidate history. Repetition, restart, individual/bulk acknowledgement, organisation, recovery and return cannot promote a candidate or clear unverified attention by inference.

The first lossy repeat may persist genuine unverified reconciliation; later identical repeats must converge to an exact snapshot. Only exact committed rendered history can restore a deleted historical path. Unknown blocks successful relink/organisation replacement. Incomplete current authority retains prior history without a shortened candidate; first-partial publication is explicitly unverified and cannot later bootstrap complete history. These are approved evidence limits under D-13, not an invented feature deferral or universal-Unknown implementation.

## Goal-backward coverage

ROADMAP Phase 4 requires refresh without losing notes, ratings, subtasks or edits, meaningful-change flags, retained visible disappeared sources and safe repeats. PROJECT's relevant preservation/identity/config/privacy requirements remain covered; public, bulk-semester and Obsidian requirements belong to other phases.

| Requirement/decision | Principal owning plans | Concrete coverage |
|---|---|---|
| MOOD-03 | 01–11 | Compatibility proof, classified preservation/publication, durable review/report and independent saved/live acceptance |
| MOOD-04 | 04,10,11,05,06,08,09 | Certified scoped absence/return, retained normal work/files/progress and incomplete warnings |
| D-01 | 01,02,03,11,09 | Retained first changes and complete fresh semantics; formatting excluded without erasing links/attributes |
| D-02 | 03,08,09 | Independent organisation, frozen paths, conditional logical moves and preserved personal associations/titles |
| D-03 | 02,08,09 | Retry/restoration/relink recovery separate from source changes; retained bytes not fresh observations |
| D-04 | 01,02,11,05,09 | Exact local edit plane; quiet known-Same edits, preserved originals on proved Changed, partial/Unknown safety |
| D-05 | 08,09 | Explicit count units and actionable attention; one committed summary before partial live error |
| D-06 | 02,06,08,09 | Persistent reviews/restarts/A-B-A; older conflicts survive later clean/recovery copies |
| D-07 | 06,09 | Per-item/artifact/review acknowledgement; clean bulk excludes whole conflicted groups; no history/progress/missing/adoption mutation |
| D-08 | 07,08,09 | Exact-version labeled bounded diffs, local-edits caveat, binary/unavailable fallback and typed equal-display explanations |
| D-09 | 04,10,05,09 | First positively complete relevant alternative scopes, original-input/owner guards, no failure-as-absence |
| D-10 | 04,11,05,08,09 | Independent presence/inventory/content planes; entire old root/detail retention; independent complete artifacts proceed |
| D-11 | 10,06,09 | Missing badge in normal sections, retained files/nested leaves and independent weighted totals |
| D-12 | 10,11,05,06,09 | Verified positive return clears factual missing despite failed detail/bytes; same identity and pending reviews |
| D-13 | 01,02,03,04,11,05,06,07,08,09,10 | Actual legacy loss Unknown, pre-render forward retention, bound evidence, non-adoption and independent parity/acceptance |

Tasks retain manual files/items, comments/custom keys, personal kind/title, ratings/completion/nested subtasks and app/subject separation. No adoption command, UI feature, new dependency or authentication redesign is added.

## Dependency, scope and Nyquist checks

| Plan | Tasks | Declared files | Wave | Depends on |
|---|---:|---:|---:|---|
| 04-01 | 2 | 3 | 1 | none |
| 04-02 | 2 | 6 | 2 | 04-01 |
| 04-03 | 2 | 5 | 3 | 04-02 |
| 04-04 | 2 | 4 | 4 | 04-03 |
| 04-10 | 2 | 5 | 5 | 04-04 |
| 04-11 | 2 | 4 | 6 | 04-10 |
| 04-05 | 2 | 3 | 7 | 04-11 |
| 04-06 | 2 | 6 | 8 | 04-05 |
| 04-07 | 2 | 2 | 8 | 04-05 |
| 04-08 | 2 | 5 | 9 | 04-06,04-07 |
| 04-09 | 2 | 3 | 10 | 04-08 |

Graph: `01→02→03→04→10→11→05→(06,07)→08→09`. Numeric IDs do not determine execution order. Only 06/07 run together; their declared writers are disjoint. All overlapping writers are transitively ordered. Task/file counts remain below warning thresholds; the substantive source-projection work is protected by the earlier empirical gate and exact persisted handoff, not credited as already implemented.

### Dimension 8: Nyquist Compliance — PASS (static only)

Nyquist is enabled; VALIDATION.md exists. Below, `suite::case` abbreviates `TMPDIR=/tmp/opencode cargo test --locked --test suite should_phase04_CASE -- --exact`; `lib::case` abbreviates the unique suffix filter `TMPDIR=/tmp/opencode cargo test --locked --lib should_phase04_CASE`. Each named filter must select exactly one test at execution.

| Task | Wave | Automated filters | Static status |
|---|---:|---|---|
| 01-01 | 1 | moodle_import::legacy_refresh_cli; linkonly_target_cli | PASS; revised compiled REDs owned until 02 |
| 01-02 | 1 | moodle_markdown::semantic_probe; full Markdown suite | PASS; GREEN before publisher edits |
| 02-01 | 2 | moodle_storage::source_observation_parity; content_matrix; unverified_baselines; both CLI controls; semantic_probe | PASS |
| 02-02 | 2 | moodle_storage::recovery_matrix; moodle_live_publish::retained_bytes_are_not_observations | PASS |
| 03-01 | 3 | moodle_storage::organisation_policy | PASS |
| 03-02 | 3 | moodle_import::root_organisation_cli; linkonly_target_cli | PASS |
| 04-01 | 4 | moodle_saved::saved_scope_matrix | PASS |
| 04-02 | 4 | moodle_live_dom::owner_bound_scope_matrix | PASS |
| 10-01 | 5 | moodle_storage::scope_reconciliation | PASS |
| 10-02 | 5 | moodle_import::missing_return_cli | PASS |
| 11-01 | 6 | moodle_import::saved_detail_authority_cli | PASS |
| 11-02 | 6 | moodle_live_publish::partial_root_retains_content | PASS |
| 05-01 | 7 | lib::live_scope_matrix; moodle_live::registry_expansion_is_selected | PASS |
| 05-02 | 7 | moodle_live_publish::live_presence_failure; lib::live_detail_authority | PASS |
| 06-01 | 8 | moodle_storage::review_targets; optional_schema_safety | PASS |
| 06-02 | 8 | moodle_import::review_ack_cli; moodle_live_cli::manifest_addressing | PASS |
| 07-01 | 8 | moodle_markdown::diff_roles | PASS |
| 07-02 | 8 | moodle_markdown::diff_limits | PASS |
| 08-01 | 9 | moodle_import::saved_summary_once; lib::publish_summary_before_partial_error | PASS |
| 08-02 | 9 | moodle_import::review_diff_cli | PASS |
| 09-01 | 10 | moodle_import::saved_acceptance | PASS |
| 09-02 | 10 | lib::live_acceptance; checked_write_orphan_retry; non-ignored all-targets | PASS |

Sampling: waves 1–7 and 9–10 each 2/2; wave 8 4/4. Every three-task window meets static sampling. Test-first owners create missing cases before their corresponding product changes; no literal automated-MISSING reference has a broken dependency. No watch/full-browser-E2E command is required. Feedback latency is unmeasured; named controls precede full owning suites. VALIDATION frontmatter remains unchanged: empirical Wave 0 completion is not supplied by this report.

## Remaining dimensions and cross-plan interfaces

| Dimension | Result | Evidence |
|---|---|---|
| 1 Requirement coverage | PASS | Both roadmap IDs claimed with concrete actions; relevant PROJECT preservation retained |
| 2 Task completeness | PASS | 22 complete tasks; read_first, automated commands, measurable done/acceptance reviewed |
| 3 Dependency correctness | PASS | Machine-checked exact waves, acyclicity and shared-writer ordering |
| 4 Key links planned | PASS | Selected extraction→pre-render observation→old-first assessment→publication/checked TOML→review/report/CLI |
| 5 Scope sanity | PASS | Two tasks/2–6 files each; serialized content/evidence/authority/review/report slices |
| 6 Verification derivation | PASS | Truths support observable preservation/classification/review and necessary prerequisite proof |
| 7 Context compliance | PASS | D-01..D-13 literal truth coverage and implementing contracts; delegated policy non-destructive; deferred scope excluded |
| 7b Scope reduction | PASS | Approved historical Unknown is not a feature shortcut; retained first changes and fresh known comparisons remain mandatory |
| 7c Architectural tiers | PASS | Extractors own selection/authority, pure processing owns semantics, storage owns validated history, CLI owns targeting/display; auth inherited |
| 8 Nyquist | PASS static | VALIDATION present; all 22 automated task owners mapped; behavior not rerun |
| 9 Cross-plan data contracts | PASS | Historical snapshot/fresh DOM/rendered bytes independent; same codec/signatures/authority/review references consumed downstream |
| 10 AGENTS.md | PASS | Authoritative TOML, preferences separation, saved+live, privacy/preservation, parser reuse and authorized GSD review respected |
| 11 Research resolution | PASS | All five design risks explicitly RESOLVED; revised empirical proof honestly pending |
| 12 Pattern compliance | PASS | Same-file extractor/publisher/TOML/CLI/test analogs in task read_first/actions; new pure capabilities use research/canonical contracts |

Source reconciliation requires all possible destination/inline/detail alternatives, positive alias precedence and verified dependent ownership—not string-prefix absence. Root/detail authority is checked before semantic/byte fast paths; accepted Some(empty/short) is not completeness. Complete-empty controls remain real observations. Reviews retain exact previous/published version references across later publications; bulk excludes old conflicts. Bounded diff input/work/output and the total invocation budget cover typed explanations and Markdown previews. Shared reporting follows checked persistence and precedes partial live Err. Independent saved and actual internal-live acceptance retain protected-session/stage boundaries and deterministic orphan retry without destructive rollback.

Every plan has explicit high-severity threat/test ownership. D-13 historical inference, source-loss/privacy, owner/version binding, unsafe sidecar paths and candidate adoption have named HIST/LOSS/ADOPT controls; original absence/content-authority/preservation/diff/report threats remain blocking execution/sign-off. Static plan approval does not waive any of them.

## Structured issues

```yaml
issues: []
blocker_count: 0
warning_count: 0
```

## Recommendation and execution boundary

Proceed only through authorized `/gsd-execute-phase 4` continuation of the EXISTING owned executor checkpoint, explicitly reading revised PRIMARY plans before changes. Preserve the original task/blocked-experiment/SUMMARY evidence. Revise the test-only controls and run the ENTIRE revised semantic probe plus full Markdown suite GREEN before publisher edits. Require production parity, exact nonzero selected counts, high-threat mitigation tests, independent saved/internal-live acceptance and the full non-ignored regression gate before sign-off.

This review does **not** mark Plan 01 complete, satisfy the empirical compatibility gate, alter VALIDATION/STATE/ROADMAP, merge/remove the worktree, or authorize dependencies/adoption/UI/authentication work. **0/11 plans remain complete.**
