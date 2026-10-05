# Phase 4: Safe re-import — Pattern Map

**Mapped:** 2026-10-05
**Files classified:** 19 existing files + 1 conditional pure helper
**File-level analog coverage:** 19 / 20; existing-file extensions have exact integration analogs, but several new capabilities have no implemented analog.

## Authority and scope

Read `AGENTS.md`, `04-CONTEXT.md`, `04-RESEARCH.md`, `04-VALIDATION.md` and all ten references directly named in Phase 4's canonical-reference block. Phase 4 context is the locked decision source; research types, field names, commands and algorithms are recommendations, not implemented APIs. Phase 3 verification closes authentication acceptance; older PROJECT/context wording does not reopen it.
**D-13 revision:** Read 04-COMPATIBILITY-REVISION.md and canonical 04-02-PLAN.md semantic_contract/persistence_contract. Actual blocked experiment disproves universal legacy Markdown completeness. Typed fresh observation BEFORE sanitizer loss, partial historical retained evidence and bound study-source-v1 sidecars now replace that hypothesis. This map's existing source excerpts remain descriptive; new APIs are still unimplemented. Revised Plan 01 gate pending; no planner Cargo/Git mutation. Standard isolated atomic execution task/SUMMARY commits are authorized, not prohibited by historical planning-only notes.

This map uses current working source, including delivered dirty code, rather than historical commits. Scope: Rust CLI saved refresh and single-course live refresh. No Obsidian implementation, new authentication, public crawler, semester bulk import, dependency installation or broad refactor. No tests were run for this map. Personal data, credentials, browser stores, planning logs, other phases' PLANs and external graph artifacts were not read. Graph tooling was not used because its artifact workflow is outside the permitted scope. Neither project skill discovery path contained a `SKILL.md`.

## File Classification

“Exact” below means the existing file already serves that role/data flow, **not** that Phase 4 behavior exists. Reuse these five pattern families: normalized DOM records, shared publication, TOML mutation/publication, CLI dispatch, owned fixtures.

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `src/import/mod.rs` | model | transform | Current `Course`, `Diagnostic`, `MaterialInput`, `ImportReport` | exact |
| `src/import/moodle.rs` | service / adapter | file-I/O, transform | Current saved scanner and source-bound DOM functions | exact |
| `src/import/live.rs` | service / adapter | request-response, batch | Current `collect_with`, `finish_collection` | exact |
| `src/import/markdown.rs` | utility | transform | Current `fragment`, course/activity renderers | exact |
| `src/import/saved.rs` | service | batch, file-I/O | Current `publish_course` shared saved/live publisher | exact |
| `src/storage/import.rs` | service | CRUD, file-I/O | Current upserts, artifact publisher, metadata validator | exact |
| `src/storage/manifest.rs` | utility | CRUD, file-I/O | Current `load`, `set_field`, `replace_checked`, `resolve` | exact |
| `src/storage/discovery.rs` | utility | file-I/O, transform | Current `relative_file`, `statuses`, `scan` | exact |
| `src/storage/mod.rs` | config / module wiring | transform | Current explicit module declarations | exact |
| `src/cli.rs` | controller | request-response, event-driven | Current `dispatch`, `execute`, selected-subject commands | exact |
| Planned `src/import/refresh.rs` (04-02 owner) | utility | transform | Existing DOM/URL helpers plus pure renderer precedent; typed source projection/partial legacy/codec unimplemented | no full analog |
| `tests/support/mod.rs` | test utility | file-I/O | Current `FixtureDir`, `collection`, `snapshot` | exact |
| `tests/moodle_storage.rs` | test | CRUD, file-I/O | Current collision/edit/version/restore and invalid-metadata cases | exact |
| `tests/moodle_import.rs` | test | request-response, file-I/O | Current real CLI subprocess and snapshot cases | exact |
| `tests/moodle_live_publish.rs` | test | batch, file-I/O | Current shared publisher and failed-live material cases | exact |
| `tests/moodle_live_cli.rs` | test | request-response | Current process-level option rejection | exact |
| `tests/moodle_markdown.rs` | test | transform | Current renderer/link/fragment assertions | exact |
| `tests/moodle_saved.rs` | test | file-I/O, transform | Current saved capture context/ambiguity cases | exact |
| `tests/moodle_live_dom.rs` | test | transform | Current source-binding and mutation-isolation cases | exact |
| `tests/moodle_live.rs` | test | transform | Current selected-source traversal registry case | exact |

Sanitized full/shallow/empty/truncated fixture additions belong under `tests/fixtures/moodle/`; exact filenames remain planner choices. Internal `#[cfg(test)]` modules in `live.rs`, `saved.rs`, and `cli.rs` are part of their owning files, not additional files. `Cargo.toml` was inspected as stack context, not assigned for modification. `tests/browser_session.rs` is historical acceptance context, not a Phase 4 implementation target; do not reopen real-browser proof.

## Pattern Assignments

### `src/import/mod.rs` — normalized records, not a synchronization framework

**Analog:** same file, lines 9–81. Imports use standard maps/paths and concrete records. Existing source identity is a string ID + URL (lines 12–16); file records retain `owner_id` (32–37). Preserve that identity/ownership distinction when adding evidence.

**Current API excerpt** (lines 57–81):

```rust
#[derive(Debug, Clone)]
pub struct Course {
    pub source: Source,
    pub code: String,
    pub title: String,
    pub input_dir: Option<PathBuf>,
    pub direct_files: BTreeMap<String, Vec<FileReference>>,
    pub sections: Vec<Section>,
    pub diagnostics: Vec<Diagnostic>,
}
pub type LinkMap = BTreeMap<String, String>;
#[derive(Clone, Copy)]
pub enum MaterialInput<'a> {
    Saved,
    Live(&'a [MaterialResult]),
}
pub struct MaterialResult {
    pub reference: FileReference,
    pub staged: Result<http::StagedFile, http::LiveError>,
}
pub struct ImportReport {
    pub manifest: PathBuf,
    pub root_note: Option<String>,
    pub work_items: usize,
    pub diagnostics: Vec<Diagnostic>,
}
```

**Integration:** additive adapter-produced observations and shared report outcomes fit here. `work_items` is total retained work, not additions. Coverage/events/provenance enums in research do not exist. Update affected literals narrowly; do not present research sketches as imports available today.

### `src/import/moodle.rs` — source-bound DOM and positive observations

**Analog/imports:** same file, lines 1–8: `super::*`, `workspace`, `reqwest::Url`, `scraper::{ElementRef, Html, Selector}`, ordered maps/sets, filesystem and bounded reads.

**Current signatures:**

```rust
// 300
pub fn read_saved_course(html: &Path, code_override: Option<&str>) -> Result<Course, String>
// 408–412
pub fn read_course_html(html: &str, source_url: &str, code: Option<&str>) -> Result<Course, String>
// 592–596
pub fn apply_activity_html(course: &mut Course, source_url: &str, html: &str) -> Result<(), String>
// 675
pub fn apply_section_html(course: &mut Course, source_url: &str, html: &str) -> Result<(), String>
```

Signatures are transcribed without bodies; these are current, not proposed.

**Copy the activity guard** (lines 612–632):

```rust
let cid = marker(doc, "course-").ok_or("missing-course-context")?;
if cid != course_id {
    return Err("foreign-course".into());
}
let key = url_key(source_url);
let activity = course
    .sections
    .iter_mut()
    .flat_map(|s| &mut s.activities)
    .find(|a| url_key(&a.source.url) == key)
    .ok_or("unknown-module")?;
let parsed = Url::parse(source_url).map_err(|_| "unknown-module")?;
if !type_matches(&activity.kind, parsed.path()) {
    return Err("invalid-activity-type".into());
}
let module = endpoint_id(source_url, parsed.path()).ok_or("unknown-module")?;
if activity.source.id.rsplit(':').next() != Some(module.as_str())
    || marker(doc, "cmid-").as_deref() != Some(&module)
{
    return Err("module-id-mismatch".into());
}
```

Body page-type checking also occurs at 633–648. Section application checks origin/course/known section (683–695), clones the section (696), validates modules, and commits only at 743–744. Preserve this validate-before-commit structure when admitting new rows from a verified full section; today's code rejects unknown modules at 739–740.

**Positive file identity excerpt** (184–191):

```rust
Some(FileReference {
    source: Source {
        id: format!("{}:file:{key}", owner.id),
        url,
    },
    owner_id: owner.id.clone(),
    label: text(a),
})
```

**Evidence boundary:** observe accepted root/inline sources before detail downloads. Files currently union inline/detail at 661–670; direct-summary ownership/dedup occurs at 217–254. Capture exact surface membership before those unions erase it. Parser success proves identity, **not completeness**: one section suffices (431–437), duplicate IDs are silently skipped (468–499), accepted details may be empty (649–671). Saved section captures currently supply only directory provenance (354–364); omitted detail silently continues (378–380). No existing negative-evidence certification can be copied.

**Errors/validation:** retain static context codes, `clean_url` (33–65), numeric endpoint validation (198–215), 10 MiB HTML bound (100–112, 413–416), and scanner limits/symlink avoidance (271–298). `url_key` deliberately drops fragments (67–99); it is an identity key, not a complete meaningful-link comparator. Do not infer absence from scanner completion or `Some("")`.

### `src/import/live.rs` — retain partial outcomes after valid root

**Analog/imports:** lines 1–12 reuse browser/session and shared storage, `VecDeque` BFS, ordered maps/sets. Auth remains `MoodleSession` plus owned browser; no new auth layer.

**Current seam:** `collect_course` (67–79) delegates to `pub(crate) async fn collect_with(session: &mut MoodleSession, target: &CourseTarget, code: Option<&str>, limits: &Limits, stage: &mut OwnedStage, refresh: impl FnMut(&[Url]) -> Result<Option<Arc<Jar>>, LiveError>) -> Result<LiveCollection, LiveError>` (80–87). Existing collection has course/materials/protected count/truncation/expiry only (14–20).

**Copy root verification and partial-page handling** (91–93; 146–158):

```rust
let root = session.page(&target.url).await?;
verify_course_document(&root, target)?;
// read_course_html then binds the accepted root to root.source_url.
```

```rust
let page = match session.page(&parsed).await {
    Ok(p) => p,
    Err(e) => {
        course
            .diagnostics
            .push(diagnostic(&key, "page-failed", e.to_string()));
        if expiry(e) {
            access_expired = true;
            break;
        }
        continue;
    }
};
```

Registry traversal (21–55) only follows known selected-source useful pages. Identity redirect check (159–166) and accepted context application (167–184) precede following links. Preserve independently accepted observations when later pages fail. Depth-limit (118–124), budget (126–131), cookie refresh failure (135–144), rejected context and download results (202–255) are distinct places to attach explicit unverified evidence; diagnostic text/global booleans are not certification.

**Partial-publication pattern** (312–320, 378–386):

```rust
pub(crate) fn finish_collection(
    collection: &LiveCollection,
    destination: &Path,
) -> Result<ImportReport, String> {
    let report = super::saved::publish_course(
        &collection.course,
        destination,
        MaterialInput::Live(&collection.materials),
    )?;
```

```rust
if published.is_empty() || failures > 0 || collection.truncated || collection.access_expired {
    return Err(format!(
        "partial live import retained at {}; protected_published={} failures={}",
        report.manifest.display(),
        published.len(),
        failures
    ));
}
Ok(report)
```

Current printing occurs before this error (363–377), whereas CLI `?` loses the report afterwards. Place the shared durable refresh summary before that partial error, once; retain protected publication checks (321–343). Failure tally at 344–362 combines material and diagnostic counts: Phase 4 needs explicit source+stage deduplication, not blind reuse. Cleanup combines original and owned-resource cleanup failures (435–462); preserve it on every outcome. No real login is needed for fixtures.

### `src/import/markdown.rs` and conditional pure helper — study transforms

**Analog/imports:** `markdown.rs:1–9` uses shared records, sanitized Moodle URLs/DOM, standard collections and storage for existing file matching. Pure helper precedent: `relative_link(...)->Result<String,String>` (42–72), renderer functions (297–379), bounded-by-input cycle traversal (431–474). Do not copy filesystem imports into a new pure module unless needed.

**Copy sanitized conversion** (297–315):

```rust
pub fn fragment(
    html: &str,
    base_url: &str,
    note_path: &str,
    links: &LinkMap,
) -> Result<String, String> {
    let doc = Html::parse_fragment(html);
    let safe = children(doc.root_element(), base_url, note_path, links)?;
    let options = htmd::options::Options {
        ol_number_spacing: 1,
        ul_bullet_spacing: 1,
        bullet_list_marker: htmd::options::BulletListMarker::Dash,
        ..Default::default()
    };
    htmd::HtmlToMarkdown::builder()
        .options(options)
        .build()
        .convert(&safe)
        .map_err(|e| e.to_string())
}
```

Current signatures: `render_course(&Course, &str, &LinkMap) -> Result<String,String>` (331); `render_activity(&Activity, &str, &LinkMap) -> Result<String,String>` (359–363). Generated scaffolding contains `section-*`/`cm-*` anchors and titles (331–378). Only renderer-owned organisation scaffolding is eligible for removal from upstream semantics; user headings/code/link fragments remain study content. Sanitizer drops account/control tags (179–199), validates anchors/images (222–251), preserves supported code/table/list tags (253–295).

**Revised gap/ownership:** 04-01 test-only spike uses actual emitted collision/loss AND actual fresh Course/Activity source fragments/kind. 04-02 refresh.rs owns observe_note/project_legacy/compare_known/compare_legacy, exact typed tokens and bound TOML codec. Decode historical evidence before comparison, never derive old kind from incoming/personally editable item kind. Fresh projection uses scraper selected fragments BEFORE children/element/htmd, retaining code language/exact descendant text and authored id/a[name]/payload ordering. Generated headings/anchors are separate organisation; current sanitizer only retains ol.start generically. Historical Markdown evidence remains partial; equality of partial data Unknown, aligned invariant text/target differences Changed. Diffs are display only, same-display attribute change needs version-bound explanation. No new parser/diff/hash dependency or raw auth DOM approved. Full profile/bounds in canonical 04-02 contract.

### `src/import/saved.rs` — one shared refresh orchestration

**Analog/imports** (1–7):

```rust
use super::*;
use super::{markdown as md, moodle};
use crate::storage::{discovery, import as store, manifest, workspace};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use toml_edit::{DocumentMut, Item, Table};
```

**Current entry points** (206–218):

```rust
pub fn import_saved(
    html: &Path,
    destination: &Path,
    code_override: Option<&str>,
) -> Result<ImportReport, String> {
    let course = moodle::read_saved_course(html, code_override)?;
    publish_course(&course, destination, MaterialInput::Saved)
}
pub fn publish_course(
    course: &Course,
    destination: &Path,
    materials: MaterialInput<'_>,
) -> Result<ImportReport, String> {
```

Copy load/snapshot before mutations (238–257), validate selected course and destination before writes, and preserve primary work identity through verified owner-bound alias grouping (361–436). Multiple existing work rows cannot be silently merged (399–411). Snapshot prior upstream title/association **before** calls at 270–272/326/upsert_work overwrite that information.
D-13 additionally freezes original validated doc for assess_artifact history loading before ANY alias/URL/kind/title association update. Incoming source evidence is separate, never enriches historical transport/kind proof. observe_note uses NoteInput::Root/Activity and explicit authority before render; no Markdown-only project_generated. Plan 02 defines authority enum/signatures; 04/11 later provide/wire independent owner keys. RetainedBaseline/RetainedIncomplete never new source semantics.

**Material provenance precedent** (75–103): private `BytesSource::{File,Baselines,Live}` and `Pending` load only one binary at publication time. `trusted_materials` (105–163) rejects fabricated captures, unobserved/mismatched references, duplicate source material and foreign/changed stages. Saved fallback at 438–459 never treats tracked edited destination bytes as upstream; `Baselines` at 513–519 is retention, not a new remote observation. Add explicit provenance without allowing forged `StagedFile` construction.

**Two render planes** (731–736):

```rust
note.input.upstream = render(&note, &course, &note.input.preferred_path, &LinkMap::new())?;
let current = store::artifact(&doc, &note.input.id)
    .and_then(|t| store::get(t, "path"))
    .unwrap_or(&note.input.preferred_path)
    .to_owned();
note.input.rendered = render(&note, &course, &current, &map)?;
```

Upstream note bytes are sanitized generated Markdown, **not raw HTML**. Path selection/rerender follows at 737–747. Final successful/retained publication paths update links (699–708, 747–763); dependency-first notes and online cycle edges (665–673, 710–764) must survive new classification. Retain unavailable detail links (307–317), but do not infer complete old content from that alone. Partial root content needs an explicit preserve/composite decision; shorter incoming aggregates are not deletion proof.

**Copy final durable outcome** (766–780):

```rust
store::validate_metadata(&destination, &doc)?;
manifest::refresh_progress(&mut doc)?;
let bytes = doc.to_string();
match original {
    Some(old) if old == bytes.as_bytes() => (),
    Some(old) => manifest::replace_checked(&manifest_path, &old, &doc)
        .map_err(|e| format!("{e}; published files preserved, retry import"))?,
    None => manifest::publish_new(&manifest_path, &doc)?,
}
Ok(ImportReport {
    manifest: manifest_path,
    root_note,
    work_items: manifest::entries(&doc, "items")?.len(),
    diagnostics,
})
```

Reconcile certified scopes and append reviews before final checked save, after required publications succeed. No files/TOML transaction promise; preserve orphan bytes on failure. Known repeat exact; first lossy legacy Unknown status may reconcile once, subsequent Unknown repeat exact. Candidates/ack/repetition never promote success; no timestamps/eager migration.

### `src/storage/import.rs` — stable work, no-clobber history, additive metadata

**Analog/imports:** lines 1–7 use storage siblings, shared `Diagnostic/Section/Source`, ordered maps/sets and `toml_edit` tables. String mutations delegate to manifest preservation helpers (9–22).

**Current signatures:** `upsert_section(&mut DocumentMut, &Section, &str) -> Result<String,String>` (47–51); `upsert_work(&mut DocumentMut, &Source, &str, &str, &str, Option<&str>) -> Result<String,String>` (86–93); `publish_artifact(&Path, &mut DocumentMut, &ArtifactInput) -> Result<PublishedArtifact,String>` (296–300); `record_failure(&mut DocumentMut, &ArtifactInput, &str, &str) -> Result<(),String>` (267–272); `validate_metadata(&Path, &DocumentMut) -> Result<(),String>` (566).

`ArtifactInput` currently has ID/owner/optional work ID/source URL/aliases/preferred path/upstream bytes/rendered bytes/optional reuse path (184–194). `PublishedArtifact` has only ID/optional path/diagnostics (195–199). No classification or review fields currently exist.

**Personal-state preservation excerpt** (124–137):

```rust
let t = entries.get_mut(index).unwrap();
for (k, v) in [
    ("source_id", source.id.as_str()),
    ("source_url", source.url.as_str()),
    ("source_title", title),
] {
    set(t, k, v);
}
// Personal titles/kinds/state remain authoritative; source_title is informational.
set(t, "section", section_id);
if let Some(path) = path {
    set(t, "path", path);
}
return Ok(manifest::field(t, "id")?.into());
```

**Do not copy blindly:** current code unconditionally changes logical section and errors on personal-title collisions (113–133). Phase 4 must compare previous source association against current manual association first. Existing section upsert retains title/path (47–85). Changed publication should use the tracked directory/stem, not renamed source labels; current selection uses incoming preferred path (208–247) and reuses a deleted current slot even for a changed source (217–219). Test restore-old-baseline + numbered-new-content explicitly.

**Provisional publication pattern** (360–365; 437–462):

```rust
let mut provisional = doc.clone();
let write_result = (|| -> Result<(), String> {
    if !reuse {
        manifest::publish_bytes(&full, &i.rendered)?;
    }
    let entries = tables(&mut provisional, "artifacts")?;
```

```rust
match write_result {
    Ok(()) => {
        *doc = provisional;
        Ok(PublishedArtifact {
            id: i.id.clone(),
            path: Some(path),
            diagnostics: vec![],
        })
    }
    Err(e) => {
        record_failure(
            doc,
            i,
            "failed",
            "artifact publication failed; preserve files and retry",
        )?;
        let old = current.filter(|p| regular(subject, p).unwrap_or(false));
        Ok(PublishedArtifact {
            id: i.id.clone(),
            path: old,
            diagnostics: vec![Diagnostic {
                source_id: i.owner_source_id.clone(),
                code: "publication-failed",
                message: e,
            }],
        })
    }
}
```

Baseline allocation/publish/history are at 372–412: `.fit-upstream-<id>-<n>.bin`, optional separate `.fit-rendered-*`, collision loop and immutable version rows. Add semantic sidecars using the same path validation/no-clobber mechanism; never overwrite old baselines to migrate. Reviews advance only after successful changed publication; failure retaining an old path does not prove incoming publication succeeded.
D-13 sidecar .fit-semantic-ID-N.bin is canonical UTF-8 TOML study-source-v1 with artifact_id/owner_source_id/semantic_kind/publication_ref binding. Position in versions, not suffix, is version N. validate/load against frozen original metadata before comparing; codec/ownership bounds and reason enums exactly 04-02. Complete fresh version sidecar supports subsequent Same/Changed; absent/corrupt/foreign/future evidence Unknown with frozen success and separate candidate; candidate→candidate comparison dedups only, never baseline adoption. study-v1 is partial historical encoding, no relabeling. Personal kind/hand-added source_kind is not history. Exact local rendered bytes remain independent evidence.

**Gap:** `artifact_unchanged` (252–265) checks BOTH source and rendered byte equality and silently returns false on failed baseline reads. It is not a semantic/content/local-edit assessment. Exact rendered baseline versus local bytes must remain separate from upstream semantics and render/link repairs. Do not clear persistent pending reviews when ordinary transfer status clears (309–335).

**Metadata validation:** extend existing structural checks at 566–667: unique sources/IDs, course owner, safe primary/alias URLs, enum status, optional work reference, current/history paths. Source aliases are owner-bound (29–46, 619–654). Optional new fields require explicit presence/type/enum/reference validation; `get` alone converts wrong types to absence and is insufficient. Legacy missing fields remain valid; unrelated hand-added keys survive. Missing-source and review status must not replace delivery `status` or participate in progress folding.

### `src/storage/manifest.rs` — checked mutations and fresh authoritative loads

**Analog/imports:** same file, lines 1–8 (`toml_edit`, filesystem, unique temporary files). `load(&Path) -> Result<(DocumentMut,Vec<u8>),String>` (21–58) parses with path/location diagnostics, validates nested state, then calls import metadata validation. Every review/list/ack command must use this load path.

**Copy field decoration preservation** (283–301):

```rust
pub(super) fn set_field(entry: &mut Table, key: &str, replacement: Value) {
    let unchanged = entry.get(key).is_some_and(|old| match &replacement {
        Value::String(v) => old.as_str() == Some(v.value()),
        Value::Integer(v) => old.as_integer() == Some(*v.value()),
        Value::Boolean(v) => old.as_bool() == Some(*v.value()),
        _ => false,
    });
    if unchanged {
        return;
    }
    if let Some(old) = entry.get_mut(key).and_then(Item::as_value_mut) {
        let decor = old.decor().clone();
        let mut replacement = replacement;
        *replacement.decor_mut() = decor;
        *old = replacement;
    } else {
        entry[key] = Item::Value(replacement);
    }
}
```

**No-clobber publication excerpt** (716–724):

```rust
pub(super) fn publish_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    super::workspace::safe_path(path)?;
    let temp = temporary(path, bytes)?;
    // hard_link is an atomic no-clobber publish on the same filesystem.
    fs::hard_link(&temp.0, path).map_err(|e| format!("{}: {e}", path.display()))?;
    File::open(path.parent().unwrap())
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("{}: {e}", path.display()))
}
```

`temporary` uses `create_new`, flush/sync and Drop cleanup (676–710). `replace_checked(&Path, &[u8], &DocumentMut) -> Result<(),String>` compares original bytes twice before rename (729–743). This is a documented single-writer check, not an interprocess lock or multi-file transaction.

**Target resolution:** `resolve(&DocumentMut, Option<&str>, &str) -> Result<Vec<usize>,String>` (121–221) handles stable IDs/title paths/numeric section-local paths and rejects ambiguity. Validate that imported-review work is a top-level source-linked target before mutating; do not accidentally acknowledge nested manual children. Existing mutators resolve/validate before editing (450–462, 469–507); new bulk review targeting must validate its whole eligible set before mutation.

`refresh_progress` (411–424) derives from all item leaves; `fold` (354–388) honors nested overrides and ratings including zero/>10. Source absence/ack must not change this arithmetic or delete retained work. No need to refactor the progress engine.

### `src/storage/discovery.rs` and `src/storage/mod.rs`

**Analog:** current discovery functions and four explicit module declarations.

**Copy path guard** (`discovery.rs:8–19`):

```rust
pub fn relative_file(subject: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if relative.is_empty()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("unsafe relative path: {relative}"));
    }
    let full = subject.join(path);
    workspace::safe_path(&full)?;
    Ok(full)
}
```

Current `statuses(&Path, &DocumentMut) -> Result<(Vec<&'static str>,Vec<String>),String>` (58–61) reports filesystem/delivery state; history/baselines are tracked at 96–117. `.fit-*` files are already excluded from untracked scan (46–50). Extend tracked new references if necessary, but do not introduce redundant sidecar scanning. A filesystem `MISSING` is not “missing upstream”; add independent badges in CLI without moving items out of normal sections.

`storage/mod.rs:1–4` is simply `pub mod discovery; pub mod import; pub mod manifest; pub mod workspace;`. It may need **no edit** if all new storage behavior stays in `import.rs`. A conditional import helper belongs in `import/mod.rs`, not automatically here.

### `src/cli.rs` — shared dispatch, target resolution and one summary

**Analog/imports:** lines 1–4 use storage siblings/std filesystem/I/O/paths. `run` (209–226) → `dispatch` (305–329) → `execute` (331–766); shell also calls `dispatch` (298–300). Keep help and both entry routes reachable.

**Copy pair-only parser** (101–114):

```rust
fn flags(args: &[String]) -> Result<std::collections::HashMap<&str, &str>, String> {
    let mut options = std::collections::HashMap::new();
    let mut pairs = args.chunks_exact(2);
    for pair in &mut pairs {
        if !pair[0].starts_with("--")
            || options.insert(pair[0].as_str(), pair[1].as_str()).is_some()
        {
            return Err("invalid or repeated option".into());
        }
    }
    if !pairs.remainder().is_empty() {
        return Err("option requires a value".into());
    }
    Ok(options)
}
```

**Checked command save** (178–188):

```rust
fn save_progress(
    path: &Path,
    doc: &mut toml_edit::DocumentMut,
    original: &[u8],
) -> Result<manifest::Progress, String> {
    let stats = manifest::refresh_progress(doc)?;
    if doc.to_string().as_bytes() != original {
        manifest::replace_checked(path, original, doc)?;
    }
    Ok(stats)
}
```

Current subject commands load freshly after allowed-option checks (558–560), resolve/mutate and save. `selected_manifest` (190–207) rejects duplicate codes; `load_subject` (163–175) assumes a scanned `CODE-title` folder. New explicit `--manifest` mode must use `manifest::load` directly, validate addressing exclusivity and bypass preferences in `dispatch` **before** `last_semester` at 317–325. Import explicit destination bypass (313–316, 442–451) is the closest existing precedent, not existing manifest-addressing support.

List normal rows at 688–731; append independent review/source badges while retaining section numbering, nested display and progress. Do not index `options["--subject"]` in explicit-manifest mode; derive display code from freshly loaded TOML. Per-item targeting should reuse `manifest::resolve`; root/folder/support artifacts require separate explicit artifact/review addressing, not a new completable row.

Saved output currently prints at 452–462. Live success prints at 394–402/432–440 after `?`, while live partial printing is inside `finish_collection`. Coordinate one shared sanitized summary at durable outcome; preserve partial non-success and cleanup. Research command names (`review-updates`, `ack-update`, `--all clean`) are suggestions only; whichever names are planned must respect pair-valued flags.

**Display precedent:** `live.rs:309–311` filters control characters. It is suitable precedent for single-line labels, not direct copying for multiline diffs because it removes line breaks. New safe diff display must retain intended line boundaries while blocking terminal escapes; existing saved diagnostics/list rows are not already comprehensively sanitized.

### Tests — concrete assignments and lifecycle

**Shared imports/lifecycle:** `tests/support/mod.rs:1–28` uses only std, unique temp directory per process/counter, helper writes and Drop cleanup. Existing root derives from `std::env::temp_dir`; executor commands must set `TMPDIR=/tmp/opencode`.

```rust
// tests/support/mod.rs:7–17
pub struct FixtureDir(pub PathBuf);
impl FixtureDir {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "fpt-moodle-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
```

`collection` copies sanitized checked-in HTML and fixture PDF bytes (29–58); `snapshot(&Path) -> BTreeMap<String,Vec<u8>>` recursively captures regular-file bytes (59–80). For Phase 4 build separate input and output fixture roots; existing nested output arrangements are not a safe completeness-test template because the saved scanner can revisit generated/stale captures. Keep Drop cleanup; do not copy the ignored personal acceptance test's `mem::forget`.

| Owning file | Concrete existing pattern to extend | Phase 4 assertions / limits of analog |
|---|---|---|
| `tests/support/mod.rs` | `FixtureDir` 7–28; `collection` 29–58; `snapshot` 59–80 | Fresh isolated fixture trees, snapshots, no shared/personal subjects. Add sanitized inventory variants only. |
| `tests/moodle_storage.rs` | Imports/`ArtifactInput` literal 1–30; preservation 65–92; failure recovery 117–137; symlink/checked-write 138–151 | Current literal is the API seed. Add exact local bytes, immutable baselines, semantic legacy cases, invalid review/scope enums/paths, deleted-old+changed-new, review recurrence. Render-only change currently creates a version; revise classification expectations without losing preservation. |
| `tests/moodle_import.rs` | CLI helper 5–19; hand edits + exact repeat 53–94; independent link checker 169–203; alias identity 205–240; missing saved binary retention 264–274 | Assert exit/stdout/stderr, fresh parsed TOML, stable IDs/state/subtasks, full bytes/history, persistent reviews, clean/conflict ack and missing/return progress. Link checker handles the simple fixture subset, not arbitrary Markdown; extend anchor assertions independently. Do not run ignored personal acceptance at 363–398. |
| `tests/moodle_live_publish.rs` | Shared saved repeat 10–22; failed observed live references 25–75; unobserved rejection 77–102; retained detail link 104–125 | Failed transfer is positive source presence, not missing; retained details cannot be reduced authoritatively; same semantics through both material modes. Successful trusted stage cases are internal `saved.rs`, not forged public values. |
| `tests/moodle_live_cli.rs` | Process helper 1–7; option errors 9–105 | New mutually exclusive addressing, malformed-preference bypass and command reachability. Existing suite mainly covers failures, not successful live pipeline. |
| `tests/moodle_markdown.rs` | Renderer assertions 22–47; sanitized links 49–62; cycles 94–120; meaningful fragments 186–201 | Semantic/legacy spike, code/table/link targets, organisation separation, bounded labeled diffs and controls. Render sanitization does not establish semantic equality. |
| `tests/moodle_saved.rs` | Snapshot read-only 5–46; invalid context table 57–75; ambiguous captures 78–92 | Omitted/invalid/duplicate/shallow/truncated/positively empty scopes; a successful scan is not complete inventory. |
| `tests/moodle_live_dom.rs` | Binding/unchanged-on-error 6–49; selected section 60–94; assignment privacy 96–114; href mismatch isolation 116–140 | Observe before file union; wrong owner/course/module never contributes evidence; conservative full-section additions and per-surface completeness. |
| `tests/moodle_live.rs` | Known-source links 3–22 | No arbitrary same-host links; registry expansion only from verified selected-section DOM, not a public crawler. |

**Copy real subprocess boundary** (`tests/moodle_import.rs:5–19`):

```rust
fn import(input: &Path, destination: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args([
            "--root",
            input.to_str().unwrap(),
            "import-moodle",
            "--html",
            input.join("course.html").to_str().unwrap(),
            "--destination",
            destination.to_str().unwrap(),
        ])
        .stdin(Stdio::null())
        .output()
        .unwrap()
}
```

**Copy byte-preservation oracle** (`tests/moodle_import.rs:77–89`):

```rust
std::fs::write(out.join(&note), b"my annotations").unwrap();
let before = snapshot(&out);
assert!(import(&dir.0, &out).status.success());
assert_eq!(snapshot(&out), before);
dir.write(
    "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
    include_str!("fixtures/moodle/ial-assignment.html").replace("nezasahujte", "neměňte"),
);
assert!(import(&dir.0, &out).status.success());
let changed = snapshot(&out);
assert!(import(&dir.0, &out).status.success());
assert_eq!(snapshot(&out), changed);
assert_eq!(std::fs::read(out.join(&note)).unwrap(), b"my annotations");
```

**Internal live fixture seams:** `live.rs:520–565` builds `http::tests::{Server,reply,runtime,session}`, calls the real `collect_with`, asserts failure then success and depth diagnostics despite `truncated == false`. Expiry tests are at 597–675. `saved.rs:785–880` downloads via the real fixture session before creating `MaterialResult`, then asserts manual collisions, no-op annotations and numbered changes. `cli.rs:865–993` runs collector → `finish_collection` → actual `execute` rate/done and checks TOML. Use these owning modules for trustworthy successful live/partial reporting tests; no production loopback override, auth reset API or fake `StagedFile`. Internal CLI fixture tests exercise the dispatcher/publisher, not a full real browser subprocess.

## Shared Patterns

### Checked TOML mutation, not serialization replacement

Apply `manifest::load`/`set_field`/`replace_checked` and the saved publisher's no-op guard to review/status changes. Validate target set before mutation and new metadata before persistence. Preserve unknown keys, decor, personal fields and nested state. Returning/ack changes source/review facts only; display never acknowledges.

### Identity and ownership, not filenames

Use source IDs, current owner-bound URL aliases and the existing group association before reconciling presence. A positive observation survives failed content/download fetch. A filename/byte match cannot merge unrelated owners; two existing work rows cannot be collapsed. Root/folder/assignment support artifacts remain reviewable without creating additional work.

### Publication and baselines

Use `discovery::relative_file`, safe regular bounded reads (`storage/import.rs:506–536`), no-clobber `publish_bytes`, provisional metadata, and numbered siblings. Exact local-edit detection compares the baseline for that preserved path. Never adopt edited destination bytes as upstream, overwrite baseline migration files, advance review after failed publication, or roll back orphan files destructively. Retained history and pending conflict references outlive subsequent versions.

### Independent observation, coverage, delivery and review planes

Current DOM guards are the source-binding analog, not an absence engine. Record per-surface accepted memberships before aggregates/dedup. Failed/omitted/depth-limited/shallow scopes stay unverified. Complete old-section absence alone cannot prove a movable module vanished; unverified potential destinations block negative evidence. Return clears factual missing automatically; ack never clears it. Progress counts retained leaves regardless of source flags.

### Reporting and errors

Reuse `Result<_,String>` at CLI/storage boundaries and static `LiveError` stage/code rendering in live adapters. Shared summary follows durable persistence, including partial live results before non-success. Sanitize labels/paths/diff controls; no raw authenticated HTML or error debug dumps. Count distinct units explicitly (source/work/artifact/source+stage), not all diagnostics as separate failures. Show outstanding pending attention on unchanged refresh without rewriting content/history.

### Test lifecycle and verification

Add behavior cases before product changes and confirm nonzero selected counts. Compare state/files/output, not mock-call counts or only percentage strings. Require independent rated-leaf numerator/denominator/unrated and nested override preservation. Use `04-VALIDATION.md` commands with `TMPDIR=/tmp/opencode`: semantic/storage, saved/publication/CLI, adapter, internal `--lib should_`, then `--all-targets`. Default ignored tests stay ignored; no `--ignored`, personal collection or real login. These commands are executor instructions, not passing evidence from this map.

## No Analog Found

| Capability / affected files | Closest partial precedent | Why new work is required |
|---|---|---|
| Semantic projection, legacy compatibility and optional pure helper | Sanitized renderer and existing source/rendered baselines | No semantic format/projector/tri-state comparison exists; mandatory spike must precede publisher replacement. |
| Certified negative inventory evidence (`mod`, `moodle`, `live`, `saved`, storage import) | Source-bound DOM, accepted root, traversal diagnostics | No per-surface certification or move-aware absence engine; global success/truncation is insufficient. |
| Durable review/ack/recurrence (`storage/import`, CLI) | Decor-preserving mutators and version rows | No pending review schema, acknowledgement API or root-artifact review target exists. |
| Bounded labeled diff (Markdown/helper/CLI) | Pure transformations and simple single-line safe display | No diff algorithm, resource budget or multiline terminal sanitizer exists. |
| Explicit manifest study addressing (CLI) | Explicit import preference bypass and `manifest::load` | No `--manifest` route; `load_subject` assumes CODE-title. |
| Shared refresh event/report outcomes | `ImportReport` and live printing before partial error | No shared event types/summary printer; planner must choose a minimal ownership seam without losing partial outcomes. |

Use research recommendations for these gaps, with their stated confidence/acceptance boundaries. Names such as `RefreshEvidence`, `ArtifactAssessment`, `ReviewTarget`, `bounded_diff`, `acknowledge_reviews`, `pending_badges`, `source_scopes`, and `semantic_format` are **not existing symbols/schema**. Do not call them until their owning task implements and tests them.

## Integration Pointers for Planning

1. **Compatibility first:** revised 04-01 test-only actual historical Unknown + fresh typed known matrix GREEN before publisher edits. Production parity/codec in 04-02 moodle_storage, no blanket Unknown forward escape.
2. **Evidence at extraction:** add owner-bound observations/coverage to DOM and both adapters; preserve positives across failed detail/file fetches and pass evidence through shared publication.
3. **One durable publisher:** snapshot old metadata before upserts, assess upstream/local/render independently, publish with existing no-clobber guards, reconcile only certified scopes, persist additive review/source facts and validate.
4. **CLI end-to-end:** explicit manifest resolution before preferences, list independent badges, individual/conflict and clean-only bulk acknowledgement, sanitized labeled diffs, summary once before partial live error.
5. **Acceptance:** real saved CLI plus internal trusted live fixtures, separate input/output trees, unchanged snapshots, missing/return stable identities and rated-leaf totals, review restart/recurrence and failure/orphan retry. No auth redesign or dependency assumption.

## Metadata

**Search scope:** explicitly scoped `src/import`, `src/storage`, `src/cli.rs`, existing Moodle suites and support. Analog families were selected from the delivered integration boundaries; no legacy TUI/auth redesign search was needed.

**Source/test files read:** 19 scoped implementation/test files plus `Cargo.toml`; Phase 4 documents, AGENTS and the ten directly named canonical references read separately. Current source excerpts include line numbers and intentionally omit unrelated bodies where marked. Research proposals were never treated as implemented types.

**Pattern extraction date:** 2026-10-05. Source/test execution status: read-only inspection, no fresh build/test evidence. Only this pattern-map file was written.
