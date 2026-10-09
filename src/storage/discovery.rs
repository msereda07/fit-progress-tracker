use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use toml_edit::DocumentMut;

use super::{manifest, workspace};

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

fn scan(
    dir: &Path,
    subject: &Path,
    manifest_name: &str,
    tracked: &HashSet<String>,
    found: &mut Vec<String>,
) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let metadata =
            fs::symlink_metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            scan(&path, subject, manifest_name, tracked, found)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(subject)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            let name = path.file_name().unwrap().to_string_lossy();
            if !tracked.contains(&relative)
                && !(dir == subject && name == manifest_name)
                && !name.starts_with(".fit-")
                && name != ".fit-progress-tracker.toml"
            {
                found.push(relative);
            }
        }
    }
    Ok(())
}

/// Every subject-relative path the manifest accounts for: item paths, item companions,
/// and artifact paths and baselines.
pub fn tracked_paths(doc: &DocumentMut) -> Result<HashSet<String>, String> {
    let mut tracked = HashSet::new();
    for item in manifest::entries(doc, "items")?.iter() {
        if let Some(path) = item.get("path").and_then(toml_edit::Item::as_str) {
            tracked.insert(path.to_owned());
        }
        if let Some(companions) = item.get("companions").and_then(toml_edit::Item::as_array) {
            tracked.extend(
                companions
                    .iter()
                    .filter_map(|c| c.as_str())
                    .map(str::to_owned),
            );
        }
    }
    if let Some(artifacts) = doc
        .get("artifacts")
        .and_then(toml_edit::Item::as_array_of_tables)
    {
        for artifact in artifacts {
            if let Some(path) = artifact.get("path").and_then(toml_edit::Item::as_str) {
                tracked.insert(path.to_owned());
            }
            if let Some(versions) = artifact
                .get("versions")
                .and_then(toml_edit::Item::as_array_of_tables)
            {
                for version in versions {
                    for key in ["path", "source_baseline", "rendered_baseline"] {
                        if let Some(path) = version.get(key).and_then(toml_edit::Item::as_str) {
                            tracked.insert(path.to_owned());
                        }
                    }
                }
            }
        }
    }
    Ok(tracked)
}

pub fn statuses(
    subject: &Path,
    doc: &DocumentMut,
) -> Result<(Vec<&'static str>, Vec<String>), String> {
    let mut statuses = Vec::new();
    for item in manifest::entries(doc, "items")?.iter() {
        let status = match item.get("path") {
            None => doc
                .get("artifacts")
                .and_then(toml_edit::Item::as_array_of_tables)
                .and_then(|a| {
                    a.iter().find(|a| {
                        a.get("work_item_id").and_then(toml_edit::Item::as_str)
                            == item.get("id").and_then(toml_edit::Item::as_str)
                    })
                })
                .and_then(|a| a.get("status").and_then(toml_edit::Item::as_str))
                .map_or("FILELESS", |s| match s {
                    "failed" => "FAILED",
                    "ambiguous" => "AMBIGUOUS",
                    "unavailable" => "UNAVAILABLE",
                    _ => "FILELESS",
                }),
            Some(path) => {
                let relative = path.as_str().ok_or("invalid item path")?;
                let full = relative_file(subject, relative)?;
                match fs::metadata(&full) {
                    Ok(meta) if meta.is_file() => "TRACKED",
                    Ok(_) => "MISSING",
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => "MISSING",
                    Err(e) => return Err(format!("{}: {e}", full.display())),
                }
            }
        };
        statuses.push(status);
    }
    let tracked = tracked_paths(doc)?;
    let mut untracked = Vec::new();
    let code = doc
        .get("code")
        .and_then(|item| item.as_str())
        .ok_or("missing code")?;
    scan(
        subject,
        subject,
        &format!("{code}.toml"),
        &tracked,
        &mut untracked,
    )?;
    untracked.sort();
    Ok((statuses, untracked))
}
