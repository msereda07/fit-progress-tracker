# Saved-HTML implementation contracts

Spec: `03-SAVED-HTML-DESIGN.md` (approved). These contracts are implementation choices within its discretion, not changes to its scope.

## Execution constraints

- Execute only after implementation authorization. No staging, commits, branch changes or worktrees unless explicitly authorized separately. GSD's automatic commit instructions do not grant that permission.
- Preserve current dirty Rust, Cargo.toml and all unrelated files. Inspect current diff before patching; never restore or format unrelated code.
- No `.env` reads, auth probes, network importer, OAuth code, workspace preference writes, ROADMAP or STATE changes.
- Only new direct dependencies: `scraper = "=0.27.0"`, `htmd = "=0.5.5"`. User approved these packages after the research audit. No serde, sha2, dotenvy, URL crate, test framework, or HTTP/runtime feature expansion. Dependency resolution belongs to authorized execution, not planning. Inspect exact pinned dependencies, lockfile additions and build scripts as ordinary dependency review; report actual observed resolution/build/security failures only. No speculative per-package permission checkpoints or audit-tool installs.
- Main example and siblings are read-only. Tests use sanitized fixtures or copies under a freshly allocated temporary directory. Never default destination to the input folder.
- D-14–D-16 supersede D-06's restriction on repeating inline assignment text. Course root includes descriptions; separate saved activity notes may repeat them, without duplicate work.

## Existing interfaces (actual code)

```rust
// src/storage/manifest.rs
pub fn new_subject(code: &str, title: &str) -> toml_edit::DocumentMut;
pub fn load(path: &std::path::Path) -> Result<(toml_edit::DocumentMut, Vec<u8>), String>;
pub fn entries<'a>(doc: &'a toml_edit::DocumentMut, key: &str)
    -> Result<&'a toml_edit::ArrayOfTables, String>;
pub fn field<'a>(table: &'a toml_edit::Table, key: &str) -> Result<&'a str, String>;
pub fn refresh_progress(doc: &mut toml_edit::DocumentMut) -> Result<Progress, String>;
pub fn publish_new(path: &std::path::Path, doc: &toml_edit::DocumentMut) -> Result<(), String>;
pub fn replace_checked(path: &std::path::Path, original: &[u8], doc: &toml_edit::DocumentMut)
    -> Result<(), String>;
// add_item currently creates manual-N IDs and forbids shared item paths.
// Imported upserts must not call it for source identities or relax its manual rules.

// src/storage/discovery.rs
pub fn relative_file(subject: &std::path::Path, relative: &str)
    -> Result<std::path::PathBuf, String>;
pub fn statuses(subject: &std::path::Path, doc: &toml_edit::DocumentMut)
    -> Result<(Vec<&'static str>, Vec<String>), String>;

// src/storage/workspace.rs
pub fn code(code: &str) -> Result<(), String>;
pub fn safe_path(path: &std::path::Path) -> Result<(), String>;
pub fn ensure_dir(path: &std::path::Path) -> Result<(), String>;
// safe_path rejects parent traversal and every existing symlink component.
```

## New normalized interfaces — owned by 03-01

Create these public records in `src/import/mod.rs`; derive Debug/Clone where useful. All source URLs are durable, sanitized HTTP(S) URLs, never capture configuration or credentials. Keep original non-secret source query data; identities discard only endpoint-known transport fields.

```rust
use std::path::{Path, PathBuf};
use std::collections::BTreeMap;

pub struct Source { pub id: String, pub url: String }
pub struct Diagnostic { pub source_id: String, pub code: &'static str, pub message: String }
pub enum ActivityKind { Page, Assignment, Folder, Resource, LinkOnly, Label }
pub struct FileReference { pub source: Source, pub owner_id: String, pub label: String }
pub struct Activity {
    pub source: Source, pub title: String, pub kind: ActivityKind,
    pub inline_html: String, pub detail_html: Option<String>,
    pub capture: Option<PathBuf>, pub files: Vec<FileReference>,
}
pub struct Section {
    pub source: Source, pub title: String, pub summary_html: String,
    pub capture_dir: Option<PathBuf>, pub activities: Vec<Activity>,
}
pub struct Course {
    pub source: Source, pub code: String, pub title: String,
    pub input_dir: PathBuf, pub sections: Vec<Section>, pub diagnostics: Vec<Diagnostic>,
}
// Only verified regular local targets enter LinkMap. Values are subject-relative,
// unencoded paths; keys are normalized source identity URLs without fragments.
pub type LinkMap = BTreeMap<String, String>;
pub struct ImportReport {
    pub manifest: PathBuf, pub root_note: Option<String>,
    pub work_items: usize, pub diagnostics: Vec<Diagnostic>,
}
// src/import/moodle.rs
pub fn read_saved_course(html: &Path, code_override: Option<&str>) -> Result<Course, String>;
// src/import/markdown.rs (03-03)
pub fn fragment(html: &str, base_url: &str, note_path: &str, links: &LinkMap)
    -> Result<String, String>;
pub fn relative_link(note_path: &str, target_path: &str, fragment: Option<&str>)
    -> Result<String, String>;
pub fn render_course(course: &Course, note_path: &str, links: &LinkMap)
    -> Result<String, String>;
pub fn render_activity(activity: &Activity, note_path: &str, links: &LinkMap)
    -> Result<String, String>;
pub fn resolve_local_files(course: &Course, destination: &Path, doc: &toml_edit::DocumentMut)
    -> Result<(LinkMap, Vec<Diagnostic>), String>;
pub fn cycle_source_links(course: &Course)
    -> Result<(BTreeMap<String, std::collections::BTreeSet<String>>, Vec<Diagnostic>), String>;
// src/import/mod.rs (03-04)
pub fn import_saved(html: &Path, destination: &Path, code_override: Option<&str>)
    -> Result<ImportReport, String>;
```

Module declarations initially include only implemented modules. 03-03 adds `pub mod markdown`; 03-04 adds orchestration. Do not put unfinished function bodies in production to satisfy compilation.

### Selected-course activity capture policy — owned by 03-01

A sibling activity capture must have an explicit body `course-N` marker matching the selected course, a known main-course `cmid-N`, and compatible page context. Missing course marker rejects that capture with `missing-course-context`, even when its module is known. A contradicted course marker rejects with `foreign-course`; selected course plus unlisted module rejects with `unknown-module`. Do not infer membership from filenames, directory names, navigation links or a download form. Keep the original activity source link and visible diagnostic; no detail/file records from the rejected capture. Tests mutate the same valid activity fixture, independently removing `course-302503`, replacing it with `course-999`, or replacing `cmid-712821` with an unlisted ID.

### Unreferenced local material boundary

FileReference requires an observed sanitized HTTP(S) source URL in accepted educational content. The three referenced lecture PDFs can be imported. `Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf` exists in the supplied tree but has no observed file URL or saved activity capture; preserve it unchanged as unreferenced user material. Do not invent a Moodle URL, FileReference, artifact association or progress row. Same-tree import and the ignored acceptance's recursively copied tree must retain its bytes. A separate import destination receives only referenced uniquely matched files, not this unreferenced PDF. Contextual matching under a verified section applies only to an existing FileReference, never directory-only discovery.

## Identity, work and minimal additive TOML — owned by 03-02

- Shared URL policy for parser, renderer and matcher: parse with reqwest::Url, resolve against verified source context, reject userinfo and non-HTTP(S) targets. Remove query keys `sesskey`, `token`, `wstoken`, `access_token`, `client_secret`, `client_token`, `password`, `signature` and `sig` (case-insensitive) from all persisted/displayed URLs; never log removed values. If removal makes a URL unusable, retain the clean owning activity URL and diagnose `unsafe-source-url`, rather than persist a signed fetch link. Remove fragment only for identity lookup; keep meaningful safe fragment separately for rendering. For known Moodle course/module endpoints identity uses endpoint plus numeric id; for pluginfile identity remove only known `forcedownload` and `time` fields. Other non-secret functional query fields remain. This is saved-link hygiene, not permission to fetch any URL.
- Course key: `moodle:https://moodle.vut.cz:course:302503`.
- Section key: course key + `:section:141188` (actual `data-id`, not ordinal `section-1`). Module key: course key + `:cm:712821`.
- Files: owning module key + `:file:` + normalized full file URL. Do not strip `intro`/`content`, functional paths or arbitrary queries. For Moodle pluginfile identity remove `forcedownload` and cache `time`; retain clean original URL as `source_url` and verified alternatives in `source_urls`.
- A unique contextual physical-file match can associate intro/content aliases under **the same module** with one file work row; select folder-listing content URL as primary on first import, then retain existing identity on reimport. Never deduplicate distinct modules/files by name or bytes alone. Without verified aliases, keep distinct source identities and diagnose unresolved matching. No claim of arbitrary binary rename identity without evidence.
- Root/course notes, section captures, labels, forums/quizzes and generic folder container notes are artifacts/text, not work. Pages/resources are work. A folder whose instructional brief is an assignment (the observed `Zadání 1. domácí úlohy` with submission instructions) yields one brief work, with supporting source files as artifacts, not extra assignment work. Referenced independent PDFs are file work, one per resolved file source, not one item for each intro/content reference or generated folder index. The unreferenced self-study PDF stays user material, not imported work. Do not count the twelve topic-list entries as invented extra tasks.
- Existing manually registered matching paths reuse the existing work row and retain its ID/state rather than create another contributor; attach source metadata only when association is uniquely proven. Otherwise report ambiguity.
- Use current `[[sections]]` / `[[items]]`. Add `source_id`, `source_url`, `source_title` and section `path` in place. Use `kind = 'note'` for page/brief work, `kind = 'file'` for document work. Imported IDs use `moodle-cm-<id>` and `moodle-file-<sequential-id>` allocated once, never manual-N or changed on reimport. New duplicate display titles get a source-ID suffix; existing user titles remain unchanged. Section moves update `section` but preserve item ID, selected artifact path and user data; refuse an unresolved sibling-title conflict before publication.
- Root `[moodle]` records course `source_id`, `source_url`, `source_title`, `root_artifact_id`. No second central database.
- Add `[[artifacts]]`: `id`, `owner_source_id`, optional `work_item_id`, `source_url`, `source_urls` array, `path` only for successful current targets, `status` (`local`, `generated`, `unavailable`, `ambiguous`, `failed`), optional safe `diagnostic`. Owner is a course/module source, not required to be a work item. IDs are allocated once and looked up by source/aliases, not title/path. Keep owner/course consistency and optional item references validated.
- Add `[[artifacts.versions]]`: `path`, `source_baseline`, `rendered_baseline`. Baselines are immutable bytes at safe relative hidden filenames `.fit-upstream-<artifact-id>-<n>.bin` and `.fit-rendered-<artifact-id>-<n>.bin` next to the artifact. Binary artifacts can share one baseline. Exact std byte comparisons replace the research's proposed hash dependency; these are change-detection records, not security digests. Never use DefaultHasher as a durable fingerprint. Missing/corrupt baseline produces a diagnostic and conservative numbered publication, never replacement of current user bytes.
- A source baseline is deterministic sanitized Markdown with original URLs (or original binary bytes), **before local link rewriting**. Rendered baseline is the exact last importer output. Compare both to distinguish upstream changes from changed local link destinations, ignoring local user edits. This prevents repeated new versions when root/activity references acquire version suffixes. Identical incoming baseline/render output preserves even edited tracked notes and leaves manifest bytes unchanged. Snapshot metadata only changes after complete successful publication.
- Retain comments/decor and unknown keys at every edited table/value. `manifest::set_field` is currently private; expose it only `pub(super)` for the storage sibling, or share equivalent decorated setters there. No whole-document serialization to a new schema. Existing manifests without Moodle/artifacts remain valid.

## Storage interfaces — owned by 03-02

```rust
// src/storage/import.rs
pub struct ArtifactInput {
    pub id: String, pub owner_source_id: String, pub work_item_id: Option<String>,
    pub source_url: String, pub source_urls: Vec<String>, pub preferred_path: String,
    pub upstream: Vec<u8>, pub rendered: Vec<u8>, pub reuse_local: Option<PathBuf>,
}
pub struct PublishedArtifact { pub id: String, pub path: Option<String>, pub diagnostics: Vec<crate::import::Diagnostic> }
pub fn upsert_work(doc: &mut toml_edit::DocumentMut, source: &crate::import::Source,
    section_id: &str, title: &str, kind: &str, path: Option<&str>) -> Result<String, String>;
pub fn upsert_section(doc: &mut toml_edit::DocumentMut, section: &crate::import::Section,
    preferred_path: &str) -> Result<String, String>;
pub fn select_artifact_path(subject: &Path, doc: &toml_edit::DocumentMut,
    artifact_id: &str, preferred_path: &str, needs_version: bool,
    reserved: &std::collections::BTreeSet<String>) -> Result<String, String>;
pub fn publish_artifact(subject: &Path, doc: &mut toml_edit::DocumentMut,
    input: &ArtifactInput) -> Result<PublishedArtifact, String>;
pub fn validate_metadata(subject: &Path, doc: &toml_edit::DocumentMut) -> Result<(), String>;
```

`publish_artifact` updates only a provisional in-memory document. Caller commits it through existing checked manifest writes after validating progress. Individual artifact errors become a returned diagnostic with no false path; invalid metadata/path or changed manifest is a fatal error. No transaction/locking claim beyond current single-writer contract.

`select_artifact_path` is read-only: retain current tracked path for unchanged/missing restoration, or allocate next free numbered sibling for first collision/changed existing artifact, excluding the caller's reserved set. Caller puts that final selection into ArtifactInput.preferred_path. Publication honors a free selected path, rechecks no-clobber, and reports the actual selected path if a new collision forces another number. This separates path allocation from rendering without inventing a successful target before publication. The caller rerenders dependent consumers against actual successes. Tests may call publish_artifact directly with nominal preferred_path; it must still implement collision/version safeguards.

## Publication/link order — owned by 03-04

Read/validate main course and destination manifest completely before any output. Resolve existing local files and publish copied binaries first. For same input/destination temp copies, reuse existing regular files without rewriting them. For a separate destination, copy successfully matched input bytes to mirrored paths with no-clobber publication; never emit a relative path outside the destination.

Allocate imported sections independently of manual `workspace::slug`: retain safe Unicode letters and readable spaces, remove controls and separators, reject dot/parent components, bound each component to 120 UTF-8 bytes at character boundaries, append source ID for empty/colliding names. Prefer uniquely verified existing section/activity capture directories when input equals destination; preserve tracked paths across title changes. Homework underscore directory need not be renamed. New activity note defaults to its directory's `index.md`; root defaults `<CODE>.md`.

Build links from successful regular targets only; add stable explicit anchors for known section/module content and preserve fragments only if the target anchor is known. Determine cycle policy before path allocation on EVERY import, independent of previous files, versions or successful targets. Build a finite directed graph of the root and accepted generated activity notes from the exact links rendering will emit, including composed root-to-detail links, links in educational fragments and source aliases/known anchors mapping to those notes. Normalize URLs consistently with LinkMap; collapse section/module aliases to their actual target note. A self-edge is a cycle. Using a small std-only traversal (pairwise reachability suffices at the capture bound) or SCC routine, identify edges within a cyclic component. Retain the sanitized original source URL on EVERY intra-cycle edge, including self-edges, forever while that source graph is unchanged; emit deterministic `cyclic-note-link` diagnostics with safe consumer/target context. Never promote those edges to local links merely because old targets now exist.

`cycle_source_links(course)` returns consumer canonical source URL -> set of normalized target URLs to keep online, including every target alias for a blocked edge, plus sorted diagnostics. It depends only on accepted source content and generated-note ownership, not destination state. For each note, 03-04 clones the success-only LinkMap and removes that consumer's blocked keys before calling the unchanged fragment/render signatures. Explicitly composed activity links must consult the same filtered map. All-source upstream baseline rendering uses an empty map as before. 03-03 owns graph extraction/policy and renderer tests; 03-04 owns applying it for every publication/reimport. No graph dependency, framework or generic transaction system.

Removing intra-cycle edges leaves an acyclic dependency graph. Localize acyclic edges whenever their target is successfully published or verified; do not impose permanent root-online fallback. Allocate each candidate path once per import, propagate changed rendered baselines through that DAG, and publish targets before consumers (activity notes before root when the DAG permits, not an unconditional root-last rule). Render consumers against actual successful final paths, including any publication collision adjustment. On failure, rerender dependent notes with source links, retaining previously verified usable artifacts where possible. No note advertises an unsuccessful target. With unchanged source graph, first import -> identical repeat and upstream change -> identical repeat each preserve exact tree/manifest bytes on the identical repeat, without further versions.

Pre-existing untracked files, even empty root Markdown or byte-identical orphan output, are never adopted as importer-owned Markdown. Allocate a numbered sibling. Old versions/baselines remain tracked and are not new work. Retry after an interrupted manifest commit preserves orphan files and uses collision allocation without duplicate source work; never deletes/adopts an untracked note on guessed ownership.
