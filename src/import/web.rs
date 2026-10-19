//! Public course pages outside Moodle (WEB-01..03). One entered URL starts a
//! same-site crawl: pages become Markdown notes, in-scope files are downloaded
//! and off-site links stay URLs. Everything is owned by one `web:` section, so
//! refresh goes through the same artifact reconciliation as Moodle imports and
//! never overwrites a locally edited note or file, its rating or completion.
use super::http::{Limits, LiveError, MoodleSession, OwnedStage, StagedFile, sweep_dead_sessions};
use super::live::interruptible;
use super::refresh::{ContentComparison, MaterialProvenance, SemanticKind};
use super::saved::{name, set_work_path};
use super::sink::{Sink, count_event, file_event, phase_event};
use super::{
    ContentAuthority, Diagnostic, FileReference, ImportReport, LinkMap, Section, Source,
    markdown as md, moodle,
};
use crate::storage::{discovery, import as store, manifest, workspace};
use reqwest::{Url, cookie::Jar};
use scraper::Html;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender};
use toml_edit::{DocumentMut, Item};

const PAGE_BUDGET: usize = 100;
const PAGE_EXTENSIONS: &[&str] = &[
    "php", "html", "htm", "shtml", "xhtml", "asp", "aspx", "jsp", "cgi",
];

pub struct WebTarget {
    pub url: Url,
    /// Path prefix that keeps the crawl on this course's site.
    pub scope: String,
}

impl WebTarget {
    fn contains(&self, url: &Url) -> bool {
        url.origin() == self.url.origin() && url.path().starts_with(&self.scope)
    }
    fn source_id(&self) -> String {
        format!("web:{}", self.url)
    }
}

/// Validates an entered public URL. FIT course pages (`/study/course/<CODE>/...`)
/// are scoped to the whole course directory; other sites to the entered directory.
pub fn web_target(input: &str) -> Result<WebTarget, String> {
    let fail = || format!("web: invalid-url: {input}");
    let cleaned = moodle::clean_url(input, input).ok_or_else(fail)?;
    let mut url = Url::parse(&cleaned).map_err(|_| fail())?;
    if url.host_str().is_none_or(str::is_empty) {
        return Err(fail());
    }
    if url.host_str() == Some("moodle.vut.cz") {
        return Err("web: moodle-url; use import-moodle for Moodle courses".into());
    }
    url.set_fragment(None);
    let segments: Vec<_> = url.path().split('/').collect();
    let scope = if segments.len() > 4
        && segments[1] == "study"
        && segments[2] == "course"
        && !segments[3].is_empty()
    {
        format!("/study/course/{}/", segments[3])
    } else {
        let path = url.path();
        path[..=path.rfind('/').unwrap_or(0)].to_owned()
    };
    Ok(WebTarget { url, scope })
}

fn is_page(url: &Url) -> bool {
    let last = url.path().rsplit('/').next().unwrap_or("");
    match last.rsplit_once('.') {
        None => true,
        Some((_, ext)) => PAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()),
    }
}

fn diagnostic(source: &str, code: &'static str, message: impl Into<String>) -> Diagnostic {
    Diagnostic {
        source_id: source.into(),
        code,
        message: message.into(),
    }
}

pub(crate) struct Page {
    /// Requested URL: the stable identity of the page.
    pub url: String,
    /// Final URL after redirects: the base for relative links.
    pub base: String,
    pub title: String,
    pub document_title: Option<String>,
    pub heading: Option<String>,
    pub content: String,
}

#[derive(Default)]
pub(crate) struct Crawl {
    pub pages: Vec<Page>,
    pub files: Vec<String>,
    pub diagnostics: Vec<Diagnostic>,
    pub truncated: bool,
}

fn read_page(url: &str, base: &str, html: &str) -> (Page, Vec<String>) {
    let doc = Html::parse_document(html);
    let first = |css: &str| {
        doc.select(&moodle::selector(css))
            .next()
            .map(moodle::text)
            .filter(|t| !t.is_empty())
    };
    let heading = first("h1");
    let main = ["#content", "main", "[role='main']", "article", "#main", "body"]
        .iter()
        .find_map(|css| doc.select(&moodle::selector(css)).next());
    // Shared site titles repeat on every page; the content's own heading tells pages apart.
    let content_heading = main.and_then(|m| {
        m.select(&moodle::selector("h1, h2"))
            .next()
            .map(moodle::text)
            .filter(|t| !t.is_empty())
    });
    let document_title = first("title");
    let title = content_heading
        .or_else(|| document_title.clone())
        .or_else(|| heading.clone())
        .unwrap_or_else(|| url.to_owned());
    let links = doc
        .select(&moodle::selector("a[href]"))
        .filter_map(|a| moodle::clean_url(base, a.value().attr("href")?))
        .collect();
    let page = Page {
        url: url.into(),
        base: base.into(),
        title,
        document_title,
        heading,
        content: main.map(|m| m.inner_html()).unwrap_or_default(),
    };
    (page, links)
}

/// Breadth-first crawl of in-scope pages up to `limits.depth`; files are only referenced.
pub(crate) async fn crawl(
    session: &MoodleSession,
    target: &WebTarget,
    limits: &Limits,
    sink: &mut dyn Sink,
) -> Result<Crawl, LiveError> {
    sink.event(phase_event("pages"));
    let mut crawl = Crawl::default();
    let mut queue = VecDeque::from([(target.url.clone(), 0u32)]);
    let mut seen = BTreeSet::from([moodle::url_key(target.url.as_str())]);
    let mut fetched = BTreeSet::new();
    let mut files = BTreeSet::new();
    while let Some((url, depth)) = queue.pop_front() {
        if sink.cancelled() {
            return Err(LiveError::cancelled());
        }
        let key = moodle::url_key(url.as_str());
        if crawl.pages.len() >= PAGE_BUDGET {
            crawl.truncated = true;
            crawl
                .diagnostics
                .push(diagnostic(&key, "page-budget", "100-page budget reached"));
            break;
        }
        let page = match interruptible(&*sink, session.public_page(&url)).await {
            Ok(page) => page,
            Err(e) if e.code == "cancelled" || depth == 0 => return Err(e),
            Err(e) => {
                let code = if e.code == "login-required" {
                    "login-required"
                } else {
                    "page-failed"
                };
                crawl.diagnostics.push(diagnostic(&key, code, e.to_string()));
                continue;
            }
        };
        let final_url =
            Url::parse(&page.source_url).map_err(|_| LiveError::new("page", "invalid-url"))?;
        if depth > 0 && !target.contains(&final_url) {
            crawl.diagnostics.push(diagnostic(
                &key,
                "page-out-of-scope",
                "redirect left the course site",
            ));
            continue;
        }
        if !fetched.insert(moodle::url_key(&page.source_url)) {
            continue;
        }
        let (parsed, links) = read_page(url.as_str(), &page.source_url, &page.html);
        for link in links {
            let Ok(mut next) = Url::parse(&link) else {
                continue;
            };
            next.set_fragment(None);
            if !target.contains(&next) {
                continue;
            }
            let next_key = moodle::url_key(next.as_str());
            if is_page(&next) {
                if !seen.insert(next_key.clone()) {
                    continue;
                }
                if depth + 1 > limits.depth {
                    crawl.diagnostics.push(diagnostic(
                        &next_key,
                        "depth-limit",
                        "linked page left online by requested depth",
                    ));
                    continue;
                }
                queue.push_back((next, depth + 1));
            } else if files.insert(next_key) {
                crawl.files.push(next.to_string());
            }
        }
        crawl.pages.push(parsed);
        sink.event(count_event("pages", crawl.pages.len(), None));
    }
    Ok(crawl)
}

pub(crate) struct Collected {
    target: WebTarget,
    crawl: Crawl,
    files: Vec<(FileReference, Result<StagedFile, LiveError>)>,
}

/// Crawls every target and downloads its files into `stage`; nothing touches the subject yet.
pub(crate) fn collect(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    targets: Vec<WebTarget>,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<Vec<Collected>, String> {
    let mut collected = Vec::new();
    for target in targets {
        let crawl = runtime
            .block_on(crawl(session, &target, limits, sink))
            .map_err(|e| format!("{}: {e}", target.url))?;
        let owner = target.source_id();
        let total = crawl.files.len();
        sink.event(phase_event("files"));
        sink.event(count_event("files", 0, Some(total)));
        let mut files = Vec::new();
        for url in &crawl.files {
            if sink.cancelled() {
                return Err(LiveError::cancelled().to_string());
            }
            let reference = FileReference {
                source: Source {
                    id: format!("{owner}::file:{url}"),
                    url: url.clone(),
                },
                owner_id: owner.clone(),
                label: md::file_name(url).unwrap_or_else(|| "file".into()),
            };
            let result = runtime.block_on(interruptible(
                &*sink,
                session.download(&reference, stage, limits),
            ));
            if matches!(&result, Err(e) if e.code == "cancelled") {
                return Err(LiveError::cancelled().to_string());
            }
            let message = result.as_ref().err().map(ToString::to_string);
            let (outcome, failure) = match &result {
                Ok(_) => ("downloaded", None),
                Err(e) => ("failed", Some(e.code).zip(message.as_deref())),
            };
            sink.event(file_event(
                files.len() + 1,
                total,
                &reference.source.id,
                &reference.label,
                outcome,
                failure,
            ));
            sink.event(count_event("files", files.len() + 1, Some(total)));
            files.push((reference, result));
        }
        collected.push(Collected {
            target,
            crawl,
            files,
        });
    }
    Ok(collected)
}

/// The URL's path below the crawl scope, sanitised into subject-relative components.
fn mirrored(target: &WebTarget, url: &str) -> Vec<String> {
    let path = Url::parse(url)
        .map(|u| u.path().to_owned())
        .unwrap_or_default();
    let relative = path.strip_prefix(&target.scope).unwrap_or(&path);
    relative
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| name(&md::decode(s).unwrap_or_else(|| s.into()), "file"))
        .collect()
}

fn page_path(target: &WebTarget, url: &str) -> String {
    let mut parts = mirrored(target, url);
    let directory = Url::parse(url).is_ok_and(|u| u.path().ends_with('/'));
    if directory || parts.is_empty() {
        parts.push("index".into());
    } else if let Some(last) = parts.last_mut() {
        if let Some((stem, ext)) = last.rsplit_once('.') {
            if PAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) && !stem.is_empty() {
                *last = stem.to_owned();
            }
        }
    }
    format!("{}.md", parts.join("/"))
}

fn render_page(page: &Page, note_path: &str, links: &LinkMap) -> Result<Vec<u8>, String> {
    let title = page.title.replace('[', "\\[").replace(']', "\\]");
    let body = md::fragment(&page.content, &page.base, note_path, links)?;
    Ok(format!("# [{title}]({})\n\n{}\n", page.url, body.trim()).into_bytes())
}

fn artifact_id(doc: &DocumentMut, owner: &str, url: &str, reserved: &mut BTreeSet<String>) -> String {
    if let Some(id) = store::artifact_for_url(doc, owner, url).and_then(|t| store::get(t, "id")) {
        return id.into();
    }
    let id = (1..)
        .map(|n| format!("artifact-{n}"))
        .find(|id| !reserved.contains(id))
        .unwrap();
    reserved.insert(id.clone());
    id
}

fn local_path(destination: &Path, doc: &DocumentMut, owner: &str, url: &str) -> Option<String> {
    store::artifact_for_url(doc, owner, url)
        .and_then(|t| store::get(t, "path"))
        .filter(|p| discovery::relative_file(destination, p).is_ok_and(|f| f.is_file()))
        .map(str::to_owned)
}

fn subject_manifest(
    destination: &Path,
    code: Option<&str>,
    title: &str,
) -> Result<(PathBuf, DocumentMut, Option<Vec<u8>>), String> {
    if let Some(code) = code {
        workspace::code(code)?;
    }
    match find_manifest(destination)? {
        None => {
            let code = code.ok_or("destination has no subject manifest; supply --code")?;
            Ok((
                destination.join(format!("{code}.toml")),
                manifest::new_subject(code, title),
                None,
            ))
        }
        Some(path) => {
            let (doc, bytes) = manifest::load(&path)?;
            if code.is_some_and(|c| doc.get("code").and_then(Item::as_str) != Some(c)) {
                return Err("destination subject code conflicts with --code".into());
            }
            Ok((path, doc, Some(bytes)))
        }
    }
}

fn find_manifest(destination: &Path) -> Result<Option<PathBuf>, String> {
    let mut found = vec![];
    if destination.is_dir() {
        for entry in fs::read_dir(destination).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if path.extension().is_some_and(|e| e == "toml") && workspace::code(stem).is_ok() {
                found.push(path);
            }
        }
    } else if destination.exists() {
        return Err("destination is not a directory".into());
    }
    match found.len() {
        0 => Ok(None),
        1 => Ok(found.pop()),
        _ => Err("destination contains several subject manifests".into()),
    }
}

pub fn recorded_sources(destination: &Path) -> Result<Vec<WebTarget>, String> {
    let (_, doc, original) = subject_manifest(destination, None, "")
        .map_err(|e| format!("{e}; pass --url to import a web source"))?;
    if original.is_none() {
        return Ok(vec![]);
    }
    manifest::entries(&doc, "sections")?
        .iter()
        .filter(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("web:")))
        .map(|t| web_target(manifest::field(t, "source_url")?))
        .collect()
}

struct Publication {
    report: ImportReport,
    pages: usize,
    files: usize,
    login_required: usize,
    failures: usize,
    truncated: bool,
}

/// Publishes one assessed artifact; notes get a fresh version path when upstream changed.
fn publish_artifact(
    destination: &Path,
    historical: &DocumentMut,
    doc: &mut DocumentMut,
    input: &mut store::ArtifactInput,
    note: bool,
) -> Result<store::PublishedArtifact, String> {
    let assessment = store::assess_artifact(
        destination,
        historical,
        input,
        SemanticKind::Binary,
        None,
        MaterialProvenance::ObservedBytes,
        &ContentAuthority::Complete,
    )?;
    if note {
        input.preferred_path = store::select_artifact_path(
            destination,
            doc,
            &input.id,
            &input.preferred_path,
            assessment.upstream == ContentComparison::Changed
                || (assessment.upstream == ContentComparison::Same && assessment.rendered_changed),
            &BTreeSet::new(),
        )?;
    }
    let full = discovery::relative_file(destination, &input.preferred_path)?;
    if let Some(parent) = full.parent() {
        workspace::ensure_dir(parent)?;
    }
    let mut result = store::publish_assessed_artifact(destination, doc, input, None, &assessment)?;
    let path = result.path.as_deref().unwrap_or(&input.preferred_path);
    let change = match result.outcome {
        store::PublicationOutcome::Conflict => Some((
            "content-conflict",
            format!(
                "{}: upstream changed; local edits kept, new version at {path}",
                input.source_url
            ),
        )),
        store::PublicationOutcome::ContentUpdated => Some((
            "content-updated",
            format!("{}: upstream changed; updated {path}", input.source_url),
        )),
        _ => None,
    };
    if let Some((code, message)) = change {
        result
            .diagnostics
            .push(diagnostic(&input.owner_source_id, code, message));
    }
    Ok(result)
}

fn publish(
    destination: &Path,
    code: Option<&str>,
    title: Option<&str>,
    collected: &[Collected],
    sink: &mut dyn Sink,
) -> Result<Publication, String> {
    workspace::safe_path(destination)?;
    let destination = std::path::absolute(destination).map_err(|e| e.to_string())?;
    let subject_title = title
        .map(str::to_owned)
        .or_else(|| {
            let root = collected.first()?.crawl.pages.first()?;
            Some(root.heading.clone().unwrap_or_else(|| root.title.clone()))
        })
        .unwrap_or_else(|| code.unwrap_or("subject").to_owned());
    let (manifest_path, mut doc, original) = subject_manifest(&destination, code, &subject_title)?;
    workspace::safe_path(&manifest_path)?;
    store::validate_metadata(&destination, &doc)?;
    let historical = doc.clone();
    let mut reserved: BTreeSet<String> = doc
        .get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
        .filter_map(|t| store::get(t, "id").map(str::to_owned))
        .collect();
    let mut diagnostics = vec![];
    let mut local_change = false;
    let mut root_note = None;
    let (mut pages, mut files, mut login_required, mut failures) = (0, 0, 0, 0);
    let mut truncated = false;
    sink.event(phase_event("publish"));
    for Collected {
        target,
        crawl,
        files: downloads,
    } in collected
    {
        diagnostics.extend(crawl.diagnostics.iter().cloned());
        truncated |= crawl.truncated;
        let web_id = target.source_id();
        let section_title = crawl
            .pages
            .first()
            .map(|p| p.document_title.clone().unwrap_or_else(|| p.title.clone()))
            .unwrap_or_else(|| target.url.to_string());
        let section = Section {
            source: Source {
                id: web_id.clone(),
                url: target.url.to_string(),
            },
            title: section_title.clone(),
            summary_html: String::new(),
            capture_dir: None,
            activities: vec![],
        };
        let sid = store::upsert_section(
            &mut doc,
            &section,
            &format!("web/{}", name(&section_title, "web")),
        )?;
        let section_path = manifest::entries(&doc, "sections")?
            .iter()
            .find(|t| store::get(t, "id") == Some(&sid))
            .and_then(|t| store::get(t, "path"))
            .ok_or("web section has no path")?
            .to_owned();
        workspace::ensure_dir(&discovery::relative_file(&destination, &section_path)?)?;
        let mut links = artifact_links(&destination, &doc, None);
        for (reference, result) in downloads {
            let url = &reference.source.url;
            let staged = match result {
                Ok(staged) => staged,
                Err(e) => {
                    let code = if e.code == "login-page" {
                        login_required += 1;
                        "login-required"
                    } else {
                        failures += 1;
                        "download-failed"
                    };
                    diagnostics.push(diagnostic(&reference.source.id, code, format!("{url}: {e}")));
                    // A previous download stays linked; the manifest keeps its last good state.
                    if let Some(path) = local_path(&destination, &doc, &web_id, url) {
                        links.insert(moodle::url_key(url), path);
                    }
                    continue;
                }
            };
            let bytes = match store::read_regular(staged.path(), Some(staged.max_bytes())) {
                Ok(b) if b.len() as u64 == staged.bytes() => b,
                Ok(_) | Err(_) => {
                    failures += 1;
                    diagnostics.push(diagnostic(
                        &reference.source.id,
                        "material-read-failed",
                        format!("{url}: staged file unreadable"),
                    ));
                    continue;
                }
            };
            let work = store::upsert_work(
                &mut doc,
                &reference.source,
                &sid,
                &reference.label,
                "file",
                None,
            )?;
            let mut input = store::ArtifactInput {
                id: artifact_id(&doc, &web_id, url, &mut reserved),
                owner_source_id: web_id.clone(),
                work_item_id: Some(work.clone()),
                source_url: url.clone(),
                source_urls: vec![],
                preferred_path: format!(
                    "{section_path}/{}",
                    mirrored(target, url).join("/")
                ),
                upstream: bytes.clone(),
                rendered: bytes,
                reuse_local: Some(staged.path().to_owned()),
            };
            let result = publish_artifact(&destination, &historical, &mut doc, &mut input, false)?;
            local_change |= store::publishes_local_change(result.outcome);
            if result.outcome == store::PublicationOutcome::Failed {
                failures += 1;
            }
            diagnostics.extend(result.diagnostics);
            if let Some(path) = result.path {
                set_work_path(&mut doc, Some(&work), Some(&path));
                links.insert(moodle::url_key(url), path);
                files += 1;
            }
        }
        // Predict every note's location first so pages can link to each other.
        let mut taken = BTreeSet::new();
        let mut notes = vec![];
        for page in &crawl.pages {
            let owner = format!("{web_id}::page:{}", page.url);
            let source = Source {
                id: owner.clone(),
                url: page.url.clone(),
            };
            let work = store::upsert_work(&mut doc, &source, &sid, &page.title, "note", None)?;
            let id = artifact_id(&doc, &owner, &page.url, &mut reserved);
            let preferred = format!("{section_path}/{}", page_path(target, &page.url));
            let predicted = match local_path(&destination, &doc, &owner, &page.url) {
                Some(path) => path,
                None => store::select_artifact_path(&destination, &doc, &id, &preferred, false, &taken)?,
            };
            taken.insert(predicted.clone());
            links.insert(moodle::url_key(&page.url), predicted.clone());
            links.insert(moodle::url_key(&page.base), predicted.clone());
            notes.push((page, owner, work, id, predicted));
        }
        for (index, (page, owner, work, id, predicted)) in notes.into_iter().enumerate() {
            let mut input = store::ArtifactInput {
                id,
                owner_source_id: owner,
                work_item_id: Some(work.clone()),
                source_url: page.url.clone(),
                source_urls: vec![],
                upstream: render_page(page, &predicted, &LinkMap::new())?,
                rendered: render_page(page, &predicted, &links)?,
                preferred_path: predicted,
                reuse_local: None,
            };
            let result = publish_artifact(&destination, &historical, &mut doc, &mut input, true)?;
            local_change |= store::publishes_local_change(result.outcome);
            if result.outcome == store::PublicationOutcome::Failed {
                failures += 1;
            }
            diagnostics.extend(result.diagnostics);
            if let Some(path) = result.path {
                set_work_path(&mut doc, Some(&work), Some(&path));
                if index == 0 && root_note.is_none() {
                    root_note = Some(path);
                }
                pages += 1;
            }
        }
    }
    let work_items = write_subject(
        &destination,
        &manifest_path,
        &historical,
        &mut doc,
        original,
        local_change,
    )?;
    sink.event(count_event("publish", work_items, Some(work_items)));
    Ok(Publication {
        report: ImportReport {
            manifest: manifest_path,
            root_note,
            work_items,
            diagnostics,
            organisation: vec![],
        },
        pages,
        files,
        login_required,
        failures,
        truncated,
    })
}

/// Collects and publishes, then reports: login-protected files are expected on public
/// course pages and stay links; any other failure makes the retained import partial.
pub(crate) fn import_with(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    targets: Vec<WebTarget>,
    destination: &Path,
    code: Option<&str>,
    title: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let collected = collect(runtime, session, targets, limits, stage, sink)?;
    // The last chance to stop: a started publish is never interrupted.
    if sink.cancelled() {
        return Err(LiveError::cancelled().to_string());
    }
    let p = publish(destination, code, title, &collected, sink)?;
    if let Err(e) = refresh_extras(runtime, session, destination, limits, stage, sink, false) {
        sink.warning("extra-refresh-failed", &format!("additional sources: {e}"));
    }
    sink.notice(
        "web-summary",
        &format!(
            "web: pages={} files={} login_required={} failures={} truncated={}",
            p.pages, p.files, p.login_required, p.failures, p.truncated
        ),
    )
    .map_err(|e| format!("web: output-failed: {e}"))?;
    if p.login_required > 0 {
        sink.warning(
            "login-required",
            &format!(
                "{} linked files need a FIT login and were left as links",
                p.login_required
            ),
        );
    }
    for d in p.report.diagnostics.iter().filter(|d| d.code != "login-required") {
        sink.echo_diagnostic(d);
    }
    if p.failures > 0 || p.truncated {
        return Err(format!(
            "partial web import retained at {}; failures={} truncated={}",
            p.report.manifest.display(),
            p.failures,
            p.truncated
        ));
    }
    Ok(p.report)
}

/// Imports `urls` into the subject in `destination`; with no URLs, refreshes every web
/// source already recorded there.
pub fn run(
    urls: &[&str],
    destination: &Path,
    code: Option<&str>,
    title: Option<&str>,
    limits: &Limits,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    workspace::safe_path(destination)?;
    let targets = if urls.is_empty() {
        recorded_sources(destination)?
    } else {
        urls.iter()
            .map(|u| web_target(u))
            .collect::<Result<Vec<_>, _>>()?
    };
    if targets.is_empty() {
        return Err("destination has no recorded web sources; pass --url".into());
    }
    let session = MoodleSession::new(Arc::new(Jar::default())).map_err(|e| e.to_string())?;
    with_stage(sink, |runtime, stage, sink| {
        import_with(
            runtime, &session, targets, destination, code, title, limits, stage, sink,
        )
    })
}

fn write_subject(
    destination: &Path,
    manifest_path: &Path,
    historical: &DocumentMut,
    doc: &mut DocumentMut,
    original: Option<Vec<u8>>,
    mut local_change: bool,
) -> Result<usize, String> {
    let known_items: BTreeSet<&str> = manifest::entries(historical, "items")?
        .iter()
        .filter_map(|t| store::get(t, "id"))
        .collect();
    local_change |= manifest::entries(doc, "items")?
        .iter()
        .filter_map(|t| store::get(t, "id"))
        .any(|id| !known_items.contains(id));
    if local_change {
        store::record_local_update(doc)?;
    }
    store::validate_metadata(destination, doc)?;
    manifest::refresh_progress(doc)?;
    workspace::ensure_dir(destination)?;
    let bytes = doc.to_string();
    match original {
        Some(old) if old == bytes.as_bytes() => (),
        Some(old) => manifest::replace_checked(manifest_path, &old, doc)
            .map_err(|e| format!("{e}; published files preserved, retry import"))?,
        None => manifest::publish_new(manifest_path, doc)?,
    }
    Ok(manifest::entries(doc, "items")?.len())
}

fn reserved_ids(doc: &DocumentMut) -> BTreeSet<String> {
    doc.get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
        .filter_map(|t| store::get(t, "id").map(str::to_owned))
        .collect()
}

// ---- Links picked by the user ("Import more") ----
//
// Picked links live in one `extra:<CODE>` section titled "Additional sources".
// Its items record every picked URL, so later Moodle and web imports re-fetch
// them through the same reconciliation and keep local edits and progress.

const NOTE_LIMIT: u64 = 4 * 1024 * 1024;
const EXTRA_SECTION: &str = "Additional sources";

/// Local file of every published artifact keyed by source URL and aliases;
/// `owner_prefix` keeps only artifacts whose owner starts with it.
pub(crate) fn artifact_links(
    destination: &Path,
    doc: &DocumentMut,
    owner_prefix: Option<&str>,
) -> LinkMap {
    links_where(destination, doc, |owner| owner_prefix.is_none_or(|p| owner.starts_with(p)))
}

/// Like `artifact_links`, for the artifacts whose owner `keep` accepts.
fn links_where(destination: &Path, doc: &DocumentMut, keep: impl Fn(&str) -> bool) -> LinkMap {
    let mut links = LinkMap::new();
    for t in doc
        .get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
    {
        if !keep(store::get(t, "owner_source_id").unwrap_or("")) {
            continue;
        }
        let Some(path) = store::get(t, "path")
            .filter(|p| discovery::relative_file(destination, p).is_ok_and(|f| f.is_file()))
        else {
            continue;
        };
        let aliases = t
            .get("source_urls")
            .and_then(Item::as_array)
            .into_iter()
            .flat_map(|a| a.iter().filter_map(|v| v.as_str()));
        for url in store::get(t, "source_url").into_iter().chain(aliases) {
            links.insert(moodle::url_key(url), path.to_owned());
        }
    }
    links
}

/// `[label](url)`, `![alt](url)` and `<url>` links of a Markdown text, in order.
fn markdown_links(text: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut from = 0;
    while let Some(offset) = text[from..].find("](") {
        let close = from + offset;
        let url_start = close + 2;
        from = url_start;
        let mut depth = 0;
        let mut label_start = None;
        for (i, c) in text[..close].char_indices().rev().take(2000) {
            match c {
                ']' => depth += 1,
                '[' if depth == 0 => {
                    label_start = Some(i + 1);
                    break;
                }
                '[' => depth -= 1,
                _ => (),
            }
        }
        let mut parens = 0;
        let mut url_end = None;
        for (i, c) in text[url_start..].char_indices() {
            match c {
                '(' => parens += 1,
                ')' if parens == 0 => {
                    url_end = Some(url_start + i);
                    break;
                }
                ')' => parens -= 1,
                c if c.is_whitespace() => {
                    url_end = Some(url_start + i);
                    break;
                }
                _ => (),
            }
        }
        if let (Some(start), Some(end)) = (label_start, url_end) {
            let url = text[url_start..end].trim_start_matches('<').trim_end_matches('>');
            out.push((text[start..close].to_owned(), url.to_owned()));
        }
    }
    let mut from = 0;
    while let Some(offset) = text[from..].find("<http") {
        let start = from + offset + 1;
        from = start;
        if let Some(end) = text[start..].find(|c: char| c == '>' || c.is_whitespace()) {
            if text[start + end..].starts_with('>') {
                let url = &text[start..start + end];
                out.push((url.to_owned(), url.to_owned()));
            }
        }
    }
    out
}

pub struct LinkEntry {
    pub url: String,
    pub label: String,
    /// `page` (becomes a note) or `file` (downloaded); a guess from the URL.
    pub kind: &'static str,
    /// `moodle` links need the Moodle session; `web` links are fetched anonymously.
    pub origin: &'static str,
    /// Stored artifact status when an earlier download of this URL failed.
    pub status: Option<String>,
    pub diagnostic: Option<String>,
}

pub struct NoteLinks {
    pub path: String,
    pub title: String,
    pub links: Vec<LinkEntry>,
}

fn moodle_host(url: &Url) -> bool {
    url.host_str() == Some("moodle.vut.cz")
}

/// Every link in the subject's imported notes that does not resolve to a local
/// file or note yet, grouped by note.
pub fn unresolved_links(manifest_path: &Path) -> Result<Vec<NoteLinks>, String> {
    let (doc, _) = manifest::load(manifest_path)?;
    let destination = manifest_path.parent().ok_or("manifest has no parent")?;
    let resolved = artifact_links(destination, &doc, None);
    let artifacts: Vec<_> = doc
        .get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
        .collect();
    let mut failed = std::collections::BTreeMap::new();
    // Page files behind a separate login are retried with their page, not offered again.
    let mut login = BTreeSet::new();
    for t in &artifacts {
        if let (Some(url), Some(status)) = (store::get(t, "source_url"), store::get(t, "status")) {
            if status == "login-required" {
                login.insert(moodle::url_key(url));
            }
            if matches!(status, "failed" | "unavailable" | "ambiguous") {
                let diagnostic = store::get(t, "diagnostic").map(str::to_owned);
                failed.insert(moodle::url_key(url), (status.to_owned(), diagnostic));
            }
        }
    }
    let titles: std::collections::BTreeMap<&str, &str> = manifest::entries(&doc, "items")?
        .iter()
        .filter_map(|t| Some((store::get(t, "id")?, store::get(t, "title")?)))
        .collect();
    let mut notes = vec![];
    let mut seen_paths = BTreeSet::new();
    for t in &artifacts {
        let Some(path) = store::get(t, "path").filter(|p| p.to_ascii_lowercase().ends_with(".md"))
        else {
            continue;
        };
        if !seen_paths.insert(path) {
            continue;
        }
        let Ok(bytes) = discovery::relative_file(destination, path)
            .and_then(|full| store::read_regular(&full, Some(NOTE_LIMIT)))
        else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        let mut keys = BTreeSet::new();
        let mut links = vec![];
        for (label, raw) in markdown_links(&text) {
            let Some(clean) = moodle::clean_url(&raw, &raw) else {
                continue;
            };
            let Ok(mut url) = Url::parse(&clean) else {
                continue;
            };
            url.set_fragment(None);
            let key = moodle::url_key(url.as_str());
            if resolved.contains_key(&key) || login.contains(&key) || !keys.insert(key.clone()) {
                continue;
            }
            let (status, diagnostic) = failed
                .get(&key)
                .cloned()
                .map_or((None, None), |(s, d)| (Some(s), d));
            let moodle = moodle_host(&url);
            let resource = moodle && url.path() == "/mod/resource/view.php";
            let label = label.replace('\\', "").trim().to_owned();
            links.push(LinkEntry {
                label: if label.is_empty() {
                    md::file_name(url.as_str()).unwrap_or_else(|| url.to_string())
                } else {
                    label
                },
                kind: if is_page(&url) && !resource { "page" } else { "file" },
                origin: if moodle { "moodle" } else { "web" },
                url: url.into(),
                status,
                diagnostic,
            });
        }
        if links.is_empty() {
            continue;
        }
        let title = store::get(t, "work_item_id")
            .and_then(|id| titles.get(id))
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                Path::new(path)
                    .file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
        notes.push(NoteLinks {
            path: path.into(),
            title,
            links,
        });
    }
    notes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(notes)
}

pub(crate) enum Fetched {
    /// A page plus every file it links, downloaded like a Moodle activity's files.
    Page(Page, Vec<(Url, Result<StagedFile, LiveError>)>),
    File(StagedFile),
    Failed(LiveError),
}


async fn fetch_page(session: &MoodleSession, url: &Url) -> Result<(Page, Vec<String>), LiveError> {
    let page = if session.is_moodle(url) {
        session.page(url).await?
    } else {
        session.public_page(url).await?
    };
    Ok(read_page(url.as_str(), &page.source_url, &page.html))
}

fn file_reference(url: &Url) -> FileReference {
    FileReference {
        source: Source {
            id: format!("link::file:{url}"),
            url: url.to_string(),
        },
        owner_id: "link".into(),
        label: md::file_name(url.as_str()).unwrap_or_else(|| "file".into()),
    }
}

/// Progress of the files of a fetched page, reported while the page is still being fetched.
enum Progress {
    /// The page links this many files: they join the total of the step count.
    Planned(usize),
    /// One file finished; `failure` is `(code, message)`.
    File {
        url: Url,
        failure: Option<(&'static str, String)>,
    },
}

async fn page_with_files(
    session: &MoodleSession,
    page: Page,
    links: Vec<String>,
    stage: &mut OwnedStage,
    limits: &Limits,
    progress: &Sender<Progress>,
) -> Result<Fetched, LiveError> {
    let urls = file_links(&links);
    let _ = progress.send(Progress::Planned(urls.len()));
    let mut files = vec![];
    for url in urls {
        let result = session.download(&file_reference(&url), stage, limits).await;
        let failure = result.as_ref().err().map(|e| (e.code, e.to_string()));
        let _ = progress.send(Progress::File {
            url: url.clone(),
            failure,
        });
        files.push((url, result));
    }
    Ok(Fetched::Page(page, files))
}

/// Distinct links of a page that are files rather than pages, on any host.
fn file_links(links: &[String]) -> Vec<Url> {
    let mut seen = BTreeSet::new();
    links
        .iter()
        .filter_map(|link| Url::parse(link).ok())
        .map(|mut url| {
            url.set_fragment(None);
            url
        })
        .filter(|url| !is_page(url) && seen.insert(moodle::url_key(url.as_str())))
        .collect()
}

async fn fetch_target(
    session: &MoodleSession,
    url: &Url,
    stage: &mut OwnedStage,
    limits: &Limits,
    progress: &Sender<Progress>,
) -> Result<Fetched, LiveError> {
    let resource = session.is_moodle(url) && url.path() == "/mod/resource/view.php";
    let page_first = is_page(url) && !resource;
    if page_first {
        match fetch_page(session, url).await {
            Ok((page, links)) => {
                return page_with_files(session, page, links, stage, limits, progress).await;
            }
            Err(e) if e.code == "expected-html" => (),
            Err(e) => return Ok(Fetched::Failed(e)),
        }
    }
    match session.download(&file_reference(url), stage, limits).await {
        Ok(file) => Ok(Fetched::File(file)),
        Err(e) if e.code == "unexpected-html" && !page_first => match fetch_page(session, url).await {
            Ok((page, links)) => page_with_files(session, page, links, stage, limits, progress).await,
            Err(e) => Ok(Fetched::Failed(e)),
        },
        Err(e) => Ok(Fetched::Failed(e)),
    }
}

/// A page becomes a note, anything else a file; the URL decides what to try first and
/// the response type corrects a wrong guess. Moodle URL activities are followed to the
/// site they point at. Only cancellation is an `Err`.
async fn fetch_link(
    session: &MoodleSession,
    url: &Url,
    stage: &mut OwnedStage,
    limits: &Limits,
    progress: &Sender<Progress>,
) -> Result<Fetched, LiveError> {
    let mut target = url.clone();
    if session.is_moodle(url) && url.path() == "/mod/url/view.php" {
        match session.moodle_target(url).await {
            Ok(Some(t)) => target = t,
            Ok(None) => (),
            Err(e) => return Ok(Fetched::Failed(e)),
        }
    }
    let mut fetched = fetch_target(session, &target, stage, limits, progress).await?;
    if matches!(&fetched, Fetched::Failed(e) if e.code == "foreign-page-origin")
        && session.is_moodle(&target)
    {
        if let Ok(Some(t)) = session.moodle_target(&target).await {
            fetched = fetch_target(session, &t, stage, limits, progress).await?;
        }
    }
    if let Fetched::Page(page, _) = &mut fetched {
        page.url = url.to_string();
    }
    Ok(fetched)
}

fn fetch_links(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    urls: &[Url],
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<Vec<(Url, Fetched)>, String> {
    // Every picked link is a step, and so is every file a picked page links.
    let mut total = urls.len();
    let mut done = 0;
    sink.event(phase_event("files"));
    sink.event(count_event("files", 0, Some(total)));
    let (progress, reports) = std::sync::mpsc::channel();
    let mut out = Vec::new();
    for url in urls {
        if sink.cancelled() {
            return Err(LiveError::cancelled().to_string());
        }
        // Like `interruptible`, in 200 ms slices; page files are reported between the slices.
        let fetched = runtime
            .block_on(async {
                let mut fut = std::pin::pin!(fetch_link(session, url, stage, limits, &progress));
                loop {
                    let step = tokio::time::timeout(std::time::Duration::from_millis(200), &mut fut).await;
                    report_progress(&reports, sink, &mut done, &mut total);
                    match step {
                        Ok(result) => return result,
                        Err(_) if sink.cancelled() => return Err(LiveError::cancelled()),
                        Err(_) => (),
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let label = md::file_name(url.as_str()).unwrap_or_else(|| url.to_string());
        let message = match &fetched {
            Fetched::Failed(e) => Some(e.to_string()),
            _ => None,
        };
        let failure = match &fetched {
            Fetched::Failed(e) => Some(e.code).zip(message.as_deref()),
            _ => None,
        };
        let outcome = if failure.is_some() { "failed" } else { "downloaded" };
        done += 1;
        sink.event(file_event(done, total, url.as_str(), &label, outcome, failure));
        sink.event(count_event("files", done, Some(total)));
        out.push((url.clone(), fetched));
    }
    Ok(out)
}

/// Forwards the file steps of a page as `file`/`count` events and grows the total by them.
fn report_progress(reports: &Receiver<Progress>, sink: &mut dyn Sink, done: &mut usize, total: &mut usize) {
    while let Ok(report) = reports.try_recv() {
        match report {
            Progress::Planned(files) => {
                *total += files;
                sink.event(count_event("files", *done, Some(*total)));
            }
            Progress::File { url, failure } => {
                *done += 1;
                let label = md::file_name(url.as_str()).unwrap_or_else(|| url.to_string());
                let outcome = if failure.is_some() { "failed" } else { "downloaded" };
                let failure = failure.as_ref().map(|(code, message)| (*code, message.as_str()));
                sink.event(file_event(*done, *total, url.as_str(), &label, outcome, failure));
                sink.event(count_event("files", *done, Some(*total)));
            }
        }
    }
}

fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

fn unique_dir(destination: &Path, base: &str, taken: &BTreeSet<String>) -> Result<String, String> {
    for n in 1..10000 {
        let candidate = if n == 1 {
            base.to_owned()
        } else {
            format!("{base}-{n}")
        };
        if !taken.contains(&candidate) && !discovery::relative_file(destination, &candidate)?.exists() {
            return Ok(candidate);
        }
    }
    Err("too many folder name collisions".into())
}

/// Rewrites every item and artifact path at or below `from` to sit below `to`.
fn rebase(doc: &mut DocumentMut, from: &str, to: &str) {
    fn walk(table: &mut toml_edit::Table, from: &str, to: &str) {
        for (_, item) in table.iter_mut() {
            match item {
                Item::Value(toml_edit::Value::String(s)) => {
                    let v = s.value();
                    if v == from || v.starts_with(&format!("{from}/")) {
                        let moved = format!("{to}{}", &v[from.len()..]);
                        *item = toml_edit::value(moved);
                    }
                }
                Item::ArrayOfTables(tables) => tables.iter_mut().for_each(|t| walk(t, from, to)),
                Item::Table(t) => walk(t, from, to),
                _ => (),
            }
        }
    }
    for key in ["items", "artifacts"] {
        if let Some(tables) = doc.get_mut(key).and_then(Item::as_array_of_tables_mut) {
            tables.iter_mut().for_each(|t| walk(t, from, to));
        }
    }
}

fn set_item(doc: &mut DocumentMut, id: &str, key: &str, value: &str) {
    if let Some(t) = doc
        .get_mut("items")
        .and_then(Item::as_array_of_tables_mut)
        .and_then(|a| a.iter_mut().find(|t| store::get(t, "id") == Some(id)))
    {
        store::set(t, key, value);
    }
}

#[derive(Clone)]
struct Placement {
    folder: String,
    section: Option<String>,
    /// Course-page title of a Moodle activity; `None` keeps the fetched page title.
    title: Option<String>,
}

struct Places {
    recorded: BTreeMap<String, Placement>,
    noted: BTreeMap<String, Placement>,
    /// Moodle activities of the course root note by course-module id.
    activities: BTreeMap<String, Placement>,
    /// Other links of the course root note's section blocks by URL key.
    root_links: BTreeMap<String, Placement>,
    extra_section: Option<String>,
}

impl Places {
    /// A recorded link keeps its place, unless it sits in "Additional sources" and is a
    /// Moodle activity whose course section is known. A new Moodle activity goes to its
    /// course section; any other link next to the first note linking it.
    fn get(&self, url: &Url) -> Option<Placement> {
        let key = moodle::url_key(url.as_str());
        let activity = moodle_activity(url).and_then(|id| self.activities.get(&id));
        let root = activity.or_else(|| self.root_links.get(&key));
        let recorded = self
            .recorded
            .get(&key)
            .filter(|r| root.is_none() || r.section != self.extra_section);
        let mut place = recorded.or(root).or_else(|| self.noted.get(&key))?.clone();
        place.title = activity.and_then(|a| a.title.clone());
        Some(place)
    }
}

/// Course-module id of a Moodle activity link (`/mod/<type>/view.php?id=N`).
fn moodle_activity(url: &Url) -> Option<String> {
    let path = url.path();
    if !moodle_host(url) || !path.starts_with("/mod/") || !path.ends_with("/view.php") {
        return None;
    }
    url.query_pairs()
        .find(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())
}

/// Moodle activities of the course root note by course-module id: each sits in the
/// section whose `<a id="section-N">` anchor precedes its `<a id="cm-N">` anchor and is
/// titled by the heading that follows, as on the course page.
fn root_activities(destination: &Path, doc: &DocumentMut) -> Result<(BTreeMap<String, Placement>, BTreeMap<String, Placement>), String> {
    let mut out = BTreeMap::new();
    let mut links = BTreeMap::new();
    let root = doc
        .get("moodle")
        .and_then(|m| m.get("root_artifact_id"))
        .and_then(Item::as_str);
    let path = root.and_then(|id| {
        doc.get("artifacts")?
            .as_array_of_tables()?
            .iter()
            .find(|t| store::get(t, "id") == Some(id))
            .and_then(|t| store::get(t, "path"))
    });
    // A deleted root note leaves only the note-based placement.
    let Some(Ok(bytes)) = path.map(|p| {
        discovery::relative_file(destination, p).and_then(|full| store::read_regular(&full, Some(NOTE_LIMIT)))
    }) else {
        return Ok((out, links));
    };
    let sections: Vec<(String, String, String)> = manifest::entries(doc, "sections")?
        .iter()
        .filter_map(|t| {
            let number = store::get(t, "source_id")?.rsplit_once(":section:")?.1;
            Some((
                number.to_owned(),
                store::get(t, "id")?.to_owned(),
                store::get(t, "path")?.to_owned(),
            ))
        })
        .collect();
    let anchor = |line: &str, kind: &str| {
        line.strip_prefix(&format!("<a id=\"{kind}-"))
            .and_then(|rest| rest.split('"').next())
            .map(str::to_owned)
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut section = None;
    let mut activity = None;
    for line in text.lines().map(str::trim) {
        if let Some(number) = anchor(line, "section") {
            section = sections.iter().find(|(n, _, _)| *n == number);
            activity = None;
        } else if let Some(id) = anchor(line, "cm") {
            activity = Some(id);
        } else if line.starts_with('#') {
            if let (Some(id), Some((_, sid, folder))) = (activity.take(), section) {
                let heading = line.trim_start_matches('#').trim();
                let title = markdown_links(heading)
                    .into_iter()
                    .next()
                    .map_or_else(|| heading.to_owned(), |(label, _)| label);
                out.insert(
                    id,
                    Placement {
                        folder: folder.clone(),
                        section: Some(sid.clone()),
                        title: Some(title.replace('\\', "").trim().to_owned()),
                    },
                );
            }
        }
        // Any other link of a section block sits in that section too, the first one wins.
        if let Some((_, sid, folder)) = section {
            for (_, url) in markdown_links(line) {
                links.entry(moodle::url_key(&url)).or_insert_with(|| Placement {
                    folder: folder.clone(),
                    section: Some(sid.clone()),
                    title: None,
                });
            }
        }
    }
    Ok((out, links))
}

/// Recorded links keep their stored `extra_folder`; Moodle activities go to their course
/// section; other new links go next to the first note linking them, in the section whose
/// folder holds that note, preferring a section note over the course root note.
fn placements(manifest_path: &Path, doc: &DocumentMut) -> Result<Places, String> {
    let destination = manifest_path.parent().ok_or("manifest has no parent")?;
    let mut recorded = BTreeMap::new();
    for t in manifest::entries(doc, "items")? {
        if let (Some(url), Some(folder)) = (store::get(t, "source_url"), store::get(t, "extra_folder")) {
            recorded.insert(
                moodle::url_key(url),
                Placement {
                    folder: folder.into(),
                    section: store::get(t, "section").map(str::to_owned),
                    title: None,
                },
            );
        }
    }
    let sections: Vec<(String, String)> = manifest::entries(doc, "sections")?
        .iter()
        .filter_map(|t| Some((store::get(t, "id")?.to_owned(), store::get(t, "path")?.to_owned())))
        .collect();
    let mut noted: BTreeMap<String, Placement> = BTreeMap::new();
    for note in unresolved_links(manifest_path)? {
        let folder = note.path.rsplit_once('/').map_or("", |(d, _)| d).to_owned();
        let section = sections
            .iter()
            .filter(|(_, p)| folder == *p || folder.starts_with(&format!("{p}/")))
            .max_by_key(|(_, p)| p.len())
            .map(|(id, _)| id.clone());
        for link in note.links {
            let place = Placement {
                folder: folder.clone(),
                section: section.clone(),
                title: None,
            };
            match noted.entry(moodle::url_key(&link.url)) {
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert(place);
                }
                std::collections::btree_map::Entry::Occupied(mut e) => {
                    if e.get().section.is_none() && place.section.is_some() {
                        e.insert(place);
                    }
                }
            }
        }
    }
    let extra_section = manifest::entries(doc, "sections")?
        .iter()
        .find(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("extra:")))
        .and_then(|t| store::get(t, "id"))
        .map(str::to_owned);
    let (activities, root_links) = root_activities(destination, doc)?;
    Ok(Places {
        recorded,
        noted,
        activities,
        root_links,
        extra_section,
    })
}

struct LinkWriter {
    destination: PathBuf,
    historical: DocumentMut,
    doc: DocumentMut,
    extra: String,
    extra_section: Option<(String, String)>,
    reserved: BTreeSet<String>,
    links: LinkMap,
    diagnostics: Vec<Diagnostic>,
    local_change: bool,
    imported: usize,
    failures: usize,
}

impl LinkWriter {
    /// `(id, path)` of "Additional sources", created on first use.
    fn extra_section(&mut self) -> Result<(String, String), String> {
        if let Some(found) = &self.extra_section {
            return Ok(found.clone());
        }
        let section = Section {
            source: Source {
                id: self.extra.clone(),
                url: String::new(),
            },
            title: EXTRA_SECTION.into(),
            summary_html: String::new(),
            capture_dir: None,
            activities: vec![],
        };
        let sid = store::upsert_section(&mut self.doc, &section, EXTRA_SECTION)?;
        let path = manifest::entries(&self.doc, "sections")?
            .iter()
            .find(|t| store::get(t, "id") == Some(&sid))
            .and_then(|t| store::get(t, "path"))
            .ok_or("additional sources section has no path")?
            .to_owned();
        workspace::ensure_dir(&discovery::relative_file(&self.destination, &path)?)?;
        self.extra_section = Some((sid.clone(), path.clone()));
        Ok((sid, path))
    }

    /// `(folder, section id)`; links outside any section folder go to "Additional sources".
    fn place(&mut self, place: Option<&Placement>) -> Result<(String, String), String> {
        match place {
            Some(Placement { folder, section: Some(s), .. }) if !folder.is_empty() => {
                Ok((folder.clone(), s.clone()))
            }
            Some(Placement { folder, section: None, .. }) if !folder.is_empty() => {
                Ok((folder.clone(), self.extra_section()?.0))
            }
            _ => {
                let (sid, path) = self.extra_section()?;
                Ok((path, sid))
            }
        }
    }

    fn work(
        &mut self,
        source: &Source,
        sid: &str,
        title: &str,
        kind: &str,
        folder: &str,
        parent: Option<&str>,
    ) -> Result<String, String> {
        let id = store::upsert_work(&mut self.doc, source, sid, title, kind, None)?;
        set_item(&mut self.doc, &id, "extra_folder", folder);
        if let Some(parent) = parent {
            set_item(&mut self.doc, &id, "extra_parent", parent);
        }
        Ok(id)
    }

    /// Whether the item of `source_id` still has its imported title (not renamed locally).
    fn follows_source(&self, source_id: &str) -> Result<bool, String> {
        Ok(manifest::entries(&self.doc, "items")?
            .iter()
            .find(|t| store::get(t, "source_id") == Some(source_id))
            .is_some_and(|t| store::get(t, "title") == store::get(t, "source_title")))
    }

    /// Gives an item its new imported title unless another item of the section has it.
    fn retitle(&mut self, id: &str, sid: &str, title: &str) -> Result<(), String> {
        let clash = manifest::entries(&self.doc, "items")?.iter().any(|t| {
            store::get(t, "id") != Some(id)
                && store::get(t, "section") == Some(sid)
                && store::get(t, "title") == Some(title)
        });
        if !clash {
            set_item(&mut self.doc, id, "title", title);
        }
        Ok(())
    }

    /// Path of the "Additional sources" section, if it exists.
    fn extra_path(&self) -> Result<Option<String>, String> {
        Ok(manifest::entries(&self.doc, "sections")?
            .iter()
            .find(|t| store::get(t, "source_id") == Some(&self.extra))
            .and_then(|t| store::get(t, "path"))
            .map(str::to_owned))
    }

    /// The current local path of a picked link. A copy in "Additional sources" moves once
    /// its link has a folder elsewhere: a page (`page_title`) moves with its whole folder
    /// and page files to `<folder>/<Title>`, a file to `<folder>/<file name>`.
    fn relocate(
        &mut self,
        owner: &str,
        url: &str,
        folder: &str,
        page_title: Option<&str>,
        taken: &mut BTreeSet<String>,
    ) -> Result<Option<String>, String> {
        let Some(old) = local_path(&self.destination, &self.doc, owner, url) else {
            return Ok(None);
        };
        let Some(extra) = self.extra_path()? else {
            return Ok(Some(old));
        };
        let inside = |p: &str| p == extra || p.starts_with(&format!("{extra}/"));
        if !old.starts_with(&format!("{extra}/")) || inside(folder) {
            return Ok(Some(old));
        }
        let (from, base) = match page_title {
            Some(title) => (
                old.rsplit_once('/').map_or("", |(d, _)| d).to_owned(),
                join(folder, &name(title, "page")),
            ),
            None => (
                old.clone(),
                join(folder, old.rsplit_once('/').map_or(old.as_str(), |(_, f)| f)),
            ),
        };
        if from == extra {
            return Ok(Some(old));
        }
        let to = unique_dir(&self.destination, &base, taken)?;
        taken.insert(to.clone());
        let target = discovery::relative_file(&self.destination, &to)?;
        if let Some(parent) = target.parent() {
            workspace::ensure_dir(parent)?;
        }
        // A moved file takes its `.fit-*` baselines along; a page folder already holds them.
        let baselines: Vec<String> = match page_title {
            Some(_) => vec![],
            None => store::artifact_for_url(&self.doc, owner, url)
                .and_then(|a| a.get("versions"))
                .and_then(Item::as_array_of_tables)
                .into_iter()
                .flat_map(|v| v.iter())
                .flat_map(|v| ["source_baseline", "rendered_baseline"].map(|k| store::get(v, k)))
                .flatten()
                .filter(|p| !p.starts_with(&format!("{from}/")))
                .map(str::to_owned)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect(),
        };
        fs::rename(discovery::relative_file(&self.destination, &from)?, &target)
            .map_err(|e| format!("{from}: move to {to} failed: {e}"))?;
        rebase(&mut self.doc, &from, &to);
        rebase(&mut self.historical, &from, &to);
        let dir = to.rsplit_once('/').map_or("", |(d, _)| d);
        for baseline in baselines {
            let moved = join(dir, baseline.rsplit_once('/').map_or(baseline.as_str(), |(_, f)| f));
            let source = discovery::relative_file(&self.destination, &baseline)?;
            let dest = discovery::relative_file(&self.destination, &moved)?;
            if source.is_file() && !dest.exists() {
                fs::rename(&source, &dest)
                    .map_err(|e| format!("{baseline}: move to {moved} failed: {e}"))?;
                rebase(&mut self.doc, &baseline, &moved);
                rebase(&mut self.historical, &baseline, &moved);
            }
        }
        Ok(Some(format!("{to}{}", &old[from.len()..])))
    }

    /// Records a page file behind a separate login, so the picker stops offering it; the
    /// next fetch of its page retries it. An earlier downloaded copy stays current.
    fn needs_login(&mut self, url: &Url, message: &str) -> Result<(), String> {
        if local_path(&self.destination, &self.doc, &self.extra, url.as_str()).is_some() {
            return Ok(());
        }
        let input = store::ArtifactInput {
            id: artifact_id(&self.doc, &self.extra, url.as_str(), &mut self.reserved),
            owner_source_id: self.extra.clone(),
            work_item_id: None,
            source_url: url.to_string(),
            source_urls: vec![],
            preferred_path: String::new(),
            upstream: vec![],
            rendered: vec![],
            reuse_local: None,
        };
        store::record_failure(&mut self.doc, &input, "login-required", message)
    }

    /// Retires picked files that the course import stores itself by now, unless the user
    /// worked on them: progress, a subtask, or a local change keeps the extra copy as it
    /// is. Returns the URL keys of all such duplicates; none is fetched again.
    fn retire_duplicates(&mut self) -> Result<BTreeSet<String>, String> {
        let mut keys = BTreeSet::new();
        for (id, url) in duplicate_picks(&self.destination, &self.doc)? {
            keys.insert(moodle::url_key(&url));
            let artifact = store::artifact_for_url(&self.doc, &self.extra, &url)
                .filter(|a| store::get(a, "work_item_id") == Some(id.as_str()))
                .and_then(|a| store::get(a, "id"))
                .map(str::to_owned);
            if let Some(artifact) = artifact {
                store::retire_unchanged(&self.destination, &mut self.doc, &artifact)?;
            }
        }
        Ok(keys)
    }

    /// Drops "Additional sources" once no item is left in it, with its folder if empty.
    fn drop_empty_extra(&mut self) -> Result<(), String> {
        let Some((sid, path)) = manifest::entries(&self.doc, "sections")?
            .iter()
            .find(|t| store::get(t, "source_id") == Some(&self.extra))
            .and_then(|t| Some((store::get(t, "id")?.to_owned(), store::get(t, "path")?.to_owned())))
        else {
            return Ok(());
        };
        if manifest::entries(&self.doc, "items")?
            .iter()
            .any(|t| store::get(t, "section") == Some(&sid))
        {
            return Ok(());
        }
        if let Some(sections) = self.doc.get_mut("sections").and_then(Item::as_array_of_tables_mut) {
            sections.retain(|t| store::get(t, "id") != Some(&sid));
        }
        let dir = discovery::relative_file(&self.destination, &path)?;
        let empty = fs::read_dir(&dir).map_or(false, |mut d| d.next().is_none());
        if empty {
            fs::remove_dir(&dir).map_err(|e| format!("{path}: remove failed: {e}"))?;
        }
        Ok(())
    }

    fn file(
        &mut self,
        url: &Url,
        staged: &StagedFile,
        sid: &str,
        folder: &str,
        parent: Option<&str>,
    ) -> Result<(), String> {
        let source = Source {
            id: format!("{}::file:{url}", self.extra),
            url: url.to_string(),
        };
        let bytes = match store::read_regular(staged.path(), Some(staged.max_bytes())) {
            Ok(b) if b.len() as u64 == staged.bytes() => b,
            Ok(_) | Err(_) => {
                self.failures += 1;
                self.diagnostics.push(diagnostic(
                    &source.id,
                    "material-read-failed",
                    format!("{url}: staged file unreadable"),
                ));
                return Ok(());
            }
        };
        let named = Url::parse(staged.final_url()).unwrap_or_else(|_| url.clone());
        let label = md::file_name(named.as_str()).unwrap_or_else(|| "file".into());
        let work = self.work(&source, sid, &label, "file", folder, parent)?;
        let mut input = store::ArtifactInput {
            id: artifact_id(&self.doc, &self.extra, url.as_str(), &mut self.reserved),
            owner_source_id: self.extra.clone(),
            work_item_id: Some(work.clone()),
            source_url: url.to_string(),
            source_urls: vec![],
            preferred_path: join(folder, &name(&label, "file")),
            upstream: bytes.clone(),
            rendered: bytes,
            reuse_local: Some(staged.path().to_owned()),
        };
        let result = publish_artifact(&self.destination, &self.historical, &mut self.doc, &mut input, false)?;
        self.local_change |= store::publishes_local_change(result.outcome);
        if result.outcome == store::PublicationOutcome::Failed {
            self.failures += 1;
        }
        self.diagnostics.extend(result.diagnostics);
        if let Some(path) = result.path {
            set_work_path(&mut self.doc, Some(&work), Some(&path));
            self.links.insert(moodle::url_key(url.as_str()), path);
            self.imported += 1;
        }
        Ok(())
    }

    fn failed(&mut self, url: &Url, e: &LiveError, sid: &str, folder: &str) -> Result<(), String> {
        self.failures += 1;
        let page = is_page(url);
        let (source_id, owner) = if page {
            let id = format!("{}::page:{url}", self.extra);
            (id.clone(), id)
        } else {
            (format!("{}::file:{url}", self.extra), self.extra.clone())
        };
        let code = if matches!(e.code, "login-page" | "login-required") {
            "login-required"
        } else {
            "download-failed"
        };
        self.diagnostics.push(diagnostic(&source_id, code, format!("{url}: {e}")));
        let label = md::file_name(url.as_str()).unwrap_or_else(|| url.to_string());
        let source = Source {
            id: source_id,
            url: url.to_string(),
        };
        let kind = if page { "note" } else { "file" };
        let work = self.work(&source, sid, &label, kind, folder, None)?;
        // A copy from an earlier successful fetch stays the current version.
        if local_path(&self.destination, &self.doc, &owner, url.as_str()).is_none() {
            let preferred = if page {
                format!("{}/index.md", join(folder, &name(&label, "page")))
            } else {
                join(folder, &name(&label, "file"))
            };
            let input = store::ArtifactInput {
                id: artifact_id(&self.doc, &owner, url.as_str(), &mut self.reserved),
                owner_source_id: owner,
                work_item_id: Some(work),
                source_url: url.to_string(),
                source_urls: vec![],
                preferred_path: preferred,
                upstream: vec![],
                rendered: vec![],
                reuse_local: None,
            };
            store::record_failure(&mut self.doc, &input, "failed", &e.to_string())?;
        }
        Ok(())
    }
}

/// `(item id, url)` of the recorded top-level picked files that a non-picked artifact
/// (the course import's own) stores by now.
fn duplicate_picks(destination: &Path, doc: &DocumentMut) -> Result<Vec<(String, String)>, String> {
    let stored = links_where(destination, doc, |owner| !owner.starts_with("extra:"));
    Ok(manifest::entries(doc, "items")?
        .iter()
        .filter(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("extra:")))
        .filter(|t| t.get("extra_parent").is_none() && store::get(t, "kind") == Some("file"))
        .filter_map(|t| {
            let url = store::get(t, "source_url")?;
            stored
                .contains_key(&moodle::url_key(url))
                .then(|| Some((store::get(t, "id")?.to_owned(), url.to_owned())))?
        })
        .collect())
}

struct LinkPublication {
    report: ImportReport,
    imported: usize,
    failures: usize,
}

fn publish_links(
    destination: &Path,
    fetched: &[(Url, Fetched)],
    sink: &mut dyn Sink,
) -> Result<LinkPublication, String> {
    workspace::safe_path(destination)?;
    let destination = std::path::absolute(destination).map_err(|e| e.to_string())?;
    let manifest_path = find_manifest(&destination)?.ok_or("destination has no subject manifest")?;
    let (doc, original) = manifest::load(&manifest_path)?;
    let code = doc
        .get("code")
        .and_then(Item::as_str)
        .ok_or("manifest has no code")?
        .to_owned();
    let places = placements(&manifest_path, &doc)?;
    let links = artifact_links(&destination, &doc, None);
    let picked_before = artifact_links(&destination, &doc, Some("extra:"));
    // Files the course import already stored are not duplicated as page files.
    let foreign: BTreeSet<String> = links
        .keys()
        .filter(|k| !picked_before.contains_key(*k))
        .cloned()
        .collect();
    let mut w = LinkWriter {
        reserved: reserved_ids(&doc),
        historical: doc.clone(),
        doc,
        extra: format!("extra:{code}"),
        extra_section: None,
        destination,
        links,
        diagnostics: vec![],
        local_change: false,
        imported: 0,
        failures: 0,
    };
    let duplicates = w.retire_duplicates()?;
    let picked: BTreeSet<String> = fetched
        .iter()
        .map(|(u, _)| moodle::url_key(u.as_str()))
        .collect();
    let mut pages = vec![];
    let mut taken = BTreeSet::new();
    sink.event(phase_event("publish"));
    for (url, fetched) in fetched {
        if duplicates.contains(&moodle::url_key(url.as_str())) {
            continue;
        }
        let place = places.get(url);
        let (folder, sid) = w.place(place.as_ref())?;
        match fetched {
            Fetched::Page(page, files) => {
                pages.push((page, files, folder, sid, place.and_then(|p| p.title)))
            }
            Fetched::File(staged) => {
                let owner = w.extra.clone();
                w.relocate(&owner, url.as_str(), &folder, None, &mut taken)?;
                w.file(url, staged, &sid, &folder, None)?
            }
            Fetched::Failed(e) => w.failed(url, e, &sid, &folder)?,
        }
    }
    // A picked page becomes `<Title>/index.md` with its files beside it, like a Moodle activity.
    let mut notes = vec![];
    for (page, files, folder, sid, title) in pages {
        let owner = format!("{}::page:{}", w.extra, page.url);
        let source = Source {
            id: owner.clone(),
            url: page.url.clone(),
        };
        let title = title.unwrap_or_else(|| page.title.clone());
        let moved = w.relocate(&owner, &page.url, &folder, Some(&title), &mut taken)?;
        let follows = w.follows_source(&owner)?;
        let work = w.work(&source, &sid, &title, "note", &folder, None)?;
        if follows {
            w.retitle(&work, &sid, &title)?;
        }
        // Page files stay in their page's section, also after the page moved.
        if let Some(items) = w.doc.get_mut("items").and_then(Item::as_array_of_tables_mut) {
            for t in items
                .iter_mut()
                .filter(|t| store::get(t, "extra_parent") == Some(&page.url))
            {
                store::set(t, "section", &sid);
            }
        }
        let id = artifact_id(&w.doc, &owner, &page.url, &mut w.reserved);
        let predicted = match moved {
            Some(path) => path,
            None => {
                let dir = unique_dir(&w.destination, &join(&folder, &name(&title, "page")), &taken)?;
                taken.insert(dir.clone());
                format!("{dir}/index.md")
            }
        };
        w.links.insert(moodle::url_key(&page.url), predicted.clone());
        w.links.insert(moodle::url_key(&page.base), predicted.clone());
        notes.push((page, files, sid, owner, work, id, predicted));
    }
    for (page, files, sid, _, _, _, predicted) in &notes {
        let dir = predicted.rsplit_once('/').map_or("", |(d, _)| d).to_owned();
        for (url, result) in files.iter() {
            let key = moodle::url_key(url.as_str());
            if picked.contains(&key) || foreign.contains(&key) {
                continue;
            }
            match result {
                Ok(staged) => w.file(url, staged, sid, &dir, Some(&page.url))?,
                Err(e) => {
                    let login = matches!(e.code, "login-page" | "login-required");
                    if login {
                        w.needs_login(url, &e.to_string())?;
                    } else {
                        w.failures += 1;
                    }
                    w.diagnostics.push(diagnostic(
                        &format!("{}::file:{url}", w.extra),
                        if login { "login-required" } else { "download-failed" },
                        format!("{url}: {e}"),
                    ));
                }
            }
        }
    }
    for (page, _, _, owner, work, id, predicted) in notes {
        let mut input = store::ArtifactInput {
            id,
            owner_source_id: owner,
            work_item_id: Some(work.clone()),
            source_url: page.url.clone(),
            source_urls: vec![],
            upstream: render_page(page, &predicted, &LinkMap::new())?,
            rendered: render_page(page, &predicted, &w.links)?,
            preferred_path: predicted,
            reuse_local: None,
        };
        let result = publish_artifact(&w.destination, &w.historical, &mut w.doc, &mut input, true)?;
        w.local_change |= store::publishes_local_change(result.outcome);
        if result.outcome == store::PublicationOutcome::Failed {
            w.failures += 1;
        }
        w.diagnostics.extend(result.diagnostics);
        if let Some(path) = result.path {
            set_work_path(&mut w.doc, Some(&work), Some(&path));
            w.imported += 1;
        }
    }
    w.drop_empty_extra()?;
    let work_items = write_subject(
        &w.destination,
        &manifest_path,
        &w.historical,
        &mut w.doc,
        Some(original),
        w.local_change,
    )?;
    sink.event(count_event("publish", work_items, Some(work_items)));
    Ok(LinkPublication {
        report: ImportReport {
            manifest: manifest_path,
            root_note: None,
            work_items,
            diagnostics: w.diagnostics,
            organisation: vec![],
        },
        imported: w.imported,
        failures: w.failures,
    })
}

fn link_url(input: &str) -> Result<Url, String> {
    let mut url = moodle::clean_url(input, input)
        .and_then(|u| Url::parse(&u).ok())
        .ok_or_else(|| format!("links: invalid-url: {input}"))?;
    url.set_fragment(None);
    Ok(url)
}

pub(crate) fn links_with(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    urls: &[Url],
    destination: &Path,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let fetched = fetch_links(runtime, session, urls, limits, stage, sink)?;
    if sink.cancelled() {
        return Err(LiveError::cancelled().to_string());
    }
    let p = publish_links(destination, &fetched, sink)?;
    sink.notice(
        "links-summary",
        &format!("links: imported={} failures={}", p.imported, p.failures),
    )
    .map_err(|e| format!("links: output-failed: {e}"))?;
    echo_link_diagnostics(sink, &p.report);
    Ok(p.report)
}

/// Files behind a separate login are summarised once instead of one line each.
fn echo_link_diagnostics(sink: &mut dyn Sink, report: &ImportReport) {
    let login = report
        .diagnostics
        .iter()
        .filter(|d| d.code == "login-required")
        .count();
    if login > 0 {
        sink.warning(
            "login-required",
            &format!(
                "{login} linked files need a separate login (FIT website) and were left as links; \
                 reconnect Moodle to sign in to the FIT website too, then import again"
            ),
        );
    }
    for d in report.diagnostics.iter().filter(|d| d.code != "login-required") {
        sink.echo_diagnostic(d);
    }
}

/// Imports the picked links into the subject in `destination` and records them as
/// additional sources. `jar` carries Moodle cookies for Moodle links, `fit` the FIT
/// website cookies for its login-only files.
pub fn import_links(
    urls: &[&str],
    destination: &Path,
    jar: Option<Arc<Jar>>,
    fit: Option<Arc<Jar>>,
    limits: &Limits,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    if urls.is_empty() {
        return Err("missing --urls".into());
    }
    let urls = urls
        .iter()
        .map(|u| link_url(u))
        .collect::<Result<Vec<_>, _>>()?;
    let mut session = MoodleSession::new(jar.unwrap_or_default()).map_err(|e| e.to_string())?;
    if let Some(fit) = fit {
        session.set_fit_cookies(fit).map_err(|e| e.to_string())?;
    }
    with_stage(sink, |runtime, stage, sink| {
        links_with(runtime, &session, &urls, destination, limits, stage, sink)
    })
}

fn recorded_extras(destination: &Path) -> Result<Vec<Url>, String> {
    let Some(path) = find_manifest(destination)? else {
        return Ok(vec![]);
    };
    let (doc, _) = manifest::load(&path)?;
    // Page files (`extra_parent`) are refreshed through their page.
    // Files the course import stores itself are not fetched again.
    let duplicates: BTreeSet<String> = duplicate_picks(destination, &doc)?
        .iter()
        .map(|(_, url)| moodle::url_key(url))
        .collect();
    Ok(manifest::entries(&doc, "items")?
        .iter()
        .filter(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("extra:")))
        .filter(|t| t.get("extra_parent").is_none())
        .filter_map(|t| Url::parse(store::get(t, "source_url")?).ok())
        .filter(|u| !duplicates.contains(&moodle::url_key(u.as_str())))
        .collect())
}

fn has_duplicate_picks(destination: &Path) -> Result<bool, String> {
    let Some(path) = find_manifest(destination)? else {
        return Ok(false);
    };
    let (doc, _) = manifest::load(&path)?;
    Ok(!duplicate_picks(destination, &doc)?.is_empty())
}

/// Re-fetches the subject's additional sources after a course import. Moodle links
/// are skipped when `include_moodle` is false (no authenticated session).
pub(crate) fn refresh_extras(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    destination: &Path,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
    include_moodle: bool,
) -> Result<(), String> {
    let urls: Vec<Url> = recorded_extras(destination)?
        .into_iter()
        .filter(|u| include_moodle || !session.is_moodle(u))
        .collect();
    if urls.is_empty() {
        // Nothing to fetch, but duplicates of the course import may still be retired.
        if has_duplicate_picks(destination)? {
            publish_links(destination, &[], sink)?;
        }
        return Ok(());
    }
    let fetched = fetch_links(runtime, session, &urls, limits, stage, sink)?;
    let p = publish_links(destination, &fetched, sink)?;
    sink.notice(
        "extra-summary",
        &format!(
            "additional sources: refreshed={} failures={}",
            p.imported, p.failures
        ),
    )
    .map_err(|e| format!("additional sources: output-failed: {e}"))?;
    echo_link_diagnostics(sink, &p.report);
    Ok(())
}

fn with_stage(
    sink: &mut dyn Sink,
    work: impl FnOnce(&tokio::runtime::Runtime, &mut OwnedStage, &mut dyn Sink) -> Result<ImportReport, String>,
) -> Result<ImportReport, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "web: runtime-failed")?;
    let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
    sweep_dead_sessions(&std::env::temp_dir(), stage.root());
    let result = work(&runtime, &mut stage, sink);
    sink.event(phase_event("cleanup"));
    match stage.cleanup() {
        Ok(()) => result,
        Err(e) => Err(format!(
            "{}; {e}; recover {}",
            result.err().unwrap_or_else(|| "import completed".into()),
            stage.root().display()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{Server, reply, runtime, session};
    use super::super::sink::RecordingSink;
    use super::*;

    const HTML: &str = "Content-Type: text/html; charset=UTF-8\r\n";

    #[test]
    fn should_scope_fit_course_pages_to_the_course_directory() {
        let t = web_target("https://www.fit.vut.cz/study/course/IFJ/public/materials/").unwrap();
        assert_eq!(t.scope, "/study/course/IFJ/");
        assert!(t.contains(
            &Url::parse("https://www.fit.vut.cz/study/course/IFJ/private/prednesy/Ifj01-en.pdf")
                .unwrap()
        ));
        assert!(!t.contains(&Url::parse("https://www.fit.vut.cz/person/meduna/").unwrap()));
        assert!(!t.contains(&Url::parse("http://www.fit.vut.cz/study/course/IFJ/").unwrap()));
        assert_eq!(
            web_target("https://example.org/a/b/page.html").unwrap().scope,
            "/a/b/"
        );
        assert!(web_target("https://moodle.vut.cz/course/view.php?id=1").is_err());
        assert!(web_target("ftp://example.org/").is_err());
        assert!(web_target("relative/path").is_err());
    }

    #[test]
    fn should_map_pages_and_files_below_the_scope() {
        let t = web_target("https://www.fit.vut.cz/study/course/IFJ/public/materials/").unwrap();
        assert_eq!(page_path(&t, t.url.as_str()), "public/materials/index.md");
        assert_eq!(
            page_path(&t, "https://www.fit.vut.cz/study/course/IFJ/public/materials/q&a.php"),
            "public/materials/q&a.md"
        );
        assert_eq!(
            mirrored(&t, "https://www.fit.vut.cz/study/course/IFJ/private/x/A%20b.pdf").join("/"),
            "private/x/A b.pdf"
        );
        assert!(is_page(&Url::parse("https://x.org/a/").unwrap()));
        assert!(is_page(&Url::parse("https://x.org/a/b.PHP").unwrap()));
        assert!(!is_page(&Url::parse("https://x.org/a/b.pdf").unwrap()));
    }

    fn root_html(variant: &str) -> String {
        format!(
            "<html><head><title>Course site</title></head><body>\
             <div id='head'><h1>Formal Languages</h1></div>\
             <ul><li><a href='other.php'>Other</a></li></ul>\
             <div id='content'><h2>Lectures</h2><p>{variant}</p><ul>\
             <li><a href='../files/l1.pdf'>Lecture 1</a></li>\
             <li><a href='../private/secret.pdf'>Private</a></li>\
             <li><a href='https://example.org/book'>Book</a></li>\
             </ul></div></body></html>"
        )
    }

    const OTHER: &str = "<html><head><title>Course site</title></head><body>\
        <div id='content'><h2>Other</h2><p><a href='deeper.php'>Deeper</a> \
        <a href='/elsewhere/notes.pdf'>Notes</a></p></div></body></html>";

    fn deeper(variant: &str) -> String {
        format!(
            "<html><head><title>Course site</title></head><body>\
             <div id='content'><h2>Deeper</h2><p>{variant} \
             <a href='../files/extra.pdf'>Extra</a></p></div></body></html>"
        )
    }

    #[test]
    fn should_find_markdown_and_angle_links() {
        let links = markdown_links(
            "# [T](https://a.org/x)\n| [a [b]](https://a.org/p_(1)) | ![i](https://a.org/i.png \"t\") <https://a.org/z>",
        );
        let urls: Vec<_> = links.iter().map(|(_, u)| u.as_str()).collect();
        assert_eq!(
            urls,
            ["https://a.org/x", "https://a.org/p_(1)", "https://a.org/i.png", "https://a.org/z"]
        );
        assert_eq!(links[1].0, "a [b]");
    }

    #[test]
    fn should_pick_every_distinct_file_link_of_a_page_on_any_host() {
        let links: Vec<String> = [
            "https://www.fit.vut.cz/a/slides.pdf",
            "https://other.example/book.pdf#page=3",
            "https://other.example/book.pdf",
            "https://other.example/lab.zip",
            "https://www.fit.vut.cz/a/next.php",
            "https://other.example/dir/",
        ]
        .map(String::from)
        .to_vec();
        let files: Vec<_> = file_links(&links).iter().map(Url::to_string).collect();
        assert_eq!(
            files,
            [
                "https://www.fit.vut.cz/a/slides.pdf",
                "https://other.example/book.pdf",
                "https://other.example/lab.zip",
            ]
        );
    }

    #[test]
    fn should_follow_a_moodle_url_activity_to_its_external_page() {
        let public = Server::new(
            (0..2)
                .map(|_| reply(200, HTML, b"<html><head><title>External</title></head><body><main><p>hi</p></main></body></html>", true))
                .collect(),
        );
        let target = public.url("/ext/page.html");
        let moodle_server = Server::new(vec![reply(303, &format!("Location: {target}\r\n"), b"", true)]);
        let session = session(&moodle_server, Some(&public));
        let picked = moodle_server.url("/mod/url/view.php?id=5");
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let (progress, _reports) = std::sync::mpsc::channel();
        let fetched = runtime()
            .block_on(fetch_link(&session, &picked, &mut stage, &Limits::new(1, 1).unwrap(), &progress))
            .unwrap();
        let Fetched::Page(page, files) = fetched else {
            panic!("expected the external page");
        };
        assert_eq!(page.url, picked.as_str());
        assert_eq!(page.base, target.as_str());
        assert_eq!(page.title, "External");
        assert!(files.is_empty());
        stage.cleanup().unwrap();
    }

    fn pick(
        server: &Server,
        destination: &Path,
        urls: &[Url],
    ) -> ImportReport {
        let unused_moodle = Server::new(vec![]);
        let session = session(&unused_moodle, Some(server));
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let report = links_with(
            &runtime(),
            &session,
            urls,
            destination,
            &Limits::new(1, 1).unwrap(),
            &mut stage,
            &mut RecordingSink::default(),
        )
        .unwrap();
        stage.cleanup().unwrap();
        report
    }

    #[test]
    fn should_list_import_and_refresh_picked_links() {
        let server = Server::with_factory(|addr| {
            let mut replies = site(addr, "first", b"%PDF-1.4\nx");
            let pdf = |body: &'static [u8]| reply(200, "Content-Type: application/pdf\r\n", body, true);
            replies.push(reply(200, HTML, deeper("one").as_bytes(), true));
            replies.push(pdf(b"%PDF-1.4\nextra"));
            replies.push(pdf(b"%PDF-1.4\nnotes"));
            replies.extend(site(addr, "first", b"%PDF-1.4\nx"));
            // Refresh fetches picked links in manifest order (file, then page); page files follow their page.
            replies.push(pdf(b"%PDF-1.4\nnotes"));
            replies.push(reply(200, HTML, deeper("two").as_bytes(), true));
            replies.push(pdf(b"%PDF-1.4\nextra"));
            replies
        });
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let subject = out.root().join("IAL");
        let first = import(&server, &subject, Some("IAL")).unwrap();

        let notes = unresolved_links(&first.manifest).unwrap();
        let other = notes
            .iter()
            .find(|n| n.path.ends_with("public/other.md"))
            .unwrap();
        let urls: Vec<_> = other.links.iter().map(|l| (l.url.as_str(), l.kind)).collect();
        let deeper_url = server.url("/study/course/IAL/public/deeper.php");
        let notes_url = server.url("/elsewhere/notes.pdf");
        assert_eq!(urls, [(deeper_url.as_str(), "page"), (notes_url.as_str(), "file")]);
        assert_eq!(other.title, "Other");
        let root = notes.iter().find(|n| n.path.ends_with("public/index.md")).unwrap();
        assert!(root.links.iter().any(|l| l.url == "https://example.org/book"));
        assert!(!root.links.iter().any(|l| l.url.ends_with("/files/l1.pdf")));

        pick(&server, &subject, &[deeper_url.clone(), notes_url.clone()]);
        let (doc, _) = manifest::load(&first.manifest).unwrap();
        // Picked links sit next to the note that links them, in that note's section.
        assert!(
            !manifest::entries(&doc, "sections")
                .unwrap()
                .iter()
                .any(|t| store::get(t, "title") == Some("Additional sources"))
        );
        let extras: Vec<_> = manifest::entries(&doc, "items")
            .unwrap()
            .iter()
            .filter(|t| store::get(t, "id").is_some_and(|id| id.starts_with("extra-")))
            .map(|t| {
                (
                    store::get(t, "id").unwrap().to_owned(),
                    store::get(t, "section").unwrap().to_owned(),
                    store::get(t, "path").unwrap().to_owned(),
                )
            })
            .collect();
        let row = |id: &str, path: &str| (id.to_owned(), "web-section-1".to_owned(), path.to_owned());
        assert_eq!(
            extras,
            [
                row("extra-file-1", "web/Course site/public/notes.pdf"),
                row("extra-page-1", "web/Course site/public/Deeper/index.md"),
                row("extra-file-2", "web/Course site/public/Deeper/extra.pdf"),
            ]
        );
        let deeper_note = fs::read_to_string(subject.join(&extras[1].2)).unwrap();
        assert!(deeper_note.contains("one") && deeper_note.contains("](extra.pdf)"), "{deeper_note}");
        let after = unresolved_links(&first.manifest).unwrap();
        assert!(after.iter().flat_map(|n| &n.links).all(|l| l.url != deeper_url.as_str() && l.url != notes_url.as_str()));

        // A later web import re-fetches the recorded links and relinks its notes.
        let second = import(&server, &subject, None).unwrap();
        let (doc, _) = manifest::load(&second.manifest).unwrap();
        let item_path = |id: &str| {
            manifest::entries(&doc, "items")
                .unwrap()
                .iter()
                .find(|t| store::get(t, "id") == Some(id))
                .and_then(|t| store::get(t, "path"))
                .unwrap()
                .to_owned()
        };
        assert!(
            fs::read_to_string(subject.join(item_path("extra-page-1")))
                .unwrap()
                .contains("two")
        );
        let other_path = item_path("web-page-2");
        let other_note = fs::read_to_string(subject.join(other_path)).unwrap();
        assert!(other_note.contains("](notes.pdf)"), "{other_note}");
        assert!(!other_note.contains(notes_url.as_str()), "{other_note}");
    }

    #[test]
    fn should_place_a_moodle_activity_in_its_course_section_and_move_an_earlier_copy() {
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let subject = out.root().join("IAL");
        let course = moodle::read_course_html(
            include_str!("../../tests/fixtures/moodle/ial-course.html"),
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        super::super::saved::publish_course(&course, &subject, super::super::MaterialInput::Live(&[]))
            .unwrap();
        let forum = Url::parse("https://moodle.vut.cz/mod/forum/view.php?id=712820").unwrap();
        let slides = Url::parse("https://www.fit.vut.cz/study/course/IAL/private/l1.pdf").unwrap();
        let fetched = || {
            let page = Page {
                url: forum.to_string(),
                base: "https://www.fit.vut.cz/study/course/IAL/".into(),
                title: "Lectures".into(),
                document_title: None,
                heading: None,
                content: format!("<p><a href=\"{slides}\">Lecture 1</a></p>"),
            };
            let files = vec![(slides.clone(), Err(LiveError::new("file", "login-page")))];
            vec![(forum.clone(), Fetched::Page(page, files))]
        };
        let publish = || {
            publish_links(&subject, &fetched(), &mut RecordingSink::default())
                .unwrap()
                .report
                .manifest
        };
        let item = |doc: &DocumentMut, field: &str| {
            manifest::entries(doc, "items")
                .unwrap()
                .iter()
                .find(|t| store::get(t, "id") == Some("extra-page-1"))
                .and_then(|t| store::get(t, field))
                .unwrap()
                .to_owned()
        };

        // Without the course root note the activity's section is unknown: "Additional sources".
        let root = subject.join("IAL.md");
        fs::rename(&root, subject.join("IAL.md.bak")).unwrap();
        let manifest_path = publish();
        let (doc, _) = manifest::load(&manifest_path).unwrap();
        assert_eq!(item(&doc, "path"), "Additional sources/Lectures/index.md");
        fs::rename(subject.join("IAL.md.bak"), &root).unwrap();

        // With it, the activity sits in its course section under its course-page title, moved once.
        publish();
        let (doc, _) = manifest::load(&manifest_path).unwrap();
        assert_eq!(
            ["section", "title", "path"].map(|f| item(&doc, f)),
            ["moodle-section-136698", "Oznámení", "Úvod/Oznámení/index.md"]
        );
        assert!(subject.join("Úvod/Oznámení/index.md").is_file());
        assert!(!subject.join("Additional sources").exists());
        assert!(
            !manifest::entries(&doc, "sections")
                .unwrap()
                .iter()
                .any(|t| store::get(t, "title") == Some("Additional sources"))
        );

        // The slide behind the FIT login is recorded and no longer offered for picking.
        let slide = store::artifact_for_url(&doc, "extra:IAL", slides.as_str()).unwrap();
        assert_eq!(store::get(slide, "status"), Some("login-required"));
        let links = unresolved_links(&manifest_path).unwrap();
        assert!(
            links
                .iter()
                .flat_map(|n| &n.links)
                .all(|l| l.url != slides.as_str() && l.url != forum.as_str())
        );

        // A repeat leaves the page where it is.
        publish();
        let (again, _) = manifest::load(&manifest_path).unwrap();
        assert_eq!(item(&again, "path"), "Úvod/Oznámení/index.md");
    }

    /// Replies for one import of the fixture site, in request order.
    fn site(addr: std::net::SocketAddr, variant: &str, pdf: &[u8]) -> Vec<super::super::http::tests::Reply> {
        vec![
            reply(200, HTML, root_html(variant).as_bytes(), true),
            reply(200, HTML, OTHER.as_bytes(), true),
            reply(200, "Content-Type: application/pdf\r\n", pdf, true),
            reply(
                302,
                &format!("Location: http://{addr}/login/?referer=x\r\n"),
                b"",
                true,
            ),
        ]
    }

    fn import(
        server: &Server,
        destination: &Path,
        code: Option<&str>,
    ) -> Result<ImportReport, String> {
        let unused_moodle = Server::new(vec![]);
        let session = session(&unused_moodle, Some(server));
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let target = web_target(server.url("/study/course/IAL/public/").as_str()).unwrap();
        let result = import_with(
            &runtime(),
            &session,
            vec![target],
            destination,
            code,
            None,
            &Limits::new(1, 1).unwrap(),
            &mut stage,
            &mut RecordingSink::default(),
        );
        stage.cleanup().unwrap();
        result
    }

    #[test]
    fn should_import_public_pages_and_files_then_refresh_without_overwriting_local_work() {
        let server = Server::with_factory(|addr| {
            let mut replies = site(addr, "first", b"%PDF-1.4\nfirst");
            replies.extend(site(addr, "second", b"%PDF-1.4\nfirst"));
            replies
        });
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let subject = out.root().join("IAL");

        let first = import(&server, &subject, Some("IAL")).unwrap();
        let (doc, _) = manifest::load(&first.manifest).unwrap();
        assert_eq!(doc["title"].as_str(), Some("Formal Languages"));
        let sections = manifest::entries(&doc, "sections").unwrap();
        assert_eq!(sections.len(), 1);
        let section = sections.iter().next().unwrap();
        assert_eq!(store::get(section, "id"), Some("web-section-1"));
        assert_eq!(store::get(section, "path"), Some("web/Course site"));
        let items: Vec<_> = manifest::entries(&doc, "items")
            .unwrap()
            .iter()
            .map(|t| (store::get(t, "id").unwrap(), store::get(t, "kind").unwrap(), store::get(t, "path").unwrap()))
            .collect();
        assert_eq!(
            items,
            [
                ("web-file-1", "file", "web/Course site/files/l1.pdf"),
                ("web-page-1", "note", "web/Course site/public/index.md"),
                ("web-page-2", "note", "web/Course site/public/other.md"),
            ]
        );
        assert_eq!(first.root_note.as_deref(), Some("web/Course site/public/index.md"));
        let note = fs::read_to_string(subject.join("web/Course site/public/index.md")).unwrap();
        assert!(note.starts_with(&format!(
            "# [Lectures]({})",
            server.url("/study/course/IAL/public/")
        )));
        assert!(note.contains("first"));
        assert!(note.contains("](../files/l1.pdf)"), "{note}");
        assert!(note.contains("](https://example.org/book)"));
        assert!(note.contains(&format!("]({})", server.url("/study/course/IAL/private/secret.pdf"))));
        assert_eq!(
            fs::read(subject.join("web/Course site/files/l1.pdf")).unwrap(),
            b"%PDF-1.4\nfirst"
        );
        assert!(first.diagnostics.iter().any(|d| d.code == "login-required"));
        assert!(first.diagnostics.iter().any(|d| d.code == "depth-limit"));

        fs::write(subject.join("web/Course site/public/index.md"), "my notes").unwrap();
        let (mut doc, original) = manifest::load(&first.manifest).unwrap();
        manifest::rate(&mut doc, "web-page-1", 7).unwrap();
        manifest::toggle_done(&mut doc, "web-page-1").unwrap();
        manifest::replace_checked(&first.manifest, &original, &doc).unwrap();

        let second = import(&server, &subject, None).unwrap();
        assert_eq!(
            fs::read_to_string(subject.join("web/Course site/public/index.md")).unwrap(),
            "my notes"
        );
        let (doc, _) = manifest::load(&second.manifest).unwrap();
        let page = manifest::entries(&doc, "items")
            .unwrap()
            .iter()
            .find(|t| store::get(t, "id") == Some("web-page-1"))
            .unwrap()
            .clone();
        assert_eq!(manifest::rating(&page).unwrap(), Some(7));
        assert_eq!(page.get("done").and_then(Item::as_bool), Some(true));
        let changes: Vec<_> = second
            .diagnostics
            .iter()
            .filter(|d| d.code.starts_with("content-"))
            .map(|d| d.code)
            .collect();
        assert_eq!(changes, ["content-conflict"]);
        let updated = fs::read_dir(subject.join("web/Course site/public"))
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect::<BTreeSet<_>>();
        assert!(updated.contains("index-2.md"), "{updated:?}");
        assert!(
            fs::read_to_string(subject.join("web/Course site/public/index-2.md"))
                .unwrap()
                .contains("second")
        );
    }

    #[test]
    fn should_share_a_subject_with_a_moodle_import() {
        let server = Server::with_factory(|addr| site(addr, "first", b"%PDF-1.4\nx"));
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let subject = out.root().join("IAL");
        let course = moodle::read_course_html(
            include_str!("../../tests/fixtures/moodle/ial-course.html"),
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        super::super::saved::publish_course(&course, &subject, super::super::MaterialInput::Live(&[]))
            .unwrap();
        let web = import(&server, &subject, None).unwrap();
        let (doc, _) = manifest::load(&web.manifest).unwrap();
        assert!(doc["moodle"]["source_id"].as_str().is_some());
        assert!(
            manifest::entries(&doc, "items")
                .unwrap()
                .iter()
                .any(|t| store::get(t, "id") == Some("web-page-1"))
        );
        // A later Moodle refresh accepts the web-owned artifacts beside its own.
        super::super::saved::publish_course(&course, &subject, super::super::MaterialInput::Live(&[]))
            .unwrap();
        let (doc, _) = manifest::load(&web.manifest).unwrap();
        assert!(store::artifact_for_url(
            &doc,
            &format!("web:{}", server.url("/study/course/IAL/public/")),
            server.url("/study/course/IAL/files/l1.pdf").as_str()
        )
        .is_some());
    }

    type Canned = super::super::http::tests::Reply;

    fn pdf(body: &[u8]) -> Canned {
        reply(200, "Content-Type: application/pdf\r\n", body, true)
    }

    fn login(addr: std::net::SocketAddr) -> Canned {
        reply(302, &format!("Location: http://{addr}/login/?referer=x\r\n"), b"", true)
    }

    /// A picked page linking the given files, one level above its folder.
    fn lectures(text: &str, files: &[&str]) -> Canned {
        let links: String = files.iter().map(|f| format!("<a href='../files/{f}'>{f}</a> ")).collect();
        let html = format!(
            "<html><head><title>Course site</title></head><body>\
             <div id='content'><h2>Lectures</h2><p>{text} {links}</p></div></body></html>"
        );
        reply(200, HTML, html.as_bytes(), true)
    }

    fn course_subject() -> (OwnedStage, PathBuf) {
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let subject = out.root().join("IAL");
        let course = moodle::read_course_html(
            include_str!("../../tests/fixtures/moodle/ial-course.html"),
            "https://moodle.vut.cz/course/view.php?id=302503",
            None,
        )
        .unwrap();
        super::super::saved::publish_course(&course, &subject, super::super::MaterialInput::Live(&[]))
            .unwrap();
        (out, subject)
    }

    fn pick_events(server: &Server, destination: &Path, urls: &[Url]) -> Vec<serde_json::Value> {
        let unused_moodle = Server::new(vec![]);
        let session = session(&unused_moodle, Some(server));
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let mut sink = RecordingSink::default();
        links_with(&runtime(), &session, urls, destination, &Limits::new(1, 1).unwrap(), &mut stage, &mut sink)
            .unwrap();
        stage.cleanup().unwrap();
        sink.events
    }

    /// What a course import does afterwards: re-fetch the recorded picked links.
    fn refresh(server: &Server, destination: &Path) {
        let unused_moodle = Server::new(vec![]);
        let session = session(&unused_moodle, Some(server));
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        refresh_extras(
            &runtime(),
            &session,
            destination,
            &Limits::new(1, 1).unwrap(),
            &mut stage,
            &mut RecordingSink::default(),
            true,
        )
        .unwrap();
        stage.cleanup().unwrap();
    }

    fn manifest_doc(subject: &Path) -> DocumentMut {
        manifest::load(&find_manifest(subject).unwrap().unwrap()).unwrap().0
    }

    fn field(doc: &DocumentMut, id: &str, field: &str) -> Option<String> {
        manifest::entries(doc, "items")
            .unwrap()
            .iter()
            .find(|t| store::get(t, "id") == Some(id))
            .and_then(|t| store::get(t, field))
            .map(str::to_owned)
    }

    const LECTURES: &str = "/study/course/IAL/public/lectures.php";

    #[test]
    fn should_update_a_changed_page_file_on_refresh_and_keep_a_locally_edited_one() {
        let server = Server::with_factory(|_| {
            vec![
                lectures("one", &["a.pdf", "b.pdf"]),
                pdf(b"%PDF-1.4\na1"),
                pdf(b"%PDF-1.4\nb1"),
                lectures("one", &["a.pdf", "b.pdf"]),
                pdf(b"%PDF-1.4\na2"),
                pdf(b"%PDF-1.4\nb2"),
            ]
        });
        let (_out, subject) = course_subject();
        let page = server.url(LECTURES);
        pick(&server, &subject, &[page.clone()]);
        let doc = manifest_doc(&subject);
        let (a, b) = (field(&doc, "extra-file-1", "path").unwrap(), field(&doc, "extra-file-2", "path").unwrap());
        assert!(a.ends_with("Lectures/a.pdf") && b.ends_with("Lectures/b.pdf"), "{a} {b}");
        assert_eq!(field(&doc, "extra-file-1", "extra_parent").as_deref(), Some(page.as_str()));
        fs::write(subject.join(&b), b"%PDF-1.4\nmine").unwrap();

        // Changed upstream bytes become a new version of the same item beside the old copy;
        // a locally edited copy stays untouched and the new version is flagged as a conflict.
        let report = pick(&server, &subject, &[page]);
        let doc = manifest_doc(&subject);
        let (a2, b2) = (field(&doc, "extra-file-1", "path").unwrap(), field(&doc, "extra-file-2", "path").unwrap());
        assert_eq!((a2.as_str(), b2.as_str()), (a.replace("a.pdf", "a-2.pdf").as_str(), b.replace("b.pdf", "b-2.pdf").as_str()));
        assert_eq!(fs::read(subject.join(&a2)).unwrap(), b"%PDF-1.4\na2");
        assert_eq!(fs::read(subject.join(&a)).unwrap(), b"%PDF-1.4\na1");
        assert_eq!(fs::read(subject.join(&b2)).unwrap(), b"%PDF-1.4\nb2");
        assert_eq!(fs::read(subject.join(&b)).unwrap(), b"%PDF-1.4\nmine");
        let changes: Vec<_> = report
            .diagnostics
            .iter()
            .filter(|d| d.code.starts_with("content-"))
            .map(|d| d.code)
            .collect();
        assert_eq!(changes, ["content-updated", "content-conflict"]);
    }

    #[test]
    fn should_download_a_file_link_that_newly_appears_on_a_refreshed_page() {
        let server = Server::with_factory(|_| {
            vec![
                lectures("one", &["a.pdf"]),
                pdf(b"%PDF-1.4\na"),
                lectures("two", &["a.pdf", "c.pdf"]),
                pdf(b"%PDF-1.4\na"),
                pdf(b"%PDF-1.4\nc"),
            ]
        });
        let (_out, subject) = course_subject();
        let page = server.url(LECTURES);
        pick(&server, &subject, &[page.clone()]);
        assert!(field(&manifest_doc(&subject), "extra-file-2", "path").is_none());

        refresh(&server, &subject);
        let doc = manifest_doc(&subject);
        let path = field(&doc, "extra-file-2", "path").unwrap();
        assert!(path.ends_with("Lectures/c.pdf"), "{path}");
        assert_eq!(fs::read(subject.join(&path)).unwrap(), b"%PDF-1.4\nc");
        assert_eq!(field(&doc, "extra-file-2", "extra_parent").as_deref(), Some(page.as_str()));
        assert_eq!(
            field(&doc, "extra-file-2", "extra_folder"),
            path.rsplit_once('/').map(|(d, _)| d.to_owned())
        );
    }

    #[test]
    fn should_download_a_page_file_that_was_login_required_once_it_succeeds() {
        let server = Server::with_factory(|addr| {
            vec![
                lectures("one", &["a.pdf", "b.pdf"]),
                pdf(b"%PDF-1.4\na"),
                login(addr),
                lectures("one", &["a.pdf", "b.pdf"]),
                pdf(b"%PDF-1.4\na"),
                pdf(b"%PDF-1.4\nb"),
            ]
        });
        let (_out, subject) = course_subject();
        let b_url = server.url("/study/course/IAL/files/b.pdf");
        pick(&server, &subject, &[server.url(LECTURES)]);
        let doc = manifest_doc(&subject);
        let b = store::artifact_for_url(&doc, "extra:IAL", b_url.as_str()).unwrap();
        assert_eq!(store::get(b, "status"), Some("login-required"));
        assert!(field(&doc, "extra-file-2", "path").is_none());

        refresh(&server, &subject);
        let doc = manifest_doc(&subject);
        // A downloaded file is `local` (its staged bytes are reused), like the page's other file.
        let a_url = server.url("/study/course/IAL/files/a.pdf");
        let a = store::artifact_for_url(&doc, "extra:IAL", a_url.as_str()).unwrap();
        let b = store::artifact_for_url(&doc, "extra:IAL", b_url.as_str()).unwrap();
        assert_eq!(store::get(a, "status"), Some("local"));
        assert_eq!(store::get(b, "status"), Some("local"));
        assert!(store::get(b, "diagnostic").is_none());
        let path = store::get(b, "path").unwrap();
        assert_eq!(fs::read(subject.join(path)).unwrap(), b"%PDF-1.4\nb");
        assert_eq!(field(&doc, "extra-file-2", "path").as_deref(), Some(path));
        assert!(field(&doc, "extra-file-2", "extra_parent").is_some());
        let notes = unresolved_links(&find_manifest(&subject).unwrap().unwrap()).unwrap();
        assert!(notes.iter().flat_map(|n| &n.links).all(|l| l.url != b_url.as_str()));
    }

    #[test]
    fn should_update_the_page_note_on_refresh_with_local_links_to_its_files() {
        let server = Server::with_factory(|_| {
            vec![
                lectures("first text", &["a.pdf"]),
                pdf(b"%PDF-1.4\na"),
                lectures("second text", &["a.pdf"]),
                pdf(b"%PDF-1.4\na"),
            ]
        });
        let (_out, subject) = course_subject();
        pick(&server, &subject, &[server.url(LECTURES)]);
        refresh(&server, &subject);
        let doc = manifest_doc(&subject);
        let note = fs::read_to_string(subject.join(field(&doc, "extra-page-1", "path").unwrap())).unwrap();
        assert!(note.contains("second text") && !note.contains("first text"), "{note}");
        assert!(note.contains("](a.pdf)"), "{note}");
        assert!(!note.contains("/study/course/IAL/files/a.pdf"), "{note}");
    }

    #[test]
    fn should_report_every_page_file_as_a_progress_step() {
        const FILES: usize = 50;
        let names: Vec<String> = (0..FILES).map(|n| format!("f{n:02}.pdf")).collect();
        let server = Server::with_factory(|addr| {
            let refs: Vec<&str> = names.iter().map(String::as_str).collect();
            let mut replies = vec![lectures("one", &refs)];
            replies.extend((0..FILES - 1).map(|n| pdf(format!("%PDF-1.4\n{n}").as_bytes())));
            replies.push(login(addr));
            replies
        });
        let (_out, subject) = course_subject();
        let events = pick_events(&server, &subject, &[server.url(LECTURES)]);

        let files: Vec<_> = events.iter().filter(|e| e["event"] == "file").collect();
        assert_eq!(files.len(), FILES + 1);
        let titles: Vec<_> = files.iter().take(FILES).map(|e| e["title"].as_str().unwrap()).collect();
        assert_eq!(titles, names.iter().map(String::as_str).collect::<Vec<_>>());
        assert!(files.iter().all(|e| e["phase"] == "files" && e["v"] == 1));
        // The page itself is the last step; every step counts once.
        let done: Vec<_> = files.iter().map(|e| e["done"].as_u64().unwrap()).collect();
        assert_eq!(done, (1..=FILES as u64 + 1).collect::<Vec<_>>());
        assert!(files.iter().all(|e| e["total"] == FILES + 1));
        assert_eq!(files[FILES]["source_id"], server.url(LECTURES).as_str());
        assert_eq!(files[0]["outcome"], "downloaded");
        assert_eq!(files[FILES - 1]["outcome"], "failed");
        assert_eq!(files[FILES - 1]["code"], "login-page");
        let counts: Vec<_> = events.iter().filter(|e| e["event"] == "count" && e["phase"] == "files").collect();
        let last = counts.last().unwrap();
        assert_eq!((last["done"].as_u64(), last["total"].as_u64()), (Some(51), Some(51)));
        assert!(counts.iter().all(|c| c["done"].as_u64() <= c["total"].as_u64()));
    }

    /// What the course import does when it stores a file of its own.
    fn store_in_course(subject: &Path, url: &Url, path: &str, bytes: &[u8]) -> String {
        let manifest_path = find_manifest(subject).unwrap().unwrap();
        let (mut doc, original) = manifest::load(&manifest_path).unwrap();
        let historical = doc.clone();
        let owner = doc["moodle"]["source_id"].as_str().unwrap().to_owned();
        let mut input = store::ArtifactInput {
            id: "course-file-1".into(),
            owner_source_id: owner.clone(),
            work_item_id: None,
            source_url: url.to_string(),
            source_urls: vec![],
            preferred_path: path.into(),
            upstream: bytes.to_vec(),
            rendered: bytes.to_vec(),
            reuse_local: None,
        };
        publish_artifact(subject, &historical, &mut doc, &mut input, false).unwrap();
        manifest::replace_checked(&manifest_path, &original, &doc).unwrap();
        owner
    }

    fn has_additional_sources(subject: &Path) -> bool {
        manifest::entries(&manifest_doc(subject), "sections")
            .unwrap()
            .iter()
            .any(|t| store::get(t, "title") == Some("Additional sources"))
            || subject.join("Additional sources").exists()
    }

    #[test]
    fn should_retire_a_picked_file_the_course_import_now_stores_unless_it_was_edited() {
        let server = Server::with_factory(|_| vec![pdf(b"%PDF-1.4\nx")]);
        let (_out, subject) = course_subject();
        let file = server.url("/study/course/IAL/files/slides.pdf");
        pick(&server, &subject, &[file.clone()]);
        let extra = field(&manifest_doc(&subject), "extra-file-1", "path").unwrap();
        assert_eq!(extra, "Additional sources/slides.pdf");
        let owner = store_in_course(&subject, &file, "Úvod/slides.pdf", b"%PDF-1.4\nx");

        // A locally changed copy is kept as it is, and not fetched again (the server is out of replies).
        let none = Server::new(vec![]);
        fs::write(subject.join(&extra), b"mine").unwrap();
        refresh(&none, &subject);
        let doc = manifest_doc(&subject);
        assert_eq!(field(&doc, "extra-file-1", "path").as_deref(), Some(extra.as_str()));
        assert_eq!(fs::read(subject.join(&extra)).unwrap(), b"mine");
        assert!(has_additional_sources(&subject));

        // Back at its baseline it duplicates the course item: both extra records and the file go.
        fs::write(subject.join(&extra), b"%PDF-1.4\nx").unwrap();
        refresh(&none, &subject);
        let doc = manifest_doc(&subject);
        assert!(field(&doc, "extra-file-1", "id").is_none());
        assert!(store::artifact_for_url(&doc, "extra:IAL", file.as_str()).is_none());
        assert!(store::artifact_for_url(&doc, &owner, file.as_str()).is_some());
        assert_eq!(fs::read(subject.join("Úvod/slides.pdf")).unwrap(), b"%PDF-1.4\nx");
        assert!(!has_additional_sources(&subject));
    }

    #[test]
    fn should_keep_a_duplicate_pick_that_has_progress() {
        let server = Server::with_factory(|_| vec![pdf(b"%PDF-1.4\nx")]);
        let (_out, subject) = course_subject();
        let file = server.url("/study/course/IAL/files/slides.pdf");
        pick(&server, &subject, &[file.clone()]);
        store_in_course(&subject, &file, "Úvod/slides.pdf", b"%PDF-1.4\nx");
        let manifest_path = find_manifest(&subject).unwrap().unwrap();
        let (mut doc, original) = manifest::load(&manifest_path).unwrap();
        manifest::toggle_done(&mut doc, "extra-file-1").unwrap();
        manifest::replace_checked(&manifest_path, &original, &doc).unwrap();

        refresh(&Server::new(vec![]), &subject);
        let doc = manifest_doc(&subject);
        let path = field(&doc, "extra-file-1", "path").unwrap();
        assert!(subject.join(path).is_file());
        assert!(store::artifact_for_url(&doc, "extra:IAL", file.as_str()).is_some());
        assert!(has_additional_sources(&subject));
    }

    #[test]
    fn should_place_a_plain_root_note_link_in_its_section() {
        let server = Server::with_factory(|_| vec![pdf(b"%PDF-1.4\nx"), pdf(b"%PDF-1.4\nx")]);
        let (_out, subject) = course_subject();
        let file = server.url("/study/course/IAL/files/direct.pdf");
        pick(&server, &subject, &[file.clone()]);
        assert_eq!(
            field(&manifest_doc(&subject), "extra-file-1", "path").as_deref(),
            Some("Additional sources/direct.pdf")
        );

        // The root note now links the file inside the block of the section "Úvod".
        let root = subject.join("IAL.md");
        let mut text = String::new();
        for line in fs::read_to_string(&root).unwrap().lines() {
            text.push_str(&format!("{line}\n"));
            if line.trim().starts_with("<a id=\"section-136698\"") {
                text.push_str(&format!("[Direct]({file})\n"));
            }
        }
        assert!(text.contains(&format!("[Direct]({file})")));
        fs::write(&root, text).unwrap();

        pick(&server, &subject, &[file]);
        let doc = manifest_doc(&subject);
        assert_eq!(field(&doc, "extra-file-1", "section").as_deref(), Some("moodle-section-136698"));
        assert_eq!(field(&doc, "extra-file-1", "path").as_deref(), Some("Úvod/direct.pdf"));
        assert!(subject.join("Úvod/direct.pdf").is_file());
        assert!(
            !manifest::entries(&doc, "sections")
                .unwrap()
                .iter()
                .any(|t| store::get(t, "title") == Some("Additional sources"))
        );
        // The moved file takes its baselines along, so the old folder is gone.
        assert!(!subject.join("Additional sources").exists());
        let baselines: Vec<String> = doc["artifacts"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .filter(|a| store::get(a, "path") == Some("Úvod/direct.pdf"))
            .flat_map(|a| a["versions"].as_array_of_tables().unwrap().iter())
            .flat_map(|v| ["source_baseline", "rendered_baseline"].map(|k| store::get(v, k).unwrap().to_owned()))
            .collect();
        assert!(!baselines.is_empty());
        for b in &baselines {
            assert!(b.starts_with("Úvod/") && subject.join(b).is_file(), "{b}");
        }
    }

    #[test]
    fn should_require_a_code_for_a_new_subject_and_refuse_moodle_urls() {
        let out = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let error = subject_manifest(&out.root().join("new"), None, "t").err().unwrap();
        assert!(error.contains("--code"));
        let error = run(
            &["https://moodle.vut.cz/course/view.php?id=1"],
            &out.root().join("new"),
            Some("IAL"),
            None,
            &Limits::new(1, 1).unwrap(),
            &mut RecordingSink::default(),
        )
        .err()
        .unwrap();
        assert!(error.contains("import-moodle"));
    }
}
