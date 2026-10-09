# Plan: `--json` mode for the CLI (plugin backend contract v1)

Status: implemented 2026-10-08 (uncommitted). `cargo test --all-targets`: 148 passed,
0 failed, 4 ignored (baseline before the change: 143 / 0 / 4).

## Decision: JSON mode on the Rust CLI, not a TypeScript rewrite

The Obsidian plugin runs the existing binary (`fit-progress-tracker`) as a child
process. It passes `--json` and parses exactly one JSON object from stdout.

Why not rewrite in TypeScript now:

- About 10k lines of Rust carry behaviour that is already proven. That includes
  `toml_edit` edits that keep comments, `replace_checked` conflict-safe writes, the
  rated-leaf progress rules with `done_override`, and the browser SSO import that
  passed real protected-PDF proof. A rewrite redoes all of this. It also loses or
  re-ports about 114 integration tests plus the unit tests.
- Phase 4 refresh work (`src/import/refresh.rs`, uncommitted) is mid-flight in Rust.
- What TS would buy (no binary to ship, Obsidian's `htmlToMarkdown`/`requestUrl`)
  matters for public distribution, not for a single student's desktop vault.

Later option: a hybrid. Compile the pure core (manifest/progress, Moodle parsing,
Markdown, refresh comparison) to WASM, and move network/filesystem I/O to TS. The
TOML layer is known to work under WASM (`@rainbowatcher/toml-edit-js` wraps
`toml_edit`). The JSON shapes below are designed to become that WASM API unchanged.
That requires first separating I/O from pure logic in `storage/import.rs` and
`import/*`. Do not start it before Phase 4 settles.

## Contract

### Invocation

```
fit-progress-tracker [--root PATH] --json <command> [options]
```

- `--root` and `--json` are global flags that come before the command, in any order.
- `--json` is rejected (usage error) with no command (the shell), with `help`, and
  with `import-moodle --live select` (it needs interactive stdin prompts).
- In JSON mode the CLI never prompts. It reads stdin only with `--events` (cancel
  lines) or `--session-stdin` (one payload line first, see "Moodle session" below).

### Output envelope

Stdout carries exactly one line holding one JSON object, followed by a newline. Stderr
stays empty (any stderr output in JSON mode is a bug). Exit code is 0 when
`ok` is true, else 1.

```json
{"v":1,"ok":true,"command":"rate","result":{...},"warnings":[]}
{"v":1,"ok":false,"command":"rate","error":{"code":"conflict","message":"..."}}
```

Error codes (v1, classified at the CLI boundary only):

| code       | when                                                    | plugin reaction            |
|------------|---------------------------------------------------------|----------------------------|
| `usage`    | bad/unknown/missing option, invalid rating, bad mode    | bug in plugin; show message|
| `conflict` | `replace_checked` saw the manifest change since read    | re-read, retry once        |
| `partial`  | live import kept partial output and returned failure    | show message, then refresh view |
| `auth_expired` | `--session-stdin` cookies missing, rejected, or expired (SSO redirect / login page) | show "Session expired -> Reconnect" |
| `failed`   | everything else                                         | show message               |

Classification is a small function in `cli.rs`. It covers the known message forms
(`"changed since read; retry"`, `"partial live import retained"`, and the usage
messages produced by `flags`/`allowed`/`missing --x`/`must be`). Unit tests pin it.
The error types in `storage`/`import` stay unchanged.

`warnings` holds non-fatal diagnostics as `{"source_id","code","message"}`.

### Shared shapes

```jsonc
// Progress (from manifest::Progress)
{"rated_items":3,"unrated_items":2,"completed_weight":7,"total_weight":15,
 "percent":46,            // null when no rated items or zero total weight
 "bar":"[####      ] 46%"}

// Item node (root item or subtask, recursive)
{"id":"manual-1",          // root items only; subtasks have no stable id (null)
 "address":"manual-1/Spec", // value for --item; null if any title on the path has '/'
 "number":"1.2",          // numeric path within section; always valid with --section
 "section":"week",
 "kind":"note",           // root items only
 "title":"Spec",
 "path":"notes/spec.md",  // null for fileless
 "companions":["notes/spec.pdf"], // root items; extra files folded into this item by adopt, else []
 "status":"TRACKED",      // root items: TRACKED|MISSING|FILELESS|FAILED|AMBIGUOUS|UNAVAILABLE
 "rating":7,              // null = unrated
 "done":false,
 "state":"working",       // done|working|not done (completion_state)
 "progress":{...} ,       // Progress for parents, null for leaves
 "source_url":"https://moodle.vut.cz/mod/...", // root items; null for manual items
 "attachments":[Attachment], // root items; artifacts whose work_item_id == id
 "subtasks":[ ...Item ]}

// Attachment (from [[artifacts]])
{"id":"...","path":"Prezentace/02_2026_ADT_seznamy.pdf", // null if never published
 "source_url":"https://...",
 "status":"local",        // raw artifact status as stored, e.g. "local" | "generated" (ok),
                          // "failed" | "unavailable" | "ambiguous" (needs attention)
 "diagnostic":null,       // stored failure message (e.g. access denied, timeout)
 "pending_reviews":0}     // count of reviews with state = "pending"

// Section
{"id":"moodle-section-3","title":"Přednášky",
 "path":"Přednášky",      // section folder; null for manual sections
 "source_url":"https://..."} // null for manual sections
```

The plugin addresses items with `--section <section> --item <address>`, or with
`<number>` when `address` is null.

### Commands and results

| command          | `result`                                                           |
|------------------|--------------------------------------------------------------------|
| `list-semesters` | `{"semesters":["2026-2027/winter", ...]}`                          |
| `list-subjects`  | `{"subjects":[{"code","title","manifest","folder","last_local_update","moodle_source_id","progress"}]}` (`moodle_source_id` from `[moodle].source_id`, null if never imported; `last_local_update` see below) |
| `list-sections`  | `{"sections":[Section],"progress"}`                                 |
| `list-items`     | `{"subject":{"code","title","manifest","folder","last_local_update"},"sections":[Section],"items":[Item],"untracked":["rel/path"],"progress"}`. This is one consistent snapshot for the inspector and section hub, so the plugin never joins two reads. |
| `create-subject` | `{"manifest":"abs path","folder":"abs path"}`                       |
| `add-section`    | `{"id":"..."}`                                                       |
| `add`            | `{"id":"...","note":"abs path or null"}`                             |
| `add-subtask`    | `{"address":"item/title","progress"}`                                |
| `register`       | `{"id":"..."}`                                                       |
| `rate`           | `{"item":"<as given>","rating":7,"progress"}`                        |
| `done`           | `{"item":"<as given>","done":true,"progress"}`                       |
| `import-moodle --html` / `--url` | `{"manifest","root_note","work_items","mode":"offline"|"live","organisation":[{"title","reason"}]}` + diagnostics in `warnings` |

Paths are absolute strings, apart from item `path`/`untracked`, which are
subject-relative (as stored).

`last_local_update` is the string `"YYYY-MM-DDTHH:MM:SSZ"` (UTC) from the subject
manifest's `[sync].last_local_update`, or null if never set. An import sets it only
when it published added, updated, recovered, or reorganised material, or created a
new work item. Imports where nothing changed or that only failed, conflicted, or
retained incomplete material leave it alone, and study commands (`rate`, `done`,
`add`, `add-subtask`, `register`, `project-notes`) never touch it.

### New option: `done --set true|false`

`done` currently toggles. A UI checkbox needs an idempotent set, so two
clicks or a stale view do not flip it twice. Add `manifest::set_done_target(doc,
section, target, wanted) -> Result<bool, String>`. If `completion_state` already
matches `wanted`, it returns without changes. Otherwise it delegates to
`toggle_target`, keeping its parent/`done_override` rules and errors. `--set` works
in both text and JSON mode. Without it, `done` still toggles.

### `adopt`: index an existing folder (plan, then apply)

```
fit-progress-tracker --root V --json [--events] adopt --semester S --folder REL
fit-progress-tracker --root V --json [--events] adopt --semester S --folder REL \
    --apply --base-sha256 H [--code C --title T]
```

`REL` is a relative path under `--root`. Without `--apply` it is a dry run that writes
nothing. `--base-sha256` is a real SHA-256 (lowercase hex, 64 digits) of the exact
`<CODE>.toml` bytes the plan was computed from; use the literal `none` when the plan
reported `base_sha256: null` (folder had no manifest). `--code`/`--title` are only
accepted for a folder without a manifest; they are allowed in plan mode as a preview.

```jsonc
{"mode":"plan",                // or "apply"
 "folder":"/abs/folder",
 "manifest":"/abs/IAL.toml",   // null until a manifest exists
 "base_sha256":"ab12...",      // SHA-256 of the current manifest bytes; null if none.
                              // After a write it is the hash of the new bytes.
 "placement":"ok",             // "outside-semester" unless REL is a direct child of YEAR/TERM
 "suggested_path":"/abs/root/2026-2027/winter/Algoritmy", // only when outside-semester
 "needs":["code","title"],     // [] or any of code, title; apply refuses while non-empty
 "code":"IAL", "title":"Algoritmy", // manifest values, else --code/--title, else inferred
                              // from the folder name (IAL or IAL-Some-title), else null
 "existing":{"items":3,"rated":2,"done":1},
 "sections":[{"title":"lectures","new":true}],
 "items":[{"path":"intro.md","title":"intro","kind":"note","companions":["intro.pdf"]}],
 "skipped":[{"path":".obsidian","reason":"hidden"}],
 "added":{"sections":1,"items":4}}  // apply only
```

Rules:

- No user file is moved, renamed, or rewritten. The only write is `<CODE>.toml`: created
  with `publish_new`, or appended with `replace_checked`, once at the end.
- An existing manifest is append-only: existing items, ratings, and completion are not
  touched, and a repeated apply adds nothing and does not write.
- Top-level subfolders become sections (natural order; a section with the same title is
  reused), files in the folder root go to section `General`. Every file becomes an item
  (`note` for `.md`, `file` otherwise) titled by its file stem; if the stem is already
  used in that section the relative path is the title.
- `X.md` and `X.pdf` in the same directory become one item with path `X.md` and
  `companions:["X.pdf"]`. Companions count as tracked, so they are not `untracked`.
- Skipped (listed in `skipped`): hidden entries (names starting with `.`, which covers
  `.obsidian` and `.fit-*`), symlinks, non-regular files, non-UTF-8 names, and items whose
  title collides twice (`title-conflict`). Already tracked files are silently left out.
- `items` lists only what would be added (plan) or was added (apply).
- `--events` adds NDJSON `phase`/`count` events for `scan`, `index`, and (apply) `commit`;
  cancel (stdin `cancel` line or EOF) is honoured until the write starts and fails with
  `adopt: cancelled`, error code `cancelled`.
- Errors: `conflict` when the supplied hash no longer matches the manifest (message
  `<manifest> changed since read; retry`); `usage` for a missing/malformed
  `--base-sha256` or when `needs` is non-empty.

### Moodle session: `--session-stdin` (OBS-03, OBS-07)

The plugin hands its Moodle cookies to the binary on stdin. They never appear in
argv, the environment, a file, the vault, or any output.

```
fit-progress-tracker --root V --json --session-stdin session-check [--url COURSE_URL] [--file MOODLE_FILE_URL]
fit-progress-tracker --root V --json --session-stdin moodle-courses [--semester YEAR/TERM]
fit-progress-tracker --root V --json --session-stdin [--events] check-moodle --url COURSE_URL [--destination ABS_DIR] [--code CODE] [--depth N]
fit-progress-tracker --root V --json --session-stdin [--events] import-moodle --url COURSE_URL --destination ABS_DIR [--code CODE] [--depth N] [--max-file-mib N]
```

- `--session-stdin` is a global flag before the command, like `--json`/`--events`. It
  requires `--json`. It is accepted only for the four commands above; `import-moodle`
  must use `--url` and must not use `--browser`. Everything else is `usage`.
- `session-check`, `moodle-courses` and `check-moodle` require `--session-stdin`.
- `COURSE_URL` is `https://moodle.vut.cz/course/view.php?id=N`. `--destination` is
  resolved against the process working directory, so pass an absolute path.
- `moodle-courses` uses `--semester` (or the saved semester) only to suggest local
  destinations; `check-moodle` ignores the saved semester.

**Stdin.** The first line (terminated by `\n` or EOF, at most 256 KiB) is the payload.
Without `--events`, the rest of stdin is never read, so the plugin may `end()` stdin
after the line. With `--events`, the existing cancel protocol starts after the payload:
a later `cancel` line or EOF stops the run, so keep stdin open while the run should
continue.

```json
{"v":1,"origin":"https://moodle.vut.cz","cookies":[
  {"name":"MoodleSession","value":"<opaque>","domain":"moodle.vut.cz","path":"/",
   "secure":true,"httpOnly":true,"session":true,"expires":-1,"sameSite":"Lax"}]}
```

- Top-level keys are exactly `v` (1), `origin` (`"https://moodle.vut.cz"`) and
  `cookies` (array, at most 1000). Unknown keys, another version or origin, and
  malformed JSON are `usage` errors (`--session-stdin: ...`). The message never
  echoes payload content.
- Each cookie needs `name`, `value`, `domain`, `path` (strings), `secure`, `httpOnly`,
  `session` (Booleans), and `expires` (finite Unix seconds; ignored when `session` is
  true, so `-1` is fine). `sameSite` is optional and must be `Strict`, `Lax` or `None`.
  A malformed cookie is a `usage` error.
- Electron mapping: `session = c.session`, `expires = c.expirationDate ?? -1`,
  `sameSite`: `lax`->`Lax`, `strict`->`Strict`, `no_restriction`->`None`,
  `unspecified`->omit. `domain` is passed as Electron reports it.
- Only `domain` `moodle.vut.cz` or `.moodle.vut.cz` is used; any other cookie (also
  `id.vut.cz`) is dropped without error, and the plugin should not send it. Expired
  persistent cookies and cookies whose `path` is not a prefix of the request roots
  (`/`, the course page) are dropped. If none remain, the error is
  `cookies: missing-moodle-cookies` -> `auth_expired`.
- The binary keeps the jar in memory for one process. It never follows a redirect to
  `id.vut.cz` or `/login/`: that, or a Moodle login page, ends the run with
  `session: expired` / `session: login-or-error-page` -> `auth_expired`.

**Results.**

```jsonc
// session-check: /my/ dashboard, plus course page (--url) and protected file (--file)
{"authenticated":true,"checked":["dashboard","course","file"],
 "protected_file":true}          // null without --file

// moodle-courses
{"semester":"2026-2027/winter",   // null when neither --semester nor a saved one
 "terms":[{"title":"Zimní semestr 2026/2027","courses":[
   {"url":"https://moodle.vut.cz/course/view.php?id=302503","course_id":"302503",
    "title":"Algoritmy (IAL 26/27Z)","code":"IAL",   // null when the title has no code
    "destination":"/abs/V/2026-2027/winter/IAL-Algoritmy", // null without semester or code
    "manifest":"/abs/.../IAL.toml"}]}]}   // null when not imported locally yet

// check-moodle (pages only; downloads nothing and writes nothing)
{"course":{"url":"...","course_id":"302503","title":"...","code":"IAL"},
 "manifest":"/abs/.../IAL.toml",  // null: no local import in --destination (or no --destination)
 "status":"changed",              // not_local | changed | unchanged
 "changed":true,                   // new or retitled material exists (always true for not_local)
 "complete":true,                  // false when the 100-page budget truncated the crawl
 "pages":12,
 "new":{"sections":[{"source_id","title"}],"items":[{"source_id","title"}],
        "files":[{"source_id","owner_source_id","title","url"}]},
 "retitled":[{"source_id","id","old","new"}],   // id = local section/item id
 "removed":{"sections":[{"id","source_id","title"}],"items":[{"id","source_id","title"}],
            "files":[{"id","owner_source_id","source_url","path"}]}}
// import-moodle --session-stdin: the same result as import-moodle --url (mode "live")
```

- `check-moodle` compares the crawled course (same depth rules as import, default 1)
  with the manifest: sections and activity items by `source_id`, files by owner plus
  URL (aliases included, so failed or unavailable artifacts are not "new").
  `removed` is informational and not part of `changed`, because an import does not
  delete local material. It is empty when `complete` is false. Text edits inside
  pages and new bytes behind an unchanged file URL are not detected (that would need
  downloads). Crawl diagnostics go to `warnings`.
- `--events` with `check-moodle` emits `phase` `course`/`pages` and page counts; with
  `import-moodle` the usual import events (no `login` phase). Cancel works as for
  `--events` imports.
- An import that loses the session midway still returns `partial` (retained output),
  plus a warning `{"code":"auth_expired"}`.

## Design coverage (approved `design/fit-tracker-obsidian.fig`)

Read from the decoded file; the OpenPencil app was not running, so the node tree
was not checked through MCP. Legend: **v1** = this plan; **plugin** = plugin-only,
no backend data; **later** = needs new backend behaviour, not just JSON output.

| Screen / element | Data shown | Source |
|---|---|---|
| Chrome: "Saved to IAL.toml", "Changes saved" | manifest written | **v1**: write commands return the manifest path in `subject`/result |
| Vault navigation tree | semesters, subjects, section folders, notes | **plugin** (vault file explorer) + **v1** `list-semesters`, `list-subjects`, Section `path` |
| Subject summary | semester switcher, code/title, rated bar, "5 unrated contributors excluded" | **v1** `list-semesters`, `list-items` (`subject`, `progress.unrated_items`) |
| Subject summary | "Local update: Today, 10:42" | **done**: `[sync].last_local_update`, written only when an import publication changed material (Added, ContentUpdated, Recovered, OrganisationPublished) or added a work item; exposed as `last_local_update` in `list-subjects` and `list-items` `subject` |
| Subject summary / start | "Moodle connected", remembered session, expired, reconnect, disconnect | **later** (OBS-07): session commands once in-Obsidian login is designed |
| Item inspector | section breadcrumb, title, 1-10 slider, completed, subtasks "1 of 3 complete", "Rated subtask progress: 29%" | **v1** `list-items` (Section join, Item `rating`/`state`/`progress`), `rate`, `done --set`, `add-subtask` |
| Item inspector | Open study note / Open PDF / View in Moodle | **v1** Item `path`, Attachment `path`, Item `source_url` |
| 00 Start: local folder | "3 local subjects", Browse subjects | **v1** `list-subjects` |
| 00 Start: Choose local folder | indexing "42 of 64 files", per-file "Progress loaded"/"Section indexed", cancel | **later** (OBS-02): a new `adopt` command with streamed progress events |
| 03 Course menu | course code/title, Moodle short name, local update, "2 new materials"/"None detected"/"Not local yet", Select all with changes | **later**: needs a non-interactive Moodle course list over a reusable session and a remote-change check that downloads nothing. Local half ("Not local yet" = no subject with that `moodle_source_id`) is **v1** |
| 03 Import activity | "Downloading course files 12 of 18", per-file Downloaded/Downloading | **later**: NDJSON progress events from `import/live.rs` |
| 04 Import result | "Notes and 16 files are ready", "2 files need attention", Access denied / Request timed out, Review failures | **v1** after the import: `list-items` Attachment `status`/`diagnostic`. These persist in `[[artifacts]]` even on partial imports, so the plugin re-reads after any `partial` error |
| 04 Remote checks | "Not checked · 03 Oct, 18:21", Check now | **later**: remote check plus a stored check time, which must not touch `last_local_update` |
| 01 Study graph | node size = rating, colour = completion, unrated, section/course hubs | **later** (OBS-05): Rust writes note frontmatter projections and section-hub notes. JSON is only for the selected node (**v1** Item) |
| 02 Section hub note | backlink to course note, materials table in source order, "3 / 10", state, "Moje poznámky" preserved | **later** (OBS-05): Rust-rendered Markdown, not JSON; item description text is not stored today |

Result: v1 JSON covers every data field of the inspector, the subject summary
(except the local-update time), the local-subject list and failure review. Everything
else marked later needs new backend behaviour first, so JSON output alone cannot
unblock it.

## Implementation steps

1. **Output sink in `cli.rs`.** Add `struct Out { json: bool, lines: Vec<String>,
   result: serde_json::Value, warnings: Vec<Value> }`. Each `execute` arm keeps its
   existing text lines exactly, via `out.line(...)` (printed immediately in text mode,
   dropped in JSON mode), and sets `out.result`. Text output stays byte-identical, so
   the existing `tests/local_cli.rs` (44 tests) is the regression guard and must pass
   unchanged.
2. **Global flag parsing in `run`.** Accept `--root PATH` and `--json` in any order
   before the command. In JSON mode, call `dispatch`, then print the envelope.
   Reject the shell/help/`--live select` cases with `usage`.
3. **Progress JSON.** Add `Progress::to_json(&self) -> serde_json::Value` in
   `storage/manifest.rs` (fields stay private).
4. **Item tree JSON.** In the `list-items` arm, build `Item` nodes recursively next
   to the existing `list_children` text output. Compute `address` (title path) and
   `number` the same way the text output numbers them. Attach `Attachment`s by
   matching `[[artifacts]].work_item_id` to the root item `id`, using the same lookup
   `discovery::statuses` already performs. Also add `subject` and `sections`
   (with `path`/`source_url`) to the result.
5. **`done --set`.** Add `set_done_target` to `manifest.rs` and the `--set` option to
   `done`'s allowed list and help text.
6. **Import result.** Move the `println!("organisation: ...")` in
   `import/saved.rs::import_saved` to the CLI. It is already returned in
   `report.organisation`. Text mode prints the same line from `cli.rs`. Saved-import
   diagnostics go to `warnings` in JSON mode and stay on stderr in text mode. Note:
   `saved.rs` has uncommitted Phase 4 edits, so make this one-line move on top of them.
7. **Error classification.** Add `fn error_code(message: &str) -> &'static str` plus
   unit tests for each code.
8. **Help text.** Document `--json` and `done --set` in `HELP`.

No new dependencies (`serde_json` is already direct). No changes to manifest
format, import publishing or refresh logic.

## Tests

- New `tests/cli_json.rs`, styled like `tests/local_cli.rs`: a temporary workspace with
  the binary spawned. Assert on parsed `serde_json::Value` fields only, never prose:
  - list commands on an empty and a populated workspace;
  - create-subject → add-section → add → add-subtask → rate → `done --set` round trip.
    Check the `progress` numbers and that the TOML on disk matches;
  - `done --set true` twice is idempotent (second call leaves bytes unchanged);
  - a parent completed by its children rejects `--set false` with code `failed`;
  - usage errors → `ok:false`, `code:"usage"`, exit 1, stderr empty;
  - `--json` with no command, with `help`, and with `--live select` → `usage`;
  - saved import of the existing fixture → result fields and stdout as a single line.
    A following `list-items --json` returns Sections with `path`/`source_url` and
    Items with `source_url` and Attachments whose `path` exists on disk;
  - a manifest with a failed artifact (hand-written fixture TOML) → Attachment
    `status:"failed"` and its stored `diagnostic`.
- Unit tests in `cli.rs` for `error_code`. `set_done_target` is covered through the
  CLI test (idempotent leaf, no-op on a working parent, rejected reopen of a
  parent completed by its children).
- Regression: the full `cargo test --all-targets` stays green (currently 137 passed,
  3 ignored per STATE notes). The `local_cli.rs` text assertions are unchanged.

## Out of scope for v1 (planned next)

- **Streaming import progress** (NDJSON events before the final line) and
  **cancellation**. Both need a callback through `import/live.rs`, which Phase 4
  plan 04-05 rewrites. Killing the process today can leave the staging dir and the
  temporary Chrome profile behind, so the plugin must not kill imports. Closing the
  Chrome window remains the cancel path.
- **Non-interactive course listing/selection** (`--live select`). It needs a session
  that outlives one process, and that ties into the OBS-07 login design.
- **Note frontmatter projection** (rating/done properties for graph sizing): a
  separate slice.
- **Stable subtask IDs**: addressing by title path/number is enough for v1.

## Risks

- **Error classification by message text is brittle.** Mitigation: unit tests pin
  every mapped message, and unmapped messages fall back to `failed`, which is always
  safe for the plugin.
- **`replace_checked` is not an interprocess lock.** If the plugin and a
  hand edit race, the second writer gets `conflict`. That is the intended behaviour.
- **Merging with Phase 4 work in this worktree.** Only step 6 touches a file with
  uncommitted Phase 4 edits (`saved.rs`).
