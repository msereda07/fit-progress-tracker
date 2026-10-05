# Phase 3: Moodle import and OAuth access - Context

**Gathered:** 2026-09-30
**Status:** Ready for planning

<domain>
## Phase Boundary

Import genuine saved Moodle course HTML and exactly one selected live authenticated Moodle course into subject folders. Convert useful pages to Markdown, download attachments and direct course-file links, and keep source identity and study state in `<CODE>.toml`. The saved IAL slice is implemented. The live slice must retrieve a protected course page and at least one protected Moodle file through a verified authenticated session. Following the failed VUT-Bearer access probe, the user explicitly approved browser-based Moodle/VUT SSO in Phase 3 (D-17). Full-semester bulk import remains Phase 6; full missing-source reconciliation remains Phase 4.

</domain>

<decisions>
## Implementation Decisions

### One live course and its destination
- **D-01:** List visible enrolled courses from `https://moodle.vut.cz/local/customfrontpage/index.php`, grouped by the Moodle term; let the student choose a term and then exactly one course. The saved `examples/index.php.html` demonstrates this structure, with links like `/course/view.php?id=302519` and codes like `(IFJ 26/27Z)`.
- **D-02:** For the chosen course, use the course-list link and the code embedded in the title when present; if a code is not recognizable, request/confirm it rather than inventing one. Import into the CLI's currently active semester even if the selected Moodle course is listed under a different term. Keep the Moodle source URL/identity available for future reconciliation.
- **D-03:** The user's locally supplied, Git-ignored `.env` contains `client_id` and `client_token` (the OAuth client secret). The official VUT client-credentials flow uses a form POST with `grant_type=client_credentials`, `client_id`, and `client_secret` to the token endpoint published by `https://id.vut.cz/auth/.well-known/openid-configuration`. A VUT API sample request succeeded with the resulting Bearer token, but this does **not** prove Moodle access. Never log/store credentials or tokens in subject TOML, Markdown, `.fpt.toml`, CLI output, planning artifacts or commits.
- **D-04 (historical, auth restriction superseded by D-17):** The VUT OAuth route was investigated first. The probe verifies VUT API access but not Moodle authorization. The original OAuth-only Phase 3 restriction no longer applies after the user's explicit approval of browser SSO. Actual protected course/file retrieval remains required; a probe or URL alone cannot pass this phase.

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

### Saved IAL import and Obsidian links (2026-10-02)
- **D-14:** Use `scraper` plus `htmd`. Preserve the approved IAL main-course Markdown preview: Czech text, section order, inline descriptions, twelve lecture topics, assignment description and meaningful links. Generate separate notes for saved activity pages and link them locally. This supersedes D-06's consolidation-only layout and restriction on repeating inline assignment text; generated artifacts do not create duplicate progress items.
- **D-15:** Prefer relative standard Markdown links to existing local downloads and successfully generated notes for Obsidian portability. Retain web links for missing/ambiguous targets and external pages. Keep original source URLs in `<CODE>.toml`.
- **D-16:** The supplied IAL subject folder is the real positive saved-course example for this slice. Inspect its saved section/activity pages and existing PDFs without overwriting personal files. The earlier IFJ login capture remains a negative fixture.
- Written saved-HTML design approved on 2026-10-02: `.planning/phases/03-moodle-import-and-oauth-access/03-SAVED-HTML-DESIGN.md`.

### Browser-based Moodle SSO approved (2026-10-04)
- **D-17:** Bring browser/interactive Moodle login forward into Phase 3. The student completes VUT SSO in the browser; the importer reuses the resulting Moodle-authenticated session for selected-course pages and protected attachments. This explicitly supersedes D-04's OAuth-only restriction and the Phase 6 deferral of interactive login.
- **D-18:** The application does not collect or store the student's password. Authentication state belongs outside subject folders, manifests, Markdown, `.fpt.toml`, logs and planning artifacts. A protected course page and protected file must still be verified before declaring LIVE-04 complete.
- **D-19:** Retain the proved saved importer, stable source identities, version/no-clobber behavior and Obsidian local-link rules. Add browser/session and live-fetch adapters feeding the same normalized import pipeline. Semester-wide bulk selection remains Phase 6.
- `03-LIVE-ACCESS-PROBE.md` records the VUT API/Moodle boundary. `03-BROWSER-SSO-DESIGN.md` was approved on 2026-10-04, including the owned Chrome/CDP connector and proposed dependency changes. Native implementation planning is in progress; live access is not yet verified.

### the agent's Discretion
- Select maintained HTML parsing/Markdown conversion tools and stable normalized source IDs after inspecting the saved examples. Determine the safe direct-file URL/redirect policy and crawl-budget limits without changing the agreed reachability and same-course boundaries.
- Determine the exact VUT API host, authorization scope and response shape for user-supplied `/api/predmety/povinnosti/v1` and `/api/predmety/aktualni_predmet/{aktualni_predmet_id}/odkazy/moodle/v1` leads. Do not assume a VUT Bearer token is a Moodle token.
- Choose a non-destructive representation of separate artifact files and a single completable work item in TOML; keep generated Markdown human-readable.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Scope and storage contracts
- `.planning/ROADMAP.md` — Phase 3 goal, requirements and live-access blocking criterion.
- `.planning/REQUIREMENTS.md` — DATA-02, MOOD-01, MOOD-02 and LIVE-04 plus later refresh/bulk boundaries.
- `.planning/PROJECT.md` — local-first preservation/privacy constraints and one-subject TOML authority.
- `.planning/phases/01-local-subjects-and-study-commands/01-CONTEXT.md` — chosen folder names, manual items and TOML edit preservation.
- `.planning/phases/02-weighted-progress-and-subtasks/02-CONTEXT.md` — nested items, rated leaves, progress and `.fpt.toml` app-preference boundary.
- `.planning/research/SUMMARY.md` — VUT OAuth sample result and unverified Moodle scopes/URLs.

### Input fixtures and public integration references
- `examples/index.php.html` — saved Moodle custom front page with grouped terms, course links and FIT codes; user explicitly identified its live counterpart.
- `examples/Kurz_ Formální jazyky a překladače (IFJ 26_27Z) _ E-LEARNING VUT.html` — saved IFJ Moodle course page to import.
- `https://moodle.vut.cz/local/customfrontpage/index.php` — live Moodle course-list URL supplied by the student; requires an authenticated fetch to prove access.
- `https://gitoip.fit.vutbr.cz/FIT-OIP/VUT-API-examples/src/branch/main/example-requests.py` — official client-credentials request shape; it does not establish Moodle SSO.
- `https://id.vut.cz/auth/.well-known/openid-configuration` — VUT OAuth token-endpoint discovery, not a Moodle token grant.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/cli.rs`: one-shot + interactive dispatch, root/semester/subject resolution and source-local command flows; preserve existing manual item and progress behavior.
- `src/storage/manifest.rs`: `toml_edit` document operations, stable manual IDs, format-preserving targeted writes and progress refresh; extend the existing subject TOML rather than introducing a central course database.
- `src/storage/workspace.rs`: workspace root and active semester behavior; keep `.fpt.toml` app-only.
- `reqwest`/`tokio` already declared in `Cargo.toml` for future network work.

### Established Patterns
- Real process and TOML roundtrip tests exist. The subject file is authoritative, old user-created files are not disposable, and checked writes assume a single writer; full missing-source/refresh policy is Phase 4.
- `src/logic/vutis/moodle.rs` and `src/logic/vutis/auth.rs` are unfinished sketches; auth.rs currently contains **uncommitted user edits** and its JSON request does not match the official OAuth client-credentials form flow. Inspect the diff before touching it, preserve user work, and do not log or persist credential values.

### Integration Points
- New saved-HTML and live adapters should share the same normalized subject/section/item writer and connect to the existing CLI and subject manifest, without replacing local ratings/subtasks.
- Protected Moodle files require a proven Moodle-capable session or token; a VUT API token may only resolve a Moodle link. Probe and report this boundary before promising live import.

</code_context>

<specifics>
## Specific Ideas

- From `examples/index.php.html`: `Moje kurzy` groups courses in term collapses and uses `/course/view.php?id=...` anchors with course names such as `Formální jazyky a překladače (IFJ 26/27Z)`.
- Desired disk shape: `<active semester>/IFJ-Formalni-jazyky-a-prekladace/IFJ.toml`, `IFJ.md`, section folders with direct files, and separate assignment brief Markdown linked from `IFJ.md`. The current folder slugger only accepts ASCII, so the planner must choose how to safely transliterate Czech titles rather than copying accented course names into invalid paths.
- Source-link leads for research: `/api/predmety/povinnosti/v1` and `/api/predmety/aktualni_predmet/{aktualni_predmet_id}/odkazy/moodle/v1`; user also provided subject detail/plans/teacher endpoints. These are URL **paths**, not verified API hosts or response contracts.

</specifics>

<deferred>
## Deferred Ideas

- Phase 4: full safe refresh, upstream deletion flags and conflict reporting beyond the minimal stable-identity/numbered-copy behavior required for Phase 3.
- Phase 5: recursive extraction of external public course web pages.
- Phase 6: bulk semester import using the authenticated adapter proven in Phase 3. Interactive Moodle SSO has been explicitly moved to Phase 3 by D-17.

</deferred>

---
*Phase: 03-moodle-import-and-oauth-access*
*Context gathered: 2026-09-30*
