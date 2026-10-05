mod support;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use support::*;
fn import(input: &Path, destination: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args([
            "--root",
            input.to_str().unwrap(),
            "import-moodle",
            "--html",
            input.join("course.html").to_str().unwrap(),
            "--destination",
            destination.to_str().unwrap(),
        ])
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

// Keep the legacy source/rendered history intact; only future semantic evidence
// is removed. This must never manufacture an old baseline from incoming bytes.
fn phase04_legacy(doc: &mut toml_edit::DocumentMut, root: &Path) {
    fn strip(t: &mut toml_edit::Table, root: &Path) {
        let keys: Vec<_> = t
            .iter()
            .map(|(k, _)| k.to_owned())
            .filter(|k| {
                k.starts_with("semantic_") || k.contains("provenance") || k == "source_kind"
            })
            .collect();
        for key in keys {
            if key == "semantic_baseline" {
                if let Some(p) = t.get(&key).and_then(toml_edit::Item::as_str) {
                    let full =
                        fit_progress_tracker::storage::discovery::relative_file(root, p).unwrap();
                    if full.exists() {
                        std::fs::remove_file(full).unwrap();
                    }
                }
            }
            t.remove(&key);
        }
    }
    if let Some(artifacts) = doc["artifacts"].as_array_of_tables_mut() {
        for artifact in artifacts.iter_mut() {
            strip(artifact, root);
            for rows in ["versions", "candidates"] {
                if let Some(versions) = artifact
                    .get_mut(rows)
                    .and_then(toml_edit::Item::as_array_of_tables_mut)
                {
                    for version in versions.iter_mut() {
                        strip(version, root);
                    }
                }
            }
        }
    }
}
fn phase04_baselines(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    snapshot(root)
        .into_iter()
        .filter(|(p, _)| p.contains(".fit-upstream-") || p.contains(".fit-rendered-"))
        .collect()
}
fn phase04_pending(artifact: &toml_edit::Table, kind: &str) -> bool {
    artifact
        .get("reviews")
        .and_then(toml_edit::Item::as_array_of_tables)
        .is_some_and(|reviews| {
            reviews.iter().any(|r| {
                r.get("kind").and_then(toml_edit::Item::as_str) == Some(kind)
                    && r.get("state").and_then(toml_edit::Item::as_str) == Some("pending")
            })
        })
}
#[test]
fn should_phase04_legacy_refresh_cli() {
    let input = collection();
    let output = FixtureDir::new();
    let out = &output.0;
    assert!(import(&input.0, out).status.success());
    let path = out.join("IAL.toml");
    let (mut doc, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
    phase04_legacy(&mut doc, out);
    let item = doc["items"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
        .find(|t| t["kind"].as_str() == Some("note"))
        .unwrap();
    let id = item["id"].as_str().unwrap().to_owned();
    let source = item["source_id"].as_str().unwrap().to_owned();
    let old_path = item["path"].as_str().unwrap().to_owned();
    item["rating"] = toml_edit::value(7);
    item["done"] = toml_edit::value(true);
    item["private"] = toml_edit::value("my exact state");
    let children: toml_edit::DocumentMut = "[[subtasks]]\nid = 'child'\ntitle = 'Study'\nrating = 3\ndone = true\n[[subtasks.subtasks]]\nid = 'leaf'\ntitle = 'Proof'\nrating = 5\ndone = true\n".parse().unwrap();
    item["subtasks"] = children["subtasks"].clone();
    for child in item["subtasks"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
    {
        child.set_position(None);
        for leaf in child["subtasks"]
            .as_array_of_tables_mut()
            .unwrap()
            .iter_mut()
        {
            leaf.set_position(None);
        }
    }
    fit_progress_tracker::storage::manifest::refresh_progress(&mut doc).unwrap();
    std::fs::write(
        &path,
        doc.to_string()
            .replace("rating = 7", "rating = 7 # keep this comment"),
    )
    .unwrap();
    let local = "# Personal annotations\n\nDo not replace: č, `a  b`.\n".as_bytes();
    std::fs::write(out.join(&old_path), local).unwrap();
    let (persisted_old, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
    let old_items = persisted_old.get("items").map(ToString::to_string);
    let old_artifacts = doc["artifacts"].as_array_of_tables().unwrap().clone();
    let baselines = phase04_baselines(out);
    assert!(!baselines.is_empty());
    assert!(
        baselines
            .values()
            .any(|b| String::from_utf8_lossy(b).contains("nezasahujte"))
    );
    let repeated = import(&input.0, out);
    assert!(
        repeated.status.success(),
        "{}",
        String::from_utf8_lossy(&repeated.stderr)
    );
    let (reconciled, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
    assert_eq!(reconciled.get("items").map(ToString::to_string), old_items);
    for old in old_artifacts.iter() {
        let now = fit_progress_tracker::storage::import::artifact(
            &reconciled,
            old["id"].as_str().unwrap(),
        )
        .unwrap();
        for key in [
            "path",
            "versions",
            "source_baseline",
            "rendered_baseline",
            "reviews",
        ] {
            assert_eq!(
                now.get(key).map(ToString::to_string),
                old.get(key).map(ToString::to_string),
                "first Unknown must freeze {key}"
            );
        }
    }
    let mut missing = Vec::new();
    if !reconciled["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .any(|t| t.get("comparison_status").and_then(toml_edit::Item::as_str) == Some("unverified"))
    {
        missing.push("lossy legacy repeat lacks comparison-unverified attention");
    }
    let first_unknown = snapshot(out);
    assert!(import(&input.0, out).status.success());
    assert_eq!(
        snapshot(out),
        first_unknown,
        "second Unknown repeat must converge without adoption"
    );

    // Change study text first, without a formatting refresh supplying a new baseline.
    input.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
        include_str!("fixtures/moodle/ial-assignment.html").replace("nezasahujte", "neměňte"),
    );
    assert!(import(&input.0, out).status.success());
    let (after, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
    let items = after["items"].as_array_of_tables().unwrap();
    let same: Vec<_> = items
        .iter()
        .filter(|t| t["source_id"].as_str() == Some(&source))
        .collect();
    assert_eq!(same.len(), 1);
    assert_eq!(same[0]["id"].as_str(), Some(id.as_str()));
    assert_eq!(same[0]["rating"].as_integer(), Some(7));
    assert_eq!(same[0]["done"].as_bool(), Some(true));
    let child = same[0]["subtasks"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(child["id"].as_str(), Some("child"));
    assert_eq!(child["rating"].as_integer(), Some(3));
    assert_eq!(child["done"].as_bool(), Some(true));
    let leaf = child["subtasks"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(leaf["id"].as_str(), Some("leaf"));
    assert_eq!(leaf["rating"].as_integer(), Some(5));
    assert_eq!(leaf["done"].as_bool(), Some(true));
    let newest = same[0]["path"].as_str().unwrap();
    assert_ne!(newest, old_path);
    assert!(newest.ends_with("-2.md"), "{newest}");
    assert!(
        std::fs::read_to_string(out.join(newest))
            .unwrap()
            .contains("neměňte")
    );
    assert_eq!(std::fs::read(out.join(&old_path)).unwrap(), local);
    for (p, bytes) in &baselines {
        assert_eq!(&std::fs::read(out.join(p)).unwrap(), bytes);
    }
    let artifact = after["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|t| t.get("work_item_id").and_then(toml_edit::Item::as_str) == Some(&id))
        .unwrap();
    if !phase04_pending(artifact, "conflict") {
        missing.push("first changed legacy note lacks persistent conflict review");
    }
    let changed = snapshot(out);
    assert!(import(&input.0, out).status.success()); // new process/reload
    assert_eq!(snapshot(out), changed);
    let persisted = std::fs::read_to_string(&path).unwrap();
    assert!(persisted.contains("rating = 7 # keep this comment"));
    assert!(persisted.contains("private = \"my exact state\""));

    input.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
        include_str!("fixtures/moodle/ial-assignment.html")
            .replace("nezasahujte", "neměňte")
            .replace("<p>", "<p class='decoration' style='color:red'>"),
    );
    assert!(import(&input.0, out).status.success());
    assert_eq!(
        snapshot(out),
        changed,
        "formatting-only must preserve pending state and bytes"
    );
    assert!(missing.is_empty(), "{}", missing.join("; "));
}

#[test]
fn should_phase04_linkonly_target_cli() {
    let mut missing = Vec::new();
    let mut collisions = Vec::new();
    for (case, old, new, old_title, new_title, label) in [
        (
            "external target",
            "https://external.example/A",
            "https://external.example/B",
            "Link",
            "Link",
            false,
        ),
        (
            "fragment",
            "https://external.example/A#one",
            "https://external.example/A#two",
            "Link",
            "Link",
            false,
        ),
        (
            "title only",
            "https://external.example/A",
            "https://external.example/A",
            "Authored",
            "Renamed",
            false,
        ),
        (
            "authored Label heading/link",
            "https://external.example/A",
            "https://external.example/B",
            "Authored",
            "Authored changed",
            true,
        ),
        (
            "authored Label title only",
            "https://external.example/A",
            "https://external.example/A",
            "Authored",
            "Renamed",
            true,
        ),
    ] {
        let input = FixtureDir::new();
        let output = FixtureDir::new();
        let html = |target: &str, title: &str| {
            format!(
                "<!doctype html><html><head><title>IAL course</title></head><body class='course-302503' id='page-course-view-topics'><div class='page-header-headings'><h1>Algoritmy (IAL 26/27Z)</h1></div><a href='https://moodle.vut.cz/course/view.php?id=302503'>Course</a><div class='course-content'><ul><li data-for='section' data-id='141189' data-sectionname='Section'><ul><li class='activity modtype_{}' data-id='712824'><div data-activityname='{title}'>{}</div></li></ul></li></ul></div></body></html>",
                if label { "label" } else { "url" },
                if label {
                    format!(
                        "<div class='activity-altcontent'><h3><a href='{target}'>{title}</a></h3></div>"
                    )
                } else {
                    format!("<div class='activityname'><a href='{target}'>{title}</a></div>")
                }
            )
        };
        input.write("course.html", html(old, old_title));
        if case == "title only" || case == "authored Label title only" {
            let render = |body: String| {
                let c = fit_progress_tracker::import::moodle::read_course_html(
                    &body,
                    "https://moodle.vut.cz/course/view.php?id=302503",
                    None,
                )
                .unwrap();
                fit_progress_tracker::import::markdown::render_course(
                    &c,
                    "IAL.md",
                    &Default::default(),
                )
                .unwrap()
            };
            collisions.push((render(html(old, old_title)), render(html(new, new_title))));
        }
        let first = import(&input.0, &output.0);
        assert!(
            first.status.success(),
            "{case}: {}",
            String::from_utf8_lossy(&first.stderr)
        );
        let path = output.0.join("IAL.toml");
        let (mut doc, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
        phase04_legacy(&mut doc, &output.0);
        std::fs::write(&path, doc.to_string()).unwrap();
        let root_id = doc["moodle"]["root_artifact_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let root = fit_progress_tracker::storage::import::artifact(&doc, &root_id).unwrap()["path"]
            .as_str()
            .unwrap()
            .to_owned();
        let baseline = phase04_baselines(&output.0);
        assert!(
            baseline
                .values()
                .any(|b| String::from_utf8_lossy(b).contains(old))
        );
        let local = b"# Edited root\nPersonal text stays byte exact.\n";
        std::fs::write(output.0.join(&root), local).unwrap();
        input.write("course.html", html(new, new_title));
        assert!(import(&input.0, &output.0).status.success());
        let (after, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
        let artifact = fit_progress_tracker::storage::import::artifact(&after, &root_id).unwrap();
        assert_eq!(std::fs::read(output.0.join(&root)).unwrap(), local);
        for (p, bytes) in baseline {
            assert_eq!(std::fs::read(output.0.join(p)).unwrap(), bytes);
        }
        assert_eq!(
            after.get("items").map(ToString::to_string),
            doc.get("items").map(ToString::to_string),
            "{case}: no new completable work"
        );
        if case == "title only" || case == "authored Label title only" {
            if phase04_pending(artifact, "conflict") || phase04_pending(artifact, "update") {
                missing.push(format!(
                    "{case}: ambiguous legacy incorrectly marked content"
                ));
            }
            for key in [
                "path",
                "versions",
                "source_baseline",
                "rendered_baseline",
                "reviews",
            ] {
                let old_artifact =
                    fit_progress_tracker::storage::import::artifact(&doc, &root_id).unwrap();
                if artifact.get(key).map(ToString::to_string)
                    != old_artifact.get(key).map(ToString::to_string)
                {
                    missing.push(format!("{case}: Unknown advanced successful {key}"));
                }
            }
            if artifact
                .get("comparison_status")
                .and_then(toml_edit::Item::as_str)
                != Some("unverified")
            {
                missing.push(format!("{case}: missing comparison-unverified"));
            }
        } else {
            assert!(
                artifact["path"].as_str().unwrap().ends_with("-2.md"),
                "{case}"
            );
            if !phase04_pending(artifact, "conflict") {
                missing.push(format!("{case}: missing persistent conflict review"));
            }
        }
        let changed = snapshot(&output.0);
        assert!(import(&input.0, &output.0).status.success());
        assert_eq!(snapshot(&output.0), changed, "{case}: restart/repeat");
    }
    assert_eq!(collisions.len(), 2);
    assert_eq!(
        collisions[0], collisions[1],
        "actual old AND new authored/generated bytes collide"
    );
    // Fresh imports deliberately retain provenance. No fixture adoption/stripping.
    for (case, label, old_body, new_body, changed) in [
        ("fresh generated rename", false, "", "", false),
        (
            "fresh authored label rename",
            true,
            "<h3>Authored</h3>",
            "<h3>Renamed</h3>",
            true,
        ),
        (
            "fresh authored target",
            true,
            "<a href='https://external.example/A'>Read</a>",
            "<a href='https://external.example/B'>Read</a>",
            true,
        ),
        (
            "fresh language",
            true,
            "<pre><code class='language-rust'>a  b</code></pre>",
            "<pre><code class='language-python'>a  b</code></pre>",
            true,
        ),
        (
            "fresh anchor",
            true,
            "<h3 id='one'>Read</h3>",
            "<h3 id='two'>Read</h3>",
            true,
        ),
        (
            "fresh exact repeat",
            true,
            "<p>Read</p>",
            "<p>Read</p>",
            false,
        ),
    ] {
        let input = FixtureDir::new();
        let output = FixtureDir::new();
        let html = |title: &str, body: &str| {
            format!(
                "<html><head><title>IAL course</title></head><body class='course-302503' id='page-course-view-topics'><div class='page-header-headings'><h1>Algoritmy (IAL 26/27Z)</h1></div><a href='https://moodle.vut.cz/course/view.php?id=302503'>Course</a><div class='course-content'><ul><li data-for='section' data-id='141189' data-sectionname='Section'><ul><li class='activity modtype_{}' data-id='712824'><div data-activityname='{title}'>{}</div></li></ul></li></ul></div></body></html>",
                if label { "label" } else { "url" },
                if label {
                    format!("<div class='activity-altcontent'>{body}</div>")
                } else {
                    format!(
                        "<div class='activityname'><a href='https://external.example/A'>{title}</a></div>"
                    )
                }
            )
        };
        input.write("course.html", html("Authored", old_body));
        assert!(import(&input.0, &output.0).status.success(), "{case}");
        let path = output.0.join("IAL.toml");
        let (old, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
        let root_id = old["moodle"]["root_artifact_id"].as_str().unwrap();
        let artifact = fit_progress_tracker::storage::import::artifact(&old, root_id).unwrap();
        let old_path = artifact["path"].as_str().unwrap();
        let version = artifact["versions"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap();
        if version
            .get("semantic_format")
            .and_then(toml_edit::Item::as_str)
            != Some("study-source-v1")
        {
            missing.push(format!(
                "{case}: fresh success lacks complete semantic evidence"
            ));
        } else {
            let p = version["semantic_baseline"].as_str().unwrap();
            let evidence: toml_edit::DocumentMut = std::fs::read_to_string(output.0.join(p))
                .unwrap()
                .parse()
                .unwrap();
            assert_eq!(evidence["artifact_id"].as_str(), Some(root_id));
            assert_eq!(
                evidence["owner_source_id"].as_str(),
                artifact["owner_source_id"].as_str()
            );
            assert_eq!(evidence["publication_ref"].as_str(), Some("version:1"));
            assert!(
                evidence["blocks"]
                    .as_array_of_tables()
                    .unwrap()
                    .iter()
                    .any(|b| b.get("source_kind").and_then(toml_edit::Item::as_str)
                        == Some(if label { "label" } else { "link-only" }))
            );
        }
        let local = b"# Personal root\nDo not overwrite.\n";
        std::fs::write(output.0.join(old_path), local).unwrap();
        input.write(
            "course.html",
            html(
                if case == "fresh exact repeat" {
                    "Authored"
                } else {
                    "Renamed"
                },
                new_body,
            ),
        );
        let refreshed = import(&input.0, &output.0);
        assert!(refreshed.status.success());
        if case == "fresh generated rename"
            && !String::from_utf8_lossy(&refreshed.stdout).contains("organisation")
        {
            missing.push(format!("{case}: missing organisation report"));
        }
        let (now, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
        let current = fit_progress_tracker::storage::import::artifact(&now, root_id).unwrap();
        assert_eq!(std::fs::read(output.0.join(old_path)).unwrap(), local);
        if changed && !phase04_pending(current, "conflict") {
            missing.push(format!("{case}: missing content conflict"));
        }
        if !changed && (phase04_pending(current, "conflict") || phase04_pending(current, "update"))
        {
            missing.push(format!("{case}: false content review"));
        }
        if changed && current["versions"].as_array_of_tables().unwrap().len() != 2 {
            missing.push(format!("{case}: same-display change not versioned"));
        }
        let before_repeat = snapshot(&output.0);
        assert!(import(&input.0, &output.0).status.success());
        assert_eq!(
            snapshot(&output.0),
            before_repeat,
            "{case}: exact known repeat"
        );
    }
    assert!(missing.is_empty(), "{}", missing.join("; "));
}
#[test]
fn happy_should_import_to_explicit_destination_without_semester() {
    let dir = collection();
    dir.write(".fpt.toml", "last_semester = [\n");
    let out = dir.0.join("output");
    let result = import(&dir.0, &out);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let (doc, _) = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml")).unwrap();
    assert_eq!(doc["sections"].as_array_of_tables().unwrap().len(), 5);
    assert_eq!(doc["items"].as_array_of_tables().unwrap().len(), 4);
    let note = std::fs::read_to_string(out.join("IAL.md")).unwrap();
    assert!(note.contains("12. Grafové algoritmy"));
    assert!(note.contains("STUDIS"));
    assert!(note.contains("01_2026_Uvod_a_slozitost.pdf)"));
    assert_eq!(
        std::fs::read(dir.0.join(".fpt.toml")).unwrap(),
        b"last_semester = [\n"
    );
    assert!(String::from_utf8_lossy(&result.stdout).contains("offline"));
}
#[test]
fn invalid_should_reject_login_before_creating_destination() {
    let dir = FixtureDir::new();
    dir.write("course.html", include_str!("fixtures/moodle/login.html"));
    let out = dir.0.join("output");
    assert!(!import(&dir.0, &out).status.success());
    assert!(!out.exists());
}
#[test]
fn should_preserve_user_state_edits_and_stabilize_versions() {
    let dir = collection();
    let out = dir.0.join("output");
    std::fs::create_dir(&out).unwrap();
    std::fs::write(out.join("IAL.md"), b"").unwrap();
    let r = import(&dir.0, &out);
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    let path = out.join("IAL.toml");
    let (mut d, _) = fit_progress_tracker::storage::manifest::load(&path).unwrap();
    let items = d["items"].as_array_of_tables_mut().unwrap();
    let item = items
        .iter_mut()
        .find(|t| t["kind"].as_str() == Some("note"))
        .unwrap();
    item["rating"] = toml_edit::value(7);
    item["done"] = toml_edit::value(true);
    item["private"] = toml_edit::value("mine");
    let note = item["path"].as_str().unwrap().to_owned();
    fit_progress_tracker::storage::manifest::refresh_progress(&mut d).unwrap();
    std::fs::write(
        &path,
        d.to_string().replace("rating = 7", "rating = 7 # keep"),
    )
    .unwrap();
    std::fs::write(out.join(&note), b"my annotations").unwrap();
    let before = snapshot(&out);
    assert!(import(&dir.0, &out).status.success());
    assert_eq!(snapshot(&out), before);
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
        include_str!("fixtures/moodle/ial-assignment.html").replace("nezasahujte", "neměňte"),
    );
    assert!(import(&dir.0, &out).status.success());
    let changed = snapshot(&out);
    assert!(import(&dir.0, &out).status.success());
    assert_eq!(snapshot(&out), changed);
    assert_eq!(std::fs::read(out.join(&note)).unwrap(), b"my annotations");
    assert_eq!(std::fs::read(out.join("IAL.md")).unwrap(), b"");
    let manifest = std::fs::read_to_string(path).unwrap();
    assert!(manifest.contains("rating = 7 # keep"));
    assert!(manifest.contains("private = \"mine\""));
}
#[test]
fn cycle_should_stabilize_root_activity_activity_pair_and_self_edge() {
    for kind in ["root", "pair", "self"] {
        let dir = collection();
        let out = dir.0.join("output");
        let presentations = include_str!("fixtures/moodle/ial-presentations.html");
        let assignment = include_str!("fixtures/moodle/ial-assignment.html");
        let target = match kind {
            "root" => "https://moodle.vut.cz/course/view.php?id=302503",
            "pair" => "https://moodle.vut.cz/mod/folder/view.php?id=712826",
            _ => "https://moodle.vut.cz/mod/folder/view.php?id=712821",
        };
        let modified = presentations.replace(
            "Prezentace.</p>",
            &format!("Prezentace. <a href='{target}'>target</a></p>"),
        );
        dir.write("Přednášky/Prezentace k přednáškám/activity.html", &modified);
        if kind == "pair" {
            dir.write(
                "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
                assignment.replace(
                    "</p>",
                    "<a href='https://moodle.vut.cz/mod/folder/view.php?id=712821'>back</a></p>",
                ),
            );
        }
        let r = import(&dir.0, &out);
        assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
        assert!(String::from_utf8_lossy(&r.stderr).contains("cyclic-note-link"));
        let first = snapshot(&out);
        assert!(import(&dir.0, &out).status.success());
        assert_eq!(snapshot(&out), first);
        dir.write(
            "Přednášky/Prezentace k přednáškám/activity.html",
            modified.replace("Prezentace.", "Nové prezentace."),
        );
        assert!(import(&dir.0, &out).status.success());
        let changed = snapshot(&out);
        assert!(import(&dir.0, &out).status.success());
        assert_eq!(snapshot(&out), changed);
    }
}
#[test]
fn should_preserve_unreferenced_pdf_and_restore_generated_note() {
    let dir = collection();
    dir.write(
        "Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf",
        b"personal material",
    );
    assert!(import(&dir.0, &dir.0).status.success());
    let (d, _) = fit_progress_tracker::storage::manifest::load(&dir.0.join("IAL.toml")).unwrap();
    assert!(!d.to_string().contains("Opora"));
    assert_eq!(
        std::fs::read(
            dir.0
                .join("Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf")
        )
        .unwrap(),
        b"personal material"
    );
    let root = d["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|t| t["owner_source_id"].as_str() == d["moodle"]["source_id"].as_str())
        .unwrap()["path"]
        .as_str()
        .unwrap()
        .to_owned();
    let note = std::fs::read(dir.0.join(&root)).unwrap();
    std::fs::remove_file(dir.0.join(&root)).unwrap();
    assert!(import(&dir.0, &dir.0).status.success());
    assert_eq!(std::fs::read(dir.0.join(root)).unwrap(), note);
}
fn validate_links(root: &Path) {
    for (path, bytes) in snapshot(root) {
        if !path.ends_with(".md") {
            continue;
        }
        let text = String::from_utf8(bytes).unwrap();
        for after in text.split("](").skip(1) {
            let target = after.split(')').next().unwrap();
            if target.starts_with("http") || target.starts_with('#') {
                continue;
            }
            let path_part = target.split('#').next().unwrap();
            let mut decoded = Vec::new();
            let mut chars = path_part.bytes();
            while let Some(b) = chars.next() {
                if b == b'%' {
                    let a = (chars.next().unwrap() as char).to_digit(16).unwrap();
                    let b = (chars.next().unwrap() as char).to_digit(16).unwrap();
                    decoded.push((a * 16 + b) as u8);
                } else {
                    decoded.push(b);
                }
            }
            let local = root
                .join(&path)
                .parent()
                .unwrap()
                .join(String::from_utf8(decoded).unwrap())
                .canonicalize()
                .unwrap_or_else(|_| panic!("broken link {target} in {path}"));
            assert!(local.starts_with(root.canonicalize().unwrap()));
            assert!(local.is_file());
        }
    }
}
#[test]
fn should_retain_identity_when_verified_file_alias_replaces_original_reference() {
    let dir = collection();
    let out = dir.0.join("output");
    let main = include_str!("fixtures/moodle/ial-course.html");
    let detail = include_str!("fixtures/moodle/ial-presentations.html");
    dir.write(
        "Přednášky/Prezentace k přednáškám/activity.html",
        detail
            .replace("<div class=\"foldertree\">", "<div class=\"ignored\">")
            .replace("mod_folder/content/0/", "mod_folder/intro/"),
    );
    assert!(import(&dir.0, &out).status.success());
    let before = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml"))
        .unwrap()
        .0;
    dir.write("Přednášky/Prezentace k přednáškám/activity.html", detail);
    assert!(import(&dir.0, &out).status.success());
    dir.write(
        "course.html",
        main.replace("mod_folder/intro/", "mod_folder/content/0/"),
    );
    assert!(import(&dir.0, &out).status.success());
    let after = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml"))
        .unwrap()
        .0;
    let ids = |d: &toml_edit::DocumentMut| {
        d["items"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&after), ids(&before));
    assert_eq!(after["items"].as_array_of_tables().unwrap().len(), 4);
}
#[test]
fn should_refuse_conflicting_existing_alias_work_without_losing_progress() {
    let dir = collection();
    let out = dir.0.join("output");
    for n in [
        "01_2026_Uvod_a_slozitost.pdf",
        "02_2026_ADT_seznamy.pdf",
        "03_2026_Zasobnik_fronta.pdf",
    ] {
        std::fs::remove_file(dir.0.join(format!("Přednášky/Prezentace k přednáškám/{n}"))).unwrap();
    }
    assert!(import(&dir.0, &out).status.success());
    dir.write(
        "Přednášky/Prezentace k přednáškám/01_2026_Uvod_a_slozitost.pdf",
        b"source",
    );
    let before = snapshot(&out);
    let r = import(&dir.0, &out);
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("multiple existing"));
    assert_eq!(snapshot(&out), before);
}
#[test]
fn should_preserve_annotated_destination_when_saved_source_disappears() {
    let dir = collection();
    let out = dir.0.join("output");
    assert!(import(&dir.0, &out).status.success());
    let rel = "Přednášky/Prezentace k přednáškám/01_2026_Uvod_a_slozitost.pdf";
    std::fs::remove_file(dir.0.join(rel)).unwrap();
    std::fs::write(out.join(rel), b"my annotations").unwrap();
    let before = snapshot(&out);
    assert!(import(&dir.0, &out).status.success());
    assert_eq!(snapshot(&out), before);
}
#[test]
fn invalid_should_reject_missing_or_wrong_type_imported_section_path() {
    for replacement in ["", "path = 12"] {
        let dir = collection();
        let out = dir.0.join("output");
        assert!(import(&dir.0, &out).status.success());
        let p = out.join("IAL.toml");
        let text = std::fs::read_to_string(&p)
            .unwrap()
            .replace("path = \"Přednášky\"", replacement);
        std::fs::write(p, text).unwrap();
        let before = snapshot(&out);
        let r = import(&dir.0, &out);
        assert!(!r.status.success());
        assert!(!String::from_utf8_lossy(&r.stderr).contains("panicked"));
        assert_eq!(snapshot(&out), before);
    }
}
#[test]
fn should_keep_activity_artifact_when_only_transport_query_changes() {
    let dir = collection();
    let out = dir.0.join("output");
    assert!(import(&dir.0, &out).status.success());
    let first = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml"))
        .unwrap()
        .0;
    dir.write(
        "course.html",
        include_str!("fixtures/moodle/ial-course.html").replace(
            "folder/view.php?id=712821",
            "folder/view.php?forceview=1&amp;id=712821",
        ),
    );
    assert!(import(&dir.0, &out).status.success());
    let after = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml"))
        .unwrap()
        .0;
    let note_ids = |d: &toml_edit::DocumentMut| {
        d["artifacts"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .filter(|t| {
                t["owner_source_id"]
                    .as_str()
                    .unwrap()
                    .ends_with(":cm:712821")
                    && t["source_url"].as_str().unwrap().contains("view.php")
            })
            .map(|t| t["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(note_ids(&after), note_ids(&first));
}
#[test]
fn happy_should_register_destination_only_downloads_without_rewriting_them() {
    let dir = collection();
    let out = dir.0.join("output");
    let names = [
        "01_2026_Uvod_a_slozitost.pdf",
        "02_2026_ADT_seznamy.pdf",
        "03_2026_Zasobnik_fronta.pdf",
    ];
    for n in names {
        let rel = format!("Přednášky/Prezentace k přednáškám/{n}");
        let source = dir.0.join(&rel);
        let destination = out.join(&rel);
        std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
        std::fs::rename(source, destination).unwrap();
    }
    let original = snapshot(&out);
    let result = import(&dir.0, &out);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for (p, bytes) in original {
        assert_eq!(std::fs::read(out.join(p)).unwrap(), bytes);
    }
    let (doc, _) = fit_progress_tracker::storage::manifest::load(&out.join("IAL.toml")).unwrap();
    assert_eq!(doc["items"].as_array_of_tables().unwrap().len(), 4);
    validate_links(&out);
    let before = snapshot(&out);
    assert!(import(&dir.0, &out).status.success());
    assert_eq!(snapshot(&out), before);
}
#[test]
#[ignore = "requires read-only local IAL collection; imports only a temporary copy"]
fn acceptance_should_import_copied_real_ial() {
    let original = Path::new("/home/msd/uni/3sem/Algoritmy(IAL_26-27Z)");
    let before = snapshot(original);
    let dir = FixtureDir::new();
    for (path, bytes) in &before {
        dir.write(path, bytes);
    }
    let main_captures: Vec<_> = before
        .keys()
        .filter(|p| !p.contains('/') && p.ends_with(".html"))
        .collect();
    assert_eq!(main_captures.len(), 1, "expected one root course capture");
    let html = dir.0.join(main_captures[0]);
    let report = fit_progress_tracker::import::import_saved(&html, &dir.0, None).unwrap();
    assert_eq!(report.work_items, 4, "{:?}", report.diagnostics);
    let note = std::fs::read_to_string(dir.0.join(report.root_note.as_ref().unwrap())).unwrap();
    assert!(note.contains("12. Grafové algoritmy"));
    assert!(note.contains("c206-ext.c"));
    assert!(note.contains("STUDIS"));
    let (doc, _) = fit_progress_tracker::storage::manifest::load(&dir.0.join("IAL.toml")).unwrap();
    assert_eq!(doc["sections"].as_array_of_tables().unwrap().len(), 5);
    assert_eq!(std::fs::read(dir.0.join("IAL.md")).unwrap(), b"");
    assert!(!doc.to_string().contains("Opora"));
    validate_links(&dir.0);
    let first = snapshot(&dir.0);
    fit_progress_tracker::import::import_saved(&html, &dir.0, None).unwrap();
    assert_eq!(snapshot(&dir.0), first);
    assert_eq!(snapshot(original), before);
    println!(
        "IAL preview: {}",
        dir.0.join(report.root_note.unwrap()).display()
    );
    println!("Manifest: {}", report.manifest.display());
    std::mem::forget(dir); // Keep this explicitly requested acceptance copy for visual review.
}
