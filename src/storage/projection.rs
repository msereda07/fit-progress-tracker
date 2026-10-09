//! Projects manifest study state into `fpt_*` frontmatter keys of subject Markdown notes.
//!
//! The splicer is line based: only top-level `fpt_*` entries are rewritten; every other
//! frontmatter line and the note body are kept byte-identical.
use super::{discovery, manifest};
use std::borrow::Cow;
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use toml_edit::{DocumentMut, Item, Table};

pub const PREFIX: &str = "fpt_";

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ProjectionReport {
    pub written: Vec<String>,
    pub unchanged: usize,
    /// `(subject-relative path, reason)`
    pub skipped: Vec<(String, String)>,
}

struct Entry {
    key: Option<String>,
    start: usize,
    end: usize,
}

struct Front {
    nl: &'static str,
    open_end: usize,
    entries: Vec<Entry>,
    close_start: usize,
    body_start: usize,
}

fn parse(text: &str) -> Result<Option<Front>, &'static str> {
    let (nl, open_end) = if text.starts_with("---\n") {
        ("\n", 4)
    } else if text.starts_with("---\r\n") {
        ("\r\n", 5)
    } else {
        return Ok(None);
    };
    let mut entries: Vec<Entry> = Vec::new();
    let mut offset = open_end;
    for line in text[open_end..].split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        let content = line.trim_end_matches(['\n', '\r']);
        if content == "---" || content == "..." {
            return Ok(Some(Front {
                nl,
                open_end,
                entries,
                close_start: start,
                body_start: offset,
            }));
        }
        if content.trim().is_empty() || content.starts_with('#') {
            entries.push(Entry {
                key: None,
                start,
                end: offset,
            });
        } else if content.starts_with([' ', '\t', '-']) {
            // Indented value or block list item of the previous top-level key.
            entries.last_mut().ok_or("not a flat mapping")?.end = offset;
        } else {
            let (key, rest) = content.split_once(':').ok_or("not a flat mapping")?;
            if key.is_empty()
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                || !(rest.is_empty() || rest.starts_with([' ', '\t']))
            {
                return Err("not a flat mapping");
            }
            entries.push(Entry {
                key: Some(key.to_owned()),
                start,
                end: offset,
            });
        }
    }
    Err("unterminated frontmatter")
}

/// Rewrites the `fpt_*` keys of `text` to exactly `desired` (in place where present,
/// appended otherwise). Non-`fpt_*` lines and the body are preserved byte for byte.
pub fn apply(text: &str, desired: &[(&str, String)]) -> Result<String, &'static str> {
    let Some(front) = parse(text)? else {
        if desired.is_empty() {
            return Ok(text.to_owned());
        }
        let mut out = String::from("---\n");
        for (key, value) in desired {
            out.push_str(&format!("{key}: {value}\n"));
        }
        out.push_str("---\n");
        out.push_str(text);
        return Ok(out);
    };
    let mut block = String::new();
    let mut emitted = HashSet::new();
    let mut removed = false;
    for entry in &front.entries {
        match entry.key.as_deref() {
            Some(key) if key.starts_with(PREFIX) => match desired.iter().find(|(k, _)| *k == key) {
                Some((k, v)) if emitted.insert(*k) => {
                    block.push_str(&format!("{k}: {v}{}", front.nl));
                }
                _ => removed = true,
            },
            _ => block.push_str(&text[entry.start..entry.end]),
        }
    }
    for (key, value) in desired {
        if emitted.insert(*key) {
            block.push_str(&format!("{key}: {value}{}", front.nl));
        }
    }
    if block.is_empty() && removed {
        return Ok(text[front.body_start..].to_owned());
    }
    Ok(format!(
        "{}{block}{}",
        &text[..front.open_end],
        &text[front.close_start..]
    ))
}

/// Note bytes without `fpt_*` frontmatter keys (and without the block when only those
/// keys made it up); input that is not UTF-8 or has malformed frontmatter is returned as is.
pub fn strip(bytes: &[u8]) -> Cow<'_, [u8]> {
    match std::str::from_utf8(bytes).map(|text| apply(text, &[])) {
        Ok(Ok(stripped)) if stripped.as_bytes() != bytes => Cow::Owned(stripped.into_bytes()),
        _ => Cow::Borrowed(bytes),
    }
}

fn scalar(value: &str) -> String {
    let plain = value
        .bytes()
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic())
        && !value.ends_with(' ')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'_' | b'-' | b'.'))
        && !matches!(
            value.to_ascii_lowercase().as_str(),
            "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "y" | "n"
        );
    if plain {
        value.to_owned()
    } else {
        serde_json::to_string(value).unwrap()
    }
}

fn item_keys(code: &str, entry: &Table) -> Result<Vec<(&'static str, String)>, String> {
    let state = manifest::completion_state(entry);
    let rating = manifest::rating(entry)?;
    let mut keys = vec![
        ("fpt_id", scalar(manifest::field(entry, "id")?)),
        ("fpt_subject", scalar(code)),
        ("fpt_kind", "item".to_owned()),
    ];
    if let Some(rating) = rating {
        keys.push(("fpt_rating", rating.to_string()));
    }
    keys.push(("fpt_rated", rating.is_some().to_string()));
    keys.push(("fpt_done", (state == "done").to_string()));
    keys.push(("fpt_state", scalar(state)));
    Ok(keys)
}

/// Course root note: the Markdown artifact owned by the imported course itself.
fn root_note(doc: &DocumentMut) -> Option<&str> {
    let course = doc.get("moodle")?.get("source_id")?.as_str()?;
    doc.get("artifacts")?
        .as_array_of_tables()?
        .iter()
        .find(|a| {
            a.get("owner_source_id").and_then(Item::as_str) == Some(course)
                && a.get("work_item_id").is_none()
                && a.get("path")
                    .and_then(Item::as_str)
                    .is_some_and(is_markdown)
        })
        .and_then(|a| a.get("path")?.as_str())
}

fn is_markdown(path: &str) -> bool {
    Path::new(path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("md"))
}

/// Writes `fpt_*` projections into every Markdown note of the subject at `subject`.
pub fn project(subject: &Path, doc: &DocumentMut) -> Result<ProjectionReport, String> {
    let code = doc
        .get("code")
        .and_then(Item::as_str)
        .ok_or("missing code")?;
    let mut targets: Vec<(String, Vec<(&'static str, String)>)> = Vec::new();
    if let Some(path) = root_note(doc) {
        let percent = manifest::refresh_progress(&mut doc.clone())?.to_json()?["percent"].as_i64();
        let mut keys = vec![
            ("fpt_subject", scalar(code)),
            ("fpt_kind", "course".to_owned()),
        ];
        if let Some(percent) = percent {
            keys.push(("fpt_progress", percent.to_string()));
        }
        targets.push((path.to_owned(), keys));
    }
    for entry in manifest::entries(doc, "items")?.iter() {
        let Some(path) = entry.get("path").and_then(Item::as_str) else {
            continue;
        };
        if is_markdown(path) {
            targets.push((path.to_owned(), item_keys(code, entry)?));
        }
    }
    let mut report = ProjectionReport::default();
    let mut seen = HashSet::new();
    for (path, keys) in targets {
        if !seen.insert(path.clone()) {
            report.skipped.push((path, "duplicate-path".into()));
            continue;
        }
        let outcome = (|| -> Result<bool, String> {
            let full = discovery::relative_file(subject, &path).map_err(|_| "unsafe-path")?;
            if !fs::symlink_metadata(&full).is_ok_and(|m| m.is_file()) {
                return Err("missing".into());
            }
            let original = fs::read(&full).map_err(|_| "read-failed")?;
            let text = std::str::from_utf8(&original).map_err(|_| "not-utf8")?;
            let keys: Vec<(&str, String)> = keys.iter().map(|(k, v)| (*k, v.clone())).collect();
            let updated = apply(text, &keys).map_err(|e| format!("malformed-frontmatter: {e}"))?;
            if updated.as_bytes() == original {
                return Ok(false);
            }
            replace_guarded(&full, &original, updated.as_bytes())?;
            Ok(true)
        })();
        match outcome {
            Ok(true) => report.written.push(path),
            Ok(false) => report.unchanged += 1,
            Err(reason) => report.skipped.push((path, reason)),
        }
    }
    Ok(report)
}

/// Replaces `path` only while it still holds `original`; a concurrent edit wins.
fn replace_guarded(path: &Path, original: &[u8], bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("write-failed")?;
    let name = path.file_name().ok_or("write-failed")?.to_string_lossy();
    let (temp, mut file) = (0..1000)
        .find_map(|n| {
            let temp = parent.join(format!(".{name}.fpt-{}-{n}.tmp", std::process::id()));
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .ok()
                .map(|f| (temp, f))
        })
        .ok_or("write-failed")?;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "write-failed")?;
        if fs::read(path).map_err(|_| "read-failed")? != original {
            return Err("changed-during-projection");
        }
        fs::rename(&temp, path).map_err(|_| "write-failed")
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys() -> Vec<(&'static str, String)> {
        vec![("fpt_id", "a".into()), ("fpt_done", "true".into())]
    }

    #[test]
    fn should_insert_block_and_strip_it_back_to_body() {
        let out = apply("# T\n", &keys()).unwrap();
        assert_eq!(out, "---\nfpt_id: a\nfpt_done: true\n---\n# T\n");
        assert_eq!(apply(&out, &keys()).unwrap(), out);
        assert_eq!(&*strip(out.as_bytes()), b"# T\n");
    }

    #[test]
    fn should_replace_only_fpt_keys_and_keep_user_lines() {
        let text = "---\r\ntags:\r\n  - x\r\nfpt_done: false\r\nfpt_old: 1\r\n# c\r\n---\r\nbody";
        let out = apply(text, &keys()).unwrap();
        assert_eq!(
            out,
            "---\r\ntags:\r\n  - x\r\nfpt_done: true\r\n# c\r\nfpt_id: a\r\n---\r\nbody"
        );
        assert_eq!(
            &*strip(out.as_bytes()),
            b"---\r\ntags:\r\n  - x\r\n# c\r\n---\r\nbody"
        );
    }

    #[test]
    fn should_reject_malformed_frontmatter() {
        assert_eq!(
            apply("---\na: 1\n", &keys()),
            Err("unterminated frontmatter")
        );
        assert_eq!(
            apply("---\njust text\n---\n", &keys()),
            Err("not a flat mapping")
        );
        assert_eq!(&*strip(b"---\na: 1\n"), b"---\na: 1\n");
    }

    #[test]
    fn should_quote_non_plain_scalars() {
        assert_eq!(scalar("not done"), "not done");
        assert_eq!(scalar("true"), "\"true\"");
        assert_eq!(scalar("a: b"), "\"a: b\"");
    }
}
