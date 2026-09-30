# Roadmap: FIT Learning Tracker

**Goal:** Import a chosen semester's enrolled courses and public resources into portable subject folders, then manage complexity-weighted learning progress from the CLI.

**Approach:** Vertical MVP — each phase adds a usable student workflow. Live Moodle authentication/API access is checked early in Phase 3 research and implemented in Phase 6 after the offline import and reconciliation paths work.

## Phases

- [x] **Phase 1: Local subjects and study commands** — A usable local CLI can create, browse, rate and complete subject items. (completed 2026-09-29)
- [x] **Phase 2: Weighted progress and subtasks** — The CLI shows meaningful subject progress with unrated coverage. (completed 2026-09-30)
- [ ] **Phase 3: Moodle import and OAuth access** — The saved page and one authenticated live course become local subject material.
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
3. With VUT OAuth client credentials loaded only from a local ignored secret source, the CLI resolves a selected course's Moodle URL where supported, then imports that live Moodle course's useful pages and protected attachments through a verified authenticated path into the same subject structure.
4. If VUT OAuth finds a Moodle link but cannot access its page or files, the importer reports which authorization step failed without exposing credentials; Phase 3 stays blocked until one live course import succeeds. Interactive Moodle login is considered in Phase 6.
5. Stable source identities keep an imported item's rating and local path associated across upstream label changes without creating a duplicate.

### Phase 4: Safe re-import
**Goal:** A student refreshes imported material without losing local notes, ratings, subtasks or edits.
**Mode:** mvp
**Requirements:** MOOD-03, MOOD-04
**UI hint:** no
**Success Criteria**:
1. Refresh of changed upstream content flags the change when the local Markdown was edited, preserving the edited file.
2. A missing upstream item remains local and visible with a missing-source marker.
3. Repeated import with no changes leaves personal progress and local files intact.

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
2. Reuse the working Phase 3 Moodle adapter to fetch authenticated pages and protected files for every course; if the VUT OAuth route cannot serve the bulk flow, use an interactive Moodle login/session.
3. A failed course or attachment is reported with context while other imported subjects stay usable and existing local edits remain intact.

## Coverage

| Phase | Requirements |
|-------|--------------|
| 1 | DATA-01, DATA-03, PROG-01, PROG-02, CLI-01 |
| 2 | DATA-04, PROG-03, PROG-04 |
| 3 | DATA-02, MOOD-01, MOOD-02, LIVE-04 |
| 4 | MOOD-03, MOOD-04 |
| 5 | WEB-01, WEB-02, WEB-03 |
| 6 | LIVE-01, LIVE-02, LIVE-03 |

**20/20 v1 requirements mapped exactly once.**
