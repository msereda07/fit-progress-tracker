// Test-only feasibility model. Production must independently port and validate it.
use fit_progress_tracker::import::{Activity, ActivityKind, Course};
use reqwest::Url;
use scraper::{ElementRef, Html, node::Node};
use std::collections::{BTreeMap, BTreeSet};

pub const INPUT: usize = 10 * 1024 * 1024;
pub const SIDECAR: usize = 32 * 1024 * 1024;
pub const STRING: usize = 1024 * 1024;
pub const BLOCKS: usize = 10000;
pub const TOKENS: usize = 100000;
pub const DEPTH: usize = 128;
pub const URL: usize = 16384;
pub const ID: usize = 4096;
pub const LANGUAGE: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SemanticKind {
    Root,
    Activity,
    Binary,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SourceKind {
    Course,
    Section,
    Activity(ActivityKind),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    SectionSummary,
    ActivityInline,
    ActivityDetail,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StudyTag {
    Paragraph,
    Heading(u8),
    Quote,
    UnorderedList,
    OrderedList(u32),
    ListItem,
    Table,
    Row,
    Cell { rowspan: u32, colspan: u32 },
    HeaderCell { rowspan: u32, colspan: u32 },
    Break,
    Rule,
    Deleted,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkTarget {
    Web {
        url_without_fragment: String,
        fragment: Option<String>,
    },
    Moodle {
        owner_id: String,
        endpoint: String,
        fragment: Option<String>,
    },
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StudyToken {
    Start(StudyTag),
    End(StudyTag),
    Text(String),
    Code {
        block: bool,
        language: Option<String>,
        text: String,
    },
    Anchor {
        id: String,
    },
    LinkStart(LinkTarget),
    LinkEnd,
    Image {
        target: LinkTarget,
        alt: String,
    },
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StudyBlock {
    pub source_id: String,
    pub source_kind: SourceKind,
    pub surface: Surface,
    pub generated_target: Option<LinkTarget>,
    pub payload: Vec<StudyToken>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrganisationBlock {
    pub source_id: String,
    pub title: String,
    pub section_id: Option<String>,
    pub position: u32,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StudyObservation {
    pub owner_source_id: String,
    pub kind: SemanticKind,
    pub blocks: BTreeMap<String, StudyBlock>,
    pub organisation: Vec<OrganisationBlock>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnknownReason {
    MissingHistory,
    CorruptHistory,
    UnsupportedFormat,
    ForeignEvidence,
    AmbiguousAuthorship,
    LostAttributes,
    UnsupportedSyntax,
    IncompleteContent,
    ResourceLimit,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Projection {
    Known(StudyObservation),
    Unknown(UnknownReason),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentComparison {
    Same,
    Changed,
    Unknown { reason: UnknownReason },
}
pub enum NoteInput<'a> {
    Root(&'a Course),
    Activity(&'a Activity),
}
#[derive(Debug)]
pub struct LegacyEvidence {
    pub retained: BTreeMap<String, Vec<StudyToken>>,
    pub complete: Option<StudyObservation>,
    pub gaps: Vec<UnknownReason>,
}
pub struct HistoricalProof {
    bytes: Vec<u8>,
    observation: StudyObservation,
}

type Result<T> = std::result::Result<T, UnknownReason>;
fn bounded(n: usize, max: usize) -> Result<()> {
    if n > max {
        Err(UnknownReason::ResourceLimit)
    } else {
        Ok(())
    }
}
fn inert(s: &str, max: usize) -> Result<()> {
    bounded(s.len(), max)?;
    if s.chars().any(char::is_control) {
        Err(UnknownReason::UnsupportedSyntax)
    } else {
        Ok(())
    }
}
fn push(out: &mut Vec<StudyToken>, token: StudyToken) -> Result<()> {
    bounded(
        out.len()
            .checked_add(1)
            .ok_or(UnknownReason::ResourceLimit)?,
        TOKENS,
    )?;
    out.try_reserve(1)
        .map_err(|_| UnknownReason::ResourceLimit)?;
    out.push(token);
    Ok(())
}
fn text(out: &mut Vec<StudyToken>, s: &str) -> Result<()> {
    bounded(s.len(), STRING)?;
    let normalized = s.split_whitespace().collect::<Vec<_>>().join(" ");
    // Keep boundary spaces until adjacent decorative runs have been coalesced.
    let mut value = String::new();
    if s.starts_with(char::is_whitespace) {
        value.push(' ');
    }
    value.push_str(&normalized);
    if s.ends_with(char::is_whitespace) {
        value.push(' ');
    }
    if let Some(StudyToken::Text(previous)) = out.last_mut() {
        bounded(
            previous
                .len()
                .checked_add(value.len())
                .ok_or(UnknownReason::ResourceLimit)?,
            STRING,
        )?;
        previous
            .try_reserve(value.len())
            .map_err(|_| UnknownReason::ResourceLimit)?;
        previous.push_str(&value);
    } else if !value.is_empty() {
        push(out, StudyToken::Text(value))?;
    }
    Ok(())
}
fn normalize(out: &mut Vec<StudyToken>) {
    for i in 0..out.len() {
        let left = i == 0 || matches!(out[i - 1], StudyToken::Start(_) | StudyToken::End(_));
        let right =
            i + 1 == out.len() || matches!(out[i + 1], StudyToken::Start(_) | StudyToken::End(_));
        if let StudyToken::Text(t) = &mut out[i] {
            let starts = t.starts_with(' ');
            let ends = t.ends_with(' ');
            *t = t
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_owned()
                + if !right && ends { " " } else { "" };
            if !left && starts {
                t.insert(0, ' ');
            }
        }
    }
    out.retain(|t| !matches!(t, StudyToken::Text(s) if s.is_empty()));
}

// Qualification is per observation, not url_key/local-map equivalence.
pub fn target(base: &str, href: &str, owner: &str, kind: &ActivityKind) -> Result<LinkTarget> {
    inert(href, URL)?;
    let base = Url::parse(base).map_err(|_| UnknownReason::ForeignEvidence)?;
    let mut u = base
        .join(href)
        .map_err(|_| UnknownReason::UnsupportedSyntax)?;
    bounded(u.as_str().len(), URL)?;
    if !matches!(u.scheme(), "http" | "https") || !u.username().is_empty() || u.password().is_some()
    {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    if u.query_pairs().any(|(k, _)| {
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
        return Err(UnknownReason::UnsupportedSyntax);
    }
    let fragment = u.fragment().map(str::to_owned);
    if let Some(f) = &fragment {
        inert(f, ID)?;
    }
    u.set_fragment(None);
    let expected_path = match kind {
        ActivityKind::Page => "/mod/page/view.php",
        ActivityKind::Assignment => "/mod/assign/view.php",
        ActivityKind::Folder => "/mod/folder/view.php",
        ActivityKind::Resource => "/mod/resource/view.php",
        _ => "",
    };
    let ids: Vec<_> = u
        .query_pairs()
        .filter(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())
        .collect();
    let origin = u.origin().ascii_serialization();
    let qualified = u.origin() == base.origin()
        && !expected_path.is_empty()
        && u.path() == expected_path
        && ids.len() == 1
        && !ids[0].is_empty()
        && ids[0].bytes().all(|c| c.is_ascii_digit())
        && owner
            == format!(
                "moodle:{origin}:course:{}:cm:{}",
                owner
                    .split(":course:")
                    .nth(1)
                    .and_then(|s| s.split(':').next())
                    .unwrap_or(""),
                ids[0]
            );
    if qualified {
        let pairs: Vec<_> = u
            .query_pairs()
            .filter(|(k, _)| k != "forceview")
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        u.set_query(None);
        u.query_pairs_mut().extend_pairs(pairs);
        Ok(LinkTarget::Moodle {
            owner_id: owner.into(),
            endpoint: u.into(),
            fragment,
        })
    } else {
        Ok(LinkTarget::Web {
            url_without_fragment: u.into(),
            fragment,
        })
    }
}

fn number(el: ElementRef<'_>) -> Option<u32> {
    if el.value().name() != "div" {
        return None;
    }
    let first = el
        .children()
        .find(|n| !matches!(n.value(), Node::Text(t) if t.trim().is_empty()))?;
    let Node::Text(t) = first.value() else {
        return None;
    };
    let (n, _) = t.trim_start().split_once('.')?;
    if !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()) {
        n.parse().ok()
    } else {
        None
    }
}
fn language(el: ElementRef<'_>) -> Result<Option<String>> {
    let mut values = BTreeSet::new();
    for e in std::iter::once(el).chain(el.child_elements().filter(|e| e.value().name() == "code")) {
        if let Some(s) = e.attr("lang") {
            inert(s, LANGUAGE)?;
            if s.is_empty() {
                return Err(UnknownReason::UnsupportedSyntax);
            }
            values.insert(s.to_owned());
        }
        for c in e.value().classes() {
            if let Some(s) = c.strip_prefix("language-") {
                inert(s, LANGUAGE)?;
                if s.is_empty() {
                    return Err(UnknownReason::UnsupportedSyntax);
                }
                values.insert(s.into());
            }
        }
    }
    if values.len() > 1 {
        Err(UnknownReason::UnsupportedSyntax)
    } else {
        Ok(values.into_iter().next())
    }
}
fn children(
    el: ElementRef<'_>,
    base: &str,
    owner: &str,
    kind: &ActivityKind,
    out: &mut Vec<StudyToken>,
    depth: usize,
) -> Result<()> {
    bounded(depth, DEPTH)?;
    let mut list: Option<(u32, u32)> = None;
    for node in el.children() {
        if let Some(e) = ElementRef::wrap(node) {
            if let Some(n) = number(e) {
                if list.is_none_or(|(_, next)| n != next) {
                    if let Some((start, _)) = list {
                        push(out, StudyToken::End(StudyTag::OrderedList(start)))?;
                    }
                    push(out, StudyToken::Start(StudyTag::OrderedList(n)))?;
                    list = Some((n, n));
                }
                push(out, StudyToken::Start(StudyTag::ListItem))?;
                let mut body = Vec::new();
                children(e, base, owner, kind, &mut body, depth + 1)?;
                if let Some(StudyToken::Text(s)) = body.first_mut() {
                    *s = s
                        .trim_start()
                        .strip_prefix(&format!("{n}."))
                        .unwrap_or(s)
                        .trim_start()
                        .into();
                }
                for t in body {
                    push(out, t)?;
                }
                push(out, StudyToken::End(StudyTag::ListItem))?;
                list = Some((
                    list.unwrap().0,
                    n.checked_add(1).ok_or(UnknownReason::UnsupportedSyntax)?,
                ));
                continue;
            }
            if let Some((start, _)) = list.take() {
                push(out, StudyToken::End(StudyTag::OrderedList(start)))?;
            }
            element(e, base, owner, kind, out, depth + 1)?;
        } else if let Node::Text(t) = node.value() {
            if list.is_some() && t.trim().is_empty() {
                continue;
            }
            if let Some((start, _)) = list.take() {
                push(out, StudyToken::End(StudyTag::OrderedList(start)))?;
            }
            text(out, t)?;
        }
    }
    if let Some((start, _)) = list {
        push(out, StudyToken::End(StudyTag::OrderedList(start)))?;
    }
    Ok(())
}
fn element(
    el: ElementRef<'_>,
    base: &str,
    owner: &str,
    kind: &ActivityKind,
    out: &mut Vec<StudyToken>,
    depth: usize,
) -> Result<()> {
    bounded(depth, DEPTH)?;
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
        return Ok(());
    }
    for (key, _) in el.value().attrs() {
        if !matches!(
            key,
            "id" | "name"
                | "class"
                | "style"
                | "href"
                | "src"
                | "alt"
                | "title"
                | "lang"
                | "start"
                | "rowspan"
                | "colspan"
                | "role"
        ) {
            return Err(UnknownReason::UnsupportedSyntax);
        }
    }
    if tag == "a"
        && el
            .attr("href")
            .is_some_and(|h| target(base, h, owner, kind).is_err())
    {
        return Ok(());
    }
    if let Some(id) = el
        .attr("id")
        .or_else(|| (tag == "a").then(|| el.attr("name")).flatten())
    {
        inert(id, ID)?;
        if id.is_empty() {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        push(out, StudyToken::Anchor { id: id.into() })?;
    }
    if tag == "pre" || tag == "code" {
        let language = language(el)?;
        for e in el.descendent_elements().skip(1) {
            if !matches!(
                e.value().name(),
                "code" | "span" | "em" | "strong" | "b" | "i"
            ) || e
                .value()
                .attrs()
                .any(|(k, _)| !matches!(k, "class" | "style" | "lang"))
                || (e.value().name() != "code"
                    && (e.attr("lang").is_some()
                        || e.value().classes().any(|c| c.starts_with("language-"))))
            {
                return Err(UnknownReason::UnsupportedSyntax);
            }
        }
        let mut exact = String::new();
        for s in el.text() {
            bounded(
                exact
                    .len()
                    .checked_add(s.len())
                    .ok_or(UnknownReason::ResourceLimit)?,
                STRING,
            )?;
            exact
                .try_reserve(s.len())
                .map_err(|_| UnknownReason::ResourceLimit)?;
            exact.push_str(s);
        }
        push(
            out,
            StudyToken::Code {
                block: tag == "pre",
                language,
                text: exact,
            },
        )?;
        return Ok(());
    }
    if tag == "iframe" {
        let href = el.attr("src").ok_or(UnknownReason::UnsupportedSyntax)?;
        let u = Url::parse(href).map_err(|_| UnknownReason::UnsupportedSyntax)?;
        if u.host_str() != Some("www.youtube.com") || u.path() != "/embed/videoseries" {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        let ids: Vec<_> = u
            .query_pairs()
            .filter(|(k, _)| k == "list")
            .map(|(_, v)| v.into_owned())
            .collect();
        if ids.len() != 1 {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        let mut p = Url::parse("https://www.youtube.com/playlist").unwrap();
        p.query_pairs_mut().append_pair("list", &ids[0]);
        push(
            out,
            StudyToken::LinkStart(target(base, p.as_str(), owner, kind)?),
        )?;
        text(out, el.attr("title").unwrap_or("YouTube playlist"))?;
        push(out, StudyToken::LinkEnd)?;
        return Ok(());
    }
    if tag == "img" {
        let Some(src) = el.attr("src") else {
            return Err(UnknownReason::UnsupportedSyntax);
        };
        if src.contains("theme/image.php") {
            return Ok(());
        }
        let t = target(base, src, owner, kind)?;
        let alt = el.attr("alt").unwrap_or("");
        bounded(alt.len(), STRING)?;
        return push(
            out,
            StudyToken::Image {
                target: t,
                alt: alt.into(),
            },
        );
    }
    if tag == "a" {
        if let Some(h) = el.attr("href") {
            push(out, StudyToken::LinkStart(target(base, h, owner, kind)?))?;
            children(el, base, owner, kind, out, depth)?;
            push(out, StudyToken::LinkEnd)?;
            return Ok(());
        }
    }
    let span = |name| -> Result<u32> {
        let n = el
            .attr(name)
            .unwrap_or("1")
            .parse()
            .map_err(|_| UnknownReason::UnsupportedSyntax)?;
        if n == 0 {
            Err(UnknownReason::UnsupportedSyntax)
        } else {
            Ok(n)
        }
    };
    let structural = match tag {
        "p" => Some(StudyTag::Paragraph),
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            Some(StudyTag::Heading(tag.as_bytes()[1] - b'0'))
        }
        "blockquote" => Some(StudyTag::Quote),
        "ul" => Some(StudyTag::UnorderedList),
        "ol" => Some(StudyTag::OrderedList(
            el.attr("start")
                .unwrap_or("1")
                .parse()
                .map_err(|_| UnknownReason::UnsupportedSyntax)?,
        )),
        "li" => Some(StudyTag::ListItem),
        "table" => Some(StudyTag::Table),
        "tr" => Some(StudyTag::Row),
        "td" => Some(StudyTag::Cell {
            rowspan: span("rowspan")?,
            colspan: span("colspan")?,
        }),
        "th" => Some(StudyTag::HeaderCell {
            rowspan: span("rowspan")?,
            colspan: span("colspan")?,
        }),
        "br" => Some(StudyTag::Break),
        "hr" => Some(StudyTag::Rule),
        "del" => Some(StudyTag::Deleted),
        "html" | "div" | "span" | "em" | "strong" | "b" | "i" | "a" | "thead" | "tbody" => None,
        _ => return Err(UnknownReason::UnsupportedSyntax),
    };
    if let Some(t) = &structural {
        push(out, StudyToken::Start(t.clone()))?;
    }
    children(el, base, owner, kind, out, depth)?;
    if let Some(t) = structural {
        push(out, StudyToken::End(t))?;
    }
    Ok(())
}
fn payload(html: &str, base: &str, owner: &str, kind: &ActivityKind) -> Result<Vec<StudyToken>> {
    bounded(html.len(), INPUT)?;
    if html.contains('\0') {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    let doc = Html::parse_fragment(html);
    if !doc.errors.is_empty() {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    // Iterative check before recursive projection (including descendants of code).
    for n in doc.root_element().descendants() {
        bounded(n.ancestors().count().saturating_sub(2), DEPTH)?;
    }
    let mut out = Vec::new();
    children(doc.root_element(), base, owner, kind, &mut out, 0)?;
    normalize(&mut out);
    Ok(out)
}

pub fn observe_note(input: NoteInput<'_>, authority: bool) -> Projection {
    if !authority {
        return Projection::Unknown(UnknownReason::IncompleteContent);
    }
    let result = (|| -> Result<StudyObservation> {
        // Establish aggregate budget before allocating ANY fragment DOM.
        let mut budget = 0usize;
        let mut add_size = |html: &str| -> Result<()> {
            bounded(html.len(), INPUT)?;
            budget = budget
                .checked_add(html.len())
                .ok_or(UnknownReason::ResourceLimit)?;
            bounded(budget, INPUT)
        };
        match &input {
            NoteInput::Root(c) => {
                for s in &c.sections {
                    add_size(&s.summary_html)?;
                    for a in &s.activities {
                        add_size(&a.inline_html)?;
                    }
                }
            }
            NoteInput::Activity(a) => {
                if let Some(s) = &a.detail_html {
                    add_size(s)?;
                }
            }
        }
        let (owner, kind) = match &input {
            NoteInput::Root(c) => (c.source.id.clone(), SemanticKind::Root),
            NoteInput::Activity(a) => (a.source.id.clone(), SemanticKind::Activity),
        };
        inert(&owner, ID)?;
        let mut observation = StudyObservation {
            owner_source_id: owner.clone(),
            kind,
            blocks: BTreeMap::new(),
            organisation: Vec::new(),
        };
        let mut total = 0usize;
        let mut add = |id: &str,
                       source_kind: SourceKind,
                       surface: Surface,
                       html: &str,
                       base: &str,
                       activity_kind: &ActivityKind,
                       generated: bool|
         -> Result<()> {
            inert(id, ID)?;
            if id != owner && !id.starts_with(&format!("{owner}:")) {
                return Err(UnknownReason::ForeignEvidence);
            }
            total = total
                .checked_add(html.len())
                .ok_or(UnknownReason::ResourceLimit)?;
            bounded(total, INPUT)?;
            bounded(observation.blocks.len() + 1, BLOCKS)?;
            let key = format!(
                "{id}:{}",
                match surface {
                    Surface::SectionSummary => "summary",
                    Surface::ActivityInline => "inline",
                    Surface::ActivityDetail => "detail",
                }
            );
            let b = StudyBlock {
                source_id: id.into(),
                source_kind,
                surface,
                generated_target: if generated {
                    Some(target(base, base, id, activity_kind)?)
                } else {
                    None
                },
                payload: payload(html, base, id, activity_kind)?,
            };
            if observation.blocks.insert(key, b).is_some() {
                return Err(UnknownReason::CorruptHistory);
            }
            Ok(())
        };
        match input {
            NoteInput::Root(c) => {
                observation.organisation.push(OrganisationBlock {
                    source_id: owner.clone(),
                    title: c.title.clone(),
                    section_id: None,
                    position: 0,
                });
                for (i, s) in c.sections.iter().enumerate() {
                    add(
                        &s.source.id,
                        SourceKind::Section,
                        Surface::SectionSummary,
                        &s.summary_html,
                        &s.source.url,
                        &ActivityKind::Label,
                        false,
                    )?;
                    observation.organisation.push(OrganisationBlock {
                        source_id: s.source.id.clone(),
                        title: s.title.clone(),
                        section_id: None,
                        position: i as u32,
                    });
                    for (j, a) in s.activities.iter().enumerate() {
                        add(
                            &a.source.id,
                            SourceKind::Activity(a.kind.clone()),
                            Surface::ActivityInline,
                            &a.inline_html,
                            &a.source.url,
                            &a.kind,
                            a.kind != ActivityKind::Label,
                        )?;
                        observation.organisation.push(OrganisationBlock {
                            source_id: a.source.id.clone(),
                            title: a.title.clone(),
                            section_id: Some(s.source.id.clone()),
                            position: j as u32,
                        });
                    }
                }
            }
            NoteInput::Activity(a) => {
                let html = a
                    .detail_html
                    .as_deref()
                    .ok_or(UnknownReason::IncompleteContent)?;
                add(
                    &a.source.id,
                    SourceKind::Activity(a.kind.clone()),
                    Surface::ActivityDetail,
                    html,
                    &a.source.url,
                    &a.kind,
                    false,
                )?;
                observation.organisation.push(OrganisationBlock {
                    source_id: owner,
                    title: a.title.clone(),
                    section_id: None,
                    position: 0,
                });
            }
        }
        validate(&observation)?;
        Ok(observation)
    })();
    match result {
        Ok(o) => Projection::Known(o),
        Err(r) => Projection::Unknown(r),
    }
}

pub fn validate(o: &StudyObservation) -> Result<()> {
    inert(&o.owner_source_id, ID)?;
    bounded(o.blocks.len(), BLOCKS)?;
    let mut count = o.organisation.len();
    for r in &o.organisation {
        inert(&r.source_id, ID)?;
        bounded(r.title.len(), STRING)?;
        if let Some(s) = &r.section_id {
            inert(s, ID)?;
        }
    }
    for (key, b) in &o.blocks {
        inert(&b.source_id, ID)?;
        let suffix = match b.surface {
            Surface::SectionSummary => "summary",
            Surface::ActivityInline => "inline",
            Surface::ActivityDetail => "detail",
        };
        if key != &format!("{}:{suffix}", b.source_id)
            || (b.source_id != o.owner_source_id
                && !b.source_id.starts_with(&format!("{}:", o.owner_source_id)))
        {
            return Err(UnknownReason::ForeignEvidence);
        }
        count = count
            .checked_add(b.payload.len())
            .ok_or(UnknownReason::ResourceLimit)?;
        bounded(count, TOKENS)?;
        let mut stack = Vec::new();
        for t in &b.payload {
            match t {
                StudyToken::Start(t) => {
                    stack.push(Some(t));
                    bounded(stack.len(), DEPTH)?;
                }
                StudyToken::End(t) => {
                    if stack.pop() != Some(Some(t)) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::LinkStart(t) => {
                    validate_target(t)?;
                    stack.push(None);
                    bounded(stack.len(), DEPTH)?;
                }
                StudyToken::LinkEnd => {
                    if stack.pop() != Some(None) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::Text(s) => bounded(s.len(), STRING)?,
                StudyToken::Code { language, text, .. } => {
                    bounded(text.len(), STRING)?;
                    if let Some(s) = language {
                        inert(s, LANGUAGE)?;
                    }
                }
                StudyToken::Anchor { id } => inert(id, ID)?,
                StudyToken::Image { target, alt } => {
                    validate_target(target)?;
                    bounded(alt.len(), STRING)?;
                }
            }
        }
        if !stack.is_empty() {
            return Err(UnknownReason::CorruptHistory);
        }
        if let Some(t) = &b.generated_target {
            validate_target(t)?;
        }
    }
    bounded(count, TOKENS)
}
fn validate_target(t: &LinkTarget) -> Result<()> {
    let (url, fragment) = match t {
        LinkTarget::Web {
            url_without_fragment,
            fragment,
        } => (url_without_fragment, fragment),
        LinkTarget::Moodle {
            owner_id,
            endpoint,
            fragment,
        } => {
            inert(owner_id, ID)?;
            (endpoint, fragment)
        }
    };
    inert(url, URL)?;
    if let Some(s) = fragment {
        inert(s, ID)?;
    }
    let parsed = Url::parse(url).map_err(|_| UnknownReason::CorruptHistory)?;
    // Reapply safety without importing current owner facts.
    target(url, url, "", &ActivityKind::Label)?;
    if let LinkTarget::Moodle {
        owner_id,
        endpoint,
        fragment,
    } = t
    {
        let kind = match parsed.path() {
            "/mod/page/view.php" => ActivityKind::Page,
            "/mod/assign/view.php" => ActivityKind::Assignment,
            "/mod/folder/view.php" => ActivityKind::Folder,
            "/mod/resource/view.php" => ActivityKind::Resource,
            _ => return Err(UnknownReason::ForeignEvidence),
        };
        let mut qualified = target(endpoint, endpoint, owner_id, &kind)?;
        match &mut qualified {
            LinkTarget::Moodle { fragment: f, .. } => *f = fragment.clone(),
            _ => return Err(UnknownReason::ForeignEvidence),
        };
        if &qualified != t {
            return Err(UnknownReason::ForeignEvidence);
        }
    }
    if parsed.fragment().is_some() {
        return Err(UnknownReason::CorruptHistory);
    }
    Ok(())
}
pub fn compare_known(old: &StudyObservation, new: &StudyObservation) -> ContentComparison {
    for o in [old, new] {
        if let Err(reason) = validate(o) {
            return ContentComparison::Unknown { reason };
        }
    }
    if old.owner_source_id != new.owner_source_id || old.kind != new.kind {
        return ContentComparison::Unknown {
            reason: UnknownReason::ForeignEvidence,
        };
    }
    let content = |o: &StudyObservation| {
        o.blocks
            .iter()
            .map(|(k, b)| {
                (
                    k.clone(),
                    (b.surface, b.generated_target.clone(), b.payload.clone()),
                )
            })
            .collect::<BTreeMap<_, _>>()
    };
    if content(old) == content(new) {
        ContentComparison::Same
    } else {
        ContentComparison::Changed
    }
}

// A loader seam, not an incoming-kind certificate: independently retained old
// observation, artifact and publication binding, plus exact retained bytes.
pub fn qualify_history(
    bytes: &[u8],
    o: &StudyObservation,
    format: &str,
    artifact: &str,
    publication: &str,
    expected_artifact: &str,
    expected_publication: &str,
) -> Result<HistoricalProof> {
    bounded(bytes.len(), INPUT)?;
    if format != "study-source-v1" {
        return Err(UnknownReason::UnsupportedFormat);
    }
    if artifact != expected_artifact
        || publication != expected_publication
        || !publication.starts_with("version:")
    {
        return Err(UnknownReason::ForeignEvidence);
    }
    validate(o)?;
    Ok(HistoricalProof {
        bytes: bytes.to_vec(),
        observation: o.clone(),
    })
}
// Production codec belongs to Plan 02. This seam checks its shared envelope
// budget, before allocation, independently from the smaller legacy-input bound.
pub fn sidecar_budget(encoded: usize, decoded: usize) -> Result<()> {
    bounded(encoded, SIDECAR)?;
    bounded(decoded, SIDECAR)
}
pub fn compare_binary(old: Option<&[u8]>, new: &[u8], observed: bool) -> ContentComparison {
    if !observed {
        return ContentComparison::Unknown {
            reason: UnknownReason::IncompleteContent,
        };
    }
    match old {
        None => ContentComparison::Unknown {
            reason: UnknownReason::MissingHistory,
        },
        Some(old) if old == new => ContentComparison::Same,
        Some(_) => ContentComparison::Changed,
    }
}
fn anchor_id<'a>(line: &'a str, prefix: &str) -> Option<&'a str> {
    let value = line
        .strip_prefix("<a id=\"")?
        .strip_suffix("\"></a>")?
        .strip_prefix(prefix)?;
    (!value.is_empty() && value.bytes().all(|c| c.is_ascii_digit())).then_some(value)
}
fn plain(s: &str) -> bool {
    !s.is_empty()
        && !s.contains(['[', ']', '`', '*', '_', '<', '>', '\\', '|'])
        && !s.starts_with(['#', '-', '+'])
}
pub fn project_legacy(
    bytes: &[u8],
    kind: SemanticKind,
    owner: &str,
    historical: Option<&HistoricalProof>,
) -> Result<LegacyEvidence> {
    bounded(bytes.len(), INPUT)?;
    inert(owner, ID)?;
    if bytes.is_empty() {
        return Err(UnknownReason::MissingHistory);
    }
    let md = std::str::from_utf8(bytes).map_err(|_| UnknownReason::CorruptHistory)?;
    if md.contains('\0') {
        return Err(UnknownReason::CorruptHistory);
    }
    if let Some(p) = historical {
        if p.bytes != bytes || p.observation.owner_source_id != owner || p.observation.kind != kind
        {
            return Err(UnknownReason::ForeignEvidence);
        }
        validate(&p.observation)?;
        return Ok(LegacyEvidence {
            retained: BTreeMap::new(),
            complete: Some(p.observation.clone()),
            gaps: Vec::new(),
        });
    }
    let mut retained = BTreeMap::new();
    let mut gaps = vec![UnknownReason::LostAttributes];
    match kind {
        SemanticKind::Binary => return Err(UnknownReason::UnsupportedSyntax),
        SemanticKind::Activity => {
            let mut lines = md.lines();
            let first = lines.next().ok_or(UnknownReason::MissingHistory)?;
            let cm = anchor_id(first, "cm-").ok_or(UnknownReason::UnsupportedSyntax)?;
            if !owner.ends_with(&format!(":cm:{cm}")) {
                return Err(UnknownReason::ForeignEvidence);
            }
            if lines.next() != Some("") || !lines.next().is_some_and(|s| s.starts_with("# ")) {
                return Err(UnknownReason::UnsupportedSyntax);
            }
            let body = lines.collect::<Vec<_>>().join("\n");
            let mut p = 0;
            let mut code = 0;
            let mut parts = body.split("\n\n");
            while let Some(s) = parts.next() {
                let s = s.trim();
                if s.is_empty() {
                    continue;
                }
                if let Some(after) = s
                    .strip_prefix("```\n")
                    .and_then(|s| s.strip_suffix("\n```"))
                {
                    bounded(after.len(), STRING)?;
                    bounded(
                        retained
                            .len()
                            .checked_add(1)
                            .ok_or(UnknownReason::ResourceLimit)?,
                        TOKENS,
                    )?;
                    retained.insert(
                        format!("{owner}:detail/code:{code}"),
                        vec![StudyToken::Code {
                            block: true,
                            language: None,
                            text: after.into(),
                        }],
                    );
                    code += 1;
                } else if s.starts_with('#') && s.lines().count() == 1 {
                    // Heading text is not used as a retained paragraph slot;
                    // authored ID presence/value was lost by the renderer.
                    bounded(s.len(), STRING)?;
                } else if plain(s) {
                    bounded(s.len(), STRING)?;
                    bounded(
                        retained
                            .len()
                            .checked_add(1)
                            .ok_or(UnknownReason::ResourceLimit)?,
                        TOKENS,
                    )?;
                    retained.insert(
                        format!("{owner}:detail/p:{p}"),
                        vec![StudyToken::Text(
                            s.split_whitespace().collect::<Vec<_>>().join(" "),
                        )],
                    );
                    p += 1;
                } else {
                    return Err(UnknownReason::UnsupportedSyntax);
                }
            }
        }
        SemanticKind::Root => {
            let mut lines = md.lines().peekable();
            if !lines.next().is_some_and(|s| s.starts_with("# ")) {
                return Err(UnknownReason::UnsupportedSyntax);
            }
            let mut seen = BTreeSet::new();
            let mut section = false;
            while let Some(line) = lines.next() {
                if line.is_empty() {
                    continue;
                }
                if let Some(id) = anchor_id(line, "section-") {
                    if !seen.insert(format!("section:{id}")) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                    if lines.next() != Some("")
                        || !lines.next().is_some_and(|s| s.starts_with("## "))
                    {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    section = true;
                    continue;
                }
                if let Some(id) = anchor_id(line, "cm-") {
                    if !section || !seen.insert(format!("cm:{id}")) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                    if lines.next() != Some("") {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    let h = lines.next().ok_or(UnknownReason::UnsupportedSyntax)?;
                    let (_, href) = h
                        .strip_prefix("### [")
                        .and_then(|s| s.rsplit_once("]("))
                        .ok_or(UnknownReason::UnsupportedSyntax)?;
                    let href = href
                        .strip_suffix(')')
                        .ok_or(UnknownReason::UnsupportedSyntax)?;
                    // External h3 destination is meaningful in BOTH admitted roles.
                    let u = Url::parse(href).map_err(|_| UnknownReason::UnsupportedSyntax)?;
                    if u.host_str() == Some("moodle.vut.cz") {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    let t = target(href, href, "", &ActivityKind::Label)?;
                    bounded(
                        retained
                            .len()
                            .checked_add(1)
                            .ok_or(UnknownReason::ResourceLimit)?,
                        BLOCKS,
                    )?;
                    retained.insert(
                        format!("{owner}:cm:{id}:inline/target"),
                        vec![StudyToken::LinkStart(t)],
                    );
                    gaps = vec![UnknownReason::AmbiguousAuthorship];
                } else {
                    return Err(UnknownReason::UnsupportedSyntax);
                }
            }
            if retained.is_empty() {
                return Err(UnknownReason::MissingHistory);
            }
        }
    }
    Ok(LegacyEvidence {
        retained,
        complete: None,
        gaps,
    })
}
pub fn compare_legacy(old: &LegacyEvidence, new: &StudyObservation) -> ContentComparison {
    if let Err(reason) = validate(new) {
        return ContentComparison::Unknown { reason };
    }
    if let Some(o) = &old.complete {
        return compare_known(o, new);
    }
    let mut count = 0usize;
    for tokens in old.retained.values() {
        count = match count.checked_add(tokens.len()) {
            Some(n) => n,
            None => {
                return ContentComparison::Unknown {
                    reason: UnknownReason::ResourceLimit,
                };
            }
        };
        if let Err(reason) = bounded(count, TOKENS) {
            return ContentComparison::Unknown { reason };
        }
    }
    for (slot, tokens) in &old.retained {
        if let Some(key) = slot.strip_suffix("/target") {
            if let Some(b) = new.blocks.get(key) {
                let t = b.generated_target.as_ref().or_else(|| {
                    b.payload.iter().find_map(|t| {
                        if let StudyToken::LinkStart(t) = t {
                            Some(t)
                        } else {
                            None
                        }
                    })
                });
                if let Some(t) = t {
                    if tokens != &vec![StudyToken::LinkStart(t.clone())] {
                        return ContentComparison::Changed;
                    }
                }
            }
        } else if let Some((key, index)) = slot.rsplit_once("/p:") {
            if let Some(b) = new.blocks.get(key) {
                // Only simple paragraph slots are eligible; unsupported richer
                // payloads are not compared as incomplete unequal token vectors.
                let mut paragraphs = Vec::new();
                let mut in_p = false;
                let mut simple = true;
                let mut value = String::new();
                for t in &b.payload {
                    match t {
                        StudyToken::Start(StudyTag::Paragraph) => {
                            in_p = true;
                            simple = true;
                            value.clear();
                        }
                        StudyToken::End(StudyTag::Paragraph) => {
                            if simple {
                                paragraphs.push(vec![StudyToken::Text(value.clone())]);
                            } else {
                                paragraphs.push(Vec::new());
                            }
                            in_p = false;
                        }
                        StudyToken::Text(s) if in_p => value.push_str(s),
                        StudyToken::Anchor { .. } if in_p => {}
                        _ if in_p => simple = false,
                        _ => {}
                    }
                }
                if let Ok(i) = index.parse::<usize>() {
                    if let Some(t) = paragraphs.get(i) {
                        if !t.is_empty() && t != tokens {
                            return ContentComparison::Changed;
                        }
                    }
                }
            }
        } else if let Some((key, index)) = slot.rsplit_once("/code:") {
            if let Some(b) = new.blocks.get(key) {
                if let Ok(i) = index.parse::<usize>() {
                    if let Some(StudyToken::Code { text, .. }) = b
                        .payload
                        .iter()
                        .filter(|t| matches!(t, StudyToken::Code { block: true, .. }))
                        .nth(i)
                    {
                        if let [StudyToken::Code { text: old, .. }] = tokens.as_slice() {
                            if old.trim_end_matches('\n') != text.trim_end_matches('\n') {
                                return ContentComparison::Changed;
                            }
                        }
                    }
                }
            }
        }
    }
    ContentComparison::Unknown {
        reason: old
            .gaps
            .first()
            .copied()
            .unwrap_or(UnknownReason::MissingHistory),
    }
}
