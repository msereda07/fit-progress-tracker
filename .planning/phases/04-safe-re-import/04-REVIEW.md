# Phase 4 — Independent Pre-execution Plan Check

Report filename intentionally excludes `PLAN` so broad metadata scanners cannot
count this review as an additional executable plan.

## VERIFICATION PASSED

**Reviewed:** 2026-10-05, fresh independent review after targeted revision 1
**Phase:** 04 Safe re-import
**Plans verified:** 11; tasks: 22; waves: 10
**Findings:** 0 BLOCKER, 0 WARNING
**Disposition:** Plan set approved. Execution must honor the explicit compatibility and high-severity gates; implementation and phase acceptance are not verified by this report.

## Scope and evidence boundary

Read AGENTS.md, PROJECT.md, ROADMAP.md, REQUIREMENTS.md, config.json, Phase 4 CONTEXT, RESEARCH (including its remainder), PATTERNS, VALIDATION, SOURCE-AUDIT, the previous checker report, and ALL eleven 04-NN-PLAN.md files. Reviewed the entire set, not only revisions or the coverage audit's claims. Loaded the required GSD gate, thinking-model and checker-calibration references and the testing/minimal-solution skills. Both project skill directories, `.claude/skills` and `.agents/skills`, are absent, confirmed by direct directory reads.

For the two central failure paths, additionally inspected current `src/import/markdown.rs:297–378`, `src/import/moodle.rs:592–745` and `src/import/saved.rs:580–780`. These establish the renderer's generated-heading/Label distinction and the existing accepted-empty-detail publication path. The pattern map supplies the remaining existing analog contracts; planned new symbols are not credited as existing implementations.

No product/dependency/STATE/ROADMAP/Git changes, application or behavioral test runs, browser/login activity, credential/browser-store/personal-folder access, other phase PLANs, or planning logs were performed. Only this report was overwritten. Native inherited-model review retained. Closed Phase 3 authentication is not reopened; later Obsidian, public-page, semester-bulk, adoption and remembered-session work is not Phase 4 coverage.

## Structural checks actually executed

At repository root:

```sh
gsd-sdk query init.phase-op 4
gsd-sdk query phase.list-plans 4
for n in 01 02 03 04 05 06 07 08 09 10 11; do
  gsd-sdk query frontmatter.validate ".planning/phases/04-safe-re-import/04-$n-PLAN.md" --schema plan
  gsd-sdk query verify.plan-structure ".planning/phases/04-safe-re-import/04-$n-PLAN.md"
done
for n in 01 02 03 04 05 06 07 08 09 10 11; do
  gsd-sdk query frontmatter.get ".planning/phases/04-safe-re-import/04-$n-PLAN.md" must_haves
done
gsd-sdk query plan.task-structure ".planning/phases/04-safe-re-import/04-02-PLAN.md"
```

Results: all 11 frontmatter checks returned `valid=true, missing=[]`; all 11 plan-structure checks returned `valid=true, errors=[], warnings=[]`, each with exactly two complete tasks. All must_haves were extracted. Requirements are not assumed covered merely because the frontmatter schema passes.

Also executed a Python/subprocess metadata audit using SDK `phase.list-plans` and `frontmatter.get` for `depends_on`, `files_modified`, and `requirements`. It asserted every dependency exists, the graph is acyclic, each wave equals one plus the maximum dependency wave, every requirements array is nonempty, both phase requirements are claimed, and every pair of overlapping file writers has a transitive dependency path. All assertions passed. No repository file was written by this audit.

No Cargo command ran. Named-test counts, RED/GREEN results, runtime, safe fixture behavior and full-suite success below are required future execution evidence, not measured results.

## Goal-backward requirement and decision coverage

The authoritative phase goal is refresh without losing local notes, ratings, subtasks or edits (ROADMAP:77–85). Relevant PROJECT requirements are stable identity/personal-state preservation and non-overwrite changed/vanished-source refresh (PROJECT:23–24,43,49–53). They are covered rather than silently dropped.

| Requirement | Claiming plans | Concrete delivery |
|---|---|---|
| MOOD-03 | 01–11 | Legacy comparison gate; three-plane content/recovery classification; frozen paths/personal organisation; authority-gated partial retention; durable reviews, acknowledgements, reports/diffs; independent saved and internal-live acceptance |
| MOOD-04 | 04,05,06,08,09,10,11 | Owner-bound positive observations and certified alternative scopes; missing/return persistence; retained normal-section work/progress; incomplete content retained independently from source status |

| Locked decision | Principal implementing tasks | Assessment |
|---|---|---|
| D-01 | 01-01/02,02-01,03-02,11-01/02,09-01/02 | Meaningful text, generated-heading targets/fragments and file bytes preserved; formatting/organisation excluded without dropping study links |
| D-02 | 03-01/02,08-01 | Separate organisation facts, conditional logical moves, preserved personal titles/associations and immutable directories/stems |
| D-03 | 02-02,08-01 | Observed versus retained bytes; retries, restoration and localized-link repairs classified as recovery |
| D-04 | 01-01/02,02-01/02,11-01/02,05-02 | Exact local bytes compared separately; quiet local-only edits; genuine changed content conflict; incomplete bodies cannot fabricate conflicts |
| D-05 | 08-01/02,09-01/02 | One committed summary, explicit count units, deduplicated failures and actionable owner/artifact attention |
| D-06 | 02-01,06-01/02,08-01 | Append-after-success reviews; restart/repeat persistence; old conflicts survive newer clean/recovery publications |
| D-07 | 06-01/02,09-01/02 | Per-item and artifact/review acknowledgement; clean bulk excludes entire conflicted groups; history/progress/missing untouched |
| D-08 | 07-01/02,08-02 | Preserved/new paths, reason, version-bound labeled bounded diffs; binary paths/status only |
| D-09 | 04-01/02,10-01/02,05-01/02 | First certified complete relevant scope; conservative supported-markup guards; failures/omissions never negative evidence |
| D-10 | 04-01/02,10-01/02,11-01/02,05-01/02 | Independent presence/inventory/content planes; last status/content retained; independent complete work proceeds |
| D-11 | 10-02,06-02,09-01/02 | Missing badge in existing sections; original files/work/nested leaves and independent progress totals retained |
| D-12 | 10-01/02,11-01,05-02,06-01/02 | Positive owner-bound return automatically clears factual missing despite failed detail/bytes; original identity/reviews retained |

All D-01..D-12 have task action/rationale coverage and concrete acceptance. No deferred idea is tasked. Delegated policy choices remain non-destructive; conservative Unknown handling is an explicit evidence boundary, not invented v1/v2 scope reduction.

## Original findings — independently rechecked

### B1: Meaningful generated-heading links — RESOLVED IN PLANS

Current `render_course` uses a generated heading for every non-Label activity, while Label content is emitted directly (markdown.rs:342–354). The revised contract no longer exempts every generated link. See 04-01:54,71,78; 04-02:49,55–56; 04-03:66–70.

Stable cm-key payload explicitly retains meaningful destinations and fragments even with empty LinkOnly inline content. Only organisation labels and independently proved identity-equivalent transport may be neutralized; old and new URLs must qualify independently. Arbitrary external targets/query changes and fragments are not erased by `url_key` or a shared local mapping. Authored Label h3/link content remains meaningful; ambiguous legacy structure produces Unknown rather than destructive stripping.

`should_phase04_linkonly_target_cli` is explicitly owned by 04-01-01 BEFORE publisher changes, alongside `legacy_refresh_cli`. Actual-rendered legacy `semantic_probe` must prove external A→B/fragment inequality, title-only equality and authored Label protection GREEN before 04-02 begins. The CLI controls intentionally record compiled behavioral RED, become GREEN in 04-02-01, recur in 04-03-02, and receive independent saved acceptance in 04-09. These are no longer generic useful-link tests that leave the counterexample unaddressed. Empirical proof remains UNMET.

### B2: Detail-content authority and partial retention — RESOLVED IN PLANS

Current bound detail extraction can set `Some("")` (moodle.rs:649–672), and the publisher creates/publishes every Some detail (saved.rs:599–628,731–747). Revised wiring directly gates this path, not merely root retention or DetailFiles inventory.

04-04:41–42 defines ordered owner-bound `ContentKey`/`ContentSurface`, independent `ContentAuthority`, and `RefreshEvidence.content`; absent authority defaults to unverified. Presence and scope inventories remain separate. Tasks 04-04-01/02 distinguish supported closed Complete-empty educational containers from accepted incomplete empty/short/missing-container detail before aggregates erase provenance.

04-11:41–42 extends `assess_artifact` with authority and `ArtifactAssessment.retain_incomplete`; publication returns `RetainedIncomplete`. 04-11-01 looks up authority BEFORE treating any Some detail as authoritative upstream. Partial input retains tracked full bytes/path, source/rendered/semantic baselines, version count, comparison state and all review rows; it cannot create a shortened candidate or relink copy. Restoration can use the committed full rendered baseline, never partial incoming bytes. Positive source return and independent complete publications still proceed. 04-11-02 retains the ENTIRE old root, not a shortened aggregate or piecemeal semantic baseline.

Complete-empty detail remains a real observation relative to prior complete content. First-partial root/detail is explicitly unverified; later complete comparison stays Unknown with separate candidate preservation, not invented history or quiet promotion. Prior authority is checked before semantic/exact-byte fast paths. Supported intact legacy inference cannot override explicit unverified authority.

Exact saved sequence owner: `should_phase04_saved_detail_authority_cli` in 04-11-01. Actual internal-live owner: `should_phase04_live_detail_authority` in 04-05-02, through real `collect_with→finish_collection`, stable origin, trusted fixtures and explicit content propagation in 04-05-01. Both cover clean/edited complete→accepted incomplete→later genuine complete change, Complete-empty, first-partial, positive return and independent success. Independent 04-09 acceptance repeats these controls without production semantic/authority oracles. High/blocking threats explicitly name these tests.

### B3: Research-resolution gate — RESOLVED IN PLANS

RESEARCH:647–655 explicitly marks all five entries RESOLVED and connects their chosen boundaries to exact tasks: legacy/semantic proof 01/02/03; conservative certification 04/10; root/detail retention 11/05; orphan retry 09-02/reporting 08-01; manifest/scope authority 03/10/06/09. No uncertainty is falsely reported as an executed result.

The semantic spike remains **UNMET, NOT RUN**, blocking publisher edits until supported actual-rendered legacy cases pass. A failed dependency-free proof invokes a narrow dependency decision/checkpoint and revised proof, not implicit installation or silently reduced functionality. MEDIUM completeness confidence remains conservative fixture certification, not a universal theme-exhaustiveness claim.

### W1: Broad old 04-04 scope — RESOLVED IN PLANS

Certification/extraction now belongs to 04-04 (4 files/2 tasks), schema/absence reconciliation to 04-10 (5/2), and authority-gated publication to 04-11 (4/2). Original fixture variants remain local full/shallow/empty/truncated builders in `saved_scope_matrix`; no case is removed. Exact type/schema/outcome SUMMARY handoffs are required. These are real earlier-wave dependencies, not references to unavailable future output. Context percentages remain estimates, not execution evidence.

## Dependency, ownership and scope assessment

| Plan | Tasks | Declared files | Wave | Depends on | Status |
|---|---:|---:|---:|---|---|
| 04-01 | 2 | 3 | 1 | none | Valid test-only compatibility gate |
| 04-02 | 2 | 6 | 2 | 04-01 | Valid content/recovery slice |
| 04-03 | 2 | 5 | 3 | 04-02 | Valid organisation slice |
| 04-04 | 2 | 4 | 4 | 04-03 | Valid certification/extraction slice |
| 04-10 | 2 | 5 | 5 | 04-04 | Valid schema/reconciliation slice |
| 04-11 | 2 | 4 | 6 | 04-10 | Valid partial-authority publisher slice |
| 04-05 | 2 | 3 | 7 | 04-11 | Valid actual live propagation slice |
| 04-06 | 2 | 6 | 8 | 04-05 | Valid review/list/ack slice |
| 04-07 | 2 | 2 | 8 | 04-05 | Valid pure bounded diff slice |
| 04-08 | 2 | 5 | 9 | 04-06,04-07 | Valid report/diff integration |
| 04-09 | 2 | 3 | 10 | 04-08 | Valid independent acceptance/failure retry |

Execution graph: `01→02→03→04→10→11→05→(06,07)→08→09`. Numeric IDs do not define ordering. Every shared-file writer is transitively serialized. The only parallel pair, 06/07, has disjoint files (storage/discovery/CLI versus refresh/Markdown tests). All plans remain under task/file warning thresholds. Each auto task has files/action/read_first/automated verification/done/acceptance; concrete proposed interfaces are distinguished from current APIs. Scope is bounded CLI safe-reimport, not future frontend delivery.

## Dimension 8: Nyquist Compliance — PASS (static plan audit)

Nyquist is enabled and VALIDATION.md exists. Its final task/suite/threat map agrees with all 22 task automated elements and their owning action/behavior or explicitly attached handoff controls. Commands are executor instructions only.

Notation below: `suite::case` means `TMPDIR=/tmp/opencode cargo test --locked --test suite should_phase04_CASE -- --exact`; `lib::case` means `TMPDIR=/tmp/opencode cargo test --locked --lib should_phase04_CASE`. Each individual named filter must select exactly ONE test, including unique module-qualified lib suffixes. The table omits only the common `should_phase04_` prefix. All rows statically pass command/ownership checks; execution status is NOT RUN.

| Task | Plan | Wave | Automated command filters | Static status |
|---|---|---:|---|---|
| 01-01 | 04-01 | 1 | moodle_import::legacy_refresh_cli; moodle_import::linkonly_target_cli | PASS; two intentional compiled behavioral RED controls |
| 01-02 | 04-01 | 1 | moodle_markdown::semantic_probe | PASS; GREEN precondition to publisher edits |
| 02-01 | 04-02 | 2 | moodle_storage::content_matrix; moodle_storage::unverified_baselines; moodle_import::legacy_refresh_cli; moodle_import::linkonly_target_cli; moodle_markdown::semantic_probe | PASS; all GREEN by completion |
| 02-02 | 04-02 | 2 | moodle_storage::recovery_matrix; moodle_live_publish::retained_bytes_are_not_observations | PASS |
| 03-01 | 04-03 | 3 | moodle_storage::organisation_policy | PASS |
| 03-02 | 04-03 | 3 | moodle_import::root_organisation_cli; moodle_import::linkonly_target_cli | PASS |
| 04-01 | 04-04 | 4 | moodle_saved::saved_scope_matrix | PASS |
| 04-02 | 04-04 | 4 | moodle_live_dom::owner_bound_scope_matrix | PASS |
| 10-01 | 04-10 | 5 | moodle_storage::scope_reconciliation | PASS |
| 10-02 | 04-10 | 5 | moodle_import::missing_return_cli | PASS |
| 11-01 | 04-11 | 6 | moodle_import::saved_detail_authority_cli | PASS |
| 11-02 | 04-11 | 6 | moodle_live_publish::partial_root_retains_content | PASS |
| 05-01 | 04-05 | 7 | lib::live_scope_matrix; moodle_live::registry_expansion_is_selected | PASS |
| 05-02 | 04-05 | 7 | moodle_live_publish::live_presence_failure; lib::live_detail_authority | PASS |
| 06-01 | 04-06 | 8 | moodle_storage::review_targets; moodle_storage::optional_schema_safety | PASS |
| 06-02 | 04-06 | 8 | moodle_import::review_ack_cli; moodle_live_cli::manifest_addressing | PASS |
| 07-01 | 04-07 | 8 | moodle_markdown::diff_roles | PASS |
| 07-02 | 04-07 | 8 | moodle_markdown::diff_limits | PASS |
| 08-01 | 04-08 | 9 | moodle_import::saved_summary_once; lib::publish_summary_before_partial_error | PASS |
| 08-02 | 04-08 | 9 | moodle_import::review_diff_cli | PASS |
| 09-01 | 04-09 | 10 | moodle_import::saved_acceptance | PASS |
| 09-02 | 04-09 | 10 | lib::live_acceptance; lib::checked_write_orphan_retry; `TMPDIR=/tmp/opencode cargo test --locked --all-targets` | PASS |

Sampling per wave: waves 1–7 each 2/2, wave 8 4/4, waves 9–10 each 2/2 tasks with automated checks. Every three-task window meets sampling. Wave-0/test-first gaps have named owning files/tasks before the associated product changes; no literal `<automated>MISSING</automated>` or broken test-file dependency exists. `wave_0_complete=false` correctly remains unproved. This report approves the static Nyquist map but does not alter VALIDATION frontmatter.

Individual filters supply feedback before full owning suites; VALIDATION:22–44 supplies the four quick gates and final all-targets command. No watch flags, ignored-test execution or real-browser E2E gate is required. Runtime/feedback latency is unmeasured, so no invented sub-30-second claim or latency warning is issued. Compilation failure and zero selection cannot satisfy RED/GREEN. Expected initial CLI RED is explicitly handed to 04-02, not claimed as product success.

## Cross-plan data contracts, threats and acceptance

- **Source boundaries:** 04-04 creates owner-bound presence, scope and content types; 10 reconciles only certified alternatives; 11 gates root/detail publication; 05 propagates both through actual collection. Complete old-section absence cannot prove course disappearance: every possible destination and inline/detail alternative matters, including repeated summaries and defensible legacy membership. Verified positive aliases take precedence even if download/detail fails. Parent absence propagates only through verified dependent ownership, not string prefixes.
- **Personal authority:** 02/03 preserve comments/custom keys/order/title/kind/manual work/nested state and exact file bytes. Existing paths/stems/history stay frozen; logical movement is conditional on prior source association and collision safety. Source/review flags never change rated-leaf folding. 06 fresh-load/schema checks reject malformed present optional fields and unsafe paths before mutation while accepting legacy absence; app preferences remain separate.
- **Review recurrence:** 02 appends after successful publication only, uses successful one-based version indexes rather than sidecar suffixes, retains old baseline/path references and A→B→A events. 06 consumes those exact fields, includes artifact-only root/folder/support targets, derives badges across ALL pending reviews, and excludes entire conflicted groups from clean bulk. Candidates cannot be acknowledged as updates. Ack never clears missing or changes history/progress.
- **Diff/report contract:** 06 produces version-bound owned ReviewRecord fields; 07 adds pure DiffLimits/DiffResult/sanitizers without parallel storage/CLI writes; 08 performs contained bounded regular max+1 reads and labels source-only versus preserved-local/new-published roles. Binary semantic_kind excludes text diff. Input/line/cell/output limits, UTF-8/control/overflow fallbacks and invocation-wide detailed-diff budget are explicit. Stored artifacts are never truncated. The shared committed report prints once BEFORE partial live Err, with source+stage deduplication and outstanding root/support/old-conflict attention; failed manifest commit cannot claim success.
- **Independent acceptance:** 09 uses separate owned capture/output trees under /tmp/opencode, Drop cleanup, real saved subprocesses and internal finite HTTP/trusted live collector/CLI seams. Stable origins make actual reimport meaningful. Expected state, leaf totals, paths/anchors and bytes come from independent TOML/file/link oracles, not production projectors/reconciliation/progress helpers. Deterministic editor conflict, sidecar failure and occupied orphan retry preserve orphan bytes, avoid phantom reviews and converge without clobber or destructive rollback. No production loopback/reset/auth bypass is authorized.

Every plan has contextual phase-specific STRIDE/ASVS threat ownership and named mitigation tests. High-severity false equality/authority/absence/return, owner spoofing, unsafe paths/state loss, bulk conflict clearing, phantom publication/review, secret/control disclosure, unbounded diff or test bypass blocks dependent execution or sign-off. New B1/B2 cases are explicitly high/blocking (01-SEM/02-BASE/03-ROOT; 04-CONT/11-DETAIL/11-BASE/05-CONT/09-ACCEPT), not merely prose aspirations.

## All-dimension result

| Dimension | Result | Evidence |
|---|---|---|
| 1 Requirement coverage | PASS | Both roadmap IDs in frontmatter and concrete task/acceptance coverage; relevant PROJECT preservation included |
| 2 Task completeness | PASS | 22 complete tasks, validators plus prose review of read_first/actions/automated/done/acceptance |
| 3 Dependency correctness | PASS | Exact acyclic wave graph and transitive shared-writer assertions |
| 4 Key links planned | PASS | Adapter→authority/evidence→assessment/publication→checked TOML→CLI/review/report wiring expressly tasked |
| 5 Scope sanity | PASS | Two tasks and 2–6 declared files per plan; old broad 04 split with bounded persisted handoffs |
| 6 Verification derivation | PASS | Must_haves support observable preservation/classification/review outcomes; prerequisite evidence tasks appropriately support later slices |
| 7 Context compliance | PASS | All D-01..D-12/inherited preservation covered; delegated policies non-destructive; deferred scope excluded |
| 7b Scope reduction | PASS | No unsupported v1/static/stub reduction; missing historical proof is visibly Unknown, supported compatibility must pass |
| 7c Architectural tiers | PASS | RESEARCH responsibility map honored: adapters certify, processing compares, storage/TOML owns state, filesystem publishes, CLI targets/displays; auth inherited |
| 8 Nyquist | PASS (static) | VALIDATION present; all 22 automated owners/filters map; sampling and test-first handoffs valid; behavior NOT RUN |
| 9 Cross-plan data contracts | PASS | Meaningful targets preserved; three evidence planes independent; immutable old/current review references and authority-before-fast-path rules compatible |
| 10 AGENTS.md | PASS | Subject authority/config separation/both input modes/privacy/preservation/parser reuse/GSD-only scope respected |
| 11 Research resolution | PASS | Five explicitly resolved design risks, exact task ownership; empirical spike honestly UNMET |
| 12 Pattern compliance | PASS | Applicable same-file DOM/publisher/TOML/CLI/test analogs referenced in read_first/actions; new capabilities explicitly use research; no unnecessary mod/dependency/auth targets |

## Structured issues

```yaml
issues: []
blocker_count: 0
warning_count: 0
```

## Recommendation

Plans verified for execution. The prior three blockers and one warning are resolved at their actual contracts, owning tests and dependency boundaries. Proceed through `/gsd-execute-phase 4` only with the declared execution gates: actual-rendered semantic proof GREEN before publisher edits; compiled CLI controls GREEN by 04-02 completion; exact selected counts and high-blocking mitigation tests; independent saved/internal-live acceptance and full non-ignored regression before phase sign-off. Do not treat this plan approval as passing product tests, fulfilled empirical compatibility, completed Wave 0, or authorization to change dependencies, Git, STATE or ROADMAP.
