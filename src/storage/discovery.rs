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

pub fn statuses(
    subject: &Path,
    doc: &DocumentMut,
) -> Result<(Vec<&'static str>, Vec<String>), String> {
    let mut tracked = HashSet::new();
    let mut statuses = Vec::new();
    for item in manifest::entries(doc, "items")?.iter() {
        let status = match item.get("path") {
            None => "FILELESS",
            Some(path) => {
                let relative = path.as_str().ok_or("invalid item path")?;
                let full = relative_file(subject, relative)?;
                tracked.insert(relative.to_owned());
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
