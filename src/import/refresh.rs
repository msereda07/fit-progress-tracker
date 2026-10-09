use super::{Activity, ActivityKind, Course, moodle};
use reqwest::Url;
use scraper::{ElementRef, Html, node::Node};
use std::collections::{BTreeMap, BTreeSet};
use toml_edit::{Array, ArrayOfTables, DocumentMut, InlineTable, Item, Table, Value, value};

pub const INPUT_LIMIT: usize = 10 * 1024 * 1024;
pub const SIDECAR_LIMIT: usize = 32 * 1024 * 1024;
const STRING_LIMIT: usize = 1024 * 1024;
const BLOCK_LIMIT: usize = 10000;
const TOKEN_LIMIT: usize = 100000;
const DEPTH_LIMIT: usize = 128;
const URL_LIMIT: usize = 16384;
const ID_LIMIT: usize = 4096;
const LANGUAGE_LIMIT: usize = 128;
pub const FORMAT: &str = "study-source-v1";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SemanticKind {
    Root,
    Activity,
    Binary,
}
impl SemanticKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Root => "root",
            Self::Activity => "activity",
            Self::Binary => "binary",
        }
    }
    fn parse(s: &str) -> Result<Self> {
        match s {
            "root" => Ok(Self::Root),
            "activity" => Ok(Self::Activity),
            "binary" => Ok(Self::Binary),
            _ => Err(UnknownReason::CorruptHistory),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaterialProvenance {
    ObservedBytes,
    RetainedBaseline,
    RetainedIncomplete,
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
impl Surface {
    fn suffix(self) -> &'static str {
        match self {
            Self::SectionSummary => "summary",
            Self::ActivityInline => "inline",
            Self::ActivityDetail => "detail",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::SectionSummary => "section-summary",
            Self::ActivityInline => "activity-inline",
            Self::ActivityDetail => "activity-detail",
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StudyTag {
    Paragraph,
    Heading(u8),
    Quote,
    UnorderedList,
    OrderedList(u32),
    ListItem,
    DefinitionList,
    DefinitionTerm,
    DefinitionDescription,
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
impl UnknownReason {
    pub fn code(self) -> &'static str {
        match self {
            Self::MissingHistory => "missing-history",
            Self::CorruptHistory => "corrupt-history",
            Self::UnsupportedFormat => "unsupported-format",
            Self::ForeignEvidence => "foreign-evidence",
            Self::AmbiguousAuthorship => "legacy-ambiguous-authorship",
            Self::LostAttributes => "legacy-lost-attributes",
            Self::UnsupportedSyntax => "unsupported-syntax",
            Self::IncompleteContent => "incomplete-content",
            Self::ResourceLimit => "resource-limit",
        }
    }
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
pub struct LegacyEvidence {
    pub retained: BTreeMap<String, Vec<StudyToken>>,
    pub complete: Option<StudyObservation>,
    pub gaps: Vec<UnknownReason>,
}
pub struct HistoricalProof {
    bytes: Vec<u8>,
    observation: StudyObservation,
}
pub(crate) fn bound_history(bytes: Vec<u8>, observation: StudyObservation) -> HistoricalProof {
    HistoricalProof { bytes, observation }
}
type Result<T> = std::result::Result<T, UnknownReason>;
fn limit(n: usize, max: usize) -> Result<()> {
    if n > max {
        Err(UnknownReason::ResourceLimit)
    } else {
        Ok(())
    }
}
fn inert(s: &str, max: usize) -> Result<()> {
    limit(s.len(), max)?;
    if s.chars().any(char::is_control) {
        Err(UnknownReason::UnsupportedSyntax)
    } else {
        Ok(())
    }
}
fn emit(out: &mut Vec<StudyToken>, t: StudyToken) -> Result<()> {
    limit(
        out.len()
            .checked_add(1)
            .ok_or(UnknownReason::ResourceLimit)?,
        TOKEN_LIMIT,
    )?;
    out.try_reserve(1)
        .map_err(|_| UnknownReason::ResourceLimit)?;
    out.push(t);
    Ok(())
}
fn ordinary(out: &mut Vec<StudyToken>, s: &str) -> Result<()> {
    limit(s.len(), STRING_LIMIT)?;
    let mut normalized = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.starts_with(char::is_whitespace) {
        normalized.insert(0, ' ');
    }
    if s.ends_with(char::is_whitespace) {
        normalized.push(' ');
    }
    if let Some(StudyToken::Text(old)) = out.last_mut() {
        limit(
            old.len()
                .checked_add(normalized.len())
                .ok_or(UnknownReason::ResourceLimit)?,
            STRING_LIMIT,
        )?;
        old.try_reserve(normalized.len())
            .map_err(|_| UnknownReason::ResourceLimit)?;
        old.push_str(&normalized);
    } else if !normalized.is_empty() {
        emit(out, StudyToken::Text(normalized))?;
    }
    Ok(())
}
pub fn target(base: &str, href: &str, owner: &str, kind: &ActivityKind) -> Result<LinkTarget> {
    inert(href, URL_LIMIT)?;
    let base = Url::parse(base).map_err(|_| UnknownReason::ForeignEvidence)?;
    let safe = moodle::clean_url(base.as_str(), href).ok_or(UnknownReason::UnsupportedSyntax)?;
    limit(safe.len(), URL_LIMIT)?;
    let mut url = Url::parse(&safe).map_err(|_| UnknownReason::UnsupportedSyntax)?;
    let fragment = url.fragment().map(str::to_owned);
    if let Some(s) = &fragment {
        inert(s, ID_LIMIT)?;
    }
    url.set_fragment(None);
    let endpoint = match kind {
        ActivityKind::Page => "/mod/page/view.php",
        ActivityKind::Assignment => "/mod/assign/view.php",
        ActivityKind::Folder => "/mod/folder/view.php",
        ActivityKind::Resource => "/mod/resource/view.php",
        _ => "",
    };
    let ids: Vec<_> = url
        .query_pairs()
        .filter(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())
        .collect();
    let course = owner
        .split(":course:")
        .nth(1)
        .and_then(|s| s.split(':').next())
        .unwrap_or("");
    let qualified = url.origin() == base.origin()
        && !endpoint.is_empty()
        && url.path() == endpoint
        && ids.len() == 1
        && !ids[0].is_empty()
        && ids[0].bytes().all(|b| b.is_ascii_digit())
        && owner
            == format!(
                "moodle:{}:course:{course}:cm:{}",
                url.origin().ascii_serialization(),
                ids[0]
            );
    if qualified {
        let pairs: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| k != "forceview")
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        url.set_query(None);
        url.query_pairs_mut().extend_pairs(pairs);
        Ok(LinkTarget::Moodle {
            owner_id: owner.into(),
            endpoint: url.into(),
            fragment,
        })
    } else {
        Ok(LinkTarget::Web {
            url_without_fragment: url.into(),
            fragment,
        })
    }
}
fn validate_target(t: &LinkTarget) -> Result<()> {
    let (url, fragment) = match t {
        LinkTarget::Web {
            url_without_fragment,
            fragment,
        } => (url_without_fragment, fragment),
        LinkTarget::Moodle {
            endpoint, fragment, ..
        } => (endpoint, fragment),
    };
    inert(url, URL_LIMIT)?;
    if let Some(f) = fragment {
        inert(f, ID_LIMIT)?;
    }
    let u = Url::parse(url).map_err(|_| UnknownReason::CorruptHistory)?;
    if u.fragment().is_some() {
        return Err(UnknownReason::CorruptHistory);
    }
    target(url, url, "", &ActivityKind::Label)?;
    if let LinkTarget::Moodle { owner_id, .. } = t {
        inert(owner_id, ID_LIMIT)?;
        let kind = match u.path() {
            "/mod/page/view.php" => ActivityKind::Page,
            "/mod/assign/view.php" => ActivityKind::Assignment,
            "/mod/folder/view.php" => ActivityKind::Folder,
            "/mod/resource/view.php" => ActivityKind::Resource,
            _ => return Err(UnknownReason::ForeignEvidence),
        };
        let mut independently = target(url, url, owner_id, &kind)?;
        if let LinkTarget::Moodle { fragment: f, .. } = &mut independently {
            *f = fragment.clone();
        }
        if &independently != t {
            return Err(UnknownReason::ForeignEvidence);
        }
    }
    Ok(())
}
fn target_bytes(t: &LinkTarget) -> usize {
    match t {
        LinkTarget::Web {
            url_without_fragment,
            fragment,
        } => url_without_fragment.len() + fragment.as_ref().map_or(0, String::len),
        LinkTarget::Moodle {
            owner_id,
            endpoint,
            fragment,
        } => owner_id.len() + endpoint.len() + fragment.as_ref().map_or(0, String::len),
    }
}
fn language(el: ElementRef<'_>) -> Result<Option<String>> {
    let mut declarations = BTreeSet::new();
    for e in std::iter::once(el).chain(el.child_elements().filter(|e| e.value().name() == "code")) {
        for s in e.attr("lang").into_iter().chain(
            e.value()
                .classes()
                .filter_map(|c| c.strip_prefix("language-")),
        ) {
            inert(s, LANGUAGE_LIMIT)?;
            if s.is_empty() {
                return Err(UnknownReason::UnsupportedSyntax);
            }
            declarations.insert(s.to_owned());
        }
    }
    if declarations.len() > 1 {
        Err(UnknownReason::UnsupportedSyntax)
    } else {
        Ok(declarations.into_iter().next())
    }
}
fn numbered(el: ElementRef<'_>) -> Option<u32> {
    if el.value().name() != "div" {
        return None;
    }
    let first = el
        .children()
        .find(|n| !matches!(n.value(), Node::Text(t) if t.trim().is_empty()))?;
    let Node::Text(t) = first.value() else {
        return None;
    };
    let (s, _) = t.trim_start().split_once('.')?;
    (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .then(|| s.parse().ok())
        .flatten()
}
fn walk(
    el: ElementRef<'_>,
    base: &str,
    owner: &str,
    kind: &ActivityKind,
    out: &mut Vec<StudyToken>,
    depth: usize,
) -> Result<()> {
    limit(depth, DEPTH_LIMIT)?;
    let mut list = None;
    for node in el.children() {
        if let Some(e) = ElementRef::wrap(node) {
            if let Some(n) = numbered(e) {
                if list.is_none_or(|(_, next)| next != n) {
                    if let Some((start, _)) = list {
                        emit(out, StudyToken::End(StudyTag::OrderedList(start)))?;
                    }
                    emit(out, StudyToken::Start(StudyTag::OrderedList(n)))?;
                    list = Some((n, n));
                }
                emit(out, StudyToken::Start(StudyTag::ListItem))?;
                let mut body = Vec::new();
                walk(e, base, owner, kind, &mut body, depth + 1)?;
                if let Some(StudyToken::Text(s)) = body.first_mut() {
                    *s = s
                        .trim_start()
                        .strip_prefix(&format!("{n}."))
                        .unwrap_or(s)
                        .trim_start()
                        .into();
                }
                for t in body {
                    emit(out, t)?;
                }
                emit(out, StudyToken::End(StudyTag::ListItem))?;
                list = Some((
                    list.unwrap().0,
                    n.checked_add(1).ok_or(UnknownReason::UnsupportedSyntax)?,
                ));
                continue;
            }
            if let Some((start, _)) = list.take() {
                emit(out, StudyToken::End(StudyTag::OrderedList(start)))?;
            }
            visit(e, base, owner, kind, out, depth + 1)?;
        } else if let Node::Text(s) = node.value() {
            if list.is_some() && s.trim().is_empty() {
                continue;
            }
            if let Some((start, _)) = list.take() {
                emit(out, StudyToken::End(StudyTag::OrderedList(start)))?;
            }
            ordinary(out, s)?;
        }
    }
    if let Some((start, _)) = list {
        emit(out, StudyToken::End(StudyTag::OrderedList(start)))?;
    }
    Ok(())
}
fn visit(
    el: ElementRef<'_>,
    base: &str,
    owner: &str,
    kind: &ActivityKind,
    out: &mut Vec<StudyToken>,
    depth: usize,
) -> Result<()> {
    limit(depth, DEPTH_LIMIT)?;
    let name = el.value().name();
    if matches!(
        name,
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
    if name == "img"
        && el
            .attr("src")
            .is_some_and(|src| src.contains("theme/image.php"))
    {
        return Ok(());
    }
    for (a, value) in el.value().attrs() {
        if (name == "a" && matches!(a, "target" | "rel"))
            || (a == "dir" && value == "ltr")
            || (name == "table" && a == "border")
            || (matches!(name, "th" | "td") && a == "align")
        {
            continue;
        }
        if !matches!(
            a,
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
    if name == "a"
        && el
            .attr("href")
            .is_some_and(|h| moodle::clean_url(base, h).is_none())
    {
        return Ok(());
    }
    if let Some(id) = el
        .attr("id")
        .or_else(|| if name == "a" { el.attr("name") } else { None })
    {
        inert(id, ID_LIMIT)?;
        if id.is_empty() {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        emit(out, StudyToken::Anchor { id: id.into() })?;
    }
    if matches!(name, "pre" | "code" | "tt") {
        let language = language(el)?;
        for child in el.descendent_elements().skip(1) {
            if !matches!(
                child.value().name(),
                "code" | "tt" | "span" | "em" | "strong" | "b" | "i"
            ) || child
                .value()
                .attrs()
                .any(|(a, _)| !matches!(a, "class" | "style" | "lang"))
                || (child.value().name() != "code"
                    && (child.attr("lang").is_some()
                        || child.value().classes().any(|c| c.starts_with("language-"))))
            {
                return Err(UnknownReason::UnsupportedSyntax);
            }
        }
        let mut text = String::new();
        for s in el.text() {
            limit(
                text.len()
                    .checked_add(s.len())
                    .ok_or(UnknownReason::ResourceLimit)?,
                STRING_LIMIT,
            )?;
            text.try_reserve(s.len())
                .map_err(|_| UnknownReason::ResourceLimit)?;
            text.push_str(s);
        }
        return emit(
            out,
            StudyToken::Code {
                block: name == "pre",
                language,
                text,
            },
        );
    }
    if name == "iframe" {
        let u = Url::parse(el.attr("src").ok_or(UnknownReason::UnsupportedSyntax)?)
            .map_err(|_| UnknownReason::UnsupportedSyntax)?;
        if u.host_str() != Some("www.youtube.com") || u.path() != "/embed/videoseries" {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        let lists: Vec<_> = u
            .query_pairs()
            .filter(|(k, _)| k == "list")
            .map(|(_, v)| v.into_owned())
            .collect();
        if lists.len() != 1 {
            return Err(UnknownReason::UnsupportedSyntax);
        }
        let mut url = Url::parse("https://www.youtube.com/playlist").unwrap();
        url.query_pairs_mut().append_pair("list", &lists[0]);
        emit(
            out,
            StudyToken::LinkStart(target(base, url.as_str(), owner, kind)?),
        )?;
        ordinary(out, el.attr("title").unwrap_or("YouTube playlist"))?;
        return emit(out, StudyToken::LinkEnd);
    }
    if name == "img" {
        let src = el.attr("src").ok_or(UnknownReason::UnsupportedSyntax)?;
        if src.contains("theme/image.php") {
            return Ok(());
        }
        let alt = el.attr("alt").unwrap_or("");
        limit(alt.len(), STRING_LIMIT)?;
        return emit(
            out,
            StudyToken::Image {
                target: target(base, src, owner, kind)?,
                alt: alt.into(),
            },
        );
    }
    if name == "a" {
        if let Some(h) = el.attr("href") {
            emit(out, StudyToken::LinkStart(target(base, h, owner, kind)?))?;
            walk(el, base, owner, kind, out, depth)?;
            return emit(out, StudyToken::LinkEnd);
        }
    }
    let number = |a: &str| -> Result<u32> {
        let n = el
            .attr(a)
            .unwrap_or("1")
            .parse()
            .map_err(|_| UnknownReason::UnsupportedSyntax)?;
        if n == 0 {
            Err(UnknownReason::UnsupportedSyntax)
        } else {
            Ok(n)
        }
    };
    let tag = match name {
        "p" => Some(StudyTag::Paragraph),
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            Some(StudyTag::Heading(name.as_bytes()[1] - b'0'))
        }
        "blockquote" => Some(StudyTag::Quote),
        "ul" => Some(StudyTag::UnorderedList),
        "ol" => Some(StudyTag::OrderedList(number("start")?)),
        "li" => Some(StudyTag::ListItem),
        "dl" => Some(StudyTag::DefinitionList),
        "dt" => Some(StudyTag::DefinitionTerm),
        "dd" => Some(StudyTag::DefinitionDescription),
        "table" => Some(StudyTag::Table),
        "tr" => Some(StudyTag::Row),
        "td" => Some(StudyTag::Cell {
            rowspan: number("rowspan")?,
            colspan: number("colspan")?,
        }),
        "th" => Some(StudyTag::HeaderCell {
            rowspan: number("rowspan")?,
            colspan: number("colspan")?,
        }),
        "br" => Some(StudyTag::Break),
        "hr" => Some(StudyTag::Rule),
        "del" => Some(StudyTag::Deleted),
        "html" | "div" | "span" | "em" | "strong" | "b" | "i" | "a" | "thead" | "tbody" => None,
        _ => return Err(UnknownReason::UnsupportedSyntax),
    };
    if let Some(t) = &tag {
        emit(out, StudyToken::Start(t.clone()))?;
    }
    walk(el, base, owner, kind, out, depth)?;
    if let Some(t) = tag {
        emit(out, StudyToken::End(t))?;
    }
    Ok(())
}
fn payload(html: &str, base: &str, owner: &str, kind: &ActivityKind) -> Result<Vec<StudyToken>> {
    limit(html.len(), INPUT_LIMIT)?;
    if html.contains('\0') {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    let dom = Html::parse_fragment(html);
    if !dom.errors.is_empty() {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    for node in dom.root_element().descendants() {
        limit(node.ancestors().count().saturating_sub(2), DEPTH_LIMIT)?;
    }
    let mut tokens = Vec::new();
    walk(dom.root_element(), base, owner, kind, &mut tokens, 0)?;
    for i in 0..tokens.len() {
        let left = i == 0 || matches!(tokens[i - 1], StudyToken::Start(_) | StudyToken::End(_));
        let right = i + 1 == tokens.len()
            || matches!(tokens[i + 1], StudyToken::Start(_) | StudyToken::End(_));
        if let StudyToken::Text(s) = &mut tokens[i] {
            let leading = !left && s.starts_with(' ');
            let trailing = !right && s.ends_with(' ');
            *s = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if leading {
                s.insert(0, ' ');
            }
            if trailing {
                s.push(' ');
            }
        }
    }
    tokens.retain(|t| !matches!(t,StudyToken::Text(s) if s.is_empty()));
    Ok(tokens)
}
pub fn observe_note(input: NoteInput<'_>, authority: bool) -> Projection {
    if !authority {
        return Projection::Unknown(UnknownReason::IncompleteContent);
    }
    let collect = || -> Result<StudyObservation> {
        let (owner, kind) = match &input {
            NoteInput::Root(c) => (&c.source.id, SemanticKind::Root),
            NoteInput::Activity(a) => (&a.source.id, SemanticKind::Activity),
        };
        inert(owner, ID_LIMIT)?;
        let mut total = 0usize;
        let mut blocks = 0usize;
        let mut budget = |s: &str| -> Result<()> {
            limit(s.len(), INPUT_LIMIT)?;
            total = total
                .checked_add(s.len())
                .ok_or(UnknownReason::ResourceLimit)?;
            limit(total, INPUT_LIMIT)?;
            blocks = blocks.checked_add(1).ok_or(UnknownReason::ResourceLimit)?;
            limit(blocks, BLOCK_LIMIT)
        };
        match &input {
            NoteInput::Root(c) => {
                for s in &c.sections {
                    budget(&s.summary_html)?;
                    for a in &s.activities {
                        budget(&a.inline_html)?;
                    }
                }
            }
            NoteInput::Activity(a) => budget(
                a.detail_html
                    .as_deref()
                    .ok_or(UnknownReason::IncompleteContent)?,
            )?,
        }
        let mut o = StudyObservation {
            owner_source_id: owner.into(),
            kind,
            blocks: BTreeMap::new(),
            organisation: Vec::new(),
        };
        let mut add = |id: &str,
                       source_kind: SourceKind,
                       surface: Surface,
                       html: &str,
                       base: &str,
                       ak: &ActivityKind,
                       generated: bool|
         -> Result<()> {
            inert(id, ID_LIMIT)?;
            limit(o.blocks.len() + 1, BLOCK_LIMIT)?;
            let block = StudyBlock {
                source_id: id.into(),
                source_kind,
                surface,
                generated_target: if generated {
                    Some(target(base, base, id, ak)?)
                } else {
                    None
                },
                payload: payload(html, base, id, ak)?,
            };
            if o.blocks
                .insert(format!("{id}:{}", surface.suffix()), block)
                .is_some()
            {
                return Err(UnknownReason::CorruptHistory);
            }
            Ok(())
        };
        match input {
            NoteInput::Root(c) => {
                o.organisation.push(OrganisationBlock {
                    source_id: owner.into(),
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
                    o.organisation.push(OrganisationBlock {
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
                        o.organisation.push(OrganisationBlock {
                            source_id: a.source.id.clone(),
                            title: a.title.clone(),
                            section_id: Some(s.source.id.clone()),
                            position: j as u32,
                        });
                    }
                }
            }
            NoteInput::Activity(a) => {
                add(
                    &a.source.id,
                    SourceKind::Activity(a.kind.clone()),
                    Surface::ActivityDetail,
                    a.detail_html
                        .as_deref()
                        .ok_or(UnknownReason::IncompleteContent)?,
                    &a.source.url,
                    &a.kind,
                    false,
                )?;
                o.organisation.push(OrganisationBlock {
                    source_id: owner.into(),
                    title: a.title.clone(),
                    section_id: None,
                    position: 0,
                });
            }
        }
        validate(&o)?;
        Ok(o)
    };
    match collect() {
        Ok(o) => Projection::Known(o),
        Err(r) => Projection::Unknown(r),
    }
}
pub fn validate(o: &StudyObservation) -> Result<()> {
    inert(&o.owner_source_id, ID_LIMIT)?;
    limit(o.blocks.len(), BLOCK_LIMIT)?;
    let mut count = o.organisation.len();
    limit(count, TOKEN_LIMIT)?;
    let mut bytes = o.owner_source_id.len();
    let mut add_bytes = |n: usize| -> Result<()> {
        bytes = bytes.checked_add(n).ok_or(UnknownReason::ResourceLimit)?;
        limit(bytes, SIDECAR_LIMIT)
    };
    let mut org_ids = BTreeSet::new();
    for r in &o.organisation {
        inert(&r.source_id, ID_LIMIT)?;
        limit(r.title.len(), STRING_LIMIT)?;
        add_bytes(r.source_id.len())?;
        add_bytes(r.title.len())?;
        if r.source_id != o.owner_source_id
            && !r.source_id.starts_with(&format!("{}:", o.owner_source_id))
        {
            return Err(UnknownReason::ForeignEvidence);
        }
        if !org_ids.insert(&r.source_id) {
            return Err(UnknownReason::CorruptHistory);
        }
        if let Some(id) = &r.section_id {
            inert(id, ID_LIMIT)?;
            add_bytes(id.len())?;
        }
    }
    for (key, b) in &o.blocks {
        inert(&b.source_id, ID_LIMIT)?;
        add_bytes(key.len())?;
        add_bytes(b.source_id.len())?;
        if key != &format!("{}:{}", b.source_id, b.surface.suffix())
            || (b.source_id != o.owner_source_id
                && !b.source_id.starts_with(&format!("{}:", o.owner_source_id)))
        {
            return Err(UnknownReason::ForeignEvidence);
        }
        if !matches!(
            (&o.kind, &b.surface, &b.source_kind),
            (
                SemanticKind::Root,
                Surface::SectionSummary,
                SourceKind::Section
            ) | (
                SemanticKind::Root,
                Surface::ActivityInline,
                SourceKind::Activity(_)
            ) | (
                SemanticKind::Activity,
                Surface::ActivityDetail,
                SourceKind::Activity(_)
            )
        ) {
            return Err(UnknownReason::ForeignEvidence);
        }
        count = count
            .checked_add(b.payload.len())
            .ok_or(UnknownReason::ResourceLimit)?;
        limit(count, TOKEN_LIMIT)?;
        let mut stack = Vec::new();
        for t in &b.payload {
            match t {
                StudyToken::Start(t) => {
                    validate_tag(t)?;
                    stack.push(Some(t));
                    limit(stack.len(), DEPTH_LIMIT)?;
                }
                StudyToken::End(t) => {
                    if stack.pop() != Some(Some(t)) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::LinkStart(t) => {
                    validate_target(t)?;
                    add_bytes(target_bytes(t))?;
                    stack.push(None);
                    limit(stack.len(), DEPTH_LIMIT)?;
                }
                StudyToken::LinkEnd => {
                    if stack.pop() != Some(None) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::Text(s) => {
                    limit(s.len(), STRING_LIMIT)?;
                    add_bytes(s.len())?;
                    if s.contains('\0') {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::Code { text, language, .. } => {
                    limit(text.len(), STRING_LIMIT)?;
                    add_bytes(text.len())?;
                    if let Some(l) = language {
                        inert(l, LANGUAGE_LIMIT)?;
                        add_bytes(l.len())?;
                        if l.is_empty() {
                            return Err(UnknownReason::CorruptHistory);
                        }
                    }
                }
                StudyToken::Anchor { id } => {
                    inert(id, ID_LIMIT)?;
                    add_bytes(id.len())?;
                    if id.is_empty() {
                        return Err(UnknownReason::CorruptHistory);
                    }
                }
                StudyToken::Image { target, alt } => {
                    validate_target(target)?;
                    limit(alt.len(), STRING_LIMIT)?;
                    add_bytes(target_bytes(target))?;
                    add_bytes(alt.len())?;
                }
            }
        }
        if !stack.is_empty() {
            return Err(UnknownReason::CorruptHistory);
        }
        if let Some(t) = &b.generated_target {
            validate_target(t)?;
            add_bytes(target_bytes(t))?;
        }
    }
    Ok(())
}
fn validate_tag(t: &StudyTag) -> Result<()> {
    if matches!(t,StudyTag::Heading(n) if !(1..=6).contains(n))
        || matches!(
            t,
            StudyTag::Cell { rowspan: 0, .. }
                | StudyTag::Cell { colspan: 0, .. }
                | StudyTag::HeaderCell { rowspan: 0, .. }
                | StudyTag::HeaderCell { colspan: 0, .. }
        )
    {
        Err(UnknownReason::CorruptHistory)
    } else {
        Ok(())
    }
}
pub fn compare_known(old: &StudyObservation, new: &StudyObservation) -> ContentComparison {
    let result = || -> Result<bool> {
        validate(old)?;
        validate(new)?;
        if old.owner_source_id != new.owner_source_id || old.kind != new.kind {
            return Err(UnknownReason::ForeignEvidence);
        }
        Ok(old.blocks.len() == new.blocks.len()
            && old.blocks.iter().all(|(key, b)| {
                new.blocks.get(key).is_some_and(|n| {
                    b.surface == n.surface
                        && b.generated_target == n.generated_target
                        && b.payload == n.payload
                })
            }))
    };
    match result() {
        Ok(true) => ContentComparison::Same,
        Ok(false) => ContentComparison::Changed,
        Err(reason) => ContentComparison::Unknown { reason },
    }
}

fn anchor<'a>(line: &'a str, prefix: &str) -> Option<&'a str> {
    let n = line
        .strip_prefix("<a id=\"")?
        .strip_suffix("\"></a>")?
        .strip_prefix(prefix)?;
    (!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).then_some(n)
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
    limit(
        bytes.len(),
        if historical.is_some() {
            SIDECAR_LIMIT
        } else {
            INPUT_LIMIT
        },
    )?;
    inert(owner, ID_LIMIT)?;
    if let Some(p) = historical {
        if p.bytes != bytes || p.observation.owner_source_id != owner || p.observation.kind != kind
        {
            return Err(UnknownReason::ForeignEvidence);
        }
        return Ok(LegacyEvidence {
            retained: BTreeMap::new(),
            complete: Some(p.observation.clone()),
            gaps: Vec::new(),
        });
    }
    if bytes.is_empty() {
        return Err(UnknownReason::MissingHistory);
    }
    let md = std::str::from_utf8(bytes).map_err(|_| UnknownReason::CorruptHistory)?;
    if md.contains('\0') {
        return Err(UnknownReason::CorruptHistory);
    }
    let mut retained = BTreeMap::new();
    let mut reason = UnknownReason::LostAttributes;
    let mut insert = |key: String, token: StudyToken, max: usize| -> Result<()> {
        limit(retained.len() + 1, max)?;
        retained.insert(key, vec![token]);
        Ok(())
    };
    match kind {
        SemanticKind::Binary => return Err(UnknownReason::UnsupportedSyntax),
        SemanticKind::Activity => {
            let mut lines = md.lines();
            let cm = anchor(lines.next().ok_or(UnknownReason::MissingHistory)?, "cm-")
                .ok_or(UnknownReason::UnsupportedSyntax)?;
            if !owner.ends_with(&format!(":cm:{cm}")) {
                return Err(UnknownReason::ForeignEvidence);
            }
            if lines.next() != Some("") || !lines.next().is_some_and(|s| s.starts_with("# ")) {
                return Err(UnknownReason::UnsupportedSyntax);
            }
            let body = lines.collect::<Vec<_>>().join("\n");
            let (mut p, mut code) = (0, 0);
            for part in body.split("\n\n") {
                let s = part.trim();
                if s.is_empty() {
                    continue;
                }
                limit(s.len(), STRING_LIMIT)?;
                if let Some(text) = s
                    .strip_prefix("```\n")
                    .and_then(|s| s.strip_suffix("\n```"))
                {
                    insert(
                        format!("{owner}:detail/code:{code}"),
                        StudyToken::Code {
                            block: true,
                            language: None,
                            text: text.into(),
                        },
                        TOKEN_LIMIT,
                    )?;
                    code += 1;
                } else if s.starts_with('#') && s.lines().count() == 1 {
                    // Historical heading IDs are absent, not known absent.
                } else if plain(s) {
                    insert(
                        format!("{owner}:detail/p:{p}"),
                        StudyToken::Text(s.split_whitespace().collect::<Vec<_>>().join(" ")),
                        TOKEN_LIMIT,
                    )?;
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
            let mut body_key = None;
            let mut paragraph = 0;
            while let Some(line) = lines.next() {
                if line.is_empty() {
                    continue;
                }
                if let Some(id) = anchor(line, "section-") {
                    if !seen.insert(format!("section:{id}")) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                    if lines.next() != Some("")
                        || !lines.next().is_some_and(|s| s.starts_with("## "))
                    {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    section = true;
                    body_key = Some(format!("{owner}:section:{id}:summary"));
                    paragraph = 0;
                } else if let Some(id) = anchor(line, "cm-") {
                    if !section || !seen.insert(format!("cm:{id}")) {
                        return Err(UnknownReason::CorruptHistory);
                    }
                    if lines.next() != Some("") {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    let (_, href) = lines
                        .next()
                        .and_then(|s| s.strip_prefix("### ["))
                        .and_then(|s| s.rsplit_once("]("))
                        .ok_or(UnknownReason::UnsupportedSyntax)?;
                    let href = href
                        .strip_suffix(')')
                        .ok_or(UnknownReason::UnsupportedSyntax)?;
                    let u = Url::parse(href).map_err(|_| UnknownReason::UnsupportedSyntax)?;
                    if u.host_str() == Some("moodle.vut.cz") {
                        return Err(UnknownReason::UnsupportedSyntax);
                    }
                    insert(
                        format!("{owner}:cm:{id}:inline/target"),
                        StudyToken::LinkStart(target(href, href, "", &ActivityKind::Label)?),
                        BLOCK_LIMIT,
                    )?;
                    reason = UnknownReason::AmbiguousAuthorship;
                    body_key = Some(format!("{owner}:cm:{id}:inline"));
                    paragraph = 0;
                } else if plain(line) {
                    let key = body_key.as_ref().ok_or(UnknownReason::UnsupportedSyntax)?;
                    let mut text = line.to_owned();
                    while lines.peek().is_some_and(|s| !s.is_empty() && plain(s)) {
                        let next = lines.next().unwrap();
                        limit(
                            text.len()
                                .checked_add(next.len() + 1)
                                .ok_or(UnknownReason::ResourceLimit)?,
                            STRING_LIMIT,
                        )?;
                        text.push(' ');
                        text.push_str(next);
                    }
                    limit(text.len(), STRING_LIMIT)?;
                    insert(
                        format!("{key}/p:{paragraph}"),
                        StudyToken::Text(text.split_whitespace().collect::<Vec<_>>().join(" ")),
                        BLOCK_LIMIT,
                    )?;
                    paragraph += 1;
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
        gaps: vec![reason],
    })
}
pub fn compare_legacy(old: &LegacyEvidence, new: &StudyObservation) -> ContentComparison {
    if let Err(reason) = validate(new) {
        return ContentComparison::Unknown { reason };
    }
    if let Some(o) = &old.complete {
        return compare_known(o, new);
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
                if t.is_some_and(|t| tokens.as_slice() != [StudyToken::LinkStart(t.clone())]) {
                    return ContentComparison::Changed;
                }
            }
        } else if let Some((key, n)) = slot.rsplit_once("/p:") {
            if let (Some(b), Ok(n)) = (new.blocks.get(key), n.parse::<usize>()) {
                let mut paragraphs = Vec::new();
                let (mut inside, mut simple, mut text) = (false, true, String::new());
                for t in &b.payload {
                    match t {
                        StudyToken::Start(StudyTag::Paragraph) => {
                            inside = true;
                            simple = true;
                            text.clear();
                        }
                        StudyToken::End(StudyTag::Paragraph) => {
                            paragraphs.push(if simple { Some(text.clone()) } else { None });
                            inside = false;
                        }
                        StudyToken::Text(s) if inside => text.push_str(s),
                        StudyToken::Anchor { .. } if inside => {}
                        _ if inside => simple = false,
                        _ => {}
                    }
                }
                if let Some(Some(text)) = paragraphs.get(n) {
                    if tokens.as_slice() != [StudyToken::Text(text.clone())] {
                        return ContentComparison::Changed;
                    }
                }
            }
        } else if let Some((key, n)) = slot.rsplit_once("/code:") {
            if let (Some(b), Ok(n)) = (new.blocks.get(key), n.parse::<usize>()) {
                if let (Some(StudyToken::Code { text, .. }), [StudyToken::Code { text: old, .. }]) = (
                    b.payload
                        .iter()
                        .filter(|t| matches!(t, StudyToken::Code { block: true, .. }))
                        .nth(n),
                    tokens.as_slice(),
                ) {
                    if text.trim_end_matches('\n') != old.trim_end_matches('\n') {
                        return ContentComparison::Changed;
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

fn put(t: &mut InlineTable, key: &str, v: impl Into<Value>) {
    t.insert(key, v.into());
}
fn encode_target(target: &LinkTarget) -> Value {
    let mut t = InlineTable::new();
    let fragment = match target {
        LinkTarget::Web {
            url_without_fragment,
            fragment,
        } => {
            put(&mut t, "tag", "web");
            put(
                &mut t,
                "url_without_fragment",
                url_without_fragment.as_str(),
            );
            fragment
        }
        LinkTarget::Moodle {
            owner_id,
            endpoint,
            fragment,
        } => {
            put(&mut t, "tag", "moodle");
            put(&mut t, "owner_id", owner_id.as_str());
            put(&mut t, "endpoint", endpoint.as_str());
            fragment
        }
    };
    if let Some(f) = fragment {
        put(&mut t, "fragment", f.as_str());
    }
    Value::InlineTable(t)
}
fn encode_tag(tag: &StudyTag, t: &mut InlineTable) {
    let name = match tag {
        StudyTag::Paragraph => "paragraph",
        StudyTag::Heading(n) => {
            put(t, "level", i64::from(*n));
            "heading"
        }
        StudyTag::Quote => "quote",
        StudyTag::UnorderedList => "unordered-list",
        StudyTag::OrderedList(n) => {
            put(t, "start", i64::from(*n));
            "ordered-list"
        }
        StudyTag::ListItem => "list-item",
        StudyTag::DefinitionList => "definition-list",
        StudyTag::DefinitionTerm => "definition-term",
        StudyTag::DefinitionDescription => "definition-description",
        StudyTag::Table => "table",
        StudyTag::Row => "row",
        StudyTag::Cell { rowspan, colspan } | StudyTag::HeaderCell { rowspan, colspan } => {
            put(t, "rowspan", i64::from(*rowspan));
            put(t, "colspan", i64::from(*colspan));
            if matches!(tag, StudyTag::Cell { .. }) {
                "cell"
            } else {
                "header-cell"
            }
        }
        StudyTag::Break => "break",
        StudyTag::Rule => "rule",
        StudyTag::Deleted => "deleted",
    };
    put(t, "tag", name);
}
fn encode_token(token: &StudyToken) -> Value {
    let mut t = InlineTable::new();
    let name = match token {
        StudyToken::Start(tag) | StudyToken::End(tag) => {
            encode_tag(tag, &mut t);
            if matches!(token, StudyToken::Start(_)) {
                "start"
            } else {
                "end"
            }
        }
        StudyToken::Text(s) => {
            put(&mut t, "text", s.as_str());
            "text"
        }
        StudyToken::Code {
            block,
            language,
            text,
        } => {
            put(&mut t, "block", *block);
            put(&mut t, "text", text.as_str());
            if let Some(l) = language {
                put(&mut t, "language", l.as_str());
            }
            "code"
        }
        StudyToken::Anchor { id } => {
            put(&mut t, "id", id.as_str());
            "anchor"
        }
        StudyToken::LinkStart(target) => {
            put(&mut t, "target", encode_target(target));
            "link-start"
        }
        StudyToken::LinkEnd => "link-end",
        StudyToken::Image { target, alt } => {
            put(&mut t, "target", encode_target(target));
            put(&mut t, "alt", alt.as_str());
            "image"
        }
    };
    put(&mut t, "type", name);
    Value::InlineTable(t)
}
fn source_name(s: &SourceKind) -> &'static str {
    match s {
        SourceKind::Course => "course",
        SourceKind::Section => "section",
        SourceKind::Activity(k) => match k {
            ActivityKind::Page => "page",
            ActivityKind::Assignment => "assignment",
            ActivityKind::Folder => "folder",
            ActivityKind::Resource => "resource",
            ActivityKind::LinkOnly => "link-only",
            ActivityKind::Label => "label",
        },
    }
}
fn valid_ref(s: &str) -> bool {
    s.strip_prefix("version:")
        .or_else(|| s.strip_prefix("candidate:candidate-"))
        .is_some_and(|n| n.parse::<usize>().is_ok_and(|n| n > 0))
}
pub fn encode_observation(
    o: &StudyObservation,
    artifact: &str,
    publication: &str,
) -> Result<Vec<u8>> {
    validate(o)?;
    inert(artifact, ID_LIMIT)?;
    if !valid_ref(publication) {
        return Err(UnknownReason::ForeignEvidence);
    }
    let mut d = DocumentMut::new();
    for (k, v) in [
        ("format", FORMAT),
        ("artifact_id", artifact),
        ("owner_source_id", o.owner_source_id.as_str()),
        ("semantic_kind", o.kind.name()),
        ("publication_ref", publication),
    ] {
        d[k] = value(v);
    }
    let mut organisation = ArrayOfTables::new();
    for r in &o.organisation {
        let mut t = Table::new();
        t["source_id"] = value(&r.source_id);
        t["title"] = value(&r.title);
        t["position"] = value(i64::from(r.position));
        if let Some(s) = &r.section_id {
            t["section_id"] = value(s);
        }
        organisation.push(t);
    }
    d["organisation"] = if organisation.is_empty() {
        value(Array::new())
    } else {
        Item::ArrayOfTables(organisation)
    };
    let mut blocks = ArrayOfTables::new();
    for (key, b) in &o.blocks {
        let mut t = Table::new();
        for (k, v) in [
            ("key", key.as_str()),
            ("source_id", b.source_id.as_str()),
            ("source_kind", source_name(&b.source_kind)),
            ("surface", b.surface.name()),
        ] {
            t[k] = value(v);
        }
        if let Some(target) = &b.generated_target {
            t["generated_target"] = Item::Value(encode_target(target));
        }
        let mut tokens = Array::new();
        for token in &b.payload {
            tokens.push(encode_token(token));
        }
        t["tokens"] = value(tokens);
        blocks.push(t);
    }
    d["blocks"] = if blocks.is_empty() {
        value(Array::new())
    } else {
        Item::ArrayOfTables(blocks)
    };
    struct BoundedText(String);
    impl std::fmt::Write for BoundedText {
        fn write_str(&mut self, s: &str) -> std::fmt::Result {
            if self
                .0
                .len()
                .checked_add(s.len())
                .is_none_or(|n| n > SIDECAR_LIMIT)
            {
                return Err(std::fmt::Error);
            }
            self.0.try_reserve(s.len()).map_err(|_| std::fmt::Error)?;
            self.0.push_str(s);
            Ok(())
        }
    }
    let mut output = BoundedText(String::new());
    std::fmt::write(&mut output, format_args!("{d}")).map_err(|_| UnknownReason::ResourceLimit)?;
    Ok(output.0.into_bytes())
}
fn string<'a>(t: &'a dyn toml_edit::TableLike, k: &str) -> Result<&'a str> {
    t.get(k)
        .and_then(Item::as_str)
        .ok_or(UnknownReason::CorruptHistory)
}
fn optional(t: &dyn toml_edit::TableLike, k: &str) -> Result<Option<String>> {
    t.get(k)
        .map(|i| {
            i.as_str()
                .map(str::to_owned)
                .ok_or(UnknownReason::CorruptHistory)
        })
        .transpose()
}
fn integer(t: &dyn toml_edit::TableLike, k: &str) -> Result<u32> {
    t.get(k)
        .and_then(Item::as_integer)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or(UnknownReason::CorruptHistory)
}
fn table(v: &Value) -> Result<&InlineTable> {
    v.as_inline_table().ok_or(UnknownReason::CorruptHistory)
}
fn decode_target(v: &Value) -> Result<LinkTarget> {
    let t = table(v)?;
    let fragment = optional(t, "fragment")?;
    let target = match string(t, "tag")? {
        "web" => LinkTarget::Web {
            url_without_fragment: string(t, "url_without_fragment")?.into(),
            fragment,
        },
        "moodle" => LinkTarget::Moodle {
            owner_id: string(t, "owner_id")?.into(),
            endpoint: string(t, "endpoint")?.into(),
            fragment,
        },
        _ => return Err(UnknownReason::CorruptHistory),
    };
    validate_target(&target)?;
    Ok(target)
}
fn decode_tag(t: &InlineTable) -> Result<StudyTag> {
    let tag = match string(t, "tag")? {
        "paragraph" => StudyTag::Paragraph,
        "heading" => StudyTag::Heading(
            u8::try_from(integer(t, "level")?).map_err(|_| UnknownReason::CorruptHistory)?,
        ),
        "quote" => StudyTag::Quote,
        "unordered-list" => StudyTag::UnorderedList,
        "ordered-list" => StudyTag::OrderedList(integer(t, "start")?),
        "list-item" => StudyTag::ListItem,
        "definition-list" => StudyTag::DefinitionList,
        "definition-term" => StudyTag::DefinitionTerm,
        "definition-description" => StudyTag::DefinitionDescription,
        "table" => StudyTag::Table,
        "row" => StudyTag::Row,
        "cell" => StudyTag::Cell {
            rowspan: integer(t, "rowspan")?,
            colspan: integer(t, "colspan")?,
        },
        "header-cell" => StudyTag::HeaderCell {
            rowspan: integer(t, "rowspan")?,
            colspan: integer(t, "colspan")?,
        },
        "break" => StudyTag::Break,
        "rule" => StudyTag::Rule,
        "deleted" => StudyTag::Deleted,
        _ => return Err(UnknownReason::CorruptHistory),
    };
    validate_tag(&tag)?;
    Ok(tag)
}
fn decode_token(v: &Value) -> Result<StudyToken> {
    let t = table(v)?;
    let token_type = string(t, "type")?;
    let allowed: &[&str] = match token_type {
        "start" | "end" => &["type", "tag", "level", "start", "rowspan", "colspan"],
        "text" => &["type", "text"],
        "code" => &["type", "block", "language", "text"],
        "anchor" => &["type", "id"],
        "link-start" => &["type", "target"],
        "link-end" => &["type"],
        "image" => &["type", "target", "alt"],
        _ => return Err(UnknownReason::CorruptHistory),
    };
    if t.iter().any(|(key, _)| !allowed.contains(&key)) {
        return Err(UnknownReason::UnsupportedSyntax);
    }
    Ok(match string(t, "type")? {
        "start" => StudyToken::Start(decode_tag(t)?),
        "end" => StudyToken::End(decode_tag(t)?),
        "text" => StudyToken::Text(string(t, "text")?.into()),
        "code" => StudyToken::Code {
            block: t
                .get("block")
                .and_then(Value::as_bool)
                .ok_or(UnknownReason::CorruptHistory)?,
            language: optional(t, "language")?,
            text: string(t, "text")?.into(),
        },
        "anchor" => StudyToken::Anchor {
            id: string(t, "id")?.into(),
        },
        "link-start" => StudyToken::LinkStart(decode_target(
            t.get("target").ok_or(UnknownReason::CorruptHistory)?,
        )?),
        "link-end" => StudyToken::LinkEnd,
        "image" => StudyToken::Image {
            target: decode_target(t.get("target").ok_or(UnknownReason::CorruptHistory)?)?,
            alt: string(t, "alt")?.into(),
        },
        _ => return Err(UnknownReason::CorruptHistory),
    })
}
fn rows<'a>(d: &'a DocumentMut, k: &str) -> Result<Vec<&'a Table>> {
    let item = d.get(k).ok_or(UnknownReason::CorruptHistory)?;
    if item.as_array().is_some_and(Array::is_empty) {
        return Ok(Vec::new());
    }
    Ok(item
        .as_array_of_tables()
        .ok_or(UnknownReason::CorruptHistory)?
        .iter()
        .collect())
}
pub fn decode_observation(
    bytes: &[u8],
    artifact: &str,
    owner: &str,
    kind: SemanticKind,
    publication: &str,
) -> Result<StudyObservation> {
    limit(bytes.len(), SIDECAR_LIMIT)?;
    let text = std::str::from_utf8(bytes).map_err(|_| UnknownReason::CorruptHistory)?;
    let d = text
        .parse::<DocumentMut>()
        .map_err(|_| UnknownReason::CorruptHistory)?;
    if string(d.as_table(), "format")? != FORMAT {
        return Err(UnknownReason::UnsupportedFormat);
    }
    if !valid_ref(publication)
        || string(d.as_table(), "artifact_id")? != artifact
        || string(d.as_table(), "owner_source_id")? != owner
        || string(d.as_table(), "publication_ref")? != publication
        || SemanticKind::parse(string(d.as_table(), "semantic_kind")?)? != kind
    {
        return Err(UnknownReason::ForeignEvidence);
    }
    let mut o = StudyObservation {
        owner_source_id: owner.into(),
        kind,
        blocks: BTreeMap::new(),
        organisation: Vec::new(),
    };
    let org = rows(&d, "organisation")?;
    limit(org.len(), TOKEN_LIMIT)?;
    o.organisation
        .try_reserve(org.len())
        .map_err(|_| UnknownReason::ResourceLimit)?;
    for r in org {
        o.organisation.push(OrganisationBlock {
            source_id: string(r, "source_id")?.into(),
            title: string(r, "title")?.into(),
            section_id: optional(r, "section_id")?,
            position: integer(r, "position")?,
        });
    }
    let blocks = rows(&d, "blocks")?;
    limit(blocks.len(), BLOCK_LIMIT)?;
    let mut count = o.organisation.len();
    for b in blocks {
        let source_kind = match string(b, "source_kind")? {
            "course" => SourceKind::Course,
            "section" => SourceKind::Section,
            "page" => SourceKind::Activity(ActivityKind::Page),
            "assignment" => SourceKind::Activity(ActivityKind::Assignment),
            "folder" => SourceKind::Activity(ActivityKind::Folder),
            "resource" => SourceKind::Activity(ActivityKind::Resource),
            "link-only" => SourceKind::Activity(ActivityKind::LinkOnly),
            "label" => SourceKind::Activity(ActivityKind::Label),
            _ => return Err(UnknownReason::CorruptHistory),
        };
        let surface = match string(b, "surface")? {
            "section-summary" => Surface::SectionSummary,
            "activity-inline" => Surface::ActivityInline,
            "activity-detail" => Surface::ActivityDetail,
            _ => return Err(UnknownReason::CorruptHistory),
        };
        let array = b
            .get("tokens")
            .and_then(Item::as_array)
            .ok_or(UnknownReason::CorruptHistory)?;
        count = count
            .checked_add(array.len())
            .ok_or(UnknownReason::ResourceLimit)?;
        limit(count, TOKEN_LIMIT)?;
        let mut tokens = Vec::new();
        tokens
            .try_reserve(array.len())
            .map_err(|_| UnknownReason::ResourceLimit)?;
        for t in array {
            tokens.push(decode_token(t)?);
        }
        let block = StudyBlock {
            source_id: string(b, "source_id")?.into(),
            source_kind,
            surface,
            generated_target: b
                .get("generated_target")
                .map(|i| decode_target(i.as_value().ok_or(UnknownReason::CorruptHistory)?))
                .transpose()?,
            payload: tokens,
        };
        if o.blocks.insert(string(b, "key")?.into(), block).is_some() {
            return Err(UnknownReason::CorruptHistory);
        }
    }
    validate(&o)?;
    Ok(o)
}
