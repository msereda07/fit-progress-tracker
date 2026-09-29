use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, value};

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
    Ok((doc, bytes))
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
