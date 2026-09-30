# Phase 2: Weighted progress and subtasks - Pattern Map

**Mapped:** 2026-09-30
**Files analyzed:** 7 scoped files/artifacts (six existing Rust files, one runtime preference filename)
**Analogs found:** 6 / 7 at file-role level; recursive rollup and nested selection have no existing implementation.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|---|---|---|---|---|
| `src/storage/manifest.rs` | model / storage service | recursive transform, CRUD, file-I/O | `src/storage/manifest.rs` (flat items, checked writes) | role-match; recursion is new |
| `src/cli.rs` | controller / CLI route | request-response, file-I/O | `src/cli.rs` (subject dispatch, rate/done/list) | role-match; hierarchical selection is new |
| `src/storage/workspace.rs` | config / storage utility | file-I/O | `src/storage/workspace.rs` (legacy preference implementation) | exact for preference logic |
| `.fpt.toml` (runtime-created, **not** a repository template or subject manifest) | config | file-I/O | `src/storage/workspace.rs` (writes `last_semester`) | role-match; do not read the legacy file as an analog |
| `src/storage/discovery.rs` (conditional: only if nested `path` is supported) | utility | recursive file-I/O | `src/storage/discovery.rs` (top-level status + recursive disk scan) | role-match |
| `tests/manifest_roundtrip.rs` | test | file-I/O, transform | `tests/manifest_roundtrip.rs` (comment/conflict/invalid-input fixtures) | exact test harness; nested fixtures new |
| `tests/local_cli.rs` | test | request-response, file-I/O | `tests/local_cli.rs` (real process and shell fixtures) | exact test harness; progress assertions new |

No new Rust module is explicitly required by the context/research. Keep domain rollup in the manifest layer and CLI presentation in the CLI unless a focused extraction is justified. `src/legacy_tui_main.rs` is out of scope. Runtime `<CODE>.toml` remains the subject's authoritative artifact; its schema and bars change through `manifest.rs`, not a second config file.

## Pattern Assignments

### `src/storage/manifest.rs` (model / storage service, recursive transform + CRUD + file-I/O)

**Analog:** `src/storage/manifest.rs` (existing flat `[[items]]` schema). Copy the editable-document and in-place mutation conventions, **not** the flat-only selection algorithm.

**Imports and new-document shape** (`src/storage/manifest.rs:1-16`):
```rust
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, Value, value};

pub fn new_subject(code: &str, title: &str) -> DocumentMut {
    let mut doc = DocumentMut::new();
    doc["code"] = value(code);
    doc["title"] = value(title);
    doc["sections"] = Item::ArrayOfTables(ArrayOfTables::new());
    doc["items"] = Item::ArrayOfTables(ArrayOfTables::new());
    doc
}
```

**Parse/validate before mutation** (`src/storage/manifest.rs:19-41,44-51`):
```rust
let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
let text = std::str::from_utf8(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
let mut doc = text.parse::<DocumentMut>()
    .map_err(|e| format!("{}: {e}", path.display()))?;
// Existing rating validation preserves None versus Some(0) and permits hand-edited >10:
match entry.get("rating") {
    None => Ok(None),
    Some(v) => match v.as_integer() {
        Some(n) if n >= 0 => Ok(Some(n)),
        _ => Err("rating must be a nonnegative integer".into()),
    },
}
```
Extend validation into descendants (wrong `subtasks` type, invalid `done`/rating, sibling duplicate titles), without making old minimal items invalid on unrelated operations (see `tests/local_cli.rs:545-574,1055-1079`).

**In-place edits preserving comments** (`src/storage/manifest.rs:70-99,120-133,149-179`):
```rust
fn set_field(entry: &mut Table, key: &str, replacement: Value) {
    if let Some(old) = entry.get_mut(key).and_then(Item::as_value_mut) {
        let decor = old.decor().clone();
        let mut replacement = replacement;
        *replacement.decor_mut() = decor;
        *old = replacement;
    } else {
        entry[key] = Item::Value(replacement);
    }
}
// Existing table creation: let mut item = Table::new(); item["done"] = value(false); items.push(item);
```
Use on changed leaf fields and derived parent bars; retain an ancestor's hand-written rating even when its children replace its weight. Nested `[[items.subtasks]]` is a **research proposal**, not a proven repository convention: test attachment/ordering/comment retention before depending on it.

**Safe publish/error handling** (`src/storage/manifest.rs:189-245`): `temporary` writes, flushes and syncs a unique temporary file; `Temp::drop` cleans it up; `replace_checked` checks original bytes twice and renames, then syncs the directory. Call only for the selected manifest after complete validation and a serialized-byte change. The existing method does **not** skip identical writes itself, and its compare/rename sequence is **not** an interprocess lock.

### `src/cli.rs` (controller, request-response + file-I/O)

**Analog:** `src/cli.rs` (existing command handler). Keep one-shot and shell behavior aligned.

**Imports, parsing and shell prompts** (`src/cli.rs:1-4,65-86,89-110`):
```rust
use crate::storage::{discovery, manifest, workspace};
// fill_shell_options chooses required flags for add/rate/done and prompts only in shell.
// flags rejects duplicate or odd-length option pairs; allowed rejects unknown flags.
```
Update `HELP` (`src/cli.rs:6-27`), `fill_shell_options`, and `execute`'s allowed flag lists together when adding a subtask command or section/path selector.

**Subject scope, dispatch and atomic command lifecycle** (`src/cli.rs:166-182,281-301,385-401,517-535`):
```rust
let path = selected_manifest(&root, &options)?;
let (mut doc, original) = load_subject(&path)?;
// existing rate branch:
let item = options.get("--item").ok_or("missing --item")?;
let input = options.get("--rating").ok_or("missing --rating")?;
let rating: i64 = input.parse()
    .map_err(|_| "--rating must be an integer from 1 to 10")?;
if !(1..=10).contains(&rating) || !input.bytes().all(|c| c.is_ascii_digit()) {
    return Err("--rating must be an integer from 1 to 10".into());
}
manifest::rate(&mut doc, item, rating)?;
manifest::replace_checked(&path, &original, &doc)?;
println!("{item} rating={rating}");
```
Keep interactive CLI rating input 1..10 while retaining manifest's acceptance of hand-written nonnegative 0 and >10. Existing `--item` accepts IDs: retain compatibility while adding title and section-local numeric paths. `selected_manifest` loads every candidate for identity: refresh/persist **only** after the chosen manifest has been loaded, never during candidate scanning. Errors use `Result<_, String>` and `?`; shell prints per-command errors and continues (`src/cli.rs:259-278`).

**Listing/output analog** (`src/cli.rs:366-383,499-515`):
```rust
for (entry, status) in manifest::entries(&doc, "items")?.iter().zip(statuses) {
    println!(
        "{} {} {} {} {status} rating={} done={}",
        manifest::field(entry, "id")?,
        manifest::field(entry, "section")?,
        manifest::field(entry, "kind")?,
        manifest::field(entry, "title")?,
        manifest::rating(entry)?.map_or_else(|| "unrated".into(), |n| n.to_string()),
        entry.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
    );
}
```
Adapt display to recursively print section-local `1.2.2` numbering, derived parent state/task bars, subject bar and unrated leaf coverage; retain `UNTRACKED` lines (`src/cli.rs:513-515`). `list-subjects` iterates all subjects (`src/cli.rs:366-383`): if adding progress there, calculate in memory; don't write unrelated manifests.

### `src/storage/workspace.rs` and `.fpt.toml` (config, file-I/O)

**Analog:** `src/storage/workspace.rs`, **not** the untracked real `.fit-progress-tracker.toml` (intentionally unread).

**Existing preference data/creation pattern** (`src/storage/workspace.rs:5-50`):
```rust
const PREFERENCE: &str = ".fit-progress-tracker.toml"; // change this constant to .fpt.toml
pub fn last_semester(root: &Path) -> Result<Option<String>, String> {
    let path = root.join(PREFERENCE);
    safe_path(&path)?;
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    // Parse DocumentMut and validate last_semester via semester_parts.
    // ...
}
```
`save_semester` validates the semester before reading a preference, then preserves any existing valid preference document, assigns `doc["last_semester"] = value(selected)`, and calls `manifest::replace_checked` for an existing preference or `manifest::publish_new` for a new one (`src/storage/workspace.rs:26-50`). `cli::shell` calls `save_semester` on selection (`src/cli.rs:218-255`); `dispatch` only reads saved defaults (`src/cli.rs:287-299`). Change the filename only; do not read, migrate, delete or overwrite the legacy file. Keep subject items, ratings and bars out of `.fpt.toml`.

### `src/storage/discovery.rs` (utility, recursive file-I/O; conditional)

**Analog:** `src/storage/discovery.rs` itself. The disk scan is recursive, but tracked-item status is currently flat.

**Safe relative paths and existing status ordering** (`src/storage/discovery.rs:8-20,22-55,58-95`):
```rust
pub fn relative_file(subject: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if relative.is_empty()
        || path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("unsafe relative path: {relative}"));
    }
    let full = subject.join(path);
    workspace::safe_path(&full)?;
    Ok(full)
}
for item in manifest::entries(doc, "items")?.iter() {
    let status = match item.get("path") {
        None => "FILELESS",
        Some(path) => { /* validate via relative_file; TRACKED or MISSING */ }
    };
    statuses.push(status);
}
```
`scan` already recursively enumerates real files while skipping symlinks (`src/storage/discovery.rs:29-53`). If nested tasks can have `path`, extend tracked-path collection/statuses and coordinate with CLI's `zip(statuses)`; otherwise leave this file untouched and render nested fileless tasks in CLI.

### `tests/manifest_roundtrip.rs` (test, file-I/O + transform)

**Analog:** Existing `Fixture`, `TEXT`, and roundtrip/conflict tests in the same file.

**Fixture and byte-preservation pattern** (`tests/manifest_roundtrip.rs:7-25,27-53,56-73`):
```rust
let fixture = Fixture::new(TEXT);
let (mut doc, original) = manifest::load(&fixture.0).unwrap();
manifest::rate(&mut doc, "manual-1", 10).unwrap();
manifest::replace_checked(&fixture.0, &original, &doc).unwrap();
assert_eq!(fs::read_to_string(&fixture.0).unwrap(),
    TEXT.replace("rating = 0 # my weight", "rating = 10 # my weight"));
// Conflicting-editor test writes an external edit and asserts checked replacement fails
// and the external bytes survive (lines 47-53).
```
Add nested AoT ordering/comment fixtures, leaf-only weighting, zero versus absent rating, derived parent state/override transitions and invalid-tree/overflow failures. Assert unchanged original bytes on rejection and unchanged bytes on a second identical derived read. Do not replace the existing minimal/hand-edited compatibility fixtures.

### `tests/local_cli.rs` (test, request-response + file-I/O)

**Analog:** Real binary subprocess and interactive shell tests in the same file.

**Isolated workspace/command helpers** (`tests/local_cli.rs:10-60,666-697`):
```rust
fn cli(root: &Workspace, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root").arg(&root.0).args(args).output().expect("run CLI")
}
fn manual_command(root: &Workspace, command: &str, extra: &[&str]) -> std::process::Output {
    let mut args = vec![command, "--semester", "2026-2027/winter", "--subject", "IZP"];
    args.extend_from_slice(extra);
    cli(root, &args)
}
```

**Preference, shell edit and list/CLI regressions** (`tests/local_cli.rs:62-149,229-283,805-812,903-922,968-1010,1013-1053`): preference tests assert saved semester survives restart, rejects malformed selected preference, and keeps it out of the subject manifest; update **fixture paths and error assertions** from `.fit-progress-tracker.toml` to `.fpt.toml`, add malformed legacy-file isolation without opening the real untracked file. Shell test writes a manifest externally between commands and observes fresh output; use the same pattern to verify lazy recomputation. List tests currently assert byte-for-byte no-write for a missing derived bar (`805-812`, `918`); revise only when an update is necessary, then assert repeat reads are byte-stable. Keep CLI 1..10 versus disk 0/11 boundary tests (`968-1010`), and explicit no-write-on-error tests (`1055-1079`). Add two-subject/section-collision, title/numeric path, first-child inheritance, override, all-zero and not-rated process assertions.

## Shared Patterns

### Selected-subject boundary and file safety
**Source:** `src/cli.rs:166-182,385-397`; `src/storage/workspace.rs:103-130`. **Apply to:** CLI selectors, manifest read/refresh/write, nested linked-file handling. Resolve semester and subject; `safe_path` rejects symlinks/parent traversal. `selected_manifest` scans candidate identities; never refresh other subjects as a side effect.

### Validation and errors
**Source:** `src/storage/manifest.rs:19-51,54-68,101-118`; `src/cli.rs:89-110,517-535`. **Apply to:** recursive item load, target selection, bar calculation, subtask insertion. Use contextual `Result<_, String>` errors and `?`, reject before publishing. `None` rating differs from `Some(0)`; command-entered ratings remain restricted to 1..10. Existing selector fails unless ID is unique; paths must likewise reject ambiguity, not silently select the first item.

### Checked, format-preserving persistence
**Source:** `src/storage/manifest.rs:70-79,182-245`; `tests/manifest_roundtrip.rs:27-73`. **Apply to:** every authoritative field and derived subject/parent bar. Mutate `DocumentMut` in place; preserve existing value decor; compare serialized bytes to original before optional `replace_checked`; do not rebuild whole tables. There is no concurrent-editor locking guarantee.

### Presentation and tests
**Source:** `src/cli.rs:366-383,499-515`; `tests/local_cli.rs:35-60,699-765,903-922`. **Apply to:** subject/task progress output and CLI regression tests. Show untracked files without auto-registration; verify actual subprocess stdout/stderr and exact manifest bytes. There is no authentication or HTTP path in this phase.

## No Analog Found

| File / capability | Role | Data Flow | Gap / planner guidance |
|---|---|---|---|
| `.fpt.toml` file *on disk* | config | file-I/O | No checked-in config sample; create only through existing `workspace::save_semester` on semester selection. Do not inspect the untracked legacy file. |
| Recursive subtree state, leaf-only weighted fold and bars inside `src/storage/manifest.rs` | model / utility | recursive transform | No existing weighted progress walker; use phase research design and new roundtrip tests. Existing `rating` and `set_field` are building blocks, not a finished algorithm. |
| Section-local numbered/title-path selection inside `src/cli.rs`/manifest | controller / model | request-response, transform | Flat ID selection exists only (`manifest.rs:54-68`); define ambiguity rules and test multiple sections/branches. |
| Nested AoT writes and optional nested file statuses | storage / utility | file-I/O | No existing nested TOML writer; verify `toml_edit` output/comment placement with tests. `discovery::statuses` only covers top-level `items`. |

## Metadata

**Analog search scope:** `src/storage/{manifest,workspace,discovery}.rs`, `src/cli.rs`, `tests/{manifest_roundtrip,local_cli}.rs`, `Cargo.toml`; old TUI and import files intentionally excluded.
**Files scanned closely:** 6 Rust files, plus `Cargo.toml`; `.fpt.toml` is runtime-only.
**Pattern extraction date:** 2026-09-30.
**Workspace safety:** Existing unrelated dirty user changes and untracked `.fit-progress-tracker.toml` were not read or modified; `.env` was not read. This pattern map is the sole changed artifact for this task.
