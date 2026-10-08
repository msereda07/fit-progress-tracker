use std::collections::HashSet;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, Value, value};

static NEXT: AtomicU64 = AtomicU64::new(0);

pub fn new_subject(code: &str, title: &str) -> DocumentMut {
    let mut doc = DocumentMut::new();
    doc["code"] = value(code);
    doc["title"] = value(title);
    doc["sections"] = Item::ArrayOfTables(ArrayOfTables::new());
    doc["items"] = Item::ArrayOfTables(ArrayOfTables::new());
    doc
}

pub fn load(path: &Path) -> Result<(DocumentMut, Vec<u8>), String> {
    super::workspace::safe_path(path)?;
    let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let text = std::str::from_utf8(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut doc = text
        .parse::<DocumentMut>()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    for key in ["sections", "items"] {
        if doc.get(key).is_none() {
            doc[key] = Item::ArrayOfTables(ArrayOfTables::new());
        }
    }
    for section in entries(&doc, "sections")?.iter() {
        field(section, "id")?;
        field(section, "title")?;
    }
    let mut root_titles = HashSet::new();
    for entry in entries(&doc, "items")?.iter() {
        let id = field(entry, "id")?;
        validate_tree(
            entry,
            path.parent().ok_or("manifest has no parent")?,
            &format!("{}: item {id}", path.display()),
        )?;
        if let (Some(section), Some(title)) = (
            entry.get("section").and_then(Item::as_str),
            entry.get("title").and_then(Item::as_str),
        ) {
            if !root_titles.insert((section, title)) {
                return Err(format!(
                    "{}: duplicate item title in section {section}: {title}",
                    path.display()
                ));
            }
        }
    }
    super::import::validate_metadata(path.parent().ok_or("manifest has no parent")?, &doc)?;
    Ok((doc, bytes))
}

fn validate_tree(entry: &Table, subject: &Path, context: &str) -> Result<(), String> {
    rating(entry).map_err(|e| format!("{context}: {e}"))?;
    if let Some(path) = entry.get("path") {
        let relative = path
            .as_str()
            .ok_or_else(|| format!("{context}: invalid item path"))?;
        super::discovery::relative_file(subject, relative)
            .map_err(|e| format!("{context}: {e}"))?;
    }
    if entry.get("done").is_some_and(|v| v.as_bool().is_none()) {
        return Err(format!("{context}: done must be a Boolean"));
    }
    if entry
        .get("done_override")
        .is_some_and(|v| v.as_bool().is_none())
    {
        return Err(format!("{context}: done_override must be a Boolean"));
    }
    if let Some(children) = entry.get("subtasks") {
        if children.as_array().is_some_and(|array| array.is_empty()) {
            return Ok(());
        }
        let children = children
            .as_array_of_tables()
            .ok_or_else(|| format!("{context}: subtasks must be an array of tables"))?;
        let mut titles = HashSet::new();
        for child in children.iter() {
            let title = field(child, "title").map_err(|e| format!("{context}: subtask: {e}"))?;
            if title.is_empty() || !titles.insert(title) {
                return Err(format!(
                    "{context}: empty or duplicate subtask title: {title}"
                ));
            }
            if child.get("done").and_then(Item::as_bool).is_none() {
                return Err(format!("{context}/{title}: done must be a Boolean"));
            }
            validate_tree(child, subject, &format!("{context}/{title}"))?;
        }
    }
    Ok(())
}

pub fn rating(entry: &Table) -> Result<Option<i64>, String> {
    match entry.get("rating") {
        None => Ok(None),
        Some(v) => match v.as_integer() {
            Some(n) if n >= 0 => Ok(Some(n)),
            _ => Err("rating must be a nonnegative integer".into()),
        },
    }
}

fn numeric_path(target: &str) -> bool {
    target.split('.').all(|part| {
        !part.is_empty()
            && part.bytes().all(|c| c.is_ascii_digit())
            && part.parse::<usize>().is_ok_and(|n| n > 0)
    })
}

pub fn resolve(
    doc: &DocumentMut,
    section: Option<&str>,
    target: &str,
) -> Result<Vec<usize>, String> {
    if target.is_empty() {
        return Err("missing --item".into());
    }
    let roots = entries(doc, "items")?;
    let numeric = numeric_path(target);
    let numbered = if numeric && section.is_some() {
        let indices: Vec<usize> = target
            .split('.')
            .map(|part| part.parse::<usize>().expect("validated numeric path"))
            .collect();
        let numbered_path = (|| -> Result<Vec<usize>, String> {
            let root = roots
                .iter()
                .enumerate()
                .filter(|(_, t)| t.get("section").and_then(Item::as_str) == section)
                .nth(indices[0] - 1)
                .map(|(i, _)| i)
                .ok_or("item number not found in section")?;
            let mut path = vec![root];
            for &number in &indices[1..] {
                let children = table_at(doc, &path)?
                    .get("subtasks")
                    .and_then(Item::as_array_of_tables)
                    .ok_or("subtask number not found")?;
                if children.get(number - 1).is_none() {
                    return Err("subtask number not found".into());
                }
                path.push(number - 1);
            }
            Ok(path)
        })();
        Some(numbered_path)
    } else {
        None
    };
    let parts: Vec<_> = target.split('/').collect();
    if parts.iter().any(|p| p.is_empty()) {
        return Err(
            "invalid title path; use a displayed numeric path for titles containing '/'".into(),
        );
    }
    // Consider both names: an ID script remains valid unless it conflicts with a title.
    let matches: Vec<_> = roots
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            (t.get("id").and_then(Item::as_str) == Some(parts[0])
                || t.get("title").and_then(Item::as_str) == Some(parts[0]))
                && section.is_none_or(|s| t.get("section").and_then(Item::as_str) == Some(s))
        })
        .map(|(i, _)| i)
        .collect();
    let mut candidates: Vec<Vec<usize>> = matches.into_iter().map(|i| vec![i]).collect();
    for part in parts.iter().skip(1) {
        candidates = candidates
            .into_iter()
            .filter_map(|mut path| {
                let children = table_at(doc, &path)
                    .ok()?
                    .get("subtasks")?
                    .as_array_of_tables()?;
                let index = children
                    .iter()
                    .position(|t| t.get("title").and_then(Item::as_str) == Some(part))?;
                path.push(index);
                Some(path)
            })
            .collect();
    }
    if let Some(numbered) = numbered {
        match numbered {
            Ok(path) if !candidates.contains(&path) => candidates.push(path),
            Ok(_) => (),
            Err(error) if candidates.is_empty() => return Err(error),
            Err(_) => (),
        }
    } else if numeric && section.is_none() {
        return Err("numeric --item requires --section".into());
    }
    if candidates.len() != 1 {
        let guidance = if numeric && candidates.len() > 1 {
            "numeric path conflicts with a title; use an unambiguous stable ID or rename the title"
        } else {
            "specify --section or use a displayed numeric path"
        };
        return Err(format!(
            "item {target} {}: {guidance}",
            if candidates.is_empty() {
                "not found"
            } else {
                "ambiguous"
            }
        ));
    }
    Ok(candidates.remove(0))
}

fn table_at<'a>(doc: &'a DocumentMut, path: &[usize]) -> Result<&'a Table, String> {
    let mut table = entries(doc, "items")?
        .get(path[0])
        .ok_or("item not found")?;
    for &index in &path[1..] {
        table = table
            .get("subtasks")
            .and_then(Item::as_array_of_tables)
            .and_then(|t| t.get(index))
            .ok_or("subtask not found")?;
    }
    Ok(table)
}

fn table_at_mut<'a>(doc: &'a mut DocumentMut, path: &[usize]) -> Result<&'a mut Table, String> {
    let mut table = entries_mut(doc, "items")?
        .get_mut(path[0])
        .ok_or("item not found")?;
    for &index in &path[1..] {
        table = table
            .get_mut("subtasks")
            .and_then(Item::as_array_of_tables_mut)
            .and_then(|t| t.get_mut(index))
            .ok_or("subtask not found")?;
    }
    Ok(table)
}

pub fn completion_state(entry: &Table) -> &'static str {
    let Some(children) = entry
        .get("subtasks")
        .and_then(Item::as_array_of_tables)
        .filter(|c| !c.is_empty())
    else {
        return if entry.get("done").and_then(Item::as_bool) == Some(true) {
            "done"
        } else {
            "not done"
        };
    };
    if entry.get("done_override").and_then(Item::as_bool) == Some(true)
        || entry.get("done").and_then(Item::as_bool) == Some(true)
    {
        return "done";
    }
    let (mut any, mut all) = (false, true);
    for child in children.iter() {
        let state = completion_state(child);
        any |= state != "not done";
        all &= state == "done";
    }
    if all {
        "done"
    } else if any {
        "working"
    } else {
        "not done"
    }
}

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

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Progress {
    rated: i128,
    unrated: i128,
    completed: i128,
    total: i128,
}

impl Progress {
    fn add(&mut self, other: Self) -> Result<(), String> {
        for (value, increment) in [
            (&mut self.rated, other.rated),
            (&mut self.unrated, other.unrated),
            (&mut self.completed, other.completed),
            (&mut self.total, other.total),
        ] {
            *value = value.checked_add(increment).ok_or("progress overflow")?;
        }
        Ok(())
    }

    pub fn to_json(&self) -> Result<serde_json::Value, String> {
        let n = |v: i128| i64::try_from(v).map_err(|_| "progress overflow".to_owned());
        let percent = if self.rated == 0 || self.total == 0 {
            None
        } else {
            Some(n(self
                .completed
                .checked_mul(100)
                .ok_or("progress overflow")?
                / self.total)?)
        };
        Ok(serde_json::json!({
            "rated_items": n(self.rated)?,
            "unrated_items": n(self.unrated)?,
            "completed_weight": n(self.completed)?,
            "total_weight": n(self.total)?,
            "percent": percent,
            "bar": self.bar()?,
        }))
    }

    pub fn bar(&self) -> Result<String, String> {
        if self.rated == 0 {
            return Ok("[          ] not rated".into());
        }
        if self.total == 0 {
            return Ok("[          ] 0% (zero rated weight)".into());
        }
        let percent = self.completed.checked_mul(100).ok_or("progress overflow")? / self.total;
        let filled = usize::try_from(percent / 10).map_err(|_| "progress overflow")?;
        Ok(format!(
            "[{}{}] {percent}%",
            "#".repeat(filled),
            " ".repeat(10 - filled)
        ))
    }
}

impl fmt::Display for Progress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{} rated {}/{}; unrated {}",
            self.bar().map_err(|_| fmt::Error)?,
            self.completed,
            self.total,
            self.unrated
        )
    }
}

fn fold(entry: &Table, inherited: bool) -> Result<Progress, String> {
    if let Some(children) = entry
        .get("subtasks")
        .and_then(Item::as_array_of_tables)
        .filter(|c| !c.is_empty())
    {
        let effective = inherited
            || entry.get("done_override").and_then(Item::as_bool) == Some(true)
            || entry.get("done").and_then(Item::as_bool) == Some(true);
        let mut stats = Progress::default();
        for child in children.iter() {
            stats.add(fold(child, effective)?)?;
        }
        stats.bar()?;
        Ok(stats)
    } else {
        let weight = rating(entry)?;
        Ok(match weight {
            Some(weight) => Progress {
                rated: 1,
                completed: if inherited || entry.get("done").and_then(Item::as_bool) == Some(true) {
                    i128::from(weight)
                } else {
                    0
                },
                total: i128::from(weight),
                ..Progress::default()
            },
            None => Progress {
                unrated: 1,
                ..Progress::default()
            },
        })
    }
}

fn update_parents(entry: &mut Table, inherited: bool) -> Result<Progress, String> {
    let effective = inherited
        || entry.get("done_override").and_then(Item::as_bool) == Some(true)
        || entry.get("done").and_then(Item::as_bool) == Some(true);
    if let Some(children) = entry
        .get_mut("subtasks")
        .and_then(Item::as_array_of_tables_mut)
        .filter(|c| !c.is_empty())
    {
        let mut stats = Progress::default();
        for child in children.iter_mut() {
            stats.add(update_parents(child, effective)?)?;
        }
        set_field(entry, "progress", Value::from(stats.bar()?));
        Ok(stats)
    } else {
        entry.remove("progress");
        fold(entry, inherited)
    }
}

/// Weighted progress of one item subtree; `inherited` is true when a done ancestor
/// completes every leaf below it.
pub fn subtree_progress(entry: &Table, inherited: bool) -> Result<Progress, String> {
    fold(entry, inherited)
}

/// Whether the children of `entry` count as done through inheritance.
pub fn completes_children(entry: &Table, inherited: bool) -> bool {
    inherited
        || entry.get("done_override").and_then(Item::as_bool) == Some(true)
        || entry.get("done").and_then(Item::as_bool) == Some(true)
}

pub fn refresh_progress(doc: &mut DocumentMut) -> Result<Progress, String> {
    let mut stats = Progress::default();
    for entry in entries(doc, "items")?.iter() {
        stats.add(fold(entry, false)?)?;
    }
    let bar = stats.bar()?;
    let unrated = i64::try_from(stats.unrated).map_err(|_| "unrated count overflow")?;
    for entry in entries_mut(doc, "items")?.iter_mut() {
        update_parents(entry, false)?;
    }
    set_field(doc.as_table_mut(), "progress", Value::from(bar));
    set_field(doc.as_table_mut(), "unrated", Value::from(unrated));
    Ok(stats)
}

#[cfg(test)]
mod progress_tests {
    use super::Progress;

    #[test]
    fn accumulator_overflow_rejects_positive_weight() {
        let mut stats = Progress {
            total: i128::MAX,
            ..Progress::default()
        };
        assert_eq!(
            stats.add(Progress {
                total: 1,
                ..Progress::default()
            }),
            Err("progress overflow".into())
        );
    }
}

pub fn rate(doc: &mut DocumentMut, id: &str, weight: i64) -> Result<(), String> {
    rate_target(doc, None, id, weight)
}

pub fn rate_target(
    doc: &mut DocumentMut,
    section: Option<&str>,
    target: &str,
    weight: i64,
) -> Result<(), String> {
    if weight < 0 {
        return Err("rating must be nonnegative".into());
    }
    let path = resolve(doc, section, target)?;
    let entry = table_at_mut(doc, &path)?;
    set_field(entry, "rating", Value::from(weight));
    Ok(())
}

pub fn toggle_done(doc: &mut DocumentMut, id: &str) -> Result<bool, String> {
    toggle_target(doc, None, id)
}

pub fn toggle_target(
    doc: &mut DocumentMut,
    section: Option<&str>,
    target: &str,
) -> Result<bool, String> {
    let path = resolve(doc, section, target)?;
    let entry = table_at_mut(doc, &path)?;
    let parent = entry
        .get("subtasks")
        .and_then(Item::as_array_of_tables)
        .is_some_and(|c| !c.is_empty());
    let next = completion_state(entry) != "done";
    if parent {
        if !next
            && entry.get("done_override").and_then(Item::as_bool) != Some(true)
            && entry.get("done").and_then(Item::as_bool) != Some(true)
        {
            return Err(format!(
                "item {target} is done because all children are done; reopen a child instead"
            ));
        }
        if next {
            set_field(entry, "done_override", Value::from(true));
        } else {
            if entry.get("done_override").is_some() {
                set_field(entry, "done_override", Value::from(false));
            }
            if entry.get("done").is_some() {
                set_field(entry, "done", Value::from(false));
            }
        }
    } else {
        if entry.get("done").is_none() {
            return Err(format!("item {target}: missing done"));
        }
        set_field(entry, "done", Value::from(next));
    }
    Ok(next)
}

/// Sets completion to `wanted`; a no-op when the item is already in that state, so
/// repeated or stale requests cannot flip it back.
pub fn set_done_target(
    doc: &mut DocumentMut,
    section: Option<&str>,
    target: &str,
    wanted: bool,
) -> Result<bool, String> {
    let path = resolve(doc, section, target)?;
    if (completion_state(table_at(doc, &path)?) == "done") == wanted {
        return Ok(wanted);
    }
    toggle_target(doc, section, target)
}

pub fn entries<'a>(doc: &'a DocumentMut, key: &str) -> Result<&'a ArrayOfTables, String> {
    doc.get(key)
        .and_then(Item::as_array_of_tables)
        .ok_or_else(|| format!("invalid or missing [[{key}]] collection"))
}

fn entries_mut<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut ArrayOfTables, String> {
    doc.get_mut(key)
        .and_then(Item::as_array_of_tables_mut)
        .ok_or_else(|| format!("invalid or missing [[{key}]] collection"))
}

pub fn field<'a>(table: &'a Table, key: &str) -> Result<&'a str, String> {
    table
        .get(key)
        .and_then(Item::as_str)
        .ok_or_else(|| format!("invalid or missing {key}"))
}

pub fn add_section(doc: &mut DocumentMut, title: &str) -> Result<String, String> {
    let id = super::workspace::slug(title)?.to_ascii_lowercase();
    let sections = entries_mut(doc, "sections")?;
    if sections
        .iter()
        .any(|s| s.get("id").and_then(Item::as_str) == Some(&id))
    {
        return Err(format!("section already exists: {id}"));
    }
    let mut section = Table::new();
    section["id"] = value(id.as_str());
    section["title"] = value(title);
    sections.push(section);
    Ok(id)
}

pub fn add_item(
    doc: &mut DocumentMut,
    section: &str,
    kind: &str,
    title: &str,
    path: Option<&str>,
) -> Result<String, String> {
    if !entries(doc, "sections")?
        .iter()
        .any(|s| s.get("id").and_then(Item::as_str) == Some(section))
    {
        return Err(format!("unknown section: {section}"));
    }
    let items = entries_mut(doc, "items")?;
    if items.iter().any(|i| {
        i.get("section").and_then(Item::as_str) == Some(section)
            && i.get("title").and_then(Item::as_str) == Some(title)
    }) {
        return Err(format!(
            "item title already exists in section {section}: {title}"
        ));
    }
    let mut number = 1;
    let id = loop {
        let candidate = format!("manual-{number}");
        if !items
            .iter()
            .any(|i| i.get("id").and_then(Item::as_str) == Some(&candidate))
        {
            break candidate;
        }
        number += 1;
    };
    if let Some(path) = path {
        if items
            .iter()
            .any(|i| i.get("path").and_then(Item::as_str) == Some(path))
        {
            return Err(format!("path already tracked: {path}"));
        }
    }
    let mut item = Table::new();
    item["id"] = value(id.as_str());
    item["section"] = value(section);
    item["kind"] = value(kind);
    item["title"] = value(title);
    if let Some(path) = path {
        item["path"] = value(path);
    }
    item["done"] = value(false);
    items.push(item);
    Ok(id)
}

pub fn add_subtask(
    doc: &mut DocumentMut,
    section: &str,
    target: &str,
    title: &str,
    weight: Option<i64>,
) -> Result<(), String> {
    if title.trim().is_empty() || title.contains('/') {
        return Err("subtask title must be nonempty and cannot contain '/'".into());
    }
    if weight.is_some_and(|n| n < 0) {
        return Err("rating must be nonnegative".into());
    }
    let path = resolve(doc, Some(section), target)?;
    let parent = table_at_mut(doc, &path)?;
    if parent.get("subtasks").is_some_and(|v| {
        v.as_array_of_tables().is_none() && !v.as_array().is_some_and(|a| a.is_empty())
    }) {
        return Err("subtasks must be an array of tables".into());
    }
    let first = parent.get("subtasks").is_none_or(|v| {
        v.as_array_of_tables().is_some_and(ArrayOfTables::is_empty)
            || v.as_array().is_some_and(|a| a.is_empty())
    });
    if parent
        .get("subtasks")
        .and_then(Item::as_array_of_tables)
        .is_some_and(|children| {
            children
                .iter()
                .any(|child| child.get("title").and_then(Item::as_str) == Some(title))
        })
    {
        return Err(format!("subtask title already exists: {title}"));
    }
    let inherited = if first { rating(parent)? } else { None };
    let mut child = Table::new();
    child["title"] = value(title);
    child["done"] = value(false);
    if let Some(weight) = weight.or(inherited) {
        child["rating"] = value(weight);
    }
    if first && parent.get("done").and_then(Item::as_bool) == Some(true) {
        set_field(parent, "done", Value::from(false));
    }
    if first && parent.get("done_override").is_some() {
        set_field(parent, "done_override", Value::from(false));
    }
    if parent.get("subtasks").and_then(Item::as_array).is_some() {
        // An AoT has no value decoration; keep the old inline comment on its first header.
        if let Some(suffix) = parent["subtasks"]
            .as_value()
            .and_then(|v| v.decor().suffix())
            .and_then(|raw| raw.as_str())
        {
            child.decor_mut().set_suffix(suffix.to_owned());
        }
        parent
            .key_mut("subtasks")
            .expect("subtasks key exists")
            .leaf_decor_mut()
            .set_suffix("");
    }
    if parent
        .get("subtasks")
        .and_then(Item::as_array_of_tables)
        .is_none()
    {
        parent["subtasks"] = Item::ArrayOfTables(ArrayOfTables::new());
    }
    parent
        .get_mut("subtasks")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or("subtasks must be an array of tables")?
        .push(child);
    Ok(())
}

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn temporary(path: &Path, bytes: &[u8]) -> Result<Temp, String> {
    let parent = path.parent().ok_or("manifest has no parent")?;
    for _ in 0..32 {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let temp = parent.join(format!(
            ".fit-{}-{stamp}-{}-{}.tmp",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            path.file_name().unwrap().to_string_lossy()
        ));
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(mut file) => {
                let guard = Temp(temp);
                file.write_all(bytes)
                    .and_then(|_| file.flush())
                    .and_then(|_| file.sync_all())
                    .map_err(|e| format!("{}: {e}", guard.0.display()))?;
                return Ok(guard);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", temp.display())),
        }
    }
    Err("could not allocate unique temporary manifest".into())
}

pub fn publish_new(path: &Path, doc: &DocumentMut) -> Result<(), String> {
    publish_bytes(path, doc.to_string().as_bytes())
}

pub(super) fn publish_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    super::workspace::safe_path(path)?;
    let temp = temporary(path, bytes)?;
    // hard_link is an atomic no-clobber publish on the same filesystem.
    fs::hard_link(&temp.0, path).map_err(|e| format!("{}: {e}", path.display()))?;
    File::open(path.parent().unwrap())
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("{}: {e}", path.display()))
}

// Single-writer checked replacement for future field edits: compares the original
// snapshot before atomic rename. Another process can write between compare and rename;
// this is deliberately NOT an interprocess lock.
pub fn replace_checked(path: &Path, original: &[u8], doc: &DocumentMut) -> Result<(), String> {
    super::workspace::safe_path(path)?;
    if fs::read(path).map_err(|e| format!("{}: {e}", path.display()))? != original {
        return Err(format!("{} changed since read; retry", path.display()));
    }
    let temp = temporary(path, doc.to_string().as_bytes())?;
    super::workspace::safe_path(path)?;
    if fs::read(path).map_err(|e| format!("{}: {e}", path.display()))? != original {
        return Err(format!("{} changed since read; retry", path.display()));
    }
    fs::rename(&temp.0, path).map_err(|e| format!("{}: {e}", path.display()))?;
    File::open(path.parent().unwrap())
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("{}: {e}", path.display()))
}
