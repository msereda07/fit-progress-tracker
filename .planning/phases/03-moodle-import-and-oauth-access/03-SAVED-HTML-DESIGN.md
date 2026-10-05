# Saved Moodle HTML import and local Markdown links

Date: 2026-10-02
Status: Approved by the user on 2026-10-02; implementation planning in progress
Workflow: Phase 3 planning, initialized with `gsd-sdk query init.plan-phase 3`

## Goal and approved decisions

Import a saved Moodle course and its saved activity pages into readable Markdown
and an authoritative `<CODE>.toml`. The user approved the IAL course-page preview
and requested local links where possible for Obsidian.

- Use `scraper` to extract Moodle structure and `htmd` to convert content fragments.
- Keep Czech text, section order, descriptions, emphasis and meaningful links.
- Generate `<CODE>.md` from the main course page, including its inline descriptions.
- Generate separate Markdown for saved activity pages and link to these notes.
- Replace source links with relative local links only when a corresponding local
  artifact exists or has been successfully published during this import.
- Keep original source URLs in the manifest for identity and future refresh.

This design covers the saved-HTML slice. Phase 3 also requires independently
verified live Moodle page and protected-file access; offline success does not
complete that requirement.

## Inputs and destination

Primary example:
`/home/msd/uni/3sem/Algoritmy(IAL_26-27Z)/Kurz_ Algoritmy (IAL 26_27Z) _ E-LEARNING VUT.html`.
The same subject directory contains saved section/activity pages and three local
lecture PDFs. Its existing `IAL.md` is empty.

Proposed CLI command:
`import-moodle --html PATH --destination SUBJECT_DIR [--code CODE]`.
An explicit destination supports the user's existing university directory without
renaming it or requiring the app's semester-folder convention. The code comes from
the course title unless explicitly provided. An existing manifest with a different
code is an error. Normal app discovery remains a separate integration concern:
its current `CODE-title` directory scan does not recognize this example's name.

Saved sibling HTML files are inspected as a bounded local collection beneath the
input subject directory. Do not follow symlinks outside that directory. Match
activity pages against activities listed by the selected course; do not import
unrelated course captures. This command does not require a Moodle network session.

## Extraction and rendering

1. Validate genuine Moodle course content; reject login/error pages before writing.
2. Extract course title/code and source URL/ID from the document, not its filename.
3. Read `.course-content` sections, source IDs, section summaries, activities,
   descriptions and links in document order.
4. Treat inline labels as headings, not independently completable work. Preserve
   forum/quiz links without scraping interactive content.
5. Read matching saved activity pages. Include descriptions outside `[role="main"]`
   and folder file listings. Deduplicate section captures by source IDs.
6. Convert useful fragments, excluding menus, controls, hidden accessibility labels,
   scripts and Moodle decorative icons. Turn the YouTube embed into a normal link.
7. Normalize the lecture's numbered topic blocks into a Markdown ordered list.
8. Resolve collision/version paths and build the source-to-path map. Render and
   publish notes and files before committing the manifest. If publication fails,
   retain source links rather than announcing a successful local target.

The root note keeps the approved preview's inline assignment description. A saved
activity note may repeat source text while adding its detailed file list. This
supersedes the earlier D-06 ban on repeating assignment text; artifact copies do
not create extra progress items.

## Local links and file matching

Use standard Markdown links, not absolute paths or Obsidian-only wiki syntax.
Compute destinations relative to the containing note; encode spaces, parentheses,
`#`, `%` and other URL-sensitive path characters while preserving path separators.
Preserve meaningful fragments when their local target is known.

Example from `IAL.md`:

```md
### [Prezentace k přednáškám](Přednášky/Prezentace%20k%20přednáškám/index.md)

[pdf](Přednášky/Prezentace%20k%20přednáškám/01_2026_Uvod_a_slozitost.pdf)
```

The same PDF link inside that activity's `index.md` uses only its local filename.

- Match notes using Moodle activity IDs and verified page source URLs.
- Prefer existing manifest URL-to-path associations for files.
- For previously unregistered downloads, accept a unique filename match in the
  corresponding activity directory. Decode the URL filename and ignore download
  query parameters for filename matching, retaining the original source URL.
- Do not globally collapse Moodle file URLs to filenames: `intro` and `content`
  can identify different resources even when names agree.
- Ambiguous matches retain the web URL and produce a diagnostic.
- Keep unmatched, external and unavailable targets as their original web links.

## Manifest and preservation

Reuse `toml_edit`, manifest validation, checked writes and progress refresh.
Keep existing `[[sections]]` and `[[items]]` conventions. Stable source keys identify
sections and work items; source URL and relative `path` describe imported work.
Artifact metadata records additional files without adding a second progress item
for an activity note. Forums and labels stay links/text, outside progress items.

On reimport, upsert by source identity and preserve ratings, done state, subtasks,
manual items, comments and user-edited fields. Importer-owned metadata is separate
from user-controlled titles and progress. Preserve existing local paths on upstream
renames; do not duplicate work because its label changed.

Do not overwrite an existing untracked note, including an empty `IAL.md`. Select a
distinct name on first-import collision. For tracked artifacts, identical imports
are no-ops; changed upstream content gets a numbered sibling and updates the same
item's current path. Preserve old copies and local edits. Restore a missing tracked
artifact when its saved source is available. Local links use the final selected
paths, including collision/version suffixes.

## Components

- `src/import/mod.rs`: small shared course/section/activity/artifact records.
- `src/import/moodle.rs`: saved-page validation and DOM extraction.
- `src/import/markdown.rs`: fragment conversion and relative-link rendering.
- `src/storage/import.rs`: source upserts and non-clobber artifact publication.
- `src/cli.rs` and `src/lib.rs`: command integration using existing dispatch patterns.

The saved adapter feeds the same normalized records that a later proven live
adapter can provide. Add only the parser and converter dependencies needed here;
reuse `reqwest::Url` where appropriate.

## Errors and verification

Invalid course/login pages fail before output. A failed individual activity read or
unresolved file remains visible as a source link with a diagnostic. Do not record a
local path as successful before publication. Use existing safe-path checks and
checked manifest writes; generated orphan files from an interrupted import must be
handled non-destructively on retry.

Verify with sanitized Moodle fixtures and process-level CLI tests:

- The IAL course yields five sections, all twelve lecture topics, Czech descriptions,
  assignment text and meaningful source links without navigation or hidden labels.
- Activity descriptions outside the main region and folder file links survive.
- Existing PDFs and generated notes link locally from both root and nested notes;
  missing/ambiguous targets stay online and URL-sensitive paths remain valid.
- Section copies do not duplicate activities; login captures fail without writes.
- Reimport preserves comments, manual items, edited notes, ratings and subtasks;
  collisions/version changes do not overwrite files or duplicate progress items.
- Existing CLI and manifest tests continue to pass.

Use sanitized minimal fixtures rather than committing complete personal Moodle
captures. The historical IFJ login capture remains a useful negative input; the
IAL page is the genuine positive example for this slice.
