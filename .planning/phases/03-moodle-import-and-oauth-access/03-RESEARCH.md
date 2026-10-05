# Phase 3: Moodle import and OAuth access - Research

**Researched:** 2026-10-01
**Domain:** Rust CLI, Moodle HTML ingestion, VUT OAuth/Moodle authorization, non-destructive subject-local persistence
**Confidence:** MEDIUM overall; HIGH for the observed blockers and current storage contracts; LOW for an OAuth-to-Moodle bridge.

<user_constraints>
## User Constraints (from CONTEXT.md)

The following decisions, discretion areas and deferred ideas are copied verbatim from `03-CONTEXT.md`. Their provenance is that file, not independently verified integration behavior. [VERIFIED: .planning/phases/03-moodle-import-and-oauth-access/03-CONTEXT.md]

### Locked Decisions

### One live course and its destination
- **D-01:** List visible enrolled courses from `https://moodle.vut.cz/local/customfrontpage/index.php`, grouped by the Moodle term; let the student choose a term and then exactly one course. The saved `examples/index.php.html` demonstrates this structure, with links like `/course/view.php?id=302519` and codes like `(IFJ 26/27Z)`.
- **D-02:** For the chosen course, use the course-list link and the code embedded in the title when present; if a code is not recognizable, request/confirm it rather than inventing one. Import into the CLI's currently active semester even if the selected Moodle course is listed under a different term. Keep the Moodle source URL/identity available for future reconciliation.
- **D-03:** The user's locally supplied, Git-ignored `.env` contains `client_id` and `client_token` (the OAuth client secret). The official VUT client-credentials flow uses a form POST with `grant_type=client_credentials`, `client_id`, and `client_secret` to the token endpoint published by `https://id.vut.cz/auth/.well-known/openid-configuration`. A VUT API sample request succeeded with the resulting Bearer token, but this does **not** prove Moodle access. Never log/store credentials or tokens in subject TOML, Markdown, `.fpt.toml`, CLI output, planning artifacts or commits.
- **D-04:** Try the VUT OAuth route and relevant VUT API course-link endpoints to establish access, then use only an authenticated path actually proven to retrieve the selected Moodle course and protected file. If OAuth provides a Moodle URL but not a usable Moodle session/file authorization, report the failed step and **block this phase**; do not claim a probe-only success or silently switch to interactive login in Phase 3.

### Course pages and study items
- **D-05:** Include Moodle course pages, downloadable resources/files and assignment briefs as study items. Keep forums/quizzes and other interactive activities as source links rather than scraping conversations or interactive state.
- **D-06:** Consolidate useful course/page text into `<CODE>.md` at the subject root. Mirror Moodle's sections as directories holding their linked files. For an assignment, save the detailed brief as separate Markdown in its section and link to that file from `<CODE>.md`; do not duplicate the brief's text or make the file itself a second progress item. Its single source-linked rating/done state lives in `<CODE>.toml`, never in Markdown as authority.
- **D-07:** Follow linked Moodle pages for the **selected course** to a user-set recursion depth (default one linked level). Keep other-course Moodle page links as links; do not pull other subjects into this import. Do not crawl external web pages in this phase, but direct downloadable files linked from course content may be fetched under D-08.

### Downloads and visible failures
- **D-08:** Save all reachable direct course files locally, including PDF, slides, archives, images, media, protected Moodle attachments, and direct downloadable links on other hosts. Choose safe local names and paths; following external pages recursively is deferred to the public-web phase.
- **D-09:** If an individual file cannot be fetched, keep the item's source URL and a visible download failure, and continue other files. A live course page alone does not prove the requested import: if no protected Moodle attachment can be downloaded, Phase 3 remains blocked until protected-file access works.

### Existing subject, identity, and versions
- **D-10:** Import into an existing `CODE-title/<CODE>.toml` where applicable. Preserve personal items, notes, ratings, completion and subtasks. Match imported work by stable Moodle source identity/URL rather than filename; repeat imports must not create a second completable item for the same source.
- **D-11:** If a new imported filename collides with a manually created file, preserve the hand-written file and choose a distinct safe name for the import. Never overwrite hand-authored work.
- **D-12:** When previously imported upstream content changes, keep the old local page or file and save a numbered new copy alongside it (e.g. `Page.md`, `Page-2.md`, or equivalent for PDF). Point the **same** source-linked progress item to the newest copy while keeping its rating/completion and the old copy on disk. Identical re-imports are no-ops; this applies to Markdown and downloaded binary files. Full refresh/conflict reporting and disappeared-source reconciliation remain Phase 4.
- **D-13:** If an imported local file was deleted but its source still exists, restore it at the same path without creating another progress item.

### the agent's Discretion
- Select maintained HTML parsing/Markdown conversion tools and stable normalized source IDs after inspecting the saved examples. Determine the safe direct-file URL/redirect policy and crawl-budget limits without changing the agreed reachability and same-course boundaries.
- Determine the exact VUT API host, authorization scope and response shape for user-supplied `/api/predmety/povinnosti/v1` and `/api/predmety/aktualni_predmet/{aktualni_predmet_id}/odkazy/moodle/v1` leads. Do not assume a VUT Bearer token is a Moodle token.
- Choose a non-destructive representation of separate artifact files and a single completable work item in TOML; keep generated Markdown human-readable.

### Deferred Ideas

- Phase 4: full safe refresh, upstream deletion flags and conflict reporting beyond the minimal stable-identity/numbered-copy behavior required for Phase 3.
- Phase 5: recursive extraction of external public course web pages.
- Phase 6: bulk semester import and interactive Moodle-login fallback. The current phase's OAuth-only live access failure remains a blocker rather than auto-activating that fallback.
</user_constraints>

## Project Constraints (from AGENTS.md)

- Subject folders and human-editable `<CODE>.toml` are authoritative, portable local state. `.fpt.toml` contains app preferences only. Preserve manual edits, local items and progress. [VERIFIED: AGENTS.md:10–16]
- Both saved HTML and live Moodle must work in v1. Credentials/passwords must not go into shareable subject files. Phase 3's stricter ban on interactive fallback also applies. [VERIFIED: AGENTS.md:14–15; 03-CONTEXT.md D-03/D-04]
- Use shared normalized course/section/item data with separate source adapters. Reuse existing HTTP/runtime dependencies and the same proven Moodle session for pages/files. Do not use regex to parse markup. [VERIFIED: AGENTS.md:24–29]
- CLI first: native arguments or a small CLI library only when needed; no new TUI dependency. Probe actual site capabilities before choosing a Moodle API/SSO implementation. Follow existing architecture patterns; no additional conventions are established. [VERIFIED: AGENTS.md:28–41]
- Start edits through GSD; do not edit outside the workflow without explicit permission. This research was initialized with `gsd-sdk query init.phase-op 3`; the user explicitly authorized this research file only and forbade product edits/commits. [VERIFIED: AGENTS.md:50–60; user request; init output]
- No project skill directories or graph JSON were found by the scoped discovery globs. Research used the testing and minimal-dependency skill guidance; no graph was generated. [VERIFIED: glob results for .agents/skills, .claude/skills, .planning/graphs/graph.json, graphify-out/graph.json]

<phase_requirements>
## Phase Requirements

Descriptions below come from `REQUIREMENTS.md`; proposed implementation/test support is detailed below. [VERIFIED: .planning/REQUIREMENTS.md]

| ID | Description | Research Support |
|---|---|---|
| DATA-02 | Student can see imported items associated with stable source IDs/URLs and relative local paths, even if upstream names or sections change. | Source-key upserts; separate work/artifact tables; stable path retention and identity tests. |
| MOOD-01 | Student can import the supplied saved Moodle course HTML into a subject folder, mirroring section folders and converting useful page content into Markdown. | DOM parser/converter APIs verified; **supplied IFJ fixture is a login page**, so genuine course fixture required before acceptance. |
| MOOD-02 | Student can download reachable course files and attachments referenced by imported Moodle content into the subject folder, and see failures without losing the item. | Bounded streaming, direct-file classification, origin-separated clients, persisted per-artifact failures and HTTP fixtures. |
| LIVE-04 | Student can import one selected live Moodle course's useful pages and protected files using locally supplied VUT OAuth client credentials; if those credentials cannot access Moodle, the import reports the access boundary and Phase 3 remains blocked rather than claiming success. | Earliest feasibility checkpoint plus mandatory real protected page/file acceptance; no proven bridge found. |
</phase_requirements>

## Summary

**There is not enough evidence to plan a known-working OAuth → Moodle authentication implementation.** VUT's official example and discovery establish a client-credentials token request and two VUT API host families. They do not establish token exchange, Moodle session creation, student enrollment scope, or Moodle file authorization. The earlier HTTP-200 sample is recorded evidence of VUT API access only. This session made no authenticated requests and did not read `.env`. [VERIFIED: official VUT example/discovery fetched this session; .planning/research/SUMMARY.md:7–8]

**There is also an input blocker:** `examples/Kurz_ Formální jazyky a překladače (IFJ 26_27Z) _ E-LEARNING VUT.html` contains `.loginform`, an expired-login alert, VUT OIDC login link and “Nejste přihlášeni”, not course sections or resources. Its filename does not prove course content. `examples/index.php.html` genuinely contains `#customfrontpage`, grouped term collapses and `.course-card .course-title` links, including IFJ course 302519. Use the former as a negative fixture and the latter for course-list parsing, not as a substitute for the missing course capture. [VERIFIED: IFJ HTML:75–95,160–162; index.php.html:508–605]

The offline normalization/persistence slice is plan-ready after package verification and replacement-course-fixture review. Extend the existing TOML writer, rather than replacing it, and implement the minimal D-10–D-13 behavior now even though broader refresh is deferred. Existing process/roundtrip tests are green (44 + 10); this does not validate any importer or live access. [VERIFIED: src/storage/manifest.rs; 03-CONTEXT.md; cargo test --locked --test manifest_roundtrip --test local_cli]

**Primary recommendation:** Put a `checkpoint:human-verify` feasibility gate at the beginning, before committing to a live adapter: obtain a genuine saved IFJ page and an authoritative, reproducible OAuth-originated Moodle page **and protected file** path. Keep Phase 3 blocked if the bridge cannot be demonstrated; fixture success must never waive LIVE-04. [VERIFIED: 03-CONTEXT.md D-04/D-09; ROADMAP.md Phase 3 criteria; observed fixture]

## Architectural Responsibility Map

This is the recommended allocation derived from the CLI/local-state contracts, not a proposed web application. [VERIFIED: AGENTS.md; src/main.rs; src/cli.rs; 03-CONTEXT.md]

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| Active-semester resolution; term/course/code choice | Local CLI/client | Workspace storage | Moodle source term must not change the destination semester. |
| Issue VUT token; determine permissions | External VUT identity/API services | CLI OAuth client | Only the service can grant usable access. |
| Authorize Moodle pages/protected files | External Moodle service | CLI proven session/token adapter | A link or a VUT token is not proof of Moodle authorization. |
| Parse/normalize course text, links and sections | Local importer/client | HTML libraries | Saved and live input must enter the same model. |
| Crawl decisions/downloads | Local importer/client | External content hosts | Same-course traversal and external direct-file isolation are client policy. |
| Preserve source identity, artifacts, study state | Local filesystem/storage | Existing TOML/progress logic | One authoritative subject manifest; immutable artifact versions. |

## OAuth/Moodle Feasibility — Earliest Checkpoint

### Evidence ledger

| Boundary | Evidence | Confidence / implication |
|---|---|---|
| VUT token grant | Official example discovers `token_endpoint`, POSTs `grant_type=client_credentials`, `client_id`, `client_secret` using form data. [CITED: https://gitoip.fit.vutbr.cz/FIT-OIP/VUT-API-examples/raw/branch/main/example-requests.py] | HIGH: implement that shape, not the sketch's JSON body. |
| Public discovery | Issuer `https://id.vut.cz/auth`; token endpoint `https://id.vut.cz/auth/common/oauth2/token`; supported grants include client credentials/code/refresh. [VERIFIED: https://id.vut.cz/auth/.well-known/openid-configuration] | HIGH: public metadata, not client-specific permissions. |
| VUT API hosts | Official sample uses `www.vut.cz/api/studium/...` for new API and `api.vut.cz/api/moje/...` for old API. [CITED: official VUT example above] | HIGH: two hosts exist in the example; not interchangeable contracts. |
| Course-obligation lead | Unauthenticated GET `api.vut.cz/api/predmety/povinnosti/v1` returned 401; corresponding `www.vut.cz` path returned 404. [VERIFIED: public WebFetch probes] | MEDIUM: `api.vut.cz` is the stronger lead, but generic auth middleware can return 401 before route resolution. Host/shape/scope still unverified. |
| Moodle-link lead | Same 401/404 split for a representative numeric-placeholder `aktualni_predmet/.../odkazy/moodle/v1` URL. No VUT subject instance ID was verified. [VERIFIED: public WebFetch probes] | LOW contract confidence: never substitute Moodle course ID for `aktualni_predmet_id`. |
| API documentation | `doc.vut.cz/cs/VUTIS/API` returned 403; `api.vut.cz/doc/content` says login required; new documentation-list URL leads to VUT SSO. [VERIFIED: public WebFetch results] | HIGH on access barrier; no response schema or required scope obtained. |
| Moodle list | Public GET of customfrontpage yields Moodle login page with `/auth/oidc/?source=loginpage`. Saved frontpage contains grouped courses. [VERIFIED: public fetch; examples/index.php.html] | HIGH: login boundary and site OIDC entry observed. Plugin behavior/bridge unverified. |
| Moodle file authorization | `/pluginfile.php` needs user's login session; `/webservice/pluginfile.php` needs a valid web-service token and service file-download enablement. [CITED: https://moodledev.io/docs/5.2/apis/subsystems/external/files] | HIGH for Moodle standard behavior; VUT deployment capability unknown. |
| Token vs identity | OAuth authorization and OIDC user authentication are distinct; token audience matters. [CITED: https://raw.githubusercontent.com/OWASP/ASVS/v5.0.0/5.0/en/0x19-V10-OAuth-and-OIDC.md] | HIGH: discovery's `openid` scope is not evidence of Moodle login via client credentials. |

Moodle's file API additionally performs component/context permission checks. A successful course-page fetch cannot imply a successful file fetch. The observed `/auth/oidc/` entry must not be described as Moodle core `/auth/oauth2/`: core documentation/source alone does not describe the deployed VUT plugin. [CITED: https://moodledev.io/docs/5.2/apis/subsystems/files; https://moodledev.io/docs/5.2/apis/subsystems/external/security] [VERIFIED: saved/public login link]

### Gate F0: before live-path implementation promises

1. Have the student provide a genuine saved IFJ course HTML capture, reviewed locally for course sections and links. Preserve the existing file; do not overwrite it or copy login/session values into sanitized fixtures or artifacts. Request a separate replacement input. [VERIFIED: observed fixture; D-11; user preservation constraint]
2. With **new explicit permission** for authenticated execution, obtain site documentation or administrator guidance for the course APIs and a supported OAuth-originated Moodle bridge. Record host, accepted credential type, required permissions, response field names and sequence only—no credential/token/cookie values or raw account responses. This research does not authorize those requests. [VERIFIED: user request; D-03/D-04]
3. Execute discovery → form grant → permitted VUT course-obligation/link resolution where supported → Moodle-capable authorization. Verify authenticated customfrontpage, selected protected course body, and at least one protected file. Use only documented/proven steps. An ordinary Moodle URL stops at link resolution unless a subsequent authorized request actually works. [VERIFIED: D-01/D-03/D-04/D-09]
4. If the bridge is unavailable, report the exact boundary (`vut_token`, `vut_courses`, `vut_course_link`, `moodle_session`, `moodle_course`, `moodle_file`) and halt the live dependency chain. Keep offline work explicitly partial; do not open a browser, import cookies, ask for password, forge an ID token, or try guessed token-exchange parameters as Phase 3 fallback. [VERIFIED: D-04; Phase 6 deferral]

**Unknown, not “impossible”:** no supported bridge was found in accessible documentation. Public failures do not prove that no private/site-specific bridge exists. No additional scope name, token interchangeability, or SSO protocol extension is recommended. [VERIFIED: evidence ledger and documentation barrier]

## Standard Stack

### Existing core (reuse, no unrelated upgrades)

Installed resolutions below were read with `cargo tree --depth 1 --locked`; registry latest versions were checked separately using `cargo search` and the crates.io API. Package-install approval is **not** supplied by those checks; see the legitimacy audit. [VERIFIED: cargo tree/search; crates.io API]

| Library | Existing resolved / latest | Purpose and action | API provenance |
|---|---|---|---|
| `reqwest` [ASSUMED: installation approval] | 0.13.4 / 0.13.5 (latest published 2026-09-08) | Reuse async client. Enable `form`, `json`; enable `cookies` only if proven bridge uses a session. Use `reqwest::Url`, not a second URL dependency. | [CITED: https://docs.rs/reqwest/0.13.4/reqwest/] |
| `tokio` [ASSUMED: installation approval] | 1.53.1 / 1.53.1 (2026-07-20 registry date) | Add explicit `rt`, `net`, `time` features for `Builder::new_current_thread().enable_all().build()`; keep sync CLI surface and run importer futures at its boundary. | [CITED: https://docs.rs/tokio/1.53.1/tokio/runtime/struct.Builder.html] |
| `toml_edit` [ASSUMED: installation approval] | 0.25.15+spec-1.1.0 / same (2026-09-11) | Retain exact existing manifest pin and targeted `DocumentMut` updates. | [VERIFIED: Cargo.toml; src/storage/manifest.rs; crates.io API] |
| Rust stdlib | rustc/cargo 1.96.0 | Filesystem no-clobber publication, CLI process tests, finite loopback HTTP fixtures. | [VERIFIED: rustc/cargo --version; tests/local_cli.rs] |

### New supporting dependencies (human verification before installation)

| Library | Proposed exact version; registry publish date | Purpose | Why this choice |
|---|---|---|---|
| `scraper` [ASSUMED: installation approval] | 0.27.0; 2026-05-11 | HTML5 DOM and CSS selection | `Html::parse_document`, `Selector::parse`, `ElementRef::{select,text,inner_html}`, attribute access are documented. [CITED: https://docs.rs/scraper/0.27.0/scraper/] |
| `htmd` [ASSUMED: installation approval] | 0.5.5; 2026-07-27 | Course fragment → readable Markdown | Converter builder supports skipped tags/options/custom handlers; official README documents tables; Apache-2.0 license. [CITED: https://docs.rs/htmd/0.5.5/htmd/struct.HtmlToMarkdownBuilder.html; https://github.com/letmutex/htmd] |
| `serde` [ASSUMED: installation approval] | 1.0.229; 2026-07-18 | Typed discovery/token/API responses | `Deserialize` derive with `derive` feature; do not derive `Debug` on secrets. [CITED: https://serde.rs/derive.html] |
| `serde_json` [ASSUMED: installation approval] | 1.0.151; 2026-07-20 | Bounded JSON parsing for discovery/token/API | Standard format paired by official Serde documentation; allows parsing bounded bytes before trusting fields. [CITED: https://serde.rs/derive.html] |
| `sha2` [ASSUMED: installation approval] | 0.11.0; 2026-03-25 | Streaming SHA-256 artifact fingerprints | RustCrypto `Digest::{update,finalize}`; fingerprint is for change detection, not authorization. [CITED: https://docs.rs/sha2/0.11.0/sha2/] |
| `dotenvy` [ASSUMED: installation approval] | 0.15.7; 2023-03-22 | Read explicitly selected local secret source into memory | Use `from_path_iter`, not automatic parent search or global environment mutation. [CITED: https://docs.rs/dotenvy/0.15.7/dotenvy/fn.from_path_iter.html] |

**Version/date caveat:** some docs.rs display dates differ from crates.io `created_at` for the same versions (notably scraper, sha2, dotenvy and tokio). The table reports exact-version registry `created_at`, not a claimed reconciliation of those differences. Registry downloads/repository existence are not a security approval. Recheck exact artifacts/checksums at install. [VERIFIED: fetched docs.rs headers and exact-version crates.io metadata]

**Installation:** No packages were added to this repository. After human verification, add only the six supporting crates above and necessary features on existing HTTP/runtime dependencies, with lockfile review. Do not run an unconstrained `cargo update`. No new test framework, browser automation stack, Moodle SDK or TUI library is needed for this slice. [VERIFIED: current Cargo.toml/test infrastructure; D-04 and source-adapter constraint; recommendation]

### Alternatives considered

- `html2md` 0.2.17 has current documented `parse_html` and custom handlers; it is not dismissed as abandoned. Its docs declare GPL-3.0+ and expose JNI/FFI machinery, whereas this CLI only needs fragment conversion. Prefer the documented Apache-2.0 converter after license review; this is not legal advice. [CITED: https://docs.rs/html2md/0.2.17/html2md/; https://docs.rs/htmd/0.5.5/htmd/]
- A direct HTML5 tree implementation can avoid a selector wrapper but requires more traversal code. Use the documented CSS-query surface already suited to the observed frontpage. The parser and converter currently use different html5ever versions; exchange strings, not their internal DOM types. [CITED: scraper/htmd dependency listings on docs.rs] [VERIFIED: index.php.html selectors]

## Package Legitimacy Audit

`pip`, `pip3`, `slopcheck` and `ctx7` were not found. The required best-effort pip installation command was attempted from `/tmp/opencode` and did not make slopcheck available. No slopcheck verdict exists. All proposed package-install choices remain `[ASSUMED]`; insert `checkpoint:human-verify` before each install/feature-induced dependency expansion. Official Rust docs and crates.io verification were used after the Context7 CLI availability check. [VERIFIED: command availability and attempted install outputs]

Registry fields below are observed package age (approximate from `created_at`), lifetime downloads, and official-source-linked repository. **Not weekly downloads or legitimacy verdicts.** [VERIFIED: https://crates.io/api/v1/crates/{name} for each named row]

| Package | Registry | Age | Lifetime downloads | Source Repo | slopcheck | Disposition |
|---|---|---|---|---|---|---|
| scraper | crates.io | ~10 years | 30,537,726 | github.com/rust-scraper/scraper | unavailable | [ASSUMED] human verify |
| htmd | crates.io | ~2 years | 4,940,288 | github.com/letmutex/htmd | unavailable | [ASSUMED] human verify |
| serde | crates.io | ~12 years | 1,461,997,466 | github.com/serde-rs/serde | unavailable | [ASSUMED] human verify |
| serde_json | crates.io | ~11 years | 1,364,971,166 | github.com/serde-rs/json | unavailable | [ASSUMED] human verify |
| sha2 | crates.io | ~10 years | 999,701,268 | github.com/RustCrypto/hashes | unavailable | [ASSUMED] human verify |
| dotenvy | crates.io | ~4 years | 175,263,676 | github.com/allan2/dotenvy | unavailable | [ASSUMED] human verify |
| reqwest (existing; feature expansion) | crates.io | ~10 years | 756,884,070 | github.com/seanmonstar/reqwest | unavailable | [ASSUMED] verify new transitives |
| tokio (existing; feature expansion) | crates.io | ~10 years | 1,014,729,241 | github.com/tokio-rs/tokio | unavailable | [ASSUMED] verify new transitives |
| toml_edit (existing; keep pin) | crates.io | ~9 years | 859,212,362 | github.com/toml-rs/toml | unavailable | [ASSUMED] no reinstall recommended |

**Packages removed for [SLOP]:** none; no verdict obtained. **Packages flagged [SUS]:** none by tool; this is not clearance. Human review must cover sources, licensing, exact-version metadata/date discrepancies, build scripts and newly enabled transitives. Node postinstall checks do not apply to this Rust phase. [VERIFIED: audit tool unavailable; Cargo.toml]

## Architecture Patterns

### System architecture diagram

Recommended flow, derived from locked decisions; the unknown boundary is deliberate. [VERIFIED: D-01–D-13; feasibility evidence ledger]

```text
CLI active semester + saved HTML ──> login/course validation ─────────────┐
                                                                      │
CLI live choice + local secret source                                  │
    └─> VUT discovery ─> form grant ─> permitted course/link API         │
        └─> proven Moodle authorization bridge?                        │
            ├─ NO ─> redacted failed-stage report ─> BLOCK Phase 3      │
            └─ YES ─> authenticated grouped course list                 │
                      └─> selected course ─> page/file validation ──────┤
                                                                      ▼
                         normalized course / sections / work / artifacts
                                      │
                         same-course depth/budget decision
                            ├─ page ─> bounded useful-text extraction
                            ├─ direct file ─> Moodle session OR public client
                            └─ other-course / interactive / external page
                                     └─ retain source link, no crawl
                                      │
                   deterministic Markdown + streamed file hashes/status
                                      │
                 source upsert ─> no-clobber artifact publish/version
                                      │
                 checked subject TOML write + existing progress refresh
                                      │
               local material + visible failures + protected-access result
```

### Component responsibilities / recommended structure

Use a small import module and the existing storage APIs; these paths are proposed additions, not currently implemented modules. Prefer a separate OAuth client implementation to wholesale replacement of the user's unfinished auth sketch. [VERIFIED: src/lib.rs; src/logic/vutis.rs; git diff; AGENTS.md import constraint]

| Component | Suggested mapping | Responsibility |
|---|---|---|
| Command boundary | src/cli.rs | Resolve root/destination, saved/live flags, depth, term/course selection and confirmed code; preserve existing command contracts. |
| Shared import model/rendering | src/import/mod.rs | Plain course/section/work/artifact records, source normalization, deterministic rendering; no credentials in model. |
| Saved/live HTML adapter | src/import/moodle.rs | Validate course content; select course/section/activity fragments; bound traversal; use one normalizer. |
| OAuth/HTTP boundary | src/import/http.rs or narrowly scoped new vutis module | Typed redacted failures, explicit origin policy; only proven bridge after F0. |
| Import upsert/publication | src/storage/import.rs | Update DocumentMut, retain user fields, version/restore artifact bytes; reuse checked writes/path safety. |
| Discovery/display | src/storage/discovery.rs; src/cli.rs | Recognize imported artifact paths without auto-registering historical/generated files as work. |

The current `Authenticator::attempt_login` sends a raw JSON-like body using `db_session_id/db_session_token`, ignores the result, and returns `Ok(())`. It is uncommitted user work, not usable proof or a success gate. `MoodleSaver` is also a sketch. Do not promise success from either method or refactor unrelated TUI code. [VERIFIED: src/logic/vutis/auth.rs:23–37; src/logic/vutis/moodle.rs; git diff]

### Pattern 1: validate document purpose before extracting anything

For the frontpage, scope selection to `#customfrontpage`; take courses from `.course-card .course-title a[href]` within each `div.collapse[id^='collapse-']`. Resolve the collapse's heading through its controller's `aria-controls`/`href`; do not infer destination semester from it. Do not scan global `/course/view.php` anchors (help/navigation and repeated summary links also exist). Extract code from a final parenthesized code+term suffix and validate with `workspace::code`; support digit-bearing codes such as `0A9` and `IMA2`; prompt/require code if missing. [VERIFIED: index.php.html:327–329,514–605; src/storage/workspace.rs:72–80; D-01/D-02]

Reject `.loginform`, login forms/OIDC prompts, permission/error documents and pages without required course context before subject creation or downloads. A heading/title/filename alone is insufficient. Real course-section selectors and assignment-brief selectors **cannot be verified from the supplied IFJ file**; candidate Moodle selectors must be confirmed on the replacement capture, not locked as facts. [VERIFIED: supplied IFJ HTML; D-05/D-06]

### Pattern 2: source identity is separate from display/path/content

Recommended key scheme (a design derived from DATA-02/D-10, not an assertion about undiscovered VUT response fields): [VERIFIED: DATA-02; D-10; Moodle File API]

| Entity | Recommended stable key | Caveat |
|---|---|---|
| Course | `moodle:<origin>:course:<course-id>` | Keep full origin; never code/term/title alone. |
| Section | course key + actual section identifier | Keep observed section ID when available. Section number fallback is weaker and requires confirmation (A2). |
| Activity/page/assignment/resource | origin + course key + course-module ID from actual link/HTML | Preserve same work row after title/section moves. Explicit query identity `id`, not basename. |
| File belonging to a resource | Work key + verified file ID, if exposed | Without a verified file ID retain normalized pluginfile URL as artifact identity. |
| External direct file | Normalized credential-free original URL scoped to owning work | Do not key by redirect target, display filename, hash or temporary signature. |

Use parsed URLs. Resolve relative links against known course/page URL (saved input needs explicit base URL when absent). Reject userinfo and unsafe schemes. Remove fragments from fetch keys; store a **local Markdown anchor separately**. Normalize Moodle `course/view.php?id=...` and known module IDs by endpoint semantics; discard only known UI/transport fields such as `forcedownload` and credential-bearing fields. Do not delete all queries, lowercase paths, or decode encoded slashes into path separators. Public-host query semantics are not globally known; preserve non-secret functional query data. Signed/token URL values belong only to in-memory fetch locations, never persistent source URLs; if no clean durable source can be derived, retain the owning Moodle resource URL and report the gap. [CITED: https://moodledev.io/docs/5.2/apis/subsystems/files] [VERIFIED: D-03/D-10; reqwest::Url documented surface; recommendation]

**Important limit:** Moodle file URLs include context/component/filearea, optional item ID, filepath and filename. A renamed standalone file can change that URL; neither matching hashes nor stripping the filename establishes a unique permanent identity. Stable work identity can be preserved through the owning resource/module while file-artifact rename identity needs real file IDs or explicit reconciliation. Do not claim URL-only matching guarantees every binary rename. [CITED: https://moodledev.io/docs/5.2/apis/subsystems/files] [VERIFIED: DATA-02; recommendation]

Upsert by source key globally within the subject, not within the previous section. Keep existing local item `id`, rating, done/override, subtasks, notes and unknown keys. Update importer-owned fields only; retain title/manual notes and use `source_title` for changed upstream labels. Existing storage rejects sibling duplicate titles: disambiguate **new imported display titles** with a short source-derived suffix rather than dropping a distinct resource or relaxing manual-item validation. Preserve the chosen relative path after a pure label change. [VERIFIED: manifest.rs:37–55,543–593; D-10/D-12]

### Pattern 3: one work item, several non-completable artifacts

Recommended TOML additions are additive and illustrative; field names are discretionary. `[[items]]` remains the only top-level work collection counted by existing progress. Store `[[artifacts]]` alongside it, with immutable versions and per-artifact status; no `done/rating` on artifacts. Consolidated Markdown belongs to a course-level artifact shared by page items; those items can have `path = 'IFJ.md'` and a separate stable `anchor`. Assignment work points to its brief artifact, not a second brief work row. [VERIFIED: manifest.rs:410–423; D-05/D-06/D-10; recommendation]

```toml
# Proposed additive encoding; source values here are non-secret examples.
[[items]]
id = 'moodle-assignment-41'
section = 'project'
kind = 'assignment'
title = 'Project brief'
source_id = 'moodle:https://moodle.vut.cz:course:302519:cm:41'
source_url = 'https://moodle.vut.cz/mod/assign/view.php?id=41'
path = 'project/Project.md'
done = false
# rating, personal keys and [[items.subtasks]] remain user-owned.

[[artifacts]]
id = 'assignment-41-brief'
owner = 'moodle-assignment-41'
path = 'project/Project.md'
status = 'downloaded'
upstream_sha256 = 'example-not-a-real-digest'
[[artifacts.versions]]
path = 'project/Project.md'
sha256 = 'example-not-a-real-digest'
```

Validate all item/artifact/version paths on load and before writes; artifact IDs, source IDs and owner references must be unique/consistent. Update `discovery::statuses` to collect artifact history paths as tracked generated files without counting them as new work. Existing discovery only tracks `items.path`; without this extension old versions and assignment dependencies would appear as untracked personal work. Surface download-failed status explicitly rather than calling every no-path import “FILELESS”. Interactive source links should be non-completable link metadata, not unrated tasks that inflate study coverage. [VERIFIED: discovery.rs:58–95; cli.rs:549–593; D-05/D-06/D-09; recommendation]

### Pattern 4: bounded useful-content rendering/crawling

Render section summaries and useful page text once into the course artifact, with stable source-derived anchors and local relative file links. Render assignment details separately and include only their title/link in the course artifact. Generate final Markdown **after** allocating successful or failed artifact paths; a versioned assignment link change is a real consolidated-document change. Do not include user profile/navigation/login/menu/footer/messages/scripts or arbitrary DOM attributes. Use Markdown pure translation mode, explicit headings and skipped unsafe/UI tags; converter output is not a security sanitizer. [VERIFIED: D-05–D-08; observed fixtures] [CITED: htmd TranslationMode/Options/Builder docs]

Course root is depth 0; default depth 1 fetches its eligible linked Moodle content pages. Files found at an allowed page are downloadable without consuming a further page level. Deduplicate visited page identities and stop cycles. Only allow listed selected-course modules initially; verify fetched page course context before accepting/following further links. Same host is not same course, and unknown membership must remain a link unless confirmed. Never follow forums/quizzes, edit/delete/submit links or POST activity forms. External HTML pages remain links; direct `a[download]`, resource/file endpoints, extension hints, `img/src`, media `source/src` are candidates, checked using response metadata/content. Never infer “file” exclusively from `.pdf` or `Content-Type`. [VERIFIED: D-05/D-07/D-08; Moodle file endpoint docs; recommendation]

Use finite request/page/body/redirect/time budgets and streaming for binaries. **Suggested defaults needing confirmation (A3):** 100 HTML pages, 10 MiB decoded HTML/page, 10 redirect hops, 10-second connect and 60-second idle timeout; serial downloads initially. Do not impose a small silent binary-size cap that excludes agreed media/archives; make byte/disk budget explicit and overridable, record every skipped/failed candidate and mark truncated imports incomplete. Exact limits are policy recommendations, not observed performance targets. [ASSUMED]

### Pattern 5: immutable numbered content, checked manifest commit

Reuse current storage's unique `.fit-...tmp` allocation, sync and same-filesystem no-clobber publish concept for artifacts. `create_new(true)` is atomic against existing target files including dangling symlinks; `exists()` then `write()` is not a replacement. The existing manifest publication uses hard-link publication; checked replacement compares original manifest bytes before rename and documents the single-writer race. Do not claim multi-file atomic transactions or concurrent-editor locking. [VERIFIED: manifest.rs:675–738; workspace.rs:103–124] [CITED: https://doc.rust-lang.org/std/fs/struct.OpenOptions.html#method.create_new]

Plan the artifact state machine explicitly. Compare incoming deterministic bytes/hash with **last upstream/generated fingerprint**, not only the current locally edited file. Keep old content and path histories, then update the same work row only after successful publication. [VERIFIED: D-10–D-13; recommendation]

| Incoming / local state | Required action |
|---|---|
| First import; target free | Publish complete artifact at allocated safe path, then attach existing/new work. |
| First import; target occupied manually or by another source | Preserve occupant; allocate `Name-2.ext`, then next free number. Treat directories/symlinks as collisions/errors, never overwrite. |
| Same upstream fingerprint; current file exists (even locally edited) | No artifact/version rewrite and no reset of personal state. Skip manifest write when generated state is unchanged. |
| Changed upstream; current file exists | Keep old bytes; publish next numbered file; point same work to newest path, retain study state. |
| Same upstream; current imported path missing | Restore at exact recorded path with no-clobber publish; do not add a work item/version. |
| Changed upstream; current imported path missing | Restore current available upstream at recorded path; update recorded fingerprint without a second work item. The deleted old bytes cannot be recreated without an upstream archive. Record that limitation, do not fabricate history. |
| Missing path occupied by a new manual file before publish | Never replace it; report collision and allocate distinct safe path, retaining source/work identity. |
| File request fails | Keep work/source, old usable version if present, redacted failure code/status; continue others. |
| Manifest changed since read or write fails | Refuse overwrite; keep published files recoverable and report partial persistence; do not delete pre-existing/user-edited files. |

For consolidated Markdown, number changed root copies (`IFJ.md`, `IFJ-2.md`), update all affected page-item paths/anchors to the new shared artifact, and retain historical copies. If a hand-written `IFJ.md` already exists, imported root may start as `IFJ-2.md`; never sacrifice D-11 to a nominal filename. Preserve previous assigned section folders across rename where practical; new files/briefs belong in their current section, with old versions retained. Do not copy unchanged binaries merely because a label changed. [VERIFIED: D-06/D-10–D-13; recommendation]

Choose path components independently of URLs. Keep Czech title text intact in TOML/Markdown, map common Czech diacritics explicitly for filesystem labels, collapse unsafe separators, enforce a bounded ASCII component, and use a source-derived suffix for empty/duplicate names. This is a proposed import-only naming policy; leave existing manual-command slug validation unchanged. Confirm the replacement IFJ title fixture against `Formalni-jazyky-a-prekladace`. Never trust server `Content-Disposition` path components, percent-decoded `..`, backslashes, reserved filenames, or archive entry paths; do not unpack archives or execute downloaded files. [VERIFIED: workspace.rs:83–100; 03-CONTEXT.md Specific Ideas; D-08/D-11; recommendation]

## Don't Hand-Roll

| Problem | Don't build | Use instead | Source |
|---|---|---|---|
| Markup parsing/Markdown syntax | Regex tag removal or custom full converter | Audited parser and converter APIs above | [CITED: scraper/htmd docs] |
| URL joining/query encoding | String concatenation/global query stripping | `reqwest::Url`; endpoint-specific identity policy | [CITED: reqwest 0.13.4 crate docs] |
| Cookie/TLS/session mechanics | Cookie-header string jar or disabled certificate verification | HTTP client's cookie store only after bridge proof | [CITED: reqwest ClientBuilder docs] |
| TOML roundtrip | Serialize entire manifest into a new schema | Existing DocumentMut field updates and checked writer | [VERIFIED: manifest.rs] |
| Hash/secret-source parsing | Custom digest or general dotenv syntax parser | Audited SHA-256 and explicit-path dotenv iterator | [CITED: sha2/dotenvy docs] |
| Authentication bridge | Invented VUT-token→Moodle-token exchange | Site-supported path proven at F0, otherwise blocker | [VERIFIED: D-04; feasibility evidence] |
| No-clobber publication | Overwrite rename for imported content | Existing temp/sync/no-clobber pattern; stdlib atomic create | [VERIFIED: manifest.rs] [CITED: std::fs::OpenOptions] |

## Common Pitfalls

1. **HTTP 200/login HTML saved as study material.** The supplied IFJ capture demonstrates this failure. Reject login/permission content before writes and after every page/file fetch; check response purpose, not just status or filename. A `.pdf` request returning login HTML must remain a failed download. [VERIFIED: IFJ HTML; D-09]
2. **Treating client-credentials API access as student SSO.** Discovery and API-link success do not prove Moodle session or file scope; the public OIDC link does not supply an implementation contract. Gate separately on list, protected course and protected file, and keep prior sample evidence narrowly scoped. [VERIFIED: VUT evidence ledger] [CITED: ASVS v5.0.0 V10; Moodle external files]
3. **Leaking credentials through raw exceptions/URLs/fixtures.** Do not print request/response debug objects, dotenv parse lines, JSON error bodies, query tokens, Set-Cookie or auth form data. Return enumerated failed-stage codes and safe status/host/path summaries. Strip secrets from all persisted URLs and generated Markdown, not only TOML. [VERIFIED: D-03; supplied saved HTML contains authentication markup]
4. **Duplicate work or hidden import failures.** Filename-based matching loses identity on rename; artifact-as-item adds a second assignment contributor; discovery currently cannot display artifact failures. Test one source-key row after reimport and explicit failure visibility via a fresh CLI process. [VERIFIED: D-06/D-09/D-10; discovery.rs; cli.rs]
5. **False changes from generated boilerplate.** Do not hash full Moodle chrome, timestamps or changing session fields. Use deterministic sanitized fragment rendering with stable order/anchors; compare prior upstream fingerprint so a local edit alone does not trigger a new version. [VERIFIED: D-12; observed scripts/login data in saved fixtures; recommendation]
6. **No-clobber only for manifests.** Existing `publish_new` accepts documents, not binaries; imported bytes need the same guarantees. Test collision, interrupted download, path symlink, editor conflict and same-path restoration. A successful checked manifest rename is not an artifact transaction. [VERIFIED: manifest.rs:711–738; D-11–D-13]
7. **Same-origin crawl drifts into another subject.** `/mod/page/view.php?id=...` alone does not encode course membership. Verify module membership through selected-course links/context; foreign/unknown-course links stay links. [VERIFIED: D-07; recommendation]
8. **Library/documentation drift.** The converter's main-branch custom-handler example uses a different element-reference signature than fetched 0.5.5 rustdoc. Use pinned-version docs and compile examples before adding custom handlers; pure vs faithful modes have different attribute-preservation behavior. [VERIFIED: fetched htmd main README and 0.5.5 builder docs] [CITED: htmd TranslationMode docs]

## Code Examples

These are small API patterns adapted from the cited official documentation; they were not compiled as new code in this research. Package installation still requires the audit gate. They are not a Moodle bridge or a complete security filter. [CITED: source URLs below]

### Frontpage extraction: scoped selectors, not whole-page anchors

```rust
// Source: https://docs.rs/scraper/0.27.0/scraper/
// Selectors verified against examples/index.php.html.
let document = scraper::Html::parse_document(html);
let terms = scraper::Selector::parse(
    "#customfrontpage div.collapse[id^='collapse-']"
).map_err(|_| "invalid built-in term selector")?;
let courses = scraper::Selector::parse(".course-card .course-title a[href]")
    .map_err(|_| "invalid built-in course selector")?;
for term in document.select(&terms) {
    for course in term.select(&courses) {
        let href = course.value().attr("href").ok_or("missing course URL")?;
        let title = course.text().collect::<String>();
        // Parse URL and confirm code; never print whole HTML/auth fields.
        // normalized.push(...);
    }
}
```

### Fragment conversion

```rust
// Source: https://docs.rs/htmd/0.5.5/htmd/options/struct.Options.html
// Source: https://docs.rs/htmd/0.5.5/htmd/struct.HtmlToMarkdownBuilder.html
let converter = htmd::HtmlToMarkdown::builder()
    .options(htmd::options::Options {
        translation_mode: htmd::options::TranslationMode::Pure,
        ..Default::default()
    })
    .skip_tags(vec!["script", "style", "form", "input", "button", "iframe"])
    .build();
let markdown = converter.convert(useful_fragment)
    .map_err(|_| "course fragment conversion failed")?;
// Before this: reject login HTML, scope useful content, normalize allowed links.
// After this: compose sections and local links without Markdown progress state.
```

### VUT grant request shape (not Moodle authentication)

```rust
// Sources: official VUT example; reqwest 0.13.4 forms documentation.
// token_endpoint already validated against expected discovery issuer/origin.
let response = vut_client.post(token_endpoint)
    .form(&[
        ("grant_type", "client_credentials"),
        ("client_id", client_id.as_str()),
        ("client_secret", client_secret.as_str()), // local client_token maps here
    ])
    .send().await.map_err(|_| "vut_token: transport failure")?;
if !response.status().is_success() {
    return Err("vut_token: authorization failed");
}
// Read bounded response bytes; deserialize required access_token/token_type/
// expires_in in memory. Never print body/token, persist cache, or infer Moodle access.
```

### Stream binaries into a private staging file

```rust
// Source: https://docs.rs/reqwest/0.13.4/reqwest/struct.Response.html#method.chunk
// Source: https://docs.rs/sha2/0.11.0/sha2/
use sha2::{Digest, Sha256};
use std::io::Write;
let mut digest = Sha256::new();
while let Some(chunk) = response.chunk().await
    .map_err(|_| "download: body interrupted")? {
    // Enforce cumulative budget and validate initial content/login signatures.
    staging_file.write_all(&chunk).map_err(|_| "download: disk write failed")?;
    digest.update(&chunk);
}
staging_file.sync_all().map_err(|_| "download: sync failed")?;
let fingerprint = digest.finalize();
// Only now publish no-clobber and attach/update manifest artifact references.
```

## State of the Art

| Older/current sketch | Use for Phase 3 | Impact / provenance |
|---|---|---|
| JSON-like `db_session_id/db_session_token` request, unconditional Ok | Discovered VUT endpoint + form grant + checked/redacted response | Official example and current sketch differ. [VERIFIED: auth.rs; VUT example] |
| Implicit reqwest features | Explicit `form/json` and optional session cookies | 0.13.4 documents these feature gates; Cargo.toml currently declares none. [CITED: reqwest docs] [VERIFIED: Cargo.toml] |
| Full-document converter | Scoped DOM fragments → pure readable Markdown | Keeps login/navigation/account chrome out; verified input contains such chrome. [VERIFIED: examples] [CITED: htmd docs] |
| Filename or section/title matching | Source-key work upsert + separate immutable artifacts | Required by DATA-02 and D-10–D-13. [VERIFIED: requirements/context] |
| Legacy ASVS chapter numbering | Versioned ASVS 5.0 categories below | v5.0.0 is current stable on OWASP; old V2/V3/V4/V5/V6 labels must not be called current. [CITED: OWASP ASVS project and v5.0.0 source] |

No current-site Moodle version, private bridge, or site-enabled web-service list was verified. Moodle 5.2 documentation is used for standard boundary behavior, not a claim about the VUT site's exact deployment. [VERIFIED: research scope/evidence ledger]

## Environment Availability

| Dependency | Required by | Available | Version/evidence | Fallback |
|---|---|---|---|---|
| Rust + Cargo | CLI/build/tests | Yes | 1.96.0, locked existing tests ran | — |
| crates.io access | Library verification/install later | Yes | cargo search/API responses | Human source/version review still required |
| Context7 CLI/MCP | Library lookup | No | no MCP tools exposed; ctx7 command absent | Official rustdoc/README fetched |
| pip/pip3/slopcheck | Legitimacy gate | No | best-effort installation unavailable | Human verification before installs |
| Public VUT discovery | Grant metadata | Yes | discovery JSON fetched | — |
| API course docs/schema/permission | Live resolver | Not available publicly | login barrier/403 | Student/admin authoritative documentation |
| OAuth-originated Moodle-capable authorization | LIVE-04 | **Unverified / blocking** | No authenticated requests authorized in research | No Phase 3 interactive fallback |
| Genuine saved IFJ course HTML | MOOD-01 | **Missing / blocking** | Existing capture is expired-login HTML | Separate new capture from student |

All environment observations above are from this session's commands/public fetches and fixture reads. Secret-source contents and actual credential availability were deliberately not inspected. [VERIFIED: tool outputs; user research restriction]

## Validation Architecture

### Test framework and baseline

| Property | Value |
|---|---|
| Framework | Rust built-in test harness; cargo/rustc 1.96.0. [VERIFIED: version commands] |
| Config | Cargo.toml; tests/local_cli.rs and tests/manifest_roundtrip.rs. [VERIFIED: file reads] |
| Existing quick regression | `cargo test --locked --test manifest_roundtrip --test local_cli` |
| New quick import suite | `cargo test --locked --test moodle_import` (proposed Wave 0 file) |
| New HTTP suite | `cargo test --locked --test moodle_http` (proposed Wave 0 file) |
| Full suite | `cargo test --locked` |

Observed baseline: 44 local CLI and 10 manifest tests passed; suite bodies finished in 0.15s and 0.01s after compilation. Import-specific suites do not exist yet. Proposed quick test budgets are under 30 seconds after build; do not promise cold-build times. Existing sketch warnings are baseline, not an invitation to `cargo fix` user files. [VERIFIED: baseline command output; glob tests; git diff]

### Phase requirements → test map

Commands below target **proposed tests**, except the existing regression suite. Each test must assert CLI exit/status, output and resulting TOML/files, not only internal mock calls. [VERIFIED: existing process test pattern; testing skill; requirements/context]

| Req / decisions | Behavior to validate | Type | Concrete command | Exists? |
|---|---|---|---|---|
| MOOD-01; D-05/D-06 | Valid course fixture produces section dirs, course Markdown, one separate assignment brief without duplicate progress | Process + filesystem | `cargo test --locked --test moodle_import should_import_course_sections_and_single_assignment_work -- --exact` | No, Wave 0; genuine fixture needed |
| MOOD-01 | Supplied IFJ login capture fails visibly and creates no subject/artifacts | Process negative | `cargo test --locked --test moodle_import should_reject_expired_login_capture_without_writes -- --exact` | No, Wave 0 |
| D-01/D-02 | Frontpage terms/course links parsed once, one selected course, confirmed/missing code, destination active semester differs from source term | Process + pure parse | `cargo test --locked --test moodle_import should_select_one_course_into_active_semester -- --exact` | No, Wave 0 |
| DATA-02; D-10 | Label/section move keeps ID/rating/done/subtasks/notes/relative path and yields one work row after fresh process | Process roundtrip | `cargo test --locked --test moodle_import should_upsert_source_across_label_and_section_moves -- --exact` | No, Wave 0 |
| D-11/D-12/D-13 | Manual collision preserved; identical no-op; changed Markdown and binary numbered; missing artifact restored same path | Process persistence | `cargo test --locked --test moodle_import should_version_and_restore_without_clobber -- --exact` | No, Wave 0 |
| MOOD-02; D-08/D-09 | Mixed PDF/image/archive/media/direct external downloads; one 403/interruption leaves source/failure, other bytes saved | HTTP fixture + process | `cargo test --locked --test moodle_http should_keep_failed_downloads_and_continue -- --exact` | No, Wave 0 |
| D-07 | Depth 0/1/2, cycle, other-course page, forum/quiz, external HTML; files still fetched on allowed pages | HTTP fixture | `cargo test --locked --test moodle_http should_enforce_depth_and_selected_course_boundary -- --exact` | No, Wave 0 |
| LIVE-04; D-03/D-04 | Discovery grant form; expired/malformed token; API URL-only response cannot pass session/page/file gates | HTTP fixture + process | `cargo test --locked --test moodle_http should_block_when_oauth_only_resolves_a_moodle_link -- --exact` | No, Wave 0 |
| LIVE-04; D-09 | Protected page succeeds but all protected files fail: non-success blocked result | HTTP fixture + process | `cargo test --locked --test moodle_http should_block_without_a_protected_file -- --exact` | No, Wave 0 |
| D-03/D-08/D-11 | Credential sentinel absent in output/on disk; external redirect receives no auth/cookie; paths/symlinks/loop/unsafe DNS refused | Security HTTP + filesystem | `cargo test --locked --test moodle_http should_not_leak_secrets_or_escape_boundaries -- --exact` | No, Wave 0 |
| DATA-02; D-10–D-13 | Manifest editor conflict/disk failure/interrupted body leaves prior work intact and no partial final file | Integration fault injection | `cargo test --locked --test moodle_import should_preserve_work_on_publication_failure -- --exact` | No, Wave 0 |
| Prior local contracts | Existing CLI/progress/hand-edit semantics survive | Regression | `cargo test --locked --test local_cli --test manifest_roundtrip` | Yes |
| LIVE-04 | Real OAuth-originated import of one protected course and file | **Real acceptance checkpoint** | Not replaced by cargo fixture tests; procedure below | Not run; blocking |

### HTTP/process fixture design

- Use existing `Command`/temporary-workspace harness style. Launch a finite `std::net::TcpListener` fixture on an ephemeral loopback port in tests, with known response routes and strict read/termination deadlines. Exercise the real importer client, not mocks of source normalization or persistence. Test-only loopback configuration must not disable production origin/TLS/private-address rules generally. [VERIFIED: tests/local_cli.rs:10–59; recommendation]
- Supply fake credentials from a fixture-local secret source, clear inherited credential/proxy environment in the child, and set its working directory to the temp workspace. Never let tests auto-discover/read the real repository `.env` or contact VUT/Moodle. Use an explicit injectable HTTP configuration at the importer boundary, not a production `_reset` helper. [VERIFIED: user restrictions; D-03; testing skill; recommendation]
- Fixture scenarios: discovery returns expected issuer/token endpoint; form grant requires URL-encoded keys and returns synthetic token; VUT course/link response is **labelled synthetic until real schema is known**; Moodle list/course/file routes distinguish fake session authorization; public file host is a second listener/origin that records credential leakage. Include login HTTP-200, 302-to-login, permission HTML, misleading MIME, extensionless files, missing Content-Length, interrupted/oversized bodies, redirect cycles, timeout and filename collisions. [VERIFIED: evidence ledger; documented reqwest interfaces; D-03/D-07–D-13; recommendation]
- Preserve supplied captures as user work. For committed test fixtures, extract only relevant course-list/course fragments and remove all session/login values, names/profile chrome and request configuration. Synthetic section/activity fragments verify logic but must not be called successful import of the supplied IFJ course. [VERIFIED: observed captures; user preservation/privacy constraints]

### Explicit real live-course + protected-file acceptance gate

Run only with student permission after F0; fixture suites cannot prove this gate. A proposed scriptable command surface is `import-moodle-live --course <listed-id> --depth 1 --credentials-file <local-path>` plus existing root/semester flags; spelling remains planner discretion and does not exist today. The command must select from the authenticated D-01 list; one-shot missing code requires explicit flag rather than blocking an unattended process. [VERIFIED: D-01–D-04; existing CLI one-shot/shell split; recommendation]

Required evidence:

1. Start with no imported browser/session cookies or password fallback. Load only locally supplied VUT client credentials; discovery/form grant succeeds. Record redacted stage outcomes, never token bodies. [VERIFIED: D-03/D-04]
2. Establish and document the actual supported transition to Moodle-capable authorization. Fetch authenticated customfrontpage, select term then **exactly one** live course and import it into the chosen active semester. Obtain its actual protected body, not login/error/guest/public content. [VERIFIED: D-01/D-02/D-04]
3. Download at least one **protected Moodle** attachment referenced by that course. Prove protection with an unauthenticated control request that cannot retrieve the same content, then verify authenticated bytes, expected file type and nonempty local persisted artifact. A public external PDF, HTTP 200 login page, or course URL is insufficient. If any route yields content publicly, it does not serve as the protected-file proof. [VERIFIED: D-09; LIVE-04; recommendation for proof method]
4. Verify subject TOML sources/relative paths, section folders, generated course/brief links and absence of secrets. Rate/complete one imported work, rerun and restart; unchanged source must keep one work item and user state. Confirm failures remain visible and no other course was imported. [VERIFIED: DATA-02; D-06/D-09/D-10/D-12]
5. Record only sanitized route type/stage/status, selected course identity, local relative path, byte count/hash and acceptance outcome. **If selected course or protected-file access fails, LIVE-04 and Phase 3 stay blocked even if offline import is excellent.** [VERIFIED: D-03/D-04/D-09; ROADMAP Phase 3]

### Sampling rate

- Per task: relevant proposed quick suite + existing local/roundtrip regression suite. Per wave: `cargo test --locked`. Phase gate: full suite green **and** F0 resolved **and** real acceptance above passed. These are proposed validation rules; current execution has only the baseline evidence. [VERIFIED: nyquist_validation=true; requirement gate; recommendation]

### Wave 0 gaps

- [ ] Genuine saved course capture and minimal sanitized course/assignment/resource fixture; current IFJ input retained as negative fixture. [VERIFIED: observed input]
- [ ] `tests/moodle_import.rs`: real CLI/persistence scenarios above. [VERIFIED: tests glob; recommendation]
- [ ] `tests/moodle_http.rs` and finite loopback fixture helper: all stage/error/security scenarios above. [VERIFIED: tests glob; recommendation]
- [ ] Confirm source-key/artifact TOML invariants and add artifact/version path validation and discovery-display tests. [VERIFIED: manifest/discovery current code; recommendation]
- [ ] Human package checks; no framework install is necessary. Auth-schema fixture cannot be promoted from synthetic until F0 evidence exists. [VERIFIED: audit limitation; evidence ledger]

## Security Domain

Security enforcement and ASVS level 1 are enabled in planning config. This is a **local client**, not an OAuth authorization server or web UI; applicable controls must be allocated accordingly. OWASP now publishes ASVS 5.0.0, so this section uses current versioned categories rather than the old template's V2 Authentication/V3 Sessions/V4 Access/V5 Validation/V6 Crypto labels. This is a planning control map, **not an ASVS compliance certification**. [VERIFIED: .planning/config.json:49–51] [CITED: https://owasp.org/www-project-application-security-verification-standard/; https://api.github.com/repos/OWASP/ASVS/contents/5.0/en?ref=v5.0.0]

| ASVS 5.0 category | Applicability | Required phase control |
|---|---|---|
| V1 Encoding/Sanitization; V2 Validation/Business Logic | Yes, untrusted HTML/URLs/names/manifest | Validate before mutation; do not retain arbitrary HTML or unsafe URI schemes; escape Markdown links/terminal control characters. |
| V5 File Handling | Yes, remote/generated files | Safe relative paths/no symlinks/no clobber; bounded body handling; no automatic execution/unpacking. V5.2.1/V5.3.2 support size/path controls. |
| V6 Authentication; V7 Session Management | Client-side subset | Distinguish authentication from successful fetch; sessions in memory; no cookie persistence/imported-browser fallback. Server-side password/session issuance controls belong to VUT/Moodle. |
| V8 Authorization | Service plus client policy | Moodle enforces context/file access; client keeps selected-course scope and reports authorization failures. |
| V10 OAuth/OIDC | Yes, OAuth client subset | Validate expected discovery issuer/token origin, protect local secret source, send tokens only to proven intended service. Audience checks are service responsibility; no local token minting. |
| V11 Cryptography; V12 Secure Communication | Yes, TLS and fingerprints | Default certificate/hostname validation; established hash library; no custom crypto or disabled TLS to bypass auth barriers. |
| V13 Configuration; V14 Data Protection; V16 Logging/Error Handling | Yes | Explicit secret file, no secret-bearing generated content/URLs/debug output; safe finite defaults and redacted stage diagnostics. |
| V3 Web Frontend, V17 WebRTC | No current interface | No browser UI/server/frontend/WebRTC is introduced. |

Category names were checked against official v5.0.0 sources; client applicability/control allocation is recommended from this phase's observed stack and locked constraints. V10.1.1/V10.3.1 are level-2 guidance useful for the D-03 confidentiality boundary, not mislabeled level-1 certification claims. [CITED: ASVS v5.0.0 chapter index; V10 and V5 source URLs] [VERIFIED: AGENTS.md; D-03/D-07/D-08]

### Known threat patterns and concrete mitigations

| Pattern | STRIDE | Mitigation / test |
|---|---|---|
| Token/cookie leak through external direct file or redirects | Information disclosure | Distinct VUT API, Moodle-session and unauthenticated public-file clients; no global auth headers, disable automatic Referer, explicit redirect checks and credential-sentinel fixture. |
| Untrusted URL reaches local/private service | Information disclosure / tampering | Allow only HTTP(S) download candidates with no userinfo; reject loopback/private/link-local/metadata targets on every redirect and resolved connection, except explicit test-only fixture transport. Confirm DNS binding/resolver implementation before claiming rebinding protection. |
| Path traversal/server filename/symlink overwrite | Tampering | Generate safe components, reject absolute/parent paths and symlinks, no-clobber complete publication; traversal/collision fixtures. |
| HTTP-200 login disguised as PDF | Spoofing | Response-purpose/login checks and type/magic validation when deciding protected acceptance; keep failure source rather than publish false material. |
| Huge bodies/cycles/disk exhaustion | Denial of service | Streaming, finite budgets/deadlines, cycle deduplication, visible truncation/failed states; no archive expansion. |
| Dirty editor state overwritten | Tampering | Preserve user-owned keys; compare manifest snapshot before replace; immutable artifacts and exact-path no-clobber restore. |

These are proposed phase controls grounded in D-03/D-07–D-13, existing filesystem safety and ASVS file/OAuth guidance. DNS-rebinding-safe transport and exact download budgets require implementation/validation (A3/A4), not a claim that the current client already prevents those attacks. [VERIFIED: phase constraints; workspace.rs; manifest.rs] [CITED: ASVS V5/V10; reqwest ClientBuilder docs]

**Direct-file policy:** public HTTP/HTTPS files on other hosts are allowed by D-08, using an unauthenticated client. Auth requests require HTTPS and exact verified origins. Refuse an authenticated redirect to an unproven origin; if an external file requires independent login, preserve a visible failure, do not send VUT/Moodle credentials. Validate each redirect as a new target; do not forward arbitrary signed/auth query values into persisted links. A stricter HTTPS-only public-file policy would need confirmation because it can narrow the locked reachability requirement. [VERIFIED: D-03/D-08/D-09; recommendation]

## Assumptions Log

| # | Assumed claim / proposed choice needing confirmation | Section | Risk if wrong |
|---|---|---|---|
| A1 | Installation approval for all listed crates/features; slopcheck could not run despite official docs/registry checks | Stack / audit | Supply-chain, license or unexpected transitive/build-script risk; human-verify each installation. |
| A2 | Section-number fallback can serve as stable section identity if no actual identifier is exposed | Source identity | Reordering/insertions remap sections; confirm genuine fixture and prefer actual ID. [ASSUMED] |
| A3 | Suggested finite page/HTML/time/redirect budgets suit the real selected course | Crawl / security | Excessive load or omitted material; confirm defaults and visible override/incomplete behavior. [ASSUMED] |
| A4 | Available reqwest resolver/connection policy can bind validated public addresses across redirects without introducing a larger transport stack | Security | DNS rebinding or accidental blocking; prove with HTTP/transport tests before claiming coverage. [ASSUMED] |

**Not assumptions to lock:** a VUT-token→Moodle-session exchange, student scope name, course-API response schema, stable Moodle binary ID or Moodle plugin contract. These remain **unknown blocking evidence**, not invented decisions awaiting routine confirmation. [VERIFIED: feasibility evidence ledger]

## Open Questions / Planning Blockers

**Planning reconciliation (2026-10-04):** The resolutions below supersede the
historical October 1 OAuth-only/IFJ-positive-input assumptions above. `RESOLVED`
means a planning disposition is established, not that pending live acceptance has
passed. Current decisions are D-14–D-19, the approved browser design, live contracts
and live validation supplement. Actual browser/protected access remains unverified.

1. **RESOLVED — OAuth-originated Moodle path:** The authenticated probe confirms the VUT token works for VUT APIs but Moodle list/course/file redirects to SSO. The user explicitly approved browser Moodle/VUT SSO (D-17–D-19), superseding the original OAuth-only restriction. Plans 03-05/06 build bounded HTTP and the owned CDP session; 03-07 is the blocking actual course/protected-file proof before dependent plans. 03-13 remains the final actual import/reimport/selection gate. No exchange, browser handoff success or LIVE-04 completion is invented. See `03-LIVE-ACCESS-PROBE.md` and `03-BROWSER-SSO-DESIGN.md`.
2. **RESOLVED — Genuine saved course input:** The genuine IAL course/activity captures replaced the missing IFJ positive input under D-16. Plans 03-01–04 are implemented, 83 automated tests and copied IAL acceptance passed; the old IFJ login page stays a negative input and was preserved. See their SUMMARY files and saved validation execution evidence.
3. **RESOLVED — VUT course API host/schema dependency:** The probe verifies the obligations endpoint on `api.vut.cz`, but its 15 obligation definitions do not supply enrolled-course instances or `aktualni_predmet_id`. No guessed ID was requested. Browser-authenticated selection uses the observed Moodle custom frontpage in 03-12; the VUT link API is not an unresolved prerequisite of the approved route. Private VUT scopes/link contracts remain outside this implementation, not silently verified.
4. **RESOLVED — Source identity and membership policy:** Genuine IAL fields expose actual section `data-id` and owning module IDs. Existing saved contracts/source upserts are implemented. Live 03-08/10 bind requested source URL, numeric module/section ID, selected course body context and accepted page type. File identity preserves owning source and canonical full URL with only endpoint-specific transport normalization; live provenance/verified aliases are explicit. Arbitrary binary rename identity is not promised from equal filenames/bytes. Functional queries remain identity data; conflicts refuse before publication.
5. **RESOLVED — Dependencies and budgets:** The user approved scraper/htmd for the executed saved slice, then tungstenite 0.30.0/serde_json 1.0.151 and needed existing reqwest-cookie/tokio features with the browser design. Live contracts replace speculative per-package approval gates with normal pinned-resolution review. Budgets are explicit: 10 MiB HTML, 100 accepted pages, depth 1 default, five redirect hops, 512 MiB default configurable live-file limit, bounded deadlines and serial staging/publication. 03-05 tests DNS-pinned public transport; it is a testable implementation task, not a claim that current code already supports it. 03-09 defines observed-size bounded saved reads without adding a fixed offline cap. Real 03-07/13 gates remain pending.

### Recommended planning dependency order

Current order: executed saved slice 03-01–04 → HTTP/session primitives 03-05/06 →
blocking actual browser/protected-file proof 03-07 → shared normalization 03-08 →
source-proven publication and selected-course collection 03-09/10 → explicit live
CLI 03-11 → authenticated term/one-course selector 03-12 → mandatory real temporary
import/reimport/selection acceptance 03-13. Offline or fixture success cannot pass
LIVE-04. Full missing-source reconciliation and bulk-semester import remain later
phases; interactive SSO has explicitly moved into Phase 3.

## Sources

### Primary — HIGH confidence

- `.planning/phases/03-moodle-import-and-oauth-access/03-CONTEXT.md`, PROJECT/REQUIREMENTS/ROADMAP/STATE, prior phase contexts, AGENTS.md — requirements and preservation/privacy boundaries. [VERIFIED: file reads]
- `src/cli.rs`, `src/storage/{manifest,workspace,discovery}.rs`, `src/logic/vutis/{auth,moodle}.rs`, Cargo.toml, process/roundtrip tests; git status/diff — observed behavior and user-work boundary. [VERIFIED: reads/commands]
- `examples/index.php.html` — frontpage term/course selectors; supplied IFJ HTML — expired-login negative input. [VERIFIED: scoped reads/grep]
- https://gitoip.fit.vutbr.cz/FIT-OIP/VUT-API-examples/raw/branch/main/example-requests.py — official grant shape and old/new VUT hosts. [CITED]
- https://id.vut.cz/auth/.well-known/openid-configuration — current public issuer/token endpoint/grants, fetched 2026-10-01. [VERIFIED: public fetch]
- https://moodledev.io/docs/5.2/apis/subsystems/external/files ; https://moodledev.io/docs/5.2/apis/subsystems/files ; https://moodledev.io/docs/5.2/apis/subsystems/external/security — file URL/session/token/context boundaries; pages display update 2026-05-21. [CITED]
- https://docs.rs/scraper/0.27.0/scraper/ ; https://docs.rs/htmd/0.5.5/htmd/struct.HtmlToMarkdownBuilder.html ; https://docs.rs/htmd/0.5.5/htmd/options/struct.Options.html ; https://docs.rs/htmd/0.5.5/htmd/options/enum.TranslationMode.html — parser/converter APIs. [CITED]
- https://github.com/letmutex/htmd ; https://docs.rs/html2md/0.2.17/html2md/ — converter comparison, tables, licenses and pinned-vs-main signature caveat. [CITED]
- https://docs.rs/reqwest/0.13.4/reqwest/ ; https://docs.rs/reqwest/0.13.4/reqwest/struct.Response.html ; https://docs.rs/reqwest/0.13.2/reqwest/struct.ClientBuilder.html ; https://docs.rs/tokio/1.53.1/tokio/runtime/struct.Builder.html — HTTP features/streaming/runtime. The 0.13.2 builder lookup was cross-checked against resolved 0.13.4 crate documentation; compile against lockfile. [CITED]
- https://serde.rs/derive.html ; https://docs.rs/sha2/0.11.0/sha2/ ; https://docs.rs/dotenvy/0.15.7/dotenvy/fn.from_path_iter.html ; https://doc.rust-lang.org/std/fs/struct.OpenOptions.html#method.create_new — typed JSON/hash/secret source/no-clobber APIs. [CITED]
- https://crates.io/api/v1/crates/{scraper,htmd,serde,serde_json,sha2,dotenvy,reqwest,tokio,toml_edit} — exact-version registry dates and package metadata, each queried separately; not slopcheck approval. [VERIFIED: public registry queries]
- https://owasp.org/www-project-application-security-verification-standard/ ; https://api.github.com/repos/OWASP/ASVS/contents/5.0/en?ref=v5.0.0 ; https://raw.githubusercontent.com/OWASP/ASVS/v5.0.0/5.0/en/0x19-V10-OAuth-and-OIDC.md ; https://raw.githubusercontent.com/OWASP/ASVS/v5.0.0/5.0/en/0x14-V5-File-Handling.md — current categories and client/file controls. [CITED]

### Secondary — MEDIUM confidence / explicitly limited evidence

- Public requests to `api.vut.cz` and `www.vut.cz` course-path leads returned 401/404; API documentation/login barriers and public Moodle login response were observed. These are unauthenticated behavior only, not authenticated route or bridge verification. [VERIFIED: WebFetch results]
- https://www.fit.vut.cz/study/course/ISS/public/ — reviewed per AGENTS.md parser-selection guidance: relative file/page links, media, lists, malformed-decoding display. No external-page crawler was researched for implementation in Phase 3. [VERIFIED: public fetch]
- https://github.com/letmutex/htmd/pull/54 — maintainer-reviewed pure/faithful tradeoffs and code-language-class edge cases; supports converter caveats, not a performance guarantee. [CITED]
- `.planning/research/SUMMARY.md` — prior authenticated OAuth sample success, treated as recorded evidence only; not repeated in this session. [VERIFIED: file read]

### Tertiary — LOW confidence

- A1–A4 only. No web-search-only authentication claims are promoted into a bridge implementation. [ASSUMED]

## Metadata

**Confidence breakdown:**
- Standard stack: MEDIUM — official APIs and registry versions checked, but slopcheck unavailable and dates differ across sources. [VERIFIED: audit/docs queries]
- Offline architecture/preservation: HIGH for contracts and existing primitives, MEDIUM for proposed additive schema until tests exist. [VERIFIED: current code/context]
- HTML course selectors: LOW pending genuine saved course capture; frontpage/login selectors HIGH from observed input. [VERIFIED: examples]
- OAuth → Moodle feasibility: LOW; **blocked on bridge proof**, not declared impossible. [VERIFIED: evidence ledger]
- Pitfalls/validation: HIGH for observed login/input/storage failures; proposed import tests and real live gate remain unexecuted. [VERIFIED: current tests/context]

**Research date:** 2026-10-01. **Revalidate:** before authenticated implementation or installs; public auth/registry observations within 7 days, stable local contracts within 30 days (planning estimates, not guarantees). [ASSUMED]

**User work protection:** initial status showed modifications to `.gitignore`, Cargo.toml, src/app.rs, src/logic/vutis/auth.rs, src/models.rs and src/pages/{config,folder_selection,mod}.rs, plus untracked `.fpt.toml`, `2222-2223/`, `examples/`. These were not edited, staged or committed. This deliverable is the only repository file intentionally written. No `.env` read or authenticated requests were performed. [VERIFIED: initial git status/diff; research tool actions]
