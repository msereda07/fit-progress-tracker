# Phase 3: Moodle import and OAuth access - Discussion Log

> Audit trail only. Downstream agents should read `03-CONTEXT.md`, not this log.

**Date:** 2026-09-30
**Phase:** 03-moodle-import-and-oauth-access
**Areas discussed:** Course selection, Page coverage, File downloads, Existing subject

## Course selection

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Choose one live course | Paste URL; choose VUT ID; list courses | List Moodle courses from `local/customfrontpage/index.php`; `examples/index.php.html` is the saved sample |
| Multiple terms | Term then course; one list; search code | Pick term, then course |
| FIT code unclear | Ask; Moodle short name; skip | Course-list links/titles such as `(IFJ 26/27Z)` supply URL/code; ask if missing |
| Destination term mismatch | Moodle term; ask; active term | Use active CLI semester even when Moodle term differs |

## Page coverage

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Activity kinds | Pages/files/assignments; everything; pages/files only | Pages, files, assignments; forums/quizzes linked |
| Homepage and sections | Overview + folders; one Markdown; one folder per activity | Consolidate useful text in CODE.md and put files in section folders |
| Assignment placement | Separate; inside overview; both | Initially "both," then clarified: CODE.md only links to separate brief, not duplicate its text or progress item |
| Page recursion | Selected course; all Moodle; any site | Follow Moodle links, then clarified: other-course pages remain links |
| Other-course page | Link; selected folder; other subject | Keep link, no cross-course import |
| Default depth | One; zero; two | One linked level, user-set override |
| Assignment progress authority | CODE.toml; CODE.md | CODE.toml owns rating/completion; CODE.md is readable output/link |

## File downloads

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Types | All course files; documents only; ask | All direct file types |
| Protected failure | Keep link/failure; abort; skip | Keep item/source URL and failure; continue other downloads |
| Direct external file | Link only; download; ask | Download direct file without crawling external pages |
| No protected Moodle file fetch succeeds | Block; page enough; only if none exist | Block Phase 3; live auth must prove protected-file access |

## Existing subject

| Question | Alternatives offered | Selected / clarified |
|---|---|---|
| Existing notes/ratings | Merge; separate folder; ask | Merge into same CODE.toml, preserve personal state |
| Hand-file name collision | Preserve/rename; skip; ask | Initial "update file" clarified to preserve hand file and choose distinct import filename |
| Edited import on re-import | Keep/flag; overwrite; numbered copy | Numbered new copy when upstream changes; one source-linked progress item |
| Progress-item path | Edited file; newest copy; both items | Newest copy; old edited version stays on disk; rating/done retained |
| Copy trigger | Changed content; every run; only local edits | Only changed upstream content; identical import no-op |
| Version location | Together; versions folder; archive | Side-by-side in section (`Page.md`, `Page-2.md`) |
| Binary versioning | Same rule; overwrite; ask | Same numbered-copy rule for changed PDFs/files |
| Deleted local imported file | Restore; leave missing; numbered | Restore at same path without a new progress item |

## the agent's Discretion

- Parser/converter selection, safe URL/file policy, TOML source-ID encoding, and exact CLI flag wording.
- Which verified API host/endpoint serves the VUT course-link path; no assumption that VUT Bearer auth works on Moodle.

## Deferred Ideas

- Full upstream-deletion reconciliation and conflict reporting (Phase 4), recursive public-web crawling (Phase 5), bulk semester import and interactive Moodle login (Phase 6).
