# Phase 4: Safe re-import — Research

**Researched:** 2026-10-05
**Domain:** Rust CLI, Moodle refresh evidence, preservation and persistent review
**Confidence:** HIGH for current code/contracts; MEDIUM for proposed semantic compatibility and completeness heuristics

**D-13 planning revision (2026-10-05):** The old universal Markdown sufficiency hypothesis is refuted by recorded execution, not a pending parser decision. `04-02-PLAN.md` semantic_contract/persistence_contract now specify the canonical interfaces, field names, bounds and ownership; `04-COMPATIBILITY-REVISION.md` retains the empirical basis. Revised test-only gate remains pending; no Cargo run or Git mutation by this planner. Standard execute-phase atomic task/SUMMARY commits on isolated execution branches supersede planning-era no-commit execution wording; primary shared state remains orchestrator-owned.

<user_constraints>
## User Constraints (from CONTEXT.md)

The following implementation decisions and deferred ideas are copied verbatim from `04-CONTEXT.md:24–106,175–182`. Their provenance is that canonical user discussion, not independently invented policy. [CITED: .planning/phases/04-safe-re-import/04-CONTEXT.md]

### Carried forward — already locked

- Subject `<CODE>.toml` remains authoritative. Preserve manually added keys,
  comments, personal titles/kinds, ratings, completion, nested subtasks and local
  items. `.fpt.toml` remains app preferences only.
- Match by stable source identity and verified aliases, not filename. One source
  keeps one completable work identity across updates, disappearance and return.
- Never overwrite hand-authored files. Changed imported pages/files are numbered
  copies beside retained history; the same progress item points to the newest
  published copy, preserving its personal state.
- Restore a deleted local artifact at its tracked path when its source remains
  available; do not create duplicate work. An unchanged refresh is a no-op for
  study content/history/progress, except genuine recovery/reconciliation state.
- Authentication/passwords/tokens do not belong in subject files, Markdown,
  app-preference TOML, diagnostics, diffs or planning artifacts.
- Retained missing-source work still contributes through its existing rated
  leaves; source status does not silently alter weighted progress.

### What counts as changed

- **D-01:** Only meaningful study-content changes count as upstream content
  updates: useful text, meaningful links or file bytes. Ignore formatting-only
  source differences when study Markdown/file content is unchanged.
- **D-02:** Upstream title/section renames and moves without study-content changes
  are separate **organisation changes**, not ordinary content updates. Preserve
  personal titles and progress.
- **D-03:** Retry success, restored downloads and online-to-local link repairs are
  **local recovery**, not evidence that upstream study content changed. A genuine
  change to a source link target still counts under D-01.
- **D-04:** Local edits with unchanged upstream content are preserved quietly.
  Raise an edited-note conflict when upstream content also changes.

### Change and conflict alerts

- **D-05:** Refresh prints a summary plus attention items. Include counts for
  additions, content updates, organisation changes, recoveries, missing sources
  and failures; list affected items needing attention rather than every unchanged
  item. Use human-readable titles and actionable paths.
- **D-06:** Content-update and conflict markers persist in subject TOML and item
  listings until explicitly reviewed. Subsequent unchanged refreshes do not erase
  pending review. Missing-source state is factual and remains visible regardless.
- **D-07:** Support per-item acknowledgement and bulk acknowledgement of ordinary
  clean updates. Edited-note conflicts require individual review. Acknowledgement
  does not delete historical copies or change ratings/completion; it does not
  clear a factual missing-source marker.
- **D-08:** An edited-Markdown conflict report includes the preserved local path,
  new numbered path, reason and a textual diff. Binary files show paths/status
  without text diffs. Clearly identify which versions a diff compares; student
  edits must not be misclassified as upstream change.

### Missing upstream items

- **D-09:** Mark a previously imported source missing after the first verified
  complete check of its relevant source scope establishes absence. Failed
  requests, omitted captures, skipped pages, depth limits and truncated traversal
  are not evidence of disappearance.
- **D-10:** In unverified parts of an incomplete refresh, retain the last known
  source status and report an incomplete-check warning. Do not infer missing
  sources there. Independently verified scopes can still be reconciled; a failed
  detail fetch must not invalidate positive source observations elsewhere.
- **D-11:** Keep missing-source items in their existing normal CLI sections with
  a **missing upstream** badge. Retain files, ratings, completion, subtasks and
  progress contribution; do not delete, relocate to a new display group or reset
  study work because its source disappears.
- **D-12:** When the same source returns on a verified refresh, clear its factual
  missing marker automatically, report the return and reuse its original work
  identity. Returning alone needs no acknowledgement; any accompanying content
  update/conflict remains subject to the pending-review rules.

### Agent discretion — explicitly delegated for planning

- The rename/section-move discussion was not completed. On requesting planning,
  the user selected **Use captured decisions**, explicitly delegating a
  non-destructive policy consistent with stable identities, preserved personal
  titles and numbered copies. Choose and document how source reorganisation maps
  to local section associations/paths. Do not rename/move personal files or break
  retained local links; organisation-only events must not create duplicate work.
- Exact metadata/schema field names, CLI command spelling, event grouping,
  semantic comparison and legacy-baseline compatibility, source-scope coverage
  representation, bounded diff format/algorithm and acknowledgement targeting.
- Choose minimal dependencies and retain existing preservation/publication
  patterns. Investigate any dependency need; do not assume new dependencies or
  broad refactors have been approved.

### Deferred Ideas (OUT OF SCOPE)

- Approved OpenPencil Obsidian designs, linked section/item notes, graph sizing,
  remembered in-Obsidian login, local-folder adoption and UI course multiselect
  are a later integration scope; they do not turn this phase into frontend work.
- Public FIT crawling remains Phase 5. Semester-wide import remains Phase 6.
- Multi-user/concurrent-editor synchronisation and automated content merging were
  not requested; retain the existing checked-write/preservation contract.
</user_constraints>

## Project Constraints (from AGENTS.md)

- Keep human-editable subject folders and `<CODE>.toml` authoritative; `.fpt.toml` contains app preferences only. [CITED: AGENTS.md:10–16]
- Deliver both saved and live import; preserve manual edits, local work and progress. Never require a password in shareable subject files. [CITED: AGENTS.md:14–16]
- Keep the shared normalized course/section/item model and separate input adapters. Reuse existing HTTP/runtime dependencies and one authenticated Moodle session; do not assume VUT APIs grant Moodle access. [CITED: AGENTS.md:22–29]
- Use an HTML parser/converter, not regex HTML parsing; no TUI dependency is required for this CLI scope. Follow the actual code's conventions. [CITED: AGENTS.md:27–41]
- Work inside GSD. This research entered through `gsd-sdk query init.phase-op 4`; only this file is authorized for writing. User prohibitions override `commit_docs: true`: no commit, staging, branches, product edits, login/browser runs, credential/profile reads, planning logs or other phases' plans. [VERIFIED: init.phase-op 4 output] [CITED: AGENTS.md:50–60; current research request]
- No project skills or knowledge graph matched the explicit discovery paths; no graph was generated. Loaded testing and minimal-dependency skills inform output/state assertions and reuse-first recommendations. [VERIFIED: glob of .claude/skills/**/SKILL.md, .agents/skills/**/SKILL.md, .planning/graphs/graph.json, graphify-out/graph.json; skill tool]

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|---|---|---|
| MOOD-03 | Student can repeat an import without losing locally edited files, ratings, completion, subtasks, or manual items; upstream changes are flagged. | Three distinct comparisons, non-clobber publication, compatibility bridge, persistent review, real CLI tests. |
| MOOD-04 | Student can retain local items and progress when a source disappears upstream, with the missing source flagged. | Positive observations independent from inventory coverage; scoped negative evidence; normal-list badges and stable return identity. |

Descriptions are verbatim requirements. [CITED: .planning/REQUIREMENTS.md:19–20]
</phase_requirements>

## Summary

Phase 3 already supplies identity upserts, verified file aliases, immutable source/rendered baselines, safe numbered publication, failure retention and restoration. Extend these rather than replacing the importer. The missing pieces are semantic classification, independent coverage evidence, durable review records and CLI integration. `artifact_unchanged` currently requires equality of **both** upstream and rendered bytes; notes' upstream bytes are already Markdown rendered with an empty local-link map, not raw HTML. Local-link repair and title changes can therefore create new copies today. [VERIFIED: src/storage/import.rs:47–181,252–265,296–465; src/import/saved.rs:731–747]

Neither `Course` nor `ImportReport` carries inventory coverage or change events. Live `truncated`/`access_expired` and diagnostic strings are useful warnings, but are not proofs of completeness. The DOM parser accepts one course section and merges detail files into an aggregate list. Absence cannot safely be inferred from that aggregate. Keep source existence, transfer/publication status and pending review as separate dimensions. [VERIFIED: src/import/mod.rs:57–81; src/import/live.rs:14–20,105–184; src/import/moodle.rs:431–437,661–673,675–745]

**Primary recommendation:** Implement evidence-bearing refresh through the shared publisher: observe and compare first, publish non-destructively, reconcile only certified scopes, commit review/status through the existing checked TOML write, then print one shared summary. Use no new dependencies by default. This is a delegated implementation recommendation, not an additional user decision. [CITED: 04-CONTEXT.md:D-01–D-12 and Agent discretion]

## Architectural Responsibility Map

This is a proposed CLI architecture implementing the locked contracts; no frontend server/database/browser UI is being introduced. [CITED: 04-CONTEXT.md:9–18,93–106]

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Positive observations and inventory completeness | CLI input adapter | Shared DOM extractor | Input provenance and fetch/capture outcomes are known here. |
| Useful text/link semantics | Shared import processing | DOM sanitizer/renderer | Compare before local link rewriting or path allocation. |
| Stable work identity, artifacts, review and missing state | Local storage/TOML | Shared publisher | Subject manifest owns durable state; artifacts are not extra progress items. |
| Numbered publication/restoration | Local filesystem publisher | Shared import processing | Preserve every existing file; expose only successful paths. |
| Listing/review/ack/summary | CLI | TOML/storage | Reload authoritative state; targeting and display are not collector responsibilities. |
| Authentication and file access | Existing HTTP/session adapter | Owned browser connector | Reuse delivered boundary; no Phase 4 auth redesign. |

## Standard Stack

Retain the checked-in stack; this is not a version-upgrade phase. Registry searches confirmed current listed core versions; versioned author documentation confirmed capabilities and publication dates. Existing package names below are recorded dependencies, not new installation approvals. No slopcheck/install was run because no external package installation is recommended. [VERIFIED: Cargo.toml:9–15; cargo search toml_edit/scraper/htmd --limit 1] [CITED: 04-CONTEXT.md:103–106]

| Core dependency | Existing constraint | Purpose | Verification |
|---|---|---|---|
| `toml_edit` | `=0.25.15` | Targeted document mutation, comment/decor preservation | Current registry result `0.25.15+spec-1.1.0`; author docs dated 2026-09-11. [VERIFIED: cargo search] [CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/] |
| `scraper` | `=0.27.0` | DOM extraction and semantic fragments | Current registry result `0.27.0`; author docs dated 2026-09-25. Parsing recovers rather than failing hard. [VERIFIED: cargo search] [CITED: https://docs.rs/scraper/0.27.0/scraper/html/struct.Html.html] |
| `htmd` | `=0.5.5` | Preserve delivered HTML-to-Markdown behavior | Current registry result `0.5.5`; author docs dated 2026-07-27. [VERIFIED: cargo search] [CITED: https://docs.rs/htmd/0.5.5/htmd/] |
| Rust standard library | Rust/Cargo 1.96.0 available | Maps/sets, bounded reading, diff output and tests | Probed runtime; project edition is 2024. [VERIFIED: rustc --version; cargo --version; Cargo.toml:4] |

Supporting dependencies remain `reqwest` constraint `0.13.2` with cookies and `tokio` constraint `1.49.0` with rt/net/time. Existing browser protocol dependencies remain untouched. These are manifest constraints, not claims about the newest registry or exact lockfile resolution. [VERIFIED: Cargo.toml:9–15]

**Installation:** None. Existing scraper/htmd/toml_edit/std serve the bounded source profile. D-13 historical absence yields Unknown, not a parser-install remedy. A separately reproduced syntax limitation may require new authorization/audit; no Markdown/diff/hash/framework install approved. [CITED: 04-CONTEXT.md:D-13; 04-02-PLAN.md]

## Current Behavior and Gaps

Locations refer to actual working files read in this session, including delivered uncommitted work. Historical Phase 3 verification is cited only as historical evidence; no tests were run during this research. [VERIFIED: file reads; git status --short --untracked-files=no] [CITED: 03-VERIFICATION.md:9–24]

| Boundary | Current behavior | Phase 4 gap / planning consequence |
|---|---|---|
| Shared records | `Course` has sections, aggregate file references and diagnostics; `ImportReport` has manifest/root path/total work count/diagnostics. | Add evidence and event output; total work count is not additions. [VERIFIED: src/import/mod.rs:57–81] |
| Work upsert | Stable `source_id`; personal title/kind/state retained; existing row's `section` updated. A sourceless row can associate through supplied path. | Snapshot source organisation **before** upsert; retain deliberate manual association protections. Path matching is not new source identity. [VERIFIED: src/storage/import.rs:86–181] |
| Section upsert | Updates source title/URL but preserves title/path. | Already supports frozen paths; add organisation comparison before mutation. [VERIFIED: src/storage/import.rs:47–85] |
| Versioning | Compares latest upstream+rendered bytes; unchanged existing regular file is retained without checking destination edits; failures retain old regular path. | Quiet local edits are partly supported, but cannot classify conflict/update/recovery or persist review yet. [VERIFIED: src/storage/import.rs:252–265,305–335,446–462] |
| Path allocation | A version uses `preferred`; an absent tracked current path is reused even when version requested. | Changed upstream during deletion needs explicit restoration/version policy; changed notes after a rename must stay beside history, not relocate to newly inferred directories. [VERIFIED: src/storage/import.rs:208–247] |
| Baselines | Latest version stores immutable source/rendered paths; source/rendered may share a binary file. | Add versioned semantic evidence, preserve old baseline bytes and paths; never overwrite them for migration. [VERIFIED: src/storage/import.rs:372–412,496–505] |
| Saved fallback | Tracked destination bytes are not reused as upstream; retained source/rendered baselines can supply unavailable saved input. | Carry `RetainedBaseline` provenance: this is not a new remote-byte observation or proof of upstream completeness. [VERIFIED: src/import/saved.rs:438–459,513–519] |
| Root note | Source-only and localized render; published dependency-first with cycle edges online. No root work item. | Root updates/conflicts need artifact targeting and attention output even without a work item; link target version churn is recovery, not content. [VERIFIED: src/import/saved.rs:637–655,665–764; src/import/markdown.rs:380–474] |
| Saved scanner | Omitted detail is silently absent; ambiguous/invalid captures are diagnostics; section captures currently set directory provenance only. | Explicit per-capture/per-scope coverage, not “directory scan finished => complete course.” [VERIFIED: src/import/moodle.rs:300–407] |
| Root DOM validation | Requires course context/heading and at least one section; duplicate section/module IDs are skipped. | Successful parsing is not complete inventory. Shallow sections and duplicate IDs must weaken negative evidence. [VERIFIED: src/import/moodle.rs:418–437,468–499] |
| Detail/section merge | Detail HTML may become `Some("")`; files union inline/detail; sections clone+merge known modules and reject unknown ones. | Empty accepted detail is not automatically complete listing; record exact observations per surface before union. Rejecting a new module in a shallow section leaves that scope incomplete. [VERIFIED: src/import/moodle.rs:649–673,696–745] |
| Live collector | Root verified, BFS known useful pages, depth/page limits, expiry stops authenticated requests; materials can fail individually. | Capture positive evidence before fetches; root inventory may remain valid despite failed details; independently fetched section scopes can remain valid despite later expiry. [VERIFIED: src/import/live.rs:88–263] |
| Live reporting | `finish_collection` prints diagnostics and can return `Err` after successful partial publication; file failures can appear in both material count and diagnostics. | Shared refresh summary must print before partial error; deduplicate failures by source+stage. Do not lose report through `?` or double-print diagnostics. [VERIFIED: src/import/live.rs:312–386; src/cli.rs:361–402,425–440] |
| Local list | Filesystem `TRACKED/MISSING/FILELESS/FAILED/...`; histories excluded from untracked files. | Add independent `missing upstream`, `update pending`, `conflict pending` badges; filesystem MISSING is not upstream absence. [VERIFIED: src/storage/discovery.rs:58–131; src/cli.rs:688–731] |
| CLI destination | Explicit imports bypass semester preferences; normal subject resolution requires `CODE-title` directories. | Review must also reach explicitly imported arbitrary destinations without whole-folder adoption. [VERIFIED: src/cli.rs:131–207,305–327,442–451] |
| Checked persistence | Parse/validate on load; progress derived separately; compare-before-rename single-writer contract. | Validate new optional fields on every command, retain unknown keys/comments and do not promise a transaction across files+manifest. [VERIFIED: src/storage/manifest.rs:21–58,716–743; src/storage/import.rs:566–667] |

## Architecture Patterns

### System Architecture Diagram

Proposed data flow; all branches implement the locked preservation/evidence rules. [CITED: 04-CONTEXT.md:D-01–D-12]

```text
saved capture set                  selected live course/session
       |                                      |
       +----> source-bound DOM extraction <---+
                         |
          +--------------+-------------------+
          |                                  |
   positive observations            per-surface coverage
   useful text/links/files          complete / unverified + reason
          |                                  |
          v                                  |
load + validate authoritative TOML and immutable baselines
          |
semantic upstream comparison + independent local-edit/render comparison
          |
          +-- unchanged/formatting --> keep original quietly
          +-- organisation only ---> metadata; retain paths
          +-- recovery ------------> restore or non-clobber relink
          +-- meaningful change ---> numbered copy; durable review
          +-- failure/unknown ------> old usable files + warning
          |
          +---------- scoped absence/return reconciliation <--- coverage
                         |
                 checked TOML write
                         |
                summary + attention paths
                         |
          later CLI list/review/ack reloads same TOML
```

### Minimal Component Responsibilities

Recommendations below reuse existing boundaries; add at most one small pure comparison/diff module if needed to keep responsibilities readable. No new framework or generic synchronization subsystem. [CITED: 04-CONTEXT.md:102–106]

| File | Responsibility |
|---|---|
| `src/import/mod.rs` | Shared evidence/event types and additive `Course`/`ImportReport` fields. |
| `src/import/moodle.rs` | Verified source observations, surface-specific inventories, saved evidence; explicit completeness validation. |
| `src/import/live.rs` | Populate unverified reasons at fetch/depth/budget/expiry boundaries; pass evidence unchanged; preserve partial-publication reporting. |
| `src/import/refresh.rs` | Typed selected-source projection before sanitizer loss, partial legacy reader, canonical bound semantic codec; later bounded diff helpers. Display renderer in markdown.rs stays unchanged. |
| `src/import/saved.rs` | One shared refresh orchestration: snapshot old metadata, associate aliases, compare, publish, record events, reconcile scopes, save. |
| `src/storage/import.rs` | Classified publication, durable semantic/review/status mutation, acknowledgement and metadata validation. |
| `src/storage/manifest.rs` | Existing reload/target resolution/checked write/progress helpers; no storage authority replacement. |
| `src/storage/discovery.rs` | Exclude added sidecars from untracked listing; keep filesystem state independent. |
| `src/cli.rs` | Shared sanitized report renderer; list badges; review/ack one-shot and shell; explicit manifest addressing. |
| `tests/support` and existing Moodle suites | Owned sanitized fixtures and full state/output assertions. |

### Pattern 1: Independent Evidence Planes

The proposed types below are interface sketches, **not existing API** or a promise of compilation. Their purpose is to prevent the observed aggregate-list and global-boolean traps. Existing `Course` and `LiveCollection` should carry this evidence rather than deriving it later from diagnostic text. [VERIFIED: src/import/mod.rs:57–65; src/import/live.rs:14–20] [CITED: 04-CONTEXT.md:D-09,D-10]

```rust
// Proposed additions to src/import/mod.rs; String IDs reuse current Source.id.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum ScopeKind { CourseSections, SectionModules, InlineFiles, DetailFiles }
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct ScopeKey { pub owner_source_id: String, pub kind: ScopeKind }
pub enum Coverage {
    Complete,
    Unverified { reason: &'static str },
}
pub struct ScopeObservation {
    pub key: ScopeKey,
    pub coverage: Coverage,
    pub members: std::collections::BTreeSet<String>, // source IDs / canonical aliases
}
pub struct RefreshEvidence {
    pub observed_sources: std::collections::BTreeSet<String>,
    pub scopes: Vec<ScopeObservation>,
}
pub enum MaterialProvenance { ObservedBytes, RetainedBaseline, RetainedIncomplete }
// Course.evidence: RefreshEvidence (adapter-produced)
// Add provenance to private Pending/BytesSource use, not forgeable staged files.
```

**Authoritative negative-evidence rule:** For a retained imported source, first match any positive observation through primary identity or a verified owner-bound alias. Positive observation clears factual missing, even if content fetch fails. Otherwise mark missing only if the current refresh has complete coverage of all alternative discovery scopes that could still contain it. An unverified alternative blocks absence. An absent parent can establish absence of its descendants only when parent absence itself is certified and those descendants depend on that parent. Do not use mere string prefixes as universal proof of ownership. [CITED: 04-CONTEXT.md:D-09–D-12; 03-LIVE-CONTRACTS.md:123–125,139–141]

**Persisted association:** Use `source_scopes` on imported work/artifacts (array of scope references encoded as small tables or strings) to retain where a source was observed, including inline versus detail. `source_section_id` records upstream organisation independently from local `section`. Carry owner+alias resolution through the same file-group association used for publication before generating missing/return events. Repeated course-level URL appearances across summaries need all observed alternative sections, not just the deterministic first progress section. [CITED: 04-CONTEXT.md:D-02,D-09,D-10] [VERIFIED: src/import/moodle.rs:217–254; src/import/saved.rs:361–436]

**Move-aware absence:** A complete old section proves “no longer in this section,” not “module disappeared from the course.” Before marking a movable module missing, require a certified whole-course module inventory or complete module scopes across all possible destination sections. A shallow/unverified sibling section can contain the moved module and therefore blocks disappearance, while a positive observation in that sibling still proves return/presence. Persisted old memberships are discovery history, not an exhaustive list of possible future locations. Apply the same rule to course-owned direct files that can move among summaries; owner-bound detail files remain scoped to their actual module. [CITED: 04-CONTEXT.md:D-02,D-09,D-10; 03-LIVE-CONTRACTS.md:125]

### Coverage and Observation Rules

These are recommended conservative certification rules, not claims that Moodle guarantees them for every theme. Implement the tested supported markup; emit unverified warnings for unsupported/shallow/ambiguous documents. [CITED: 04-CONTEXT.md:D-09,D-10]

| Surface/outcome | Positive evidence | Negative evidence allowed |
|---|---|---|
| Verified root with complete course-section inventory | Observed sections and modules immediately | Absent sections only if whole section listing is certified; absent modules only in independently complete module lists. |
| Root shallow section/card linking a full section | Section exists; any modules actually present exist | No missing modules from the shallow list. Fetch full section or warn. Root success does not override this. |
| Valid complete full section | Its modules, inline text/files | Its section-module scope; inline-file surfaces independently checked. Validate IDs/links/course context before committing observations. |
| Saved full root capture | Root sections/modules present in the capture | Only demonstrably complete supported root/section surfaces. Saved collection scan completeness is not capture completeness. |
| Omitted/ambiguous/invalid saved detail | Root observation of owner retained | No detail-file absence; keep previous detail baseline and source status. |
| Valid detail with complete educational content/listing | Module detail/files | That detail-file scope only; distinguish a positively empty listing from missing expected containers. |
| Failed detail request, context mismatch, depth limit, page budget, expiry | Root/other accepted observations survive | No negative evidence for failed/skipped scopes. Other complete scopes remain usable. |
| File listed but download fails / 403 / 404 | File source is observed | Not disappearance; transfer failed. Do not mark missing from HTTP status alone. |
| Saved binary omitted but URL still listed | Reference is observed; byte verification unavailable | No byte-update evidence; retained baseline is fallback only. |
| Same source returns but details/file cannot be fetched | Clear missing from verified positive observation | Leave failure/content uncertainty visible and retain prior files/review. |

Completeness checks must run before HTML parser recovery erases evidence of truncation. Retain bounded original input long enough to check expected document/container termination, supported full-list versus shallow markers, pagination/lazy-load indicators, duplicate/conflicting IDs and required listing containers. Absence of parser errors is insufficient; presence of arbitrary parser errors is also not a universal incompleteness test. Treat structural closure checks as necessary guards, not a proof of server exhaustiveness. These heuristics require fixtures and remain MEDIUM confidence. [CITED: https://docs.rs/scraper/0.27.0/scraper/html/struct.Html.html] [ASSUMED: supported Moodle full/shallow markup can be conservatively certified with structural guards]

The present full-section application rejects modules not known from the root and saved section pages do not apply educational content. For shallow-root support, reuse source-bound extraction to admit verified module rows **inside an already verified selected-course section**, cross-checking numeric ID, URL and type before adding them to the registry. Do not broaden traversal to arbitrary same-host links. If this cannot be proved for a section response, leave it unverified; do not count rejected unknown modules as absent. This is a bounded reconciliation gap, not a new bulk/public crawler. [VERIFIED: src/import/moodle.rs:354–364,704–741; src/import/live.rs:21–55] [CITED: 04-CONTEXT.md:D-09,D-10]

For legacy rows without `source_scopes`, infer only defensible scopes from owner, source type and existing section association. Folder files may have appeared in inline or detail; conservatively require both potential scopes until reliable membership is established. Course-level files require coverage across possible summaries, not just one retained section. Write scope metadata only when it adds real evidence; no timestamp/run counter on every unchanged refresh. [CITED: 04-CONTEXT.md:D-09,D-10; unchanged-no-op contract]

### Pattern 2: Three Comparisons, Not One “Changed” Boolean

Proposed state separates (1) upstream study semantics, (2) current local bytes versus the exact rendered baseline for **that path**, and (3) newly rendered local links/layout versus prior generated output. Organisation compares source metadata separately, before upserts replace it. [CITED: 04-CONTEXT.md:D-01–D-04] [VERIFIED: src/storage/import.rs:252–265; src/import/saved.rs:731–747]

```rust
// Proposed storage comparison API; preserve the existing public wrapper if useful.
// Canonical enum/types live in refresh.rs per 04-02 semantic_contract.
pub enum ContentComparison { Same, Changed, Unknown { reason: UnknownReason } }
pub struct ArtifactAssessment {
    pub upstream: ContentComparison,
    pub local_edited: Option<bool>, // None = baseline/read cannot prove it
    pub rendered_changed: bool,
    pub local_missing: bool,
    pub previous_path: Option<String>,
    pub retain_incomplete: bool,
}
pub fn assess_artifact(
    subject: &std::path::Path, doc: &toml_edit::DocumentMut,
    input: &ArtifactInput, kind: SemanticKind, incoming: Option<&Projection>,
    provenance: MaterialProvenance, content_authority: &ContentAuthority,
) -> Result<ArtifactAssessment, String>;
```

| Upstream | Local | Action / classification |
|---|---|---|
| Same | Edited, present | Preserve quietly; do not clear pending review. |
| Same | Clean, render differs only through valid local-link mapping | Non-clobber numbered generated relink if needed; classify recovery, not update; no extra work. |
| Same | Edited, render needs link repair | Preserve original; publish a generated recovery sibling if necessary, label recovery; do not raise upstream conflict. |
| Same | Tracked path missing | Restore at that tracked path using its committed rendered baseline when needed for link stability; classify recovery; no history inflation. |
| Changed | Clean | Publish numbered sibling; point same work to it; append clean-update review. |
| Changed | Edited | Preserve exact original bytes; publish numbered sibling; append conflict review with both paths/reason. |
| Changed | Missing | Restore historical tracked path from committed baseline first when available, then publish numbered new copy beside it; report recovery+update distinctly. Never silently put new content in the old history slot. |
| Unknown baseline/comparison | Any | Preserve files/status; warn and retain a separately identified candidate if useful. Do not invent a clean comparison or silently replace the baseline as “unchanged.” |

These actions resolve delegated mechanics while retaining the locked behavior. A recovery-only generated sibling is history of local publication, not an upstream update; carry unchanged semantic revision across it and preserve the previous review records. Avoid relink loops by recording the final rendered baseline. [CITED: 04-CONTEXT.md:D-01–D-08 and Agent discretion]

### Semantic Baseline and Legacy Compatibility

**Verified starting point:** `upstream` for notes is generated Markdown with original web links; `rendered` uses successful local paths. Both contain generated titles, anchors and layout. Binary upstream/rendered bytes generally agree. Raw authenticated HTML must not be persisted. [VERIFIED: src/import/saved.rs:84–103,731–746; src/import/markdown.rs:331–379] [CITED: 03-LIVE-CONTRACTS.md:12]

**D-13 revised implementation:** Generated source-only Markdown is historical partial retained evidence plus display/parity evidence, NOT the complete fresh comparator. observe_note consumes validated normalized source kind and selected fragments BEFORE sanitizer/htmd. Typed StudyObservation distinguishes generated target/organisation from authored Label payload, retains language/exact code/authored anchors/list/table spans/order, and compares known observations directly. project_legacy returns LegacyEvidence with meaning-invariant aligned retained slots, gaps and optional independently bound complete history. Incoming/personal kind cannot supply old authorship or attribute absence. No raw auth DOM or general parser dependency. Exact types/bounds/codec are in 04-02-PLAN.md; 04-01 proves test-local equivalents. [CITED: D-13; 04-COMPATIBILITY-REVISION.md; 04-02-PLAN.md]

Split root semantics into stable keyed blocks: course introduction/section summary by source ID, module inline content by module ID. Compare block payloads independently from root section/module order and titles. Otherwise a section move changes root-note bytes and wrongly raises an upstream edited-root conflict. A user-authored heading inside useful content remains study text, not organisation. Compare detailed note bodies separately from module title. A changed real link target remains content even if both targets map to the same local file; verified aliases can neutralize identity-equivalent transport variation, not arbitrary links. [CITED: 04-CONTEXT.md:D-01–D-04] [VERIFIED: src/import/markdown.rs:331–379]

**Revised compatibility gate precedes publisher replacement.** Actual historical LinkOnly/Label collisions and lost language/heading IDs must yield Unknown; fresh source-bearing roles/attributes prove Same/Changed including identical display. Retained first text/code-body/meaningful target changes remain Changed where invariant alignment is demonstrated. Whole escaped punctuation/Unicode/backtick/link/list/table/media/transport/resource matrix must run, not stop after collision or pass via universal Unknown. Existing bounded DOM/scanner sufficiency remains an empirical hypothesis, not package approval. [CITED: D-13; 04-01-PLAN.md]

Persist `semantic_format="study-source-v1"`, semantic_kind and semantic_baseline on successful COMPLETE note versions/known candidates. Sidecar .fit-semantic-ID-N.bin is canonical UTF-8 TOML with format/artifact/owner/publication_ref and stable blocks/ordered tokens/organisation, encoded and validated by existing toml_edit under Plan 02 bounds. Loader uses ORIGINAL validated doc before upserts; wrong types/unsafe paths refuse, safe missing/corrupt/foreign/future payload Unknown. Array position binds version, not orphan-skipped suffix. Exact old Markdown equality avoids churn only; it does not prove complete source-semantic Same or license incoming bootstrap. Old study-v1 is partial, not relabeled complete. [CITED: D-13; 04-02-PLAN.md]

Do not eager-migrate/adopt legacy history. First lossy repeat may persist unverified status/candidate as genuine reconciliation, with success/history/work bytes exact; subsequent identical Unknown repeats converge to exact snapshot. Proven retained change may publish new complete fresh sidecar; Unknown candidates never advance successful versions/path/reviews on repetition or acknowledgement. New COMPLETE imports publish bound known evidence and next observations remain known, not permanent Unknown. Rendered baseline exact bytes detect local edits independently; preserve version-bound review references. [CITED: D-13; 04-02-PLAN.md]

Partial content cannot become a shorter authoritative baseline: retain ENTIRE prior root and each affected detail, including baselines/reviews; independent complete artifacts/scopes proceed. First-partial explicit unverified has no complete semantic sidecar; later complete cannot invent history. Supported complete-empty is Known empty and new COMPLETE imports have known next comparisons. Authority signatures established in Plan 02 are wired to Plan 04 evidence by Plan 11, unchanged. [CITED: D-10,D-13; 04-11-PLAN.md]

### Pattern 3: Events at Source, Work and Artifact Granularity

Proposed common events represent changes, not every unchanged item. Source/work identity determines progress; artifact identity determines publication/review/diff. Root notes, folder notes and assignment support files often have no `work_item_id`, so do not implement review exclusively on `[[items]]`. [VERIFIED: src/import/saved.rs:499–509,599–621,637–655] [CITED: 04-CONTEXT.md:D-05–D-08]

```rust
// Proposed additions to ImportReport.
pub enum RefreshEventKind {
    Added, ContentUpdated, OrganisationChanged, Recovered,
    Missing, Returned, Failed, IncompleteCheck, ComparisonUnverified,
}
pub struct RefreshEvent {
    pub kind: RefreshEventKind,
    pub source_id: String,
    pub work_item_id: Option<String>,
    pub artifact_id: Option<String>,
    pub title: String,
    pub old_path: Option<String>,
    pub new_path: Option<String>,
    pub reason: &'static str,
}
// ImportReport.events: Vec<RefreshEvent>
// PublishedArtifact gains committed outcome/assessment (not inferred from filename).
pub fn reconcile_sources(
    doc: &mut toml_edit::DocumentMut, evidence: &RefreshEvidence,
) -> Result<Vec<RefreshEvent>, String>;
```

Choose and document summary units: additions/missing/returns count distinct work/source identities, content/recovery count distinct changed artifacts, organisation count distinct changed source entities, failures count distinct source+stage outcomes. Print units so one assignment brief plus three support files is not presented as four new tasks. Coalesce an item's attention line while listing every changed/conflicted artifact path beneath it. Root/artifact-only attention must remain independently addressable. A source can return and update in one run; count/report both facts without another task. [CITED: 04-CONTEXT.md:D-05,D-08,D-12]

### Persistent Review, Recurrence and Acknowledgement

Recommended additive fields/records below are delegated schema choices. Use small TOML mutations, not serialize/rebuild the whole manifest. Existing delivery `status = generated/local/failed/...` is a different enum from upstream status. [CITED: 04-CONTEXT.md:D-06,D-07,Agent discretion] [VERIFIED: src/storage/import.rs:625–630]

```toml
# Proposed imported item/artifact metadata, absent = legacy/unknown.
upstream_status = "present" # or "missing"; independent from artifact.status
source_section_id = "moodle:https://moodle.vut.cz:course:302503:section:141189"
# source_scopes: durable owner-bound references to observed discovery surfaces

[[artifacts.reviews]]
id = "review-1"             # stable within artifact, append-only sequence
kind = "conflict"           # or "update"; only genuine study-content updates
state = "pending"          # or "acknowledged"
previous_version = 1
published_version = 2
local_path = "Domácí úlohy/Zadání/index.md"
incoming_path = "Domácí úlohy/Zadání/index-2.md"
previous_source_baseline = "Domácí úlohy/Zadání/.fit-upstream-artifact-4-1.bin"
previous_rendered_baseline = "Domácí úlohy/Zadání/.fit-rendered-artifact-4-1.bin"
reason = "local-edits-and-upstream-content-change"
```

- Append a review only after successful numbered publication of a genuine changed upstream revision. First import and first successful retry after an initial failure are additions/recovery, not updates with a nonexistent old revision. Publication failure records failure/candidate state; it must not acknowledge, advance the successful baseline or pretend the new path exists. [CITED: 04-CONTEXT.md:D-03,D-06–D-08] [VERIFIED: src/storage/import.rs:360–465]
- Repeated same upstream revision creates no new review, clears none, and leaves acknowledged events acknowledged. A later `A → B → A` is a new observed change relative to B, even if bytes match old A history. Use revision sequence + stable artifact/review ID, not content-hash-only deduplication. [CITED: 04-CONTEXT.md:D-06,D-07]
- Keep all pending conflict events if later revisions arrive. Do not downgrade a pending conflict because the newest current artifact is clean. Reviews retain preserved local paths/baselines for each event. Derived item badge is conflict if any associated artifact has a pending conflict; otherwise update if any clean update is pending. [CITED: 04-CONTEXT.md:D-06–D-08]
- A per-item ack may acknowledge the current pending set for that item; reject ambiguous/rootless targets and validate before mutation. Allow explicit artifact+review targeting for root/folder/support files and multiple conflicts. Bulk clean ack must exclude an entire conflicted work/owner group, not just skip its conflict row while silently clearing other updates in that group. [CITED: 04-CONTEXT.md:D-07 and Agent discretion]
- Acknowledgement changes review state only. It neither adopts student edits as upstream nor resets progress, removes files/history or clears factual missing. Missing clears only through new verified positive observation. [CITED: 04-CONTEXT.md:D-07,D-12]
- Validate optional enums/types, unique review IDs, version references, every review/semantic path, source-scope ownership and unsupported future semantic versions on manifest load. Legacy absence is valid. Keep arbitrary hand-added unrelated metadata. [CITED: 04-CONTEXT.md:24–28; 01-CONTEXT.md:D-11–D-13] [VERIFIED: src/storage/manifest.rs:21–58; src/storage/import.rs:566–667]

### Delegated Non-destructive Rename/Move Policy

**Recommendation:** Freeze all existing directories, artifact stems and historical paths. Preserve local/personal titles. Record upstream title and section association separately; report organisation events without a content-review marker or upstream conflict. For changed content choose siblings of the **tracked artifact's directory/stem**, not the new upstream title/capture directory. New sources use current section paths; existing sources never cause duplicate work because of renames. This policy follows the saved design's path preservation and explicit Phase 4 delegation. [CITED: 03-SAVED-HTML-DESIGN.md:102–112; 04-CONTEXT.md:D-02,93–100]

Follow a verified upstream section move in the logical item association only if the item's current local section equals its last recorded source section and the target has no personal-title collision. Otherwise preserve its manual local association, update `source_section_id`, and report the divergence/collision as organisation attention, not import failure or duplicate work. Legacy rows can use the prior source-backed section to establish this comparison before upsert. Do not alter ratings, IDs, personal title/kind or subtasks. Keep order stable unless required for a newly added row. [CITED: 04-CONTEXT.md:D-02,Agent discretion] [VERIFIED: src/storage/import.rs:113–137]

Generated note headings/links can reflect new organisation in a non-clobber generated sibling when needed, but that is an organisation publication, not a content update/conflict. Preserve the old note and all retained links. A root note's reordered blocks must not cascade fake content updates to consumers. If the same refresh also contains a genuine study-text/link change, classify that artifact as a content update and apply local-conflict rules normally. [CITED: 04-CONTEXT.md:D-01–D-04,93–100]
This sibling rule requires known Same. D-13 Unknown may report observed organisation independently but freezes successful content path/history; candidates are not organisation-only publication/adoption. [CITED: 04-03-PLAN.md]

### Bounded Markdown Diff

Recommend a deterministic, bounded line diff using the Rust standard library: trim common prefix/suffix, line LCS only below a checked cell budget, merge nearby edits into hunks with limited context, and otherwise show a bounded replacement excerpt with an explicit truncation notice. It is a human-readable review aid, not an auto-merge algorithm or semantic classifier. No new dependency is needed to prototype this limited display. [CITED: 04-CONTEXT.md:D-08,102–106]

Proposed default ceilings: 256 KiB per diff input, 2,000 lines per input, 250,000 checked LCS cells, 200 output lines/32 KiB output, three context lines. These are engineering starting points requiring the performance fixture, **not user-approved content retention or import-size limits**. On limits/invalid UTF-8/read failure, show paths and why diff is bounded/unavailable; never truncate the stored artifact itself. [ASSUMED: these default display bounds are adequate for typical course notes]

Always label comparisons:

1. **Upstream study change display:** previous source-only Markdown baseline → published-version source-only baseline, ONLY alongside a proved Changed classification. Markdown is not complete source evidence; equal-display language/anchor updates use exact bound typed semantic references/explanation. Unknown candidate previews are explicitly comparison-unverified, not proof of upstream change.
2. **Edited-note conflict:** preserved local file → new published numbered file. This satisfies the actionable conflict view but may include personal edits/local link differences; explicitly say it is not proof of upstream change.
3. Optional **local edits:** previous exact rendered baseline → preserved local file, using the review's recorded baseline, not latest artifact metadata.

The comparison roles derive from the existing two baselines and D-08. Never substitute annotated destination bytes for upstream or run a shell diff with unsanitized arguments. Binary files show status/paths only. Sanitize terminal control sequences while retaining Markdown line boundaries; apply the same sanitization to headings, titles and reasons. [VERIFIED: src/import/saved.rs:443–457,731–746; src/import/live.rs:309–311] [CITED: 04-CONTEXT.md:D-08 and privacy contract]

### CLI End-to-end Integration

Suggested command spellings are delegated, not locked user commands. Retain pair-valued flag parsing; use `--all clean` rather than an unsupported bare boolean. [VERIFIED: src/cli.rs:101–123] [CITED: 04-CONTEXT.md:102]

```text
review-updates --semester YEAR/TERM --subject CODE [--item ID] [--section SECTION]
review-updates --manifest /explicit/destination/CODE.toml [--artifact ARTIFACT_ID]
ack-update --semester YEAR/TERM --subject CODE --item ID [--section SECTION]
ack-update --manifest /explicit/destination/CODE.toml --artifact ARTIFACT_ID --review REVIEW_ID
ack-update --manifest /explicit/destination/CODE.toml --all clean
list-items --manifest /explicit/destination/CODE.toml
```

Make manifest addressing mutually exclusive with workspace subject/semester addressing and bypass preferences for explicit manifest mode. Use `manifest::load`, not `load_subject` on arbitrary imported folder names; `load_subject` assumes a `CODE-title` folder. Scope this to listing/review/ack rather than redesigning all local-folder discovery. Reuse stable item IDs and existing `manifest::resolve` for title/numeric targeting where appropriate; imported review is top-level work, not a nested subtask source. [VERIFIED: src/cli.rs:163–207,305–327; src/storage/manifest.rs:121–251] [CITED: 04-CONTEXT.md:phase boundary and Agent discretion]

Both saved import and live `finish_collection` must invoke a shared report printer exactly once after the durable manifest outcome. Include additions/content/organisation/recovery/missing/failures and returns/incomplete checks; display outstanding pending attention even on subsequent unchanged refreshes. Do not print every unchanged item. For partial live publication, print the shared summary before returning non-success; retain existing protected-publication and cleanup behavior. `list-items` shows independent badges within its existing sections and unchanged progress, not a missing-items group. Help and interactive dispatch must reach review/ack as well as one-shot commands. [VERIFIED: src/import/live.rs:312–386,435–462; src/cli.rs:337–462,688–731] [CITED: 04-CONTEXT.md:D-05–D-12]

## Don't Hand-Roll

| Problem | Do not build | Reuse / bounded solution | Provenance |
|---|---|---|---|
| TOML preservation | Whole-manifest serialization or new database | `DocumentMut`, existing field/decor helpers and checked writes | [VERIFIED: src/storage/manifest.rs:21–58,729–743] [CITED: https://docs.rs/toml_edit/0.25.15/toml_edit/] |
| Source identity | Filename/byte equality as source identity | Existing owner-bound IDs, aliases and ambiguity rejection | [VERIFIED: src/storage/import.rs:29–46,86–181,599–654; src/import/saved.rs:399–436] |
| Safe publication | Overwriting “clean” files, bulk folder renames | Existing no-clobber publication and numbered path selection | [VERIFIED: src/storage/manifest.rs:716–743; src/storage/import.rs:208–247] |
| HTML interpretation | Regex HTML parser or new crawler framework | Existing scraper-based selected-source extractor and htmd renderer | [VERIFIED: src/import/moodle.rs; src/import/markdown.rs:297–315] |
| Authentication | Reopen SSO/OAuth/session implementation | Delivered session/collection boundaries | [CITED: 03-VERIFICATION.md; 04-CONTEXT.md:15–18] |
| Review merging | General three-way merge/synchronization engine | Preserve both files and show bounded labeled line diffs | [CITED: 04-CONTEXT.md:D-08,181–182] |

## Runtime State Inventory

This phase adds compatibility/reconciliation metadata; no runtime rename migration is authorized during research. Distinguish code/schema edits from inferred legacy evidence. No actual student subject, credential store or live-service state was inspected. [CITED: current research request]

| Category | Items found / investigation boundary | Required action |
|---|---|---|
| Stored data | Existing schema has subject TOML, item/source IDs, artifact versions and `.fit-*` baselines. Actual user data not inspected. [VERIFIED: src/storage/import.rs:372–412,566–667] | Backward-compatible lazy semantic/scope handling; preserve old files and progress; fixture-test old schema. No blanket rewrite. |
| Live service config | No Moodle configuration change is part of this phase; remote UI/database state not probed. [CITED: 04-CONTEXT.md:phase boundary] | Consume verified observations only; do not claim Moodle membership/delete evidence from inaccessible config. |
| OS-registered state | No registrations identified in the scoped import/storage/CLI files; OS registration stores not inspected. [VERIFIED: scoped file reads] | None proposed; do not rename processes/profiles/tasks. |
| Secrets/env vars | Explicitly not read; existing credential/session behavior remains out of this research. [CITED: current research request; 04-CONTEXT.md:privacy contract] | No key migration, credential copying or new persistent session state. |
| Build artifacts | Rust/Cargo present; compiled output/cache not inspected or modified intentionally. [VERIFIED: runtime version probes] | Later authorized executor builds/tests with unchanged dependency constraints; do not treat dirty delivered sources as generated disposable state. |

## Common Pitfalls and Compatibility Landmines

1. **Unknown baseline masquerading as changed.** `artifact_unchanged` currently returns false when a baseline cannot be read. Use a tri-state comparison and a visible warning; never generate a false clean update or adopt local edits as baseline. [VERIFIED: src/storage/import.rs:252–265] [CITED: 04-CONTEXT.md:D-01,D-04,D-08]
2. **Global completeness flag.** `truncated == false` can coexist with depth-limit or failed-page diagnostics. Certify each inventory separately. Keep root-listed source present even when its file/detail fails. [VERIFIED: src/import/live.rs:118–156,523–565] [CITED: 04-CONTEXT.md:D-09,D-10]
3. **Aggregate file union used for absence.** Inline/detail references union together; repeated summaries collapse ownership/occurrences. Preserve exact surface memberships before deduplication and require coverage of alternatives. [VERIFIED: src/import/moodle.rs:217–254,661–673,731–737]
4. **Empty detail interpreted as complete.** The extractor can accept `Some("")` without expected content containers. Empty listing needs positive structural evidence; otherwise retain previous detail state. [VERIFIED: src/import/moodle.rs:649–671] [CITED: 04-CONTEXT.md:D-09]
5. **Organisation causes root conflict.** Generated titles and order occur in both baseline forms. Split by stable blocks and keep metadata comparison separate. Test rename+move with an edited root note. [VERIFIED: src/import/markdown.rs:331–379] [CITED: 04-CONTEXT.md:D-02,D-04]
6. **Manual association overwritten.** Current upsert moves `section` and errors on title collision. Add last-source association before choosing a safe logical move; do not rename personal titles to solve collisions. [VERIFIED: src/storage/import.rs:113–137] [CITED: 04-CONTEXT.md:D-02]
7. **Pending conflict forgotten after newest copy is clean.** Latest-version-only flags lose older outstanding review. Keep review-event records and derive badges over all pending rows. [CITED: 04-CONTEXT.md:D-06–D-08]
8. **Artifact-only changes disappear from review.** Root/folder/support artifacts have no own work row. Acknowledge with artifact/review identity and include their attention lines without adding progress work. [VERIFIED: src/import/saved.rs:499–509,599–621,637–655] [CITED: 04-CONTEXT.md:D-05–D-08]
9. **False success after file publication.** Files/baselines publish before the manifest checked replacement; a conflict leaves safe orphan copies. Preserve them, report retry, and do not invent transactional rollback. Failure retry must not append phantom pending reviews or overwrite orphan files. [VERIFIED: src/import/saved.rs:768–773; src/storage/import.rs:360–465; src/storage/manifest.rs:729–743]
10. **Partial live report lost through `?`.** `finish_collection` returns an error after publishing partial results. Print durable summary/attention before that error and avoid double counts. [VERIFIED: src/import/live.rs:312–386; src/cli.rs:425–431]
11. **No-op migration violates snapshot tests.** Several tests assert byte-identical whole subject snapshots on repeats. No volatile counters or timestamps on unchanged runs; add metadata only for actual reconciliation or successful changed publication. [VERIFIED: tests/moodle_import.rs:78–88,264–273; tests/moodle_live_publish.rs:10–22]
12. **Updated struct literals break fixtures/callers.** `ArtifactInput` is built directly in storage tests and publisher; `Course`/report shapes are shared. Keep wrappers compatible where useful and update every compiler-identified literal without broad refactor. [VERIFIED: tests/moodle_storage.rs:14–25; src/import/saved.rs:520–530,611–621,643–653]

## Code Examples

These are existing verified patterns or explicitly proposed signatures. They are not freshly compiled examples. [VERIFIED: corresponding source reads]

### Existing safe persistence pattern

```rust
// Existing src/import/saved.rs:768–774; retain this contract.
let bytes = doc.to_string();
match original {
    Some(old) if old == bytes.as_bytes() => (),
    Some(old) => manifest::replace_checked(&manifest_path, &old, &doc)
        .map_err(|e| format!("{e}; published files preserved, retry import"))?,
    None => manifest::publish_new(&manifest_path, &doc)?,
}
```

### Proposed acknowledgement boundary

```rust
// Proposed src/storage/import.rs; CLI resolves fresh manifest before calling.
pub enum ReviewTarget<'a> {
    Work(&'a str),
    Artifact { artifact_id: &'a str, review_id: Option<&'a str> },
    AllClean,
}
pub fn acknowledge_reviews(
    doc: &mut toml_edit::DocumentMut, target: ReviewTarget<'_>,
) -> Result<usize, String>;
pub fn pending_badges(doc: &toml_edit::DocumentMut, work_id: &str)
    -> Result<Vec<&'static str>, String>;
pub struct DiffLimits {
    pub max_input_bytes: usize, pub max_lines: usize,
    pub max_cells: usize, pub max_output_bytes: usize, pub max_output_lines: usize,
}
pub fn bounded_diff(old: &str, new: &str, labels: (&str, &str), limits: &DiffLimits)
    -> String;
```

Target validation and bulk exclusions must happen before mutation; checked save happens in the command. A read-only review may refresh already-derived progress under the existing selected-subject convention, but must not acknowledge by displaying. [CITED: 01-CONTEXT.md:D-11; 02-CONTEXT.md:D-06; 04-CONTEXT.md:D-06,D-07]

## State of the Art

| Existing project approach | Phase 4 recommendation | Impact / source |
|---|---|---|
| Source+render equality controls versioning | Semantic upstream, exact local edit and render recovery compared independently | Prevent false content updates/conflicts. [VERIFIED: src/storage/import.rs:252–265] [CITED: D-01–D-04] |
| Diagnostics plus global live truncation/expiry | Independent observations and per-surface coverage | Negative evidence cannot exceed scope. [VERIFIED: src/import/live.rs:14–20] [CITED: D-09,D-10] |
| Publication status only | Independent upstream status and durable review events | Missing survives acknowledgement; review survives repeats. [VERIFIED: src/storage/import.rs:625–630] [CITED: D-06,D-07,D-12] |
| Default security template's ASVS 4-style category numbers | Version-qualified ASVS 5 category names | Avoid mislabeled controls; no certification claim. [CITED: https://owasp.org/www-project-application-security-verification-standard/; https://api.github.com/repos/OWASP/ASVS/contents/5.0/en?ref=v5.0.0] |

No library upgrade/deprecation action is recommended. This phase changes project reconciliation semantics, not the parser/HTTP stack. [CITED: 04-CONTEXT.md:103–106]

## Environment Availability

| Dependency | Required by | Available | Version / evidence | Fallback |
|---|---|---|---|---|
| Rust | Build/tests | Yes | `rustc 1.96.0` [VERIFIED: version probe] | — |
| Cargo | Existing dependency/test workflow | Yes | `cargo 1.96.0` [VERIFIED: version probe] | — |
| Context7 MCP/CLI | Documentation lookup | CLI absent; MCP not exposed | `command -v ctx7` and guarded CLI probe [VERIFIED: probe] | Versioned official author docs, fetched. |
| Real Moodle/browser/student login | Existing production live flow, not research acceptance | Not probed or run by instruction | [CITED: current research request] | Sanitized internal transport fixtures exercise same collector/publisher; do not reopen Phase 3 proof. |

No new runtime/service dependency is proposed. Cargo search succeeded for the three existing core crates; this does not assert an offline build or test run will succeed. [VERIFIED: cargo search output]

## Validation Architecture

Enabled by project configuration. All commands below are **proposed executor commands**, not executed research evidence. No fresh passing-test claim is made. Do not run ignored/real browser or copied personal-subject tests during this research. [VERIFIED: .planning/config.json:19–26,49–51] [CITED: current research request]

### Test Framework and Commands

| Property | Value |
|---|---|
| Framework | Existing Rust `#[test]`, integration test binaries and std-process CLI tests; no framework install. [VERIFIED: tests/moodle_storage.rs; tests/moodle_import.rs; tests/support/mod.rs] |
| Config | `Cargo.toml`; `tests/support/mod.rs` owns unique temporary fixtures and snapshots. [VERIFIED: tests/support/mod.rs:7–79] |
| Quick semantic/storage run | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_storage --test moodle_markdown` |
| Quick saved/CLI run | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_import --test moodle_live_publish --test moodle_live_cli` |
| Adapter run | `TMPDIR=/tmp/opencode cargo test --locked --test moodle_saved --test moodle_live_dom --test moodle_live` |
| Internal live/CLI run | `TMPDIR=/tmp/opencode cargo test --locked --lib should_` — includes existing cfg(test) boundary transport tests, no ignored actual login tests. |
| Full phase regression | `TMPDIR=/tmp/opencode cargo test --locked --all-targets` — default ignored tests remain ignored; never add `--ignored`. |

Individual behavioral filters are the fast loop; measure duration after build rather than promising every compile+suite run is under 30 seconds. Existing internal successful live fixtures are in `saved.rs`, `live.rs` and `cli.rs`; integration live CLI tests alone mostly validate rejection paths, not successful production orchestration. [VERIFIED: src/import/saved.rs:783–881; src/import/live.rs:518–676; src/cli.rs:925–993; tests/moodle_live_cli.rs]

### Requirements → Test Map

Names in this table are proposed additions; targeted commands become valid after the tests are written. Existing files exist, **new cases do not yet exist**. Tests must assert output, stored state and files, not mock-call counts. [VERIFIED: scoped existing test reads] [CITED: testing skill]

| Requirement | Behavior / test name | Type | Automated command | Exists? |
|---|---|---|---|---|
| MOOD-03 | `should_ignore_formatting_and_organisation_without_upstream_conflict` | semantic/storage | `cargo test --locked --test moodle_storage should_ignore_formatting` | File yes; case Wave 0 |
| MOOD-03 | `should_preserve_legacy_semantics_on_first_changed_refresh` | compatibility | `cargo test --locked --test moodle_storage should_preserve_legacy_semantics` | File yes; case Wave 0 |
| MOOD-03 | `should_keep_pending_conflict_until_individual_acknowledgement` | real saved CLI + TOML/files | `cargo test --locked --test moodle_import should_keep_pending_conflict` | File yes; case Wave 0 |
| MOOD-03 | `should_report_retry_and_local_link_repair_as_recovery` | shared publication | `cargo test --locked --test moodle_live_publish should_report_retry` | File yes; case Wave 0 |
| MOOD-03 | `should_publish_live_refresh_summary_before_partial_error` | cfg(test) live/CLI integration | `cargo test --locked --lib should_publish_live_refresh_summary` | Owning code yes; case Wave 0 |
| MOOD-04 | `should_reconcile_only_complete_observation_scopes` | adapter+storage | `cargo test --locked --test moodle_live_dom should_reconcile_only` | File yes; case Wave 0 |
| MOOD-04 | `should_keep_missing_badge_progress_and_clear_on_return` | real saved CLI | `cargo test --locked --test moodle_import should_keep_missing_badge` | File yes; case Wave 0 |
| Both | `should_complete_safe_refresh_fixture_acceptance` | independent temporary acceptance | `cargo test --locked --test moodle_import should_complete_safe_refresh_fixture_acceptance -- --exact` | File yes; case Wave 0 |

### Required Regression Matrix

The following matrix is derived from locked decisions and actual gaps; make it the planner/checker's acceptance checklist, with separate assertions for each named fact. [CITED: 04-CONTEXT.md:D-01–D-12] [VERIFIED: Current Behavior and Gaps source locations]

| Cases | Required assertions | Owning suites |
|---|---|---|
| Exact repeat, formatting/class/style/emphasis-only change, transport query variation | No content event/conflict; no new semantic/history revision; unchanged files/progress; any metadata change explicitly justified. | `moodle_storage`, `moodle_markdown`, `moodle_import` |
| Useful text, real link destination/fragment, image/media target, code whitespace/number, binary byte changes | Content event even with same local mapping; numbered sibling; same work ID/state; no punctuation/code false negative. | `moodle_storage`, `moodle_markdown`, `moodle_import` |
| Edited Markdown + unchanged upstream; edited + changed upstream; edited binary + changed bytes | Quiet first case; persistent conflict second; binary paths/status only; preserved originals byte-identical. | `moodle_storage`, `moodle_import` |
| Source title/section rename/move; edited root note; title collision; manual section reassociation | Organisation-only, preserved paths/links/titles/state; logical move only under documented policy; no duplicate work/root upstream conflict. | `moodle_storage`, `moodle_import` |
| Initially failed transfer → success; deleted artifact → restored; repaired online/local/version link | Recovery not content; same identity; stable subsequent repeat; no extra pending update. | `moodle_live_publish`, internal `saved.rs` |
| Legacy baseline intact, unavailable, corrupted, unsupported semantic version, first real change | Compatible equality/change where provable; warning not silent bootstrap otherwise; no overwritten old baselines; no lost local edits. | `moodle_storage`, `moodle_import` |
| Pending clean/conflict, restart, unchanged repeat, A→B→A, multiple updates before ack | Reviews persist/deduplicate per revision; acked state remains; recurrence creates new event; old conflict cannot downgrade. | `moodle_storage`, `moodle_import` |
| Bulk clean ack; individual conflict ack; root/folder/assignment attachment review | Exclude conflicted groups from bulk; all targets reachable; diff labels/paths; no history/progress/missing mutation. | `moodle_import`, CLI unit tests |
| Complete root vs shallow section; complete empty section; valid full section adds new module; duplicate/truncated HTML | Only supported complete scopes certify absence; positive observations survive incomplete response; malformed scope warns. | `moodle_saved`, `moodle_live_dom`, internal `live.rs` |
| Omitted/ambiguous/invalid saved captures; detail failure/depth limit/page budget/expiry | Keep unverified source statuses and prior detail baseline; reconcile other complete scopes; warnings reach summary. | `moodle_saved`, `moodle_live_publish`, internal `live.rs` |
| Same file in inline+detail, multiple summaries, verified aliases; different owner same basename/bytes | Missing only after all possible scopes checked; alias return same identity; no unsafe merge/adoption. | `moodle_live_dom`, `moodle_import`, `moodle_live_publish` |
| Listed file download 404/403; owner missing; source returns with failed detail or simultaneous update | Failure not missing; certified parent absence propagates only to dependent sources; return clears factual missing; review retained. | internal `live.rs`, `moodle_import` |
| Local path missing vs upstream missing; manual/fileless items, nested leaves and done override | Independent badges, normal sections, identical numerator/denominator/unrated contributors and nested personal state. | `moodle_import`, existing local/progress suites |
| Huge/adversarial text diff, invalid UTF-8, control characters, malformed new TOML paths/enums | Bounded memory/output; explicit fallback; sanitized output; command refuses unsafe metadata without edits. | `moodle_storage`, `moodle_markdown`, CLI unit tests |
| Manifest checked-write conflict, baseline-publication failure, existing orphan names and retry | Old file/state intact; no nonexistent successful path or review; orphan bytes retained; safe retry; no-clobber boundaries preserved. | `moodle_storage`, `moodle_live_publish` |
| Saved explicit destination and workspace destination; live explicit/one-course picker; shell review commands | Identical refresh semantics/reporting; explicit manifest mode bypasses malformed prefs; partial live output printed once before error. | `moodle_import`, `moodle_live_cli`, internal `cli.rs` |

### Independent Safe Temporary Fixture Acceptance

Plan an independent acceptance test/reviewer pass, not merely calls to a new helper. It must use only sanitized repo fixtures and an owned temporary directory under `/tmp/opencode`. Never destination `/home/msd/uni`, existing semester trees, credentials or a real browser. Existing support gives isolated directories and recursive byte snapshots. [VERIFIED: tests/support/mod.rs:7–79] [CITED: current research request]

1. Create separate **input** and **output** trees; put output outside the saved scanner's input tree to avoid generated/stale captures contaminating observations. Create a valid workspace `YEAR/TERM/IAL-title` output and exercise explicit-manifest addressing separately. [VERIFIED: src/import/moodle.rs:271–298,327–340; src/cli.rs:131–175]
2. Import via actual CLI executable. Independently parse TOML; record stable IDs, artifact history and all bytes. Add a manual task/note, comment/custom key, personal title/kind, leaf ratings (including hand-edited zero/>10), nested subtasks and done override; edit a generated Markdown artifact. [CITED: 01-CONTEXT.md:D-11–D-14; 02-CONTEXT.md:D-02,D-08; 04-CONTEXT.md:preservation contracts]
3. Exact repeat: assert snapshot unchanged and no false content/conflict events. Formatting-only and organisation-only variants: assert classifications, stable identity/history policy, and preserved annotated bytes. [CITED: 04-CONTEXT.md:D-01–D-04]
4. Change actual study text and one binary. Assert newest numbered paths and exact preserved originals, meaningful labeled diff, unchanged progress identities and pending review after process restart. Re-run unchanged and confirm no extra copies/events. [CITED: 04-CONTEXT.md:D-05–D-08]
5. Bulk acknowledge clean updates; ensure edited-note conflict remains. Individually acknowledge it; compare personal state and history before/after. Recurrence must reopen only the new genuine revision. [CITED: 04-CONTEXT.md:D-06,D-07]
6. Use a demonstrably complete fixture inventory to remove a source; keep files/work/progress and normal-list badge. Run a shallow/failed/omitted-detail variant and confirm it cannot create new missing states or clear the factual missing state. Restore the same source and confirm original ID + automatic missing clearing; accompanying content update retains review. [CITED: 04-CONTEXT.md:D-09–D-12]
7. Delete a tracked local artifact and restore it; assert same path/identity and recovery classification. Independently resolve percent-decoded relative links from both retained and new notes, check containment and expected known anchor targets, and distinguish online links intentionally retained by cycle/coverage policy. [CITED: 03-SAVED-HTML-DESIGN.md:67–92,107–112; 04-CONTEXT.md:D-03]
8. Exercise live collection/publication with existing cfg(test) internal HTTP fixtures through `finish_collection` and actual CLI dispatch, including complete root + failed details and partial-error summary. Do not introduce a production loopback override or forge `StagedFile`. A successful saved-only acceptance does not prove live evidence propagation. [VERIFIED: src/cli.rs:925–993; src/import/live.rs:518–676; src/import/saved.rs:105–163] [CITED: 03-LIVE-CONTRACTS.md:228]

Independent oracle: compare the original work/state subtree and rated-leaf totals, not just generated percentage strings; inspect artifact/review/source facts and bytes directly. Capture stdout/stderr and exit code. Require expected nonzero selected test counts. Record actual commands/results only during authorized execution; compilation failures are not behavioral RED. [CITED: testing skill; 03-LIVE-CONTRACTS.md:228]

### Sampling Rate and Wave 0 Gaps

- Per task: run owning behavioral filters, then quick owning suite; run existing identity/preservation regressions after publisher changes. No task commits are authorized by this research. [CITED: current research request]
  Execution authorization now explicitly permits atomic task/SUMMARY commits on isolated execution branches; the research/planner itself stages/commits nothing. [CITED: current D-13 planning revision request]
- Per wave: all non-ignored phase suites plus internal adapter/CLI tests; full all-targets before phase verification. No claimed run times until measured. [CITED: testing skill]
- Wave 0: add semantic/legacy compatibility cases **before** replacing `artifact_unchanged`; add full/shallow/truncated/empty inventory fixtures and mixed-scope tests; add review/ack process tests; add bounded diff resource cases; add independent temporary acceptance. Existing fixtures and std test harness are sufficient starting infrastructure; no new framework install. [VERIFIED: existing tests/support and Moodle suites]

## Security Domain

Security enforcement is enabled at configured level 1. This is a local CLI consuming remote educational content, not a web application being certified. OWASP currently publishes ASVS 5.0.0; the template's V2 Authentication/V3 Session/V4 Access/V5 Validation/V6 Crypto numbering is from a different version and must not be copied as current labels. The official versioned directory verifies the categories below. [VERIFIED: .planning/config.json:49–51] [CITED: https://owasp.org/www-project-application-security-verification-standard/; https://api.github.com/repos/OWASP/ASVS/contents/5.0/en?ref=v5.0.0]

| ASVS 5 category | Applies to Phase 4 | Project control / test focus |
|---|---|---|
| V1 Encoding and Sanitization | Yes | Existing useful-fragment sanitizer/clean URLs; escape terminal controls in reports/diffs; no shell interpolation. [VERIFIED: src/import/markdown.rs:179–315; src/import/moodle.rs:33–65] |
| V2 Validation and Business Logic | Yes | Validate review enums/IDs/paths, comparison state, scope ownership and ack transitions. [CITED: 04-CONTEXT.md:D-06–D-12] |
| V5 File Handling | Yes | Existing relative-path/symlink containment and no-clobber writes, bounded diff reads, no archive execution. [VERIFIED: src/storage/discovery.rs:8–19; src/storage/import.rs:506–536; src/storage/manifest.rs:716–743] |
| V6 Authentication / V7 Session Management | Inherited, no redesign | Existing verified session; expiry is incomplete-check/failure, not disappearance. No secrets persisted or surfaced. [CITED: 03-LIVE-CONTRACTS.md:9–12,170–178; 04-CONTEXT.md:privacy contract] |
| V8 Authorization | Source boundary, not new user roles | Keep selected course/module/owner checks and alias ownership; no arbitrary other-course imports. [VERIFIED: src/import/moodle.rs:602–648,675–745; src/import/saved.rs:105–163] |
| V11 Cryptography / V12 Secure Communication | Inherited | Reuse existing TLS/session client policy; semantic equality needs no new cryptography. [CITED: 03-LIVE-CONTRACTS.md:9; 04-CONTEXT.md:103–106] |
| V14 Data Protection / V16 Security Logging and Error Handling | Yes | No raw account HTML, cookies, tokens or debug errors in baseline/review/diff/report; store sanitized study content only. [CITED: 03-LIVE-CONTRACTS.md:12,35; 04-CONTEXT.md:privacy contract] |

**Threat patterns:** forged/ambiguous alias ownership or false-negative coverage (tampering) requires owner-bound evidence; malicious paths/symlinks (tampering) require existing path checks before reads/writes; huge diff or adversarial parsing (denial of service) requires input/work/output limits and conservative fallback; account DOM/secret URLs/terminal control injection (information disclosure/spoofing) requires existing sanitization plus bounded safe display. These are phase-specific threat-model recommendations, not verified ASVS compliance. [CITED: 03-LIVE-CONTRACTS.md:9–12,139–153; 04-CONTEXT.md:preservation/privacy contracts] [VERIFIED: cited path/read/sanitizer implementation]

## Assumptions Log

Proposed names/signatures/policies explicitly labeled “proposed” or “recommendation” implement delegated discretion and are not claims of existing behavior. The empirical hypotheses below remain unverified; do not turn them into locked user decisions. [CITED: 04-CONTEXT.md:93–106]

| # | Assumed claim | Section | Risk / planner response |
|---|---|---|---|
| A1 | Supported Moodle full/shallow markup can be conservatively certified using structural guards. [ASSUMED] | Coverage | False missing if too permissive; build full/shallow/truncation fixtures, keep unsupported scopes unverified. No universal Moodle completeness claim. |
| A2 | Original universal generated-Markdown sufficiency hypothesis REFUTED for historical provenance/attribute loss: actual LinkOnly-generated and Label-authored h3 bytes collide, and code-language/heading IDs disappear. [VERIFIED: /tmp/opencode/fpt-04-01/tests/moodle_markdown.rs:43–91; committed 04-01-SUMMARY.md:93–122] | Semantic compatibility | D-13 approves fail-closed Unknown for lossy/ambiguous legacy evidence plus fresh typed source provenance/attributes before rendering losses. See `04-COMPATIBILITY-REVISION.md` for supported retained comparisons, complete forward sidecars, non-adoption lifecycle and revised test-only gate. No parser can restore these absent facts; new gate/production parity remain unproved. [CITED: 04-CONTEXT.md:D-13; 04-COMPATIBILITY-REVISION.md] |
| A3 | Proposed diff byte/line/cell/output bounds are adequate for typical notes. [ASSUMED] | Bounded diff | Unusable truncation/resource cost; measure sanitized large/adversarial fixtures, tune display limits without changing retention/import limits. |

## Open Questions and Planning Risks — RESOLVED (design; execution proof pending)

1. **REVISED — Proved legacy provenance/attribute loss; D-13 resolution approved:** The actual 04-01 gate RAN and BLOCKED, not merely “NOT RUN”: two exact real-CLI compiled REDs were recorded, and actual identical generated LinkOnly/authored Label h3 bytes cannot support opposite title classifications. Code-language/heading IDs are also lost. The old universal Known requirement and parser-only remedy are superseded by D-13: supported unambiguous retained changes remain protected, ambiguous/lost history yields explicit Unknown preserving successful paths/baselines/state, and complete fresh typed source observations retain kind/language/anchors/order before renderer loss. Only independently trustworthy historical evidence can supply old provenance; incoming/manual kind and equal Markdown cannot. `04-COMPATIBILITY-REVISION.md` defines the revised contracts, version-bound sidecars, candidate non-promotion and complete executable test-only gate before publisher edits. **Revised gate UNMET/pending; plan 04-01 is not complete.** No package or automatic legacy adoption is authorized. [VERIFIED: /tmp/opencode/fpt-04-01/tests/support/semantic_probe.rs; tests/moodle_markdown.rs:43–91; committed 04-01-SUMMARY.md:63–91,93–122] [CITED: 04-CONTEXT.md:D-13; .continue-here.md; 04-COMPATIBILITY-REVISION.md]
2. **RESOLVED — Theme-specific completeness:** Production theme markers remain unprobed; conservative supported-fixture certification is chosen, not universal exhaustiveness. 04-04-01/02 require original-input closure, selected ownership, supported closed listing/content containers, unique IDs, full-list predicates and no pagination/lazy indicators; unknown/shallow/partial forms warn and retain state. Owner-bound detail-content authority is independent of presence and DetailFiles inventory; supported positively complete empty content differs from missing/truncated containers. 04-10-01/02 own alternative-scope authority; 04-11-01 and 04-05-02 gate saved/internal-live detail publication. Execution tests pending; browser/login research remains forbidden. [VERIFIED: src/import/moodle.rs:418–437,649–673] [CITED: current research request]
3. **RESOLVED — Partial root-note publication:** Chosen policy retains ENTIRE prior root path/bytes/source+rendered+semantic baselines/reviews on unverified educational blocks or dependencies, while complete independent artifacts/scopes proceed (04-11-02). Same prior-content retention applies independently to incomplete activity detail (04-11-01); 04-05-01/02 carry authority through actual live collection. First partial root/detail is explicitly unverified; later complete cannot invent historical comparison (Unknown preservation/candidate boundary). Positively complete empty content remains genuine evidence. Integration proof pending, not a claim shorter render is deletion. [CITED: 04-CONTEXT.md:D-09,D-10]
4. **RESOLVED — Generated orphan retry:** Preserve files-before-manifest/no-clobber contract, not a broad transaction redesign. 04-09-02 owns deterministic checked-write/sidecar failure and occupied-orphan retry: preserve bytes, no phantom committed success/review, safely allocate new names and converge; 04-08-01 reports factual retry failure rather than committed success. Execution evidence pending. [VERIFIED: src/import/saved.rs:768–773; src/storage/manifest.rs:729–743] [CITED: 04-CONTEXT.md:181–182]
5. **RESOLVED — Historical metadata disagreement:** Finalized Phase 4 CONTEXT D-01..D-12 and closed Phase 3 verification govern scope; subject CODE.toml stays authoritative, not `.meta` or app preferences. 04-03-01/02 implement delegated non-destructive organisation, 04-10-01/02 scoped status, 04-06-01/02 fresh review/list loads and 04-09-01/02 independent acceptance. Auth remains closed; deferred UI/public/bulk/adoption/session scope excluded in SOURCE-AUDIT. No new user decision or change to historical researched facts/confidence. [CITED: .planning/STATE.md:33–53; 03-VERIFICATION.md:37–44; 04-CONTEXT.md:9–18]

Design resolutions recorded; empirical semantic compatibility remains an UNMET blocking precondition to publisher execution, and all new implementation tests remain pending. These annotations resolve planning choices only, not researched hypotheses. Rename/move, fields and command spelling remain delegated; no repeated decision discussion or package approval is implied. [CITED: current research request; 04-CONTEXT.md:93–106]

## Sources

### Primary — HIGH confidence

- All canonical Phase 4 references read: `PROJECT.md`, `REQUIREMENTS.md`, `ROADMAP.md`, Phase 1/2/3 context, `03-SAVED-HTML-DESIGN.md`, `03-LIVE-CONTRACTS.md`, `03-VERIFICATION.md`; plus Phase 4 context, STATE, config and AGENTS. [VERIFIED: read tool]
- Actual working source: `src/import/{mod,moodle,saved,live,markdown}.rs`, `src/storage/{import,manifest,discovery,mod}.rs`, scoped `src/cli.rs`; code locations accompany findings. [VERIFIED: read tool]
- Tests read: `tests/moodle_{storage,import,live_publish,live_cli,markdown,saved,live_dom,live}.rs`, `tests/support/mod.rs`, sanitized root/section fixtures. Internal live publisher/collector/CLI test implementations were also inspected. [VERIFIED: read tool]
- https://docs.rs/toml_edit/0.25.15/toml_edit/ — document/decor preservation and limitations; release date checked. [CITED]
- https://docs.rs/scraper/0.27.0/scraper/html/struct.Html.html — recovering parser/error fields; release date checked. [CITED]
- https://docs.rs/htmd/0.5.5/htmd/ — current converter API; release date checked. [CITED]
- https://owasp.org/www-project-application-security-verification-standard/ and https://api.github.com/repos/OWASP/ASVS/contents/5.0/en?ref=v5.0.0 — stable version and category mapping. [CITED]
- Tool probes: GSD init, Rust/Cargo versions, registry searches for existing core crates, scoped tracked-file status, Context7 CLI availability. [VERIFIED: tool output]

### Secondary / uncertainty

No ecosystem blog/search evidence was used. Context7 MCP was not exposed and CLI was unavailable, so official versioned author documentation was fetched. No live Moodle document, credential/profile storage, `.env`, planning logs or other phase PLAN file was read. No new package installed, test run, browser/login run, product write, staging, commit or branch operation was performed. [VERIFIED: session tool actions]

## Metadata

| Area | Confidence | Basis |
|---|---|---|
| Existing stack and preservation behavior | HIGH | Working code, tests/contracts and versioned official docs inspected. |
| Evidence/review architecture | HIGH for required separation; MEDIUM for proposed encoding | Direct locked contracts and actual pipeline boundaries; interfaces are proposed and uncompiled. |
| Semantic compatibility | MEDIUM / spike required | Existing baseline format verified; bounded projector sufficiency unverified. |
| Completeness certification | MEDIUM | Conservative rules derived from decisions; production-theme exhaustiveness not probed. |
| Pitfalls | HIGH for code gaps; MEDIUM for mitigations | Specific code paths/test assertions inspected; new behavior not executed. |

**Research date:** 2026-10-05. **Revalidation:** Re-read working source before execution because delivered work is dirty; revisit external version/theme evidence if implementation is delayed beyond 30 days. This is a planning horizon, not a guaranteed validity period. [VERIFIED: git status; source reads] [CITED: current research request]
