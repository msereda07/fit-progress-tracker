use super::{discovery, manifest, workspace};
use crate::import::{Diagnostic, Section, Source};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::Path;
use toml_edit::{Array, ArrayOfTables, DocumentMut, Item, Table, Value, value};

pub fn get<'a>(t: &'a Table, key: &str) -> Option<&'a str> {
    t.get(key).and_then(Item::as_str)
}
pub(crate) fn set(t: &mut Table, key: &str, v: &str) {
    manifest::set_field(t, key, Value::from(v));
}
fn tables<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut ArrayOfTables, String> {
    if doc.get(key).is_none() {
        doc[key] = Item::ArrayOfTables(ArrayOfTables::new());
    }
    doc.get_mut(key)
        .and_then(Item::as_array_of_tables_mut)
        .ok_or_else(|| format!("invalid [[{key}]]"))
}
pub fn artifact<'a>(doc: &'a DocumentMut, id: &str) -> Option<&'a Table> {
    doc.get("artifacts")?
        .as_array_of_tables()?
        .iter()
        .find(|t| get(t, "id") == Some(id))
}
pub fn artifact_for_url<'a>(doc: &'a DocumentMut, owner: &str, url: &str) -> Option<&'a Table> {
    let key = crate::import::moodle::url_key(url);
    doc.get("artifacts")?
        .as_array_of_tables()?
        .iter()
        .find(|t| {
            get(t, "owner_source_id") == Some(owner)
                && (get(t, "source_url").is_some_and(|u| crate::import::moodle::url_key(u) == key)
                    || t.get("source_urls")
                        .and_then(Item::as_array)
                        .is_some_and(|a| {
                            a.iter().any(|u| {
                                u.as_str()
                                    .is_some_and(|u| crate::import::moodle::url_key(u) == key)
                            })
                        }))
        })
}
pub fn upsert_section(
    doc: &mut DocumentMut,
    section: &Section,
    preferred_path: &str,
) -> Result<String, String> {
    let entries = tables(doc, "sections")?;
    if let Some(t) = entries
        .iter_mut()
        .find(|t| get(t, "source_id") == Some(&section.source.id))
    {
        set(t, "source_title", &section.title);
        set(t, "source_url", &section.source.url);
        return Ok(manifest::field(t, "id")?.into());
    }
    let mut id = format!(
        "moodle-section-{}",
        section.source.id.rsplit(':').next().unwrap_or("section")
    );
    while entries.iter().any(|t| get(t, "id") == Some(&id)) {
        id.push_str("-2");
    }
    let mut path = preferred_path.to_owned();
    if entries.iter().any(|t| get(t, "path") == Some(&path)) {
        path = format!("{path}-{}", section.source.id.rsplit(':').next().unwrap());
    }
    let mut t = Table::new();
    for (k, v) in [
        ("id", id.as_str()),
        ("title", &section.title),
        ("source_title", &section.title),
        ("source_id", &section.source.id),
        ("source_url", &section.source.url),
        ("path", &path),
    ] {
        t[k] = value(v);
    }
    entries.push(t);
    Ok(id)
}
pub fn upsert_work(
    doc: &mut DocumentMut,
    source: &Source,
    section_id: &str,
    title: &str,
    kind: &str,
    path: Option<&str>,
) -> Result<String, String> {
    if !manifest::entries(doc, "sections")?
        .iter()
        .any(|t| get(t, "id") == Some(section_id))
    {
        return Err("unknown import section".into());
    }
    let entries = tables(doc, "items")?;
    let matches: Vec<_> = entries
        .iter()
        .enumerate()
        .filter(|(_, t)| {
            get(t, "source_id") == Some(&source.id)
                || (get(t, "source_id").is_none() && path.is_some() && get(t, "path") == path)
        })
        .map(|(i, _)| i)
        .collect();
    if matches.len() > 1 {
        return Err("ambiguous imported work association".into());
    }
    if let Some(&index) = matches.first() {
        let personal_title = get(entries.get(index).unwrap(), "title")
            .ok_or("item missing title")?
            .to_owned();
        if entries.iter().enumerate().any(|(i, t)| {
            i != index
                && get(t, "section") == Some(section_id)
                && get(t, "title") == Some(&personal_title)
        }) {
            return Err("imported item title conflicts in new section".into());
        }
        let t = entries.get_mut(index).unwrap();
        for (k, v) in [
            ("source_id", source.id.as_str()),
            ("source_url", source.url.as_str()),
            ("source_title", title),
        ] {
            set(t, k, v);
        }
        // Personal titles/kinds/state remain authoritative; source_title is informational.
        set(t, "section", section_id);
        if let Some(path) = path {
            set(t, "path", path);
        }
        return Ok(manifest::field(t, "id")?.into());
    }
    let id = if source.id.contains(":file:") {
        (1..)
            .map(|n| format!("moodle-file-{n}"))
            .find(|id| !entries.iter().any(|t| get(t, "id") == Some(id)))
            .unwrap()
    } else {
        let base = format!("moodle-cm-{}", source.id.rsplit(':').next().unwrap());
        (1..)
            .map(|n| {
                if n == 1 {
                    base.clone()
                } else {
                    format!("{base}-{n}")
                }
            })
            .find(|id| !entries.iter().any(|t| get(t, "id") == Some(id)))
            .unwrap()
    };
    let mut label = title.to_owned();
    if entries
        .iter()
        .any(|t| get(t, "section") == Some(section_id) && get(t, "title") == Some(&label))
    {
        label = format!("{title} ({id})");
    }
    let mut t = Table::new();
    for (k, v) in [
        ("id", id.as_str()),
        ("section", section_id),
        ("title", &label),
        ("kind", kind),
        ("source_id", &source.id),
        ("source_url", &source.url),
        ("source_title", title),
    ] {
        t[k] = value(v);
    }
    t["done"] = value(false);
    if let Some(path) = path {
        t["path"] = value(path);
    }
    entries.push(t);
    Ok(id)
}

pub struct ArtifactInput {
    pub id: String,
    pub owner_source_id: String,
    pub work_item_id: Option<String>,
    pub source_url: String,
    pub source_urls: Vec<String>,
    pub preferred_path: String,
    pub upstream: Vec<u8>,
    pub rendered: Vec<u8>,
    pub reuse_local: Option<std::path::PathBuf>,
}
pub struct PublishedArtifact {
    pub id: String,
    pub path: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
}
fn regular(subject: &Path, path: &str) -> Result<bool, String> {
    let path = discovery::relative_file(subject, path)?;
    match fs::metadata(path) {
        Ok(m) => Ok(m.is_file()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}
pub fn select_artifact_path(
    subject: &Path,
    doc: &DocumentMut,
    id: &str,
    preferred: &str,
    needs_version: bool,
    reserved: &BTreeSet<String>,
) -> Result<String, String> {
    discovery::relative_file(subject, preferred)?;
    if let Some(current) = artifact(doc, id).and_then(|t| get(t, "path")) {
        if !needs_version || !discovery::relative_file(subject, current)?.exists() {
            return Ok(current.into());
        }
    }
    let path = Path::new(preferred);
    let parent = path.parent().unwrap_or(Path::new(""));
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("invalid artifact filename")?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_default();
    for n in 1..10000 {
        let candidate = parent
            .join(if n == 1 {
                format!("{stem}{ext}")
            } else {
                format!("{stem}-{n}{ext}")
            })
            .to_string_lossy()
            .into_owned();
        let full = discovery::relative_file(subject, &candidate)?;
        if !full.exists() && !reserved.contains(&candidate) {
            return Ok(candidate);
        }
    }
    Err("too many artifact name collisions".into())
}
fn latest(t: &Table) -> Option<&Table> {
    t.get("versions")?.as_array_of_tables()?.iter().last()
}
pub fn artifact_unchanged(subject: &Path, doc: &DocumentMut, i: &ArtifactInput) -> bool {
    artifact(doc, &i.id).and_then(latest).is_some_and(|v| {
        [
            ("source_baseline", &i.upstream),
            ("rendered_baseline", &i.rendered),
        ]
        .iter()
        .all(|(k, bytes)| {
            get(v, k)
                .and_then(|p| discovery::relative_file(subject, p).ok())
                .and_then(|p| fs::read(p).ok())
                .is_some_and(|old| old == **bytes)
        })
    })
}
pub fn record_failure(
    doc: &mut DocumentMut,
    i: &ArtifactInput,
    status: &str,
    message: &str,
) -> Result<(), String> {
    let entries = tables(doc, "artifacts")?;
    let index = if let Some(n) = entries.iter().position(|t| get(t, "id") == Some(&i.id)) {
        n
    } else {
        entries.push(Table::new());
        entries.len() - 1
    };
    let t = entries.get_mut(index).unwrap();
    for (k, v) in [
        ("id", i.id.as_str()),
        ("owner_source_id", &i.owner_source_id),
        ("source_url", &i.source_url),
    ] {
        set(t, k, v);
    }
    if let Some(id) = &i.work_item_id {
        set(t, "work_item_id", id);
    }
    merge_aliases(t, &i.source_urls);
    set(t, "status", status);
    set(t, "diagnostic", message);
    Ok(())
}
pub fn publish_artifact(
    subject: &Path,
    doc: &mut DocumentMut,
    i: &ArtifactInput,
) -> Result<PublishedArtifact, String> {
    discovery::relative_file(subject, &i.preferred_path)?;
    if !i.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("invalid artifact ID".into());
    }
    let unchanged = artifact_unchanged(subject, doc, i);
    let current = artifact(doc, &i.id)
        .and_then(|t| get(t, "path"))
        .map(str::to_owned);
    if unchanged
        && current
            .as_deref()
            .is_some_and(|p| regular(subject, p).unwrap_or(false))
    {
        let t = tables(doc, "artifacts")?
            .iter_mut()
            .find(|t| get(t, "id") == Some(&i.id))
            .unwrap();
        merge_aliases(t, &i.source_urls);
        if !matches!(get(t, "status"), Some("local" | "generated")) {
            set(
                t,
                "status",
                if i.reuse_local.is_some() {
                    "local"
                } else {
                    "generated"
                },
            );
        }
        t.remove("diagnostic");
        return Ok(PublishedArtifact {
            id: i.id.clone(),
            path: current,
            diagnostics: vec![],
        });
    }
    let reuse = i
        .reuse_local
        .as_ref()
        .is_some_and(|p| p == &subject.join(&i.preferred_path))
        && current.is_none();
    let path = if reuse {
        workspace::safe_path(i.reuse_local.as_ref().unwrap())?;
        if fs::read(i.reuse_local.as_ref().unwrap()).map_err(|e| e.to_string())? != i.rendered {
            return Err("local file changed during import".into());
        }
        i.preferred_path.clone()
    } else {
        select_artifact_path(
            subject,
            doc,
            &i.id,
            &i.preferred_path,
            !unchanged,
            &BTreeSet::new(),
        )?
    };
    let full = discovery::relative_file(subject, &path)?;
    workspace::ensure_dir(full.parent().unwrap())?;
    let mut provisional = doc.clone();
    let write_result = (|| -> Result<(), String> {
        if !reuse {
            manifest::publish_bytes(&full, &i.rendered)?;
        }
        let entries = tables(&mut provisional, "artifacts")?;
        let existing = entries.iter().position(|t| get(t, "id") == Some(&i.id));
        let index = existing.unwrap_or_else(|| {
            entries.push(Table::new());
            entries.len() - 1
        });
        let t = entries.get_mut(index).unwrap();
        if !unchanged {
            let mut n = t
                .get("versions")
                .and_then(Item::as_array_of_tables)
                .map_or(1, |v| v.len() + 1);
            let parent = Path::new(&path).parent().unwrap();
            let (up, render) = loop {
                let up = parent
                    .join(format!(".fit-upstream-{}-{n}.bin", i.id))
                    .to_string_lossy()
                    .into_owned();
                let render = if i.upstream == i.rendered {
                    up.clone()
                } else {
                    parent
                        .join(format!(".fit-rendered-{}-{n}.bin", i.id))
                        .to_string_lossy()
                        .into_owned()
                };
                if !discovery::relative_file(subject, &up)?.exists()
                    && !discovery::relative_file(subject, &render)?.exists()
                {
                    break (up, render);
                }
                n += 1;
            };
            manifest::publish_bytes(&discovery::relative_file(subject, &up)?, &i.upstream)?;
            if render != up {
                manifest::publish_bytes(&discovery::relative_file(subject, &render)?, &i.rendered)?;
            }
            if t.get("versions").is_none() {
                t["versions"] = Item::ArrayOfTables(ArrayOfTables::new());
            }
            let mut v = Table::new();
            v["path"] = value(path.as_str());
            v["source_baseline"] = value(up);
            v["rendered_baseline"] = value(render);
            t["versions"]
                .as_array_of_tables_mut()
                .ok_or("invalid artifact versions")?
                .push(v);
        }
        for (k, v) in [
            ("id", i.id.as_str()),
            ("owner_source_id", &i.owner_source_id),
            ("source_url", &i.source_url),
            ("path", path.as_str()),
            (
                "status",
                if i.reuse_local.is_some() {
                    "local"
                } else {
                    "generated"
                },
            ),
        ] {
            set(t, k, v);
        }
        if let Some(id) = &i.work_item_id {
            set(t, "work_item_id", id);
        }
        merge_aliases(t, &i.source_urls);
        t.remove("diagnostic");
        Ok(())
    })();
    match write_result {
        Ok(()) => {
            *doc = provisional;
            Ok(PublishedArtifact {
                id: i.id.clone(),
                path: Some(path),
                diagnostics: vec![],
            })
        }
        Err(e) => {
            record_failure(
                doc,
                i,
                "failed",
                "artifact publication failed; preserve files and retry",
            )?;
            let old = current.filter(|p| regular(subject, p).unwrap_or(false));
            Ok(PublishedArtifact {
                id: i.id.clone(),
                path: old,
                diagnostics: vec![Diagnostic {
                    source_id: i.owner_source_id.clone(),
                    code: "publication-failed",
                    message: e,
                }],
            })
        }
    }
}

fn merge_aliases(t: &mut Table, incoming: &[String]) {
    let mut urls: Vec<String> = t
        .get("source_urls")
        .and_then(Item::as_array)
        .into_iter()
        .flat_map(|a| a.iter())
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    for url in incoming {
        if !urls.contains(url) {
            urls.push(url.clone());
        }
    }
    let old = t.get("source_urls").and_then(Item::as_array);
    if old.is_some_and(|a| {
        a.iter()
            .filter_map(Value::as_str)
            .eq(urls.iter().map(String::as_str))
    }) {
        return;
    }
    let mut array = Array::new();
    for url in urls {
        array.push(url);
    }
    manifest::set_field(t, "source_urls", Value::Array(array));
}

pub(crate) fn artifact_baseline_paths(
    subject: &Path,
    t: &Table,
) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let v = latest(t)?;
    Some((
        discovery::relative_file(subject, get(v, "source_baseline")?).ok()?,
        discovery::relative_file(subject, get(v, "rendered_baseline")?).ok()?,
    ))
}
pub(crate) fn read_regular(path: &Path, max: Option<u64>) -> Result<Vec<u8>, String> {
    workspace::safe_path(path)?;
    if !fs::symlink_metadata(path)
        .map_err(|_| "material-read-failed")?
        .is_file()
    {
        return Err("material-not-regular".into());
    }
    let file = fs::File::open(path).map_err(|_| "material-read-failed")?;
    let metadata = file.metadata().map_err(|_| "material-read-failed")?;
    if !metadata.is_file() {
        return Err("material-not-regular".into());
    }
    read_sized(file, metadata.len(), max)
}
fn read_sized(reader: impl Read, size: u64, max: Option<u64>) -> Result<Vec<u8>, String> {
    if max.is_some_and(|max| size > max) || size > isize::MAX as u64 {
        return Err("material-size-limit".into());
    }
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(usize::try_from(size).map_err(|_| "material-size-limit")?)
        .map_err(|_| "material-allocation-failed")?;
    reader
        .take(size.checked_add(1).ok_or("material-size-limit")?)
        .read_to_end(&mut bytes)
        .map_err(|_| "material-read-failed")?;
    if bytes.len() as u64 != size {
        return Err("saved-source-changed".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod import_read_tests {
    use super::*;
    #[test]
    fn should_refuse_changed_saved_source_without_losing_old_artifact() {
        assert_eq!(
            read_sized(std::io::Cursor::new(b"growth"), 3, None).unwrap_err(),
            "saved-source-changed"
        );
        assert_eq!(
            read_sized(std::io::Cursor::new(b"short"), 20, None).unwrap_err(),
            "saved-source-changed"
        );
    }
    #[test]
    fn should_use_observed_saved_size_without_live_file_cap() {
        assert_eq!(
            read_sized(std::io::Cursor::new(b"known"), 5, None).unwrap(),
            b"known"
        );
        assert_eq!(
            read_sized(std::io::Cursor::new(b"known"), 5, Some(4)).unwrap_err(),
            "material-size-limit"
        );
    }
}

pub fn validate_metadata(subject: &Path, doc: &DocumentMut) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    let mut sources = BTreeSet::new();
    for key in ["sections", "items"] {
        for t in manifest::entries(doc, key)? {
            let id = manifest::field(t, "id")?;
            if !ids.insert(format!("{key}:{id}")) {
                return Err("duplicate manifest ID".into());
            }
            if let Some(source) = get(t, "source_id") {
                if !sources.insert(source) {
                    return Err("duplicate imported source".into());
                }
            }
            if key == "sections" {
                if get(t, "source_id").is_some() && get(t, "path").is_none() {
                    return Err(format!("imported section {id} requires a string path"));
                }
                if let Some(p) = get(t, "path") {
                    discovery::relative_file(subject, p)?;
                }
            }
        }
    }
    let Some(arts) = doc.get("artifacts") else {
        return Ok(());
    };
    let course = doc
        .get("moodle")
        .and_then(|t| t.get("source_id"))
        .and_then(Item::as_str)
        .ok_or("artifacts require Moodle course identity")?;
    let mut ids = BTreeSet::new();
    let mut urls = BTreeMap::new();
    for t in arts
        .as_array_of_tables()
        .ok_or("invalid artifacts collection")?
    {
        let id = manifest::field(t, "id")?;
        if !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || id.is_empty()
            || !ids.insert(id)
        {
            return Err("invalid or duplicate artifact ID".into());
        }
        let owner = manifest::field(t, "owner_source_id")?;
        if owner != course && !owner.starts_with(&format!("{course}:cm:")) {
            return Err("foreign artifact owner".into());
        }
        let url = manifest::field(t, "source_url")?;
        if crate::import::moodle::clean_url(url, url).as_deref() != Some(url) {
            return Err("invalid artifact source URL".into());
        }
        if urls
            .insert((owner, crate::import::moodle::url_key(url)), id)
            .is_some_and(|old| old != id)
        {
            return Err("duplicate artifact source URL".into());
        }
        if !matches!(
            get(t, "status"),
            Some("local" | "generated" | "unavailable" | "ambiguous" | "failed")
        ) {
            return Err("invalid artifact status".into());
        }
        if let Some(id) = get(t, "work_item_id") {
            if !manifest::entries(doc, "items")?
                .iter()
                .any(|w| get(w, "id") == Some(id))
            {
                return Err("unknown artifact work reference".into());
            }
        }
        if let Some(p) = get(t, "path") {
            discovery::relative_file(subject, p)?;
        }
        if let Some(aliases) = t.get("source_urls") {
            for alias in aliases.as_array().ok_or("invalid source URLs")? {
                let u = alias.as_str().ok_or("invalid source URL")?;
                if crate::import::moodle::clean_url(u, u).as_deref() != Some(u) {
                    return Err("unsafe source alias".into());
                }
                if urls
                    .insert((owner, crate::import::moodle::url_key(u)), id)
                    .is_some_and(|old| old != id)
                {
                    return Err("duplicate artifact source alias".into());
                }
            }
        }
        if let Some(versions) = t.get("versions") {
            for v in versions
                .as_array_of_tables()
                .ok_or("invalid artifact versions")?
            {
                for k in ["path", "source_baseline", "rendered_baseline"] {
                    discovery::relative_file(subject, manifest::field(v, k)?)?;
                }
            }
        }
    }
    Ok(())
}
