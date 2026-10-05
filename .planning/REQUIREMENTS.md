# Requirements: FIT Learning Tracker

**Defined:** 2026-09-29
**Core Value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.

## v1 Requirements

### Subject storage

- [x] **DATA-01**: Student can keep each imported subject in a chosen semester folder with one human-editable TOML `<CODE>.toml` manifest beside the course files.
- [x] **DATA-02**: Student can see imported items associated with stable source IDs/URLs and relative local paths, even if upstream names or sections change.
- [x] **DATA-03**: Student can add local Markdown notes and manually created study items to a subject without an external source.
- [x] **DATA-04**: Student can add, rate, and complete subtasks; rated subtasks replace the parent as progress contributors, and the parent is done when all subtasks are done.

### Saved Moodle import and refresh

- [x] **MOOD-01**: Student can import the supplied saved Moodle course HTML into a subject folder, mirroring section folders and converting useful page content into Markdown.
- [x] **MOOD-02**: Student can download reachable course files and attachments referenced by imported Moodle content into the subject folder, and see failures without losing the item.
- [ ] **MOOD-03**: Student can repeat an import without losing locally edited files, ratings, completion, subtasks, or manual items; upstream changes are flagged.
- [ ] **MOOD-04**: Student can retain local items and progress when a source disappears upstream, with the missing source flagged.

### Live semester import

- [ ] **LIVE-01**: Student can select an accessible working semester before live import and import every enrolled course in that semester.
- [ ] **LIVE-02**: Student can fetch Moodle course pages and protected downloadable attachments using an authenticated session, preferring VUTIS API only if its available endpoints provide that access; otherwise use interactive login.
- [ ] **LIVE-03**: Student can see per-course and per-file failures during bulk import while successfully imported subjects remain usable.
- [x] **LIVE-04**: Student can import one selected live Moodle course's useful pages and protected files through browser-based Moodle/VUT SSO and a verified authenticated session. The application does not collect/store the student's password or put authentication state in subject files. A protected course page and protected attachment must both be retrieved before Phase 3 can pass; an OAuth token, login redirect or course URL alone does not count.

### Public course pages

- [ ] **WEB-01**: Student can import an entered public FIT course page into a chosen subject as Markdown with the source URL recorded.
- [ ] **WEB-02**: Student can set crawl depth and download linked same-site course files while keeping off-site links as URLs.
- [ ] **WEB-03**: Student can refresh public-page material while preserving local edits and progress using the same source reconciliation rules as Moodle imports.

### Progress and CLI

- [x] **PROG-01**: Student can assign or change a 1–10 complexity rating on a study item through the CLI.
- [x] **PROG-02**: Student can toggle done/not-done on a study item through the CLI.
- [x] **PROG-03**: Student can see each subject's completed rated weight divided by total rated weight, with the unrated-item count alongside the progress bar.
- [x] **PROG-04**: Student sees an explicit 'not rated' state rather than a percentage when a subject has no rated progress contributors.
- [x] **CLI-01**: Student can use CLI commands to create and list local semesters, subjects, sections and items, add manual content, rate items, and mark them done.

### Obsidian integration — Phase 04.1 (approved UI, implementation pending)

These eight requirements extend v1 after Phase 4. The saved UI is the visual
reference; it does not implement session reuse, imports or state synchronization.

- [ ] **OBS-01**: Student opens an Obsidian start workspace with Moodle login, a remember-device option and access to existing local subjects.
- [ ] **OBS-02**: Student imports/adopts a selected local subject folder without losing its structure, notes, existing TOML or progress.
- [ ] **OBS-03**: After login, student sees status above Moodle courses, per-subject last local update and optional detected-unfetched-change checking; selects courses with checkboxes or Select all with changes, then uses Import.
- [ ] **OBS-04**: Student sees folder/indexing and Moodle import progress, per-file outcomes, cancellation and usable partial results/failure review inside Obsidian.
- [ ] **OBS-05**: Course, section and item notes connect within existing folders; numeric projected rating metadata controls graph node size, with one authoritative progress identity per item.
- [ ] **OBS-06**: Student uses the side-panel complexity slider, completion and subtask controls, with correct weighted progress and unrated coverage persisted through the backend to subject TOML.
- [ ] **OBS-07**: Student completes VUT/Moodle SSO in an Obsidian-hosted web view and reuses opted-in local authentication until expiry, with protected page/file proof and reconnect/disconnect behavior; no authentication state in vault/subject files.
- [ ] **OBS-08**: The Obsidian plugin reuses the Rust import/progress/Phase 4 refresh contracts, exposing review/conflict/missing/recovery facts without overwriting edits or introducing another authoritative state store.

## v2 Requirements

### Later interfaces

- **UI-01**: Student can browse and manage subjects in a terminal UI after the CLI workflow is proven.

## Out of Scope

| Feature | Reason |
|---------|--------|
| General cross-site crawling | External links stay URLs; public course crawling is same-site only |
| Automatic complexity scoring | Student rates each item directly |
| Multi-user accounts/cloud sync | Local single-student workflows come first |
| Standalone hosted browser UI | Obsidian desktop integration is scheduled separately in Phase 04.1 |
| Storing credentials in subject metadata | Course files and metadata may be shared or versioned |

## Traceability

Each v1 requirement maps to exactly one phase.

| Requirement | Phase | Status |
|-------------|-------|--------|
| DATA-01 | Phase 1 | Complete |
| DATA-02 | Phase 3 | Complete |
| DATA-03 | Phase 1 | Complete |
| DATA-04 | Phase 2 | Complete |
| MOOD-01 | Phase 3 | Complete |
| MOOD-02 | Phase 3 | Complete |
| MOOD-03 | Phase 4 | Pending |
| MOOD-04 | Phase 4 | Pending |
| LIVE-01 | Phase 6 | Pending |
| LIVE-02 | Phase 6 | Pending |
| LIVE-03 | Phase 6 | Pending |
| LIVE-04 | Phase 3 | Complete |
| WEB-01 | Phase 5 | Pending |
| WEB-02 | Phase 5 | Pending |
| WEB-03 | Phase 5 | Pending |
| PROG-01 | Phase 1 | Complete |
| PROG-02 | Phase 1 | Complete |
| PROG-03 | Phase 2 | Complete |
| PROG-04 | Phase 2 | Complete |
| CLI-01 | Phase 1 | Complete |
| OBS-01 | Phase 04.1 | Pending |
| OBS-02 | Phase 04.1 | Pending |
| OBS-03 | Phase 04.1 | Pending |
| OBS-04 | Phase 04.1 | Pending |
| OBS-05 | Phase 04.1 | Pending |
| OBS-06 | Phase 04.1 | Pending |
| OBS-07 | Phase 04.1 | Pending |
| OBS-08 | Phase 04.1 | Pending |

**Coverage:**
- v1 requirements: 28 total
- Mapped to phases: 28
- Unmapped: 0 ✓

---
*Requirements defined: 2026-09-29*
*Last updated: 2026-10-04 after explicit approval of browser SSO in Phase 3*
