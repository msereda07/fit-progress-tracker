---
phase: 03-moodle-import-and-oauth-access
plan: "03"
subsystem: markdown-links
status: complete
tags: [htmd, obsidian, local-links]
key-files:
  created: [src/import/markdown.rs, tests/moodle_markdown.rs]
  modified: [src/import/mod.rs]
metrics:
  tasks: 2
  renderer_tests: 9
---

# 03-03 — Portable Moodle Markdown

Implemented scoped HTML sanitization/conversion, ordered lecture-topic lists,
YouTube playlist links, activity notes and percent-encoded relative file links.
Local matching is activity-scoped and uses declared Moodle folder subpaths to
disambiguate repeated filenames such as Makefile. External basename coincidence
does not prove a local association. Unknown fragments remain online; generated
activity notes expose their actual stable cm anchor.

## Verification

- `cargo test --locked --test moodle_markdown`: 9 passed.
- Root/activity, activity/activity and self-cycle process sequences converge after
  unchanged repeats; intra-cycle links remain online on every import.
- Real copied IAL notes/files: local link targets exist and remain inside the copy.
- Final all-targets: 83 passed, 1 ignored; copied acceptance passed separately.
- Targeted rustfmt and `git diff --check` passed before final documentation updates.

## Deviations

Related cycle/membership/matching cases use table-driven or consolidated tests
instead of every originally prescribed function name. Review and real-input checks
caught nested numbered-heading formatting and repeated folder-file names; both
received failing behavioral regressions before fixes. Initial renderer test-first
feedback was a missing-module compile error, not strict behavioral RED evidence.

## Task commits

None: commits were not authorized.

## Self-Check: PASSED

Offline Markdown/local links are verified; full live Moodle remains pending.
