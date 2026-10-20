// Second shared include (after json_impl.rs). The including module must also provide
// `extra(&m::Projection) -> (Value, Option<Vec<u8>>)` and the `ActivityKind` import.
use std::collections::BTreeMap;

pub fn activity_full(a: &Activity, md: Option<&str>) -> (Value, Option<Vec<u8>>) {
    let (p, mut v) = activity_entry(a, md);
    let (x, bytes) = extra(&p);
    if !x.is_null() {
        v["extra"] = x;
    }
    (v, bytes)
}
pub fn root_full(c: &Course, md: Option<&str>) -> (Value, Option<Vec<u8>>) {
    let (p, mut v) = root_entry(c, md);
    let (x, bytes) = extra(&p);
    if !x.is_null() {
        v["extra"] = x;
    }
    (v, bytes)
}
/// Root note plus every activity note of a course; raw sidecar bytes are returned by name.
pub fn course_value(
    c: &Course,
    root_md: Option<&str>,
    act_md: &BTreeMap<String, String>,
) -> (Value, Vec<(String, Vec<u8>)>) {
    let mut raws = Vec::new();
    let (root, rb) = root_full(c, root_md);
    if let Some(b) = rb {
        raws.push(("root".to_owned(), b));
    }
    let mut acts = serde_json::Map::new();
    for a in c.sections.iter().flat_map(|s| &s.activities) {
        let cm = a.source.id.rsplit(':').next().unwrap().to_owned();
        let (v, b) = activity_full(a, act_md.get(&cm).map(String::as_str));
        if let Some(b) = b {
            raws.push((cm.clone(), b));
        }
        acts.insert(cm, v);
    }
    (json!({"root": root, "activities": Value::Object(acts)}), raws)
}

pub fn target_cases() -> Value {
    const BASE: &str = "https://moodle.vut.cz/mod/page/view.php?id=712826";
    const OWNER: &str = "moodle:https://moodle.vut.cz:course:302503:cm:712826";
    let mut rows = Vec::new();
    let mut add = |name: &str, base: &str, href: &str, owner: &str, kind: ActivityKind| {
        let r = match m::target(base, href, owner, &kind) {
            Ok(t) => json!({"ok": target_json(&t)}),
            Err(r) => json!({"error": dbg(&r)}),
        };
        rows.push(json!({
            "name": name, "base": base, "href": href, "owner": owner,
            "kind": crate::kind_name(&kind), "result": r,
        }));
    };
    let hrefs: &[(&str, String)] = &[
        ("self", BASE.into()),
        ("forceview", format!("{BASE}&forceview=1")),
        ("forceview-first", "https://moodle.vut.cz/mod/page/view.php?forceview=1&id=712826".into()),
        ("fragment", format!("{BASE}#authored")),
        ("empty-fragment", format!("{BASE}#")),
        ("wrong-cm", "https://moodle.vut.cz/mod/page/view.php?id=999&forceview=1".into()),
        ("wrong-origin", "https://other.example/mod/page/view.php?id=712826&forceview=1".into()),
        ("wrong-type", "https://moodle.vut.cz/mod/folder/view.php?id=712826&forceview=1".into()),
        ("unknown-query", format!("{BASE}&x=1")),
        ("duplicate-id", format!("{BASE}&id=712826&forceview=1")),
        ("pluginfile", "https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1".into()),
        ("sesskey", format!("{BASE}&sesskey=abc")),
        ("token-upper", format!("{BASE}&TOKEN=abc")),
        ("javascript", "javascript:evil()".into()),
        ("userinfo", "https://u:p@moodle.vut.cz/a".into()),
        ("ftp", "ftp://moodle.vut.cz/a".into()),
        ("relative", "view.php?id=712826&forceview=1".into()),
        ("relative-fragment", "#frag".into()),
        ("control-char", "https://moodle.vut.cz/a\u{1}b".into()),
        ("empty", String::new()),
        ("non-ascii", "https://moodle.vut.cz/mod/page/view.php?id=712826&q=č".into()),
        ("plus-tilde", "https://x.example/a?q=a+b~c".into()),
        ("percent", "https://x.example/a%20b?q=%41".into()),
        ("long-fragment", format!("{BASE}#{}", "a".repeat(4097))),
        ("long-url", format!("https://x.example/{}", "a".repeat(16384))),
    ];
    for (name, href) in hrefs {
        add(name, BASE, href, OWNER, ActivityKind::Page);
    }
    for (name, kind) in [
        ("kind-assignment", ActivityKind::Assignment),
        ("kind-label", ActivityKind::Label),
        ("kind-link-only", ActivityKind::LinkOnly),
    ] {
        add(name, BASE, BASE, OWNER, kind);
    }
    add("owner-other-cm", BASE, BASE, "moodle:https://moodle.vut.cz:course:302503:cm:999", ActivityKind::Page);
    add("owner-empty", BASE, BASE, "", ActivityKind::Page);
    add(
        "base-other-type",
        "https://moodle.vut.cz/mod/resource/view.php?id=5",
        "https://moodle.vut.cz/mod/resource/view.php?id=5&forceview=1",
        "moodle:https://moodle.vut.cz:course:302503:cm:5",
        ActivityKind::Resource,
    );
    add("base-invalid", "not a url", "a", OWNER, ActivityKind::Page);
    Value::Array(rows)
}

pub fn legacy_bytes_cases(activity_owner: &str, root_owner: &str, activity_md: &str) -> Value {
    let mut rows = Vec::new();
    let mut add = |name: &str, bytes: Vec<u8>, kind: m::SemanticKind, owner: &str| {
        let result = match m::project_legacy(&bytes, kind, owner, None) {
            Ok(e) => json!({"ok": legacy_json(&e)}),
            Err(r) => json!({"error": dbg(&r)}),
        };
        rows.push(json!({
            "name": name, "kind": semantic_name(kind), "owner": owner,
            "bytes_len": bytes.len(), "result": result,
        }));
    };
    let a = m::SemanticKind::Activity;
    let r = m::SemanticKind::Root;
    add("empty", Vec::new(), a, activity_owner);
    add("nul", vec![0], a, activity_owner);
    add("invalid-utf8", vec![255], a, activity_owner);
    add("malformed-scaffold", b"# title\n".to_vec(), a, activity_owner);
    add("activity-md", activity_md.as_bytes().to_vec(), a, activity_owner);
    add("activity-md-foreign-owner", activity_md.as_bytes().to_vec(), a, "moodle:https://moodle.vut.cz:course:999:cm:999");
    add("activity-md-as-binary", activity_md.as_bytes().to_vec(), m::SemanticKind::Binary, activity_owner);
    add("activity-md-as-root", activity_md.as_bytes().to_vec(), r, root_owner);
    add("over-input-limit", vec![b' '; 10 * 1024 * 1024 + 1], r, root_owner);
    let cm = activity_owner.rsplit(':').next().unwrap_or("0");
    let note = |body: &str| format!("<a id=\"cm-{cm}\"></a>\n\n# Note\n\n{body}").into_bytes();
    add("note-paragraphs", note("hello   world\n\nsecond paragraph\n"), a, activity_owner);
    add("note-code", note("```\nlet x  = 1;\n```\n"), a, activity_owner);
    add("note-code-and-text", note("intro\n\n```\ncode\n```\n\noutro\n"), a, activity_owner);
    add("note-subheading", note("## Sub\n\ntext\n"), a, activity_owner);
    add("note-markup", note("a *b* c\n"), a, activity_owner);
    add("note-bullet", note("- a\n"), a, activity_owner);
    add("note-wrong-anchor", b"<a id=\"cm-1\"></a>\n\n# Note\n\ntext\n".to_vec(), a, activity_owner);
    let root = |body: &str| format!("# Root\n\n{body}").into_bytes();
    let sec = "<a id=\"section-1\"></a>\n\n## Section\n\n";
    let item = |i: u32, href: &str| format!("<a id=\"cm-{i}\"></a>\n\n### [Read]({href})\n\n");
    add("root-one-link", root(&format!("{sec}{}", item(1, "https://external.example/A"))), r, root_owner);
    add(
        "root-two-links",
        root(&format!("{sec}{}{}", item(1, "https://external.example/A#one"), item(2, "https://external.example/B"))),
        r,
        root_owner,
    );
    add(
        "root-duplicate-cm",
        root(&format!("{sec}{}{}", item(1, "https://external.example/A"), item(1, "https://external.example/A"))),
        r,
        root_owner,
    );
    add("root-moodle-host", root(&format!("{sec}{}", item(1, "https://moodle.vut.cz/mod/page/view.php?id=1"))), r, root_owner);
    add("root-bad-url", root(&format!("{sec}{}", item(1, "not a url"))), r, root_owner);
    add("root-secret-url", root(&format!("{sec}{}", item(1, "https://x.example/?token=1"))), r, root_owner);
    add("root-no-items", root(sec), r, root_owner);
    add("root-cm-before-section", root(&item(1, "https://external.example/A")), r, root_owner);
    add("root-duplicate-section", root(&format!("{sec}{sec}")), r, root_owner);
    add("root-title-only", b"# Root\n".to_vec(), r, root_owner);
    add("root-no-title", b"text\n".to_vec(), r, root_owner);
    Value::Array(rows)
}

pub fn shared_functions(activity_owner: &str, root_owner: &str, activity_md: &str) -> Value {
    json!({
        "target": target_cases(),
        "project_legacy": legacy_bytes_cases(activity_owner, root_owner, activity_md),
    })
}
