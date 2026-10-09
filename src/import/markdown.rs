use super::moodle::{clean_url, selector, url_key};
use super::*;
use crate::storage::{discovery, import as store};
use reqwest::Url;
use scraper::{ElementRef, Html};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path};
use toml_edit::DocumentMut;

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
pub(crate) fn decode(s: &str) -> Option<String> {
    let mut out = Vec::new();
    let mut iter = s.as_bytes().iter().copied();
    while let Some(b) = iter.next() {
        if b == b'%' {
            let a = (iter.next()? as char).to_digit(16)?;
            let b = (iter.next()? as char).to_digit(16)?;
            out.push((a * 16 + b) as u8);
        } else {
            out.push(b);
        }
    }
    String::from_utf8(out).ok()
}
pub fn relative_link(
    note_path: &str,
    target_path: &str,
    fragment: Option<&str>,
) -> Result<String, String> {
    for p in [note_path, target_path] {
        if p.is_empty()
            || Path::new(p)
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err("unsafe note/link path".into());
        }
    }
    let note: Vec<_> = note_path.split('/').collect();
    let target: Vec<_> = target_path.split('/').collect();
    let parent = &note[..note.len() - 1];
    let common = parent
        .iter()
        .zip(&target)
        .take_while(|(a, b)| a == b)
        .count();
    let mut parts = vec!["..".to_owned(); parent.len() - common];
    parts.extend(target[common..].iter().map(|s| encode(s)));
    let mut out = parts.join("/");
    if let Some(f) = fragment {
        out.push('#');
        out.push_str(&encode(f));
    }
    Ok(out)
}
fn known_fragment(url: &Url) -> Option<String> {
    if url.path() == "/course/section.php" && url.fragment().is_none() {
        return url
            .query_pairs()
            .find(|(k, _)| k == "id")
            .map(|(_, v)| format!("section-{v}"));
    }
    let f = url.fragment()?;
    for prefix in ["module-", "cm-", "section-", "sectionid-"] {
        if let Some(n) = f.strip_prefix(prefix) {
            if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) {
                let module_id = url
                    .query_pairs()
                    .find(|(k, _)| k == "id")
                    .map(|(_, v)| v.into_owned());
                if !url.path().starts_with("/mod/")
                    || prefix.starts_with("section")
                    || module_id.as_deref() != Some(n)
                {
                    return None;
                }
                return Some(format!(
                    "{}-{n}",
                    if prefix.starts_with("section") {
                        "section"
                    } else {
                        "cm"
                    }
                ));
            }
        }
    }
    None
}
fn link(url: &str, note: &str, links: &LinkMap) -> Result<String, String> {
    let parsed = Url::parse(url).map_err(|e| e.to_string())?;
    if let Some(path) = links.get(&url_key(url)) {
        if parsed.fragment().is_some() && known_fragment(&parsed).is_none() {
            return Ok(url.into());
        }
        return relative_link(note, path, known_fragment(&parsed).as_deref());
    }
    Ok(url.into())
}
fn numbered(el: ElementRef<'_>) -> Option<usize> {
    if el.value().name() != "div" {
        return None;
    }
    let first = el
        .children()
        .find(|n| !matches!(n.value(), scraper::node::Node::Text(t) if t.trim().is_empty()))?;
    let scraper::node::Node::Text(txt) = first.value() else {
        return None;
    };
    let (n, _) = txt.trim_start().split_once('.')?;
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}
fn children(el: ElementRef<'_>, base: &str, note: &str, links: &LinkMap) -> Result<String, String> {
    let mut out = String::new();
    let mut in_list = false;
    let mut next = 0;
    for node in el.children() {
        if let Some(e) = ElementRef::wrap(node) {
            if let Some(n) = numbered(e) {
                if !in_list || n != next {
                    if in_list {
                        out.push_str("</ol>");
                    }
                    out.push_str(&format!("<ol start='{n}'>"));
                    in_list = true;
                }
                let body = children(e, base, note, links)?;
                let prefix = format!("{n}.");
                let body = body
                    .trim_start()
                    .strip_prefix(&prefix)
                    .unwrap_or(&body)
                    .trim_start();
                out.push_str(&format!("<li>{body}</li>"));
                next = n + 1;
                continue;
            }
            if in_list {
                out.push_str("</ol>");
                in_list = false;
            }
            out.push_str(&element(e, base, note, links)?);
        } else if let scraper::node::Node::Text(t) = node.value() {
            if in_list && t.trim().is_empty() {
                continue;
            }
            if in_list {
                out.push_str("</ol>");
                in_list = false;
            }
            out.push_str(&escape(t));
        }
    }
    if in_list {
        out.push_str("</ol>");
    }
    Ok(out)
}
fn element(el: ElementRef<'_>, base: &str, note: &str, links: &LinkMap) -> Result<String, String> {
    let tag = el.value().name();
    if matches!(
        tag,
        "script"
            | "style"
            | "nav"
            | "form"
            | "button"
            | "input"
            | "select"
            | "textarea"
            | "svg"
            | "noscript"
    ) || el
        .value()
        .classes()
        .any(|c| matches!(c, "sr-only" | "accesshide" | "activityicon" | "icon"))
    {
        return Ok(String::new());
    }
    if tag == "iframe" {
        let Some(u) = el
            .value()
            .attr("src")
            .and_then(|s| clean_url(base, s))
            .and_then(|s| Url::parse(&s).ok())
        else {
            return Ok(String::new());
        };
        if u.host_str() == Some("www.youtube.com") && u.path() == "/embed/videoseries" {
            if let Some((_, id)) = u.query_pairs().find(|(k, _)| k == "list") {
                let mut p = Url::parse("https://www.youtube.com/playlist").unwrap();
                p.query_pairs_mut().append_pair("list", &id);
                return Ok(format!(
                    "<a href='{}'>{}</a>",
                    escape(p.as_str()),
                    escape(el.value().attr("title").unwrap_or("YouTube playlist"))
                ));
            }
        }
        return Ok(String::new());
    }
    if tag == "a" {
        let body = children(el, base, note, links)?;
        let Some(url) = el.value().attr("href").and_then(|h| clean_url(base, h)) else {
            return Ok(if el.value().attr("href").is_some() {
                String::new()
            } else {
                body
            });
        };
        return Ok(format!(
            "<a href=\"{}\">{body}</a>",
            escape(&link(&url, note, links)?)
        ));
    }
    if tag == "img" {
        if el
            .value()
            .attr("src")
            .is_some_and(|s| s.contains("theme/image.php"))
        {
            return Ok(String::new());
        }
        let Some(url) = el.value().attr("src").and_then(|h| clean_url(base, h)) else {
            return Ok(String::new());
        };
        return Ok(format!(
            "<img src=\"{}\" alt=\"{}\">",
            escape(&link(&url, note, links)?),
            escape(el.value().attr("alt").unwrap_or(""))
        ));
    }
    let body = children(el, base, note, links)?;
    if matches!(
        tag,
        "p" | "div"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "em"
            | "i"
            | "strong"
            | "b"
            | "code"
            | "pre"
            | "blockquote"
            | "ul"
            | "ol"
            | "li"
            | "table"
            | "thead"
            | "tbody"
            | "tr"
            | "td"
            | "th"
            | "br"
            | "hr"
            | "del"
    ) {
        let attr = if tag == "ol" {
            el.value()
                .attr("start")
                .and_then(|s| s.parse::<u32>().ok())
                .map(|n| format!(" start='{n}'"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        Ok(format!("<{tag}{attr}>{body}</{tag}>"))
    } else {
        Ok(body)
    }
}
pub fn fragment(
    html: &str,
    base_url: &str,
    note_path: &str,
    links: &LinkMap,
) -> Result<String, String> {
    let doc = Html::parse_fragment(html);
    let safe = children(doc.root_element(), base_url, note_path, links)?;
    let options = htmd::options::Options {
        ol_number_spacing: 1,
        ul_bullet_spacing: 1,
        bullet_list_marker: htmd::options::BulletListMarker::Dash,
        ..Default::default()
    };
    htmd::HtmlToMarkdown::builder()
        .options(options)
        .build()
        .convert(&safe)
        .map_err(|e| e.to_string())
}
fn heading(
    label: &str,
    url: &str,
    note: &str,
    links: &LinkMap,
    level: usize,
) -> Result<String, String> {
    let label = htmd::convert(&escape(label)).map_err(|e| e.to_string())?;
    Ok(format!(
        "{} [{label}]({})\n\n",
        "#".repeat(level),
        link(url, note, links)?
    ))
}
pub fn render_course(course: &Course, note_path: &str, links: &LinkMap) -> Result<String, String> {
    render_course_with_hubs(course, note_path, links, &BTreeMap::new())
}
/// `hubs` maps a section source ID to the subject-relative path of its section-hub note.
pub fn render_course_with_hubs(
    course: &Course,
    note_path: &str,
    links: &LinkMap,
    hubs: &BTreeMap<String, String>,
) -> Result<String, String> {
    let title = htmd::convert(&escape(&course.title)).map_err(|e| e.to_string())?;
    let mut out = format!("# {title}\n\n");
    for s in &course.sections {
        out.push_str(&format!(
            "<a id=\"section-{}\"></a>\n\n## {}\n\n",
            s.source.id.rsplit(':').next().unwrap(),
            htmd::convert(&escape(&s.title)).map_err(|e| e.to_string())?
        ));
        if let Some(hub) = hubs.get(&s.source.id) {
            out.push_str(&format!(
                "Section hub: [{}]({})\n\n",
                htmd::convert(&escape(&s.title)).map_err(|e| e.to_string())?,
                relative_link(note_path, hub, None)?
            ));
        }
        out.push_str(&fragment(&s.summary_html, &s.source.url, note_path, links)?);
        out.push_str("\n\n");
        for a in &s.activities {
            out.push_str(&format!(
                "<a id=\"cm-{}\"></a>\n\n",
                a.source.id.rsplit(':').next().unwrap()
            ));
            if a.kind == ActivityKind::Label {
                out.push_str(&fragment(&a.inline_html, &a.source.url, note_path, links)?);
                out.push_str("\n\n");
                continue;
            }
            out.push_str(&heading(&a.title, &a.source.url, note_path, links, 3)?);
            out.push_str(&fragment(&a.inline_html, &a.source.url, note_path, links)?);
            out.push_str("\n\n");
        }
    }
    Ok(format!("{}\n", out.trim_end()))
}
pub fn render_activity(
    activity: &Activity,
    note_path: &str,
    links: &LinkMap,
) -> Result<String, String> {
    let title = htmd::convert(&escape(&activity.title)).map_err(|e| e.to_string())?;
    let mut out = format!(
        "<a id=\"cm-{}\"></a>\n\n# {title}\n\n",
        activity.source.id.rsplit(':').next().unwrap()
    );
    out.push_str(&fragment(
        activity
            .detail_html
            .as_deref()
            .unwrap_or(&activity.inline_html),
        &activity.source.url,
        note_path,
        links,
    )?);
    Ok(format!("{}\n", out.trim_end()))
}
fn hub_files(
    out: &mut String,
    files: &[FileReference],
    indent: &str,
    hub_path: &str,
    links: &LinkMap,
    seen: &mut BTreeSet<String>,
) -> Result<bool, String> {
    let mut any = false;
    for f in files {
        let Some(path) = links.get(&url_key(&f.source.url)) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let label = Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| f.label.clone());
        out.push_str(&format!(
            "{indent}- [{}]({})\n",
            htmd::convert(&escape(&label)).map_err(|e| e.to_string())?,
            relative_link(hub_path, path, None)?
        ));
        any = true;
    }
    Ok(any)
}
/// Section-hub note: course backlink, the section's materials in source order, and a user area.
/// Only already-published notes and attachments found in `links` are linked.
pub fn render_section_hub(
    course: &Course,
    section: &Section,
    hub_path: &str,
    root_path: &str,
    links: &LinkMap,
) -> Result<String, String> {
    let text = |s: &str| htmd::convert(&escape(s)).map_err(|e| e.to_string());
    let mut out = format!(
        "# {}\n\nCourse: [{}]({})\n\n## Linked materials\n\n",
        text(&section.title)?,
        text(&course.title)?,
        relative_link(hub_path, root_path, None)?
    );
    let mut seen = BTreeSet::new();
    let mut listed = hub_files(
        &mut out,
        course
            .direct_files
            .get(&section.source.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]),
        "",
        hub_path,
        links,
        &mut seen,
    )?;
    for a in &section.activities {
        if a.kind == ActivityKind::Label {
            continue;
        }
        let note = if a.kind == ActivityKind::Resource {
            None
        } else {
            links.get(&url_key(&a.source.url))
        };
        let mut files = String::new();
        let has_files = hub_files(&mut files, &a.files, "  ", hub_path, links, &mut seen)?;
        if note.is_none() && !has_files {
            continue;
        }
        match note {
            Some(path) => out.push_str(&format!(
                "- [{}]({})\n",
                text(&a.title)?,
                relative_link(hub_path, path, None)?
            )),
            None => out.push_str(&format!("- {}\n", text(&a.title)?)),
        }
        out.push_str(&files);
        listed = true;
    }
    if !listed {
        out.push_str("No materials were imported for this section.\n");
    }
    out.push_str("\n## Moje poznámky\n");
    Ok(out)
}
pub(crate) fn note_aliases(course: &Course) -> BTreeMap<String, String> {
    let root = url_key(&course.source.url);
    let mut aliases = BTreeMap::from([(root.clone(), root.clone())]);
    for s in &course.sections {
        aliases.insert(url_key(&s.source.url), root.clone());
        for a in &s.activities {
            if a.detail_html.is_some() && a.kind != ActivityKind::Resource {
                aliases.insert(url_key(&a.source.url), url_key(&a.source.url));
            }
        }
    }
    aliases
}
pub(crate) fn note_dependencies(course: &Course) -> BTreeMap<String, BTreeSet<String>> {
    let aliases = note_aliases(course);
    let root = url_key(&course.source.url);
    let mut graph = BTreeMap::new();
    let mut contents = vec![(root.clone(), course.source.url.clone(), String::new())];
    for s in &course.sections {
        contents[0].2.push_str(&s.summary_html);
        for a in &s.activities {
            contents[0].2.push_str(&a.inline_html);
            if let Some(detail) = &a.detail_html {
                if a.kind == ActivityKind::Resource {
                    continue;
                }
                contents[0]
                    .2
                    .push_str(&format!("<a href=\"{}\"></a>", escape(&a.source.url)));
                contents.push((url_key(&a.source.url), a.source.url.clone(), detail.clone()));
            }
        }
    }
    for (consumer, base, content) in contents {
        let mut edges = BTreeSet::new();
        let doc = Html::parse_fragment(&content);
        for a in doc.select(&selector("a[href]")) {
            if let Some(url) = a.value().attr("href").and_then(|h| clean_url(&base, h)) {
                let p = Url::parse(&url).unwrap();
                if p.fragment().is_some() && known_fragment(&p).is_none() {
                    continue;
                }
                if let Some(target) = aliases.get(&url_key(&url)) {
                    edges.insert(target.clone());
                }
            }
        }
        graph.insert(consumer, edges);
    }
    graph
}
pub fn cycle_source_links(
    course: &Course,
) -> Result<(BTreeMap<String, BTreeSet<String>>, Vec<Diagnostic>), String> {
    let graph = note_dependencies(course);
    let aliases = note_aliases(course);
    let mut blocked = BTreeMap::new();
    let mut diagnostics = vec![];
    fn reachable(graph: &BTreeMap<String, BTreeSet<String>>, from: &str, to: &str) -> bool {
        let mut stack = vec![from.to_owned()];
        let mut seen = BTreeSet::new();
        while let Some(n) = stack.pop() {
            if n == to {
                return true;
            }
            if seen.insert(n.clone()) {
                if let Some(next) = graph.get(&n) {
                    stack.extend(next.iter().cloned());
                }
            }
        }
        false
    }
    // ponytail: <=100 saved captures; pairwise reachability avoids a graph dependency.
    for (consumer, edges) in &graph {
        for target in edges {
            if reachable(&graph, target, consumer) {
                let keys = blocked
                    .entry(consumer.clone())
                    .or_insert_with(BTreeSet::new);
                for (k, v) in &aliases {
                    if v == target {
                        keys.insert(k.clone());
                    }
                }
                diagnostics.push(Diagnostic {
                    source_id: consumer.clone(),
                    code: "cyclic-note-link",
                    message: format!("keeping source link to {target}"),
                });
            }
        }
    }
    Ok((blocked, diagnostics))
}
pub(crate) fn file_name(url: &str) -> Option<String> {
    let u = Url::parse(url).ok()?;
    let name = decode(u.path_segments()?.next_back()?)?;
    (!name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control))
    .then_some(name)
}
pub(crate) fn folder_file_suffix(url: &str) -> Option<PathBuf> {
    let url = Url::parse(url).ok()?;
    let (_, rest) = url.path().split_once("/mod_folder/content/0/")?;
    let parts = rest.split('/').map(decode).collect::<Option<Vec<_>>>()?;
    if parts.len() < 2
        || parts.iter().any(|p| {
            p.is_empty()
                || p == "."
                || p == ".."
                || p.contains(['/', '\\'])
                || p.chars().any(char::is_control)
        })
    {
        return None;
    }
    Some(parts.iter().collect())
}

fn candidates(
    dir: &Path,
    name: &str,
    found: &mut Vec<PathBuf>,
    count: &mut usize,
) -> Result<(), String> {
    if !dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        *count += 1;
        if *count > 10000 {
            return Err("local file scan exceeds 10000 entries".into());
        }
        let p = e.path();
        let m = fs::symlink_metadata(&p).map_err(|e| e.to_string())?;
        if m.is_dir() {
            candidates(&p, name, found, count)?;
        } else if m.is_file() && p.file_name().is_some_and(|n| n == name) {
            found.push(p);
        }
    }
    Ok(())
}
pub fn resolve_local_files(
    course: &Course,
    destination: &Path,
    doc: &DocumentMut,
) -> Result<(LinkMap, Vec<Diagnostic>), String> {
    let Some(input_dir) = course.input_dir.as_deref() else {
        return Ok((
            LinkMap::new(),
            vec![Diagnostic {
                source_id: course.source.id.clone(),
                code: "no-local-provenance",
                message: "live files require verified source material".into(),
            }],
        ));
    };
    let mut map = LinkMap::new();
    let mut diagnostics = vec![];
    for s in &course.sections {
        for context in s.activities.iter().map(Some).chain(std::iter::once(None)) {
            let refs = if let Some(a) = context {
                a.files.as_slice()
            } else {
                course
                    .direct_files
                    .get(&s.source.id)
                    .map(Vec::as_slice)
                    .unwrap_or(&[])
            };
            for f in refs {
                let key = url_key(&f.source.url);
                if let Some(path) = store::artifact_for_url(doc, &f.owner_id, &f.source.url)
                    .and_then(|t| store::get(t, "path"))
                {
                    if discovery::relative_file(destination, path).is_ok_and(|p| p.is_file()) {
                        map.insert(key, path.into());
                        continue;
                    }
                }
                let name = file_name(&f.source.url);
                if Url::parse(&f.source.url).ok().map(|u| u.origin())
                    != Url::parse(&course.source.url).ok().map(|u| u.origin())
                {
                    diagnostics.push(Diagnostic {
                        source_id: f.source.id.clone(),
                        code: "external-source-link",
                        message: "external file stays online without a verified local association"
                            .into(),
                    });
                    continue;
                }
                let capture = context
                    .and_then(|a| a.capture.as_ref())
                    .and_then(|p| p.parent())
                    .map(Path::to_owned)
                    .or_else(|| {
                        if let Some(a) = context {
                            s.capture_dir.as_ref().map(|p| p.join(&a.title))
                        } else {
                            s.capture_dir
                                .clone()
                                .or_else(|| Some(input_dir.join(&s.title)))
                        }
                    });
                let mut found = vec![];
                if let (Some(name), Some(dir)) = (name, capture) {
                    if let Ok(relative) = dir.strip_prefix(input_dir) {
                        let scope = destination.join(relative);
                        if crate::storage::workspace::safe_path(&scope).is_ok() {
                            candidates(&scope, &name, &mut found, &mut 0)?;
                            if let Some(suffix) = folder_file_suffix(&f.source.url) {
                                found.retain(|p| {
                                    p.strip_prefix(&scope).is_ok_and(|r| r.ends_with(&suffix))
                                });
                            }
                        }
                    }
                }
                if found.len() == 1 {
                    let rel = found[0]
                        .strip_prefix(destination)
                        .map_err(|e| e.to_string())?
                        .to_string_lossy()
                        .into_owned();
                    discovery::relative_file(destination, &rel)?;
                    map.insert(key, rel);
                } else {
                    let code = if found.len() > 1 {
                        "ambiguous-local-file"
                    } else {
                        "unavailable-file"
                    };
                    diagnostics.push(Diagnostic {
                        source_id: f.source.id.clone(),
                        code,
                        message: format!(
                            "{}: {}",
                            context.map(|a| a.title.as_str()).unwrap_or(&s.title),
                            f.label
                        ),
                    });
                }
            }
        }
    }
    Ok((map, diagnostics))
}
