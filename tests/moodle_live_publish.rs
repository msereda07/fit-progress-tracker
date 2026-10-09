mod support;
use fit_progress_tracker::import::{
    MaterialInput, MaterialResult,
    http::LiveError,
    moodle::{read_course_html, read_saved_course},
    saved::publish_course,
};
use support::*;
#[test]
fn should_preserve_shared_saved_publication_on_identical_repeat() {
    let dir = collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let out = dir.0.join("output");
    assert_eq!(
        publish_course(&c, &out, MaterialInput::Saved)
            .unwrap()
            .work_items,
        4
    );
    let before = snapshot(&out);
    publish_course(&c, &out, MaterialInput::Saved).unwrap();
    assert_eq!(snapshot(&out), before);
}
#[test]
fn should_publish_failed_live_sources_without_guessing_existing_file_names() {
    let dir = FixtureDir::new();
    let html = include_str!("fixtures/moodle/ial-course.html").replace(
        "<p>Rozdělení studentů do místností.</p>",
        "<a href='https://files.example/manual.pdf'>manual</a>",
    );
    let c = read_course_html(
        &html,
        "https://moodle.vut.cz/course/view.php?id=302503",
        None,
    )
    .unwrap();
    dir.write("manual.pdf", b"unrelated user material");
    let materials: Vec<_> = c
        .direct_files
        .values()
        .flatten()
        .chain(
            c.sections
                .iter()
                .flat_map(|s| &s.activities)
                .flat_map(|a| &a.files),
        )
        .map(|f| MaterialResult {
            reference: f.clone(),
            staged: Err(LiveError {
                stage: "file",
                code: "fixture-failed",
            }),
        })
        .collect();
    let report = publish_course(&c, &dir.0, MaterialInput::Live(&materials)).unwrap();
    let md = std::fs::read_to_string(dir.0.join(report.root_note.unwrap())).unwrap();
    assert!(md.contains("https://files.example/manual.pdf"));
    assert_eq!(
        std::fs::read(dir.0.join("manual.pdf")).unwrap(),
        b"unrelated user material"
    );
    assert!(!report.diagnostics.is_empty());
    let (d, _) = fit_progress_tracker::storage::manifest::load(&dir.0.join("IAL.toml")).unwrap();
    assert!(
        d["artifacts"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .any(
                |t| t["source_url"].as_str() == Some("https://files.example/manual.pdf")
                    && t["status"].as_str() == Some("failed")
                    && t["diagnostic"].as_str() == Some("file: fixture-failed")
            )
    );
    assert!(report.diagnostics.iter().any(|diagnostic| {
        diagnostic.code == "fixture-failed" && diagnostic.message.ends_with("file: fixture-failed")
    }));
}
#[test]
fn should_reject_materials_not_observed_in_selected_course_before_writes() {
    let dir = FixtureDir::new();
    let c = read_course_html(
        include_str!("fixtures/moodle/ial-course.html"),
        "https://moodle.vut.cz/course/view.php?id=302503",
        None,
    )
    .unwrap();
    let mut reference = c.sections[1].activities[0].files[0].clone();
    reference.owner_id = "other-course".into();
    assert!(
        publish_course(
            &c,
            &dir.0.join("output"),
            MaterialInput::Live(&[MaterialResult {
                reference,
                staged: Err(LiveError {
                    stage: "file",
                    code: "failed"
                })
            }])
        )
        .is_err()
    );
    assert!(!dir.0.join("output").exists());
}
#[test]
fn should_keep_existing_activity_note_link_when_new_detail_is_unavailable() {
    let dir = FixtureDir::new();
    let mut c = read_course_html(
        include_str!("fixtures/moodle/ial-course.html"),
        "https://moodle.vut.cz/course/view.php?id=302503",
        None,
    )
    .unwrap();
    fit_progress_tracker::import::moodle::apply_activity_html(
        &mut c,
        "https://moodle.vut.cz/mod/folder/view.php?id=712826",
        include_str!("fixtures/moodle/ial-assignment.html"),
    )
    .unwrap();
    let report = publish_course(&c, &dir.0, MaterialInput::Live(&[])).unwrap();
    let first = std::fs::read_to_string(dir.0.join(report.root_note.unwrap())).unwrap();
    assert!(first.contains("index.md"));
    c.sections[2].activities[1].detail_html = None;
    let report = publish_course(&c, &dir.0, MaterialInput::Live(&[])).unwrap();
    let root = std::fs::read_to_string(dir.0.join(report.root_note.unwrap())).unwrap();
    assert!(root.contains("index.md"), "{root}");
}
