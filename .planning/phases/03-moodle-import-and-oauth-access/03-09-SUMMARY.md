---
phase: 03-moodle-import-and-oauth-access
plan: "09"
status: complete
subsystem: shared-publication
---

# Source-proven saved/live publication

One publish_course pipeline accepts Saved or explicit trusted Live materials.
Downloaded source/owner/URL/stage containment/byte limits are checked before writes;
external downloads never use basename coincidence. Files load sequentially through
regular observed-size bounded reads. Verified same-owner final-URI aliases require
streamed byte equality, and conflicting existing progress identities refuse.
Folder content subpaths, safe old targets, notes, comments, ratings, subtasks,
no-clobber versions and checked manifest writes are preserved.

Verification: live publication integration tests, actual loopback downloader→stage→
publication→version unit test, changed-size read tests and all saved regressions pass.
Review fixes cover identical success after failed status and retained activity-note
links during failed refresh. Regressions failed before fixes, then passed.
Known memory tradeoff: file-sized Vec buffers remain in the existing storage API,
but no eager batch of all binary payloads is retained. No fixed offline cap was added.
Native execution only; no commits.

## Self-Check: PASSED
