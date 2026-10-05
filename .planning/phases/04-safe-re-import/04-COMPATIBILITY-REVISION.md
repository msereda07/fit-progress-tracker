# Phase 4 — Approved compatibility checkpoint revision

**Researched:** 2026-10-05
**Confidence:** HIGH for the counterexample and source boundaries; MEDIUM for the proposed, unimplemented contracts.
**Status:** Ready for plan revision, NOT permission to resume publisher execution. [VERIFIED: inspected checkpoint tests and SUMMARY] [CITED: 04-CONTEXT.md:D-13; .continue-here.md]

<user_constraints>
## User Constraints

### Locked compatibility decision — verbatim

- **D-13:** The actual 04-01 experiment proved that legacy Markdown may lose
  whether a linked heading was generated organisation or authored study content;
  it can also lose code-language and authored-anchor attributes. Treat such
  ambiguous/lost historical provenance as an explicit fail-closed legacy boundary:
  preserve files, baselines and personal state and expose comparison-unverified
  attention. Do not fabricate equality/change, infer old provenance from incoming
  data, or silently adopt incoming content as a historical baseline. Preserve
  meaningful source kind/attributes in forward observations before rendering
  loses them. Revise the contracts and proof before publisher changes; the gate
  must prove supported unambiguous legacy comparisons, correct Unknown handling
  for actual lossy counterexamples and forward semantic equality/inequality.
  A parser dependency cannot recover information absent from historical bytes.
  User selected **Revise the boundary** at the execution checkpoint.

### Agent discretion — verbatim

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

### Deferred Ideas — verbatim

- Approved OpenPencil Obsidian designs, linked section/item notes, graph sizing,
  remembered in-Obsidian login, local-folder adoption and UI course multiselect
  are a later integration scope; they do not turn this phase into frontend work.
- Public FIT crawling remains Phase 5. Semester-wide import remains Phase 6.
- Multi-user/concurrent-editor synchronisation and automated content merging were
  not requested; retain the existing checked-write/preservation contract.

All carried preservation constraints and D-01..D-12 remain mandatory, unchanged in `04-CONTEXT.md`. This revision changes evidentiary compatibility, not meaningful-change, review, recovery, progress or disappearance policy. The original research reproduces those decisions; this supplement does not replace them. [CITED: 04-CONTEXT.md:24–91,109–122,190–198; 04-RESEARCH.md:12–103]
</user_constraints>

## Project Constraints (from AGENTS.md)

- Preserve authoritative human-editable `<CODE>.toml`, comments, custom keys, personal fields, manual work and progress; `.fpt.toml` remains preferences only. [CITED: AGENTS.md:12–16]
- Use the shared normalized model and both saved/live adapters; reuse existing HTTP/session work and parser/converter, not regex HTML, a TUI or new authentication. [CITED: AGENTS.md:25–29; 04-CONTEXT.md:9–18]
- Stay inside GSD and the user's narrower authorization. This session used read-only `gsd-sdk query init.phase-op 4`. Only this supplement and A2/open-risk annotations in `04-RESEARCH.md` are authorized writes; no Git mutation, dependency installation, test/source edit, owned-worktree write, login, credential or personal-data inspection. [CITED: AGENTS.md:53–60; current request] [VERIFIED: session tool actions]

## Summary

The historical function cannot implement the old universal Known gate: it receives identical inputs for two different meanings. Retain a bounded legacy reader, but make historical completeness explicit. It can prove a change in an unambiguous retained dimension; it cannot certify absent lost attributes or heading authorship from Markdown alone. Byte repetition is an operational preservation fact, not proof of complete source-semantic equality. [VERIFIED: /tmp/opencode/fpt-04-01/tests/moodle_markdown.rs:43–91; tests/support/semantic_probe.rs:73–76] [CITED: 04-CONTEXT.md:D-13]

**Primary recommendation:** Build fresh typed educational observations from validated normalized records and their selected HTML fragments BEFORE the display sanitizer/htmd conversion loses attributes. Persist them as immutable version-bound semantic sidecars on new successful publications. Compare complete known observations directly, bridge only demonstrably supported legacy evidence, and retain Unknown candidates without advancing the successful baseline. Keep display Markdown unchanged and add no dependencies by default. These are proposed mechanics under delegated discretion, not implemented APIs. [CITED: 04-CONTEXT.md:D-01..D-04,D-13,Agent discretion] [VERIFIED: src/import/mod.rs:23–64; src/import/markdown.rs:179–315; src/import/saved.rs:731–747]

## Architectural Responsibility Map

Proposed ownership follows the existing normalized-record/shared-publisher/TOML pattern, not a new synchronization service. [CITED: AGENTS.md:25; 04-PATTERNS.md:15–29,238–307]

| Capability | Primary owner | Secondary owner | Boundary |
|---|---|---|---|
| Current source kind and educational fragment | Validated Moodle extraction | Existing normalized Activity/Section | Current evidence only; never evidence of an old kind |
| Typed study projection and bounded legacy reader | `src/import/refresh.rs` | Existing DOM/URL helpers | No filesystem, local link map or authentication DOM in projector |
| Historical loading/ownership/version validation | `src/storage/import.rs` | Manifest/path helpers | Load old evidence before incoming upserts |
| Publication and immutable semantic sidecar | Shared saved/live publisher + storage | Existing no-clobber helpers | Commit current success only after all required publications succeed |
| Unknown attention/review display | Existing Phase 4 CLI/report slice | Subject TOML | Unknown is not update/conflict acknowledgement or adoption |

## Verified checkpoint and why the former gate fails

Evidence below was read, not rerun during this research. Recorded executions are from the committed owned-worktree `04-01-SUMMARY.md`, which declares `status: blocked`, no completed requirements, task 01 complete and task 02 blocked. Its presence is not plan completion. [VERIFIED: /tmp/opencode/fpt-04-01/.planning/phases/04-safe-re-import/04-01-SUMMARY.md:22–47,55–91]

| Recorded execution | Result |
|---|---|
| `should_phase04_legacy_refresh_cli -- --exact` | One compiled behavioral RED: missing persistent conflict review; original bytes/state/baselines retained |
| `should_phase04_linkonly_target_cli -- --exact` | One compiled behavioral RED: missing target/fragment/Label conflict reviews |
| `should_phase04_semantic_probe -- --exact` | One blocking failure: correct preliminary Unknown followed by the former mandatory Known assertion |
| Full Markdown suite / other scoped regressions | 9 existing pass + blocking probe fails / 24 pass, 1 ignored; remaining semantic corpus NOT proved |

[VERIFIED: owned-worktree SUMMARY:63–89; tests/moodle_import.rs:55–300; tests/moodle_markdown.rs:78–91]

Actual `render_course` emits identical old bytes for an empty-inline `LinkOnly` generated title and a `Label` authored linked h3, under the same section/cm identity:

```markdown
<a id="cm-712820"></a>

### [Authored](https://external.example/A#one)
```

Both next renders contain `### [Renamed](https://external.example/A#one)`. The generated title rename is organisation; the authored heading edit is content. A function of these identical historical/current Markdown inputs cannot return opposite correct classifications. Its safe result for that title comparison is Unknown. A Markdown parser can improve syntax recognition but cannot add the absent author/kind fact. [VERIFIED: owned-worktree tests/moodle_markdown.rs:49–90; SUMMARY:93–115]

The same actual fragment experiment emits unlabelled `` ``` `` code fences for both `language-rust` and `language-python`, and `### Study\n\nText` for both authored heading IDs. In current source, the sanitizer preserves only `ol.start` among the generic supported-tag attributes; heading IDs and code classes are discarded before htmd. Do not describe this as solely a converter deficiency. [VERIFIED: owned-worktree SUMMARY:117–122; src/import/markdown.rs:253–292]

## Essential source retention; unnecessary display changes

The changes in this table are proposed requirements for implementation, grounded in the observed loss and D-13. [CITED: 04-CONTEXT.md:D-13] [VERIFIED: src/import/mod.rs:39–64; src/import/moodle.rs:487–555,649–671; src/import/markdown.rs:179–315,331–378]

| Required | Minimal implementation | Not required |
|---|---|---|
| Historical source-kind provenance | Store observed `Activity.kind` inside the immutable block observation for that revision; distinguish it from personal item `kind` | Inferring an old kind from a new Activity or mutable item metadata |
| Generated versus authored role | Construct generated target separately from fragment payload; Label has no generated title token | Renderer sentinels in every displayed heading or parsing authored h3 as scaffolding |
| Code language + exact code | Read allowed language tokens from `code`/`pre` attributes in selected fragment DOM before sanitizer; retain typed language and exact decoded text | Changing display fences to make historical recovery possible |
| Authored anchors | Retain safe `id` and legacy `a[name]` as typed anchor tokens at their authored positions, including headings | Treating the renderer's generated `cm-*`/`section-*` anchors as authored payload |
| Ordering | Record section/module organisation positions separately; retain token/list/table/code order within each study block | Sorting study text or making root module moves into content changes |
| Link meaning | Retain safe original target + fragment and authored label before localization; generated label belongs to organisation | Using local path/link map equality or `url_key` as semantic equality |
| Educational selection/privacy | Reuse selected course summaries, inline content and accepted detail fragments; sanitize to allowed typed data only | Persisting page/account DOM, whole HTML, form fields, script/style, cookies, auth URLs or debug dumps |

`inner_html()` and attribute/ordered-child APIs already exist in the installed parser; current normalized records retain the fragment markup needed for fresh language/anchor extraction. No new field on every Activity literal is necessary merely to recover these fresh attributes. Project the selected fragments in the shared publication path; add adapter fields only for authority facts that the existing records do not retain. Parsing success alone does not establish completeness: reuse the existing planned detail/root authority gates, never treat `Some("")` as automatically authoritative. [VERIFIED: src/import/moodle.rs:507–511,649–671; src/import/mod.rs:39–46] [CITED: https://docs.rs/scraper/0.27.0/scraper/element_ref/struct.ElementRef.html; https://docs.rs/scraper/0.27.0/scraper/html/struct.Html.html; 04-RESEARCH.md:650–651]

Keep `fragment`, `render_course` and `render_activity` display signatures/output unchanged by default. Attribute retention belongs to the comparison evidence, which must not round-trip through rendered Markdown. Displaying code-language fences/anchors can be a separate future improvement; it is not needed to prove detection here. Do not localize an authored anchor until the destination really emits it; the current renderer only certifies its generated anchors and keeps unknown fragments online. [VERIFIED: src/import/markdown.rs:73–115,297–378; owned-worktree tests/moodle_markdown.rs:275–289] [CITED: D-03,D-13]

## Proposed exact comparison interfaces

These are concrete planner contracts, NOT existing or compiled symbols. Retain existing `ArtifactInput` literals/wrapper; pass new evidence separately. Use one small pure module and existing std/parser/TOML dependencies. [CITED: 04-02-PLAN.md:50–55; 04-PATTERNS.md:309–315; 04-CONTEXT.md:Agent discretion]

```rust
// Proposed src/import/refresh.rs (derive Eq/Clone as needed, no serde install).
pub enum SemanticKind { Root, Activity, Binary }
pub enum SourceKind { Course, Section, Activity(ActivityKind) }
pub enum Surface { SectionSummary, ActivityInline, ActivityDetail }
pub enum StudyTag {
    Paragraph, Heading(u8), Quote, UnorderedList, OrderedList(u32),
    ListItem, Table, Row, Cell { rowspan: u32, colspan: u32 },
    HeaderCell { rowspan: u32, colspan: u32 }, Break, Rule, Deleted,
}
pub enum LinkTarget {
    Web { url_without_fragment: String, fragment: Option<String> },
    Moodle { owner_id: String, endpoint: String, fragment: Option<String> },
}
pub enum StudyToken {
    Start(StudyTag), End(StudyTag), Text(String),
    Code { block: bool, language: Option<String>, text: String },
    Anchor { id: String },
    LinkStart(LinkTarget), LinkEnd,
    Image { target: LinkTarget, alt: String },
}
pub struct StudyBlock {
    pub source_id: String,
    pub source_kind: SourceKind,
    pub surface: Surface,
    pub generated_target: Option<LinkTarget>,
    pub payload: Vec<StudyToken>, // ordered; all fragment content is authored
}
pub struct OrganisationBlock {
    pub source_id: String, pub title: String,
    pub section_id: Option<String>, pub position: u32,
}
pub struct StudyObservation {
    pub owner_source_id: String, pub kind: SemanticKind,
    pub blocks: BTreeMap<String, StudyBlock>,
    pub organisation: Vec<OrganisationBlock>, // retained, excluded from content Eq
}
pub enum UnknownReason {
    MissingHistory, CorruptHistory, UnsupportedFormat, ForeignEvidence,
    AmbiguousAuthorship, LostAttributes, UnsupportedSyntax,
    IncompleteContent, ResourceLimit,
}
pub enum Projection { Known(StudyObservation), Unknown(UnknownReason) }
pub enum ContentComparison { Same, Changed, Unknown { reason: UnknownReason } }
pub enum MaterialProvenance { ObservedBytes, RetainedBaseline, RetainedIncomplete }
pub enum NoteInput<'a> { Root(&'a Course), Activity(&'a Activity) }
pub fn observe_note(input: NoteInput<'_>, authority: bool) -> Projection;
// authority=false => Unknown(IncompleteContent), never a shortened observation.

// Partial historical evidence is NOT Projection::Known.
pub struct LegacyEvidence {
    pub retained: BTreeMap<String, Vec<StudyToken>>, // meaning-invariant slots only
    pub complete: Option<StudyObservation>, // only independently proved old data
    pub gaps: Vec<UnknownReason>,
}
pub struct HistoricalProof { /* private: revision-bound validated loader only */ }
pub fn project_legacy(
    bytes: &[u8], kind: SemanticKind, owner: &str,
    historical: Option<&HistoricalProof>,
) -> Result<LegacyEvidence, UnknownReason>;
pub fn compare_legacy(old: &LegacyEvidence, new: &StudyObservation)
    -> ContentComparison;
pub fn compare_known(old: &StudyObservation, new: &StudyObservation)
    -> ContentComparison;
```

Use full source IDs plus a fixed surface suffix as block keys, e.g. `<course>:section:141189:summary`, `<course>:cm:712824:inline` or `:detail`. Section moves alter organisation, not cm keys. Source kind is retained to interpret role; do not automatically count every kind enum difference as content when effective study payload/target is identical. A Label→LinkOnly change that switches authored label into organisation must still change effective payload when meaningful authored text is removed. [CITED: D-01,D-02,D-13; 04-03-PLAN.md:65–70]

Implement typed token rules identically in the test-only prototype and production port: normalize ordinary whitespace and decorative emphasis/classes/styles; coalesce text after dropping decorative wrappers without losing word boundaries. Preserve case/punctuation/numbers, heading meaning, code spaces/newlines, language, authored anchor spelling/position, ordered-list start, cell/row boundaries, image/media targets and payload order. Translate the existing educational numbered-div and supported YouTube playlist rules, not arbitrary iframes. Unknown ambiguous language declarations, unsafe/unsupported meaningful attributes, malformed structures or resource limits must not collapse to `language=None`/empty content. An absent language/anchor in a fresh fully observed supported fragment is known absence; absence in old Markdown is not. [CITED: D-01,D-13] [VERIFIED: src/import/markdown.rs:117–177,179–295]

For code, collect decoded descendant text without `moodle::text` trimming or inter-node joining spaces; retain literal spaces/newlines. Read language before dropping general CSS classes; read authored anchors before dropping generic attributes. Retain supported meaningful attributes such as table spans as explicit typed fields if encountered, or return Unknown until their semantics are supported—never silently flatten them. The minimal `StudyTag` sketch therefore needs span fields on cell variants when the supported corpus contains spans. Keep educational sanitizer policy aligned between projection and display through parity fixtures; do not broaden persistence to all DOM attributes. [VERIFIED: src/import/moodle.rs:13–15; src/import/markdown.rs:253–292] [CITED: D-01,D-13]

### Link transport contract

For each OLD and NEW target independently: validate safe URL, selected origin, supported endpoint, unique numeric ID matching its source owner/cm, and any alias using evidence belonging to that observation. Normalize only proved transport parameters (start with the tested `forceview` module case; file `forcedownload`/`time` only under verified same-file ownership). Preserve unrecognized query pairs. Do not inherit the identity helper's blanket removal of every query on `/mod/*/view.php`; a duplicate/conflicting `id`, changed path/type/owner/origin or unknown parameter does not qualify. Store fragment separately, including presence versus absence; arbitrary external query/fragment changes remain content. Generated target is protected even with empty inline payload, while only its generated label is excluded. Authored link labels always remain payload. [CITED: 04-01-PLAN.md:54,71; D-01,D-03,D-13] [VERIFIED: src/import/moodle.rs:33–99; owned-worktree tests/moodle_import.rs:581–615]

## Legacy acceptance: exact limits, no guessed history

Rules below are the proposed fail-closed implementation of D-13. **Changed needs a trustworthy meaningful difference; Same needs complete evidence of equality.** Losses in unrelated dimensions need not conceal a proven retained text/target change, but equality of a partial projection must never imply whole-source Same. [CITED: 04-CONTEXT.md:D-01,D-04,D-13]

`LegacyEvidence.retained` contains only aligned slots whose study meaning is invariant under all admitted historical interpretations. In the collision, the link destination can be such a slot, but the h3 label cannot: it might be organisation or authored text. Compare these slots against the corresponding current source values without using current kind to decide their old role. A supported retained difference yields Changed; absent a difference, use `complete` for full Same/Changed, otherwise Unknown. Do not compare arbitrary incomplete token vectors for inequality or use gaps as permission to guess authorship. [CITED: D-13] [VERIFIED: owned-worktree tests/moodle_markdown.rs:49–90]

| Old evidence + current observation | Permitted result |
|---|---|
| Observed binary versus intact binary source baseline | Same/Changed by exact bytes; retained fallback is not a new observation |
| Unambiguous activity study-body text change, with proven generated activity scaffold and supported syntax | Changed from retained payload; incoming cannot supply old attrs/kind |
| Ambiguous root linked h3 title changes, actual LinkOnly/Label collision | Unknown(AmbiguousAuthorship), never title stripping or guessed authored change |
| Same ambiguous linked h3, but independently aligned target A→B or fragment changes | Changed only if the reader proves the same retained target slot is meaningful in every possible interpretation; otherwise Unknown |
| Code body whitespace/text changed in a supported retained code slot | Changed; missing historical language does not erase the proved body change |
| Code language only or authored heading ID only, legacy Markdown identical | Unknown(LostAttributes), even on exact source-byte equality |
| Equal supported visible legacy payload, but old language/anchor/role absence unproved | Unknown; visible-render equality can suppress churn, not certify source-semantic equality |
| Legacy Markdown plus independently trustworthy, revision-bound complete historical kind/attribute evidence | Same/Changed using the validated complete bridge; no such proof is manufactured from current data |
| Missing/corrupt/foreign/future-format/unsupported/incomplete evidence | Unknown with reason; preserve successful state |

Historical proof must originate in an already retained importer-produced observation tied to the old artifact/version/owner, or independently verified historical educational evidence tied to that exact old revision. The current code stores source/rendered Markdown baselines but no such kind/attribute sidecar. `items.kind` is deliberately personal; current `source_url`, incoming Activity kind, local mappings and filenames are not certificates of old authorship/attribute absence. A syntactically valid `source_kind="label"` hand-added today is not independent history. Do not build a historical HTML acquisition/adoption feature in this revision. [VERIFIED: src/storage/import.rs:184–199,372–412; src/import/mod.rs:39–46; 04-PATTERNS.md:317–334] [CITED: D-13]

**Honest limit:** Pure Markdown cannot prove that an ID was absent on an old heading, nor that an unlabelled old fence lacked a language. Even a plain-looking old paragraph can have lost an authored anchor in the generic sanitizer. Therefore the plan must not promise universal legacy Markdown Same from “no loss marker found.” Supported legacy equality includes binary byte equality and genuinely complete historical bridges; supported Markdown first changes include independently proved retained differences. Rendered-only equality is explicitly narrower. Do not quietly rename that narrower result Same. [VERIFIED: src/import/markdown.rs:253–292; owned-worktree SUMMARY:115–122] [CITED: D-13]

This may leave some legacy notes comparison-unverified indefinitely. That is the approved history limit, not a parser defect to fix by installation or silent capability skipping. Fresh captures cannot reveal what their old attribute values were. [CITED: D-13] [VERIFIED: byte-collision and attribute-loss experiment]

## Persistence, schema/version compatibility and ownership

Proposed additive metadata keeps the existing version rows and source/rendered baseline references unchanged. Use `semantic_format="study-source-v1"` rather than relabeling the older planned rendered-only `study-v1` encoding. Absence means legacy. Recognized older encodings remain partial unless their provenance/attribute coverage is independently established; unknown future encodings give comparison-unverified, not a guessed decoder. [CITED: D-13; 04-02-PLAN.md:53–55; 04-PATTERNS.md:380–384]

```toml
# Proposed successful version metadata (existing path/baseline fields remain).
semantic_kind = "root"                 # activity | binary
semantic_format = "study-source-v1"
semantic_baseline = ".fit-semantic-artifact-1-2.bin"

# Proposed Unknown status on artifact, independent of delivery/source/review state.
comparison_status = "unverified"
comparison_reason = "legacy-ambiguous-authorship"

# Existing planned candidates gain the SAME optional semantic fields.
# candidates never append successful versions or update the item's path.
```

Proposed sidecar is canonical UTF-8 TOML in the existing `.bin` filename family, built/decoded using `toml_edit` already installed. Store an envelope containing `format`, `artifact_id`, `owner_source_id`, `semantic_kind`, `publication_ref` (`version:2` or `candidate:candidate-1`), ordered organisation rows and stable-keyed blocks. Each block stores `source_id`, `source_kind`, `surface`, optional generated target and ordered typed tokens with language/anchor/target attributes. Use explicit enum tags and length-bounded strings/arrays, not Debug output, delimiter concatenation or `DefaultHasher`. Empty payload is valid known data only after authority validation. A binary can continue to use exact source bytes without duplicating them in a semantic tree. [CITED: 04-CONTEXT.md:Agent discretion,D-13; 04-02-PLAN.md:53] [VERIFIED: Cargo.toml:11–15; src/storage/import.rs:383–400]

Validate manifest optional field presence/types/path safety first; bounded-load and validate the sidecar before comparison. Verify envelope format and artifact/owner/publication binding, block IDs/surfaces, unique keys, source-kind enums, balanced tokens, URL policy, attribute limits and one-based version position. Filename suffix is not a version reference: existing orphan collisions can skip suffixes. Foreign/malformed/missing sidecars are unusable evidence, never permission to fall back to the incoming projection. Unsafe manifest paths/wrong field types must fail before mutation; recognized safe references with absent/corrupt/future payload yield Unknown. Preserve unknown unrelated TOML fields/comments. [CITED: 04-02-PLAN.md:53,67; D-13] [VERIFIED: src/storage/import.rs:372–412,506–536,566–667; src/storage/discovery.rs:8–19]

Publish display, old-style source/rendered baselines and new semantic sidecar using the existing no-clobber/provisional mutation boundary. Only success advances current path/version/review; manifest checked-write failure can leave safe orphan files, never rolled back destructively. Retain all existing bytes/references. A sidecar is importer-owned historical evidence under the same local single-writer trust model as existing baselines, not cryptographic attestation against an adversary rewriting all local files. Validate binding; do not claim signatures or tamper-proof storage. [VERIFIED: src/storage/import.rs:360–465; src/import/saved.rs:766–773] [CITED: 04-PATTERNS.md:380,428; D-13]

### Revised storage signature

Proposed `ArtifactAssessment` and outcome/review shape from 04-02 remain, with typed incoming evidence instead of projecting both Markdown buffers. `HistoricalProof` is created internally by the historical loader, not passed by CLI/user/incoming adapter. Local-edit comparison still uses exact local bytes versus the rendered baseline for that path. [CITED: 04-02-PLAN.md:51–55; D-04,D-13]

Freeze/load historical owner, version references and qualifying URL/alias evidence from the original validated manifest BEFORE any source-title, source-URL, alias or organisation upsert. The `doc` used by assessment must contain that historical snapshot, not newly merged incoming aliases presented as old facts. Newly observed source facts feed only the incoming observation. [CITED: D-13; 04-PATTERNS.md:270; 04-03-PLAN.md:55–57]

```rust
pub fn assess_artifact(
    subject: &Path, doc: &DocumentMut, input: &ArtifactInput,
    kind: SemanticKind, incoming: Option<&Projection>,
    provenance: MaterialProvenance, content_authority: &ContentAuthority,
) -> Result<ArtifactAssessment, String>;
pub fn publish_assessed_artifact(
    subject: &Path, doc: &mut DocumentMut, input: &ArtifactInput,
    incoming: Option<&Projection>, assessment: &ArtifactAssessment,
) -> Result<PublishedArtifact, String>;
// Binary: incoming=None, observed input.upstream supplies exact bytes.
// Notes: incoming=Some(...); missing evidence is Unknown, not Markdown bootstrap.
```

## Exact lifecycle: fresh import, known refresh, Unknown history

These proposed state transitions preserve D-01..D-13 and the existing candidate boundary. They do not introduce automatic adoption, merging or whole-folder baseline initialization. [CITED: 04-CONTEXT.md:D-01..D-13; 04-02-PLAN.md:53,67,77]

1. **New artifact, complete fresh educational observation:** publish normally as Added (or first successful retry as recovery); commit `study-source-v1` with the same successful version. There is no old revision to compare, so no ordinary update/conflict review. Later refreshes compare against this known source observation, including language/anchors/Label authorship even when rendered Markdown is identical.
2. **Existing successful known observation:** current complete fresh observation compares Same/Changed. Same preserves local edits quietly and pending reviews; legitimate organisation/relink/recovery uses the existing non-clobber rules and carries the same content semantics. Changed publishes a numbered sibling and update/conflict review after success, even if display bytes happen to be identical for an attribute-only change. Persist the newly observed organisation in any actual new publication without counting it as content. Repeat does not create another revision; A→B→A is a new change relative to B.
3. **Legacy, independently proved retained meaningful difference:** classify Changed and use normal preservation/review publication. Its new successful revision can retain the COMPLETE fresh source observation. This is publication following a proved change, not silent legacy adoption. Missing historical dimensions remain honestly unavailable in the old diff/history.
4. **Legacy or known baseline comparison Unknown:** retain successful versions, current artifact/item path, exact files, source/rendered/semantic baselines and reviews. Persist comparison-unverified reason/attention, separately stage a non-clobber candidate with fresh semantic evidence if available. Candidate is not a new current version or ordinary update/conflict. Deduplicate against the latest candidate using typed semantic evidence AND candidate source/render bytes, so language/anchor-only observations do not disappear behind equal Markdown. Never use it as the old successful baseline.
5. **Subsequent complete observations after Unknown:** complete candidate C→D equality/inequality can guide candidate deduplication; it cannot resolve the missing relationship between successful legacy L and C/D. Continue L-based Unknown until independently sufficient evidence proves a result. Do not promote C on its second appearance, clear unverified attention after an unchanged candidate, or let ordinary/bulk acknowledgement adopt it. There is no authorized legacy-adoption command here.
6. **Missing/partial current material:** `RetainedBaseline`/`RetainedIncomplete` cannot prove a new source revision or full attribute observation. Retain prior known content and warn under the existing authority/coverage plans; independently complete artifacts still proceed. Restore a missing current file only from its exact committed rendered baseline when available; never put candidate/current bytes into a historical slot. Failed candidates/sidecars do not advance success or erase outstanding attention.

An exact legacy rendered/source byte repeat may avoid another candidate/file/history write, but if historical source semantics remain Unknown it must expose comparison-unverified attention. Persisting that fact once is genuine reconciliation, not eager semantic migration; subsequent identical Unknown observations must converge to a byte-identical snapshot. Thus the existing absolute first-legacy-repeat snapshot assertion needs a narrow status-aware revision where evidence is lossy. It must not be kept green by treating identical fences/headings as complete Same. [CITED: D-13; unchanged-no-op contract; 04-02-PLAN.md:53] [VERIFIED: owned-worktree tests/moodle_import.rs:108–118]

Organisation metadata can report an independently observed rename/move while content comparison is Unknown, but Unknown blocks replacing that artifact with an “organisation-only” current sibling. Keep its successful path/history frozen; any generated candidate remains candidate-only. Do not strip authored content or move student files to achieve a cleaner report. D-09..D-12 source presence/absence/return remain independent: Unknown content is not absence and acknowledgement is not return. [CITED: D-02,D-06..D-13]

## Revised executable empirical gate — test-only before publisher edits

The authorized executor must revise `04-01-02` in the existing owned worktree only AFTER independent plan review. This research does not edit/run it. Gate input must still be actual renderer output and existing normalized source records/selected fragments; the pure forward test prototype may use existing parser APIs but no production helper/dependency/publisher edits. Its output is a proof matrix, not an acceptance oracle imported into production. [CITED: .continue-here.md:29–35; 04-01-PLAN.md:35,53–55; current request]

| Required test-only matrix | Exact assertion |
|---|---|
| Actual LinkOnly/Label old/new byte collision | Both legacy title comparisons Unknown; no opposite classification; assert bytes really identical before checking result |
| Actual language/heading-ID losses | Legacy identical Markdown comparisons Unknown; forward rust/python and authored-one/two typed projections Changed |
| Supported unambiguous legacy retained changes | Activity first study-text change, code-body and aligned meaningful link-target/fragment differences Changed; exact binary Same and changed binary Changed |
| Independently complete historical bridge | Historical provenance-bearing old/new pairs prove Same/Changed; swap/omit old proof or substitute incoming/manual item kind => Unknown |
| Fresh provenance-bearing roles | LinkOnly title rename Same; its external A→B/#one→#two Changed; authored Label h3 text/link changes Changed even with identical renderer shape |
| Fresh attribute absence | no-language→rust, rust→python, ID absent→present and one→two Changed; exact known repeat Same |
| Formatting/organisation | class/style/decorative emphasis/ordinary spaces Same; root rename/module reorder/section move Same content; payload word reorder Changed |
| Meaning retained | case/punctuation/numbers, code whitespace/language, ordered-list start, table cells, media/image/link labels/targets, escaped punctuation, Unicode, short/long code/backticks and authored anchors preserved |
| Useful transport boundary | independently qualified owner-bound forceview transport Same; external query, wrong owner/origin/type, extra unknown query, duplicate IDs/fragments not falsely equal; same local map cannot conceal change |
| Invalid/resource cases | empty/corrupt/foreign/duplicate key/future schema, unsupported meaningful attrs and size/depth/token budget overflow Unknown, no panic/truncated Known |

[CITED: D-01..D-04,D-13; 04-01-PLAN.md:71; 04-02-PLAN.md:88–92] [VERIFIED: owned-worktree tests/support/semantic_probe.rs; SUMMARY:89,149]

Executor commands (NOT run in this session):

```bash
TMPDIR=/tmp/opencode cargo test --locked --test moodle_markdown should_phase04_semantic_probe -- --exact
TMPDIR=/tmp/opencode cargo test --locked --test moodle_markdown
TMPDIR=/tmp/opencode cargo test --locked --test moodle_import should_phase04_legacy_refresh_cli -- --exact
TMPDIR=/tmp/opencode cargo test --locked --test moodle_import should_phase04_linkonly_target_cli -- --exact
```

Require exactly one selected per named filter; revised full semantic probe GREEN and existing Markdown suite GREEN before ANY publisher edit. The two real CLI controls remain compiled behavioral REDs for their revised behavior until 04-02, not an accidental prerequisite that demands product implementation in the test-only wave. Record the old failures unchanged as historical evidence, then name the revised expectations explicitly. Replace the final contradictory Known assertion; do not merely delete it and leave the remaining corpus unexecuted. [CITED: 04-01-PLAN.md:63,91; D-13] [VERIFIED: owned-worktree tests/moodle_markdown.rs:79–91]

In `should_phase04_linkonly_target_cli`, preserve meaningful external/fragment cases as supported Changed when proven by retained target slots. The ambiguous legacy Label text/title-only comparison belongs to Unknown preservation/candidate attention, not a fabricated conflict. Add a distinct fresh-provenance CLI matrix proving Label edits/content reviews and generated rename organisation behavior. Legacy fixture stripping must remove version/candidate semantic references AND any future historical provenance fields; do not accidentally leave the proof that the fixture claims not to have. Preserve old baselines and source/state identity assertions. [CITED: D-13; 04-01-PLAN.md:78] [VERIFIED: owned-worktree tests/moodle_import.rs:23–35,197–300]

Production parity later requires the same matrix through the production projector, checked sidecar round trips and saved/live shared publication. Independently inspect persisted paths, versions, candidates, reviews, stdout and personal state, including same-display attribute-only changes, Unknown repeats/restarts, and candidate non-promotion. Acceptance tests must not call the semantic helper as their oracle. Run existing scoped regressions and non-ignored all-targets at the phase gate under the established fixture-only policy. [CITED: 04-01-PLAN.md:54; 04-PATTERNS.md:508–605; D-13]

## Minimal task/wave revision for the planner

Recommendations below modify plan contracts only when the planner is authorized; no PLAN file was changed here. Keep the existing dependency chain and eleven-plan scope; do not reopen auth or add a merge/adoption workstream. [CITED: .continue-here.md; 04-CONTEXT.md:Phase Boundary,Deferred Ideas]

| Plan/task | Minimal revision |
|---|---|
| 04-01-01, already recorded | Keep two compiled REDs as historical evidence; explicitly revise lossy title/attribute and first-Unknown snapshot expectations under D-13; no claim completed product behavior |
| 04-01-02, wave 1 | Extend the test-only prototype with fresh typed observations and partial legacy evidence; execute the COMPLETE revised matrix above; remove impossible universal Known precondition and parser-as-resolution dependency gate |
| 04-02-01, wave 2 | Own production types, typed projection, old-first loader/bridge, canonical sidecar codec/validation and success/candidate persistence in the existing content slice. Add `src/import/moodle.rs`/`tests/moodle_live_dom.rs` only if educational selection/attribute extraction requires a source seam; display renderer need not change. Gate production parity plus actual saved CLI before completion |
| 04-02-02 | Keep recovery/retained-material rules; restore exact old rendered baseline, never use current projected content or retained bytes as fresh history |
| 04-03-01/02, wave 3 | Preserve logical-move/frozen-path policy; consume known keyed study versus organisation observations. Unknown blocks organisation-only successful replacement; report observed organisation separately. Test fresh known and lossy legacy roots distinctly |
| Later owning slices | Carry the same source evidence/authority through saved/live without freshening retained data; review/report exposes Unknown separately; independent acceptance proves attribute-only known changes and indefinite legacy candidate non-promotion. No new wave solely for a renderer or parser dependency |

Do not leave `project_generated(upstream, Root, owner)` as the sole production semantic API in 04-02/03: its missing input facts caused the failure. Amend must-haves, interfaces, read-first references, exact filters, dependency gate and threat checks wherever they still demand opposite Known classifications for the actual identical-byte case. Add this supplement and D-13 to executor context, then independently review revised primary plans before the fresh executor continues the existing worktree. [VERIFIED: 04-01-PLAN.md:54,71–81; 04-02-PLAN.md:51,58,67; 04-03-PLAN.md:65–68] [CITED: .continue-here.md:31–35]

## Standard Stack / Don't Hand-Roll

Use existing pinned `scraper =0.27.0`, `htmd =0.5.5`, `toml_edit =0.25.15` and std maps/vectors/process test harness; `serde_json` is also present but no new serializer package is needed for the proposed TOML codec. Versions are repository constraints, not new registry/legitimacy claims or upgrade recommendations. No installs, registry changes or package audit required for this revision. Context7 MCP is unavailable and `ctx7` CLI lookup returned unavailable; versioned author documentation was fetched instead. [VERIFIED: Cargo.toml:11–15; guarded ctx7 probe] [CITED: https://docs.rs/scraper/0.27.0/scraper/element_ref/struct.ElementRef.html; https://docs.rs/htmd/0.5.5/htmd/]

Reuse existing DOM and URL validation, stable source IDs, bounded safe regular reads, no-clobber sidecar allocation, checked TOML writes and owned fixtures. Do not build regex HTML, a general Markdown parser, cryptographic attestations, whole-manifest serialization, source-text global sorting or automatic three-way merge. A package decision is relevant only if a separately reproduced syntax issue cannot be safely bounded using the existing stack; it is not the remedy for information loss. [VERIFIED: src/storage/import.rs:208–247,360–465,506–536; src/storage/discovery.rs:8–19; src/import/markdown.rs] [CITED: D-13; 04-PATTERNS.md]

## Validation Architecture and Security Domain

Project config enables Nyquist validation and security enforcement. Existing Rust integration/CLI tests and owned fixtures are the framework; no framework install. Quick test-only gate is the exact semantic filter plus full Markdown suite; production gate adds storage/CLI/live-publication owning matrices, then default non-ignored all-targets. Do not run ignored/browser/personal tests. [VERIFIED: .planning/config.json:19–25,49–51; checkpoint tests] [CITED: current request]

| Requirement | Evidence owner | Failure to catch |
|---|---|---|
| MOOD-03 / D-01..D-04,D-13 | Test-only projection gate → production storage/saved CLI parity | False Same/Changed, swallowed first change, attribute loss, local bytes misused as upstream |
| MOOD-03 / D-05..D-08 | Existing report/review/acceptance slices | Unknown counted as clean update, candidate adoption/ack, forgotten pending reviews |
| MOOD-04 / D-09..D-12 | Existing scope/live/reconciliation slices | Unknown mistaken for source absence, failed detail erasing presence/progress |

[CITED: 04-CONTEXT.md; 04-RESEARCH.md:115–123,544–619]

Retain the phase's version-qualified ASVS 5 contextual categories: V1 sanitization, V2 business validation, V5 file handling, V8 source authorization and V14 data protection; auth/session controls remain inherited. This is not a compliance assertion. High/blocking risks are wrong old-owner/version binding, incoming provenance masquerading as history, semantic data loss, unsafe sidecar paths and educational selection leaking account DOM. Mitigate with explicit loader boundaries, safe typed allowlists, all-or-Unknown bounds and parity fixtures. [CITED: 04-01-PLAN.md:83–89; 04-02-PLAN.md:84–92; 04-RESEARCH.md:621–635]

Keep language tokens bounded/control-free; accept an unambiguous `language-*`/supported `lang` declaration from selected code only, otherwise Unknown when meaning cannot be retained. Retain anchor IDs/names as inert bounded strings, not raw markup/HTML attributes; never execute or interpolate them. Retain only safe URL targets and educational labels; reject secret-bearing URLs through existing `clean_url`. Prove selection with sanitized account/form/script rejection fixtures and verify forbidden markers absent from sidecars/reports. No authentication DOM is persisted to solve the history problem. [VERIFIED: src/import/moodle.rs:33–65,602–655; src/import/markdown.rs:179–251] [CITED: D-13; privacy constraint]

## Environment Availability and Investigation Limits

Rust/Cargo 1.96.0 are available; the existing worktree already has recorded compiled tests. This session did not rebuild or prove offline dependency availability. No new external service/tool is required. Context7 fallback was unavailable; author docs supplied parser APIs. Do not install tools to complete this codebase-specific revision. [VERIFIED: rustc/cargo version probes; owned-worktree SUMMARY; ctx7 probe]

Only planning docs, relevant primary source and the named owned-worktree experiment files were inspected. No runtime/student datastore, live service config, OS registrations, secrets/env/profile data or deployed/build contents were inspected or migrated. The schema change needs lazy bounded historical reads and forward writes, not a bulk on-disk student migration; live/OS changes are outside this revision. No assertion that unknown external state is empty is made. [VERIFIED: session tool actions] [CITED: current request]

## Assumptions / Open Planning Risks

| Item | Confidence and disposition |
|---|---|
| Historical byte collision and lost language/IDs | HIGH, proved in recorded experiment; old universal A2 is refuted for these cases |
| Proposed fresh DOM token profile / codec sufficiency | MEDIUM; delegated design, unimplemented. [ASSUMED] Existing stack can cover the bounded supported educational subset; test-only full matrix must prove it before production edits |
| Historical complete evidence availability | None established in inspected legacy version schema; do not depend on it. History limits remain visible rather than asking for personal captures |
| Operational exact legacy repeat versus source equality | Keep distinct; existing absolute snapshot controls need status-aware D-13 revision, not false Same |
| Candidate→candidate knowledge versus current-success knowledge | Keep distinct; no automatic adoption authorized |

[VERIFIED: checkpoint files; src/storage/import.rs:372–412] [CITED: D-13]

**No further user policy is needed to plan this conservative boundary.** If a future plan wants to promote unverified legacy candidates, acquire historical personal captures, change the semantic definition, install a parser or auto-merge/adopt work, that is a new authorization checkpoint. The present gate is still pending execution; this research resolves the contract, not the tests. [CITED: D-13; current request]

## Sources and Metadata

- HIGH: `/tmp/opencode/fpt-04-01/tests/support/semantic_probe.rs`, `tests/moodle_markdown.rs`, `tests/moodle_import.rs` and committed `04-01-SUMMARY.md`: read-only counterexample, test expectations and recorded exact execution evidence. [VERIFIED: read tool]
- HIGH: primary `src/import/{mod,moodle,markdown,saved}.rs`, `src/storage/{import,discovery}.rs`, `Cargo.toml`: normalized fragments, attribute loss, URL policy, baseline/publication/validation boundaries. [VERIFIED: read tool]
- Canonical policy/planning: `04-CONTEXT.md`, `.continue-here.md`, `04-01/02/03-PLAN.md`, `04-RESEARCH.md`, `04-PATTERNS.md`, `AGENTS.md`, config. [CITED: those paths]
- Official versioned APIs: https://docs.rs/scraper/0.27.0/scraper/element_ref/struct.ElementRef.html (attributes/ordered DOM traversal), https://docs.rs/scraper/0.27.0/scraper/html/struct.Html.html (recovery parsing), https://docs.rs/htmd/0.5.5/htmd/ (display converter API). Fetched this session; no package discovery/install recommendation. [CITED: listed URLs]

**Research scope:** approved execution checkpoint only. **Revalidation:** rerun the revised complete empirical gate and independently review production parity; no claim of GREEN from this read-only investigation. **Files authorized:** this supplement and two narrow research risk annotations only. [CITED: current request; D-13]

## Planner revision status — 2026-10-05

The primary eleven plans now implement D-13. Canonical exact handoff is 04-02-PLAN.md semantic_contract/persistence_contract (including explicit Cell/HeaderCell spans, UnknownReason mapping, fixed limits, ContentAuthority final assessment parameter defined in Plan 02 and wired in Plan 11). The recommendations above are historical research proposals; where detail differs, that canonical executable contract governs. Plan 01 remains test-only and incomplete; original task01/blocked experiment/SUMMARY commits are retained. Revised gate has NOT been run by planner and must be GREEN before publisher edits. No new policy/dependency/adoption approved. Independent review of revised primary docs is next, then standard execute-phase continuation in the EXISTING owned executor branch; do not recreate/merge it as complete. Atomic task/SUMMARY commits are the execution protocol; planner stages/commits nothing and owned worktree remains read-only to planner. Primary STATE/ROADMAP unchanged.
