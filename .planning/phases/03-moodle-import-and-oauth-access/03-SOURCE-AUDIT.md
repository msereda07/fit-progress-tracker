# Phase 3 saved-HTML slice — source coverage and dependency audit

Authority: User explicitly approved `03-SAVED-HTML-DESIGN.md` and requested saved-HTML implementation plans only. This is **not a full Phase 3 plan set**. ROADMAP, STATE and requirement checkboxes are unchanged.

## Plans and task dependency graph

| Plan | Wave | Tasks | Needs | Creates | Checkpoint |
|---|---:|---:|---|---|---|
| 03-01 | 1 | 3 | Approved design, actual IAL captures, existing Rust/storage APIs | Shared contracts, approved parser dependencies, sanitized fixtures, read-only saved adapter | None; explicit scraper/htmd approval already supplied |
| 03-02 | 2 | 2 | 03-01 records | Additive metadata/upserts, path allocation and non-clobber publication, validation/discovery tracking | None |
| 03-03 | 2 | 2 | 03-01 records/fixtures | Markdown rendering, encoded relative links, contextual read-only file matching | None |
| 03-04 | 3 | 2 | 03-02 writer and 03-03 renderer/matcher | Actual explicit-destination CLI import and process/copied-example acceptance | End-of-slice visual check after automation, not blocking package/auth probe |

Task-level dependencies: 01.1 → 01.2 → 01.3; 01 → {02.1 → 02.2, 03.1 → 03.2}; {02,03} → 04.1 → 04.2. All nine tasks autonomous; scraper/htmd are already approved. Ordinary pinned-dependency/lockfile inspection reports actual observed failures, not speculative per-package permission gates. No plans stage/commit.

03-02 exclusively owns `src/storage/{mod,import,manifest,discovery}.rs` and `tests/moodle_storage.rs`. 03-03 exclusively owns `src/import/{mod,markdown}.rs` and `tests/moodle_markdown.rs` in wave 2. No same-wave files overlap. `src/import/mod.rs` also appears in 03-01 and 03-04, both ordered by explicit dependencies. Existing workspace.rs is read-only throughout; normal CLI CODE-title discovery is not broadened.

Context estimates: 03-01 ~45–50% (contracts/config, one DOM adapter, compact sanitized fixture extraction); 03-02 ~45–50% (metadata + byte-publication state machine); 03-03 ~40–45% (renderer + matching); 03-04 ~45–50% (existing tested subsystems orchestration + process acceptance). Each task has its own meaningful automated test cycle. No product implementation or dependency resolution was run during planning.

03-01's 11-file count exceeds the usual target because five files are compact sanitized educational HTML fixtures, two are dependency manifests, and the remaining four are one shared-record/export boundary, one DOM adapter and its integration suite. Fixtures are selector-focused excerpts, not full personal captures or independent subsystems; marker negatives are in-memory variants, not additional fixture files. Retain three tasks and current waves rather than split this cohesive parser work. Cycle policy is a bounded std-only traversal in existing renderer/orchestrator files, not a new graph/publication subsystem.

## Multi-source coverage audit

`COVERED` means within this authorized offline slice. `PENDING — OUTSIDE SLICE` is an explicit user-authorized exclusion from this plan set, not a claim of deferred/finished full-phase work. No required saved-slice item is missing.

| Source | ID / area | Requirement or constraint | Plans/tasks | Status / notes |
|---|---|---|---|---|
| GOAL | ROADMAP Phase 3 | Student studies saved Moodle pages/files locally | 01–04 | COVERED saved half; actual CLI, notes, PDFs and stable work |
| GOAL | ROADMAP Phase 3 | One authenticated live course and protected attachments | None | PENDING — OUTSIDE SLICE; explicit user scope; full Phase 3 remains blocked |
| GOAL | Success criterion 1 | Original checked-in IFJ named capture yields import | 01.2,04.1 | Superseded input by D-16: genuine IAL positive, IFJ login negative; do not falsely pass historical criterion |
| REQ | DATA-02 | Stable sources/URLs and relative paths across title/section changes | 01.2,02.1,03.2,04.2 | COVERED; arbitrary unknown binary-rename identity not invented |
| REQ | MOOD-01 | Saved course/activities converted with mirrored section folders | 01.2–3,03.1,04.1–2 | COVERED using genuine IAL and sanitized fixtures |
| REQ | MOOD-02 local reuse | Existing referenced files copied/reused with failures visible | 02.2,03.2,04.1–2 | COVERED local-only portion; three referenced lecture PDFs, no artifact duplicate work; unreferenced self-study PDF preserved, not discovered/imported |
| REQ | MOOD-02 network | Download reachable course files/attachments | None | PENDING — OUTSIDE SLICE; no network downloader in these plans; MOOD-02 not marked complete |
| REQ | LIVE-04 | OAuth-originated protected course/page/file retrieval | None | PENDING — OUTSIDE SLICE; authorization bridge still unverified, no auth probes or secret reads |
| RESEARCH | Responsibility map | Local CLI/parser/storage tiers; shared records | 01.1,02,03,04.1 | COVERED; no auth/server/TUI refactoring |
| RESEARCH | Parser/converter | DOM parser + maintained Markdown converter, no regex HTML | 01.1–3,03.1 | COVERED scraper/htmd only, exact approved versions |
| RESEARCH | Package audit A1 | Review pinned package identity and lockfile transitives | 01.1 | COVERED; explicit approval for scraper/htmd supersedes old assumed approval; ordinary inspection reports actual failures, no speculative permission gates or extra installs |
| RESEARCH | Normalized identity A2 | Actual section/module context, URL-scoped files | 01.2–3,03.2,02.1 | COVERED with observed data-id section IDs, no ordinal fallback needed |
| RESEARCH | One work/many artifacts | Keep artifacts outside progress and untracked registration | 02.1,04.1–2 | COVERED; PDF work, folder notes/labels/forums artifact-only, one instructional brief work |
| RESEARCH | Identity/moves/user edits | Global source upsert, title suffixes only for new work, keep state/decor | 02.1,04.2 | COVERED; sibling-title conflicts fail safely |
| RESEARCH | Versions/no-clobber | Immutable publication, no-op/restore, checked commit, recoverable orphans | 02.2,04.2 | COVERED; exact baseline bytes via std, not proposed extra sha2 dependency |
| RESEARCH | Rendering | Useful text, stable anchors and URLs; no navigation/auth chrome | 01.2–3,03.1 | COVERED; D-14 supersedes old assignment-text non-repetition advice |
| RESEARCH | Safety/bounds | Symlink/path refusal, selected course, finite capture limits, safe diagnostics | 01.2–3,02,03,04 | COVERED offline controls; missing course body marker conservatively rejected even for known modules; contradicted course/unknown module regressions; single-writer limitations documented |
| RESEARCH | Test architecture / Nyquist | Rust std process/filesystem tests, meaningful failure/roundtrip assertions | All nine tasks; 03-VALIDATION.md | COVERED planning contract only; all suites/scaffolds pending execution, not green/compliant; warm feedback target under 60s, cold build unmeasured |
| RESEARCH | Genuine input blocker | Old IFJ is login page; need genuine positive | 01.2–3,04.2 | RESOLVED by D-16/approved IAL, includes actual saved activity context and copied acceptance |
| RESEARCH | OAuth F0/live acceptance | Need supported bridge plus real protected page/file proof | None | PENDING — OUTSIDE SLICE; offline suite cannot substitute |
| RESEARCH | API schemas/A3/A4 | Live API host/scopes, HTTP redirect/DNS/body/time limits | None | PENDING — OUTSIDE SLICE; no guessed API/session implementation |
| CONTEXT | D-01 | Enrolled course/term live list and exactly one choice | None | PENDING — OUTSIDE SLICE |
| CONTEXT | D-02 | Live active-semester destination/course code | 01.2,04.1 only code/source portion | Saved source/code COVERED; live semester selection OUTSIDE SLICE; approved explicit saved destination overrides automatic folder selection |
| CONTEXT | D-03 | Credential privacy | All constraints; 01.2,03.1,04.1–2 | COVERED offline privacy: no .env/read/auth, safe URLs and sanitized fixtures; token grant outside slice |
| CONTEXT | D-04 | Proven OAuth Moodle access or phase block | 04 summary/coverage constraints | Blocking status honored; implementing/probing live route OUTSIDE SLICE |
| CONTEXT | D-05 | Course pages/files/briefs are study work, interactive links only | 01.2,02.1,04.1–2 | COVERED: educational page/brief/file work, no forum/label/container-note contributors |
| CONTEXT | D-06 | Root/section note shape and no second brief progress item | 03.1,04.1 | COVERED as superseded by D-14; inline brief repetition explicitly allowed |
| CONTEXT | D-07 | Selected-course bounded traversal, no other courses/external crawl | 01.3 | COVERED local capture scan; user-configurable network recursion is OUTSIDE SLICE |
| CONTEXT | D-08 | Safe local direct course materials | 02.2,03.2,04.1 | COVERED available local file reuse/copy; full network reachability OUTSIDE SLICE |
| CONTEXT | D-09 | Source/failure retained; protected-file gate | 02.1–2,03.2,04.1–2 | COVERED offline failures; protected-file proof PENDING and full-phase gate retained |
| CONTEXT | D-10 | Stable source work and preserve personal state | 02.1,04.2 | COVERED |
| CONTEXT | D-11 | Manual collision never overwritten | 02.2,04.2 | COVERED, including empty IAL.md |
| CONTEXT | D-12 | Changed upstream numbered copies, identical no-op, same progress item | 02.2,03.1,04.1–2 | COVERED Markdown/binary and link-reference stabilization; all intra-cycle/self edges always online, acyclic links localize; initial/repeat/change/repeat tree equality tests |
| CONTEXT | D-13 | Restore deleted tracked artifact at same path without duplicate work | 02.2,04.2 | COVERED with no-clobber collision handling |
| CONTEXT | D-14 | scraper/htmd, Czech IAL preview, topics, inline brief and activity notes | 01.1–3,03.1,04.2 | COVERED |
| CONTEXT | D-15 | Relative encoded local links only for existing/successful artifacts | 03.1–2,04.1–2 | COVERED with missing/ambiguous/failure online fallback and source metadata |
| CONTEXT | D-16 | IAL positive read-only, old IFJ negative | 01.2–3,04.2 | COVERED sanitized fixture and original-safe temp-copy acceptance |
| CONTEXT | Deferred ideas | Full missing-source/conflict policy, public recursive crawler, bulk/fallback | None | EXCLUDED other phases; none introduced |

## Approved-design coverage beyond original research

| Design item | Owner |
|---|---|
| Exact explicit destination CLI independent of naming/discovery convention | 04.1; normal discovery unchanged, help states limitation |
| UTF-8/space/parenthesis/#/% path encoding and nested note relative links | 03.1,04.2 |
| Main inline brief plus outside-main activity detail and folder subfiles | 01.2–3,03.1 |
| Topic divs -> ordered list; YouTube embed -> link | 03.1 |
| Unique activity-context filename matching, diagnostics, no global intro/content collapse | 03.2,04.2 |
| Original URL metadata, immutable source/render byte baselines, changed-reference convergence | 02.1–2,04.2 |
| Local PDFs meaningful work; no duplicate activity/forum/label artifacts | 02.1,04.1–2 |
| No successful local links before publication or to failed/missing files | 02.2,03.2,04.1–2 |
| Restore/version/name collision paths feed actual rendered links | 02.2,04.2 |
| Comments/unknown keys/manual edits/notes/progress survive | 02.1–2,04.2 |
| Invalid/login and incompatible metadata/code failure before writes | 01.2,04.1–2 |
| Temp-copy original-example acceptance and original-tree byte equality | 04.2 |
| Unreferenced self-study PDF unchanged in same/copied tree, no invented URL/work/artifact | 03.2,04.2 |
| All-import cycle policy including self-edges, acyclic local links and exact repeat convergence | 03.1,04.1–2 |
| Missing body course marker, contradicted course and unknown module rejection | 01.3 |
| Nine-task feedback map and ignored copied-input acceptance | 03-VALIDATION.md; all plans reference it |

## Remaining blockers and limitations

- **No known saved-slice input blocker:** genuine IAL course, section/activity HTML and three referenced lecture PDFs support positive import. The self-study PDF exists but has no observed file URL/activity capture; it is preserved unreferenced user material, not importer discovery or progress work. The ignored acceptance checks it remains intact in the harness-copied tree. Historical research's IFJ-positive-input blocker is superseded, not ignored.
- **Full Phase 3 blocker remains:** OAuth-originated Moodle page and protected-file path is not proven. Further authenticated execution requires explicit authorization and supported contracts. Network MOOD-02 is unplanned by this requested slice.
- **Discovery limitation is intentional:** arbitrary explicit subject destination works for import and authoritative TOML; existing study commands still discover CODE-title folders only. No silent directory-discovery change. Conventional-folder process fixtures prove normal rating/done integration; importing the user's arbitrary directory does not promise it appears in those commands.
- **Binary identity boundary:** verified module identity and persisted alias/path association are stable. Arbitrary renamed binaries without a durable ID or verified alias cannot be guessed by identical filename/content.
- **Tooling limitation:** `gsd-sdk query state.load` cannot find its core library in this environment. STATE was read directly; no installation attempted. Frontmatter and plan-structure validators are available and must be run on all four plans.
- **Planning only:** no Rust implementation tests were run because no production code/dependencies were changed. Test commands/snippets are executable instructions for authorized implementation, not claimed passing results.
- **Validation status:** 03-VALIDATION.md is planned/pending execution with nyquist_compliant=false and wave_0_complete=false. Live/network/OAuth and moodle_http are excluded from this saved-slice validation, not waived for full Phase 3.

No full-phase coverage claim, phase-completion update or unsolicited commit is authorized by these artifacts.
