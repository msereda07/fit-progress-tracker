mod support;
use fit_progress_tracker::{
    import::{Section, Source},
    storage::{import as store, manifest},
};
use std::collections::BTreeSet;
use support::*;
fn source() -> Source {
    Source {
        id: "moodle:https://moodle.vut.cz:course:302503:cm:712826".into(),
        url: "https://moodle.vut.cz/mod/folder/view.php?id=712826".into(),
    }
}
fn input() -> store::ArtifactInput {
    store::ArtifactInput {
        id: "artifact-1".into(),
        owner_source_id: "moodle:https://moodle.vut.cz:course:302503".into(),
        work_item_id: None,
        source_url: "https://moodle.vut.cz/course/view.php?id=302503".into(),
        source_urls: vec![],
        preferred_path: "IAL.md".into(),
        upstream: b"# Algoritmy\n".to_vec(),
        rendered: b"# Algoritmy\n".to_vec(),
        reuse_local: None,
    }
}
fn doc() -> toml_edit::DocumentMut {
    let mut doc = manifest::new_subject("IAL", "Algoritmy");
    doc["moodle"]["source_id"] = toml_edit::value("moodle:https://moodle.vut.cz:course:302503");
    doc
}

fn phase04_course(body: &str) -> fit_progress_tracker::import::Course {
    let mut c = fit_progress_tracker::import::moodle::read_course_html(
        include_str!("fixtures/moodle/ial-course.html"),
        "https://moodle.vut.cz/course/view.php?id=302503", None,
    ).unwrap();
    c.sections.truncate(1);
    c.sections[0].summary_html = String::new();
    c.sections[0].activities.truncate(1);
    let a = &mut c.sections[0].activities[0];
    a.kind = fit_progress_tracker::import::ActivityKind::Label;
    a.inline_html = body.into();
    a.detail_html = None;
    a.files.clear();
    c.direct_files.clear();
    c
}
fn phase04_publish(c: &fit_progress_tracker::import::Course, dir: &FixtureDir) -> toml_edit::DocumentMut {
    fit_progress_tracker::import::saved::publish_course(c, &dir.0, fit_progress_tracker::import::MaterialInput::Live(&[])).unwrap();
    manifest::load(&dir.0.join("IAL.toml")).unwrap().0
}
fn phase04_root(d: &toml_edit::DocumentMut) -> &toml_edit::Table {
    store::artifact(d, d["moodle"]["root_artifact_id"].as_str().unwrap()).unwrap()
}
#[test]
fn should_phase04_source_observation_parity() {
    let dir = FixtureDir::new();
    let d = phase04_publish(&phase04_course("<pre><code class='language-rust'>a  b\n</code></pre><h3 id='one'>Read</h3>"), &dir);
    let v = phase04_root(&d)["versions"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(v.get("semantic_format").and_then(toml_edit::Item::as_str), Some("study-source-v1"));
    let bytes = std::fs::read_to_string(dir.0.join(v["semantic_baseline"].as_str().unwrap())).unwrap();
    assert!(bytes.contains("language = \"rust\""));
    assert!(bytes.contains("publication_ref = \"version:1\""));
    assert!(bytes.contains("id = \"one\""));
}
#[test]
fn should_phase04_content_matrix() {
    for edited in [false, true] {
        let dir = FixtureDir::new();
        let a = phase04_course("<pre><code class='language-rust'>a</code></pre>");
        let d = phase04_publish(&a, &dir);
        let old = phase04_root(&d)["path"].as_str().unwrap().to_owned();
        let baseline = snapshot(&dir.0);
        if edited { dir.write(&old, b"exact personal notes"); }
        let b = phase04_course("<pre><code class='language-python'>a</code></pre>");
        let d = phase04_publish(&b, &dir);
        let root = phase04_root(&d);
        assert_eq!(root["versions"].as_array_of_tables().unwrap().len(), 2, "equal-display attribute change must publish");
        let review = root["reviews"].as_array_of_tables().unwrap().get(0).unwrap();
        assert_eq!(review["kind"].as_str(), Some(if edited { "conflict" } else { "update" }));
        assert_eq!(review["previous_version"].as_integer(), Some(1));
        assert_eq!(review["published_version"].as_integer(), Some(2));
        if edited { assert_eq!(std::fs::read(dir.0.join(&old)).unwrap(), b"exact personal notes"); }
        for (p, bytes) in baseline.iter().filter(|(p, _)| p.contains(".fit-")) {
            assert_eq!(&std::fs::read(dir.0.join(p)).unwrap(), bytes);
        }
        let after = snapshot(&dir.0);
        phase04_publish(&b, &dir);
        assert_eq!(snapshot(&dir.0), after);
        let d = phase04_publish(&a, &dir);
        assert_eq!(phase04_root(&d)["versions"].as_array_of_tables().unwrap().len(), 3);
        assert_eq!(phase04_root(&d)["reviews"].as_array_of_tables().unwrap().len(), 2);
    }
}
#[test]
fn should_phase04_unverified_baselines() {
    let dir = FixtureDir::new();
    let a = phase04_course("<h3 id='one'>Read</h3>");
    let mut d = phase04_publish(&a, &dir);
    let id = d["moodle"]["root_artifact_id"].as_str().unwrap().to_owned();
    let t = d["artifacts"].as_array_of_tables_mut().unwrap().iter_mut().find(|t| t["id"].as_str() == Some(&id)).unwrap();
    for v in t["versions"].as_array_of_tables_mut().unwrap().iter_mut() {
        for k in ["semantic_kind", "semantic_format", "semantic_baseline"] { v.remove(k); }
    }
    dir.write("IAL.toml", d.to_string());
    let old = phase04_root(&d)["versions"].to_string();
    let path = phase04_root(&d)["path"].as_str().unwrap().to_owned();
    dir.write(&path, b"notes");
    let b = phase04_course("<h3 id='two'>Read</h3>");
    let d = phase04_publish(&b, &dir);
    assert_eq!(phase04_root(&d).get("comparison_status").and_then(toml_edit::Item::as_str), Some("unverified"));
    assert_eq!(phase04_root(&d)["versions"].to_string(), old);
    assert_eq!(phase04_root(&d)["path"].as_str(), Some(path.as_str()));
    let before = snapshot(&dir.0);
    phase04_publish(&b, &dir);
    assert_eq!(snapshot(&dir.0), before, "repeat cannot adopt candidate");
    assert_eq!(std::fs::read(dir.0.join(path)).unwrap(), b"notes");
}
#[test]
fn metadata_should_keep_one_work_and_hand_edits_across_move() {
    let mut d = doc();
    let section = Section {
        source: Source {
            id: "moodle:https://moodle.vut.cz:course:302503:section:141189".into(),
            url: "https://moodle.vut.cz/course/section.php?id=141189".into(),
        },
        title: "Domácí úlohy".into(),
        summary_html: String::new(),
        capture_dir: None,
        activities: vec![],
    };
    let sid = store::upsert_section(&mut d, &section, "Domácí úlohy").unwrap();
    let id = store::upsert_work(&mut d, &source(), &sid, "Zadání", "note", None).unwrap();
    manifest::rate(&mut d, &id, 7).unwrap();
    manifest::toggle_done(&mut d, &id).unwrap();
    d = d
        .to_string()
        .replace("rating = 7", "rating = 7 # keep\nprivate = 'mine'")
        .parse()
        .unwrap();
    let same = store::upsert_work(&mut d, &source(), &sid, "New title", "note", None).unwrap();
    assert_eq!(same, id);
    assert_eq!(d["items"].as_array_of_tables().unwrap().len(), 1);
    assert!(d.to_string().contains("rating = 7 # keep"));
    assert!(d.to_string().contains("private = 'mine'"));
    assert_eq!(
        d["items"].as_array_of_tables().unwrap().get(0).unwrap()["title"].as_str(),
        Some("Zadání")
    );
}
#[test]
fn should_preserve_manual_collision_edits_versions_and_restore() {
    let dir = FixtureDir::new();
    dir.write("IAL.md", b"");
    let mut d = doc();
    let mut i = input();
    let a = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(a.path.as_deref(), Some("IAL-2.md"));
    dir.write("IAL-2.md", b"my notes");
    let before = d.to_string();
    let tree = snapshot(&dir.0);
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(d.to_string(), before);
    assert_eq!(snapshot(&dir.0), tree);
    i.rendered = b"# Changed link\n".to_vec();
    let changed = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(changed.path.as_deref(), Some("IAL-3.md"));
    assert_eq!(std::fs::read(dir.0.join("IAL-2.md")).unwrap(), b"my notes");
    std::fs::remove_file(dir.0.join("IAL-3.md")).unwrap();
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(std::fs::read(dir.0.join("IAL-3.md")).unwrap(), i.rendered);
    assert_eq!(std::fs::read(dir.0.join("IAL.md")).unwrap(), b"");
    store::validate_metadata(&dir.0, &d).unwrap();
    let (_, untracked) = fit_progress_tracker::storage::discovery::statuses(&dir.0, &d).unwrap();
    assert_eq!(untracked, vec!["IAL.md"]);
    let tree = snapshot(&dir.0);
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(snapshot(&dir.0), tree);
}
#[test]
fn metadata_should_reject_unsafe_version_paths() {
    let dir = FixtureDir::new();
    let mut d = doc();
    store::publish_artifact(&dir.0, &mut d, &input()).unwrap();
    let bad = d
        .to_string()
        .replace("source_baseline = \"", "source_baseline = \"../")
        .parse()
        .unwrap();
    assert!(store::validate_metadata(&dir.0, &bad).is_err());
    assert!(
        store::select_artifact_path(
            &dir.0,
            &d,
            "artifact-9",
            "../escape",
            false,
            &BTreeSet::new()
        )
        .is_err()
    );
}
#[test]
fn should_clear_failed_status_on_identical_success_without_replacing_annotations() {
    let dir = FixtureDir::new();
    let mut d = doc();
    let i = input();
    let first = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    dir.write(first.path.as_ref().unwrap(), b"my annotations");
    store::record_failure(&mut d, &i, "failed", "transfer unavailable").unwrap();
    let count = d["artifacts"].as_array_of_tables().unwrap().get(0).unwrap()["versions"]
        .as_array_of_tables()
        .unwrap()
        .len();
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    let t = d["artifacts"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(t["status"].as_str(), Some("generated"));
    assert!(t.get("diagnostic").is_none());
    assert_eq!(t["versions"].as_array_of_tables().unwrap().len(), count);
    assert_eq!(
        std::fs::read(dir.0.join(first.path.unwrap())).unwrap(),
        b"my annotations"
    );
}
#[cfg(unix)]
#[test]
fn should_refuse_symlink_publication_and_preserve_manifest_conflict() {
    let dir = FixtureDir::new();
    dir.write("outside", b"mine");
    std::os::unix::fs::symlink(dir.0.join("outside"), dir.0.join("IAL.md")).unwrap();
    assert!(store::publish_artifact(&dir.0, &mut doc(), &input()).is_err());
    let path = dir.0.join("IAL.toml");
    manifest::publish_new(&path, &doc()).unwrap();
    let old = std::fs::read(&path).unwrap();
    dir.write("IAL.toml", b"# editor\ncode='IAL'\n");
    assert!(manifest::replace_checked(&path, &old, &doc()).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"# editor\ncode='IAL'\n");
}
