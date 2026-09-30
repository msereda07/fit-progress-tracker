use std::collections::HashSet;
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
    let mut root_titles = HashSet::new();
    for entry in entries(&doc, "items")?.iter() {
        let id = field(entry, "id")?;
        validate_tree(entry, &format!("{}: item {id}", path.display()))?;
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
    Ok((doc, bytes))
}

fn validate_tree(entry: &Table, context: &str) -> Result<(), String> {
    rating(entry).map_err(|e| format!("{context}: {e}"))?;
    if entry.get("done").is_some_and(|v| v.as_bool().is_none()) {
        return Err(format!("{context}: done must be a Boolean"));
    }
    if let Some(children) = entry.get("subtasks") {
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
            validate_tree(child, &format!("{context}/{title}"))?;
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

fn selected<'a>(doc: &'a mut DocumentMut, id: &str) -> Result<&'a mut Table, String> {
    let matches: Vec<_> = entries(doc, "items")?
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.get("id").and_then(Item::as_str) == Some(id))
        .map(|(index, _)| index)
        .collect();
    if matches.len() != 1 {
        return Err(format!(
            "expected one item with id {id}, found {}",
            matches.len()
        ));
    }
    Ok(entries_mut(doc, "items")?.get_mut(matches[0]).unwrap())
}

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

pub fn rate(doc: &mut DocumentMut, id: &str, weight: i64) -> Result<(), String> {
    if weight < 0 {
        return Err("rating must be nonnegative".into());
    }
    let entry = selected(doc, id)?;
    set_field(entry, "rating", Value::from(weight));
    Ok(())
}

pub fn toggle_done(doc: &mut DocumentMut, id: &str) -> Result<bool, String> {
    let entry = selected(doc, id)?;
    let next = !entry
        .get("done")
        .ok_or_else(|| format!("item {id}: missing done"))?
        .as_bool()
        .ok_or_else(|| format!("item {id}: done must be a Boolean"))?;
    set_field(entry, "done", Value::from(next));
    Ok(next)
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

fn child_mut<'a>(parent: &'a mut Table, title: &str) -> Result<&'a mut Table, String> {
    let children = parent
        .get_mut("subtasks")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or_else(|| format!("subtask not found: {title}"))?;
    let matches: Vec<_> = children
        .iter()
        .enumerate()
        .filter(|(_, child)| child.get("title").and_then(Item::as_str) == Some(title))
        .map(|(index, _)| index)
        .collect();
    if matches.len() != 1 {
        return Err(format!(
            "expected one subtask named {title}, found {}",
            matches.len()
        ));
    }
    children
        .get_mut(matches[0])
        .ok_or_else(|| format!("subtask not found: {title}"))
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
    let mut parts = target.split('/');
    let root = parts.next().ok_or("missing --item")?;
    let matches: Vec<_> = entries(doc, "items")?
        .iter()
        .enumerate()
        .filter(|(_, entry)| {
            entry.get("section").and_then(Item::as_str) == Some(section)
                && (entry.get("id").and_then(Item::as_str) == Some(root)
                    || entry.get("title").and_then(Item::as_str) == Some(root))
        })
        .map(|(index, _)| index)
        .collect();
    if matches.len() != 1 {
        return Err(format!(
            "expected one item {root} in section {section}, found {}",
            matches.len()
        ));
    }
    let mut parent = entries_mut(doc, "items")?
        .get_mut(matches[0])
        .ok_or("item not found")?;
    for part in parts {
        parent = child_mut(parent, part)?;
    }
    if parent
        .get("subtasks")
        .is_some_and(|v| v.as_array_of_tables().is_none())
    {
        return Err("subtasks must be an array of tables".into());
    }
    let first = parent
        .get("subtasks")
        .is_none_or(|v| v.as_array_of_tables().is_some_and(ArrayOfTables::is_empty));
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
    if parent.get("subtasks").is_none() {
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
    super::workspace::safe_path(path)?;
    let temp = temporary(path, doc.to_string().as_bytes())?;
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
