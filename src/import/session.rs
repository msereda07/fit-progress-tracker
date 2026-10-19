//! `--session-stdin`: Moodle cookies handed over by the Obsidian plugin.
//!
//! The payload is the first stdin line; later lines belong to the `--events` cancel
//! protocol. The cookie jar lives in memory for one process. Nothing here logs,
//! echoes or stores a cookie value, and error messages never quote the payload.
use super::http::{
    CourseTarget, Limits, LiveError, MoodleSession, OwnedStage, course_target, sweep_dead_sessions,
    verify_course_document,
};
use super::live::{self, PageCrawl};
use super::sink::{Sink, phase_event};
use super::{ActivityKind, Diagnostic, FileReference, ImportReport, Source, moodle};
use crate::storage::{import as store, manifest, workspace};
use reqwest::{Url, cookie::Jar};
use serde_json::{Value as Json, json};
use std::collections::BTreeSet;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use toml_edit::{DocumentMut, Item, Table};

/// Upper bound for the payload line, newline included.
pub const MAX_PAYLOAD_BYTES: u64 = 256 * 1024;
const ORIGIN: &str = "https://moodle.vut.cz";
const DASHBOARD: &str = "https://moodle.vut.cz/my/";
const FRONTPAGE: &str = "https://moodle.vut.cz/local/customfrontpage/index.php";

/// Validated payload envelope. Deliberately not `Debug`, so cookie values cannot be
/// formatted by accident.
pub struct SessionPayload {
    cookies: Json,
}

/// Reads exactly one line (or up to EOF) and leaves the rest of `input` unread.
pub fn read_payload(input: &mut impl BufRead) -> Result<SessionPayload, String> {
    let mut line = Vec::new();
    Read::take(&mut *input, MAX_PAYLOAD_BYTES + 1)
        .read_until(b'\n', &mut line)
        .map_err(|_| "--session-stdin: payload read failed")?;
    if line.is_empty() {
        return Err("--session-stdin: missing payload line".into());
    }
    if line.len() as u64 > MAX_PAYLOAD_BYTES {
        return Err("--session-stdin: payload exceeds 256 KiB".into());
    }
    let value: Json =
        serde_json::from_slice(&line).map_err(|_| "--session-stdin: payload is not JSON")?;
    let Json::Object(mut object) = value else {
        return Err("--session-stdin: payload must be an object".into());
    };
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "v" | "origin" | "cookies"))
    {
        return Err("--session-stdin: unknown payload key".into());
    }
    if object.get("v").and_then(Json::as_u64) != Some(1) {
        return Err("--session-stdin: v must be 1".into());
    }
    if object.get("origin").and_then(Json::as_str) != Some(ORIGIN) {
        return Err(format!("--session-stdin: origin must be {ORIGIN}"));
    }
    match object.remove("cookies") {
        Some(cookies @ Json::Array(_)) => Ok(SessionPayload { cookies }),
        _ => Err("--session-stdin: cookies must be an array".into()),
    }
}

impl SessionPayload {
    /// Builds the jar through the browser path's validator, so the same host, path,
    /// expiry and character rules apply. `urls` are the request roots for path matching.
    pub(crate) fn jar(&self, urls: &[Url]) -> Result<Arc<Jar>, String> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "cookies: clock")?
            .as_secs_f64();
        super::browser::cookie_jar(&self.cookies, urls, now).map_err(|e| match e.code {
            "missing-moodle-cookies" => e.to_string(),
            _ => format!("--session-stdin: {e}"),
        })
    }

    /// FIT website cookies of the same payload, for its login-only course files; empty
    /// when the plugin sent none.
    pub(crate) fn fit_jar(&self) -> Result<Arc<Jar>, String> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "cookies: clock")?
            .as_secs_f64();
        super::browser::fit_cookie_jar(&self.cookies, now).map_err(|e| format!("--session-stdin: {e}"))
    }

    fn session(&self, extra: &[&Url]) -> Result<MoodleSession, String> {
        let mut urls = vec![Url::parse(&format!("{ORIGIN}/")).unwrap()];
        urls.extend(extra.iter().map(|u| (*u).clone()));
        let mut session = MoodleSession::new(self.jar(&urls)?).map_err(|e| e.to_string())?;
        session
            .set_fit_cookies(self.fit_jar()?)
            .map_err(|e| e.to_string())?;
        Ok(session)
    }
}

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "live: runtime-failed".into())
}

fn moodle_file_url(input: &str) -> Result<Url, String> {
    let fail = || "--file must be an https://moodle.vut.cz URL".to_owned();
    let url = Url::parse(input).map_err(|_| fail())?;
    if url.origin().ascii_serialization() != ORIGIN
        || url.fragment().is_some()
        || moodle::clean_url(ORIGIN, input).as_deref() != Some(url.as_str())
    {
        return Err(fail());
    }
    Ok(url)
}

/// `session-check`: dashboard, then optionally a course page and a protected file.
pub fn session_check(
    payload: &SessionPayload,
    course: Option<&str>,
    file: Option<&str>,
    limits: &Limits,
) -> Result<Json, String> {
    let dashboard = Url::parse(DASHBOARD).unwrap();
    let target = course
        .map(course_target)
        .transpose()
        .map_err(|e| e.to_string())?;
    let file = file.map(moodle_file_url).transpose()?;
    let mut extra = vec![&dashboard];
    extra.extend(target.as_ref().map(|t| &t.url));
    extra.extend(file.as_ref());
    let session = payload.session(&extra)?;
    runtime()?.block_on(check_session_with(
        &session,
        &dashboard,
        target.as_ref(),
        file.as_ref(),
        limits,
    ))
}

pub(crate) async fn check_session_with(
    session: &MoodleSession,
    dashboard: &Url,
    target: Option<&CourseTarget>,
    file: Option<&Url>,
    limits: &Limits,
) -> Result<Json, String> {
    session.page(dashboard).await.map_err(|e| e.to_string())?;
    let mut checked = vec!["dashboard"];
    if let Some(target) = target {
        let page = session.page(&target.url).await.map_err(|e| e.to_string())?;
        verify_course_document(&page, target).map_err(|e| e.to_string())?;
        checked.push("course");
    }
    let mut protected = Json::Null;
    if let Some(url) = file {
        let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
        let reference = FileReference {
            source: Source {
                id: "session-check:file".into(),
                url: url.to_string(),
            },
            owner_id: "session-check".into(),
            label: "session-check".into(),
        };
        let outcome = session
            .download(&reference, &mut stage, limits)
            .await
            .map(|f| f.protected_moodle());
        let cleanup = stage.cleanup();
        let outcome = outcome.map_err(|e| e.to_string())?;
        cleanup.map_err(|e| format!("{e}; recover {}", stage.root().display()))?;
        protected = json!(outcome);
        checked.push("file");
    }
    Ok(json!({"authenticated": true, "checked": checked, "protected_file": protected}))
}

/// `moodle-courses`: the enrolled-course front page, read without any prompt.
pub fn list_courses(payload: &SessionPayload) -> Result<Vec<moodle::MoodleTerm>, String> {
    let front = Url::parse(FRONTPAGE).unwrap();
    let session = payload.session(&[&front])?;
    runtime()?.block_on(courses_with(&session, &front))
}

pub(crate) async fn courses_with(
    session: &MoodleSession,
    front: &Url,
) -> Result<Vec<moodle::MoodleTerm>, String> {
    let page = session.page(front).await.map_err(|e| e.to_string())?;
    moodle::read_frontpage(&page.html, &page.source_url).map_err(|e| format!("courses: {e}"))
}

/// `import-moodle --url` over the piped session: no browser, expiry stops the run.
pub fn import_course(
    payload: &SessionPayload,
    url: &str,
    destination: &Path,
    code: Option<&str>,
    limits: &Limits,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let target = course_target(url).map_err(|e| e.to_string())?;
    live::preflight_destination(destination, &target, code)?;
    let mut session = payload.session(&[&target.url])?;
    let runtime = runtime()?;
    let mut stage = OwnedStage::new(&std::env::temp_dir()).map_err(|e| e.to_string())?;
    sweep_dead_sessions(&std::env::temp_dir(), stage.root());
    let result = import_with(
        &runtime,
        &mut session,
        &target,
        destination,
        code,
        limits,
        &mut stage,
        sink,
    );
    sink.event(phase_event("cleanup"));
    match stage.cleanup() {
        Ok(()) => result,
        Err(e) => Err(format!(
            "{}; {e}; recover {}",
            result
                .err()
                .unwrap_or_else(|| "live import completed".into()),
            stage.root().display()
        )),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn import_with(
    runtime: &tokio::runtime::Runtime,
    session: &mut MoodleSession,
    target: &CourseTarget,
    destination: &Path,
    code: Option<&str>,
    limits: &Limits,
    stage: &mut OwnedStage,
    sink: &mut dyn Sink,
) -> Result<ImportReport, String> {
    let collection = runtime
        .block_on(live::collect_with(
            session,
            target,
            code,
            limits,
            stage,
            sink,
            |_| Ok(None),
        ))
        .map_err(|e| e.to_string())?;
    if collection.access_expired {
        sink.warning(
            "auth_expired",
            "Moodle session expired during the import; reconnect, then import again",
        );
    }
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
    live::finish_collection(&collection, destination, sink)
}

pub struct CourseCheck {
    pub result: Json,
    pub diagnostics: Vec<Diagnostic>,
}

/// `check-moodle`: crawls course pages (no file downloads) and compares them with the
/// local manifest in `destination`. Writes nothing.
pub fn check_course(
    payload: &SessionPayload,
    url: &str,
    destination: Option<&Path>,
    code: Option<&str>,
    limits: &Limits,
    sink: &mut dyn Sink,
) -> Result<CourseCheck, String> {
    let target = course_target(url).map_err(|e| e.to_string())?;
    let local = match destination {
        Some(destination) => {
            live::preflight_destination(destination, &target, code)?;
            local_manifest(destination, &target)?
        }
        None => None,
    };
    let code = code.map(str::to_owned).or_else(|| {
        local
            .as_ref()
            .and_then(|(_, doc)| doc.get("code").and_then(Item::as_str).map(str::to_owned))
    });
    let mut session = payload.session(&[&target.url])?;
    let crawl = runtime()?
        .block_on(live::crawl_pages(
            &mut session,
            &target,
            code.as_deref(),
            limits,
            sink,
            &mut |_| Ok(None),
        ))
        .map_err(|e| e.to_string())?;
    compare(&target, &crawl, local.as_ref())
}

/// The manifest in `destination` that belongs to `target`, if it was imported there.
pub(crate) fn local_manifest(
    destination: &Path,
    target: &CourseTarget,
) -> Result<Option<(PathBuf, DocumentMut)>, String> {
    if !destination.is_dir() {
        return Ok(None);
    }
    let expected = format!(
        "moodle:{}:course:{}",
        target.url.origin().ascii_serialization(),
        target.course_id
    );
    for entry in std::fs::read_dir(destination).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        if path.extension().is_none_or(|e| e != "toml") || workspace::code(stem).is_err() {
            continue;
        }
        let (doc, _) = manifest::load(&path)?;
        if doc
            .get("moodle")
            .and_then(|m| m.get("source_id"))
            .and_then(Item::as_str)
            == Some(expected.as_str())
        {
            return Ok(Some((path, doc)));
        }
    }
    Ok(None)
}

fn tables<'a>(doc: &'a DocumentMut, key: &str) -> impl Iterator<Item = &'a Table> {
    doc.get(key)
        .and_then(Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
}

fn by_source<'a>(doc: &'a DocumentMut, key: &str, source_id: &str) -> Option<&'a Table> {
    tables(doc, key).find(|t| store::get(t, "source_id") == Some(source_id))
}

/// Mirrors publication: sections and Page/Assignment activities become entries keyed by
/// `source_id`; files become artifacts keyed by owner plus URL (aliases included).
pub(crate) fn compare(
    target: &CourseTarget,
    crawl: &PageCrawl,
    local: Option<&(PathBuf, DocumentMut)>,
) -> Result<CourseCheck, String> {
    if crawl.access_expired {
        return Err(LiveError::new("session", "expired").to_string());
    }
    let empty = DocumentMut::new();
    let doc = local.map_or(&empty, |(_, doc)| doc);
    let course = &crawl.course;
    let mut new_sections = vec![];
    let mut new_items = vec![];
    let mut new_files = vec![];
    let mut retitled = vec![];
    let mut sections = BTreeSet::new();
    let mut items = BTreeSet::new();
    // Course and activity pages are generated artifacts owned by themselves.
    let mut artifacts: BTreeSet<(String, String)> = std::iter::once(&course.source)
        .chain(course.sections.iter().map(|s| &s.source))
        .chain(
            course
                .sections
                .iter()
                .flat_map(|s| &s.activities)
                .map(|a| &a.source),
        )
        .map(|s| (s.id.clone(), moodle::url_key(&s.url)))
        .collect();
    // Section hub notes: same owner format as `saved::publish_course_with_sink`.
    for s in &course.sections {
        let owner = format!(
            "{}:cm:hub-{}",
            course.source.id,
            s.source.id.rsplit(':').next().unwrap_or_default()
        );
        artifacts.insert((owner, moodle::url_key(&s.source.url)));
    }
    let mut renamed = |table: &Table, source_id: &str, title: &str| {
        if let Some(old) = store::get(table, "source_title").filter(|old| *old != title) {
            retitled.push(json!({
                "source_id": source_id, "id": store::get(table, "id"), "old": old, "new": title,
            }));
        }
    };
    let mut file = |owner: &str, f: &FileReference, new_files: &mut Vec<Json>| {
        if artifacts.insert((owner.to_owned(), moodle::url_key(&f.source.url)))
            && store::artifact_for_url(doc, owner, &f.source.url).is_none()
        {
            new_files.push(json!({
                "source_id": f.source.id, "owner_source_id": owner,
                "title": f.label, "url": f.source.url,
            }));
        }
    };
    for s in &course.sections {
        sections.insert(s.source.id.as_str());
        match by_source(doc, "sections", &s.source.id) {
            Some(t) => renamed(t, &s.source.id, &s.title),
            None => new_sections.push(json!({"source_id": s.source.id, "title": s.title})),
        }
        for a in &s.activities {
            if matches!(a.kind, ActivityKind::Page | ActivityKind::Assignment) {
                items.insert(a.source.id.as_str());
                match by_source(doc, "items", &a.source.id) {
                    Some(t) => renamed(t, &a.source.id, &a.title),
                    None => new_items.push(json!({"source_id": a.source.id, "title": a.title})),
                }
            }
            for f in &a.files {
                file(&a.source.id, f, &mut new_files);
            }
        }
        for f in course.direct_files.get(&s.source.id).into_iter().flatten() {
            file(&course.source.id, f, &mut new_files);
        }
    }
    let complete = !crawl.truncated;
    let mut removed = json!({"sections": [], "items": [], "files": []});
    if local.is_some() && complete {
        let prefix = format!("{}:", course.source.id);
        let ours = |t: &&Table| store::get(t, "source_id").is_some_and(|s| s.starts_with(&prefix));
        let entry = |t: &Table| {
            json!({"id": store::get(t, "id"), "source_id": store::get(t, "source_id"),
                   "title": store::get(t, "title")})
        };
        removed["sections"] = tables(doc, "sections")
            .filter(ours)
            .filter(|t| !sections.contains(store::get(t, "source_id").unwrap()))
            .map(entry)
            .collect();
        removed["items"] = tables(doc, "items")
            .filter(ours)
            .filter(|t| {
                let source = store::get(t, "source_id").unwrap();
                !source.contains(":file:") && !items.contains(source)
            })
            .map(entry)
            .collect();
        removed["files"] = tables(doc, "artifacts")
            .filter(|t| {
                let Some(owner) = store::get(t, "owner_source_id") else {
                    return false;
                };
                if owner != course.source.id && !owner.starts_with(&prefix) {
                    return false;
                }
                let aliases = t.get("source_urls").and_then(Item::as_array);
                !store::get(t, "source_url")
                    .into_iter()
                    .chain(aliases.into_iter().flatten().filter_map(|u| u.as_str()))
                    .any(|u| artifacts.contains(&(owner.to_owned(), moodle::url_key(u))))
            })
            .map(|t| {
                json!({"id": store::get(t, "id"), "owner_source_id": store::get(t, "owner_source_id"),
                       "source_url": store::get(t, "source_url"), "path": store::get(t, "path")})
            })
            .collect();
    }
    let changed = local.is_none()
        || !(new_sections.is_empty()
            && new_items.is_empty()
            && new_files.is_empty()
            && retitled.is_empty());
    let manifest = local
        .map(|(path, _)| {
            std::path::absolute(path)
                .map(|p| p.display().to_string())
                .map_err(|e| e.to_string())
        })
        .transpose()?;
    Ok(CourseCheck {
        result: json!({
            "course": {"url": target.url.as_str(), "course_id": target.course_id,
                       "title": course.title, "code": course.code},
            "manifest": manifest,
            "status": match (local.is_some(), changed) {
                (false, _) => "not_local",
                (true, true) => "changed",
                (true, false) => "unchanged",
            },
            "changed": changed,
            "complete": complete,
            "pages": crawl.pages,
            "new": {"sections": new_sections, "items": new_items, "files": new_files},
            "retitled": retitled,
            "removed": removed,
        }),
        diagnostics: course.diagnostics.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{Server, reply, runtime as test_runtime, session};
    use super::super::sink::RecordingSink;
    use super::super::{Course, MaterialResult, live::LiveCollection};
    use super::*;
    use reqwest::cookie::CookieStore;
    use std::io::{BufReader, Cursor};

    const SECRET: &str = "s3cr3t-cookie-value";

    fn cookie(domain: &str, name: &str) -> Json {
        json!({"name": name, "value": SECRET, "domain": domain, "path": "/", "secure": true,
               "httpOnly": true, "session": true, "expires": -1, "sameSite": "Lax"})
    }

    fn line(cookies: Json) -> String {
        format!(
            "{}\n",
            json!({"v": 1, "origin": ORIGIN, "cookies": cookies})
        )
    }

    #[test]
    fn should_read_only_the_first_line_and_leave_cancel_lines_unread() {
        let input = format!(
            "{}cancel\n",
            line(json!([cookie("moodle.vut.cz", "MoodleSession")]))
        );
        let mut reader = BufReader::new(Cursor::new(input.into_bytes()));
        let payload = read_payload(&mut reader).unwrap();
        let mut rest = String::new();
        reader.read_line(&mut rest).unwrap();
        assert_eq!(rest, "cancel\n");
        let root = Url::parse("https://moodle.vut.cz/").unwrap();
        let jar = payload.jar(&[root.clone()]).unwrap();
        let header = jar
            .cookies(&Url::parse("https://moodle.vut.cz/my/").unwrap())
            .unwrap();
        assert_eq!(header.to_str().unwrap(), format!("MoodleSession={SECRET}"));
        assert!(
            jar.cookies(&Url::parse("https://id.vut.cz/").unwrap())
                .is_none()
        );
    }

    #[test]
    fn should_drop_foreign_hosts_and_report_missing_moodle_cookies() {
        let cookies = json!([
            cookie("id.vut.cz", "SSO"),
            cookie(".google.com", "NID"),
            cookie("evil.moodle.vut.cz.example", "X")
        ]);
        let payload = read_payload(&mut line(cookies).as_bytes()).unwrap();
        let root = Url::parse("https://moodle.vut.cz/").unwrap();
        assert_eq!(
            payload.jar(&[root.clone()]).err().unwrap(),
            "cookies: missing-moodle-cookies"
        );
        let mixed = json!([
            cookie(".moodle.vut.cz", "MoodleSession"),
            cookie("id.vut.cz", "SSO")
        ]);
        let jar = read_payload(&mut line(mixed).as_bytes())
            .unwrap()
            .jar(&[root.clone()])
            .unwrap();
        let header = jar.cookies(&root).unwrap();
        assert!(!header.to_str().unwrap().contains("SSO"));
    }

    #[test]
    fn should_keep_fit_website_cookies_apart_from_moodle_ones() {
        let cookies = json!([
            cookie("moodle.vut.cz", "MoodleSession"),
            cookie("www.fit.vut.cz", "fitsess"),
            cookie(".fit.vut.cz", "fitall"),
            cookie("id.vut.cz", "SSO")
        ]);
        let payload = read_payload(&mut line(cookies).as_bytes()).unwrap();
        let file = Url::parse("https://www.fit.vut.cz/study/course/IFJ/private/l1.pdf").unwrap();
        let moodle = Url::parse("https://moodle.vut.cz/").unwrap();
        let fit = payload.fit_jar().unwrap();
        let header = fit.cookies(&file).unwrap();
        let header = header.to_str().unwrap();
        assert!(header.contains("fitsess=") && header.contains("fitall="), "{header}");
        assert!(!header.contains("MoodleSession") && !header.contains("SSO"));
        assert!(fit.cookies(&moodle).is_none());
        let jar = payload.jar(&[moodle.clone()]).unwrap();
        assert!(!jar.cookies(&moodle).unwrap().to_str().unwrap().contains("fit"));
        let only_moodle = json!([cookie("moodle.vut.cz", "MoodleSession")]);
        let payload = read_payload(&mut line(only_moodle).as_bytes()).unwrap();
        assert!(payload.fit_jar().unwrap().cookies(&file).is_none());
    }

    #[test]
    fn should_reject_malformed_payloads_without_echoing_values() {
        let good = json!([cookie("moodle.vut.cz", "MoodleSession")]);
        let mut bad_cookie = cookie("moodle.vut.cz", "MoodleSession");
        bad_cookie.as_object_mut().unwrap().remove("session");
        for input in [
            String::new(),
            format!("{SECRET}\n"),
            format!("{}\n", json!({"v": 2, "origin": ORIGIN, "cookies": good})),
            format!(
                "{}\n",
                json!({"v": 1, "origin": "https://evil.example", "cookies": good})
            ),
            format!(
                "{}\n",
                json!({"v": 1, "origin": ORIGIN, "cookies": good, "password": SECRET})
            ),
            format!(
                "{}\n",
                json!({"v": 1, "origin": ORIGIN, "cookies": {"a": SECRET}})
            ),
            format!("{}\n", "x".repeat(MAX_PAYLOAD_BYTES as usize + 1)),
        ] {
            let error = read_payload(&mut input.as_bytes()).err().unwrap();
            assert!(error.starts_with("--session-stdin: "), "{error}");
            assert!(!error.contains(SECRET), "{error}");
        }
        let error = read_payload(&mut line(json!([bad_cookie])).as_bytes())
            .unwrap()
            .jar(&[Url::parse("https://moodle.vut.cz/").unwrap()])
            .err()
            .unwrap();
        assert_eq!(error, "--session-stdin: cookies: invalid-cookie");
    }

    #[test]
    fn should_list_enrolled_courses_from_frontpage_fixture() {
        let server = Server::with_factory(|addr| {
            let html = include_str!("../../tests/fixtures/moodle/frontpage.html")
                .replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![reply(
                200,
                "Content-Type: text/html\r\n",
                html.as_bytes(),
                true,
            )]
        });
        let terms = test_runtime()
            .block_on(courses_with(
                &session(&server, None),
                &server.url("/local/customfrontpage/index.php"),
            ))
            .unwrap();
        assert!(!terms.is_empty());
        assert!(
            terms
                .iter()
                .flat_map(|t| &t.courses)
                .all(|c| { moodle::endpoint_id(&c.url, "/course/view.php").is_some() })
        );
    }

    #[test]
    fn should_prove_dashboard_and_course_then_classify_sso_redirect_as_expired() {
        let server = Server::with_factory(|addr| {
            let course = include_str!("../../tests/fixtures/moodle/ial-course.html")
                .replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![
                reply(
                    200,
                    "Content-Type: text/html\r\n",
                    b"<html><body id='page-my-index'>ok</body></html>",
                    true,
                ),
                reply(200, "Content-Type: text/html\r\n", course.as_bytes(), true),
                reply(
                    303,
                    "Location: https://id.vut.cz/auth/common/oauth2/authorize\r\n",
                    b"",
                    true,
                ),
            ]
        });
        let s = session(&server, None);
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let limits = Limits::new(0, 1).unwrap();
        let result = test_runtime()
            .block_on(check_session_with(
                &s,
                &server.url("/my/"),
                Some(&target),
                None,
                &limits,
            ))
            .unwrap();
        assert_eq!(result["checked"], json!(["dashboard", "course"]));
        assert_eq!(result["protected_file"], Json::Null);
        let expired = test_runtime()
            .block_on(check_session_with(
                &s,
                &server.url("/my/"),
                None,
                None,
                &limits,
            ))
            .err()
            .unwrap();
        assert_eq!(expired, "session: expired");
    }

    #[test]
    fn should_compare_crawl_with_local_manifest_without_downloading_files() {
        let server = Server::with_factory(|addr| {
            let html = include_str!("../../tests/fixtures/moodle/ial-course.html")
                .replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![
                reply(200, "Content-Type: text/html\r\n", html.as_bytes(), true),
                reply(200, "Content-Type: text/html\r\n", html.as_bytes(), true),
            ]
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let limits = Limits::new(0, 1).unwrap();
        let crawl = |sink: &mut RecordingSink| {
            test_runtime()
                .block_on(live::crawl_pages(
                    &mut session(&server, None),
                    &target,
                    None,
                    &limits,
                    sink,
                    &mut |_| Ok(None),
                ))
                .unwrap()
        };
        let mut sink = RecordingSink::default();
        let first = crawl(&mut sink);
        assert!(!sink.events.iter().any(|e| e["phase"] == "files"));
        assert!(!first.references.is_empty());
        let fresh = compare(&target, &first, None).unwrap().result;
        assert_eq!(fresh["status"], "not_local");
        assert!(!fresh["new"]["sections"].as_array().unwrap().is_empty());

        // Publish with every file failed: artifacts are recorded, nothing downloaded.
        let dir = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let destination = dir.root().join("IAL");
        let collection = LiveCollection {
            course: first.course.clone(),
            materials: first
                .references
                .iter()
                .map(|r| MaterialResult {
                    reference: r.clone(),
                    staged: Err(LiveError::new("session", "denied")),
                })
                .collect(),
            protected_files: 0,
            truncated: false,
            access_expired: false,
        };
        let partial =
            live::finish_collection(&collection, &destination, &mut RecordingSink::default());
        assert!(
            partial
                .err()
                .unwrap()
                .contains("partial live import retained")
        );
        let (path, mut doc) = local_manifest(&destination, &target).unwrap().unwrap();
        let before = std::fs::read(&path).unwrap();

        let second = crawl(&mut RecordingSink::default());
        let same = compare(&target, &second, Some(&(path.clone(), doc.clone())))
            .unwrap()
            .result;
        assert_eq!(same["status"], "unchanged", "{same}");
        assert_eq!(
            same["removed"],
            json!({"sections": [], "items": [], "files": []})
        );

        // Local drift: a renamed section upstream, a missing item, a stale artifact.
        let sections = doc["sections"].as_array_of_tables_mut().unwrap();
        let section = sections
            .iter_mut()
            .find(|t| t.get("source_id").is_some())
            .unwrap();
        section["source_title"] = toml_edit::value("Old title");
        let items = doc["items"].as_array_of_tables_mut().unwrap();
        let index = items
            .iter()
            .position(|t| {
                store::get(t, "source_id")
                    .is_some_and(|s| s.contains(":cm:") && !s.contains(":file:"))
            })
            .unwrap();
        let gone = store::get(items.get(index).unwrap(), "source_id")
            .unwrap()
            .to_owned();
        items.remove(index);
        let mut stale = Table::new();
        stale["id"] = toml_edit::value("stale");
        stale["owner_source_id"] = toml_edit::value(first.course.source.id.clone());
        stale["source_url"] = toml_edit::value(server.url("/pluginfile.php/1/gone.pdf").as_str());
        doc["artifacts"]
            .as_array_of_tables_mut()
            .unwrap()
            .push(stale);
        let drift = compare(&target, &second, Some(&(path.clone(), doc)))
            .unwrap()
            .result;
        assert_eq!(drift["status"], "changed");
        assert_eq!(drift["retitled"][0]["old"], "Old title");
        assert_eq!(drift["new"]["items"][0]["source_id"], gone.as_str());
        assert_eq!(drift["removed"]["files"][0]["id"], "stale");
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    fn failed_collection(course: &Course, references: &[FileReference]) -> LiveCollection {
        LiveCollection {
            course: course.clone(),
            materials: references
                .iter()
                .map(|r| MaterialResult {
                    reference: r.clone(),
                    staged: Err(LiveError::new("session", "denied")),
                })
                .collect(),
            protected_files: 0,
            truncated: false,
            access_expired: false,
        }
    }

    /// Removed-only drift must not set `changed`: an import keeps local entries whose
    /// source vanished, so a flag would stay set after every re-import.
    #[test]
    fn should_keep_removed_only_drift_out_of_changed_because_import_keeps_local_entries() {
        let server = Server::with_factory(|addr| {
            let html = include_str!("../../tests/fixtures/moodle/ial-course.html")
                .replace("https://moodle.vut.cz", &format!("http://{addr}"));
            vec![reply(
                200,
                "Content-Type: text/html\r\n",
                html.as_bytes(),
                true,
            )]
        });
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let full = test_runtime()
            .block_on(live::crawl_pages(
                &mut session(&server, None),
                &target,
                None,
                &Limits::new(0, 1).unwrap(),
                &mut RecordingSink::default(),
                &mut |_| Ok(None),
            ))
            .unwrap();
        let dir = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let destination = dir.root().join("IAL");
        let _ = live::finish_collection(
            &failed_collection(&full.course, &full.references),
            &destination,
            &mut RecordingSink::default(),
        );

        // Upstream drops one Page/Assignment activity (and the files it owns).
        let mut course = full.course.clone();
        let (s, a) = course
            .sections
            .iter()
            .enumerate()
            .find_map(|(s, section)| {
                section
                    .activities
                    .iter()
                    .position(|a| matches!(a.kind, ActivityKind::Page | ActivityKind::Assignment))
                    .map(|a| (s, a))
            })
            .unwrap();
        let gone = course.sections[s].activities.remove(a).source.id;
        let references: Vec<_> = full
            .references
            .iter()
            .filter(|r| r.owner_id != gone)
            .cloned()
            .collect();
        let reduced = PageCrawl {
            course,
            references,
            pages: 1,
            truncated: false,
            access_expired: false,
        };

        let removed_only = |label: &str| {
            let local = local_manifest(&destination, &target).unwrap().unwrap();
            let result = compare(&target, &reduced, Some(&local)).unwrap().result;
            let removed: Vec<_> = result["removed"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|i| i["source_id"].as_str().unwrap().to_owned())
                .collect();
            assert_eq!(removed, [gone.clone()], "{label}: {result}");
            assert_eq!(result["changed"], false, "{label}: {result}");
            assert_eq!(result["status"], "unchanged", "{label}: {result}");
        };
        removed_only("before re-import");
        // Re-importing the reduced course does not drop the local entry ...
        let _ = live::finish_collection(
            &failed_collection(&reduced.course, &reduced.references),
            &destination,
            &mut RecordingSink::default(),
        );
        // ... so a removed-only `changed` would never clear.
        removed_only("after re-import");
    }
}
