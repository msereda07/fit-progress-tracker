//! Observations of the crate's public `import::refresh` module.
use fit_progress_tracker::import::refresh as m;
use fit_progress_tracker::import::{Activity, ActivityKind, Course};
use serde_json::{Value, json};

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

fn decode_report(o: &m::StudyObservation, bytes: &[u8], artifact: &str, owner: &str, kind: m::SemanticKind, publication: &str) -> Value {
    match m::decode_observation(bytes, artifact, owner, kind, publication) {
        Ok(x) if &x == o => json!({"ok": "equal"}),
        Ok(x) => json!({"ok": "different", "observation": obs_json(&x)}),
        Err(r) => json!({"error": dbg(&r)}),
    }
}

/// Sidecar bytes (`encode_observation`), the decode round trip and rejected decodes.
fn extra(p: &m::Projection) -> (Value, Option<Vec<u8>>) {
    let m::Projection::Known(o) = p else {
        return (json!({"sidecar": null}), None);
    };
    let artifact = o.owner_source_id.as_str();
    let owner = o.owner_source_id.as_str();
    let bytes = match m::encode_observation(o, artifact, "version:1") {
        Ok(b) => b,
        Err(r) => return (json!({"encode_error": dbg(&r)}), None),
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let other_kind = if o.kind == m::SemanticKind::Root { m::SemanticKind::Activity } else { m::SemanticKind::Root };
    let tampered = text.replace(m::FORMAT, "future-v9").into_bytes();
    let decodes = [
        ("roundtrip", decode_report(o, &bytes, artifact, owner, o.kind, "version:1")),
        ("wrong-artifact", decode_report(o, &bytes, &format!("{artifact}x"), owner, o.kind, "version:1")),
        ("wrong-owner", decode_report(o, &bytes, artifact, &format!("{owner}x"), o.kind, "version:1")),
        ("wrong-kind", decode_report(o, &bytes, artifact, owner, other_kind, "version:1")),
        ("wrong-publication", decode_report(o, &bytes, artifact, owner, o.kind, "version:2")),
        ("bad-publication", decode_report(o, &bytes, artifact, owner, o.kind, "bad")),
        ("candidate-publication", decode_report(o, &bytes, artifact, owner, o.kind, "candidate:candidate-1")),
        ("truncated", decode_report(o, &bytes[..bytes.len() / 2], artifact, owner, o.kind, "version:1")),
        ("empty", decode_report(o, &[], artifact, owner, o.kind, "version:1")),
        ("not-utf8", decode_report(o, &[0xff, 0xfe], artifact, owner, o.kind, "version:1")),
        ("future-format", decode_report(o, &tampered, artifact, owner, o.kind, "version:1")),
    ];
    let mut decode = serde_json::Map::new();
    for (k, v) in decodes {
        decode.insert(k.to_owned(), v);
    }
    let candidate = match m::encode_observation(o, artifact, "candidate:candidate-1") {
        Ok(b) => json!({
            "bytes": b.len(),
            "toml": String::from_utf8_lossy(&b),
            "roundtrip": decode_report(o, &b, artifact, owner, o.kind, "candidate:candidate-1"),
        }),
        Err(r) => json!({"error": dbg(&r)}),
    };
    let mut bad_publications = serde_json::Map::new();
    for publication in ["bad", "version:0", "version:", "candidate:candidate-0", "candidate:1", "version:-1", ""] {
        bad_publications.insert(
            publication.to_owned(),
            match m::encode_observation(o, artifact, publication) {
                Ok(b) => json!({"ok_bytes": b.len()}),
                Err(r) => json!({"error": dbg(&r)}),
            },
        );
    }
    (
        json!({"sidecar": {
            "format": m::FORMAT,
            "artifact": artifact,
            "publication": "version:1",
            "bytes": bytes.len(),
            "toml": text,
            "decode": Value::Object(decode),
            "candidate": candidate,
            "encode_publication": Value::Object(bad_publications),
        }}),
        Some(bytes),
    )
}

include!("json_impl.rs");
include!("json_more.rs");

pub fn functions(activity_owner: &str, root_owner: &str, activity_md: &str) -> Value {
    let mut v = shared_functions(activity_owner, root_owner, activity_md);
    v["constants"] = json!({
        "INPUT_LIMIT": m::INPUT_LIMIT, "SIDECAR_LIMIT": m::SIDECAR_LIMIT, "FORMAT": m::FORMAT,
    });
    v
}
