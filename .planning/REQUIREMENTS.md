# Requirements: FIT Learning Tracker

**Defined:** 2026-09-29
**Core Value:** I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.

## v1 Requirements

### Subject storage

- [x] **DATA-01**: Student can keep each imported subject in a chosen semester folder with one human-editable TOML `<CODE>.toml` manifest beside the course files.
- [ ] **DATA-02**: Student can see imported items associated with stable source IDs/URLs and relative local paths, even if upstream names or sections change.
- [x] **DATA-03**: Student can add local Markdown notes and manually created study items to a subject without an external source.
- [x] **DATA-04**: Student can add, rate, and complete subtasks; rated subtasks replace the parent as progress contributors, and the parent is done when all subtasks are done.

### Saved Moodle import and refresh

- [ ] **MOOD-01**: Student can import the supplied saved Moodle course HTML into a subject folder, mirroring section folders and converting useful page content into Markdown.
- [ ] **MOOD-02**: Student can download reachable course files and attachments referenced by imported Moodle content into the subject folder, and see failures without losing the item.
- [ ] **MOOD-03**: Student can repeat an import without losing locally edited files, ratings, completion, subtasks, or manual items; upstream changes are flagged.
- [ ] **MOOD-04**: Student can retain local items and progress when a source disappears upstream, with the missing source flagged.

### Live semester import

- [ ] **LIVE-01**: Student can select an accessible working semester before live import and import every enrolled course in that semester.
- [ ] **LIVE-02**: Student can fetch Moodle course pages and protected downloadable attachments using an authenticated session, preferring VUTIS API only if its available endpoints provide that access; otherwise use interactive login.
- [ ] **LIVE-03**: Student can see per-course and per-file failures during bulk import while successfully imported subjects remain usable.
- [ ] **LIVE-04**: Student can import one selected live Moodle course's useful pages and protected files using locally supplied VUT OAuth client credentials; if those credentials cannot access Moodle, the import reports the access boundary and Phase 3 remains blocked rather than claiming success.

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

## v2 Requirements

### Later interfaces

- **UI-01**: Student can browse and manage subjects in a terminal UI after the CLI workflow is proven.

## Out of Scope

| Feature | Reason |
|---------|--------|
| General cross-site crawling | External links stay URLs; public course crawling is same-site only |
| Automatic complexity scoring | Student rates each item directly |
| Multi-user accounts/cloud sync | Local single-student workflows come first |
| Browser UI | CLI is first interface |
| Storing credentials in subject metadata | Course files and metadata may be shared or versioned |

## Traceability

Each v1 requirement maps to exactly one phase.

| Requirement | Phase | Status |
|-------------|-------|--------|
| DATA-01 | Phase 1 | Complete |
| DATA-02 | Phase 3 | Pending |
| DATA-03 | Phase 1 | Complete |
| DATA-04 | Phase 2 | Complete |
| MOOD-01 | Phase 3 | Pending |
| MOOD-02 | Phase 3 | Pending |
| MOOD-03 | Phase 4 | Pending |
| MOOD-04 | Phase 4 | Pending |
| LIVE-01 | Phase 6 | Pending |
| LIVE-02 | Phase 6 | Pending |
| LIVE-03 | Phase 6 | Pending |
| LIVE-04 | Phase 3 | Pending |
| WEB-01 | Phase 5 | Pending |
| WEB-02 | Phase 5 | Pending |
| WEB-03 | Phase 5 | Pending |
| PROG-01 | Phase 1 | Complete |
| PROG-02 | Phase 1 | Complete |
| PROG-03 | Phase 2 | Complete |
| PROG-04 | Phase 2 | Complete |
| CLI-01 | Phase 1 | Complete |

**Coverage:**
- v1 requirements: 20 total
- Mapped to phases: 20
- Unmapped: 0 ✓

---
*Requirements defined: 2026-09-29*
*Last updated: 2026-09-30 after Phase 3 reprioritization*
