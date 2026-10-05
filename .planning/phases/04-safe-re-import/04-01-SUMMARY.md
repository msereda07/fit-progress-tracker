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
affects: [04-02, safe-re-import]
tech-stack:
  added: []
  patterns: [owned fixture trees, real subprocesses, fail-closed legacy experiment]
key-files:
  created: [tests/support/semantic_probe.rs]
  modified: [tests/moodle_import.rs, tests/moodle_markdown.rs]
key-decisions:
  - Do not classify ambiguous authored/generated headings by guessing from incoming content.
  - A parser dependency cannot restore provenance or attributes absent from historical bytes.
requirements: [MOOD-03]
requirements-completed: []
duration: 10 min
completed: 2026-10-05
status: blocked
---

# Phase 4 Plan 1: Legacy compatibility checkpoint Summary

**Real saved-CLI tests expose missing conflict reviews; actual rendered legacy bytes expose an unresolved authored-versus-generated heading collision.**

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
