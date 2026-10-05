---
phase: 03-moodle-import-and-oauth-access
status: passed
verified: 2026-10-04
---

# Phase 3 verification

## Technical evidence

| Goal | Evidence | Result |
|---|---|---|
| Stable subject-local sources/state | Shared source upserts and checked TOML writes; saved and live fixture regressions, real reimport state/comments/subtasks/manual task assertions | Passed |
| Genuine saved HTML Markdown/folders | Existing copied IAL acceptance and saved suites; login capture rejected | Passed |
| Protected live pages/files | Actual 03-07 cookie-backed HTTP course/PDF proof with anonymous denial; actual CLI import publishes protected material with zero failures | Passed |
| Non-destructive reimport/restoration | Three real CLI sessions preserve annotations/personal state; deleted PDF restored at its tracked path; source identities remain unique | Passed |
| One enrolled course/active destination | Actual CLI frontpage picker selected winter IAL into owned local summer semester, exactly one subject, no preference mutation | Passed |
| Useful portable local links | Actual temporary subjects' Markdown targets percent-decoded and resolved within the subject; HTML anchors checked | Passed |
| Regression/review | 137 normal automated tests pass; independent review findings fixed with RED/GREEN regressions and targeted follow-up | Passed |

The application remains local-first. Credentials are entered only in owned browser
SSO; session cookies and raw account DOM are not subject artifacts. Original subject
folders were not acceptance destinations. All product/planning changes are uncommitted.
Twenty-nine existing legacy warnings remain; no warning-free build claim is made.

## Actual artifacts

- `/tmp/opencode/fpt-moodle-376914-0/IAL-subject/IAL.md`
- `/tmp/opencode/fpt-moodle-376914-0/IAL-subject/IAL.toml`
- `/tmp/opencode/fpt-moodle-382408-0/2026-2027/summer/IAL-Algoritmy/IAL.md`

The first note includes a deliberate acceptance annotation. Distinct Moodle file
areas remain distinct sources unless supported alias evidence exists; identical
filenames alone are not merged. Repeated imports do not create new work for an
unchanged source identity.

## Human checkpoint — closed

The user explicitly declared “phase 3 closed” on 2026-10-04, signing off the
remaining human checkpoint after recorded passing technical and real-deployment
checks. Phase 3 is closed. The new Obsidian note/graph/control-panel request does
not reopen or replan the shipped Phase 3 scope.

Bulk semester import and full missing-source reconciliation remain later phases.
