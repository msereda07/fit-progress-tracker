// Included (via include!) into both `prod` (crate refresh) and `probe` (tests/support/semantic_probe.rs).
// The including module must provide: `m` (the module alias), `tag_json`, and the imports of
// Activity, Course, Value, json.

pub fn dbg<T: std::fmt::Debug>(t: &T) -> String {
    format!("{t:?}")
}
fn target_json(t: &m::LinkTarget) -> Value {
    match t {
        m::LinkTarget::Web {
            url_without_fragment,
            fragment,
        } => json!({"Web": {"url_without_fragment": url_without_fragment, "fragment": fragment}}),
        m::LinkTarget::Moodle {
            owner_id,
            endpoint,
            fragment,
        } => json!({"Moodle": {"owner_id": owner_id, "endpoint": endpoint, "fragment": fragment}}),
    }
}
fn token_json(t: &m::StudyToken) -> Value {
    match t {
        m::StudyToken::Start(t) => json!({"Start": tag_json(t)}),
        m::StudyToken::End(t) => json!({"End": tag_json(t)}),
        m::StudyToken::Text(s) => json!({"Text": s}),
        m::StudyToken::Code {
            block,
            language,
            text,
        } => json!({"Code": {"block": block, "language": language, "text": text}}),
        m::StudyToken::Anchor { id } => json!({"Anchor": id}),
        m::StudyToken::LinkStart(t) => json!({"LinkStart": target_json(t)}),
        m::StudyToken::LinkEnd => json!("LinkEnd"),
        m::StudyToken::Image { target, alt } => {
            json!({"Image": {"target": target_json(target), "alt": alt}})
        }
    }
}
fn source_kind_name(k: &m::SourceKind) -> String {
    match k {
        m::SourceKind::Course => "course".into(),
        m::SourceKind::Section => "section".into(),
        m::SourceKind::Activity(a) => format!("activity:{}", crate::kind_name(a)),
    }
}
fn surface_name(s: m::Surface) -> &'static str {
    match s {
        m::Surface::SectionSummary => "section-summary",
        m::Surface::ActivityInline => "activity-inline",
        m::Surface::ActivityDetail => "activity-detail",
    }
}
fn semantic_name(k: m::SemanticKind) -> &'static str {
    match k {
        m::SemanticKind::Root => "root",
        m::SemanticKind::Activity => "activity",
        m::SemanticKind::Binary => "binary",
    }
}
pub fn obs_json(o: &m::StudyObservation) -> Value {
    let mut blocks = serde_json::Map::new();
    for (key, b) in &o.blocks {
        blocks.insert(
            key.clone(),
            json!({
                "source_id": b.source_id,
                "source_kind": source_kind_name(&b.source_kind),
                "surface": surface_name(b.surface),
                "generated_target": b.generated_target.as_ref().map(target_json),
                "payload": b.payload.iter().map(token_json).collect::<Vec<_>>(),
            }),
        );
    }
    json!({
        "owner_source_id": o.owner_source_id,
        "kind": semantic_name(o.kind),
        "blocks": Value::Object(blocks),
        "organisation": o.organisation.iter().map(|r| json!({
            "source_id": r.source_id,
            "title": r.title,
            "section_id": r.section_id,
            "position": r.position,
        })).collect::<Vec<_>>(),
    })
}
pub fn proj_json(p: &m::Projection) -> Value {
    match p {
        m::Projection::Known(o) => json!({"known": obs_json(o)}),
        m::Projection::Unknown(r) => json!({"unknown": dbg(r)}),
    }
}
pub fn cmp_json(c: &m::ContentComparison) -> Value {
    match c {
        m::ContentComparison::Same => json!({"verdict": "Same"}),
        m::ContentComparison::Changed => json!({"verdict": "Changed"}),
        m::ContentComparison::Unknown { reason } => {
            json!({"verdict": "Unknown", "reason": dbg(reason)})
        }
    }
}
pub fn legacy_json(l: &m::LegacyEvidence) -> Value {
    let mut retained = serde_json::Map::new();
    for (slot, tokens) in &l.retained {
        retained.insert(
            slot.clone(),
            Value::Array(tokens.iter().map(token_json).collect()),
        );
    }
    json!({
        "retained": Value::Object(retained),
        "complete": l.complete.as_ref().map(obs_json),
        "gaps": l.gaps.iter().map(dbg).collect::<Vec<_>>(),
    })
}
pub fn observe_activity(a: &Activity) -> m::Projection {
    m::observe_note(m::NoteInput::Activity(a), true)
}
pub fn observe_root(c: &Course) -> m::Projection {
    m::observe_note(m::NoteInput::Root(c), true)
}
/// The comparison used by tests/moodle_markdown.rs: two known observations, else the first unknown reason.
pub fn verdict(a: &m::Projection, b: &m::Projection) -> m::ContentComparison {
    match (a, b) {
        (m::Projection::Known(a), m::Projection::Known(b)) => m::compare_known(a, b),
        (m::Projection::Unknown(reason), _) | (_, m::Projection::Unknown(reason)) => {
            m::ContentComparison::Unknown { reason: *reason }
        }
    }
}
fn legacy_entry(md: Option<&str>, kind: m::SemanticKind, owner: &str, new: &m::Projection) -> Value {
    let Some(md) = md else {
        return Value::Null;
    };
    match m::project_legacy(md.as_bytes(), kind, owner, None) {
        Ok(evidence) => {
            let vs_new = match new {
                m::Projection::Known(o) => cmp_json(&m::compare_legacy(&evidence, o)),
                m::Projection::Unknown(r) => json!({"verdict": "Unknown", "reason": dbg(r)}),
            };
            json!({"evidence": legacy_json(&evidence), "vs_new": vs_new})
        }
        Err(r) => json!({"error": dbg(&r)}),
    }
}
pub fn activity_entry(a: &Activity, md: Option<&str>) -> (m::Projection, Value) {
    let p = observe_activity(a);
    let v = json!({
        "projection": proj_json(&p),
        "self_verdict": cmp_json(&verdict(&p, &p)),
        "legacy": legacy_entry(md, m::SemanticKind::Activity, &a.source.id, &p),
    });
    (p, v)
}
pub fn root_entry(c: &Course, md: Option<&str>) -> (m::Projection, Value) {
    let p = observe_root(c);
    let v = json!({
        "projection": proj_json(&p),
        "self_verdict": cmp_json(&verdict(&p, &p)),
        "legacy": legacy_entry(md, m::SemanticKind::Root, &c.source.id, &p),
    });
    (p, v)
}
fn proj_summary(p: &m::Projection) -> String {
    match p {
        m::Projection::Known(_) => "known".into(),
        m::Projection::Unknown(r) => format!("unknown:{}", dbg(r)),
    }
}
pub fn pair_entry(old: &Activity, new: &Activity, old_md: &str) -> Value {
    let po = observe_activity(old);
    let pn = observe_activity(new);
    json!({
        "old": proj_summary(&po),
        "new": proj_summary(&pn),
        "verdict": cmp_json(&verdict(&po, &pn)),
        "legacy": legacy_entry(Some(old_md), m::SemanticKind::Activity, &old.source.id, &pn),
    })
}
