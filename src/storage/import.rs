use super::{discovery, manifest, workspace};
use crate::import::{
    ContentAuthority,
    refresh::{
        self, ContentComparison, MaterialProvenance, Projection, SemanticKind, UnknownReason,
    },
};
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
    let extra = section.source.id.starts_with("extra:");
    let web = extra || section.source.id.starts_with("web:");
    let mut id = if web {
        let prefix = if extra { "extra-section" } else { "web-section" };
        (1..)
            .map(|n| format!("{prefix}-{n}"))
            .find(|id| !entries.iter().any(|t| get(t, "id") == Some(id)))
            .unwrap()
    } else {
        format!(
            "moodle-section-{}",
            section.source.id.rsplit(':').next().unwrap_or("section")
        )
    };
    while entries.iter().any(|t| get(t, "id") == Some(&id)) {
        id.push_str("-2");
    }
    let mut path = preferred_path.to_owned();
    if entries.iter().any(|t| get(t, "path") == Some(&path)) {
        let suffix = if web {
            id.as_str()
        } else {
            section.source.id.rsplit(':').next().unwrap()
        };
        path = format!("{path}-{suffix}");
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
    let id = if source.id.starts_with("web:") || source.id.starts_with("extra:") {
        let prefix = match (source.id.starts_with("extra:"), source.id.contains("::file:")) {
            (true, true) => "extra-file",
            (true, false) => "extra-page",
            (false, true) => "web-file",
            (false, false) => "web-page",
        };
        (1..)
            .map(|n| format!("{prefix}-{n}"))
            .find(|id| !entries.iter().any(|t| get(t, "id") == Some(id)))
            .unwrap()
    } else if source.id.contains(":file:") {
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
    pub outcome: PublicationOutcome,
    pub committed_version: Option<usize>,
    pub previous_path: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublicationOutcome {
    Unchanged,
    Added,
    ContentUpdated,
    Conflict,
    Recovered,
    OrganisationPublished,
    ComparisonUnverified,
    RetainedIncomplete,
    Failed,
}
#[derive(Clone, Debug)]
pub struct ArtifactAssessment {
    pub upstream: ContentComparison,
    pub local_edited: Option<bool>,
    pub rendered_changed: bool,
    pub local_missing: bool,
    pub previous_path: Option<String>,
    pub retain_incomplete: bool,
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
        if !needs_version {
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
        let historical_slot = needs_version
            && artifact(doc, id).and_then(|t| get(t, "path")) == Some(candidate.as_str());
        if !full.exists() && !reserved.contains(&candidate) && !historical_slot {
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
/// Removes artifact `id`, its work item, its file and baselines when nothing of the user's
/// is in them: the item has no progress (`done`, `rating`, `subtasks`), the artifact has
/// one version and no reviews or candidates, and its file is absent or still equals its
/// recorded baseline. Returns whether it was removed; otherwise nothing changes.
pub fn retire_unchanged(subject: &Path, doc: &mut DocumentMut, id: &str) -> Result<bool, String> {
    use crate::storage::discovery::relative_file;
    let Some(artifact) = artifact(doc, id).cloned() else {
        return Ok(false);
    };
    let item = get(&artifact, "work_item_id").map(str::to_owned);
    if let Some(item) = &item {
        let busy = manifest::entries(doc, "items")?
            .iter()
            .find(|t| get(t, "id") == Some(item.as_str()))
            .is_some_and(|t| {
                t.get("done").and_then(Item::as_bool) == Some(true)
                    || t.get("rating").is_some()
                    || t.get("subtasks").is_some()
            });
        let shared = manifest::entries(doc, "artifacts")?.iter().any(|t| {
            get(t, "id") != Some(id) && get(t, "work_item_id") == Some(item.as_str())
        });
        if busy || shared {
            return Ok(false);
        }
    }
    let versions: Vec<&Table> = artifact
        .get("versions")
        .and_then(Item::as_array_of_tables)
        .map_or(vec![], |v| v.iter().collect());
    if artifact.get("reviews").is_some() || artifact.get("candidates").is_some() || versions.len() > 1 {
        return Ok(false);
    }
    let mut files = vec![];
    if let Some(path) = get(&artifact, "path") {
        let full = relative_file(subject, path)?;
        if full.is_file() {
            let baseline = versions
                .last()
                .and_then(|v| get(v, "rendered_baseline"))
                .and_then(|p| relative_file(subject, p).ok())
                .and_then(|p| std::fs::read(p).ok());
            if baseline.is_none() || std::fs::read(&full).ok() != baseline {
                return Ok(false);
            }
        }
        files.push(full);
    }
    for v in &versions {
        for key in ["source_baseline", "rendered_baseline"] {
            if let Some(p) = get(v, key) {
                files.push(relative_file(subject, p)?);
            }
        }
    }
    for file in files {
        match std::fs::remove_file(&file) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(format!("{}: remove failed: {e}", file.display())),
        }
    }
    if let Some(item) = &item {
        tables(doc, "items")?.retain(|t| get(t, "id") != Some(item.as_str()));
    }
    tables(doc, "artifacts")?.retain(|t| get(t, "id") != Some(id));
    Ok(true)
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
    publish_bytes_artifact(subject, doc, i, false)
}
fn publish_bytes_artifact(
    subject: &Path,
    doc: &mut DocumentMut,
    i: &ArtifactInput,
    force_version: bool,
) -> Result<PublishedArtifact, String> {
    discovery::relative_file(subject, &i.preferred_path)?;
    if i.id.is_empty() || !i.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err("invalid artifact ID".into());
    }
    let unchanged = !force_version && artifact_unchanged(subject, doc, i);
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
            path: current.clone(),
            diagnostics: vec![],
            outcome: PublicationOutcome::Unchanged,
            committed_version: None,
            previous_path: current,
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
                outcome: if current.is_none() {
                    PublicationOutcome::Added
                } else {
                    PublicationOutcome::Recovered
                },
                committed_version: artifact(doc, &i.id)
                    .and_then(|t| t.get("versions"))
                    .and_then(Item::as_array_of_tables)
                    .map(|v| v.len()),
                previous_path: current,
            })
        }
        Err(e) => {
            record_failure(
                doc,
                i,
                "failed",
                "artifact publication failed; preserve files and retry",
            )?;
            let old = current
                .clone()
                .filter(|p| regular(subject, p).unwrap_or(false));
            Ok(PublishedArtifact {
                id: i.id.clone(),
                path: old,
                outcome: PublicationOutcome::Failed,
                committed_version: None,
                previous_path: current.clone(),
                diagnostics: vec![Diagnostic {
                    source_id: i.owner_source_id.clone(),
                    code: "publication-failed",
                    message: e,
                }],
            })
        }
    }
}

fn bounded_baseline(
    subject: &Path,
    row: &Table,
    key: &str,
    max: usize,
) -> Result<Vec<u8>, UnknownReason> {
    read_baseline(subject, row, key, Some(max as u64))
}
fn read_baseline(
    subject: &Path,
    row: &Table,
    key: &str,
    max: Option<u64>,
) -> Result<Vec<u8>, UnknownReason> {
    let path = get(row, key).ok_or(UnknownReason::MissingHistory)?;
    let full =
        discovery::relative_file(subject, path).map_err(|_| UnknownReason::CorruptHistory)?;
    read_regular(&full, max).map_err(|e| {
        if e == "material-size-limit" {
            UnknownReason::ResourceLimit
        } else {
            UnknownReason::MissingHistory
        }
    })
}
pub fn load_observation(
    subject: &Path,
    row: &Table,
    artifact_id: &str,
    owner: &str,
    kind: SemanticKind,
    publication: &str,
) -> Result<refresh::StudyObservation, UnknownReason> {
    match get(row, "semantic_format") {
        None => return Err(UnknownReason::MissingHistory),
        Some(refresh::FORMAT) => (),
        Some(_) => return Err(UnknownReason::UnsupportedFormat),
    }
    if get(row, "semantic_kind") != Some(kind.name()) {
        return Err(UnknownReason::ForeignEvidence);
    }
    let bytes = bounded_baseline(subject, row, "semantic_baseline", refresh::SIDECAR_LIMIT)?;
    refresh::decode_observation(&bytes, artifact_id, owner, kind, publication)
}
pub fn assess_artifact(
    subject: &Path,
    doc: &DocumentMut,
    input: &ArtifactInput,
    kind: SemanticKind,
    incoming: Option<&Projection>,
    provenance: MaterialProvenance,
    content_authority: &ContentAuthority,
) -> Result<ArtifactAssessment, String> {
    validate_metadata(subject, doc)?;
    if input.id.is_empty()
        || input.id.len() > 4096
        || !input
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("invalid artifact ID".into());
    }
    for url in std::iter::once(&input.source_url).chain(input.source_urls.iter()) {
        if crate::import::moodle::clean_url(url, url).as_deref() != Some(url.as_str()) {
            return Err("unsafe artifact source URL".into());
        }
    }
    discovery::relative_file(subject, &input.preferred_path)?;
    let old = artifact(doc, &input.id);
    if old.is_some_and(|t| get(t, "owner_source_id") != Some(input.owner_source_id.as_str())) {
        return Err("artifact owner changed".into());
    }
    let previous_path = old.and_then(|t| get(t, "path")).map(str::to_owned);
    let version = old.and_then(latest);
    let local_missing = match previous_path.as_deref() {
        Some(p) => !regular(subject, p)?,
        None => true,
    };
    let byte_limit = if kind == SemanticKind::Binary {
        None
    } else {
        Some(refresh::SIDECAR_LIMIT as u64)
    };
    let rendered_baseline =
        version.and_then(|v| read_baseline(subject, v, "rendered_baseline", byte_limit).ok());
    let local_edited = if rendered_baseline.is_none() {
        None
    } else if local_missing {
        Some(false)
    } else {
        previous_path
            .as_deref()
            .and_then(|p| discovery::relative_file(subject, p).ok())
            .and_then(|p| read_regular(&p, byte_limit).ok())
            .zip(rendered_baseline.as_ref())
            // fpt_* frontmatter projections are derived study state, not local edits.
            .map(|(local, baseline)| {
                super::projection::strip(&local) != super::projection::strip(baseline)
            })
    };
    let mut rendered_changed = rendered_baseline
        .as_ref()
        .is_none_or(|b| *b != input.rendered);
    let retain_incomplete = version.is_some()
        && (provenance != MaterialProvenance::ObservedBytes
            || !matches!(content_authority, ContentAuthority::Complete));
    let compare = || -> Result<ContentComparison, UnknownReason> {
        if provenance != MaterialProvenance::ObservedBytes
            || !matches!(content_authority, ContentAuthority::Complete)
        {
            return Err(UnknownReason::IncompleteContent);
        }
        let incoming = if kind == SemanticKind::Binary {
            None
        } else {
            match incoming {
                Some(Projection::Known(o)) => {
                    refresh::validate(o)?;
                    if o.kind != kind || o.owner_source_id != input.owner_source_id {
                        return Err(UnknownReason::ForeignEvidence);
                    }
                    Some(o)
                }
                Some(Projection::Unknown(r)) => return Err(*r),
                None => return Err(UnknownReason::IncompleteContent),
            }
        };
        let Some(v) = version else {
            return Ok(ContentComparison::Changed);
        };
        if get(v, "content_authority") == Some("unverified") {
            return Err(UnknownReason::IncompleteContent);
        }
        if kind == SemanticKind::Binary {
            let old = read_baseline(subject, v, "source_baseline", None)?;
            return Ok(if old == input.upstream {
                ContentComparison::Same
            } else {
                ContentComparison::Changed
            });
        }
        let incoming = incoming.unwrap();
        let n = old
            .unwrap()
            .get("versions")
            .and_then(Item::as_array_of_tables)
            .unwrap()
            .len();
        if v.get("semantic_format").is_some() && get(v, "semantic_format") != Some("study-v1") {
            let observation = load_observation(
                subject,
                v,
                &input.id,
                &input.owner_source_id,
                kind,
                &format!("version:{n}"),
            )?;
            let bytes = bounded_baseline(subject, v, "source_baseline", refresh::SIDECAR_LIMIT)?;
            let proof = refresh::bound_history(bytes.clone(), observation);
            return Ok(refresh::compare_legacy(
                &refresh::project_legacy(&bytes, kind, &input.owner_source_id, Some(&proof))?,
                incoming,
            ));
        }
        let bytes = bounded_baseline(subject, v, "source_baseline", refresh::INPUT_LIMIT)?;
        Ok(refresh::compare_legacy(
            &refresh::project_legacy(&bytes, kind, &input.owner_source_id, None)?,
            incoming,
        ))
    };
    let upstream = match compare() {
        Ok(c) => c,
        Err(reason) => ContentComparison::Unknown { reason },
    };
    if upstream == ContentComparison::Same && kind != SemanticKind::Binary && rendered_changed {
        if let (Some(v), Some(Projection::Known(new))) = (version, incoming) {
            let n = old
                .unwrap()
                .get("versions")
                .and_then(Item::as_array_of_tables)
                .unwrap()
                .len();
            let organisation_changed = load_observation(
                subject,
                v,
                &input.id,
                &input.owner_source_id,
                kind,
                &format!("version:{n}"),
            )
            .is_ok_and(|old| old.organisation != new.organisation);
            let same_source = bounded_baseline(subject, v, "source_baseline", refresh::INPUT_LIMIT)
                .is_ok_and(|b| b == input.upstream);
            // Changed display decoration is not a new source revision. A relink
            // with the same source, or observed organisation change, is separate.
            if !organisation_changed && !same_source {
                rendered_changed = false;
            }
        }
    }
    Ok(ArtifactAssessment {
        upstream,
        local_edited,
        rendered_changed,
        local_missing,
        previous_path,
        retain_incomplete,
    })
}
fn artifact_mut<'a>(doc: &'a mut DocumentMut, i: &ArtifactInput) -> Result<&'a mut Table, String> {
    let entries = tables(doc, "artifacts")?;
    let existing = entries.iter().position(|t| get(t, "id") == Some(&i.id));
    let n = existing.unwrap_or_else(|| {
        entries.push(Table::new());
        entries.len() - 1
    });
    let t = entries.get_mut(n).unwrap();
    if get(t, "id").is_none() {
        for (k, v) in [
            ("id", i.id.as_str()),
            ("owner_source_id", i.owner_source_id.as_str()),
            ("source_url", i.source_url.as_str()),
            ("status", "unavailable"),
        ] {
            set(t, k, v);
        }
        if let Some(w) = &i.work_item_id {
            set(t, "work_item_id", w);
        }
    }
    Ok(t)
}
fn children<'a>(t: &'a mut Table, key: &str) -> Result<&'a mut ArrayOfTables, String> {
    if t.get(key).is_none() {
        t[key] = Item::ArrayOfTables(ArrayOfTables::new());
    }
    t.get_mut(key)
        .and_then(Item::as_array_of_tables_mut)
        .ok_or_else(|| format!("invalid artifact {key}"))
}
fn immutable_semantics(
    subject: &Path,
    row: &mut Table,
    i: &ArtifactInput,
    o: &refresh::StudyObservation,
    publication: &str,
) -> Result<(), String> {
    if o.owner_source_id != i.owner_source_id {
        return Err("foreign semantic owner".into());
    }
    let bytes =
        refresh::encode_observation(o, &i.id, publication).map_err(|r| r.code().to_owned())?;
    let parent = Path::new(manifest::field(row, "path")?)
        .parent()
        .unwrap_or(Path::new(""));
    let path = (1..10000)
        .map(|n| {
            parent
                .join(format!(".fit-semantic-{}-{n}.bin", i.id))
                .to_string_lossy()
                .into_owned()
        })
        .find(|p| discovery::relative_file(subject, p).is_ok_and(|p| !p.exists()))
        .ok_or("semantic baseline collisions")?;
    manifest::publish_bytes(&discovery::relative_file(subject, &path)?, &bytes)?;
    for (k, v) in [
        ("semantic_format", refresh::FORMAT),
        ("semantic_kind", o.kind.name()),
        ("semantic_baseline", path.as_str()),
    ] {
        set(row, k, v);
    }
    Ok(())
}
fn retained_result(
    subject: &Path,
    i: &ArtifactInput,
    a: &ArtifactAssessment,
    outcome: PublicationOutcome,
    diagnostics: Vec<Diagnostic>,
) -> PublishedArtifact {
    PublishedArtifact {
        id: i.id.clone(),
        path: a
            .previous_path
            .clone()
            .filter(|p| regular(subject, p).unwrap_or(false)),
        diagnostics,
        outcome,
        committed_version: None,
        previous_path: a.previous_path.clone(),
    }
}
pub fn publish_assessed_artifact(
    subject: &Path,
    doc: &mut DocumentMut,
    i: &ArtifactInput,
    incoming: Option<&Projection>,
    assessment: &ArtifactAssessment,
) -> Result<PublishedArtifact, String> {
    validate_metadata(subject, doc)?;
    let old = artifact(doc, &i.id).cloned();
    let old_versions = old
        .as_ref()
        .and_then(|t| t.get("versions"))
        .and_then(Item::as_array_of_tables)
        .map_or(0, |v| v.len());
    let mut comparison = assessment.upstream;
    if comparison == ContentComparison::Changed
        && old_versions > 0
        && assessment.local_edited.is_none()
    {
        comparison = ContentComparison::Unknown {
            reason: UnknownReason::MissingHistory,
        };
    }
    if assessment.retain_incomplete {
        return Ok(retained_result(
            subject,
            i,
            assessment,
            PublicationOutcome::RetainedIncomplete,
            vec![Diagnostic {
                source_id: i.owner_source_id.clone(),
                code: "incomplete-content",
                message: "incomplete content; retained successful artifact".into(),
            }],
        ));
    }
    if let ContentComparison::Unknown { reason } = comparison {
        let mut provisional = doc.clone();
        let t = artifact_mut(&mut provisional, i)?;
        set(t, "comparison_status", "unverified");
        set(t, "comparison_reason", reason.code());
        let known = match incoming {
            Some(Projection::Known(o)) => Some(o),
            _ => None,
        };
        let latest_candidate = t
            .get("candidates")
            .and_then(Item::as_array_of_tables)
            .and_then(|v| v.iter().last());
        let equal = latest_candidate.is_some_and(|c| {
            let bytes_same = bounded_baseline(
                subject,
                c,
                "source_baseline",
                i.upstream.len().max(refresh::SIDECAR_LIMIT),
            )
            .is_ok_and(|b| b == i.upstream)
                && bounded_baseline(
                    subject,
                    c,
                    "rendered_baseline",
                    i.rendered.len().max(refresh::SIDECAR_LIMIT),
                )
                .is_ok_and(|b| b == i.rendered);
            bytes_same
                && match known {
                    Some(o) => get(c, "id").is_some_and(|id| {
                        load_observation(
                            subject,
                            c,
                            &i.id,
                            &i.owner_source_id,
                            o.kind,
                            &format!("candidate:{id}"),
                        )
                        .is_ok_and(|old| old == *o)
                    }),
                    None => c.get("semantic_baseline").is_none(),
                }
        });
        let exact_legacy = latest_candidate.is_none()
            && old.as_ref().and_then(latest).is_some_and(|v| {
                bounded_baseline(
                    subject,
                    v,
                    "source_baseline",
                    i.upstream.len().max(refresh::SIDECAR_LIMIT),
                )
                .is_ok_and(|b| b == i.upstream)
                    && bounded_baseline(
                        subject,
                        v,
                        "rendered_baseline",
                        i.rendered.len().max(refresh::SIDECAR_LIMIT),
                    )
                    .is_ok_and(|b| b == i.rendered)
            });
        if !equal && !exact_legacy {
            let n = t
                .get("candidates")
                .and_then(Item::as_array_of_tables)
                .map_or(1, |v| v.len() + 1);
            let id = format!("candidate-{n}");
            let mut c = Table::new();
            set(&mut c, "id", &id);
            set(&mut c, "reason", reason.code());
            let parent = Path::new(
                assessment
                    .previous_path
                    .as_deref()
                    .unwrap_or(&i.preferred_path),
            )
            .parent()
            .unwrap_or(Path::new(""));
            let mut sequence = n;
            let (path, up, render) = loop {
                let file = |prefix: &str, ext: &str| {
                    parent
                        .join(format!(".fit-{prefix}-{}-{sequence}.{ext}", i.id))
                        .to_string_lossy()
                        .into_owned()
                };
                let paths = (
                    file("candidate", "md"),
                    file("candidate-upstream", "bin"),
                    file("candidate-rendered", "bin"),
                );
                if [&paths.0, &paths.1, &paths.2]
                    .iter()
                    .all(|p| discovery::relative_file(subject, p).is_ok_and(|p| !p.exists()))
                {
                    break paths;
                }
                sequence += 1;
                if sequence >= 10000 {
                    return Err("candidate collisions".into());
                }
            };
            let write = (|| -> Result<(), String> {
                let full = discovery::relative_file(subject, &path)?;
                workspace::ensure_dir(full.parent().unwrap())?;
                manifest::publish_bytes(&full, &i.rendered)?;
                manifest::publish_bytes(&discovery::relative_file(subject, &up)?, &i.upstream)?;
                manifest::publish_bytes(&discovery::relative_file(subject, &render)?, &i.rendered)?;
                for (k, v) in [
                    ("path", path.as_str()),
                    ("source_baseline", up.as_str()),
                    ("rendered_baseline", render.as_str()),
                ] {
                    set(&mut c, k, v);
                }
                if let Some(o) = known {
                    immutable_semantics(subject, &mut c, i, o, &format!("candidate:{id}"))?;
                }
                Ok(())
            })();
            if let Err(e) = write {
                return Ok(retained_result(
                    subject,
                    i,
                    assessment,
                    PublicationOutcome::Failed,
                    vec![Diagnostic {
                        source_id: i.owner_source_id.clone(),
                        code: "publication-failed",
                        message: e,
                    }],
                ));
            }
            children(t, "candidates")?.push(c);
        }
        *doc = provisional;
        return Ok(retained_result(
            subject,
            i,
            assessment,
            PublicationOutcome::ComparisonUnverified,
            vec![Diagnostic {
                source_id: i.owner_source_id.clone(),
                code: "comparison-unverified",
                message: format!("comparison-unverified: {}", reason.code()),
            }],
        ));
    }
    if comparison == ContentComparison::Same
        && !assessment.rendered_changed
        && !assessment.local_missing
    {
        let t = artifact_mut(doc, i)?;
        merge_aliases(t, &i.source_urls);
        t.remove("diagnostic");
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
        t.remove("comparison_status");
        t.remove("comparison_reason");
        return Ok(retained_result(
            subject,
            i,
            assessment,
            PublicationOutcome::Unchanged,
            vec![],
        ));
    }
    let mut provisional = doc.clone();
    let force = comparison == ContentComparison::Changed || assessment.rendered_changed;
    let mut published = publish_bytes_artifact(subject, &mut provisional, i, force)?;
    if published.outcome == PublicationOutcome::Failed {
        return Ok(published);
    }
    let t = artifact_mut(&mut provisional, i)?;
    let n = t
        .get("versions")
        .and_then(Item::as_array_of_tables)
        .map_or(0, |v| v.len());
    if n > old_versions {
        let v = children(t, "versions")?.get_mut(n - 1).unwrap();
        let semantic = (|| -> Result<(), String> {
            if let Some(Projection::Known(o)) = incoming {
                immutable_semantics(subject, v, i, o, &format!("version:{n}"))?;
            }
            Ok(())
        })();
        if let Err(e) = semantic {
            return Ok(retained_result(
                subject,
                i,
                assessment,
                PublicationOutcome::Failed,
                vec![Diagnostic {
                    source_id: i.owner_source_id.clone(),
                    code: "publication-failed",
                    message: e,
                }],
            ));
        }
        if comparison == ContentComparison::Changed && old_versions > 0 {
            let prev = old.as_ref().and_then(latest).unwrap();
            let reviews = children(t, "reviews")?;
            let mut review = Table::new();
            let conflict = assessment.local_edited == Some(true);
            set(&mut review, "id", &format!("review-{}", reviews.len() + 1));
            set(
                &mut review,
                "kind",
                if conflict { "conflict" } else { "update" },
            );
            set(&mut review, "state", "pending");
            review["previous_version"] = value(old_versions as i64);
            review["published_version"] = value(n as i64);
            for (k, v) in [
                ("local_path", assessment.previous_path.as_deref().unwrap()),
                ("incoming_path", published.path.as_deref().unwrap()),
                (
                    "previous_source_baseline",
                    manifest::field(prev, "source_baseline")?,
                ),
                (
                    "previous_rendered_baseline",
                    manifest::field(prev, "rendered_baseline")?,
                ),
                (
                    "reason",
                    if conflict {
                        "upstream-changed-local-edited"
                    } else {
                        "upstream-content-changed"
                    },
                ),
            ] {
                set(&mut review, k, v);
            }
            if let Some(p) = get(prev, "semantic_baseline") {
                set(&mut review, "previous_semantic_baseline", p);
            }
            let new = children(t, "versions")?
                .get(n - 1)
                .and_then(|v| get(v, "semantic_baseline"))
                .map(str::to_owned);
            if let Some(p) = new {
                set(&mut review, "new_semantic_baseline", &p);
            }
            children(t, "reviews")?.push(review);
            published.outcome = if conflict {
                PublicationOutcome::Conflict
            } else {
                PublicationOutcome::ContentUpdated
            };
        } else {
            published.outcome = if old_versions == 0 {
                PublicationOutcome::Added
            } else {
                PublicationOutcome::OrganisationPublished
            };
        }
        published.committed_version = Some(n);
    }
    let t = artifact_mut(&mut provisional, i)?;
    t.remove("comparison_status");
    t.remove("comparison_reason");
    *doc = provisional;
    Ok(published)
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

/// Outcomes that put new or changed material on disk for the user to study.
pub fn publishes_local_change(outcome: PublicationOutcome) -> bool {
    matches!(
        outcome,
        PublicationOutcome::Added
            | PublicationOutcome::ContentUpdated
            | PublicationOutcome::Recovered
            | PublicationOutcome::OrganisationPublished
    )
}

/// Records the current UTC time as `[sync].last_local_update`, keeping existing formatting.
pub fn record_local_update(doc: &mut DocumentMut) -> Result<(), String> {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    if doc.get("sync").is_none() {
        doc["sync"] = Item::Table(Table::new());
    }
    let sync = doc
        .get_mut("sync")
        .and_then(Item::as_table_mut)
        .ok_or("invalid [sync] table")?;
    set(sync, "last_local_update", &utc_timestamp(secs));
    Ok(())
}

fn utc_timestamp(secs: i64) -> String {
    let (days, rem) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // Civil-from-days (Howard Hinnant), proleptic Gregorian calendar.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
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
        .and_then(Item::as_str);
    // Public web sources and user-picked links own their artifacts through their
    // `web:` / `extra:` section identity.
    let web: Vec<&str> = manifest::entries(doc, "sections")?
        .iter()
        .filter_map(|t| get(t, "source_id"))
        .filter(|s| s.starts_with("web:") || s.starts_with("extra:"))
        .collect();
    // Picked links are owned by `extra:<CODE>` even when they sit in a course section.
    let picked = doc
        .get("code")
        .and_then(Item::as_str)
        .map(|c| format!("extra:{c}"));
    if course.is_none() && web.is_empty() && picked.is_none() {
        return Err("artifacts require an imported course or web source identity".into());
    }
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
        let moodle_owned =
            course.is_some_and(|c| owner == c || owner.starts_with(&format!("{c}:cm:")));
        let web_owned = web
            .iter()
            .any(|w| owner == *w || owner.starts_with(&format!("{w}::")))
            || picked
                .as_deref()
                .is_some_and(|p| owner == p || owner.starts_with(&format!("{p}::")));
        if !moodle_owned && !web_owned {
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
            Some(
                "local" | "generated" | "unavailable" | "ambiguous" | "failed" | "login-required"
            )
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
                validate_semantic_metadata(subject, v)?;
            }
        }
        for key in [
            "path",
            "work_item_id",
            "diagnostic",
            "comparison_status",
            "comparison_reason",
        ] {
            if t.get(key).is_some_and(|v| v.as_str().is_none()) {
                return Err(format!("invalid artifact {key}"));
            }
        }
        if let Some(status) = get(t, "comparison_status") {
            if status != "unverified"
                || !valid_comparison_reason(manifest::field(t, "comparison_reason")?)
            {
                return Err("invalid comparison metadata".into());
            }
        } else if t.get("comparison_reason").is_some() {
            return Err("comparison reason without status".into());
        }
        if let Some(candidates) = t.get("candidates") {
            for (index, c) in candidates
                .as_array_of_tables()
                .ok_or("invalid artifact candidates")?
                .iter()
                .enumerate()
            {
                if get(c, "id") != Some(format!("candidate-{}", index + 1).as_str()) {
                    return Err("invalid candidate sequence".into());
                }
                for k in ["path", "source_baseline", "rendered_baseline"] {
                    discovery::relative_file(subject, manifest::field(c, k)?)?;
                }
                if !valid_comparison_reason(manifest::field(c, "reason")?) {
                    return Err("invalid candidate reason".into());
                }
                validate_semantic_metadata(subject, c)?;
            }
        }
        if let Some(reviews) = t.get("reviews") {
            let versions = t
                .get("versions")
                .and_then(Item::as_array_of_tables)
                .ok_or("reviews without versions")?;
            for (index, r) in reviews
                .as_array_of_tables()
                .ok_or("invalid reviews")?
                .iter()
                .enumerate()
            {
                if get(r, "id") != Some(format!("review-{}", index + 1).as_str())
                    || !matches!(get(r, "kind"), Some("update" | "conflict"))
                    || !matches!(get(r, "state"), Some("pending" | "acknowledged"))
                {
                    return Err("invalid review metadata".into());
                }
                let reference = |key: &str| -> Result<usize, String> {
                    r.get(key)
                        .and_then(Item::as_integer)
                        .and_then(|n| usize::try_from(n).ok())
                        .filter(|n| *n > 0 && *n <= versions.len())
                        .ok_or_else(|| format!("invalid {key}"))
                };
                let previous = reference("previous_version")?;
                let new = reference("published_version")?;
                if previous >= new {
                    return Err("invalid review version order".into());
                }
                let old = versions.get(previous - 1).unwrap();
                let incoming = versions.get(new - 1).unwrap();
                for (k, row, field) in [
                    ("local_path", old, "path"),
                    ("incoming_path", incoming, "path"),
                    ("previous_source_baseline", old, "source_baseline"),
                    ("previous_rendered_baseline", old, "rendered_baseline"),
                ] {
                    let p = manifest::field(r, k)?;
                    discovery::relative_file(subject, p)?;
                    if get(row, field) != Some(p) {
                        return Err("review reference differs from bound version".into());
                    }
                }
                manifest::field(r, "reason")?;
                for (key, row) in [
                    ("previous_semantic_baseline", old),
                    ("new_semantic_baseline", incoming),
                ] {
                    if let Some(p) = r.get(key) {
                        let p = p.as_str().ok_or("invalid review semantic path")?;
                        discovery::relative_file(subject, p)?;
                        if get(row, "semantic_baseline") != Some(p) {
                            return Err("foreign review semantic reference".into());
                        }
                    }
                }
            }
        }
    }
    Ok(())
}
fn valid_comparison_reason(s: &str) -> bool {
    [
        UnknownReason::MissingHistory,
        UnknownReason::CorruptHistory,
        UnknownReason::UnsupportedFormat,
        UnknownReason::ForeignEvidence,
        UnknownReason::AmbiguousAuthorship,
        UnknownReason::LostAttributes,
        UnknownReason::UnsupportedSyntax,
        UnknownReason::IncompleteContent,
        UnknownReason::ResourceLimit,
    ]
    .iter()
    .any(|r| r.code() == s)
}
fn validate_semantic_metadata(subject: &Path, v: &Table) -> Result<(), String> {
    for key in [
        "semantic_kind",
        "semantic_format",
        "semantic_baseline",
        "content_authority",
        "content_reason",
    ] {
        if v.get(key).is_some_and(|v| v.as_str().is_none()) {
            return Err(format!("invalid {key}"));
        }
    }
    if let Some(kind) = get(v, "semantic_kind") {
        if !matches!(kind, "root" | "activity" | "binary") {
            return Err("invalid semantic kind".into());
        }
    }
    if let Some(p) = get(v, "semantic_baseline") {
        discovery::relative_file(subject, p)?;
    }
    if v.get("semantic_format").is_some()
        && (v.get("semantic_kind").is_none() || v.get("semantic_baseline").is_none())
    {
        return Err("incomplete semantic reference".into());
    }
    if v.get("semantic_baseline").is_some()
        && (v.get("semantic_format").is_none() || v.get("semantic_kind").is_none())
    {
        return Err("incomplete semantic reference".into());
    }
    if let Some(authority) = get(v, "content_authority") {
        if !matches!(authority, "complete" | "unverified")
            || (authority == "unverified" && get(v, "content_reason").is_none())
        {
            return Err("invalid content authority".into());
        }
    } else if v.get("content_reason").is_some() {
        return Err("content reason without authority".into());
    }
    Ok(())
}
