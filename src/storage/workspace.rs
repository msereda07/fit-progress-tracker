use std::fs;
use std::path::{Path, PathBuf};

pub fn semester_parts(semester: &str) -> Result<(&str, &str), String> {
    let (year, term) = semester
        .split_once('/')
        .ok_or("semester must be YYYY-YYYY/winter or YYYY-YYYY/summer")?;
    let (start, end) = year
        .split_once('-')
        .ok_or("academic year must be YYYY-YYYY")?;
    if start.len() != 4
        || end.len() != 4
        || !start.bytes().all(|b| b.is_ascii_digit())
        || !end.bytes().all(|b| b.is_ascii_digit())
        || start.parse::<u32>().unwrap() + 1 != end.parse::<u32>().unwrap()
        || !matches!(term, "winter" | "summer")
    {
        return Err("semester must have consecutive years and winter or summer term".into());
    }
    Ok((year, term))
}

pub fn code(code: &str) -> Result<(), String> {
    if code.is_empty()
        || !code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err("code must be uppercase ASCII letters and digits".into());
    }
    Ok(())
}

pub fn slug(title: &str) -> Result<String, String> {
    let mut result = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            result.push(ch);
        } else if matches!(ch, ' ' | '-' | '_') && !result.ends_with('-') && !result.is_empty() {
            result.push('-');
        } else {
            return Err("title contains unsafe characters".into());
        }
    }
    let result = result.trim_end_matches('-').to_owned();
    if result.is_empty() {
        return Err("title must contain letters or digits".into());
    }
    Ok(result)
}

// Resolve each existing component without following symlinks. This is a single-writer
// safety check, not protection against a concurrent directory replacement.
pub fn safe_path(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err(format!("parent traversal refused: {}", path.display()));
            }
            std::path::Component::CurDir => continue,
            other => current.push(other.as_os_str()),
        }
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!("symlink refused: {}", current.display()));
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(format!("{}: {e}", current.display())),
        }
    }
    Ok(())
}

pub fn ensure_dir(path: &Path) -> Result<(), String> {
    safe_path(path)?;
    fs::create_dir_all(path).map_err(|e| format!("{}: {e}", path.display()))?;
    safe_path(path)
}
