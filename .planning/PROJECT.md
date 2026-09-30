# FIT Learning Tracker

## What This Is

A local-first CLI for one FIT VUT student to collect course material from Moodle and public FIT course pages into semester/subject folders, then track study progress. It imports a saved Moodle HTML page or a selected semester of live enrolled courses, converts useful pages to Markdown, downloads course files, and stores each subject's sources, items, complexity ratings, subtasks, and completion in a human-editable TOML `<CODE>.toml` file.

## Core Value

I can see what I still need to study in each subject and how much complexity-weighted, rated work I have completed without losing my notes on refresh.

## Requirements

### Validated

- ✓ Create and browse local semester/subject folders, add notes and fileless items, rate and complete items via CLI, and persist human-editable `<CODE>.toml` — Phase 1, verified by tests and student UAT.
- ✓ Nest subtasks, derive parent completion, show and refresh leaf-weighted subject/task bars with unrated coverage, and store app preference in workspace `.fpt.toml` — Phase 2, verified by tests and student UAT.

### Active

- [ ] Import saved Moodle HTML and one selected live Moodle course with locally supplied VUT OAuth credentials next; later import every enrolled course in a selected semester, with interactive Moodle login if VUTIS does not provide access.
- [ ] Mirror Moodle sections in local subject folders, convert useful HTML pages into Markdown, and download linked course attachments.
- [ ] Import public FIT course pages into a subject as Markdown with source URLs; download same-site files with configurable crawl depth and retain external links.
- [ ] Extend subject manifests with stable external source identities while preserving existing manual items, subtasks and progress.
- [ ] Re-import without overwriting edited Markdown or personal metadata; flag changed or vanished sources.
- [ ] Provide CLI commands for saved/live/public imports.

### Out of Scope

- Terminal UI or web UI — CLI is the first interface; existing ratatui code is exploratory.
- Crawling arbitrary external sites — public-page downloads stay on the course site; off-site URLs remain links.
- Automatic complexity prediction — the student provides ratings.
- Multi-user synchronization — local folders and manifests serve one student first.

## Context

- Existing repository is a Rust 2024 scaffold with ratatui, reqwest, tokio, a `Subject`/`Material` sketch, and unfinished Moodle/auth/progress modules. Several source files have uncommitted user changes; preserve them.
- `examples/Kurz_ Formální jazyky a překladače (IFJ 26_27Z) _ E-LEARNING VUT.html` is a saved Moodle example.
- Public example: https://www.fit.vut.cz/study/course/ISS/public/ ; its page includes local resources, linked subpages, and off-site media.
- Chosen shape: `2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml`, section folders, Markdown pages, downloaded PDFs/attachments, plus manually created items.
- Workspace-level app preferences belong in root `.fpt.toml` (for now only the last selected semester); subject items, ratings, subtasks and derived progress bars belong in `<CODE>.toml`. The Phase 1 `.fit-progress-tracker.toml` preference is legacy and remains untouched.
- A VUT OAuth client-credentials request and one official VUT API sample GET returned HTTP 200 after credentials were updated, but access to Moodle pages/files with that token remains unverified. VUT documentation pages returned 403 without authentication. Phase 3 must establish a working one-course Moodle import through locally supplied OAuth credentials or report the access boundary and remain blocked; interactive Moodle-login fallback and semester-wide import remain in Phase 6.
- Phase 3 discovery leads supplied by the student: `https://moodle.vut.cz/local/customfrontpage/index.php`, `/api/predmety/povinnosti/v1` and `/api/predmety/aktualni_predmet/{aktualni_predmet_id}/odkazy/moodle/v1`. The VUT API paths' host, response shape, client scopes and relationship to Moodle authentication need verification; the VUT API may reveal a link without granting a Moodle session.
- Source IDs/URLs, rather than filenames, identify imports across renames and section moves. Local edits and completion survive re-import; removed upstream items remain local and are flagged.
- Every imported item can be rated and completed. Unrated items are excluded from progress; display their count beside the bar. A parent with subtasks contributes through rated subtasks only, and becomes complete when all are done.
- First-release success: choose a working semester, import all its enrolled courses, also import the saved sample and a public course page, rate and complete work, and re-import without losing edits or ratings.

## Constraints

- **Storage**: Subject folders and `<CODE>.toml` TOML files are human-editable and authoritative for local state — the user requested portable on-disk organization.
- **Config separation**: `.fpt.toml` at workspace root holds only app-level preferences, not subject content — each subject manifest remains the authoritative home for its work and progress.
- **Import scope**: Live Moodle plus saved HTML must both work in v1 — the user explicitly chose both.
- **Privacy**: Interactive fallback must not require storing a password in subject files — subject manifests may be shared or versioned.
- **Preservation**: Refresh must preserve manual edits, local items, and progress — these are the user's work.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| CLI first; retain existing Rust as context | User prioritizes working commands over a TUI | — Pending |
| One TOML `<CODE>.toml` per subject | Manifest and progress stay with course files; updated in Phase 1 discussion | — Pending |
| Root `.fpt.toml` for app-level preference only | Keep last semester separate from subject data; Phase 2 discussion supersedes old app config filename | ✓ Good |
| Moodle section hierarchy mirrored on disk | Keep course context while producing readable Markdown/files | — Pending |
| 1–10 CLI complexity weights; unrated items excluded | Weighted bar reflects rated workload, not an invented default | ✓ Good |
| Subtasks replace parent for progress | Avoid counting one piece of work twice | ✓ Good |
| Stable source identity; edited imports and missing sources retained/flagged | Re-import must not destroy personal work | — Pending |
| Same-site public crawl with user-set depth | Capture course materials without crawling unrelated sites | — Pending |
| VUTIS API first, interactive login if unsuitable for Moodle | Preferred integration needs verification | — Pending |
| Phase 3 proves one OAuth-authenticated Moodle import; bulk semester and fallback later | Prioritize a working Moodle slice; a failed OAuth/Moodle boundary blocks Phase 3 rather than passing a probe-only task | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Move invalidated requirements to Out of Scope with reasons.
2. Move delivered and verified requirements to Validated with phase references.
3. Add newly discovered requirements to Active.
4. Log significant decisions and revisit the product description if it drifts.

**After each milestone** (via `/gsd-complete-milestone`):
1. Review every section and reassess the core value.
2. Audit out-of-scope reasons and update context with real usage.

---
*Last updated: 2026-09-30 after Phase 3 reprioritization*
