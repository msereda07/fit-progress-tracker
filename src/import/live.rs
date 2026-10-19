use super::*;
use super::{
    browser::BrowserSession,
    http::{
        CourseTarget, Limits, LiveError, MoodleSession, OwnedStage, sweep_dead_sessions,
        verify_course_document,
    },
    moodle,
    sink::{Sink, count_event, file_event, phase_event},
};
use crate::storage::{discovery, import as store, manifest, workspace};
use reqwest::{Url, cookie::Jar};
use scraper::Html;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub struct LiveCollection {
    pub course: Course,
    pub materials: Vec<MaterialResult>,
    pub protected_files: usize,
    pub truncated: bool,
    pub access_expired: bool,
}
pub fn page_links(course: &Course, html: &str, base: &str) -> Vec<String> {
    let mut registry: BTreeMap<String, String> = course
        .sections
        .iter()
        .map(|s| (moodle::url_key(&s.source.url), s.source.url.clone()))
        .collect();
    for a in course.sections.iter().flat_map(|s| &s.activities) {
        if matches!(
            a.kind,
            ActivityKind::Page | ActivityKind::Folder | ActivityKind::Assignment
        ) {
            registry.insert(moodle::url_key(&a.source.url), a.source.url.clone());
        }
    }
    let doc = Html::parse_document(html);
    let mut seen = BTreeSet::new();
    doc.select(&moodle::selector("a[href]"))
        .filter_map(|a| {
            let url = moodle::clean_url(base, a.value().attr("href")?)?;
            let parsed = Url::parse(&url).ok()?;
            if parsed
                .query_pairs()
                .any(|(k, _)| matches!(k.as_ref(), "action" | "edit" | "delete" | "submit"))
            {
                return None;
            }
            let key = moodle::url_key(&url);
            let known = registry.get(&key)?;
            if seen.insert(key) {
                Some(known.clone())
            } else {
                None
            }
        })
        .collect()
}
fn expiry(error: LiveError) -> bool {
    error.stage == "session" && matches!(error.code, "expired" | "login-or-error-page")
}
fn diagnostic(source: &str, code: &'static str, message: impl Into<String>) -> Diagnostic {
    Diagnostic {
        source_id: source.into(),
        code,
        message: message.into(),
    }
}
/// Awaits `fut` in 200 ms slices so a stop request abandons it (dropping the
/// future removes its partial file) instead of waiting for the transfer.
pub(crate) async fn interruptible<T>(
    sink: &dyn Sink,
    fut: impl Future<Output = Result<T, LiveError>>,
) -> Result<T, LiveError> {
    let mut fut = std::pin::pin!(fut);
    loop {
        if let Ok(done) = tokio::time::timeout(Duration::from_millis(200), &mut fut).await {
            return done;
        }
        if sink.cancelled() {
            return Err(LiveError::cancelled());
        }
    }
}
pub async fn collect_course(
    session: &mut MoodleSession,
    browser: &mut BrowserSession,
    target: &CourseTarget,
    code: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<LiveCollection, LiveError> {
    collect_with(session, target, code, limits, stage, sink, |urls| {
        browser.cookies_for(urls).map(Some)
    })
    .await
}
/// Course pages crawled and parsed; files are only referenced, never fetched.
pub(crate) struct PageCrawl {
    pub course: Course,
    pub references: Vec<FileReference>,
    pub pages: usize,
    pub truncated: bool,
    pub access_expired: bool,
}
pub(crate) async fn collect_with(
    session: &mut MoodleSession,
    target: &CourseTarget,
    code: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
    mut refresh: impl FnMut(&[Url]) -> Result<Option<Arc<Jar>>, LiveError>,
) -> Result<LiveCollection, LiveError> {
    let PageCrawl {
        mut course,
        references,
        truncated,
        mut access_expired,
        ..
    } = crawl_pages(session, target, code, limits, sink, &mut refresh).await?;
    let total = references.len();
    let mut materials = vec![];
    let mut protected_files = 0;
    sink.event(phase_event("files"));
    sink.event(count_event("files", 0, Some(total)));
    for reference in references {
        if sink.cancelled() {
            return Err(LiveError::cancelled());
        }
        let skipped = access_expired;
        let mut url =
            Url::parse(&reference.source.url).map_err(|_| LiveError::new("file", "invalid-url"))?;
        url.set_fragment(None);
        let result = if access_expired {
            Err(LiveError::new("session", "expired"))
        } else {
            if url.origin() == target.url.origin() {
                match refresh(&[target.url.clone(), url.clone()]) {
                    Ok(Some(jar)) => session.replace_cookies(jar)?,
                    Ok(None) => (),
                    Err(e) => {
                        access_expired = true;
                        report_file(sink, materials.len() + 1, total, &reference, &Err(e), false);
                        materials.push(MaterialResult {
                            reference,
                            staged: Err(e),
                        });
                        continue;
                    }
                }
            }
            interruptible(&*sink, session.download(&reference, stage, limits)).await
        };
        if matches!(&result, Err(e) if e.code == "cancelled") {
            return Err(LiveError::cancelled());
        }
        report_file(
            sink,
            materials.len() + 1,
            total,
            &reference,
            &result,
            skipped,
        );
        match &result {
            Ok(file) => {
                if file.protected_moodle() {
                    protected_files += 1;
                }
                if let Some(warning) = file.protection_warning() {
                    course.diagnostics.push(diagnostic(
                        &reference.source.id,
                        "unverified-protection",
                        warning.to_string(),
                    ));
                }
            }
            Err(e) => {
                course.diagnostics.push(diagnostic(
                    &reference.source.id,
                    "download-failed",
                    e.to_string(),
                ));
                if expiry(*e) {
                    access_expired = true;
                }
            }
        }
        materials.push(MaterialResult {
            reference,
            staged: result,
        });
    }
    Ok(LiveCollection {
        course,
        materials,
        protected_files,
        truncated,
        access_expired,
    })
}
/// The page half of `collect_with`: course page, linked pages up to `limits.depth`,
/// and the de-duplicated file references they name.
pub(crate) async fn crawl_pages(
    session: &mut MoodleSession,
    target: &CourseTarget,
    code: Option<&str>,
    limits: &Limits,
    sink: &mut dyn Sink,
    refresh: &mut impl FnMut(&[Url]) -> Result<Option<Arc<Jar>>, LiveError>,
) -> Result<PageCrawl, LiveError> {
    sink.event(phase_event("course"));
    if let Some(jar) = refresh(&[target.url.clone()])? {
        session.replace_cookies(jar)?;
    }
    let root = interruptible(&*sink, session.page(&target.url)).await?;
    verify_course_document(&root, target)?;
    let mut course = moodle::read_course_html(&root.html, &root.source_url, code).map_err(|e| {
        LiveError::new(
            "course",
            if e.contains("supply --code") {
                "missing-course-code"
            } else if e.contains("conflicts") {
                "course-code-conflict"
            } else {
                "invalid-course-content"
            },
        )
    })?;
    let mut queue: VecDeque<_> = page_links(&course, &root.html, &root.source_url)
        .into_iter()
        .map(|url| (url, 1))
        .collect();
    let mut visited = BTreeSet::from([moodle::url_key(&root.source_url)]);
    let mut accepted = 1;
    let mut truncated = false;
    let mut access_expired = false;
    sink.event(phase_event("pages"));
    sink.event(count_event("pages", accepted, None));
    while let Some((url, depth)) = queue.pop_front() {
        if sink.cancelled() {
            return Err(LiveError::cancelled());
        }
        let key = moodle::url_key(&url);
        if !visited.insert(key.clone()) {
            continue;
        }
        if depth > limits.depth {
            course.diagnostics.push(diagnostic(
                &key,
                "depth-limit",
                "linked page left online by requested depth",
            ));
            continue;
        }
        if accepted >= 100 {
            truncated = true;
            course
                .diagnostics
                .push(diagnostic(&key, "page-budget", "100-page budget reached"));
            break;
        }
        let mut parsed = Url::parse(&url).map_err(|_| LiveError::new("page", "invalid-url"))?;
        parsed.set_fragment(None);
        match refresh(&[target.url.clone(), parsed.clone()]) {
            Ok(Some(jar)) => session.replace_cookies(jar)?,
            Ok(None) => (),
            Err(e) => {
                access_expired = true;
                course
                    .diagnostics
                    .push(diagnostic(&key, "session-expired", e.to_string()));
                break;
            }
        }
        let page = match interruptible(&*sink, session.page(&parsed)).await {
            Ok(p) => p,
            Err(e) if e.code == "cancelled" => return Err(e),
            Err(e) => {
                course
                    .diagnostics
                    .push(diagnostic(&key, "page-failed", e.to_string()));
                if expiry(e) {
                    access_expired = true;
                    break;
                }
                continue;
            }
        };
        if moodle::url_key(&page.source_url) != key {
            course.diagnostics.push(diagnostic(
                &key,
                "page-identity-mismatch",
                "redirect did not preserve selected page identity",
            ));
            continue;
        }
        let applied = if parsed.path() == "/course/section.php" {
            moodle::apply_section_html(&mut course, &url, &page.html)
        } else {
            moodle::apply_activity_html(&mut course, &url, &page.html)
        };
        if applied.is_err() {
            course.diagnostics.push(diagnostic(
                &key,
                "page-context-rejected",
                "response does not match selected course/module context",
            ));
            continue;
        }
        accepted += 1;
        sink.event(count_event("pages", accepted, None));
        for next in page_links(&course, &page.html, &page.source_url) {
            queue.push_back((next, depth + 1));
        }
    }
    moodle::reconcile_direct_files(&mut course);
    let references: Vec<_> = course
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
        .cloned()
        .collect();
    let mut seen = BTreeSet::new();
    let references: Vec<_> = references
        .into_iter()
        .filter(|r| seen.insert(r.source.id.clone()))
        .collect();
    Ok(PageCrawl {
        course,
        references,
        pages: accepted,
        truncated,
        access_expired,
    })
}
/// One `file` event plus the matching `count`; `skipped` marks files never attempted.
fn report_file(
    sink: &mut dyn Sink,
    done: usize,
    total: usize,
    reference: &FileReference,
    result: &Result<http::StagedFile, LiveError>,
    skipped: bool,
) {
    let (outcome, failure) = match result {
        Ok(_) => ("downloaded", None),
        Err(e) if skipped => ("skipped", Some(e)),
        Err(e) => ("failed", Some(e)),
    };
    let message = failure.map(ToString::to_string);
    sink.event(file_event(
        done,
        total,
        &reference.source.id,
        &reference.label,
        outcome,
        failure.zip(message.as_deref()).map(|(e, m)| (e.code, m)),
    ));
    sink.event(count_event("files", done, Some(total)));
}
pub(crate) fn preflight_destination(
    destination: &Path,
    target: &CourseTarget,
    code: Option<&str>,
) -> Result<(), String> {
    workspace::safe_path(destination)?;
    if let Some(code) = code {
        workspace::code(code)?;
    }
    if !destination.exists() {
        return Ok(());
    }
    if !destination.is_dir() {
        return Err("destination is not a directory".into());
    }
    for entry in std::fs::read_dir(destination).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        if path.extension().is_none_or(|e| e != "toml") || workspace::code(stem).is_err() {
            continue;
        }
        let (doc, _) = manifest::load(&path)?;
        if code.is_some_and(|code| doc.get("code").and_then(toml_edit::Item::as_str) != Some(code))
        {
            return Err("destination subject code conflicts with --code".into());
        }
        if let Some(source) = doc
            .get("moodle")
            .and_then(|m| m.get("source_id"))
            .and_then(toml_edit::Item::as_str)
        {
            if source
                != format!(
                    "moodle:{}:course:{}",
                    target.url.origin().ascii_serialization(),
                    target.course_id
                )
            {
                return Err("destination belongs to another Moodle course".into());
            }
        }
    }
    Ok(())
}
pub(crate) fn finish_collection(
    collection: &LiveCollection,
    destination: &Path,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    // The last chance to stop: a started publish is never interrupted.
    if sink.cancelled() {
        return Err(LiveError::cancelled().to_string());
    }
    sink.event(phase_event("publish"));
    let report = super::saved::publish_course(
        &collection.course,
        destination,
        MaterialInput::Live(&collection.materials),
    )?;
    sink.event(count_event(
        "publish",
        report.work_items,
        Some(report.work_items),
    ));
    let (doc, _) = manifest::load(&report.manifest)?;
    let mut published = BTreeSet::new();
    for material in &collection.materials {
        if let Ok(file) = &material.staged {
            if file.protected_moodle() {
                if let Some(artifact) = store::artifact_for_url(
                    &doc,
                    &material.reference.owner_id,
                    &material.reference.source.url,
                ) {
                    if matches!(store::get(artifact, "status"), Some("local" | "generated"))
                        && store::get(artifact, "path").is_some_and(|p| {
                            discovery::relative_file(destination, p).is_ok_and(|p| p.is_file())
                        })
                    {
                        if let Some(id) = store::get(artifact, "id") {
                            published.insert(id);
                        }
                    }
                }
            }
        }
    }
    let failures = collection
        .materials
        .iter()
        .filter(|m| m.staged.is_err())
        .count()
        + report
            .diagnostics
            .iter()
            .filter(|d| {
                matches!(
                    d.code,
                    "publication-failed"
                        | "material-read-failed"
                        | "page-failed"
                        | "page-context-rejected"
                        | "page-identity-mismatch"
                )
            })
            .count();
    sink.notice(
        "live-summary",
        &format!(
            "live: protected_published={} failures={} truncated={} expired={}",
            published.len(),
            failures,
            collection.truncated,
            collection.access_expired
        ),
    )
    .map_err(|e| format!("live: output-failed: {e}"))?;
    for d in &report.diagnostics {
        sink.echo_diagnostic(d);
    }
    if published.is_empty() || failures > 0 || collection.truncated || collection.access_expired {
        return Err(format!(
            "partial live import retained at {}; protected_published={} failures={}",
            report.manifest.display(),
            published.len(),
            failures
        ));
    }
    Ok(report)
}
pub fn run_explicit(
    url: &str,
    destination: &Path,
    browser_path: Option<&Path>,
    limits: &Limits,
    code: Option<&str>,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let target = super::http::course_target(url).map_err(|e| e.to_string())?;
    preflight_destination(destination, &target, code)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "live: runtime-failed")?;
    let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
    sweep_dead_sessions(&std::env::temp_dir(), stage.root());
    sink.event(phase_event("login"));
    let mut browser = match BrowserSession::login_with(
        &super::browser::BrowserOptions {
            executable: browser_path.map(Path::to_owned),
            start_url: target.url.clone(),
        },
        sink,
    ) {
        Ok(b) => b,
        Err(e) => {
            sink.event(phase_event("cleanup"));
            let cleanup = stage.cleanup();
            return Err(if let Err(cleanup) = cleanup {
                format!("{e}; {cleanup}; recover {}", stage.root().display())
            } else {
                e.to_string()
            });
        }
    };
    let result = (|| -> Result<ImportReport, String> {
        let jar = browser
            .cookies_for(&[target.url.clone()])
            .map_err(|e| e.to_string())?;
        let mut session = MoodleSession::new(jar).map_err(|e| e.to_string())?;
        attach_fit(&mut session, sink, |s| browser.fit_cookies(s)).map_err(|e| e.to_string())?;
        let collection = runtime
            .block_on(collect_course(
                &mut session,
                &mut browser,
                &target,
                code,
                limits,
                &mut stage,
                sink,
            ))
            .map_err(|e| e.to_string())?;
        refresh_extras(&runtime, &session, destination, limits, &mut stage, sink, &collection);
        finish_collection(&collection, destination, sink)
    })();
    sink.event(phase_event("cleanup"));
    cleanup_result(result, &mut browser, &mut stage)
}
/// Gives `session` the FIT website cookies obtained by `login` so login-only FIT files
/// download. Only cancellation fails; anything else is a `fit-login-skipped` warning and
/// the import carries on with Moodle alone. `replace_cookies` never drops these cookies.
fn attach_fit(
    session: &mut MoodleSession,
    sink: &mut dyn Sink,
    login: impl FnOnce(&dyn Sink) -> Result<Arc<Jar>, LiveError>,
) -> Result<(), LiveError> {
    match login(&*sink).and_then(|jar| session.set_fit_cookies(jar)) {
        Ok(()) => Ok(()),
        Err(e) if e.code == "cancelled" => Err(e),
        Err(e) => {
            sink.warning(
                "fit-login-skipped",
                &format!("FIT website sign-in skipped ({e}); its login-only files stay login-required"),
            );
            Ok(())
        }
    }
}
fn refresh_extras(
    runtime: &tokio::runtime::Runtime,
    session: &MoodleSession,
    destination: &Path,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
    collection: &LiveCollection,
) {
    if let Err(e) = super::web::refresh_extras(
        runtime,
        session,
        destination,
        limits,
        stage,
        sink,
        !collection.access_expired,
    ) {
        sink.warning("extra-refresh-failed", &format!("additional sources: {e}"));
    }
}
pub(crate) fn cleanup_result(
    result: Result<ImportReport, String>,
    browser: &mut BrowserSession,
    stage: &mut OwnedStage,
) -> Result<ImportReport, String> {
    let stage_cleanup = stage.cleanup();
    let browser_cleanup = browser.cleanup();
    browser.failures_reported();
    let mut failures = vec![];
    if let Err(error) = stage_cleanup {
        failures.push(format!("{error}; recover {}", stage.root().display()));
    }
    if let Err(error) = browser_cleanup {
        failures.push(format!(
            "{error}; recover {}",
            browser.profile_path().display()
        ));
    }
    if failures.is_empty() {
        result
    } else {
        Err(format!(
            "{}; {}",
            result
                .err()
                .unwrap_or_else(|| "live import completed".into()),
            failures.join("; ")
        ))
    }
}
pub(crate) fn run_selection(
    browser_path: Option<&Path>,
    limits: &Limits,
    sink: &mut dyn Sink,
    choose: impl FnOnce(
        &[moodle::MoodleTerm],
    ) -> Result<(String, Option<String>, std::path::PathBuf), String>,
) -> Result<ImportReport, String> {
    let front = Url::parse("https://moodle.vut.cz/local/customfrontpage/index.php").unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "live: runtime-failed")?;
    let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
    sweep_dead_sessions(&std::env::temp_dir(), stage.root());
    sink.event(phase_event("login"));
    let mut browser = match BrowserSession::login_with(
        &super::browser::BrowserOptions {
            executable: browser_path.map(Path::to_owned),
            start_url: front.clone(),
        },
        sink,
    ) {
        Ok(b) => b,
        Err(e) => {
            sink.event(phase_event("cleanup"));
            let cleanup = stage.cleanup();
            return Err(if let Err(cleanup) = cleanup {
                format!("{e}; {cleanup}; recover {}", stage.root().display())
            } else {
                e.to_string()
            });
        }
    };
    let result = (|| -> Result<ImportReport, String> {
        let jar = browser
            .cookies_for(&[front.clone()])
            .map_err(|e| e.to_string())?;
        let mut session = MoodleSession::new(jar).map_err(|e| e.to_string())?;
        let page = runtime
            .block_on(session.page(&front))
            .map_err(|e| e.to_string())?;
        let terms = moodle::read_frontpage(&page.html, &page.source_url)?;
        let (url, code, destination) = choose(&terms)?;
        let target = super::http::course_target(&url).map_err(|e| e.to_string())?;
        preflight_destination(&destination, &target, code.as_deref())?;
        attach_fit(&mut session, sink, |s| browser.fit_cookies(s)).map_err(|e| e.to_string())?;
        let collection = runtime
            .block_on(collect_course(
                &mut session,
                &mut browser,
                &target,
                code.as_deref(),
                limits,
                &mut stage,
                sink,
            ))
            .map_err(|e| e.to_string())?;
        refresh_extras(&runtime, &session, &destination, limits, &mut stage, sink, &collection);
        finish_collection(&collection, &destination, sink)
    })();
    sink.event(phase_event("cleanup"));
    cleanup_result(result, &mut browser, &mut stage)
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{Server, reply, runtime, session};
    use super::super::sink::RecordingSink;
    use super::*;
    #[test]
    fn should_collect_depth_zero_files_and_keep_failure_then_continue() {
        let mut html = include_str!("../../tests/fixtures/moodle/ial-course.html").to_owned();
        // Only two observed files for a compact transport sequence.
        html=html.replace("https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/intro/03_2026_Zasobnik_fronta.pdf","https://external.example/not-a-page.html");
        let server = Server::with_factory(|addr| {
            let html = html.replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![
                reply(200, "Content-Type: text/html\r\n", html.as_bytes(), true),
                reply(200, "Content-Type: application/pdf\r\n", b"invalid", true),
                reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4", true),
                reply(403, "", b"denied", true),
            ]
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let collected = runtime()
            .block_on(collect_with(
                &mut session,
                &target,
                None,
                &Limits::new(0, 1).unwrap(),
                &mut stage,
                &mut RecordingSink::default(),
                |_| Ok(None),
            ))
            .unwrap();
        assert_eq!(collected.materials.len(), 2);
        assert_eq!(collected.protected_files, 1);
        assert!(collected.materials[0].staged.is_err());
        assert!(collected.materials[1].staged.is_ok());
        assert!(!collected.access_expired);
        assert!(!collected.truncated);
        assert!(
            collected
                .course
                .diagnostics
                .iter()
                .any(|d| d.code == "depth-limit")
        );
    }
    #[test]
    fn should_fetch_known_activity_details_at_depth_one_and_keep_file_denials_visible() {
        let server = Server::with_factory(|addr| {
            let origin = format!("http://{addr}");
            let mut replies=vec![reply(200,"Content-Type: text/html\r\n",include_str!("../../tests/fixtures/moodle/ial-course.html").replace("https://moodle.vut.cz",&origin).as_bytes(),true),reply(200,"Content-Type: text/html\r\n",include_str!("../../tests/fixtures/moodle/ial-presentations.html").replace("https://moodle.vut.cz",&origin).as_bytes(),true),reply(200,"Content-Type: text/html\r\n",b"<html><body class='course-302503 cmid-712822' id='page-mod-folder-view'><div id='region-main'><div id='intro' class='activity-description'>Self study.</div></div></body></html>",true),reply(200,"Content-Type: text/html\r\n",include_str!("../../tests/fixtures/moodle/ial-assignment.html").replace("https://moodle.vut.cz",&origin).as_bytes(),true)];
            replies.extend((0..6).map(|_| reply(403, "", b"denied", true)));
            replies
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let c = runtime()
            .block_on(collect_with(
                &mut session,
                &target,
                None,
                &Limits::new(1, 1).unwrap(),
                &mut stage,
                &mut RecordingSink::default(),
                |_| Ok(None),
            ))
            .unwrap();
        assert_eq!(c.materials.len(), 6);
        assert_eq!(c.protected_files, 0);
        assert!(c.course.sections[1].activities[0].detail_html.is_some());
        assert!(c.materials.iter().all(|m| m.staged.is_err()));
        assert!(!c.access_expired);
    }
    #[test]
    fn should_stop_authenticated_requests_after_sso_expiry_and_return_validated_partial_course() {
        let server = Server::with_factory(|addr| {
            vec![
                reply(
                    200,
                    "Content-Type: text/html\r\n",
                    include_str!("../../tests/fixtures/moodle/ial-course.html")
                        .replace("https://moodle.vut.cz", &format!("http://{addr}"))
                        .as_bytes(),
                    true,
                ),
                reply(
                    303,
                    "Location: https://id.vut.cz/auth/common/oauth2/authorize\r\n",
                    b"",
                    true,
                ),
            ]
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let c = runtime()
            .block_on(collect_with(
                &mut session,
                &target,
                None,
                &Limits::new(1, 1).unwrap(),
                &mut stage,
                &mut RecordingSink::default(),
                |_| Ok(None),
            ))
            .unwrap();
        assert!(c.access_expired);
        assert_eq!(c.materials.len(), 3);
        assert!(c.materials.iter().all(|m| m.staged.is_err()));
        assert_eq!(std::fs::read_dir(stage.root()).unwrap().count(), 0);
    }
    #[test]
    fn should_stop_after_http_200_login_disguised_as_file() {
        let server = Server::with_factory(|addr| {
            vec![
                reply(
                    200,
                    "Content-Type: text/html\r\n",
                    include_str!("../../tests/fixtures/moodle/ial-course.html")
                        .replace("https://moodle.vut.cz", &format!("http://{addr}"))
                        .as_bytes(),
                    true,
                ),
                reply(
                    200,
                    "Content-Type: text/html\r\n",
                    include_bytes!("../../tests/fixtures/moodle/login.html"),
                    true,
                ),
            ]
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let c = runtime()
            .block_on(collect_with(
                &mut session,
                &target,
                None,
                &Limits::new(0, 1).unwrap(),
                &mut stage,
                &mut RecordingSink::default(),
                |_| Ok(None),
            ))
            .unwrap();
        assert!(c.access_expired);
        assert!(c.materials.iter().all(|m| m.staged.is_err()));
    }
    /// Two files: the first is rejected as invalid, the second downloads.
    fn two_file_server() -> Server {
        let mut html = include_str!("../../tests/fixtures/moodle/ial-course.html").to_owned();
        html=html.replace("https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/intro/03_2026_Zasobnik_fronta.pdf","https://external.example/not-a-page.html");
        Server::with_factory(move |addr| {
            let html = html.replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![
                reply(200, "Content-Type: text/html\r\n", html.as_bytes(), true),
                reply(200, "Content-Type: application/pdf\r\n", b"invalid", true),
                reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4", true),
                reply(403, "", b"denied", true),
            ]
        })
    }
    fn course_target(server: &Server) -> CourseTarget {
        CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        }
    }
    #[test]
    fn should_emit_phase_count_and_file_events_in_order() {
        let server = two_file_server();
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let mut sink = RecordingSink::default();
        runtime()
            .block_on(collect_with(
                &mut session,
                &course_target(&server),
                None,
                &Limits::new(0, 1).unwrap(),
                &mut stage,
                &mut sink,
                |_| Ok(None),
            ))
            .unwrap();
        let kinds: Vec<_> = sink
            .events
            .iter()
            .map(|e| match e["event"].as_str().unwrap() {
                "phase" => format!("phase:{}", e["phase"].as_str().unwrap()),
                kind => format!("{kind}:{}", e["phase"].as_str().unwrap()),
            })
            .collect();
        assert_eq!(
            kinds,
            [
                "phase:course",
                "phase:pages",
                "count:pages",
                "phase:files",
                "count:files",
                "file:files",
                "count:files",
                "file:files",
                "count:files",
            ]
        );
        let files: Vec<_> = sink
            .events
            .iter()
            .filter(|e| e["event"] == "file")
            .collect();
        assert_eq!(files[0]["outcome"], "failed");
        assert_eq!(files[0]["code"], "invalid-pdf");
        assert!(files[0]["message"].is_string());
        assert_eq!(files[1]["outcome"], "downloaded");
        assert!(files[1].get("code").is_none());
        assert_eq!(
            (files[1]["done"].as_u64(), files[1]["total"].as_u64()),
            (Some(2), Some(2))
        );
        assert!(sink.events.iter().all(|e| e["v"] == 1));
        stage.cleanup().unwrap();
    }
    #[test]
    fn should_return_cancelled_and_remove_stage_when_stopped_between_files() {
        let server = two_file_server();
        let mut session = session(&server, None);
        let mut stage = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let mut sink = RecordingSink {
            cancel_after_files: Some(1),
            ..Default::default()
        };
        let error = runtime()
            .block_on(collect_with(
                &mut session,
                &course_target(&server),
                None,
                &Limits::new(0, 1).unwrap(),
                &mut stage,
                &mut sink,
                |_| Ok(None),
            ))
            .err()
            .unwrap();
        assert_eq!((error.stage, error.code), ("import", "cancelled"));
        assert_eq!(error.to_string(), "import: cancelled");
        assert_eq!(
            sink.events.iter().filter(|e| e["event"] == "file").count(),
            1
        );
        let root = stage.root().to_owned();
        stage.cleanup().unwrap();
        assert!(!root.exists());
    }
    #[derive(Default)]
    struct WarningSink(Vec<(&'static str, String)>);
    impl Sink for WarningSink {
        fn notice(&mut self, _: &'static str, _: &str) -> std::io::Result<()> {
            Ok(())
        }
        fn warning(&mut self, code: &'static str, message: &str) {
            self.0.push((code, message.to_owned()));
        }
        fn echo_diagnostic(&mut self, _: &crate::import::Diagnostic) {}
    }
    #[test]
    fn should_warn_and_continue_when_fit_sign_in_fails_but_stop_on_cancellation() {
        let mut session = MoodleSession::new(Arc::new(Jar::default())).unwrap();
        let mut sink = WarningSink::default();
        attach_fit(&mut session, &mut sink, |_| Err(LiveError::new("browser", "fit-login-timeout")))
            .unwrap();
        assert_eq!(sink.0.len(), 1);
        assert_eq!(sink.0[0].0, "fit-login-skipped");
        assert!(sink.0[0].1.contains("fit-login-timeout"));
        let mut sink = WarningSink::default();
        attach_fit(&mut session, &mut sink, |_| Ok(Arc::new(Jar::default()))).unwrap();
        assert!(sink.0.is_empty());
        let error = attach_fit(&mut session, &mut sink, |_| Err(LiveError::cancelled()))
            .err()
            .unwrap();
        assert_eq!(error.code, "cancelled");
        assert!(sink.0.is_empty());
    }
    #[test]
    fn should_sweep_only_dead_pid_session_dirs_and_keep_live_ones() {
        let parent = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let own = OwnedStage::new(parent.root()).unwrap();
        let mine = std::process::id();
        let dead = parent.root().join("fpt-session-4000000000-1-1");
        let live = parent.root().join(format!("fpt-session-{mine}-1-1"));
        let chrome = parent.root().join("fpt-session-4000000000-2-2");
        let other = parent.root().join("not-fpt-session-4000000000-3");
        for dir in [&dead, &live, &chrome, &other] {
            std::fs::create_dir(dir).unwrap();
        }
        std::fs::write(dead.join("download-0.part"), b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(format!("host-{mine}"), chrome.join("SingletonLock")).unwrap();
        let removed = sweep_dead_sessions(parent.root(), own.root());
        assert_eq!(removed, 1);
        assert!(!dead.exists());
        assert!(live.exists() && other.exists() && own.root().exists());
        #[cfg(unix)]
        assert!(chrome.exists());
    }
}
