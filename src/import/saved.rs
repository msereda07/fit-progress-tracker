use super::refresh::{self, ContentComparison, MaterialProvenance, NoteInput, SemanticKind};
use super::sink::{Console, Sink, count_event, file_event, phase_event};
use super::*;
use super::{markdown as md, moodle};
use crate::storage::{discovery, import as store, manifest, workspace};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use toml_edit::{DocumentMut, Item, Table};

pub(crate) fn name(title: &str, fallback: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            continue;
        }
        if out.len() + ch.len_utf8() > 120 {
            break;
        }
        out.push(ch);
    }
    let out = out.trim().trim_matches('.').trim();
    if out.is_empty() {
        fallback.into()
    } else {
        out.into()
    }
}
fn field(doc: &mut DocumentMut, key: &str, value: &str) -> Result<(), String> {
    if doc.get("moodle").is_none() {
        doc["moodle"] = Item::Table(Table::new());
    }
    let t = doc["moodle"]
        .as_table_mut()
        .ok_or("Moodle metadata must be a table")?;
    store::set(t, key, value);
    Ok(())
}
fn artifact_id(
    doc: &DocumentMut,
    owner: &str,
    url: &str,
    reserved: &mut BTreeSet<String>,
) -> String {
    if let Some(t) = store::artifact_for_url(doc, owner, url) {
        if let Some(id) = store::get(t, "id") {
            return id.into();
        }
    }
    let id = (1..)
        .map(|n| format!("artifact-{n}"))
        .find(|id| !reserved.contains(id))
        .unwrap();
    reserved.insert(id.clone());
    id
}
pub(crate) fn set_work_path(doc: &mut DocumentMut, id: Option<&str>, path: Option<&str>) {
    if let Some(id) = id {
        if let Some(t) = doc["items"]
            .as_array_of_tables_mut()
            .unwrap()
            .iter_mut()
            .find(|t| store::get(t, "id") == Some(id))
        {
            if let Some(path) = path {
                store::set(t, "path", path);
            } else {
                t.remove("path");
            }
        }
    }
}
struct Note<'a> {
    input: store::ArtifactInput,
    activity: Option<&'a Activity>,
}
/// Location of an artifact's first published version. Root and hubs link each other here so a
/// new version of one never rewrites the other (they would otherwise re-version forever).
fn first_path(doc: &DocumentMut, id: &str) -> Option<String> {
    let v = store::artifact(doc, id)?
        .get("versions")?
        .as_array_of_tables()?
        .iter()
        .next()?;
    store::get(v, "path").map(str::to_owned)
}
struct Hub<'a> {
    section: &'a Section,
    input: store::ArtifactInput,
    /// Collision-free location the root note links to; sits in the hub's final directory.
    predicted: String,
}
enum BytesSource<'a> {
    File(std::path::PathBuf),
    Baselines(std::path::PathBuf, std::path::PathBuf),
    Live(&'a http::StagedFile),
}
struct Pending<'a> {
    input: store::ArtifactInput,
    source: BytesSource<'a>,
}
fn load(pending: &mut Pending<'_>) -> Result<(), String> {
    let (upstream, rendered) = match &pending.source {
        BytesSource::File(p) => {
            let b = store::read_regular(p, None)?;
            (b.clone(), b)
        }
        BytesSource::Baselines(a, b) => {
            (store::read_regular(a, None)?, store::read_regular(b, None)?)
        }
        BytesSource::Live(f) => {
            let b = store::read_regular(f.path(), Some(f.max_bytes()))?;
            if b.len() as u64 != f.bytes() {
                return Err("staged-source-changed".into());
            }
            (b.clone(), b)
        }
    };
    pending.input.upstream = upstream;
    pending.input.rendered = rendered;
    Ok(())
}
fn trusted_materials<'a>(
    course: &Course,
    materials: MaterialInput<'a>,
) -> Result<BTreeMap<String, &'a MaterialResult>, String> {
    let mut map = BTreeMap::new();
    if let MaterialInput::Live(results) = materials {
        if course.input_dir.is_some()
            || course.sections.iter().any(|s| {
                s.capture_dir.is_some() || s.activities.iter().any(|a| a.capture.is_some())
            })
        {
            return Err("live course has fabricated local provenance".into());
        }
        let refs: Vec<_> = course
            .direct_files
            .values()
            .flatten()
            .chain(
                course
                    .sections
                    .iter()
                    .flat_map(|s| &s.activities)
                    .flat_map(|a| &a.files),
            )
            .collect();
        for result in results {
            let r = &result.reference;
            if !refs.iter().any(|f| {
                f.source.id == r.source.id
                    && f.owner_id == r.owner_id
                    && moodle::url_key(&f.source.url) == moodle::url_key(&r.source.url)
            }) {
                return Err("unobserved source material".into());
            }
            if map.insert(r.source.id.clone(), result).is_some() {
                return Err("duplicate source material".into());
            }
            if let Ok(f) = &result.staged {
                if f.source().id != r.source.id
                    || f.owner_id() != r.owner_id
                    || moodle::url_key(f.original_url()) != moodle::url_key(&r.source.url)
                {
                    return Err("mismatched source material".into());
                }
                let relative = f
                    .path()
                    .strip_prefix(f.stage_root())
                    .map_err(|_| "foreign staged path")?
                    .to_str()
                    .ok_or("invalid staged path")?;
                let path = discovery::relative_file(f.stage_root(), relative)?;
                let metadata = fs::metadata(path).map_err(|_| "missing staged file")?;
                if !metadata.is_file() || metadata.len() != f.bytes() || f.bytes() > f.max_bytes() {
                    return Err("invalid staged file".into());
                }
            }
        }
    }
    Ok(map)
}
fn equal_stages(a: &http::StagedFile, b: &http::StagedFile) -> Result<bool, String> {
    use std::io::Read;
    if a.bytes() != b.bytes() {
        return Ok(false);
    }
    let expected = a.bytes();
    let mut received = 0;
    workspace::safe_path(a.path())?;
    workspace::safe_path(b.path())?;
    let mut a = fs::File::open(a.path())
        .map_err(|_| "material-read-failed")?
        .take(a.bytes());
    let mut b = fs::File::open(b.path())
        .map_err(|_| "material-read-failed")?
        .take(b.bytes());
    let mut left = [0; 8192];
    let mut right = [0; 8192];
    loop {
        let n = a.read(&mut left).map_err(|_| "material-read-failed")?;
        if n == 0 {
            if received != expected {
                return Err("staged-source-changed".into());
            }
            return Ok(b.read(&mut right).map_err(|_| "material-read-failed")? == 0);
        }
        received += n as u64;
        b.read_exact(&mut right[..n])
            .map_err(|_| "material-read-failed")?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}
fn render(
    note: &Note<'_>,
    course: &Course,
    path: &str,
    map: &LinkMap,
    hubs: &BTreeMap<String, String>,
) -> Result<Vec<u8>, String> {
    let s = if let Some(a) = note.activity {
        md::render_activity(a, path, map)?
    } else {
        md::render_course_with_hubs(course, path, map, hubs)?
    };
    Ok(s.into_bytes())
}
pub fn import_saved(
    html: &Path,
    destination: &Path,
    code_override: Option<&str>,
) -> Result<ImportReport, String> {
    import_saved_with_sink(html, destination, code_override, &mut Console)
}

pub fn import_saved_with_sink(
    html: &Path,
    destination: &Path,
    code_override: Option<&str>,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    sink.event(phase_event("pages"));
    if sink.cancelled() {
        return Err("import: cancelled".into());
    }
    let course = moodle::read_saved_course(html, code_override)?;
    publish_course_with_sink(&course, destination, MaterialInput::Saved, sink)
}
pub fn publish_course(
    course: &Course,
    destination: &Path,
    materials: MaterialInput<'_>,
) -> Result<ImportReport, String> {
    publish_course_with_sink(course, destination, materials, &mut Console)
}

fn publish_course_with_sink(
    course: &Course,
    destination: &Path,
    materials: MaterialInput<'_>,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let input_dir = if matches!(materials, MaterialInput::Saved) {
        Some(
            course
                .input_dir
                .as_deref()
                .ok_or("saved course has no local input provenance")?,
        )
    } else {
        None
    };
    let live = trusted_materials(course, materials)?;
    workspace::safe_path(destination)?;
    let destination = if destination.is_absolute() {
        destination.to_owned()
    } else {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join(destination)
    };
    let manifest_path = destination.join(format!("{}.toml", course.code));
    workspace::safe_path(&manifest_path)?;
    let (mut doc, original) = if manifest_path.exists() {
        let (d, bytes) = manifest::load(&manifest_path)?;
        (d, Some(bytes))
    } else {
        (manifest::new_subject(&course.code, &course.title), None)
    };
    if doc.get("code").and_then(Item::as_str) != Some(&course.code) {
        return Err("destination manifest code conflicts with course".into());
    }
    if let Some(source) = doc
        .get("moodle")
        .and_then(|t| t.get("source_id"))
        .and_then(Item::as_str)
    {
        if source != course.source.id {
            return Err("destination belongs to another Moodle course".into());
        }
    }
    if destination.is_dir() {
        for e in fs::read_dir(&destination).map_err(|e| e.to_string())? {
            let path = e.map_err(|e| e.to_string())?.path();
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if path.extension().is_some_and(|e| e == "toml")
                && stem != course.code
                && workspace::code(stem).is_ok()
            {
                return Err("destination contains another subject manifest".into());
            }
        }
    }
    store::validate_metadata(&destination, &doc)?;
    let historical = doc.clone();
    let mut organisation = Vec::new();
    field(&mut doc, "source_id", &course.source.id)?;
    field(&mut doc, "source_url", &course.source.url)?;
    field(&mut doc, "source_title", &course.title)?;
    let mut reserved: BTreeSet<String> = doc
        .get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
        .filter_map(|t| store::get(t, "id").map(str::to_owned))
        .collect();
    let (destination_links, input_links, input_diagnostics) = if let Some(input) = input_dir {
        let (dest, _) = md::resolve_local_files(course, &destination, &doc)?;
        let (src, diagnostics) = md::resolve_local_files(course, input, &doc)?;
        (dest, src, diagnostics)
    } else {
        let mut dest = LinkMap::new();
        for f in course.direct_files.values().flatten().chain(
            course
                .sections
                .iter()
                .flat_map(|s| &s.activities)
                .flat_map(|a| &a.files),
        ) {
            if let Some(path) = store::artifact_for_url(&doc, &f.owner_id, &f.source.url)
                .and_then(|t| store::get(t, "path"))
            {
                if discovery::relative_file(&destination, path).is_ok_and(|p| p.is_file()) {
                    dest.insert(moodle::url_key(&f.source.url), path.into());
                }
            }
        }
        (dest, LinkMap::new(), vec![])
    };
    let mut diagnostics = course.diagnostics.clone();
    let mut binary_inputs = vec![];
    let mut unavailable = Vec::new();
    let mut notes = BTreeMap::new();
    // Links the user imported separately ("Import more") resolve to their local copies.
    let mut retained_links = super::web::artifact_links(&destination, &doc, Some("extra:"));
    for a in course.sections.iter().flat_map(|s| &s.activities) {
        if a.detail_html.is_none() && a.kind != ActivityKind::Resource {
            if let Some(path) = store::artifact_for_url(&doc, &a.source.id, &a.source.url)
                .and_then(|t| store::get(t, "path"))
            {
                if discovery::relative_file(&destination, path).is_ok_and(|p| p.is_file()) {
                    retained_links.insert(moodle::url_key(&a.source.url), path.into());
                }
            }
        }
    }
    let mut hub_sections = Vec::new();
    for s in &course.sections {
        let preferred = s
            .capture_dir
            .as_ref()
            .and_then(|p| p.strip_prefix(input_dir?).ok())
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| name(&s.title, "section"));
        let sid = store::upsert_section(&mut doc, s, &preferred)?;
        let section_path = manifest::entries(&doc, "sections")?
            .iter()
            .find(|t| store::get(t, "id") == Some(&sid))
            .and_then(|t| store::get(t, "path"))
            .unwrap()
            .to_owned();
        hub_sections.push((s, section_path.clone()));
        for context in s.activities.iter().map(Some).chain(std::iter::once(None)) {
            if let Some(a) = context {
                if let Some(old) = manifest::entries(&historical, "items")?
                    .iter()
                    .find(|t| store::get(t, "source_id") == Some(&a.source.id))
                {
                    if store::get(old, "source_title").is_some_and(|t| t != a.title) {
                        organisation.push(OrganisationChange {
                            source_id: a.source.id.clone(),
                            work_item_id: store::get(old, "id").map(str::to_owned),
                            title: a.title.clone(),
                            reason: "title-changed",
                        });
                    }
                }
            }
            let direct = course
                .direct_files
                .get(&s.source.id)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let (owner_id, owner_title, assignment, refs) = if let Some(a) = context {
                (
                    a.source.id.as_str(),
                    a.title.as_str(),
                    a.kind == ActivityKind::Assignment,
                    a.files.as_slice(),
                )
            } else {
                (course.source.id.as_str(), s.title.as_str(), false, direct)
            };
            let directory = context
                .and_then(|a| a.capture.as_ref())
                .and_then(|p| p.parent())
                .and_then(|p| p.strip_prefix(input_dir?).ok())
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| {
                    if context.is_some() {
                        format!("{section_path}/{}", name(owner_title, "activity"))
                    } else {
                        section_path.clone()
                    }
                });
            let mut groups: BTreeMap<String, Vec<&FileReference>> = BTreeMap::new();
            for f in refs {
                let key = moodle::url_key(&f.source.url);
                let local = input_links
                    .get(&key)
                    .or_else(|| destination_links.get(&key));
                // A physical match is evidence for intro/content aliases only within this owner.
                let group = if matches!(materials, MaterialInput::Live(_)) {
                    if let Some(Ok(staged)) = live.get(&f.source.id).map(|m| &m.staged) {
                        format!("remote:{}", moodle::url_key(staged.final_url()))
                    } else if let Some(id) = store::artifact_for_url(&doc, owner_id, &f.source.url)
                        .and_then(|t| store::get(t, "id"))
                    {
                        format!("artifact:{id}")
                    } else {
                        format!("url:{key}")
                    }
                } else {
                    local
                        .map(|p| format!("local:{p}"))
                        .unwrap_or_else(|| format!("url:{key}"))
                };
                groups.entry(group).or_default().push(f);
            }
            // One file linked by unrelated URLs of this owner (a folder entry and the folder
            // description) is stored once: identical bytes under one file name join the
            // earlier group, unless both are folder entries (e.g. c203/Makefile, c206/Makefile).
            // When both were stored before, the folder entry's copy stays and the other is
            // retired if unchanged; with user progress or edits both stay as they are.
            let staged = |g: &[&FileReference]| {
                g.iter()
                    .find_map(|f| live.get(&f.source.id).and_then(|m| m.staged.as_ref().ok()))
            };
            let entry = |g: &[&FileReference]| g.iter().any(|f| f.source.url.contains("/content/"));
            let mut merged: Vec<Vec<&FileReference>> = vec![];
            for refs in groups.into_values() {
                let mut target = None;
                if let (MaterialInput::Live(_), Some(stage)) = (&materials, staged(&refs[..])) {
                    for (n, kept) in merged.iter().enumerate() {
                        let Some(other) = staged(&kept[..]) else {
                            continue;
                        };
                        if !(entry(&kept[..]) && entry(&refs[..]))
                            && md::file_name(other.final_url()) == md::file_name(stage.final_url())
                            && equal_stages(other, stage)?
                        {
                            target = Some(n);
                            break;
                        }
                    }
                }
                let Some(n) = target else {
                    merged.push(refs);
                    continue;
                };
                let stored = |g: &[&FileReference]| {
                    g.iter().find_map(|f| {
                        store::artifact_for_url(&doc, owner_id, &f.source.url)
                            .and_then(|t| store::get(t, "id"))
                            .map(str::to_owned)
                    })
                };
                let retire = match (stored(&refs[..]), stored(&merged[n][..])) {
                    (Some(mine), Some(kept)) if mine != kept => Some(
                        if entry(&refs[..]) && !entry(&merged[n][..]) { kept } else { mine },
                    ),
                    _ => None,
                };
                let joined = match retire {
                    Some(id) => store::retire_unchanged(&destination, &mut doc, &id)?,
                    None => true,
                };
                if joined {
                    merged[n].extend(refs);
                } else {
                    merged.push(refs);
                }
            }
            for mut refs in merged {
                let stages: Vec<_> = refs
                    .iter()
                    .filter_map(|f| live.get(&f.source.id).and_then(|m| m.staged.as_ref().ok()))
                    .collect();
                if let Some(first) = stages.first() {
                    for next in stages.iter().skip(1) {
                        if !equal_stages(first, next)? {
                            return Err("conflicting downloaded source aliases".into());
                        }
                    }
                }
                refs.sort_by_key(|f| (!f.source.url.contains("/content/"), f.source.url.clone()));
                let mut f = refs[0];
                let existing_work: BTreeSet<_> = refs
                    .iter()
                    .filter_map(|f| {
                        store::artifact_for_url(&doc, owner_id, &f.source.url)
                            .and_then(|t| store::get(t, "work_item_id"))
                    })
                    .collect();
                if existing_work.len() > 1 {
                    return Err(format!(
                        "{}: multiple existing work items now match one file; reconcile their progress in the manifest before retrying",
                        owner_title
                    ));
                }
                let existing = refs
                    .iter()
                    .find_map(|f| store::artifact_for_url(&doc, owner_id, &f.source.url));
                let primary = existing
                    .and_then(|t| store::get(t, "source_url"))
                    .map(str::to_owned);
                if let Some(primary) = &primary {
                    if let Some(found) = refs.iter().find(|f| &f.source.url == primary) {
                        f = found;
                    }
                }
                let source = Source {
                    id: existing
                        .and_then(|t| store::get(t, "work_item_id"))
                        .and_then(|id| {
                            manifest::entries(&doc, "items")
                                .ok()?
                                .iter()
                                .find(|t| store::get(t, "id") == Some(id))
                                .and_then(|t| store::get(t, "source_id"))
                        })
                        .unwrap_or(&f.source.id)
                        .to_owned(),
                    url: primary.unwrap_or_else(|| f.source.url.clone()),
                };
                let key = moodle::url_key(&f.source.url);
                let source_path = if input_dir.is_some() {
                    input_links
                        .get(&key)
                        .map(|p| input_dir.unwrap().join(p))
                        .or_else(|| {
                            // Untracked destination downloads are evidence; tracked local edits are not upstream.
                            if existing.and_then(|t| store::get(t, "path")).is_none() {
                                destination_links.get(&key).map(|p| destination.join(p))
                            } else {
                                None
                            }
                        })
                } else {
                    None
                };
                let retained_baselines = if source_path.is_none()
                    && destination_links.contains_key(&key)
                    && input_dir.is_some()
                {
                    Some(existing.and_then(|t| store::artifact_baseline_paths(&destination,t)).ok_or("saved source unavailable and artifact baseline missing; existing files preserved")?)
                } else {
                    None
                };
                let fallback_filename = stages
                    .first()
                    .and_then(|f| md::file_name(f.final_url()))
                    .or_else(|| md::file_name(&f.source.url))
                    .filter(|n| n != "view.php" && n != "pluginfile.php")
                    .unwrap_or_else(|| {
                        if f.label.is_empty() {
                            "resource.bin".into()
                        } else {
                            name(&f.label, "resource.bin")
                        }
                    });
                let relative_source = if input_dir.is_none() {
                    md::folder_file_suffix(&f.source.url).or_else(|| {
                        stages
                            .first()
                            .and_then(|f| md::folder_file_suffix(f.final_url()))
                    })
                } else {
                    None
                };
                let preferred = destination_links
                    .get(&key)
                    .cloned()
                    .or_else(|| input_links.get(&key).cloned())
                    .unwrap_or_else(|| {
                        format!(
                            "{directory}/{}",
                            relative_source
                                .as_ref()
                                .map(|p| p
                                    .components()
                                    .map(|c| name(&c.as_os_str().to_string_lossy(), "file"))
                                    .collect::<Vec<_>>()
                                    .join("/"))
                                .unwrap_or_else(|| name(&fallback_filename, "resource.bin"))
                        )
                    });
                let work = if assignment {
                    None
                } else {
                    Some(store::upsert_work(
                        &mut doc,
                        &source,
                        &sid,
                        &fallback_filename,
                        "file",
                        destination_links.get(&key).map(String::as_str),
                    )?)
                };
                let id = artifact_id(&doc, owner_id, &source.url, &mut reserved);
                let aliases: Vec<_> = refs.iter().map(|f| f.source.url.clone()).collect();
                let data = if let Some(first) = stages.first() {
                    Some(BytesSource::Live(first))
                } else if let Some(p) = &source_path {
                    Some(BytesSource::File(p.clone()))
                } else {
                    retained_baselines.map(|(a, b)| BytesSource::Baselines(a, b))
                };
                let i = store::ArtifactInput {
                    id,
                    owner_source_id: owner_id.to_owned(),
                    work_item_id: work,
                    source_url: source.url,
                    source_urls: aliases,
                    preferred_path: preferred,
                    upstream: vec![],
                    rendered: vec![],
                    reuse_local: stages.first().map(|f| f.path().to_owned()).or(source_path),
                };
                if data.is_none() {
                    let transfer_error = refs.iter().find_map(|reference| {
                        live.get(&reference.source.id)
                            .and_then(|material| material.staged.as_ref().err())
                    });
                    let transfer_diagnostic = transfer_error.map(ToString::to_string);
                    let ambiguous = refs.iter().any(|f| {
                        input_diagnostics
                            .iter()
                            .any(|d| d.source_id == f.source.id && d.code == "ambiguous-local-file")
                    });
                    store::record_failure(
                        &mut doc,
                        &i,
                        if input_dir.is_none() {
                            "failed"
                        } else if ambiguous {
                            "ambiguous"
                        } else {
                            "unavailable"
                        },
                        if input_dir.is_none() {
                            transfer_diagnostic
                                .as_deref()
                                .unwrap_or("live file transfer unavailable")
                        } else {
                            "no uniquely matched saved file"
                        },
                    )?;
                    diagnostics.push(Diagnostic {
                        source_id: f.source.id.clone(),
                        code: if input_dir.is_none() {
                            transfer_error.map_or("download-failed", |error| error.code)
                        } else if ambiguous {
                            "ambiguous-local-file"
                        } else {
                            "unavailable-file"
                        },
                        message: match transfer_diagnostic {
                            Some(error) => format!("{}: {}: {error}", owner_title, f.label),
                            None => format!("{}: {}", owner_title, f.label),
                        },
                    });
                    unavailable.push((
                        f.source.id.clone(),
                        f.label.clone(),
                        if ambiguous {
                            "ambiguous-local-file"
                        } else {
                            "unavailable-file"
                        },
                    ));
                    if let Some(path) = destination_links.get(&key) {
                        for alias in &i.source_urls {
                            retained_links.insert(moodle::url_key(alias), path.clone());
                        }
                    }
                } else {
                    let pending = Pending {
                        input: i,
                        source: data.unwrap(),
                    };
                    if let Some(old) = binary_inputs
                        .iter_mut()
                        .find(|p: &&mut Pending<'_>| p.input.id == pending.input.id)
                    {
                        match (&old.source, &pending.source) {
                            (BytesSource::Live(a), BytesSource::Live(b)) if equal_stages(a, b)? => {
                                for alias in pending.input.source_urls {
                                    if !old.input.source_urls.contains(&alias) {
                                        old.input.source_urls.push(alias);
                                    }
                                }
                            }
                            _ => return Err("conflicting pending source aliases".into()),
                        }
                    } else {
                        binary_inputs.push(pending);
                    }
                }
            }
            let Some(a) = context else {
                continue;
            };
            if a.kind == ActivityKind::Resource {
                continue;
            }
            if a.detail_html.is_some() {
                let work = if matches!(
                    a.kind,
                    ActivityKind::Assignment | ActivityKind::Page | ActivityKind::Resource
                ) {
                    Some(store::upsert_work(
                        &mut doc, &a.source, &sid, &a.title, "note", None,
                    )?)
                } else {
                    None
                };
                let id = artifact_id(&doc, &a.source.id, &a.source.url, &mut reserved);
                let input = store::ArtifactInput {
                    id,
                    owner_source_id: a.source.id.clone(),
                    work_item_id: work,
                    source_url: a.source.url.clone(),
                    source_urls: vec![],
                    preferred_path: format!("{directory}/index.md"),
                    upstream: vec![],
                    rendered: vec![],
                    reuse_local: None,
                };
                notes.insert(
                    moodle::url_key(&a.source.url),
                    Note {
                        input,
                        activity: Some(a),
                    },
                );
            } else if matches!(
                a.kind,
                ActivityKind::Assignment | ActivityKind::Page | ActivityKind::Resource
            ) {
                store::upsert_work(&mut doc, &a.source, &sid, &a.title, "note", None)?;
            }
        }
    }
    let id = artifact_id(&doc, &course.source.id, &course.source.url, &mut reserved);
    field(&mut doc, "root_artifact_id", &id)?;
    let root_key = moodle::url_key(&course.source.url);
    notes.insert(
        root_key.clone(),
        Note {
            input: store::ArtifactInput {
                id,
                owner_source_id: course.source.id.clone(),
                work_item_id: None,
                source_url: course.source.url.clone(),
                source_urls: vec![],
                preferred_path: format!("{}.md", course.code),
                upstream: vec![],
                rendered: vec![],
                reuse_local: None,
            },
            activity: None,
        },
    );
    store::validate_metadata(&destination, &doc)?;
    manifest::refresh_progress(&mut doc)?;
    for i in &binary_inputs {
        discovery::relative_file(&destination, &i.input.preferred_path)?;
    }
    for note in notes.values() {
        discovery::relative_file(&destination, &note.input.preferred_path)?;
    }
    let (blocked, cycle_diagnostics) = md::cycle_source_links(&course)?;
    diagnostics.extend(cycle_diagnostics);
    let mut graph = md::note_dependencies(&course);
    let aliases = md::note_aliases(&course);
    for (consumer, edges) in &mut graph {
        if let Some(keys) = blocked.get(consumer) {
            edges.retain(|target| !keys.contains(target));
        }
    }
    if sink.cancelled() {
        return Err("import: cancelled".into());
    }
    // Publication is indivisible with respect to cancellation.
    sink.event(phase_event("publish"));
    workspace::ensure_dir(&destination)?;
    for s in manifest::entries(&doc, "sections")? {
        if let Some(path) = store::get(s, "path") {
            workspace::ensure_dir(&discovery::relative_file(&destination, path)?)?;
        }
    }
    let mut links = retained_links;
    let mut local_change = false;
    let total = binary_inputs.len() + unavailable.len();
    let mut done = 0;
    sink.event(count_event("files", 0, Some(total)));
    for (source_id, title, code) in unavailable {
        done += 1;
        sink.event(file_event(
            done,
            total,
            &source_id,
            &title,
            "failed",
            Some((code, "No uniquely matched saved file")),
        ));
    }
    for mut pending in binary_inputs {
        done += 1;
        if let Err(code) = load(&mut pending) {
            sink.event(file_event(
                done,
                total,
                &pending.input.id,
                &pending.input.preferred_path,
                "failed",
                Some(("material-read-failed", &code)),
            ));
            store::record_failure(&mut doc, &pending.input, "failed", &code)?;
            diagnostics.push(Diagnostic {
                source_id: pending.input.owner_source_id.clone(),
                code: "material-read-failed",
                message: code,
            });
            if let Some(path) = store::artifact(&doc, &pending.input.id)
                .and_then(|t| store::get(t, "path"))
                .filter(|p| discovery::relative_file(&destination, p).is_ok_and(|f| f.is_file()))
            {
                for alias in &pending.input.source_urls {
                    links.insert(moodle::url_key(alias), path.into());
                }
            }
            continue;
        }
        let provenance = if matches!(pending.source, BytesSource::Baselines(..)) {
            MaterialProvenance::RetainedBaseline
        } else {
            MaterialProvenance::ObservedBytes
        };
        let i = pending.input;
        let assessment = store::assess_artifact(
            &destination,
            &historical,
            &i,
            SemanticKind::Binary,
            None,
            provenance,
            &ContentAuthority::Complete,
        )?;
        let result =
            store::publish_assessed_artifact(&destination, &mut doc, &i, None, &assessment)?;
        let outcome = match result.outcome {
            store::PublicationOutcome::Unchanged => "unchanged",
            store::PublicationOutcome::Added
            | store::PublicationOutcome::ContentUpdated
            | store::PublicationOutcome::Recovered
            | store::PublicationOutcome::OrganisationPublished => "downloaded",
            store::PublicationOutcome::Failed => "failed",
            store::PublicationOutcome::Conflict
            | store::PublicationOutcome::ComparisonUnverified
            | store::PublicationOutcome::RetainedIncomplete => "skipped",
        };
        sink.event(file_event(
            done,
            total,
            &i.id,
            &i.preferred_path,
            outcome,
            None,
        ));
        sink.event(count_event("files", done, Some(total)));
        local_change |= store::publishes_local_change(result.outcome);
        diagnostics.extend(result.diagnostics);
        if result.path.is_some() {
            set_work_path(&mut doc, i.work_item_id.as_deref(), result.path.as_deref());
        }
        if let Some(path) = result.path {
            links.insert(moodle::url_key(&i.source_url), path.clone());
            for alias in &i.source_urls {
                links.insert(moodle::url_key(alias), path.clone());
            }
        }
    }
    // Hubs are generated notes without work items; their owner IDs must stay under the course.
    let mut hubs = Vec::new();
    let mut hub_paths = BTreeMap::new();
    let mut taken = BTreeSet::new();
    for (section, section_path) in &hub_sections {
        let owner = format!(
            "{}:cm:hub-{}",
            course.source.id,
            section.source.id.rsplit(':').next().unwrap()
        );
        let id = artifact_id(&doc, &owner, &section.source.url, &mut reserved);
        let preferred = format!("{section_path}/{}.md", name(&section.title, "section"));
        let predicted = match first_path(&doc, &id) {
            Some(path) => path,
            None => {
                store::select_artifact_path(&destination, &doc, &id, &preferred, false, &taken)?
            }
        };
        taken.insert(predicted.clone());
        hub_paths.insert(section.source.id.clone(), predicted.clone());
        hubs.push(Hub {
            section,
            predicted,
            input: store::ArtifactInput {
                id,
                owner_source_id: owner,
                work_item_id: None,
                source_url: section.source.url.clone(),
                source_urls: vec![],
                preferred_path: preferred,
                upstream: vec![],
                rendered: vec![],
                reuse_local: None,
            },
        });
    }
    let root_artifact = notes[&root_key].input.id.clone();
    let mut completed = BTreeSet::new();
    let mut root_note = None;
    while !notes.is_empty() {
        let key = notes
            .keys()
            .find(|k| {
                graph.get(*k).is_none_or(|edges| {
                    edges
                        .iter()
                        .all(|e| completed.contains(e) || !notes.contains_key(e))
                })
            })
            .cloned()
            .ok_or("cyclic publication order")?;
        let mut note = notes.remove(&key).unwrap();
        let observation = refresh::observe_note(
            match note.activity {
                Some(a) => NoteInput::Activity(a),
                None => NoteInput::Root(course),
            },
            true,
        );
        let mut map = links.clone();
        if let Some(keys) = blocked.get(&key) {
            for k in keys {
                map.remove(k);
            }
        }
        note.input.upstream = render(
            &note,
            &course,
            &note.input.preferred_path,
            &LinkMap::new(),
            &BTreeMap::new(),
        )?;
        let current = store::artifact(&doc, &note.input.id)
            .and_then(|t| store::get(t, "path"))
            .unwrap_or(&note.input.preferred_path)
            .to_owned();
        note.input.rendered = render(&note, &course, &current, &map, &hub_paths)?;
        let kind = if note.activity.is_some() {
            SemanticKind::Activity
        } else {
            SemanticKind::Root
        };
        let assessment = store::assess_artifact(
            &destination,
            &historical,
            &note.input,
            kind,
            Some(&observation),
            MaterialProvenance::ObservedBytes,
            &ContentAuthority::Complete,
        )?;
        if let refresh::Projection::Known(new) = &observation {
            if let Some(old) = store::artifact(&historical, &note.input.id) {
                if let Some(versions) = old.get("versions").and_then(Item::as_array_of_tables) {
                    if let Some(v) = versions.iter().last() {
                        if let Ok(old) = store::load_observation(
                            &destination,
                            v,
                            &note.input.id,
                            &note.input.owner_source_id,
                            kind,
                            &format!("version:{}", versions.len()),
                        ) {
                            for r in &new.organisation {
                                if old
                                    .organisation
                                    .iter()
                                    .find(|old| old.source_id == r.source_id)
                                    .is_some_and(|old| old.title != r.title)
                                    && !organisation.iter().any(|o| o.source_id == r.source_id)
                                {
                                    organisation.push(OrganisationChange {
                                        source_id: r.source_id.clone(),
                                        work_item_id: note.input.work_item_id.clone(),
                                        title: r.title.clone(),
                                        reason: "title-changed",
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        let selected = store::select_artifact_path(
            &destination,
            &doc,
            &note.input.id,
            &note.input.preferred_path,
            assessment.upstream == ContentComparison::Changed
                || (assessment.upstream == ContentComparison::Same && assessment.rendered_changed),
            &BTreeSet::new(),
        )?;
        note.input.preferred_path = selected;
        note.input.rendered = render(&note, &course, &note.input.preferred_path, &map, &hub_paths)?;
        let result = store::publish_assessed_artifact(
            &destination,
            &mut doc,
            &note.input,
            Some(&observation),
            &assessment,
        )?;
        local_change |= store::publishes_local_change(result.outcome);
        diagnostics.extend(result.diagnostics);
        if result.path.is_some() {
            set_work_path(
                &mut doc,
                note.input.work_item_id.as_deref(),
                result.path.as_deref(),
            );
        }
        if let Some(path) = result.path {
            for (alias, owner) in &aliases {
                if owner == &key {
                    links.insert(alias.clone(), path.clone());
                }
            }
            if key == root_key {
                root_note = Some(path);
            }
        }
        completed.insert(key);
    }
    let root_path = first_path(&doc, &root_artifact)
        .or_else(|| root_note.clone())
        .unwrap_or_else(|| format!("{}.md", course.code));
    for mut hub in hubs {
        let bytes =
            md::render_section_hub(course, hub.section, &hub.predicted, &root_path, &links)?
                .into_bytes();
        hub.input.upstream = bytes.clone();
        hub.input.rendered = bytes;
        let assessment = store::assess_artifact(
            &destination,
            &historical,
            &hub.input,
            SemanticKind::Binary,
            None,
            MaterialProvenance::ObservedBytes,
            &ContentAuthority::Complete,
        )?;
        hub.input.preferred_path = store::select_artifact_path(
            &destination,
            &doc,
            &hub.input.id,
            &hub.input.preferred_path,
            assessment.upstream == ContentComparison::Changed
                || (assessment.upstream == ContentComparison::Same && assessment.rendered_changed),
            &BTreeSet::new(),
        )?;
        let result = store::publish_assessed_artifact(
            &destination,
            &mut doc,
            &hub.input,
            None,
            &assessment,
        )?;
        local_change |= store::publishes_local_change(result.outcome);
        diagnostics.extend(result.diagnostics);
    }
    let known_items: BTreeSet<&str> = manifest::entries(&historical, "items")?
        .iter()
        .filter_map(|t| store::get(t, "id"))
        .collect();
    local_change |= manifest::entries(&doc, "items")?
        .iter()
        .filter_map(|t| store::get(t, "id"))
        .any(|id| !known_items.contains(id));
    if local_change {
        store::record_local_update(&mut doc)?;
    }
    store::validate_metadata(&destination, &doc)?;
    manifest::refresh_progress(&mut doc)?;
    let bytes = doc.to_string();
    match original {
        Some(old) if old == bytes.as_bytes() => (),
        Some(old) => manifest::replace_checked(&manifest_path, &old, &doc)
            .map_err(|e| format!("{e}; published files preserved, retry import"))?,
        None => manifest::publish_new(&manifest_path, &doc)?,
    }
    for change in &organisation {
        diagnostics.push(Diagnostic {
            source_id: change.source_id.clone(),
            code: "organisation-change",
            message: format!("organisation: {} ({})", change.title, change.reason),
        });
    }
    Ok(ImportReport {
        manifest: manifest_path,
        root_note,
        work_items: manifest::entries(&doc, "items")?.len(),
        diagnostics,
        organisation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::http::tests::{Server, reply, runtime, session};
    use crate::import::http::{Limits, OwnedStage};
    #[test]
    fn should_store_a_file_linked_by_folder_entry_and_description_once() {
        let pdf = |body: &'static [u8]| reply(200, "Content-Type: application/pdf\r\n", body, true);
        let denied = || reply(403, "", b"denied", true);
        let (slides, older, same) = (&b"%PDF-1.4\nslides"[..], &b"%PDF-1.4\nolder"[..], &b"%PDF-1.4\nsame"[..]);
        let mut replies = vec![pdf(slides), denied(), pdf(older), denied()];
        for _ in 0..3 {
            replies.extend([pdf(slides), denied(), pdf(slides), denied(), pdf(same), denied(), pdf(same), denied()]);
        }
        let server = Server::new(replies);
        let course = moodle::read_course_html(
            include_str!("../../tests/fixtures/moodle/ial-course.html"),
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        let owner = course
            .sections
            .iter()
            .flat_map(|s| &s.activities)
            .find(|a| a.source.id.ends_with(":cm:712821"))
            .unwrap()
            .source
            .id
            .clone();
        let file = |path: &str| FileReference {
            source: Source {
                id: format!("{owner}:file:{path}"),
                url: server.url(&format!("/pluginfile.php/1372005/mod_folder/{path}")).to_string(),
            },
            owner_id: owner.clone(),
            label: "pdf".into(),
        };
        let content = file("content/0/01_Uvod.pdf?forcedownload=1");
        let intro = file("intro/01_Uvod.pdf");
        let c203 = file("content/0/c203/a.pdf");
        let c206 = file("content/0/c206/a.pdf");
        let with_files = |files: Vec<FileReference>| {
            let mut c = course.clone();
            for a in c.sections.iter_mut().flat_map(|s| s.activities.iter_mut()) {
                if a.source.id == owner {
                    a.files = files.clone();
                }
            }
            c
        };
        let session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let out = stage.root().join("subject");
        let mut publish = |files: Vec<FileReference>| {
            let materials: Vec<_> = files
                .iter()
                .map(|r| MaterialResult {
                    staged: runtime().block_on(session.download(r, &mut stage, &Limits::new(1, 1).unwrap())),
                    reference: r.clone(),
                })
                .collect();
            publish_course(&with_files(files), &out, MaterialInput::Live(&materials)).unwrap()
        };
        let dir = "Přednášky/Prezentace k přednáškám";

        // An earlier import stored the description link as a second copy (here: other bytes).
        let first = publish(vec![content.clone(), intro.clone()]);
        assert!(out.join(format!("{dir}/01_Uvod-2.pdf")).is_file());

        // Identical bytes under one name are one file: the copy goes, links point to the first.
        publish(vec![content.clone(), intro.clone(), c203.clone(), c206.clone()]);
        let (doc, _) = manifest::load(&first.manifest).unwrap();
        assert!(!out.join(format!("{dir}/01_Uvod-2.pdf")).exists());
        assert_eq!(fs::read(out.join(format!("{dir}/01_Uvod.pdf"))).unwrap(), slides);
        let mine: Vec<_> = manifest::entries(&doc, "artifacts")
            .unwrap()
            .iter()
            .filter(|t| store::get(t, "owner_source_id") == Some(owner.as_str()))
            .filter_map(|t| store::get(t, "path").map(str::to_owned))
            .collect();
        assert_eq!(
            mine.iter().filter(|p| p.ends_with("01_Uvod.pdf") || p.ends_with("01_Uvod-2.pdf")).count(),
            1,
            "{mine:?}"
        );
        let links = super::super::web::artifact_links(&out, &doc, None);
        assert_eq!(
            links.get(&moodle::url_key(&intro.source.url)).map(String::as_str),
            Some(format!("{dir}/01_Uvod.pdf").as_str())
        );
        assert!(
            !manifest::entries(&doc, "items")
                .unwrap()
                .iter()
                .any(|t| store::get(t, "path").is_some_and(|p| p.ends_with("01_Uvod-2.pdf")))
        );
        // Two entries of one folder stay two files even when identical.
        assert!(out.join(format!("{dir}/c203/a.pdf")).is_file());
        assert!(out.join(format!("{dir}/c206/a.pdf")).is_file());

        // Importing the same again changes nothing.
        let before = fs::read(&first.manifest).unwrap();
        publish(vec![content.clone(), intro.clone(), c203.clone(), c206.clone()]);
        assert_eq!(fs::read(&first.manifest).unwrap(), before);
    }

    #[test]
    fn should_keep_a_duplicate_copy_that_has_progress() {
        let pdf = |body: &'static [u8]| reply(200, "Content-Type: application/pdf\r\n", body, true);
        let denied = || reply(403, "", b"denied", true);
        let server = Server::new(vec![
            pdf(b"%PDF-1.4\nslides"), denied(), pdf(b"%PDF-1.4\nolder"), denied(),
            pdf(b"%PDF-1.4\nslides"), denied(), pdf(b"%PDF-1.4\nslides"), denied(),
        ]);
        let course = moodle::read_course_html(
            include_str!("../../tests/fixtures/moodle/ial-course.html"),
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        let mut c = course.clone();
        let activity = c
            .sections
            .iter_mut()
            .flat_map(|s| s.activities.iter_mut())
            .find(|a| a.source.id.ends_with(":cm:712821"))
            .unwrap();
        let owner = activity.source.id.clone();
        let file = |path: &str| FileReference {
            source: Source {
                id: format!("{owner}:file:{path}"),
                url: server.url(&format!("/pluginfile.php/1372005/mod_folder/{path}")).to_string(),
            },
            owner_id: owner.clone(),
            label: "pdf".into(),
        };
        activity.files = vec![file("content/0/01_Uvod.pdf"), file("intro/01_Uvod.pdf")];
        let session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let out = stage.root().join("subject");
        let mut publish = || {
            let materials: Vec<_> = activity_files(&c)
                .into_iter()
                .map(|r| MaterialResult {
                    staged: runtime().block_on(session.download(&r, &mut stage, &Limits::new(1, 1).unwrap())),
                    reference: r,
                })
                .collect();
            publish_course(&c, &out, MaterialInput::Live(&materials)).unwrap()
        };
        let first = publish();
        let text = fs::read_to_string(&first.manifest).unwrap();
        let copy = text
            .split("[[items]]")
            .find(|t| t.contains("01_Uvod-2.pdf"))
            .unwrap()
            .to_owned();
        let rated = copy.replacen("kind = \"file\"", "kind = \"file\"\nrating = 3", 1);
        fs::write(&first.manifest, text.replace(&copy, &rated)).unwrap();
        publish();
        let dir = "Přednášky/Prezentace k přednáškám";
        assert!(out.join(format!("{dir}/01_Uvod.pdf")).is_file());
        assert!(out.join(format!("{dir}/01_Uvod-2.pdf")).is_file());
        assert!(fs::read_to_string(&first.manifest).unwrap().contains("rating = 3"));
    }

    fn activity_files(c: &Course) -> Vec<FileReference> {
        c.sections
            .iter()
            .flat_map(|s| &s.activities)
            .flat_map(|a| a.files.clone())
            .filter(|f| f.source.url.starts_with("http://127.0.0.1"))
            .collect()
    }

    #[test]
    fn should_publish_verified_source_not_equal_named_user_file_and_preserve_versions() {
        let body = b"%PDF-1.4\nfirst";
        let server = Server::new(vec![
            reply(200, "Content-Type: application/pdf\r\n", body, true),
            reply(403, "", b"denied", true),
            reply(200, "Content-Type: application/pdf\r\n", body, true),
            reply(403, "", b"denied", true),
            reply(
                200,
                "Content-Type: application/pdf\r\n",
                b"%PDF-1.4\nsecond",
                true,
            ),
            reply(403, "", b"denied", true),
        ]);
        let url = server.url("/manual.pdf").to_string();
        let html = include_str!("../../tests/fixtures/moodle/ial-course.html").replace(
            "<p>Rozdělení studentů do místností.</p>",
            &format!("<a href='{url}'>manual</a>"),
        );
        let c = moodle::read_course_html(
            &html,
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        let reference = c.direct_files.values().flatten().next().unwrap().clone();
        let session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let out = stage.root().join("subject");
        workspace::ensure_dir(&out.join("Organizace zkoušek")).unwrap();
        fs::write(out.join("Organizace zkoušek/manual.pdf"), b"mine").unwrap();
        let material = MaterialResult {
            staged: runtime().block_on(session.download(
                &reference,
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            )),
            reference: reference.clone(),
        };
        let first = publish_course(&c, &out, MaterialInput::Live(&[material])).unwrap();
        let (doc, _) = manifest::load(&first.manifest).unwrap();
        let artifact = store::artifact_for_url(&doc, &c.source.id, &url).unwrap();
        let path = store::get(artifact, "path").unwrap().to_owned();
        assert_eq!(path, "Organizace zkoušek/manual-2.pdf");
        assert_eq!(
            fs::read(out.join("Organizace zkoušek/manual.pdf")).unwrap(),
            b"mine"
        );
        fs::write(
            out.join(first.root_note.as_ref().unwrap()),
            b"my annotations",
        )
        .unwrap();
        let before = fs::read(&first.manifest).unwrap();
        let material = MaterialResult {
            staged: runtime().block_on(session.download(
                &reference,
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            )),
            reference: reference.clone(),
        };
        publish_course(&c, &out, MaterialInput::Live(&[material])).unwrap();
        assert_eq!(fs::read(&first.manifest).unwrap(), before);
        assert_eq!(
            fs::read(out.join(first.root_note.unwrap())).unwrap(),
            b"my annotations"
        );
        let material = MaterialResult {
            staged: runtime().block_on(session.download(
                &reference,
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            )),
            reference,
        };
        let changed = publish_course(&c, &out, MaterialInput::Live(&[material])).unwrap();
        let (doc, _) = manifest::load(&changed.manifest).unwrap();
        let current = store::get(
            store::artifact_for_url(&doc, &c.source.id, &url).unwrap(),
            "path",
        )
        .unwrap();
        assert_ne!(current, path);
        assert_eq!(fs::read(out.join(&path)).unwrap(), body);
        assert!(
            fs::read_to_string(out.join(changed.root_note.unwrap()))
                .unwrap()
                .contains("manual-2-2.pdf")
        );
    }
}
