use super::*;
use crate::storage::workspace;
use reqwest::Url;
use scraper::{ElementRef, Html, Selector};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::Path;

pub(crate) fn selector(css: &str) -> Selector {
    Selector::parse(css).expect("internal CSS selector")
}
pub(crate) fn text(el: ElementRef<'_>) -> String {
    el.text().collect::<Vec<_>>().join("").trim().to_owned()
}
fn marker(doc: &Html, prefix: &str) -> Option<String> {
    doc.select(&selector("body"))
        .next()?
        .value()
        .classes()
        .find_map(|c| {
            let n = c.strip_prefix(prefix)?;
            (!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).then(|| n.to_owned())
        })
}
fn invalid(doc: &Html) -> bool {
    doc.select(&selector(
        ".loginform, form[action*='/login/'], .errorbox, #page-error",
    ))
    .next()
    .is_some()
}
pub(crate) fn resource_download_url(html: &str, source_url: &Url) -> Result<Url, String> {
    let doc = Html::parse_document(html);
    if invalid(&doc) {
        return Err("login-or-error-page".into());
    }
    let module =
        endpoint_id(source_url.as_str(), "/mod/resource/view.php").ok_or("unexpected-html")?;
    if marker(&doc, "cmid-").as_deref() != Some(&module)
        || doc
            .select(&selector("body"))
            .next()
            .and_then(|body| body.attr("id"))
            != Some("page-mod-resource-view")
    {
        return Err("unexpected-html".into());
    }
    let links: BTreeSet<_> = doc
        .select(&selector("#region-main .resourceworkaround a[href]"))
        .filter_map(|link| clean_url(source_url.as_str(), link.attr("href")?))
        .collect();
    if links.len() != 1 {
        return Err("unexpected-html".into());
    }
    let url =
        Url::parse(links.iter().next().ok_or("unexpected-html")?).map_err(|_| "unexpected-html")?;
    if url.origin() != source_url.origin()
        || url.path() != "/pluginfile.php" && !url.path().starts_with("/pluginfile.php/")
    {
        return Err("unexpected-html".into());
    }
    Ok(url)
}
pub(crate) fn clean_url(base: &str, href: &str) -> Option<String> {
    if href.chars().any(char::is_control) {
        return None;
    }
    let mut url = Url::parse(base).ok()?.join(href).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let pairs: Vec<_> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if pairs.iter().any(|(k, _)| {
        matches!(
            k.to_ascii_lowercase().as_str(),
            "sesskey"
                | "token"
                | "wstoken"
                | "access_token"
                | "client_secret"
                | "client_token"
                | "password"
                | "signature"
                | "sig"
        )
    }) {
        return None;
    }
    url.set_fragment(url.fragment().map(str::to_owned).as_deref());
    Some(url.into())
}
pub(crate) fn url_key(url: &str) -> String {
    let Ok(mut url) = Url::parse(url) else {
        return url.to_owned();
    };
    url.set_fragment(None);
    if url.path() == "/course/view.php"
        || url.path() == "/course/section.php"
        || (url.path().starts_with("/mod/") && url.path().ends_with("/view.php"))
    {
        if let Some(id) = url
            .query_pairs()
            .find(|(k, v)| k == "id" && !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
            .map(|(_, v)| v.into_owned())
        {
            url.set_query(None);
            url.query_pairs_mut().append_pair("id", &id);
            return url.into();
        }
    }
    let pairs: Vec<_> = url
        .query_pairs()
        .filter(|(k, _)| {
            !(url.path().contains("pluginfile.php")
                && matches!(k.as_ref(), "forcedownload" | "time"))
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    url.set_query(None);
    if !pairs.is_empty() {
        url.query_pairs_mut().extend_pairs(pairs);
    }
    url.into()
}
fn read_html(path: &Path) -> Result<Html, String> {
    workspace::safe_path(path)?;
    let file = fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(10 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err("saved HTML exceeds 10 MiB".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "saved HTML must be UTF-8")?;
    Ok(Html::parse_document(text))
}
/// Moodle 4.5 subsections nest a delegated section inside a `modtype_subsection`
/// activity. A section owns only the activities directly under it; the wrapper is
/// not study material, and its nested section is read as a section of its own.
fn direct_activity(activity: ElementRef<'_>, section: ElementRef<'_>) -> bool {
    !activity
        .value()
        .classes()
        .any(|c| c == "modtype_subsection")
        && activity
            .ancestors()
            .filter_map(ElementRef::wrap)
            .find(|e| e.value().attr("data-for") == Some("section"))
            .is_some_and(|e| e.id() == section.id())
}
fn numeric(el: ElementRef<'_>, attr: &str) -> Result<String, String> {
    let n = el.value().attr(attr).ok_or("missing Moodle source ID")?;
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid Moodle source ID".into());
    }
    Ok(n.to_owned())
}
fn files_from(owner: &Source, base: &str, html: &str) -> Vec<FileReference> {
    let fragment = Html::parse_fragment(html);
    let mut seen = BTreeSet::new();
    fragment
        .select(&selector(
            "a[href], img[src], video[src], audio[src], source[src], object[data]",
        ))
        .filter_map(|a| {
            let href = a
                .value()
                .attr("href")
                .or_else(|| a.value().attr("src"))
                .or_else(|| a.value().attr("data"))?;
            let url = clean_url(base, href)?;
            let parsed = Url::parse(&url).ok()?;
            let path = parsed.path();
            let extension = path
                .rsplit('/')
                .next()?
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase());
            if path.contains("/theme/image.php") {
                return None;
            }
            if !path.contains("pluginfile.php")
                && !path.starts_with("/mod/resource/view.php")
                && a.value().attr("download").is_none()
                && !matches!(a.value().name(), "video" | "audio" | "source" | "object")
                && !extension.is_some_and(|ext| {
                    matches!(
                        ext.as_str(),
                        "pdf"
                            | "webm"
                            | "ogg"
                            | "wav"
                            | "mpg"
                            | "mkv"
                            | "ppt"
                            | "pptx"
                            | "zip"
                            | "tar"
                            | "gz"
                            | "txt"
                            | "c"
                            | "h"
                            | "png"
                            | "jpg"
                            | "jpeg"
                            | "svg"
                            | "mp4"
                            | "mp3"
                            | "doc"
                            | "docx"
                            | "xls"
                            | "xlsx"
                    )
                })
            {
                return None;
            }
            let key = url_key(&url);
            if !seen.insert(key.clone()) {
                return None;
            }
            Some(FileReference {
                source: Source {
                    id: format!("{}:file:{key}", owner.id),
                    url,
                },
                owner_id: owner.id.clone(),
                label: text(a),
            })
        })
        .collect()
}
fn files(activity: &Activity, html: &str) -> Vec<FileReference> {
    files_from(&activity.source, &activity.source.url, html)
}
pub(crate) fn endpoint_id(input: &str, path: &str) -> Option<String> {
    let url = Url::parse(input).ok()?;
    if clean_url(input, input).as_deref() != Some(input)
        || url.path() != path
        || url.fragment().is_some()
    {
        return None;
    }
    let ids: Vec<_> = url
        .query_pairs()
        .filter(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())
        .collect();
    if ids.len() != 1 || ids[0].is_empty() || !ids[0].bytes().all(|b| b.is_ascii_digit()) {
        None
    } else {
        Some(ids[0].clone())
    }
}
pub fn reconcile_direct_files(course: &mut Course) {
    let mut seen = BTreeSet::new();
    let mut direct = BTreeMap::new();
    let mut owners: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for a in course.sections.iter().flat_map(|s| &s.activities) {
        for f in &a.files {
            owners
                .entry(url_key(&f.source.url))
                .or_default()
                .insert(a.source.id.clone());
        }
    }
    course
        .diagnostics
        .retain(|d| d.code != "ambiguous-summary-owner");
    for s in &course.sections {
        let mut list = vec![];
        for f in files_from(&course.source, &s.source.url, &s.summary_html) {
            let key = url_key(&f.source.url);
            if !seen.insert(key.clone()) {
                continue;
            }
            if let Some(owners) = owners.get(&key) {
                if owners.len() > 1 {
                    course
                        .diagnostics
                        .push(diagnostic(&f.source.id, "ambiguous-summary-owner"));
                }
                continue;
            }
            list.push(f);
        }
        if !list.is_empty() {
            direct.insert(s.source.id.clone(), list);
        }
    }
    course.direct_files = direct;
}
fn diagnostic(source: &str, code: &'static str) -> Diagnostic {
    Diagnostic {
        source_id: source.into(),
        code,
        message: code.replace('-', " "),
    }
}
fn type_matches(kind: &ActivityKind, path: &str) -> bool {
    match kind {
        ActivityKind::Folder => path == "/mod/folder/view.php",
        ActivityKind::Assignment => matches!(path, "/mod/folder/view.php" | "/mod/assign/view.php"),
        ActivityKind::Page => path == "/mod/page/view.php",
        ActivityKind::Resource => path == "/mod/resource/view.php",
        _ => false,
    }
}
fn scan(dir: &Path, paths: &mut Vec<PathBuf>, entries: &mut usize) -> Result<(), String> {
    let mut children: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    children.sort_by_key(|e| e.file_name());
    for entry in children {
        *entries += 1;
        if *entries > 10000 {
            return Err("saved collection exceeds 10000 entries".into());
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.is_dir() {
            scan(&path, paths, entries)?;
        } else if meta.is_file()
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
        {
            paths.push(path);
            if paths.len() > 100 {
                return Err("saved collection exceeds 100 HTML captures".into());
            }
        }
    }
    Ok(())
}

pub fn read_saved_course(html: &Path, code_override: Option<&str>) -> Result<Course, String> {
    workspace::safe_path(html)?;
    let html = fs::canonicalize(html).map_err(|e| e.to_string())?;
    let doc = read_html(&html)?;
    if invalid(&doc) {
        return Err("saved page is a Moodle login/error page".into());
    }
    let id = marker(&doc, "course-").ok_or("missing Moodle course context")?;
    let base = doc
        .select(&selector("a[href]"))
        .filter_map(|a| clean_url("https://moodle.vut.cz/", a.value().attr("href")?))
        .find(|u| {
            Url::parse(u).is_ok_and(|u| {
                u.path() == "/course/view.php" && u.query_pairs().any(|(k, v)| k == "id" && v == id)
            })
        })
        .ok_or("missing selected course URL")?;
    let mut course = read_course_doc(&doc, &base, code_override)?;
    let input_dir = html.parent().ok_or("missing input directory")?.to_owned();
    course.input_dir = Some(input_dir.clone());
    let activity_ids: BTreeSet<_> = course
        .sections
        .iter()
        .flat_map(|s| &s.activities)
        .map(|a| a.source.id.rsplit(':').next().unwrap().to_owned())
        .collect();
    let mut paths = vec![];
    scan(&input_dir, &mut paths, &mut 0)?;
    let mut captures: BTreeMap<String, Vec<(PathBuf, Html)>> = BTreeMap::new();
    for path in paths {
        if path == html {
            continue;
        }
        let d = match read_html(&path) {
            Ok(d) if !invalid(&d) => d,
            _ => {
                course
                    .diagnostics
                    .push(diagnostic(&course.source.id, "invalid-capture"));
                continue;
            }
        };
        if let Some(cmid) = marker(&d, "cmid-") {
            let code = match marker(&d, "course-") {
                None => Some("missing-course-context"),
                Some(c) if c != id => Some("foreign-course"),
                _ if !activity_ids.contains(&cmid) => Some("unknown-module"),
                _ => None,
            };
            if let Some(code) = code {
                course.diagnostics.push(diagnostic(&course.source.id, code));
                continue;
            }
            captures.entry(cmid).or_default().push((path, d));
        } else if marker(&d, "course-").as_deref() == Some(&id) {
            for s in d.select(&selector(".course-content [data-for='section'][data-id]")) {
                if let Some(section) = course.sections.iter_mut().find(|x| {
                    x.source
                        .id
                        .ends_with(&format!(":section:{}", s.value().attr("data-id").unwrap()))
                }) {
                    section.capture_dir = path.parent().map(Path::to_owned);
                }
            }
        }
    }
    let modules: Vec<_> = course
        .sections
        .iter()
        .flat_map(|s| &s.activities)
        .filter(|a| !matches!(a.kind, ActivityKind::LinkOnly | ActivityKind::Label))
        .map(|a| {
            (
                a.source.id.rsplit(':').next().unwrap().to_owned(),
                a.source.url.clone(),
            )
        })
        .collect();
    for (cmid, url) in modules {
        let Some(mut matching) = captures.remove(&cmid) else {
            continue;
        };
        if matching.len() != 1 {
            course.diagnostics.push(diagnostic(
                &format!("{}:cm:{cmid}", course.source.id),
                "ambiguous-capture",
            ));
            continue;
        }
        let (path, d) = matching.pop().unwrap();
        if let Err(code) = apply_activity_doc(&mut course, &url, &d) {
            let code = match code.as_str() {
                "foreign-course" => "foreign-course",
                "module-id-mismatch" => "module-id-mismatch",
                _ => "invalid-activity-type",
            };
            course.diagnostics.push(diagnostic(&url, code));
            continue;
        }
        for a in course.sections.iter_mut().flat_map(|s| &mut s.activities) {
            if a.source.url == url {
                a.capture = Some(path.clone());
            }
        }
    }
    reconcile_direct_files(&mut course);
    Ok(course)
}
pub fn read_course_html(
    html: &str,
    source_url: &str,
    code: Option<&str>,
) -> Result<Course, String> {
    if html.len() > 10 * 1024 * 1024 {
        return Err("page-limit".into());
    }
    read_course_doc(&Html::parse_document(html), source_url, code)
}
fn read_course_doc(doc: &Html, base: &str, code_override: Option<&str>) -> Result<Course, String> {
    if invalid(doc) {
        return Err("login-or-error-page".into());
    }
    let id = marker(doc, "course-").ok_or("missing-course-context")?;
    if endpoint_id(base, "/course/view.php").as_deref() != Some(&id) {
        return Err("foreign-course".into());
    }
    let title = doc
        .select(&selector(".page-header-headings h1"))
        .next()
        .map(text)
        .ok_or("missing course heading")?;
    if doc
        .select(&selector(".course-content [data-for='section']"))
        .next()
        .is_none()
    {
        return Err("saved page has no course sections".into());
    }
    let found = title
        .rsplit_once('(')
        .and_then(|(_, s)| s.strip_suffix(')'))
        .and_then(|s| s.split_whitespace().next())
        .filter(|s| workspace::code(s).is_ok());
    let code = match (found, code_override) {
        (Some(a), Some(b)) if a != b => return Err("--code conflicts with course title".into()),
        (Some(a), _) => a,
        (None, Some(b)) => b,
        _ => return Err("unrecognized course code; supply --code".into()),
    }
    .to_owned();
    workspace::code(&code)?;
    let origin = Url::parse(&base)
        .map_err(|e| e.to_string())?
        .origin()
        .ascii_serialization();
    let source = Source {
        id: format!("moodle:{origin}:course:{id}"),
        url: format!("{origin}/course/view.php?id={id}"),
    };
    let mut course = Course {
        source,
        code,
        title,
        input_dir: None,
        direct_files: BTreeMap::new(),
        sections: vec![],
        diagnostics: vec![],
    };
    let mut section_ids = BTreeSet::new();
    let mut activity_ids = BTreeSet::new();
    for s in doc.select(&selector(".course-content [data-for='section']")) {
        let sid = numeric(s, "data-id")?;
        if !section_ids.insert(sid.clone()) {
            continue;
        }
        let title = s
            .value()
            .attr("data-sectionname")
            .map(str::to_owned)
            .or_else(|| s.select(&selector(".sectionname")).next().map(text))
            .ok_or("missing section title")?;
        let mut section = Section {
            source: Source {
                id: format!("{}:section:{sid}", course.source.id),
                url: format!("{origin}/course/section.php?id={sid}"),
            },
            title,
            summary_html: s
                .select(&selector(".summarytext"))
                .next()
                .map(|x| x.inner_html())
                .unwrap_or_default(),
            capture_dir: None,
            activities: vec![],
        };
        for a in s.select(&selector("li.activity[data-id]")) {
            if !direct_activity(a, s) {
                continue;
            }
            let aid = numeric(a, "data-id")?;
            if !activity_ids.insert(aid.clone()) {
                continue;
            }
            let classes = a.value().attr("class").unwrap_or("");
            let title = a
                .select(&selector("[data-activityname]"))
                .next()
                .and_then(|e| e.value().attr("data-activityname"))
                .map(str::to_owned)
                .ok_or("missing activity title")?;
            let inline_html = a
                .select(&selector(".activity-altcontent"))
                .next()
                .map(|x| x.inner_html())
                .unwrap_or_default();
            let url = a
                .select(&selector(".activityname a[href]"))
                .next()
                .and_then(|e| clean_url(&base, e.value().attr("href")?))
                .unwrap_or_else(|| format!("{}#module-{aid}", course.source.url));
            let parsed = Url::parse(&url).map_err(|_| "invalid activity URL")?;
            if parsed.origin().ascii_serialization() == origin
                && parsed.path().starts_with("/mod/")
                && parsed.path().ends_with("/view.php")
                && endpoint_id(&url, parsed.path()).as_deref() != Some(&aid)
            {
                return Err("module-id-mismatch".into());
            }
            let kind = if classes.contains("modtype_label") {
                ActivityKind::Label
            } else if parsed.origin().ascii_serialization() != origin
                || !parsed.path().starts_with("/mod/")
            {
                ActivityKind::LinkOnly
            } else if classes.contains("modtype_assign")
                || (classes.contains("modtype_folder") && title.to_lowercase().contains("zadání"))
            {
                ActivityKind::Assignment
            } else if classes.contains("modtype_folder") {
                ActivityKind::Folder
            } else if classes.contains("modtype_page") {
                ActivityKind::Page
            } else if classes.contains("modtype_resource") {
                ActivityKind::Resource
            } else {
                ActivityKind::LinkOnly
            };
            let mut activity = Activity {
                source: Source {
                    id: format!("{}:cm:{aid}", course.source.id),
                    url,
                },
                title,
                kind,
                inline_html,
                detail_html: None,
                capture: None,
                files: vec![],
            };
            if !matches!(activity.kind, ActivityKind::Label | ActivityKind::LinkOnly)
                && !type_matches(&activity.kind, parsed.path())
            {
                return Err("invalid-activity-type".into());
            }
            activity.files = files(&activity, &activity.inline_html);
            if activity.kind == ActivityKind::LinkOnly {
                let fragment = format!(
                    "<a href=\"{}\"></a>",
                    activity.source.url.replace('&', "&amp;")
                );
                for mut f in files_from(&activity.source, &activity.source.url, &fragment) {
                    f.label = activity.title.clone();
                    if !activity
                        .files
                        .iter()
                        .any(|old| old.source.id == f.source.id)
                    {
                        activity.files.push(f);
                    }
                }
            }
            if activity.kind == ActivityKind::Resource {
                activity.files.push(FileReference {
                    source: activity.source.clone(),
                    owner_id: activity.source.id.clone(),
                    label: activity.title.clone(),
                });
            }
            section.activities.push(activity);
        }
        course.sections.push(section);
    }
    reconcile_direct_files(&mut course);
    Ok(course)
}
pub fn apply_activity_html(
    course: &mut Course,
    source_url: &str,
    html: &str,
) -> Result<(), String> {
    if html.len() > 10 * 1024 * 1024 {
        return Err("page-limit".into());
    }
    apply_activity_doc(course, source_url, &Html::parse_document(html))
}
fn apply_activity_doc(course: &mut Course, source_url: &str, doc: &Html) -> Result<(), String> {
    if invalid(doc) {
        return Err("login-or-error-page".into());
    }
    let course_id = course
        .source
        .id
        .rsplit(':')
        .next()
        .ok_or("missing-course-context")?;
    let cid = marker(doc, "course-").ok_or("missing-course-context")?;
    if cid != course_id {
        return Err("foreign-course".into());
    }
    let key = url_key(source_url);
    let activity = course
        .sections
        .iter_mut()
        .flat_map(|s| &mut s.activities)
        .find(|a| url_key(&a.source.url) == key)
        .ok_or("unknown-module")?;
    let parsed = Url::parse(source_url).map_err(|_| "unknown-module")?;
    if !type_matches(&activity.kind, parsed.path()) {
        return Err("invalid-activity-type".into());
    }
    let module = endpoint_id(source_url, parsed.path()).ok_or("unknown-module")?;
    if activity.source.id.rsplit(':').next() != Some(module.as_str())
        || marker(doc, "cmid-").as_deref() != Some(&module)
    {
        return Err("module-id-mismatch".into());
    }
    let expected = format!(
        "page-{}",
        parsed
            .path()
            .trim_matches('/')
            .replace('/', "-")
            .trim_end_matches(".php")
    );
    let bodyid = doc
        .select(&selector("body"))
        .next()
        .and_then(|e| e.value().attr("id"))
        .unwrap_or("");
    if bodyid != expected {
        return Err("invalid-activity-type".into());
    }
    let mut detail = doc
        .select(&selector(
            "#region-main #intro.activity-description, #region-main .assignintro",
        ))
        .next()
        .map(|e| e.inner_html())
        .unwrap_or_default();
    if parsed.path() != "/mod/assign/view.php" {
        for main in doc.select(&selector("#region-main [role='main']")) {
            detail.push_str(&main.inner_html());
        }
    }
    let more = files(activity, &detail);
    for f in more {
        if !activity
            .files
            .iter()
            .any(|old| old.source.id == f.source.id)
        {
            activity.files.push(f);
        }
    }
    activity.detail_html = Some(detail);
    reconcile_direct_files(course);
    Ok(())
}
pub fn apply_section_html(course: &mut Course, source_url: &str, html: &str) -> Result<(), String> {
    if html.len() > 10 * 1024 * 1024 {
        return Err("page-limit".into());
    }
    let doc = Html::parse_document(html);
    if invalid(&doc) {
        return Err("login-or-error-page".into());
    }
    let id = endpoint_id(source_url, "/course/section.php").ok_or("unknown-section")?;
    let root = Url::parse(&course.source.url).map_err(|_| "foreign-course")?;
    let url = Url::parse(source_url).map_err(|_| "unknown-section")?;
    if url.origin() != root.origin()
        || marker(&doc, "course-").as_deref() != course.source.id.rsplit(':').next()
    {
        return Err("foreign-course".into());
    }
    let section_index = course
        .sections
        .iter()
        .position(|s| s.source.id.ends_with(&format!(":section:{id}")))
        .ok_or("unknown-section")?;
    let mut section = course.sections[section_index].clone();
    let el = doc
        .select(&selector(".course-content [data-for='section']"))
        .find(|s| s.value().attr("data-id") == Some(id.as_str()))
        .ok_or("unknown-section")?;
    if let Some(summary) = el.select(&selector(".summarytext")).next() {
        section.summary_html = summary.inner_html();
    }
    for node in el.select(&selector("li.activity[data-id]")) {
        if !direct_activity(node, el) {
            continue;
        }
        let aid = numeric(node, "data-id")?;
        if let Some(a) = section
            .activities
            .iter_mut()
            .find(|a| a.source.id.ends_with(&format!(":cm:{aid}")))
        {
            if !matches!(a.kind, ActivityKind::Label) {
                if let Some(link) = node.select(&selector(".activityname a[href]")).next() {
                    let href = link
                        .value()
                        .attr("href")
                        .and_then(|h| clean_url(source_url, h))
                        .ok_or("module-id-mismatch")?;
                    let parsed = Url::parse(&href).map_err(|_| "module-id-mismatch")?;
                    if url_key(&href) != url_key(&a.source.url)
                        || (!matches!(a.kind, ActivityKind::LinkOnly)
                            && (parsed.origin() != root.origin()
                                || endpoint_id(&href, parsed.path()).as_deref() != Some(&aid)
                                || !type_matches(&a.kind, parsed.path())))
                    {
                        return Err("module-id-mismatch".into());
                    }
                } else {
                    return Err("module-id-mismatch".into());
                }
            }
            if let Some(content) = node.select(&selector(".activity-altcontent")).next() {
                a.inline_html = content.inner_html();
                for f in files(a, &a.inline_html) {
                    if !a.files.iter().any(|old| old.source.id == f.source.id) {
                        a.files.push(f);
                    }
                }
            }
        } else {
            return Err("unknown-module".into());
        }
    }
    course.sections[section_index] = section;
    reconcile_direct_files(course);
    Ok(())
}

pub struct EnrolledCourse {
    pub url: String,
    pub title: String,
    pub code: Option<String>,
}
pub struct MoodleTerm {
    pub title: String,
    pub courses: Vec<EnrolledCourse>,
}
pub fn read_frontpage(html: &str, source_url: &str) -> Result<Vec<MoodleTerm>, String> {
    if html.len() > 10 * 1024 * 1024 {
        return Err("page-limit".into());
    }
    let base = Url::parse(source_url).map_err(|_| "invalid-frontpage-source")?;
    if base.path() != "/local/customfrontpage/index.php"
        || clean_url(source_url, source_url).is_none()
    {
        return Err("invalid-frontpage-source".into());
    }
    let doc = Html::parse_document(html);
    if invalid(&doc) {
        return Err("login-or-error-page".into());
    }
    let root = doc
        .select(&selector("#customfrontpage"))
        .next()
        .ok_or("missing-customfrontpage")?;
    let mut terms = vec![];
    for group in root.select(&selector("div.collapse[id^='collapse-']")) {
        let id = group.value().attr("id").unwrap();
        let controller = root
            .select(&selector("a[aria-controls], a[href]"))
            .find(|a| {
                a.value().attr("aria-controls") == Some(id)
                    || a.value().attr("href") == Some(format!("#{id}").as_str())
            });
        let title = controller
            .and_then(|a| a.select(&selector("h4")).next())
            .map(text)
            .unwrap_or_else(|| id.to_owned())
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        let mut seen = BTreeSet::new();
        let mut courses = vec![];
        for card in group.select(&selector(".course-card .course-title a[href]")) {
            let Some(url) = card
                .value()
                .attr("href")
                .and_then(|h| clean_url(source_url, h))
            else {
                continue;
            };
            let parsed = Url::parse(&url).map_err(|_| "invalid-course-url")?;
            if parsed.origin() != base.origin() || endpoint_id(&url, "/course/view.php").is_none() {
                continue;
            }
            let key = url_key(&url);
            if !seen.insert(key) {
                continue;
            }
            let title: String = text(card).chars().filter(|c| !c.is_control()).collect();
            let code = title
                .rsplit_once('(')
                .and_then(|(_, s)| s.strip_suffix(')'))
                .and_then(|s| s.split_whitespace().next())
                .filter(|s| workspace::code(s).is_ok())
                .map(str::to_owned);
            courses.push(EnrolledCourse { url, title, code });
        }
        if !courses.is_empty() {
            terms.push(MoodleTerm { title, courses });
        }
    }
    if terms.is_empty() {
        return Err("no-enrolled-courses".into());
    }
    Ok(terms)
}
