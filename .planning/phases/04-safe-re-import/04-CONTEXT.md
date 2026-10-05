# Phase 4: Safe re-import - Context

**Gathered:** 2026-10-04
**Status:** Ready for planning
**Source:** Three completed discussion areas; user explicitly requested planning
and delegated the remaining rename/section-move policy to research/planning.

<domain>
## Phase Boundary

Deliver safe refresh and reconciliation for the saved-HTML and selected-course
live Moodle importers delivered in Phase 3. Cover MOOD-03 and MOOD-04: preserve
personal work, classify/report meaningful upstream changes, retain disappeared
sources with visible markers, and support review of pending updates/conflicts.
Phase 3 is closed; do not replan its delivered saved/live authentication work.

Obsidian implementation, remembered-session integration, whole-folder adoption,
public-web imports and bulk-semester import are separate delivery scopes.
</domain>

<decisions>
## Implementation Decisions

### Carried forward — already locked

- Subject `<CODE>.toml` remains authoritative. Preserve manually added keys,
  comments, personal titles/kinds, ratings, completion, nested subtasks and local
  items. `.fpt.toml` remains app preferences only.
- Match by stable source identity and verified aliases, not filename. One source
  keeps one completable work identity across updates, disappearance and return.
- Never overwrite hand-authored files. Changed imported pages/files are numbered
  copies beside retained history; the same progress item points to the newest
  published copy, preserving its personal state.
- Restore a deleted local artifact at its tracked path when its source remains
  available; do not create duplicate work. An unchanged refresh is a no-op for
  study content/history/progress, except genuine recovery/reconciliation state.
- Authentication/passwords/tokens do not belong in subject files, Markdown,
  app-preference TOML, diagnostics, diffs or planning artifacts.
- Retained missing-source work still contributes through its existing rated
  leaves; source status does not silently alter weighted progress.

### What counts as changed

- **D-01:** Only meaningful study-content changes count as upstream content
  updates: useful text, meaningful links or file bytes. Ignore formatting-only
  source differences when study Markdown/file content is unchanged.
- **D-02:** Upstream title/section renames and moves without study-content changes
  are separate **organisation changes**, not ordinary content updates. Preserve
  personal titles and progress.
- **D-03:** Retry success, restored downloads and online-to-local link repairs are
  **local recovery**, not evidence that upstream study content changed. A genuine
  change to a source link target still counts under D-01.
- **D-04:** Local edits with unchanged upstream content are preserved quietly.
  Raise an edited-note conflict when upstream content also changes.

### Change and conflict alerts

- **D-05:** Refresh prints a summary plus attention items. Include counts for
  additions, content updates, organisation changes, recoveries, missing sources
  and failures; list affected items needing attention rather than every unchanged
  item. Use human-readable titles and actionable paths.
- **D-06:** Content-update and conflict markers persist in subject TOML and item
  listings until explicitly reviewed. Subsequent unchanged refreshes do not erase
  pending review. Missing-source state is factual and remains visible regardless.
- **D-07:** Support per-item acknowledgement and bulk acknowledgement of ordinary
  clean updates. Edited-note conflicts require individual review. Acknowledgement
  does not delete historical copies or change ratings/completion; it does not
  clear a factual missing-source marker.
- **D-08:** An edited-Markdown conflict report includes the preserved local path,
  new numbered path, reason and a textual diff. Binary files show paths/status
  without text diffs. Clearly identify which versions a diff compares; student
  edits must not be misclassified as upstream change.

### Missing upstream items

- **D-09:** Mark a previously imported source missing after the first verified
  complete check of its relevant source scope establishes absence. Failed
  requests, omitted captures, skipped pages, depth limits and truncated traversal
  are not evidence of disappearance.
- **D-10:** In unverified parts of an incomplete refresh, retain the last known
  source status and report an incomplete-check warning. Do not infer missing
  sources there. Independently verified scopes can still be reconciled; a failed
  detail fetch must not invalidate positive source observations elsewhere.
- **D-11:** Keep missing-source items in their existing normal CLI sections with
  a **missing upstream** badge. Retain files, ratings, completion, subtasks and
  progress contribution; do not delete, relocate to a new display group or reset
  study work because its source disappears.
- **D-12:** When the same source returns on a verified refresh, clear its factual
  missing marker automatically, report the return and reuse its original work
  identity. Returning alone needs no acknowledgement; any accompanying content
  update/conflict remains subject to the pending-review rules.

### Compatibility revision approved during execution

- **D-13:** The actual 04-01 experiment proved that legacy Markdown may lose
  whether a linked heading was generated organisation or authored study content;
  it can also lose code-language and authored-anchor attributes. Treat such
  ambiguous/lost historical provenance as an explicit fail-closed legacy boundary:
  preserve files, baselines and personal state and expose comparison-unverified
  attention. Do not fabricate equality/change, infer old provenance from incoming
  data, or silently adopt incoming content as a historical baseline. Preserve
  meaningful source kind/attributes in forward observations before rendering
  loses them. Revise the contracts and proof before publisher changes; the gate
  must prove supported unambiguous legacy comparisons, correct Unknown handling
  for actual lossy counterexamples and forward semantic equality/inequality.
  A parser dependency cannot recover information absent from historical bytes.
  User selected **Revise the boundary** at the execution checkpoint.

### Agent discretion — explicitly delegated for planning

- The rename/section-move discussion was not completed. On requesting planning,
  the user selected **Use captured decisions**, explicitly delegating a
  non-destructive policy consistent with stable identities, preserved personal
  titles and numbered copies. Choose and document how source reorganisation maps
  to local section associations/paths. Do not rename/move personal files or break
  retained local links; organisation-only events must not create duplicate work.
- Exact metadata/schema field names, CLI command spelling, event grouping,
  semantic comparison and legacy-baseline compatibility, source-scope coverage
  representation, bounded diff format/algorithm and acknowledgement targeting.
- Choose minimal dependencies and retain existing preservation/publication
  patterns. Investigate any dependency need; do not assume new dependencies or
  broad refactors have been approved.
</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Scope and preservation contracts
- `.planning/ROADMAP.md` — Phase 4 goal/criteria and later phase boundaries.
- `.planning/REQUIREMENTS.md` — MOOD-03 and MOOD-04, with storage/progress requirements.
- `.planning/PROJECT.md` — local-first TOML authority and preservation/privacy constraints.
- `.planning/phases/01-local-subjects-and-study-commands/01-CONTEXT.md` — manual files, TOML edits and command reload behaviour.
- `.planning/phases/02-weighted-progress-and-subtasks/02-CONTEXT.md` — rated-leaf progress, nested state and app/subject separation.
- `.planning/phases/03-moodle-import-and-oauth-access/03-CONTEXT.md` — especially D-10–D-15 and D-19: identity, numbered copies, restoration and local links.
- `.planning/phases/03-moodle-import-and-oauth-access/03-SAVED-HTML-DESIGN.md` — delivered saved/publication decisions.
- `.planning/phases/03-moodle-import-and-oauth-access/03-LIVE-CONTRACTS.md` — shared saved/live collection and publication contracts.
- `.planning/phases/03-moodle-import-and-oauth-access/03-VERIFICATION.md` — closed Phase 3 evidence; reuse rather than replan it.

No new external ADR or product spec was referenced in the Phase 4 discussion.
</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/storage/import.rs`: stable-source section/work upserts, verified aliases,
  `ArtifactInput`, source/rendered baseline paths, numbered versions, failure
  recording and non-clobber publication. Current `artifact_unchanged` compares
  both source and rendered bytes; D-01 requires a more semantic classification.
- `src/import/mod.rs`: common `Course`, `Section`, `Activity`, `FileReference`,
  `Diagnostic`, `MaterialInput` and `ImportReport` shapes.
- `src/import/live.rs`: verified root fetch and scoped traversal; `LiveCollection`
  exposes `truncated`/`access_expired`, and diagnostics distinguish failed,
  skipped/depth-limited and rejected pages. Use these facts when establishing
  reconciliation coverage instead of trusting an incomplete inventory.
- `src/import/saved.rs`: shared saved/live publication and note-link generation.
- `src/storage/manifest.rs`: checked `toml_edit` mutation, personal metadata and
  progress refresh; additive refresh metadata must preserve hand edits.

### Established Patterns
- Version history and upstream/rendered baseline files already live beside
  subject artifacts. Manifest/source identity is separate from local filenames.
- Download/publication failure preserves usable old paths; failure is not the
  same fact as source disappearance.
- Real CLI, manifest, saved/live publication and preservation regressions exist
  in `tests/moodle_storage.rs`, `tests/moodle_import.rs`,
  `tests/moodle_live_publish.rs`, `tests/moodle_live_cli.rs` and
  `tests/browser_session.rs`; existing work is uncommitted and must be preserved.

### Integration Points
- Connect classification/coverage to both import adapters and their common
  publication path; extend subject metadata and CLI reporting/listing/review.
- Keep confirmation of absence scoped to a verified course/section/module owner
  rather than treating every item absent from one incoming list as deleted.
</code_context>

<specifics>
## Specific Ideas

- An edited `Page.md` and new upstream `Page-2.md` are both preserved; the conflict
  report includes their paths and a Markdown diff, with the original study state.
- Failed download retry producing a working local link is recovery, not an
  upstream-content update.
- A missing upstream item remains studyable from local material and stays in
  the normal section list, with its original progress contribution.
</specifics>

<deferred>
## Deferred Ideas

- Approved OpenPencil Obsidian designs, linked section/item notes, graph sizing,
  remembered in-Obsidian login, local-folder adoption and UI course multiselect
  are a later integration scope; they do not turn this phase into frontend work.
- Public FIT crawling remains Phase 5. Semester-wide import remains Phase 6.
- Multi-user/concurrent-editor synchronisation and automated content merging were
  not requested; retain the existing checked-write/preservation contract.
</deferred>
