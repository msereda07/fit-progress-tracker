---
phase: 03-moodle-import-and-oauth-access
plan: "12"
status: complete
subsystem: single-course-selection
---

# Authenticated term/one-course selection

Added --live select with source-scoped customfrontpage parsing, numbered term/course
prompts, missing-code validation, same-session collection and active-semester
destination. Source term does not change local semester. Explicit flags override
shell/saved preferences, then shell-active overrides saved state; import does not
write preferences. Unique existing CODE-title subjects are reused; duplicates refuse.
New Czech titles are safely transliterated without changing the manual slugger.

Verification: genuine read-only frontpage fixture/card scoping, digit codes, duplicate
cards, unknown code, option conflicts, shell-active malformed preference bypass and
destination/Czech/existing/duplicate cases pass. Selection stays one course, not bulk.
Actual deployment selection remains part of final 03-13 human acceptance. No commits.

## Self-Check: PASSED
