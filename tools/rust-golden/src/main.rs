//! Dev-only golden generator. See README.txt next to Cargo.toml.
#![allow(dead_code)]
mod canon;
mod probe;
mod prod;
#[path = "../../../tests/support/semantic_probe.rs"]
mod semantic_probe;
mod urls;

use fit_progress_tracker::import::markdown::{
    cycle_source_links, fragment, render_activity, render_course, render_course_with_hubs, render_section_hub,
    resolve_local_files,
};
use fit_progress_tracker::import::moodle::{
    apply_activity_html, apply_section_html, read_course_html, read_frontpage, read_saved_course,
};
use fit_progress_tracker::import::{Activity, ActivityKind, Course, Diagnostic, FileReference, LinkMap, Section, Source};
use fit_progress_tracker::storage::manifest::new_subject;
use scraper::{Html, Selector};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

const ORIGIN: &str = "https://moodle.vut.cz";
const COURSE: &str = "302503";

pub fn kind_name(k: &ActivityKind) -> &'static str {
    match k {
        ActivityKind::Page => "page",
        ActivityKind::Assignment => "assignment",
        ActivityKind::Folder => "folder",
        ActivityKind::Resource => "resource",
        ActivityKind::LinkOnly => "link-only",
        ActivityKind::Label => "label",
    }
}

#[derive(Default)]
pub struct Out {
    pub files: BTreeMap<String, Vec<u8>>,
}
impl Out {
    pub fn put(&mut self, path: &str, bytes: Vec<u8>) {
        assert!(self.files.insert(path.to_owned(), bytes).is_none(), "duplicate output {path}");
    }
    pub fn text(&mut self, path: &str, s: &str) {
        self.put(path, s.as_bytes().to_vec());
    }
    pub fn json(&mut self, path: &str, v: &Value) {
        self.put(path, canon::to_string(v).into_bytes());
    }
}

/// Fixtures get one file each; corpus inputs are aggregated into `<category>/corpus.json`.
#[derive(Default)]
struct Sink {
    corpus: BTreeMap<String, BTreeMap<String, Value>>,
}
impl Sink {
    fn put(&mut self, out: &mut Out, category: &str, inp: &Input, v: Value) {
        if inp.fixture {
            out.json(&format!("{category}/{}.json", inp.id), &v);
        } else {
            self.corpus.entry(category.to_owned()).or_default().insert(inp.id.clone(), v);
        }
    }
    fn finish(self, out: &mut Out) {
        for (category, map) in self.corpus {
            out.json(&format!("{category}/corpus.json"), &Value::Object(map.into_iter().collect()));
        }
    }
}

struct Input {
    id: String,
    fixture: bool,
    templated: bool,
    html: String,
}

fn guard<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).map_err(|e| {
        e.downcast_ref::<String>()
            .cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| (*s).to_owned()))
            .unwrap_or_else(|| "panic".to_owned())
    })
}
fn r<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    guard(f).unwrap_or_else(|p| Err(format!("panic: {p}")))
}

// ---------- model JSON ----------

fn rel(p: &Path, root: Option<&Path>) -> String {
    match root.and_then(|r| p.strip_prefix(r).ok()) {
        Some(s) if s.as_os_str().is_empty() => "$ROOT".to_owned(),
        Some(s) => format!("$ROOT/{}", s.to_string_lossy()),
        None => p.to_string_lossy().into_owned(),
    }
}
fn opt_path(p: &Option<PathBuf>, root: Option<&Path>) -> Value {
    p.as_ref().map(|p| rel(p, root)).map_or(Value::Null, Value::String)
}
fn src_json(s: &Source) -> Value {
    json!({"id": s.id, "url": s.url})
}
fn file_json(f: &FileReference) -> Value {
    json!({"source": src_json(&f.source), "owner_id": f.owner_id, "label": f.label})
}
fn diag_json(d: &Diagnostic) -> Value {
    json!({"source_id": d.source_id, "code": d.code, "message": d.message})
}
pub fn activity_json(a: &Activity, root: Option<&Path>) -> Value {
    json!({
        "source": src_json(&a.source),
        "title": a.title,
        "kind": kind_name(&a.kind),
        "inline_html": a.inline_html,
        "detail_html": a.detail_html,
        "capture": opt_path(&a.capture, root),
        "files": a.files.iter().map(file_json).collect::<Vec<_>>(),
    })
}
fn section_json(s: &Section, root: Option<&Path>) -> Value {
    json!({
        "source": src_json(&s.source),
        "title": s.title,
        "summary_html": s.summary_html,
        "capture_dir": opt_path(&s.capture_dir, root),
        "activities": s.activities.iter().map(|a| activity_json(a, root)).collect::<Vec<_>>(),
    })
}
pub fn course_json(c: &Course, root: Option<&Path>) -> Value {
    let mut direct = serde_json::Map::new();
    for (k, files) in &c.direct_files {
        direct.insert(k.clone(), Value::Array(files.iter().map(file_json).collect()));
    }
    json!({
        "source": src_json(&c.source),
        "code": c.code,
        "title": c.title,
        "input_dir": opt_path(&c.input_dir, root),
        "direct_files": Value::Object(direct),
        "sections": c.sections.iter().map(|s| section_json(s, root)).collect::<Vec<_>>(),
        "diagnostics": c.diagnostics.iter().map(diag_json).collect::<Vec<_>>(),
    })
}
fn res_course(r: &Result<Course, String>) -> Value {
    match r {
        Ok(c) => json!({"ok": course_json(c, None)}),
        Err(e) => json!({"error": e}),
    }
}
fn last(id: &str) -> String {
    id.rsplit(':').next().unwrap().to_owned()
}

// ---------- readers ----------

struct Markers {
    course: Option<String>,
    cmid: Option<String>,
    sections: Vec<String>,
}
fn markers(html: &str) -> Markers {
    let doc = Html::parse_document(html);
    let body = Selector::parse("body").unwrap();
    let classes: Vec<String> = doc
        .select(&body)
        .next()
        .map(|b| b.value().classes().map(str::to_owned).collect())
        .unwrap_or_default();
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let num = |prefix: &str| {
        classes.iter().find_map(|c| {
            let n = c.strip_prefix(prefix)?;
            digits(n).then(|| n.to_owned())
        })
    };
    let sel = Selector::parse(".course-content [data-for='section'][data-id]").unwrap();
    let mut sections: Vec<String> = Vec::new();
    for e in doc.select(&sel) {
        if let Some(id) = e.value().attr("data-id").filter(|s| digits(s)) {
            if !sections.iter().any(|s| s == id) {
                sections.push(id.to_owned());
            }
        }
    }
    Markers { course: num("course-"), cmid: num("cmid-"), sections }
}

fn readers(html: &str, ial: &Course) -> (Value, Option<Course>) {
    let m = markers(html);
    let cid = m.course.clone().unwrap_or_else(|| COURSE.to_owned());
    let url = format!("{ORIGIN}/course/view.php?id={cid}");
    let mut attempts = Vec::new();
    let mut res = r(|| read_course_html(html, &url, None));
    attempts.push(json!({"code": null, "result": res_course(&res)}));
    if matches!(&res, Err(e) if e.contains("supply --code")) {
        res = r(|| read_course_html(html, &url, Some("TST")));
        attempts.push(json!({"code": "TST", "result": res_course(&res)}));
    }
    let selfc = res.ok();
    let mut bases: Vec<(&str, &Course)> = vec![("ial", ial)];
    if let Some(c) = &selfc {
        bases.push(("self", c));
    }
    let mut activity = Vec::new();
    let mut section = Vec::new();
    for (name, base) in &bases {
        let a = match &m.cmid {
            None => json!({"skipped": "no cmid body marker"}),
            Some(cm) => match base
                .sections
                .iter()
                .flat_map(|s| &s.activities)
                .find(|a| a.source.id.ends_with(&format!(":cm:{cm}")))
            {
                None => json!({"skipped": "no activity with this cmid in the base course"}),
                Some(a) => {
                    let (id, url) = (a.source.id.clone(), a.source.url.clone());
                    let mut c = (*base).clone();
                    match r(|| apply_activity_html(&mut c, &url, html)) {
                        Ok(()) => {
                            let upd = c.sections.iter().flat_map(|s| &s.activities).find(|a| a.source.id == id);
                            json!({"ok": upd.map(|a| activity_json(a, None)), "direct_files": course_json(&c, None)["direct_files"]})
                        }
                        Err(e) => json!({"error": e}),
                    }
                }
            },
        };
        activity.push(json!({"base": name, "result": a}));
        if m.sections.is_empty() {
            section.push(json!({"base": name, "result": {"skipped": "no section markers"}}));
        }
        for sid in &m.sections {
            let url = format!("{ORIGIN}/course/section.php?id={sid}");
            let mut c = (*base).clone();
            let v = match r(|| apply_section_html(&mut c, &url, html)) {
                Ok(()) => {
                    let upd = c.sections.iter().find(|s| s.source.id.ends_with(&format!(":section:{sid}")));
                    json!({"ok": upd.map(|s| section_json(s, None)), "direct_files": course_json(&c, None)["direct_files"]})
                }
                Err(e) => json!({"error": e}),
            };
            section.push(json!({"base": name, "section": sid, "result": v}));
        }
    }
    let front = match r(|| read_frontpage(html, &format!("{ORIGIN}/local/customfrontpage/index.php"))) {
        Ok(terms) => json!({"ok": terms.iter().map(|t| json!({
            "title": t.title,
            "courses": t.courses.iter().map(|c| json!({"url": c.url, "title": c.title, "code": c.code})).collect::<Vec<_>>(),
        })).collect::<Vec<_>>()}),
        Err(e) => json!({"error": e}),
    };
    (
        json!({
            "markers": {"course": m.course, "cmid": m.cmid, "sections": m.sections},
            "course_url": url,
            "read_course_html": attempts,
            "apply_activity_html": activity,
            "apply_section_html": section,
            "read_frontpage": front,
        }),
        selfc,
    )
}

// ---------- synthetic objects ----------

fn syn_activity(html: &str) -> Activity {
    Activity {
        source: Source {
            id: format!("moodle:{ORIGIN}:course:{COURSE}:cm:712826"),
            url: format!("{ORIGIN}/mod/page/view.php?id=712826"),
        },
        title: "Synthetic activity".into(),
        kind: ActivityKind::Page,
        inline_html: String::new(),
        detail_html: Some(html.to_owned()),
        capture: None,
        files: vec![],
    }
}
fn syn_course(html: &str) -> Course {
    let cid = format!("moodle:{ORIGIN}:course:{COURSE}");
    let curl = format!("{ORIGIN}/course/view.php?id={COURSE}");
    let page = Activity { inline_html: html.to_owned(), detail_html: None, ..syn_activity("") };
    let label = Activity {
        source: Source { id: format!("{cid}:cm:712827"), url: format!("{curl}#module-712827") },
        title: "Synthetic label".into(),
        kind: ActivityKind::Label,
        inline_html: html.to_owned(),
        detail_html: None,
        capture: None,
        files: vec![],
    };
    Course {
        source: Source { id: cid.clone(), url: curl },
        code: "IAL".into(),
        title: "Synthetic course".into(),
        input_dir: None,
        direct_files: BTreeMap::new(),
        sections: vec![Section {
            source: Source { id: format!("{cid}:section:1"), url: format!("{ORIGIN}/course/section.php?id=1") },
            title: "Synthetic section".into(),
            summary_html: html.to_owned(),
            capture_dir: None,
            activities: vec![page, label],
        }],
        diagnostics: vec![],
    }
}

// ---------- markdown ----------

fn put_md(out: &mut Out, errors: &mut BTreeMap<String, String>, id: &str, suffix: &str, res: Result<String, String>) {
    match res {
        Ok(s) => out.text(&format!("markdown/{id}.{suffix}.mkgold"), &s),
        Err(e) => {
            errors.insert(format!("{id}.{suffix}"), e);
        }
    }
}

fn synthetic_markdown(out: &mut Out, errors: &mut BTreeMap<String, String>, id: &str, html: &str) {
    let act = syn_activity(html);
    let course = syn_course(html);
    let none = LinkMap::new();
    let hub_path = "Hubs/section-1.md";
    let hubs = BTreeMap::from([(course.sections[0].source.id.clone(), hub_path.to_owned())]);
    let links = LinkMap::from([(act.source.url.clone(), "Notes/page.md".to_owned())]);
    put_md(out, errors, id, "fragment", r(|| fragment(html, &course.source.url, "IAL.md", &none)));
    put_md(out, errors, id, "activity", r(|| render_activity(&act, "index.md", &none)));
    put_md(out, errors, id, "root", r(|| render_course(&course, "IAL.md", &none)));
    put_md(out, errors, id, "root-hubs", r(|| render_course_with_hubs(&course, "IAL.md", &links, &hubs)));
    put_md(out, errors, id, "section-hub", r(|| render_section_hub(&course, &course.sections[0], hub_path, "IAL.md", &links)));
}

fn cycles_value(c: &Course) -> Value {
    match r(|| cycle_source_links(c)) {
        Ok((graph, diags)) => {
            let mut g = serde_json::Map::new();
            for (k, set) in graph {
                g.insert(k, Value::Array(set.into_iter().map(Value::String).collect()));
            }
            json!({"graph": Value::Object(g), "diagnostics": diags.iter().map(diag_json).collect::<Vec<_>>()})
        }
        Err(e) => json!({"error": e}),
    }
}

/// Markdown, semantic observations and sidecars of an already-read course.
fn course_outputs(
    out: &mut Out,
    errors: &mut BTreeMap<String, String>,
    id: &str,
    c: &Course,
    file_links: &LinkMap,
    raw: bool,
) -> (Value, Value) {
    let none = LinkMap::new();
    let mut links = file_links.clone();
    let mut hubs = BTreeMap::new();
    for s in &c.sections {
        hubs.insert(s.source.id.clone(), format!("Hubs/{}.md", last(&s.source.id)));
        for a in &s.activities {
            if !matches!(a.kind, ActivityKind::Label | ActivityKind::LinkOnly) {
                links.insert(a.source.url.clone(), format!("Notes/{}.md", last(&a.source.id)));
            }
        }
    }
    let root_md = r(|| render_course(c, "IAL.md", &none));
    put_md(out, errors, id, "course", root_md.clone());
    put_md(out, errors, id, "course-linked", r(|| render_course(c, "IAL.md", &links)));
    put_md(out, errors, id, "course-hubs", r(|| render_course_with_hubs(c, "IAL.md", &links, &hubs)));
    for s in &c.sections {
        let sid = last(&s.source.id);
        put_md(out, errors, id, &format!("hub-{sid}"), r(|| render_section_hub(c, s, &hubs[&s.source.id], "IAL.md", &links)));
    }
    let mut act_md = BTreeMap::new();
    for a in c.sections.iter().flat_map(|s| &s.activities) {
        let cm = last(&a.source.id);
        let plain = r(|| render_activity(a, "index.md", &none));
        if let Ok(md) = &plain {
            act_md.insert(cm.clone(), md.clone());
        }
        put_md(out, errors, id, &format!("activity-{cm}"), plain);
        put_md(
            out,
            errors,
            id,
            &format!("activity-linked-{cm}"),
            r(|| render_activity(a, &format!("Notes/{cm}.md"), &links)),
        );
    }
    let sem = |f: &dyn Fn() -> (Value, Vec<(String, Vec<u8>)>)| match guard(f) {
        Ok(v) => v,
        Err(p) => (json!({"panic": p}), vec![]),
    };
    let (pv, praws) = sem(&|| prod::course_value(c, root_md.as_deref().ok(), &act_md));
    let (qv, _) = sem(&|| probe::course_value(c, root_md.as_deref().ok(), &act_md));
    if raw {
        for (name, bytes) in praws {
            out.put(&format!("sidecar/{id}/{name}.sidecar"), bytes);
        }
    }
    (pv, qv)
}

// ---------- saved collection ----------

fn saved_collection(out: &mut Out, errors: &mut BTreeMap<String, String>, root: &Path) {
    let fx = root.join("tests/fixtures/moodle");
    let dir = std::env::temp_dir().join(format!("fpt-golden-saved-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let write = |p: &str, bytes: &[u8]| {
        let path = dir.join(p);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    };
    let read = |n: &str| fs::read(fx.join(n)).unwrap();
    write("course.html", &read("ial-course.html"));
    write("Přednášky/section.html", &read("ial-section.html"));
    write("Přednášky/Prezentace k přednáškám/activity.html", &read("ial-presentations.html"));
    write("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html", &read("ial-assignment.html"));
    for name in ["01_2026_Uvod_a_slozitost.pdf", "02_2026_ADT_seznamy.pdf", "03_2026_Zasobnik_fronta.pdf"] {
        write(&format!("Přednášky/Prezentace k přednáškám/{name}"), format!("%PDF-1.4\n{name}\n").as_bytes());
    }
    let canon_dir = fs::canonicalize(&dir).unwrap();
    let course = read_saved_course(&canon_dir.join("course.html"), None);
    out.json(
        "saved/ial/model.json",
        &match &course {
            Ok(c) => json!({"ok": course_json(c, Some(&canon_dir))}),
            Err(e) => json!({"error": e}),
        },
    );
    let Ok(mut c) = course else {
        let _ = fs::remove_dir_all(&dir);
        return;
    };
    let doc = new_subject("IAL", "Algoritmy");
    let resolve = |c: &Course| -> (Value, LinkMap) {
        match r(|| resolve_local_files(c, &canon_dir, &doc)) {
            Ok((map, diags)) => (
                json!({"map": map, "diagnostics": diags.iter().map(diag_json).collect::<Vec<_>>()}),
                map,
            ),
            Err(e) => (json!({"error": e}), LinkMap::new()),
        }
    };
    let (resolved, map) = resolve(&c);
    out.json("saved/ial/resolve.json", &resolved);
    // Extra files: an unreferenced neighbour and a duplicate basename (ambiguity).
    write("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf", b"mine");
    write("Přednášky/Prezentace k přednáškám/duplicate/01_2026_Uvod_a_slozitost.pdf", b"different");
    out.json("saved/ial/resolve-ambiguous.json", &resolve(&c).0);
    out.json("saved/ial/cycles.json", &cycles_value(&c));
    let root_url = c.source.url.clone();
    if let Some(d) = c.sections.get_mut(1).and_then(|s| s.activities.get_mut(0)).and_then(|a| a.detail_html.as_mut()) {
        d.push_str(&format!("<a href='{root_url}'>course</a>"));
    }
    out.json("saved/ial/cycles-with-root-link.json", &cycles_value(&c));
    // Re-read so the outputs below use the untouched course.
    let c = read_saved_course(&canon_dir.join("course.html"), None).unwrap();
    let (pv, qv) = course_outputs(out, errors, "saved-ial", &c, &map, true);
    out.json("saved/ial/semantic-prod.json", &pv);
    out.json("saved/ial/semantic-probe.json", &qv);
    let _ = fs::remove_dir_all(&dir);
}

// ---------- pair comparisons ----------

fn pair_value(a_html: &str, b_html: &str) -> Value {
    let (old, new) = (syn_activity(a_html), syn_activity(b_html));
    let none = LinkMap::new();
    let old_md = r(|| render_activity(&old, "index.md", &none));
    let new_md = r(|| render_activity(&new, "index.md", &none));
    let fa = r(|| fragment(a_html, &old.source.url, "index.md", &none));
    let fb = r(|| fragment(b_html, &old.source.url, "index.md", &none));
    let md = old_md.clone().unwrap_or_default();
    json!({
        "rendered_activity_equal": old_md.is_ok() && old_md == new_md,
        "fragment_equal": fa.is_ok() && fa == fb,
        "prod": guard(|| prod::pair_entry(&old, &new, &md)).unwrap_or_else(|p| json!({"panic": p})),
        "probe": guard(|| probe::pair_entry(&old, &new, &md)).unwrap_or_else(|p| json!({"panic": p})),
    })
}

fn comparisons(out: &mut Out, root: &Path, inputs: &[Input]) {
    let pairs: Value = serde_json::from_str(&fs::read_to_string(root.join("tests/goldens/corpus/pairs.json")).unwrap()).unwrap();
    let rows: Vec<Value> = pairs
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            let mut v = pair_value(p["a"].as_str().unwrap(), p["b"].as_str().unwrap());
            for k in ["group", "name", "source", "a", "b"] {
                v[k] = p[k].clone();
            }
            v
        })
        .collect();
    out.json("compare/pairs.json", &Value::Array(rows));
    let n = inputs.len();
    let mut adjacent = Vec::new();
    for (i, inp) in inputs.iter().enumerate() {
        for (kind, j) in [("self", i), ("next", (i + 1) % n)] {
            let mut v = pair_value(&inp.html, &inputs[j].html);
            v["old"] = json!(inp.id);
            v["new"] = json!(inputs[j].id);
            v["relation"] = json!(kind);
            adjacent.push(v);
        }
    }
    out.json("compare/adjacent.json", &Value::Array(adjacent));
}

// ---------- generation ----------

fn load_inputs(root: &Path) -> Vec<Input> {
    let mut v = Vec::new();
    let mut files: Vec<PathBuf> = fs::read_dir(root.join("tests/fixtures/moodle"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "html"))
        .collect();
    files.sort();
    for p in files {
        v.push(Input {
            id: p.file_stem().unwrap().to_string_lossy().into_owned(),
            fixture: true,
            templated: false,
            html: fs::read_to_string(&p).unwrap(),
        });
    }
    let corpus = root.join("tests/goldens/corpus");
    let index: Value = serde_json::from_str(&fs::read_to_string(corpus.join("index.json")).unwrap()).unwrap();
    for e in index.as_array().unwrap() {
        let file = e["file"].as_str().unwrap();
        v.push(Input {
            id: file.trim_end_matches(".html").to_owned(),
            fixture: false,
            templated: e["templated"].as_bool().unwrap(),
            html: fs::read_to_string(corpus.join(file)).unwrap(),
        });
    }
    v
}

const LAYOUT: &str = "Rust goldens for the TypeScript port. Generated by tools/rust-golden - do not edit.\n\
Regenerate: CARGO_TARGET_DIR=/tmp/fpt-golden-target cargo run --manifest-path tools/rust-golden/Cargo.toml --release\n\
\n\
corpus/                 INPUT (extract-corpus.mjs): HTML literals from the Rust tests, index.json provenance, pairs.json\n\
model/<fixture>.json    readers' Course model (read_course_html, apply_*_html, read_frontpage); model/corpus.json for corpus\n\
markdown/<id>.<kind>.mkgold   rendered Markdown (.mkgold, because .gitignore ignores *.md*)\n\
                        kinds: fragment activity root root-hubs section-hub (synthetic wrappers);\n\
                        course course-linked course-hubs hub-<sid> activity-<cm> activity-linked-<cm> (parsed courses)\n\
markdown/errors.json    renderers that returned Err, keyed <id>.<kind>\n\
sidecar/<id>.json       refresh::observe_note + encode/decode + legacy verdicts (production); sidecar/<id>/*.sidecar raw bytes\n\
probe/<id>.json         same observations through tests/support/semantic_probe.rs; probe/functions.json\n\
refresh/functions.json  refresh::target and refresh::project_legacy tables\n\
cycles/<id>.json        markdown::cycle_source_links\n\
compare/                compare_known/compare_legacy verdicts for pairs (pairs.json) and adjacent inputs\n\
saved/ial/              read_saved_course on the IAL collection, resolve_local_files, cycles\n\
urls/                   clean_url / url_key / endpoint_id (observed through readers), relative_link, unreachable.json\n";

fn generate(root: &Path) -> Out {
    let mut out = Out::default();
    let mut sink = Sink::default();
    let mut errors: BTreeMap<String, String> = BTreeMap::new();
    let inputs = load_inputs(root);
    let ial_html = fs::read_to_string(root.join("tests/fixtures/moodle/ial-course.html")).unwrap();
    let ial = read_course_html(&ial_html, &format!("{ORIGIN}/course/view.php?id={COURSE}"), None).expect("IAL fixture");
    let none = LinkMap::new();

    for inp in &inputs {
        let (readers_v, selfc) = readers(&inp.html, &ial);
        sink.put(&mut out, "model", inp, json!({"templated": inp.templated, "readers": readers_v}));
        synthetic_markdown(&mut out, &mut errors, &inp.id, &inp.html);

        let act = syn_activity(&inp.html);
        let crs = syn_course(&inp.html);
        let act_md = r(|| render_activity(&act, "index.md", &none)).ok();
        let root_md = r(|| render_course(&crs, "IAL.md", &none)).ok();
        let syn = |f: &dyn Fn() -> Value| guard(f).unwrap_or_else(|p| json!({"panic": p}));
        let mut sidecar = json!({"templated": inp.templated});
        sidecar["synthetic"] = syn(&|| {
            json!({
                "activity": prod::activity_full(&act, act_md.as_deref()).0,
                "root": prod::root_full(&crs, root_md.as_deref()).0,
            })
        });
        let mut probe_v = json!({"templated": inp.templated});
        probe_v["synthetic"] = syn(&|| {
            json!({
                "activity": probe::activity_full(&act, act_md.as_deref()).0,
                "root": probe::root_full(&crs, root_md.as_deref()).0,
            })
        });
        match &selfc {
            Some(c) => {
                sink.put(&mut out, "cycles", inp, cycles_value(c));
                let (p, q) = course_outputs(&mut out, &mut errors, &inp.id, c, &none, inp.fixture);
                sidecar["course"] = p;
                probe_v["course"] = q;
            }
            None => {
                sidecar["course"] = Value::Null;
                probe_v["course"] = Value::Null;
            }
        }
        sink.put(&mut out, "sidecar", inp, sidecar);
        sink.put(&mut out, "probe", inp, probe_v);
    }
    sink.finish(&mut out);

    saved_collection(&mut out, &mut errors, root);
    comparisons(&mut out, root, &inputs);
    urls::generate(&mut out);

    let act = syn_activity("<p>Synthetic</p>");
    let md = render_activity(&act, "index.md", &none).unwrap();
    let root_owner = format!("moodle:{ORIGIN}:course:{COURSE}");
    out.json("probe/functions.json", &probe::functions(&act, &root_owner, &md));
    out.json("refresh/functions.json", &prod::functions(&act.source.id, &root_owner, &md));
    out.json("markdown/errors.json", &json!(errors));
    out.text("LAYOUT.txt", LAYOUT);
    out
}

// ---------- write / check ----------

fn walk(dir: &Path, base: &Path, skip_corpus: bool, acc: &mut BTreeMap<String, Vec<u8>>) {
    if !dir.exists() {
        return;
    }
    let mut entries: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    entries.sort();
    for p in entries {
        let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
        if skip_corpus && (rel == "corpus" || rel.starts_with("corpus/")) {
            continue;
        }
        if p.is_dir() {
            walk(&p, base, skip_corpus, acc);
        } else {
            acc.insert(rel, fs::read(&p).unwrap());
        }
    }
}
fn write_tree(out: &Out, dir: &Path) {
    for (path, bytes) in &out.files {
        let p = dir.join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    }
}

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let root = fs::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")).unwrap();
    let goldens = root.join("tests/goldens");
    let check = std::env::args().skip(1).any(|a| a == "--check");
    let out = generate(&root);

    if check {
        let tmp = std::env::temp_dir().join(format!("fpt-golden-check-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        write_tree(&out, &tmp);
        let (mut fresh, mut committed) = (BTreeMap::new(), BTreeMap::new());
        walk(&tmp, &tmp, false, &mut fresh);
        walk(&goldens, &goldens, true, &mut committed);
        let _ = fs::remove_dir_all(&tmp);
        let mut bad = 0;
        for (k, v) in &fresh {
            match committed.get(k) {
                None => {
                    println!("MISSING  {k}");
                    bad += 1;
                }
                Some(c) if c != v => {
                    println!("DIFFERS  {k}");
                    bad += 1;
                }
                _ => {}
            }
        }
        for k in committed.keys().filter(|k| !fresh.contains_key(*k)) {
            println!("STALE    {k}");
            bad += 1;
        }
        if bad > 0 {
            println!("check failed: {bad} difference(s)");
            std::process::exit(1);
        }
        println!("check ok: {} files identical", fresh.len());
        return;
    }

    fs::create_dir_all(&goldens).unwrap();
    for e in fs::read_dir(&goldens).unwrap() {
        let p = e.unwrap().path();
        if p.file_name().is_some_and(|n| n == "corpus") {
            continue;
        }
        if p.is_dir() {
            fs::remove_dir_all(&p).unwrap();
        } else {
            fs::remove_file(&p).unwrap();
        }
    }
    write_tree(&out, &goldens);
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for k in out.files.keys() {
        *counts.entry(k.split('/').next().unwrap()).or_default() += 1;
    }
    println!("wrote {} files to tests/goldens", out.files.len());
    for (k, n) in counts {
        println!("  {k}: {n}");
    }
}
