//! Observations of the test-only model in tests/support/semantic_probe.rs.
use fit_progress_tracker::import::{Activity, ActivityKind, Course};
use serde_json::{Value, json};

use crate::semantic_probe as m;

fn tag_json(t: &m::StudyTag) -> Value {
    match t {
        m::StudyTag::Heading(n) => json!({"Heading": n}),
        m::StudyTag::OrderedList(n) => json!({"OrderedList": n}),
        m::StudyTag::Cell { rowspan, colspan } => json!({"Cell": {"rowspan": rowspan, "colspan": colspan}}),
        m::StudyTag::HeaderCell { rowspan, colspan } => {
            json!({"HeaderCell": {"rowspan": rowspan, "colspan": colspan}})
        }
        other => json!(format!("{other:?}")),
    }
}
fn extra(_p: &m::Projection) -> (Value, Option<Vec<u8>>) {
    (Value::Null, None)
}

include!("json_impl.rs");
include!("json_more.rs");

/// `semantic_probe`-only entry points (qualify_history, compare_binary, sidecar_budget, limits).
pub fn functions(a: &Activity, root_owner: &str, md: &str) -> Value {
    let o = match observe_activity(a) {
        m::Projection::Known(o) => o,
        other => return json!({"error": "setup", "projection": proj_json(&other)}),
    };
    let mut quals = Vec::new();
    for (name, artifact, publication, format) in [
        ("ok", "artifact-A", "version:1", "study-source-v1"),
        ("swapped-version", "artifact-A", "version:2", "study-source-v1"),
        ("foreign-artifact", "artifact-B", "version:1", "study-source-v1"),
        ("candidate-not-proof", "artifact-A", "candidate:candidate-1", "study-source-v1"),
        ("future-format", "artifact-A", "version:1", "future-v9"),
    ] {
        let q = m::qualify_history(md.as_bytes(), &o, format, artifact, publication, "artifact-A", "version:1");
        let result = match q {
            Ok(proof) => {
                let bridge = m::project_legacy(md.as_bytes(), m::SemanticKind::Activity, &a.source.id, Some(&proof));
                match bridge {
                    Ok(e) => json!({
                        "qualified": true,
                        "bridge": legacy_json(&e),
                        "vs_self": cmp_json(&m::compare_legacy(&e, &o)),
                    }),
                    Err(r) => json!({"qualified": true, "bridge_error": dbg(&r)}),
                }
            }
            Err(r) => json!({"error": dbg(&r)}),
        };
        quals.push(json!({"name": name, "artifact": artifact, "publication": publication, "format": format, "result": result}));
    }
    if let Ok(proof) = m::qualify_history(md.as_bytes(), &o, "study-source-v1", "artifact-A", "version:1", "artifact-A", "version:1") {
        let other = format!("{md}x");
        let swapped = m::project_legacy(other.as_bytes(), m::SemanticKind::Activity, &a.source.id, Some(&proof));
        quals.push(json!({"name": "different-bytes", "result": match swapped {
            Ok(_) => json!("ok"), Err(r) => json!({"error": dbg(&r)}),
        }}));
        let foreign = m::project_legacy(md.as_bytes(), m::SemanticKind::Activity, "moodle:https://moodle.vut.cz:course:1:cm:2", Some(&proof));
        quals.push(json!({"name": "different-owner", "result": match foreign {
            Ok(_) => json!("ok"), Err(r) => json!({"error": dbg(&r)}),
        }}));
        let kind = m::project_legacy(md.as_bytes(), m::SemanticKind::Root, &a.source.id, Some(&proof));
        quals.push(json!({"name": "different-kind", "result": match kind {
            Ok(_) => json!("ok"), Err(r) => json!({"error": dbg(&r)}),
        }}));
    }
    let big = vec![b' '; m::INPUT + 1];
    quals.push(json!({"name": "oversize-bytes", "result": match m::qualify_history(
        &big, &o, "study-source-v1", "artifact-A", "version:1", "artifact-A", "version:1") {
        Ok(_) => json!("ok"), Err(r) => json!({"error": dbg(&r)}),
    }}));
    let mut binary = Vec::new();
    for (name, old, new, observed) in [
        ("exact", Some(&b"PDF"[..]), &b"PDF"[..], true),
        ("change", Some(&b"PDF"[..]), &b"NEW"[..], true),
        ("missing-history", None, &b"PDF"[..], true),
        ("not-observed", Some(&b"PDF"[..]), &b"PDF"[..], false),
        ("not-observed-no-history", None, &b""[..], false),
        ("empty-vs-empty", Some(&b""[..]), &b""[..], true),
    ] {
        binary.push(json!({"name": name, "verdict": cmp_json(&m::compare_binary(old, new, observed))}));
    }
    let mut budget = Vec::new();
    for n in [m::SIDECAR - 1, m::SIDECAR, m::SIDECAR + 1] {
        for (encoded, decoded) in [(n, 0), (0, n)] {
            budget.push(json!({
                "encoded": encoded, "decoded": decoded,
                "result": match m::sidecar_budget(encoded, decoded) {
                    Ok(()) => json!("ok"), Err(r) => json!({"error": dbg(&r)}),
                },
            }));
        }
    }
    let mut v = shared_functions(&a.source.id, root_owner, md);
    v["qualify_history"] = Value::Array(quals);
    v["compare_binary"] = Value::Array(binary);
    v["sidecar_budget"] = Value::Array(budget);
    v["constants"] = json!({
        "INPUT": m::INPUT, "SIDECAR": m::SIDECAR, "STRING": m::STRING, "BLOCKS": m::BLOCKS,
        "TOKENS": m::TOKENS, "DEPTH": m::DEPTH, "URL": m::URL, "ID": m::ID, "LANGUAGE": m::LANGUAGE,
    });
    v
}
