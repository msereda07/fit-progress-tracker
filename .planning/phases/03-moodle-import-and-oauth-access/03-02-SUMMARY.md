---
phase: 03-moodle-import-and-oauth-access
plan: "02"
subsystem: import-storage
status: complete
tags: [toml, preservation, artifacts]
key-files:
  created: [src/storage/import.rs, tests/moodle_storage.rs]
  modified: [src/storage/mod.rs, src/storage/manifest.rs, src/storage/discovery.rs]
metrics:
  tasks: 2
  storage_tests: 4
---

# 03-02 — Source-preserving storage

Implemented decorated TOML source upserts, additive artifact metadata, immutable
byte baselines, atomic no-clobber file publication, numbered versions, no-op reimport
and restoration. Artifact notes/history do not become extra progress items.
Reuses existing checked manifest publication and retains human state/comments.

## Verification

- `cargo test --locked --test moodle_storage`: 4 passed.
- Existing manifest_roundtrip: 10 passed; local_cli: 44 passed.
- Process regressions verify alias persistence, annotated-file preservation,
  controlled invalid-metadata failures and destination-only file registration.
- Final all-targets: 83 passed, 1 ignored; copied IAL acceptance passed separately.

## Review fixes and deviations

Verified aliases merge independently of byte publication and are retained when
references disappear. If multiple existing work rows are later proven to identify
one file, reimport refuses before publication instead of silently merging or losing
their personal progress. Missing source bytes never promote tracked destination
annotations to upstream content. Imported sections require a string path.

The initial storage test-first run failed at compilation for a missing module;
behavioral collision/version/restoration and review regressions were then verified.
This is not a strict per-task TDD certification or a multi-file transaction claim.

## Task commits

None: commits were not authorized.

## Self-Check: PASSED

Saved local publication is verified; network MOOD-02 remains pending.
