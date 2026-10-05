---
phase: 03-moodle-import-and-oauth-access
plan: "04"
subsystem: saved-import-cli
status: complete
tags: [cli, moodle, acceptance]
key-files:
  created: [src/import/saved.rs, tests/moodle_import.rs]
  modified: [src/import/mod.rs, src/cli.rs]
metrics:
  tasks: 2
  process_tests: 11
---

# 03-04 — Explicit-destination CLI import

Implemented `import-moodle --html PATH --destination SUBJECT_DIR [--code CODE]`.
It bypasses semester preferences, preflights input/metadata, reuses or copies
verified files, publishes notes in dependency order, and commits source-linked
subject TOML with checked writes. Standard CODE-title discovery is unchanged.

## Verification

- Initial real-process RED: malformed semester preference blocked the absent command;
  subsequent tests reported unsupported import-moodle before command implementation.
- Final all-targets: 83 tests passed, 1 acceptance test ignored by default.
- Explicit copied-real acceptance: 1 passed. Retained preview:
  `/tmp/fpt-moodle-94257-0/IAL-3.md`; manifest beside it is `IAL.toml`.
- Five sections, twelve topics, inline assignment text and four work rows (three
  lecture PDFs plus one assignment brief). Supporting assignment files are artifacts.
- Identical repeat preserves output bytes. Original tree snapshot before/after agrees.
- Existing empty `IAL.md` and unreferenced self-study PDF remain untouched.
- Independent review: seven findings fixed, plus a destination-only provenance
  regression fixed; final targeted follow-up found no important remaining issues.

## Deviations and boundaries

- Orchestration lives in private `src/import/saved.rs`, keeping record definitions
  separate in mod.rs. No new dependency was needed.
- The source tree changed during execution: the user renamed the root course HTML
  and import output appeared there. Acceptance now resolves the unique root HTML
  from a fresh snapshot, copies the current tree, and never imports into the original.
- No network download, OAuth probe, credentials or subject-folder discovery expansion.
- Visual inspection of generated Markdown was performed as text; Obsidian UI review
  remains available to the user. No end-to-end Obsidian UI claim.

## Task commits

None: commits were not authorized. Product and planning changes are uncommitted.

## Self-Check: PASSED

Saved HTML import is verified. Full MOOD-02 and LIVE-04 still block Phase 3 completion.
