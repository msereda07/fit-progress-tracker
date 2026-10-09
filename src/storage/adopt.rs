//! `adopt`: index an existing folder into a subject manifest without touching user files.
//!
//! Plan mode reads the folder and reports what would be added. Apply mode performs the
//! same computation and then makes exactly one write: it creates `<CODE>.toml`, or
//! appends sections and items to the existing one. Existing manifest content (items,
//! ratings, completion) is never modified, so a repeated apply is a no-op.
use serde_json::{Value as Json, json};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use toml_edit::{Array, DocumentMut, Item, Table, value};

use super::{discovery, manifest, workspace};
use crate::import::sink::{Sink, count_event, phase_event};

const GENERAL: &str = "General";
/// `--base-sha256` value that means "the folder had no manifest when it was planned".
const NO_MANIFEST: &str = "none";

pub struct Request<'a> {
    pub semester: &'a str,
    pub folder: &'a str,
    pub apply: bool,
    pub base_sha256: Option<&'a str>,
    pub code: Option<&'a str>,
    pub title: Option<&'a str>,
}

struct Found {
    section: String,
    path: String,
}

#[derive(Default)]
struct Walk {
    /// Top-level subfolders in natural order.
    top: Vec<String>,
    files: Vec<Found>,
    root_files: bool,
    skipped: Vec<(String, &'static str)>,
}

struct Planned {
    path: String,
    title: String,
    kind: &'static str,
    companions: Vec<String>,
}

#[derive(Default)]
struct Outcome {
    sections: Vec<(String, bool)>,
    items: Vec<Planned>,
    skipped: Vec<(String, &'static str)>,
}

pub fn run(root: &Path, request: &Request, sink: &mut dyn Sink) -> Result<Json, String> {
    let (year, term) = workspace::semester_parts(request.semester)?;
    let semester_dir = root.join(year).join(term);
    let relative = Path::new(request.folder);
    if request.folder.is_empty()
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!(
            "--folder must be a relative path: {}",
            request.folder
        ));
    }
    let folder = root.join(relative);
    workspace::safe_path(&folder)?;
    if !fs::symlink_metadata(&folder).is_ok_and(|m| m.is_dir()) {
        return Err(format!("not a directory: {}", folder.display()));
    }
    if !request.apply && request.base_sha256.is_some() {
        return Err("--base-sha256 requires --apply".into());
    }
    let name = folder
        .file_name()
        .ok_or("--folder has no name")?
        .to_string_lossy()
        .into_owned();
    let placement_ok = folder.parent() == Some(semester_dir.as_path());

    let existing = find_manifest(&folder)?;
    let (mut doc, original) = match &existing {
        Some(path) => {
            let (doc, bytes) = manifest::load(path)?;
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            if doc.get("code").and_then(Item::as_str) != Some(stem.as_ref()) {
                return Err(format!("{}: code must match {stem}", path.display()));
            }
            (Some(doc), Some(bytes))
        }
        None => (None, None),
    };
    let base = original.as_deref().map(sha256_hex);
    if existing.is_some() && (request.code.is_some() || request.title.is_some()) {
        return Err("--code and --title only apply to a folder without a manifest".into());
    }

    // Code and title: the manifest wins, then explicit options, then the folder name.
    let (inferred_code, inferred_title) = infer(&name);
    let (code, title) = match &doc {
        Some(doc) => (
            doc.get("code").and_then(Item::as_str).map(str::to_owned),
            doc.get("title").and_then(Item::as_str).map(str::to_owned),
        ),
        None => (
            request.code.map(str::to_owned).or(inferred_code),
            request
                .title
                .map(|t| t.trim().to_owned())
                .filter(|t| !t.is_empty())
                .or(inferred_title),
        ),
    };
    let mut needs = Vec::new();
    if existing.is_none() {
        if code.is_none() {
            needs.push("code");
        }
        if title.is_none() {
            needs.push("title");
        }
    }
    let manifest_path = match (&existing, &code) {
        (Some(path), _) => Some(path.clone()),
        (None, Some(code)) if request.apply && needs.is_empty() => {
            workspace::code(code)?;
            Some(folder.join(format!("{code}.toml")))
        }
        _ => None,
    };

    if request.apply {
        if !needs.is_empty() {
            return Err(format!(
                "missing {}",
                needs
                    .iter()
                    .map(|n| format!("--{n}"))
                    .collect::<Vec<_>>()
                    .join(" and ")
            ));
        }
        let wanted = request
            .base_sha256
            .ok_or("missing --base-sha256 (use the plan's base_sha256, or none)")?;
        let current = base.as_deref().unwrap_or(NO_MANIFEST);
        if wanted != NO_MANIFEST
            && !(wanted.len() == 64 && wanted.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("--base-sha256 must be 64 hex digits or none".into());
        }
        if !wanted.eq_ignore_ascii_case(current) {
            let target = manifest_path.as_ref().expect("apply has a manifest path");
            return Err(format!("{} changed since read; retry", target.display()));
        }
    }

    let doc_created = doc.is_none();
    let mut working = doc.take().unwrap_or_else(|| {
        manifest::new_subject(
            code.as_deref().unwrap_or(""),
            title.as_deref().unwrap_or(""),
        )
    });
    if doc_created && request.apply {
        let code = code.as_deref().expect("apply has a code");
        workspace::code(code)?;
        if let Some((prefix, _)) = name.split_once('-')
            && workspace::code(prefix).is_ok()
            && prefix != code
        {
            return Err(format!("folder code {prefix} must match --code {code}"));
        }
        if placement_ok {
            refuse_duplicate_code(&semester_dir, &folder, code)?;
        }
    }

    let counts = existing_counts(&working)?;
    sink.event(phase_event("scan"));
    let mut walk = Walk::default();
    let manifest_name = manifest_path
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned());
    walk_dir(&folder, "", None, manifest_name.as_deref(), &mut walk, sink)?;
    sink.event(count_event(
        "scan",
        walk.files.len(),
        Some(walk.files.len()),
    ));

    sink.event(phase_event("index"));
    let outcome = index(&mut working, walk, sink)?;

    let mut added = None;
    let mut final_base = base.clone();
    let mut final_manifest = existing.clone();
    if request.apply {
        let new_sections = outcome.sections.iter().filter(|(_, new)| *new).count();
        added = Some(json!({"sections": new_sections, "items": outcome.items.len()}));
        if doc_created || new_sections > 0 || !outcome.items.is_empty() {
            if sink.cancelled() {
                return Err("adopt: cancelled; stage: index".into());
            }
            sink.event(phase_event("commit"));
            manifest::refresh_progress(&mut working)?;
            let target = manifest_path.as_ref().expect("apply has a manifest path");
            match &original {
                Some(bytes) => manifest::replace_checked(target, bytes, &working)?,
                None => {
                    if fs::symlink_metadata(target).is_ok() {
                        return Err(format!("{} changed since read; retry", target.display()));
                    }
                    manifest::publish_new(target, &working)?;
                }
            }
            sink.event(count_event("commit", 1, Some(1)));
            final_base = Some(sha256_hex(working.to_string().as_bytes()));
            final_manifest = Some(target.clone());
        }
    }

    let mut result = json!({
        "mode": if request.apply { "apply" } else { "plan" },
        "folder": abs(&folder)?,
        "manifest": final_manifest.as_deref().map(abs).transpose()?,
        "base_sha256": final_base,
        "placement": if placement_ok { "ok" } else { "outside-semester" },
        "needs": needs,
        "code": code,
        "title": title,
        "existing": counts,
        "sections": outcome.sections.iter().map(|(title, new)| json!({"title": title, "new": new})).collect::<Vec<_>>(),
        "items": outcome.items.iter().map(|i| json!({
            "path": i.path, "title": i.title, "kind": i.kind, "companions": i.companions,
        })).collect::<Vec<_>>(),
        "skipped": outcome.skipped.iter().map(|(path, reason)| json!({"path": path, "reason": reason})).collect::<Vec<_>>(),
    });
    if !placement_ok {
        result["suggested_path"] = json!(abs(&semester_dir.join(&name))?);
    }
    if let Some(added) = added {
        result["added"] = added;
    }
    Ok(result)
}

fn abs(path: &Path) -> Result<String, String> {
    std::path::absolute(path)
        .map(|p| p.display().to_string())
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// Code and title from `IAL` or `IAL-Some-title`; both are unknown for other names.
fn infer(name: &str) -> (Option<String>, Option<String>) {
    if workspace::code(name).is_ok() {
        return (Some(name.to_owned()), Some(name.to_owned()));
    }
    if let Some((prefix, rest)) = name.split_once('-')
        && workspace::code(prefix).is_ok()
    {
        let title = rest.replace(['-', '_'], " ");
        let title = title.trim();
        let title = if title.is_empty() { prefix } else { title };
        return (Some(prefix.to_owned()), Some(title.to_owned()));
    }
    (None, None)
}

/// The folder's own manifest: exactly one `<CODE>.toml` directly inside it.
fn find_manifest(folder: &Path) -> Result<Option<PathBuf>, String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(folder).map_err(|e| format!("{}: {e}", folder.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let is_subject = path.extension().is_some_and(|ext| ext == "toml")
            && path
                .file_stem()
                .is_some_and(|stem| workspace::code(&stem.to_string_lossy()).is_ok());
        if is_subject {
            workspace::safe_path(&path)?;
            found.push(path);
        }
    }
    found.sort();
    if found.len() > 1 {
        return Err(format!(
            "multiple subject manifests in {}: {} and {}",
            folder.display(),
            found[0].display(),
            found[1].display()
        ));
    }
    Ok(found.pop())
}

fn refuse_duplicate_code(semester_dir: &Path, folder: &Path, code: &str) -> Result<(), String> {
    let Ok(entries) = fs::read_dir(semester_dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let other = entry.path();
        if other != folder && other.join(format!("{code}.toml")).is_file() {
            return Err(format!("subject code already exists: {code}"));
        }
    }
    Ok(())
}

fn existing_counts(doc: &DocumentMut) -> Result<Json, String> {
    let (mut items, mut rated, mut done) = (0, 0, 0);
    for entry in manifest::entries(doc, "items")?.iter() {
        items += 1;
        rated += usize::from(manifest::rating(entry)?.is_some());
        done += usize::from(manifest::completion_state(entry) == "done");
    }
    Ok(json!({"items": items, "rated": rated, "done": done}))
}

fn walk_dir(
    dir: &Path,
    relative: &str,
    top: Option<&str>,
    manifest_name: Option<&str>,
    walk: &mut Walk,
    sink: &mut dyn Sink,
) -> Result<(), String> {
    let join = |name: &str| {
        if relative.is_empty() {
            name.to_owned()
        } else {
            format!("{relative}/{name}")
        }
    };
    let mut names = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        match entry.file_name().into_string() {
            Ok(name) => names.push(name),
            Err(name) => walk
                .skipped
                .push((join(&name.to_string_lossy()), "non-utf8-name")),
        }
    }
    names.sort_by(|a, b| natural(a, b));
    for name in names {
        if sink.cancelled() {
            return Err("adopt: cancelled; stage: scan".into());
        }
        let path = dir.join(&name);
        let rel = join(&name);
        if name.starts_with('.') {
            walk.skipped.push((rel, "hidden"));
            continue;
        }
        let file_type = fs::symlink_metadata(&path)
            .map_err(|e| format!("{}: {e}", path.display()))?
            .file_type();
        if file_type.is_symlink() {
            walk.skipped.push((rel, "symlink"));
        } else if file_type.is_dir() {
            if top.is_none() {
                walk.top.push(name.clone());
            }
            walk_dir(
                &path,
                &rel,
                Some(top.unwrap_or(name.as_str())),
                manifest_name,
                walk,
                sink,
            )?;
        } else if file_type.is_file() {
            if top.is_none() && manifest_name == Some(name.as_str()) {
                continue;
            }
            walk.root_files |= top.is_none();
            walk.files.push(Found {
                section: top.unwrap_or(GENERAL).to_owned(),
                path: rel,
            });
            if walk.files.len() % 100 == 0 {
                sink.event(count_event("scan", walk.files.len(), None));
            }
        } else {
            walk.skipped.push((rel, "not-regular-file"));
        }
    }
    Ok(())
}

fn split_name(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

fn stem_ext(name: &str) -> (&str, &str) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, ext),
        _ => (name, ""),
    }
}

fn index(doc: &mut DocumentMut, walk: Walk, sink: &mut dyn Sink) -> Result<Outcome, String> {
    let tracked = discovery::tracked_paths(doc)?;
    let fresh = |f: &&Found| !tracked.contains(&f.path);

    // X.md + X.pdf in one directory: the Markdown file is the item, the PDF its companion.
    let mut notes = HashSet::new();
    for found in walk.files.iter().filter(fresh) {
        let (dir, name) = split_name(&found.path);
        let (stem, ext) = stem_ext(name);
        if ext.eq_ignore_ascii_case("md") {
            notes.insert((dir.to_owned(), stem.to_owned()));
        }
    }
    let mut companions: HashMap<(String, String), Vec<String>> = HashMap::new();
    let mut absorbed = HashSet::new();
    for found in walk.files.iter().filter(fresh) {
        let (dir, name) = split_name(&found.path);
        let (stem, ext) = stem_ext(name);
        let key = (dir.to_owned(), stem.to_owned());
        if ext.eq_ignore_ascii_case("pdf") && notes.contains(&key) {
            companions.entry(key).or_default().push(found.path.clone());
            absorbed.insert(found.path.clone());
        }
    }

    let mut order = walk.top.clone();
    if walk.root_files && !order.iter().any(|s| s == GENERAL) {
        order.push(GENERAL.to_owned());
    }
    let total = walk
        .files
        .iter()
        .filter(fresh)
        .filter(|f| !absorbed.contains(&f.path))
        .count();
    let mut outcome = Outcome {
        skipped: walk.skipped,
        ..Outcome::default()
    };
    let mut done = 0;
    for section in order {
        let (id, new) = ensure_section(doc, &section)?;
        outcome.sections.push((section.clone(), new));
        let mut used: HashSet<String> = manifest::entries(doc, "items")?
            .iter()
            .filter(|i| i.get("section").and_then(Item::as_str) == Some(id.as_str()))
            .filter_map(|i| i.get("title").and_then(Item::as_str).map(str::to_owned))
            .collect();
        for found in walk.files.iter().filter(|f| f.section == section) {
            if tracked.contains(&found.path) || absorbed.contains(&found.path) {
                continue;
            }
            if sink.cancelled() {
                return Err("adopt: cancelled; stage: index".into());
            }
            let (dir, name) = split_name(&found.path);
            let (stem, ext) = stem_ext(name);
            let title = if !used.contains(stem) {
                stem.to_owned()
            } else if !used.contains(&found.path) {
                found.path.clone()
            } else {
                outcome.skipped.push((found.path.clone(), "title-conflict"));
                continue;
            };
            let is_note = ext.eq_ignore_ascii_case("md");
            let mut extra = if is_note {
                companions
                    .get(&(dir.to_owned(), stem.to_owned()))
                    .cloned()
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            extra.sort_by(|a, b| natural(a, b));
            let kind = if is_note { "note" } else { "file" };
            manifest::add_item(doc, &id, kind, &title, Some(&found.path))?;
            if !extra.is_empty() {
                let items = doc["items"]
                    .as_array_of_tables_mut()
                    .ok_or("invalid or missing [[items]] collection")?;
                let last = items.len() - 1;
                let mut array = Array::new();
                for companion in &extra {
                    array.push(companion.as_str());
                }
                items
                    .get_mut(last)
                    .ok_or("item not found")?
                    .insert("companions", value(array));
            }
            used.insert(title.clone());
            outcome.items.push(Planned {
                path: found.path.clone(),
                title,
                kind,
                companions: extra,
            });
            done += 1;
            if done % 50 == 0 {
                sink.event(count_event("index", done, Some(total)));
            }
        }
    }
    sink.event(count_event("index", done, Some(total)));
    Ok(outcome)
}

/// Reuses a section with this title, else appends one with a unique ASCII id.
fn ensure_section(doc: &mut DocumentMut, title: &str) -> Result<(String, bool), String> {
    let id = {
        let sections = manifest::entries(doc, "sections")?;
        if let Some(existing) = sections
            .iter()
            .find(|s| s.get("title").and_then(Item::as_str) == Some(title))
        {
            return Ok((manifest::field(existing, "id")?.to_owned(), false));
        }
        let ids: HashSet<&str> = sections
            .iter()
            .filter_map(|s| s.get("id").and_then(Item::as_str))
            .collect();
        let base = section_id(title);
        let mut id = base.clone();
        let mut number = 2;
        while ids.contains(id.as_str()) {
            id = format!("{base}-{number}");
            number += 1;
        }
        id
    };
    let mut section = Table::new();
    section["id"] = value(id.as_str());
    section["title"] = value(title);
    doc["sections"]
        .as_array_of_tables_mut()
        .ok_or("invalid or missing [[sections]] collection")?
        .push(section);
    Ok((id, true))
}

fn section_id(title: &str) -> String {
    let lower = |s: String| s.to_ascii_lowercase();
    workspace::slug(title).map(lower).unwrap_or_else(|_| {
        let ascii: String = title
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_'))
            .collect();
        workspace::slug(&ascii)
            .map(lower)
            .unwrap_or_else(|_| "section".into())
    })
}

/// Case-insensitive order where digit runs compare by value ("2" < "10").
fn natural(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let run = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(&c) = chars.peek().filter(|c| c.is_ascii_digit()) {
                        digits.push(c);
                        chars.next();
                    }
                    digits
                };
                let (n, m) = (run(&mut x), run(&mut y));
                let (n, m) = (n.trim_start_matches('0'), m.trim_start_matches('0'));
                match n.len().cmp(&m.len()).then_with(|| n.cmp(m)) {
                    Ordering::Equal => {}
                    other => return other,
                }
            }
            (Some(c), Some(d)) => {
                match c.to_lowercase().cmp(d.to_lowercase()) {
                    Ordering::Equal => {}
                    other => return other,
                }
                x.next();
                y.next();
            }
        }
    }
}

/// SHA-256 (FIPS 180-4) as lowercase hex; the crate has no hashing dependency.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&((data.len() as u64).wrapping_mul(8)).to_be_bytes());
    for block in message.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in block.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let choice = (e & f) ^ (!e & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(choice)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let majority = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(majority);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, add) in state.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *slot = slot.wrapping_add(add);
        }
    }
    state.iter().map(|word| format!("{word:08x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_published_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn natural_order_compares_digit_runs_by_value() {
        let mut names = vec!["10 b", "2 a", "02 c", "Intro", "intro 2"];
        names.sort_by(|a, b| natural(a, b));
        assert_eq!(names, ["2 a", "02 c", "10 b", "Intro", "intro 2"]);
    }
}
