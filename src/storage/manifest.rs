use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use toml_edit::{ArrayOfTables, DocumentMut, Item, value};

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
    let doc = text
        .parse::<DocumentMut>()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    Ok((doc, bytes))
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
