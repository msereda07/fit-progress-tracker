use super::*;
use super::{
    browser::BrowserSession,
    http::{CourseTarget, Limits, LiveError, MoodleSession, OwnedStage, verify_course_document},
    moodle,
};
use crate::storage::{discovery, import as store, manifest, workspace};
use reqwest::{Url, cookie::Jar};
use scraper::Html;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;
use std::sync::Arc;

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
pub async fn collect_course(
    session: &mut MoodleSession,
    browser: &mut BrowserSession,
    target: &CourseTarget,
    code: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
) -> Result<LiveCollection, LiveError> {
    collect_with(session, target, code, limits, stage, |urls| {
        browser.cookies_for(urls).map(Some)
    })
    .await
}
pub(crate) async fn collect_with(
    session: &mut MoodleSession,
    target: &CourseTarget,
    code: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
    mut refresh: impl FnMut(&[Url]) -> Result<Option<Arc<Jar>>, LiveError>,
) -> Result<LiveCollection, LiveError> {
    if let Some(jar) = refresh(&[target.url.clone()])? {
        session.replace_cookies(jar)?;
    }
    let root = session.page(&target.url).await?;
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
    while let Some((url, depth)) = queue.pop_front() {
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
        let page = match session.page(&parsed).await {
            Ok(p) => p,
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
    let mut materials = vec![];
    let mut seen = BTreeSet::new();
    let mut protected_files = 0;
    for reference in references {
        if !seen.insert(reference.source.id.clone()) {
            continue;
        }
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
                        materials.push(MaterialResult {
                            reference,
                            staged: Err(e),
                        });
                        continue;
                    }
                }
            }
            session.download(&reference, stage, limits).await
        };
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
fn safe_display(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}
pub(crate) fn finish_collection(
    collection: &LiveCollection,
    destination: &Path,
) -> Result<ImportReport, String> {
    let report = super::saved::publish_course(
        &collection.course,
        destination,
        MaterialInput::Live(&collection.materials),
    )?;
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
    println!(
        "live: protected_published={} failures={} truncated={} expired={}",
        published.len(),
        failures,
        collection.truncated,
        collection.access_expired
    );
    for d in &report.diagnostics {
        eprintln!(
            "{} [{}]: {}",
            safe_display(&d.source_id),
            d.code,
            safe_display(&d.message)
        );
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
) -> Result<ImportReport, String> {
    let target = super::http::course_target(url).map_err(|e| e.to_string())?;
    preflight_destination(destination, &target, code)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "live: runtime-failed")?;
    let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
    let mut browser = match BrowserSession::login(&super::browser::BrowserOptions {
        executable: browser_path.map(Path::to_owned),
        start_url: target.url.clone(),
    }) {
        Ok(b) => b,
        Err(e) => {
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
        let collection = runtime
            .block_on(collect_course(
                &mut session,
                &mut browser,
                &target,
                code,
                limits,
                &mut stage,
            ))
            .map_err(|e| e.to_string())?;
        finish_collection(&collection, destination)
    })();
    cleanup_result(result, &mut browser, &mut stage)
}
pub(crate) fn cleanup_result(
    result: Result<ImportReport, String>,
    browser: &mut BrowserSession,
    stage: &mut OwnedStage,
) -> Result<ImportReport, String> {
    let stage_cleanup = stage.cleanup();
    let browser_cleanup = browser.cleanup();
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
    let mut browser = match BrowserSession::login(&super::browser::BrowserOptions {
        executable: browser_path.map(Path::to_owned),
        start_url: front.clone(),
    }) {
        Ok(b) => b,
        Err(e) => {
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
        let collection = runtime
            .block_on(collect_course(
                &mut session,
                &mut browser,
                &target,
                code.as_deref(),
                limits,
                &mut stage,
            ))
            .map_err(|e| e.to_string())?;
        finish_collection(&collection, &destination)
    })();
    cleanup_result(result, &mut browser, &mut stage)
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{Server, reply, runtime, session};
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
                |_| Ok(None),
            ))
            .unwrap();
        assert!(c.access_expired);
        assert!(c.materials.iter().all(|m| m.staged.is_err()));
    }
}
