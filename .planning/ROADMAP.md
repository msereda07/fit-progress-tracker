# Roadmap: FIT Learning Tracker

**Goal:** Import a chosen semester's enrolled courses and public resources into portable subject folders, then manage complexity-weighted learning progress from the CLI.

**Approach:** Vertical MVP — each phase adds a usable student workflow. Phase 3 delivered saved import and one-course browser SSO import; bulk semester import remains Phase 6.

## Phases

- [x] **Phase 1: Local subjects and study commands** — A usable local CLI can create, browse, rate and complete subject items. (completed 2026-09-29)
- [x] **Phase 2: Weighted progress and subtasks** — The CLI shows meaningful subject progress with unrated coverage. (completed 2026-09-30)
- [x] **Phase 3: Moodle import and OAuth access** — The saved page and one authenticated live course become local subject material. (closed 2026-10-04 after browser SSO acceptance)
- [ ] **Phase 4: Safe re-import** — Repeated import preserves local work and identifies upstream changes/removals.
- [ ] **Phase 5: Public FIT course pages** — Import and refresh a same-site course page at a selected crawl depth.
- [ ] **Phase 6: Live semester import** — Select a semester and fetch all enrolled Moodle subjects using proven auth.

## Phase Details

### Phase 1: Local subjects and study commands
**Goal:** As a FIT student, I want to use the CLI to create semester/subject folders, add personal study items, and keep ratings and completion in subject-local TOML manifests, so that my study work survives restarts.
**Mode:** mvp
**Requirements:** DATA-01, DATA-03, PROG-01, PROG-02, CLI-01
**UI hint:** no
**Success Criteria**:
1. A CLI command creates `2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml` and a note; another command lists the subject and items from that folder.
2. A student adds a manual item, assigns a 1–10 rating, marks it done and sees those values after restarting the CLI.
3. CLI help documents the local create/list/add/rate/done commands delivered in this phase.

### Phase 2: Weighted progress and subtasks
**Goal:** As a FIT student, I want to split work into subtasks and see a weighted progress bar that does not misrepresent unrated work, so that I can track completed rated work without mistaking unrated work for progress.
**Mode:** mvp
**Requirements:** DATA-04, PROG-03, PROG-04
**UI hint:** no
**Success Criteria**:
1. An item with subtasks contributes only its rated subtasks; completing all subtasks marks the parent done.
2. The bar equals completed rated weight divided by all rated weight, and displays unrated contributor count alongside it.
3. A subject with no rated contributors displays 'not rated' instead of a fabricated percentage.

**Plans:** 5/5 plans complete
Plans:
- [x] 02-01-PLAN.md — Add and list nested subtasks end to end
- [x] 02-02-PLAN.md — Address and complete nested work with parent overrides
- [x] 02-03-PLAN.md — Show leaf-weighted subject and task progress
- [x] 02-04-PLAN.md — Refresh derived bars from hand edits on selected-subject commands
- [x] 02-05-PLAN.md — Switch last-semester preference to isolated .fpt.toml

### Phase 3: Moodle import and OAuth access
**Goal:** As a FIT student, I want to import saved Moodle HTML and one authenticated live course into subject folders, so that I can study its pages and files locally.
**Mode:** mvp
**Requirements:** DATA-02, MOOD-01, MOOD-02, LIVE-04
**UI hint:** no
**Success Criteria**:
1. Importing the checked-in IFJ example yields a subject manifest, section folders and readable Markdown with stable Moodle source IDs.
2. Reachable attached course files are saved locally; failures are reported and their items/links remain visible.
3. The student completes Moodle/VUT SSO in a browser, and the CLI imports one selected live course's useful pages and protected attachments through that verified authenticated session into the same subject structure.
4. The application does not collect/store the student's password or put authentication state in subject artifacts. Expired/failed sessions report an actionable access boundary; Phase 3 stays open until a protected course page and at least one protected attachment are genuinely retrieved. Browser SSO was explicitly moved forward from Phase 6 after the VUT-Bearer probe failed.
5. Stable source identities keep an imported item's rating and local path associated across upstream label changes without creating a duplicate.

**Plans:** 13/13 complete and verified in the working tree. Actual protected-session, import/reimport/restoration and one-course picker checks passed. User explicitly closed Phase 3 on 2026-10-04; changes remain uncommitted.
Plans:
- [x] 03-01-PLAN.md — Extract genuine saved course and selected activity captures
- [x] 03-02-PLAN.md — Preserve source-linked work and publish non-clobber artifact versions
- [x] 03-03-PLAN.md — Render Markdown with verified relative local links
- [x] 03-04-PLAN.md — Wire explicit-destination CLI import and verify copied IAL acceptance
- [x] 03-05-PLAN.md — Bounded HTTP session, cookie isolation and verified file staging
- [x] 03-06-PLAN.md — Owned Chrome/CDP lifecycle and Moodle session handoff
- [x] 03-07-PLAN.md — Blocking real IAL page/protected-file session proof
- [x] 03-08-PLAN.md — Shared source-bound DOM normalization and direct-file extraction
- [x] 03-09-PLAN.md — Source-proven saved/live publication with sequential material loading
- [x] 03-10-PLAN.md — Bounded selected-course live traversal and file collection
- [x] 03-11-PLAN.md — Explicit URL live CLI with preserved saved behavior
- [x] 03-12-PLAN.md — Authenticated term and one-course selection into active semester
- [x] 03-13-PLAN.md — Blocking real temporary import/reimport and selection acceptance

Saved-slice design: `03-SAVED-HTML-DESIGN.md`; validation strategy: `03-VALIDATION.md`.
Browser design: `03-BROWSER-SSO-DESIGN.md`; live contracts/validation: `03-LIVE-CONTRACTS.md`, `03-LIVE-VALIDATION.md`. Native execution is selected. Completed saved plans are not replanned.

### Phase 4: Safe re-import
**Goal:** A student refreshes imported material without losing local notes, ratings, subtasks or edits.
**Mode:** mvp
**Requirements:** MOOD-03, MOOD-04
**UI hint:** no
**Success Criteria**:
1. Refresh of changed upstream content flags the change when the local Markdown was edited, preserving the edited file.
2. A missing upstream item remains local and visible with a missing-source marker.
3. Repeated import with no changes leaves personal progress and local files intact.

**Plans:** 11 plans, 22 tasks, 10 waves; independently checked, 0/11 executed.
**Planning artifacts:** `.planning/phases/04-safe-re-import/04-CONTEXT.md`,
`04-RESEARCH.md`, `04-SOURCE-AUDIT.md`, `04-VALIDATION.md`, `04-REVIEW.md`.

**Wave 1 — compatibility gate**
- [ ] 04-01-PLAN.md — Prove generated-Markdown and legacy comparison before publisher changes
**Wave 2 — blocked on Wave 1**
- [ ] 04-02-PLAN.md — Classified content updates, recovery and durable review
**Wave 3 — blocked on Wave 2**
- [ ] 04-03-PLAN.md — Preserve paths through organisation changes and keyed root semantics
**Wave 4 — blocked on Wave 3**
- [ ] 04-04-PLAN.md — Certify source inventories and content authority independently
**Wave 5 — blocked on Wave 4**
- [ ] 04-10-PLAN.md — Scope-safe missing/return reconciliation
**Wave 6 — blocked on Wave 5**
- [ ] 04-11-PLAN.md — Retain complete root/detail content when new input is incomplete
**Wave 7 — blocked on Wave 6**
- [ ] 04-05-PLAN.md — Propagate evidence through the actual live collector
**Wave 8 — blocked on Wave 7; disjoint writers**
- [ ] 04-06-PLAN.md — Review/ack commands, explicit manifest addressing and badges
- [ ] 04-07-PLAN.md — Bounded labeled Markdown diffs
**Wave 9 — blocked on both Wave 8 plans**
- [ ] 04-08-PLAN.md — Shared refresh reporting, including before partial errors
**Wave 10 — blocked on Wave 9**
- [ ] 04-09-PLAN.md — Independent saved/live acceptance and orphan/checked-write retries

**Cross-cutting constraints:** Subject TOML is authoritative; preserve originals,
personal state and immutable baselines; no false absence from incomplete input;
no implicit dependency installation; semantic proof precedes publisher edits;
actual tests/acceptance remain execution gates. Native execution preference remains
selected. No commits are authorized by planning.

### Phase 04.1: Obsidian plugin and study workspace (INSERTED)

**Goal:** Study and manage imported subjects inside Obsidian using the approved UI, while the Rust backend and portable subject TOML remain authoritative.
**Mode:** mvp
**Requirements:** OBS-01, OBS-02, OBS-03, OBS-04, OBS-05, OBS-06, OBS-07, OBS-08
**Depends on:** Phase 4
**UI hint:** yes
**Design source:** `design/fit-tracker-obsidian.fig` — latest approved OpenPencil screens, course checkboxes, Select all with changes, Import action and complexity slider.
**Scope seed:** `.planning/phases/04.1-obsidian-plugin-and-study-workspace/04.1-SCOPE.md`.
**Success Criteria**:
1. The start workspace offers remembered Moodle login and local-folder import, with visible import progress and failure recovery.
2. After login, the Moodle panel becomes a course menu with status above the list, local-update times, optional remote-change checking, course checkboxes, Select all with changes and an Import action.
3. Course/section/item notes form the approved hierarchy in existing folders; note metadata drives rating-based graph size without creating duplicate progress items.
4. The inspector provides a 1–10 complexity slider, completion and subtasks, with accurate weighted progress written through the backend to subject TOML.
5. The plugin consumes Phase 4's review/missing/recovery facts and preserves user work. In-Obsidian session reuse must prove protected access and expiry/reconnect behavior on the actual host.
**Plans:** Not yet decomposed; research and the UI/implementation contract follow Phase 4 completion.

### Phase 5: Public FIT course pages
**Goal:** A student adds public course information and same-site resources to an existing subject without losing local work on refresh.
**Mode:** mvp
**Requirements:** WEB-01, WEB-02, WEB-03
**UI hint:** no
**Success Criteria**:
1. The ISS example URL becomes Markdown linked to its source in the chosen subject.
2. User-selected crawl depth constrains same-site traversal; eligible files are saved locally and external sites remain links.
3. Refresh reports changed content without overwriting a locally edited page or its rating/completion.

### Phase 6: Live semester import
**Goal:** A student selects a working semester and imports every enrolled Moodle course with authenticated materials.
**Mode:** mvp
**Requirements:** LIVE-01, LIVE-02, LIVE-03
**UI hint:** no
**Success Criteria**:
1. CLI presents accessible semesters, accepts one selection, and imports all of its enrolled courses into separate folders.
2. Reuse the working Phase 3 browser-authenticated Moodle adapter to fetch pages and protected files for every selected course, renewing the student's SSO session when necessary.
3. A failed course or attachment is reported with context while other imported subjects stay usable and existing local edits remain intact.

## Coverage

### Obsidian integration — approved design, scheduled after Phase 4

The user requested Obsidian integration after closing Phase 3: rating-driven graph
node size; section Markdown notes linking the course note and included items while
preserving folders; direct in-Obsidian reusable SSO; and a study/import control
panel. The approved OpenPencil design is now scheduled as inserted Phase 04.1,
after safe re-import and before the existing public-page and semester-bulk phases.
Implementation research/contracts are pending; UI approval is not a runtime proof.

| Phase | Requirements |
|-------|--------------|
| 1 | DATA-01, DATA-03, PROG-01, PROG-02, CLI-01 |
| 2 | DATA-04, PROG-03, PROG-04 |
| 3 | DATA-02, MOOD-01, MOOD-02, LIVE-04 |
| 4 | MOOD-03, MOOD-04 |
| 04.1 | OBS-01, OBS-02, OBS-03, OBS-04, OBS-05, OBS-06, OBS-07, OBS-08 |
| 5 | WEB-01, WEB-02, WEB-03 |
| 6 | LIVE-01, LIVE-02, LIVE-03 |

**28/28 v1 requirements mapped exactly once.**
