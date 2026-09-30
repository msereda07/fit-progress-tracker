---
status: passed
phase: 02-weighted-progress-and-subtasks
source: [02-VERIFICATION.md]
started: 2026-09-30
updated: 2026-09-30
---

## Current Test

Student confirmed both hands-on checks passed.

## Tests

### 1. Student nested-progress walkthrough
expected: In a disposable workspace, add a three-level tree, address descendants using title and section-local numeric paths, and observe weighted bars with unrated count. Manually complete and reopen a parent; children retain their states and progress matches effective completion after restart.
result: passed — student confirmed

### 2. Real editor and reviewed-edge diagnostic walkthrough
expected: Edit ratings, completion, comments and `subtasks = []` in a subject TOML; the next subject command refreshes only that manifest without erasing comments, and adding a first child retains the empty-array inline comment. Ambiguous title/ID selectors reject without mutation; removing the last child removes a stale parent bar; a purely derived-done parent advises reopening a child.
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
