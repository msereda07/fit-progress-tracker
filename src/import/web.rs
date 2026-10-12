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
use std::collections::{BTreeSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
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
    let mut links = LinkMap::new();
    for t in doc
        .get("artifacts")
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
    {
        if owner_prefix.is_some_and(|p| {
            !store::get(t, "owner_source_id").is_some_and(|o| o.starts_with(p))
        }) {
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
    for t in &artifacts {
        if let (Some(url), Some(status)) = (store::get(t, "source_url"), store::get(t, "status")) {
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
            if resolved.contains_key(&key) || !keys.insert(key.clone()) {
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
    Page(Page),
    File(StagedFile),
    Failed(LiveError),
}

async fn fetch_page(session: &MoodleSession, url: &Url) -> Result<Page, LiveError> {
    let page = if session.is_moodle(url) {
        session.page(url).await?
    } else {
        session.public_page(url).await?
    };
    Ok(read_page(url.as_str(), &page.source_url, &page.html).0)
}

/// A page becomes a note, anything else a file; the URL decides what to try first and
/// the response type corrects a wrong guess. Only cancellation is an `Err`.
async fn fetch_link(
    session: &MoodleSession,
    url: &Url,
    stage: &mut OwnedStage,
    limits: &Limits,
) -> Result<Fetched, LiveError> {
    let resource = session.is_moodle(url) && url.path() == "/mod/resource/view.php";
    let page_first = is_page(url) && !resource;
    if page_first {
        match fetch_page(session, url).await {
            Ok(page) => return Ok(Fetched::Page(page)),
            Err(e) if e.code == "expected-html" => (),
            Err(e) => return Ok(Fetched::Failed(e)),
        }
    }
    let reference = FileReference {
        source: Source {
            id: format!("link::file:{url}"),
            url: url.to_string(),
        },
        owner_id: "link".into(),
        label: md::file_name(url.as_str()).unwrap_or_else(|| "file".into()),
    };
    Ok(match session.download(&reference, stage, limits).await {
        Ok(file) => Fetched::File(file),
        Err(e) if e.code == "unexpected-html" && !page_first => match fetch_page(session, url).await {
            Ok(page) => Fetched::Page(page),
            Err(e) => Fetched::Failed(e),
        },
        Err(e) => Fetched::Failed(e),
    })
}

fn fetch_links(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    urls: &[Url],
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<Vec<(Url, Fetched)>, String> {
    let total = urls.len();
    sink.event(phase_event("files"));
    sink.event(count_event("files", 0, Some(total)));
    let mut out = Vec::new();
    for url in urls {
        if sink.cancelled() {
            return Err(LiveError::cancelled().to_string());
        }
        let fetched = runtime
            .block_on(interruptible(&*sink, fetch_link(session, url, stage, limits)))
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
        sink.event(file_event(out.len() + 1, total, url.as_str(), &label, outcome, failure));
        sink.event(count_event("files", out.len() + 1, Some(total)));
        out.push((url.clone(), fetched));
    }
    Ok(out)
}

/// `<host>/<path>` below the section; the query stays in the name so Moodle
/// `view.php?id=N` pages do not collide.
fn link_path(url: &Url, page: bool) -> String {
    let target = WebTarget {
        url: url.clone(),
        scope: "/".into(),
    };
    let host = name(url.host_str().unwrap_or("site"), "site");
    let query = url.query().map(|q| format!("-{}", name(q, "query")));
    let relative = if page {
        let path = page_path(&target, url.as_str());
        let stem = path.strip_suffix(".md").unwrap_or(&path);
        format!("{stem}{}.md", query.unwrap_or_default())
    } else {
        let parts = mirrored(&target, url.as_str());
        let mut joined = if parts.is_empty() {
            "file".to_owned()
        } else {
            parts.join("/")
        };
        if let Some(q) = query {
            joined = match joined.rsplit_once('.') {
                Some((stem, ext)) if !ext.contains('/') => format!("{stem}{q}.{ext}"),
                _ => format!("{joined}{q}"),
            };
        }
        joined
    };
    format!("{host}/{relative}")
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
    let (mut doc, original) = manifest::load(&manifest_path)?;
    let code = doc
        .get("code")
        .and_then(Item::as_str)
        .ok_or("manifest has no code")?
        .to_owned();
    let extra = format!("extra:{code}");
    let historical = doc.clone();
    let mut reserved = reserved_ids(&doc);
    let section = Section {
        source: Source {
            id: extra.clone(),
            url: String::new(),
        },
        title: EXTRA_SECTION.into(),
        summary_html: String::new(),
        capture_dir: None,
        activities: vec![],
    };
    let sid = store::upsert_section(&mut doc, &section, EXTRA_SECTION)?;
    let section_path = manifest::entries(&doc, "sections")?
        .iter()
        .find(|t| store::get(t, "id") == Some(&sid))
        .and_then(|t| store::get(t, "path"))
        .ok_or("additional sources section has no path")?
        .to_owned();
    workspace::ensure_dir(&discovery::relative_file(&destination, &section_path)?)?;
    let mut links = artifact_links(&destination, &doc, None);
    let mut diagnostics = vec![];
    let mut local_change = false;
    let (mut imported, mut failures) = (0, 0);
    let mut pages = vec![];
    sink.event(phase_event("publish"));
    for (url, fetched) in fetched {
        match fetched {
            Fetched::Page(page) => pages.push(page),
            Fetched::File(staged) => {
                let source = Source {
                    id: format!("{extra}::file:{url}"),
                    url: url.to_string(),
                };
                let bytes = match store::read_regular(staged.path(), Some(staged.max_bytes())) {
                    Ok(b) if b.len() as u64 == staged.bytes() => b,
                    Ok(_) | Err(_) => {
                        failures += 1;
                        diagnostics.push(diagnostic(
                            &source.id,
                            "material-read-failed",
                            format!("{url}: staged file unreadable"),
                        ));
                        continue;
                    }
                };
                let named = Url::parse(staged.final_url()).unwrap_or_else(|_| url.clone());
                let label = md::file_name(named.as_str()).unwrap_or_else(|| "file".into());
                let work = store::upsert_work(&mut doc, &source, &sid, &label, "file", None)?;
                let mut input = store::ArtifactInput {
                    id: artifact_id(&doc, &extra, url.as_str(), &mut reserved),
                    owner_source_id: extra.clone(),
                    work_item_id: Some(work.clone()),
                    source_url: url.to_string(),
                    source_urls: vec![],
                    preferred_path: format!("{section_path}/{}", link_path(&named, false)),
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
                    links.insert(moodle::url_key(url.as_str()), path);
                    imported += 1;
                }
            }
            Fetched::Failed(e) => {
                failures += 1;
                let page = is_page(url);
                let (source_id, owner) = if page {
                    let id = format!("{extra}::page:{url}");
                    (id.clone(), id)
                } else {
                    (format!("{extra}::file:{url}"), extra.clone())
                };
                let code = if matches!(e.code, "login-page" | "login-required") {
                    "login-required"
                } else {
                    "download-failed"
                };
                diagnostics.push(diagnostic(&source_id, code, format!("{url}: {e}")));
                let label = md::file_name(url.as_str()).unwrap_or_else(|| url.to_string());
                let source = Source {
                    id: source_id,
                    url: url.to_string(),
                };
                let kind = if page { "note" } else { "file" };
                let work = store::upsert_work(&mut doc, &source, &sid, &label, kind, None)?;
                // A copy from an earlier successful fetch stays the current version.
                if local_path(&destination, &doc, &owner, url.as_str()).is_none() {
                    let input = store::ArtifactInput {
                        id: artifact_id(&doc, &owner, url.as_str(), &mut reserved),
                        owner_source_id: owner,
                        work_item_id: Some(work),
                        source_url: url.to_string(),
                        source_urls: vec![],
                        preferred_path: format!("{section_path}/{}", link_path(url, page)),
                        upstream: vec![],
                        rendered: vec![],
                        reuse_local: None,
                    };
                    store::record_failure(&mut doc, &input, "failed", &e.to_string())?;
                }
            }
        }
    }
    let mut taken = BTreeSet::new();
    let mut notes = vec![];
    for page in pages {
        let owner = format!("{extra}::page:{}", page.url);
        let source = Source {
            id: owner.clone(),
            url: page.url.clone(),
        };
        let work = store::upsert_work(&mut doc, &source, &sid, &page.title, "note", None)?;
        let id = artifact_id(&doc, &owner, &page.url, &mut reserved);
        let url = Url::parse(&page.url).map_err(|e| e.to_string())?;
        let preferred = format!("{section_path}/{}", link_path(&url, true));
        let predicted = match local_path(&destination, &doc, &owner, &page.url) {
            Some(path) => path,
            None => store::select_artifact_path(&destination, &doc, &id, &preferred, false, &taken)?,
        };
        taken.insert(predicted.clone());
        links.insert(moodle::url_key(&page.url), predicted.clone());
        links.insert(moodle::url_key(&page.base), predicted.clone());
        notes.push((page, owner, work, id, predicted));
    }
    for (page, owner, work, id, predicted) in notes {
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
            imported += 1;
        }
    }
    let work_items = write_subject(
        &destination,
        &manifest_path,
        &historical,
        &mut doc,
        Some(original),
        local_change,
    )?;
    sink.event(count_event("publish", work_items, Some(work_items)));
    Ok(LinkPublication {
        report: ImportReport {
            manifest: manifest_path,
            root_note: None,
            work_items,
            diagnostics,
            organisation: vec![],
        },
        imported,
        failures,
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
    for d in &p.report.diagnostics {
        sink.echo_diagnostic(d);
    }
    Ok(p.report)
}

/// Imports the picked links into the subject in `destination` and records them as
/// additional sources. `jar` carries Moodle cookies for Moodle links.
pub fn import_links(
    urls: &[&str],
    destination: &Path,
    jar: Option<Arc<Jar>>,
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
    let session = MoodleSession::new(jar.unwrap_or_default()).map_err(|e| e.to_string())?;
    with_stage(sink, |runtime, stage, sink| {
        links_with(runtime, &session, &urls, destination, limits, stage, sink)
    })
}

fn recorded_extras(destination: &Path) -> Result<Vec<Url>, String> {
    let Some(path) = find_manifest(destination)? else {
        return Ok(vec![]);
    };
    let (doc, _) = manifest::load(&path)?;
    let Some(sid) = manifest::entries(&doc, "sections")?
        .iter()
        .find(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("extra:")))
        .and_then(|t| store::get(t, "id"))
        .map(str::to_owned)
    else {
        return Ok(vec![]);
    };
    Ok(manifest::entries(&doc, "items")?
        .iter()
        .filter(|t| store::get(t, "section") == Some(sid.as_str()))
        .filter(|t| store::get(t, "source_id").is_some_and(|s| s.starts_with("extra:")))
        .filter_map(|t| Url::parse(store::get(t, "source_url")?).ok())
        .collect())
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
    for d in &p.report.diagnostics {
        sink.echo_diagnostic(d);
    }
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
             <div id='content'><h2>Deeper</h2><p>{variant}</p></div></body></html>"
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
    fn should_name_picked_links_by_host_path_and_query() {
        let page = Url::parse("https://moodle.vut.cz/mod/page/view.php?id=12").unwrap();
        assert_eq!(link_path(&page, true), "moodle.vut.cz/mod/page/view-id=12.md");
        let file = Url::parse("https://www.fit.vut.cz/a/b.pdf").unwrap();
        assert_eq!(link_path(&file, false), "www.fit.vut.cz/a/b.pdf");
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
            replies.push(reply(200, HTML, deeper("one").as_bytes(), true));
            replies.push(reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4\nnotes", true));
            replies.extend(site(addr, "first", b"%PDF-1.4\nx"));
            // Refresh fetches recorded links in manifest order: file item, then page.
            replies.push(reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4\nnotes", true));
            replies.push(reply(200, HTML, deeper("two").as_bytes(), true));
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
        let section = manifest::entries(&doc, "sections")
            .unwrap()
            .iter()
            .find(|t| store::get(t, "id") == Some("extra-section-1"))
            .unwrap()
            .clone();
        assert_eq!(store::get(&section, "title"), Some("Additional sources"));
        let extras: Vec<_> = manifest::entries(&doc, "items")
            .unwrap()
            .iter()
            .filter(|t| store::get(t, "section") == Some("extra-section-1"))
            .map(|t| (store::get(t, "id").unwrap().to_owned(), store::get(t, "path").unwrap().to_owned()))
            .collect();
        assert_eq!(
            extras,
            [
                ("extra-file-1".to_owned(), "Additional sources/127.0.0.1/elsewhere/notes.pdf".to_owned()),
                ("extra-page-1".to_owned(), "Additional sources/127.0.0.1/study/course/IAL/public/deeper.md".to_owned()),
            ]
        );
        assert!(
            fs::read_to_string(subject.join(&extras[1].1)).unwrap().contains("one")
        );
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
        assert!(other_note.contains("elsewhere/notes.pdf)"), "{other_note}");
        assert!(!other_note.contains(notes_url.as_str()), "{other_note}");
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
