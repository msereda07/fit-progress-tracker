---
phase: 04-safe-re-import
plan: "01"
subsystem: testing
tags: [rust, moodle, legacy-markdown, preservation, compatibility-gate]
requires:
  - phase: 03-moodle-import-and-oauth-access
    provides: Saved CLI, sanitized renderer and immutable Markdown baselines
provides:
  - Two compiled saved-CLI preservation/review REDs
  - Reproducible legacy authorship collision and evidence-loss checkpoint
  - GREEN D-13 partial-legacy and complete-forward test-only semantic gate
affects: [04-02, safe-re-import]
tech-stack:
  added: []
  patterns: [owned fixture trees, real subprocesses, partial historical evidence, pre-render typed observations]
key-files:
  created: [tests/support/semantic_probe.rs]
  modified: [tests/moodle_import.rs, tests/moodle_markdown.rs]
key-decisions:
  - Do not classify ambiguous authored/generated headings by guessing from incoming content.
  - A parser dependency cannot restore provenance or attributes absent from historical bytes.
requirements: [MOOD-03]
requirements-completed: []
duration: 19 min continuation (original checkpoint 10 min)
completed: 2026-10-05
status: complete
gate: green-awaiting-orchestrator-spotcheck
---

# Phase 4 Plan 1: Revised legacy and forward compatibility proof Summary

**A 180-check test-only gate proves honest legacy Unknown, retained first changes and complete pre-render source comparisons without changing display Markdown or publishers.**

## Current execution status — approved D-13 continuation

- Continuation started 2026-10-05T18:35:16Z; final verification and self-check completed 2026-10-05T18:53:36Z (approximately 19 minutes).
- Both revised tasks are complete for this test-only plan. The empirical dependency gate is GREEN; independent orchestrator spot-check remains required before Plan 02 publisher edits.
- Phase execution remains **0/11** until the orchestrator accepts this proof. MOOD-03 is not yet fulfilled by this test-only slice; requirements-completed remains empty.
- Worktree `/tmp/opencode/fpt-04-01`, branch `worktree-agent-fpt-04-01`. Startup verified clean status, baseline `312f9b5`, approved revision `caa5925` and original evidence commits in ancestry.
- Only the three authorized test files and this owned SUMMARY changed. No primary checkout, product, Cargo, dependency, plan, shared STATE/ROADMAP/REQUIREMENTS/VALIDATION edits. No browser login, credentials, .env, personal subject or ignored-test execution.

### Continuation task commits

| Task | Commit | Result |
|---|---|---|
| 04-01-01: revised legacy/fresh CLI controls | `4334923` | Five legacy and six fresh cases execute; two exact filters remain behavioral RED |
| 04-01-01: explicit fresh rename report assertion | `ea9acfd` | Generated rename must report organisation, not content review |
| 04-01-02: complete bounded two-lane semantic proof | `d97d6b5` | Exactly one probe GREEN, 180 checks; full Markdown 10/10 GREEN |

The original commits `bd0584a`, `8c3518a` and `8a0d562` remain intact. They are historical failure evidence, not rewritten completion claims. The following original checkpoint record is retained; its blocked statements describe the **original** execution only. Current results are recorded after that archive.

## Original checkpoint archive — preserved failure evidence

**Original finding: real saved-CLI tests exposed missing conflict reviews; actual rendered legacy bytes exposed the authored-versus-generated heading collision.**

## Execution status

- Started: 2026-10-05T16:21:47Z; checkpoint reached: 2026-10-05T16:30:31Z.
- Task 04-01-01 complete; task 04-01-02 blocked. Plan and phase are NOT complete.
- Baseline: `312f9b5ff4438ba135c85f631bb8807613ffb135`.
- Worktree: `/tmp/opencode/fpt-04-01`; branch: `worktree-agent-fpt-04-01`.
- No product, Cargo, dependency, primary-checkout source, shared STATE, ROADMAP, REQUIREMENTS or validation edits.
- No login, credential reads, personal destinations or ignored tests.

## Task commits

1. **04-01-01: Real saved-CLI preservation REDs** — `bd0584a`.
2. **04-01-02: Blocked compatibility experiment, not completed proof** — `8c3518a`.

The second commit preserves checkpoint evidence, not a claim that the full supported-subset corpus passed.

## Files created/modified

- `tests/moodle_import.rs`: legacy optional-semantic-field removal; separate owned input/output trees; real subprocess repeat/change controls; immutable old baselines; exact edits; stable work identity; ratings, completion, comments, custom key and nested subtasks; persistent conflict-review expectations. LinkOnly external target/fragment, title-only and authored Label controls execute independently within the second named test.
- `tests/moodle_markdown.rs`: actual activity legacy first-change/exact/title controls and actual root LinkOnly/Label byte-collision reproduction; actual fragment code-language and heading-ID observations.
- `tests/support/semantic_probe.rs`: test-only input-bounded preliminary stable-key projector. Ambiguous linked h3 scaffolding returns Unknown. Not production-ready and not an acceptance oracle.

## Exact commands and fresh evidence

All commands ran with workdir `/tmp/opencode/fpt-04-01`. All Cargo commands used:

`TMPDIR=/tmp/opencode CARGO_TARGET_DIR=/home/msd/Projects/fit-progress-tracker/target`

The target path was used only as the authorized generated build cache. Final executions redirected compiler stderr with `2>/dev/null`; first executions captured compiler diagnostics. Initial test-authoring compilation/fixture errors were corrected and are NOT counted as behavioral RED evidence.

| Cargo command (after environment above) | Selected/result | Test runtime |
|---|---|---|
| `cargo test --locked --test moodle_import should_phase04_legacy_refresh_cli -- --exact` | Exactly 1, compiled behavioral RED: first changed legacy note lacks persistent conflict review | 0.33s |
| `cargo test --locked --test moodle_import should_phase04_linkonly_target_cli -- --exact` | Exactly 1, compiled behavioral RED: external target, fragment and authored Label lack persistent conflict review | 0.21s |
| `cargo test --locked --test moodle_markdown should_phase04_semantic_probe -- --exact` | Exactly 1, compiled blocking gate failure: supported linked-h3 legacy evidence is Unknown | 0.03s |
| `cargo test --locked --test moodle_markdown` | 9 existing GREEN, 1 blocking probe failure | 0.05s |
| `cargo test --locked --test moodle_storage --test moodle_live_publish --test moodle_live_cli --test moodle_import -- --skip should_phase04_legacy_refresh_cli --skip should_phase04_linkonly_target_cli` | Import: 11 GREEN, 1 ignored, 2 explicitly filtered; live CLI: 4 GREEN; shared publication: 4 GREEN; storage: 5 GREEN | 0.82s / 0.02s / 0.12s / 0.02s |

Runtime values are harness test durations, not compilation/wall-clock estimates. No all-targets success claim: full all-targets was not run after the hard semantic gate failed. There are two intentionally owned CLI REDs AND a separate blocking compatibility failure, not an all-green plan.

## Proof matrix and gate outcome

| Case | Observed outcome |
|---|---|
| Intact activity old source Markdown before incoming text change | Known old projection; changed projection differs |
| Exact activity repeat | Equal |
| Activity title-only rename | Equal |
| CLI exact repeat, formatting/class/style-only control | Snapshot preserved |
| CLI meaningful first change with edits | Original exact bytes, numbered newest path, immutable baselines and personal state preserved; review missing |
| CLI external LinkOnly A→B / #one→#two | Numbered sibling and old bytes/baselines preserved; reviews missing |
| CLI title-only LinkOnly rename | No content review; baseline code has no organisation-reporting proof |
| Authored Label h3/link change | Numbered sibling preserved; review missing |
| Root LinkOnly versus authored Label linked h3 | Identical rendered legacy bytes; opposite required title-change results cannot be recovered |
| Code language attributes | Rust/Python both emit the same unlabelled fence |
| Authored heading IDs | Both emit the same heading without retained ID |
| Empty/NUL/missing scaffold/foreign activity owner | Unknown boundary, not fabricated equality |
| Remaining full equality/inequality/Unknown corpus, transport, lists/tables/media/escaping/Unicode/backtick/retained-anchor matrix | NOT PROVED; stop at hard gate, do not silently weaken scope |

**Gate outcome: BLOCKED. 04-02 publisher modifications must not begin.**

### Exact supported-case failure

Using the actual `render_course` function, a `LinkOnly` with empty inline HTML and title `Authored` emits exactly the same root bytes as a `Label` whose inline HTML is:

`<h3><a href='https://external.example/A#one'>Authored</a></h3>`

Both share stable course/section/cm identity in the experiment. The shared old payload is:

```markdown
<a id="cm-712820"></a>

### [Authored](https://external.example/A#one)
```

After a LinkOnly title rename, or an authored Label heading-text change, both new payloads are:

```markdown
<a id="cm-712820"></a>

### [Renamed](https://external.example/A#one)
```

The first requires semantic equality; the second requires inequality. The required function receives only Markdown, kind Root and owner: its inputs are identical in both cases. Returning Unknown respects the ambiguity guard but cannot satisfy the mandatory supported-case Known proof. A general Markdown parser cannot distinguish these identical inputs either.

Actual `fragment` observations:

- `<pre><code class='language-rust'>a  b\n</code></pre>` and the Python variant both emit `"```\na  b\n```"`.
- `<h3 id='authored-one'>Study</h3><p>Text</p>` and the authored-two variant both emit `"### Study\n\nText"`.

These observations identify historical evidence loss. They are not permission to strip code semantics or authored anchors from the contract.

## Awaited dependency/contract decision

Recommended narrow option: revise the plan to accept an explicit fail-closed legacy boundary for genuinely ambiguous/lost provenance, with visible comparison-unverified preservation; authorize separate forward-renderer provenance/attribute retention work and revise the compatibility interface/corpus before proceeding. This changes supported legacy acceptance and needs user approval, not an executor assumption.

Alternative: retain the strict complete-legacy proof requirement and leave the phase blocked until independently trustworthy historical module-kind/provenance evidence is available. Incoming module kinds/local mappings must not bootstrap that history.

Parser-only option: **not sufficient for this reproduced failure**. No new package is proposed, approved or installed. Replacing the scanner with a parser cannot recover omitted author/kind, code-language or heading-ID evidence. Package authorization would still require a revised plan plus registry/legitimacy review and rerun proof if a distinct syntax-handling issue later justifies it.

Authoritative versioned references consulted (Context7 MCP and `ctx7` CLI unavailable):

- https://docs.rs/htmd/0.5.5/htmd/ — HTML-to-Markdown converter API; existing package's registry/repository/owner links.
- https://docs.rs/scraper/0.27.0/scraper/ — browser-grade HTML parsing/selectors and attribute access; existing package's registry/repository/owner links.
- https://docs.rs/toml_edit/0.25.15/toml_edit/struct.ArrayOfTables.html — actual mutable iteration API used in test setup.

No alternative package legitimacy is asserted, because none can solve the reproduced identical-byte provenance collision and none was proposed for installation.

## Deviations from plan

- **Rule 4 — architectural/contract decision:** Task 04-01-02 stopped at the explicit compatibility gate. Its full corpus and GREEN completion are not claimed. The unchanged renderer erases evidence necessary for the requested contract.
- The explicit execution authorization superseded old planning-only no-Git wording. Atomic commits were restricted to this owned branch and paths.
- SDK `state.load` failed because packaged `core.cjs` was absent; actual worktree STATE.md was read directly. Shared state updates remain orchestrator-owned.
- Test-authoring fixes corrected mutable table iteration, UTF-8 bytes, TOML table positions and order-sensitive comparisons. Only final compiled behavioral assertion failures are counted as REDs.

## Known limitations / deferred work

The preliminary projector is intentionally incomplete checkpoint code, not the promised complete semantic scanner. It does not yet implement the entire decorative-formatting, code/list/table/link/transport/resource-allocation matrix. Task 04-01-02 remains incomplete; no production port is authorized. No UI stubs or new production trust surface were introduced.

## Self-Check: PASSED

Verified the three test paths exist, commits `bd0584a` and `8c3518a` exist on the owned branch, the code diff contains only the three owned test paths, and `git diff --check` is clean. All named filters selected exactly one compiled test. This self-check verifies the accuracy and preservation of checkpoint evidence, NOT completion of the blocked compatibility gate.

---

## Revised commands and measured results

All Cargo commands used workdir `/tmp/opencode/fpt-04-01` and the exact environment:

```sh
TMPDIR=/tmp/opencode CARGO_TARGET_DIR=/home/msd/Projects/fit-progress-tracker/target
```

The primary target directory was used only as the explicitly authorized generated cache. No registry install or dependency change occurred. Durations below are harness test runtimes, not wall-clock/build estimates.

| Command after the environment above | Final result | Runtime |
|---|---|---|
| `cargo test --locked --test moodle_import should_phase04_legacy_refresh_cli -- --exact` | Exactly 1 compiled RED, 13 filtered | 0.39s |
| `cargo test --locked --test moodle_import should_phase04_linkonly_target_cli -- --exact` | Exactly 1 compiled RED, 13 filtered; all 11 matrix cases reach final aggregate assertion | 0.64s |
| `cargo test --locked --test moodle_markdown should_phase04_semantic_probe -- --exact --nocapture` | Exactly 1 GREEN, 9 filtered; 180 checks executed | 5.37s |
| `cargo test --locked --test moodle_markdown` | 10 GREEN, 0 failures/ignored/filtered | 5.34s |
| `cargo test --locked --all-targets --no-fail-fast` | **138 passed, only 2 owned expected REDs, 4 default ignored, no other failure**; exit 101 as expected | Individual suite times below |

Final all-targets suite counts/runtime: lib 33/2.75s; local CLI 44/0.20s; manifest roundtrip 10/0.00s; Moodle browser 2/0.00s; frontpage 2/0.00s; HTTP 2/0.01s; import 11 pass + 2 expected fail + 1 ignored/0.84s; live registry 1/0.01s; live CLI 4/0.03s; live DOM 6/0.03s; live publication 4/0.11s; Markdown 10/5.44s; saved 4/0.04s; storage 5/0.02s. Main selects zero unit tests; browser-session's three real SSO cases remain default ignored. No `--ignored` invocation.

**This is not an all-green product suite.** The two CLI failures are intentionally owned by Plan 02. The first lacks comparison-unverified attention and the first retained-text conflict review. The second lacks target/fragment/Label conflict reviews, freezes neither lossy title history nor its paths, lacks unverified attention, lacks fresh bound sidecars/organisation reporting, and fails to version equal-display language/anchor changes. All original preservation regressions still pass.

The initial continuation probe hit a duplicate-section fixture ID and stopped; it was corrected to a genuinely distinct stable ID. A later added duplicate-key control initially failed Rust's borrow check; its clone now precedes the mutable push. Neither is credited as behavioral RED. Final full-corpus runs passed; intermediate 128/154/171/174-check runs are superseded by the final 180-check execution, not claimed as the complete corpus.

## Revised full proof matrix and non-vacuity

The exact probe prints **180 matrix checks: 57 Same, 61 Changed, 62 Unknown**. These are checks, not 180 independent fixture directories. Eight Same counters represent accepted boundary-budget checks (sidecar length and retained legacy block/token budgets), not a claim of complete legacy source equality. The remaining Same checks include complete source equality and binary equality. All expected values are literals; unconditional Unknown, unconditional Same or ignored cases cannot pass the known/changed controls. Mismatches collect through the matrix to one final assertion; actual byte-collision/privacy/binding invariants are separately asserted.

| Required dimension | Proved result |
|---|---|
| Actual old AND new LinkOnly/generated versus authored Label linked-h3 byte collision | Both historical title comparisons Unknown(AmbiguousAuthorship) |
| Actual rust/python fences and authored-one/two heading-ID display loss | Legacy Unknown(LostAttributes); source observations Changed |
| Retained useful assignment body first change | Changed against original partial historical evidence; incoming kind not used to qualify old history |
| Retained code-body interior whitespace change | Changed; historical missing language and uncertain terminal newline remain gaps |
| Invariant external target and meaningful fragment A→B/#one→#two | Retained legacy Changed for both admitted heading interpretations; fresh Changed |
| Complete fresh generated title versus authored label title | Generated rename Same, authored rename Changed, exact known repeat Same |
| Complete absence/presence and attribute values | No-language→rust→python and no-ID→one→two Changed; exact decoded code whitespace/newlines retained |
| Equal display is not source equality | Actual same-local-map target collision, anchor order and table span rendering collision remain Changed |
| Independently bound historical bridges | Complete old root generated bridge Same, authored bridge Changed; activity bridge Same/Changed |
| Absent/swapped/foreign/future/candidate proof | Unknown; wrong bytes/owner/artifact/version cannot qualify old proof; incoming/manual kinds never create proof |
| Repeat/restart/ack/bulk/recovery/return | Pure operational events supply no old proof; retained slots and complete=None remain frozen even when candidate-to-candidate comparison is Same |
| Organisation | Stable-key root title/section rename, module reorder and section move Same; ordered payload and authored anchor order Changed |
| Formatting | Classes/styles/decorative emphasis/ordinary spaces Same, including wrapper-boundary and no-invented-space controls |
| Educational meaning | Case/punctuation/numbers/order, heading levels, quotes/deletion/rules/breaks, numbered-div list starts/parity, table cells/spans, media/image/link labels/targets, escaped punctuation and Unicode preserved |
| Code | Inline/block, short/long backticks, decoded descendants, exact spaces/terminal newline and language preserved; conflicting/control-bearing languages and unsupported meaningful nested attrs Unknown |
| Transport | Independently owner/origin/type/unique-ID-qualified forceview Same; wrong cm/origin/type, unknown queries, duplicate IDs, file transport without binding and meaningful fragments Changed or rejected; old targets requalify independently |
| Privacy | Account/nav/form/input/script/style/hidden/secret-URL sentinels excluded; unsupported secret-containing code DOM Unknown; no raw DOM persisted |
| Completeness | Complete empty detail Known empty; authority=false and omitted detail Unknown(IncompleteContent) |
| Malformed/unsupported | Empty/NUL/invalid UTF-8/foreign old scaffold, duplicate old/fresh keys, unbalanced tokens, unsupported meaningful attributes/media and unsafe images Unknown |
| Bounds ±1 | Actual selected/aggregate/legacy input 10 MiB, strings/code 1 MiB, URL 16384 bytes, anchors 4096, language 128, depth 128, 10000 blocks and 100000 tokens including organisation; overflow all-or-Unknown |
| Historical/codec budgets | Retained legacy block/token bounds execute ±1; encoded/decoded 32 MiB sidecar budgets check lengths before allocation; actual production codec remains Plan 02 |
| Binary | Exact observed Same/Changed; missing history and retained-not-observed Unknown |

The event checks above prove the **comparison interface's** non-adoption boundary, not an implemented publisher/ack command. Actual publisher/ack/recovery/return acceptance belongs to the owning later plans. The real CLI controls independently inspect TOML, paths, baselines, reviews, edited bytes, nested work and repeat snapshots; they never use this comparator as their expected-result oracle.

## Exact test-local handoff and implementation boundaries

`tests/support/semantic_probe.rs` defines test-local equivalents of the canonical Plan 02 types: SemanticKind, SourceKind, Surface, StudyTag (including Cell/HeaderCell spans), LinkTarget, StudyToken, StudyBlock, OrganisationBlock, StudyObservation, UnknownReason, Projection, ContentComparison, NoteInput and LegacyEvidence. It exposes:

- `observe_note(NoteInput<'_>, authority: bool) -> Projection`
- `project_legacy(bytes: &[u8], kind: SemanticKind, owner: &str, historical: Option<&HistoricalProof>) -> Result<LegacyEvidence, UnknownReason>`
- `compare_legacy(&LegacyEvidence, &StudyObservation) -> ContentComparison`
- `compare_known(&StudyObservation, &StudyObservation) -> ContentComparison`

Supporting test seams are `qualify_history` (independently retained observation plus expected artifact/version and exact byte binding), `validate`, `target`, `sidecar_budget` and `compare_binary`. HistoricalProof fields are private; rejected binding does not construct a proof. No future production symbol is imported. Current Course/Activity selected DOM enters scraper before htmd; organisation is retained separately from ordered study payload. Complete comparisons validate both operands independently. Source kind interprets authored/generated roles, not a blanket enum-change update.

The bounded legacy reader is deliberately **not a general Markdown parser**. It proves the required simple paragraph/fence and invariant linked-h3 destination slots. Rich unsupported legacy syntax stays Unknown rather than being flattened or guessed. Missing historical language/anchor absence never becomes full Same. A full source-provenance bridge needs independently retained old evidence; legacy fixture rows are stripped of all semantic/provenance fields and referenced semantic sidecars, while preserving source/rendered baselines and personal kind/state.

The forward pure prototype has no filesystem or publication API and stores no raw HTML. Plan 02 still owns production observation/codec/loading/path validation/publication/review persistence and independent parity. The length-only sidecar budget seam is intentional: no production codec implementation is smuggled into Plan 01. Display `fragment`, `render_course`, `render_activity`, sanitizer signatures and product bytes are unchanged.

## Continuation deviations, issues and security review

- Followed approved D-13, not a new policy change. The original Rule 4 checkpoint is resolved by the user's **Revise the boundary** decision and revised docs `caa5925`/independent REVIEW. No parser package is proposed or installed.
- **Rule 2 — missing critical bounds:** final self-review added pre-insertion retained legacy block/token counters and ±1 controls, preventing the bounded byte reader from allocating an oversized partial map. Included in `d97d6b5`; exact probe/full Markdown pass afterwards.
- Test authoring corrections (distinct section fixture ID and borrow-safe duplicate clone) were local correctness fixes, not architectural deviations or omitted cases.
- SDK `state.load` still fails due to missing packaged core.cjs. Actual worktree STATE/config were read. Per explicit ownership, no SDK state/roadmap/requirement mutation ran; shared updates remain orchestrator-owned.
- Summary commit is force-staged only because Markdown is globally ignored and the user explicitly authorized this owned file. No SDK intentional skip was overridden.
- Pre-existing 27 product compiler warnings were left untouched. No unrelated source fix or new deferred-items file was allowed.
- Threat scan: no new production endpoint, auth route, schema or file trust surface. Fixture sidecar stripping uses contained paths in owned output trees. T-04-01-SEM/BASE/HIST/LOSS are covered by the full two-lane matrix and real CLI REDs; production mitigation is not claimed completed.
- Stub scan: no TODO/FIXME/placeholder or unconnected UI/product data. Empty collections/complete=None are intentional complete-empty or partial-history states, explicitly tested. Reserved production codec work belongs to Plan 02, not an unfinished Plan 01 implementation.

Version-specific documentation lookup: Context7 MCP unavailable; `command -v ctx7` found no CLI. Consulted pinned https://docs.rs/scraper/0.27.0/scraper/element_ref/struct.ElementRef.html for DOM attributes/ordered children/descendant text. Reused installed scraper/reqwest/htmd/toml_edit only; no download/install.

## Current gate outcome and next owner

**Empirical Plan 01 gate: GREEN.** Original history loss is correctly Unknown; supported first differences and fresh complete observations are non-vacuously proved. No new feasibility/policy blocker was found. Independent orchestrator spot-check is the remaining authorization step before Plan 02 production work; Phase 4 shared execution stays 0/11 until that check.

**User setup required:** None.

## Continuation Self-Check: PASSED

Verified all three test files exist; original `bd0584a`/`8c3518a`/`8a0d562`, approved `caa5925`, and new `4334923`/`ea9acfd`/`d97d6b5` are in this owned branch's ancestry. Each task commit contains only its intended owned test paths and no tracked-file deletion. `git diff --check` passes. Both exact CLI filters select one compiled expected RED; exact semantic selects one GREEN, full Markdown 10/10 GREEN; final all-targets has only the two owned REDs. This updated summary preserves the original collision/failure evidence and does not advance shared state or claim product completion.
