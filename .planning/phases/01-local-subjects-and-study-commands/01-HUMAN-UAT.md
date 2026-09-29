---
status: passed
phase: 01-local-subjects-and-study-commands
source: [01-VERIFICATION.md]
started: 2026-09-29
updated: 2026-09-29
---

## Current Test

Student confirmed both checks passed after the help output was reformatted.

## Tests

### 1. Complete the student CLI flow
expected: In a disposable root, create `2026-2027/winter/IZP-Introduction-to-Programming`, add a section, note and task, rate and mark an item done. After restart, subject and item state persist and the Markdown note is readable; prompts and help make sense.
result: passed — student confirmed

### 2. Use a real text editor between shell commands
expected: With the shell open, hand-edit `<CODE>.toml` to add a comment and unknown field and edit the Markdown note. The next command reflects those changes without erasing them; malformed TOML reports its location and can be repaired without restarting.
result: passed — student confirmed

## Summary

total: 2
passed: 2
issues: 0
pending: 0
skipped: 0
blocked: 0

## Gaps

None recorded.
