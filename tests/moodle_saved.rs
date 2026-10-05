mod support;
use fit_progress_tracker::import::moodle::read_saved_course;
use support::*;
#[test]
fn course_should_retain_real_ids_and_five_sections() {
    let dir = collection();
    let before = snapshot(&dir.0);
    let course = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    assert_eq!(course.code, "IAL");
    assert_eq!(
        course.source.id,
        "moodle:https://moodle.vut.cz:course:302503"
    );
    assert_eq!(
        course
            .sections
            .iter()
            .map(|s| s.title.as_str())
            .collect::<Vec<_>>(),
        [
            "Úvod",
            "Přednášky",
            "Domácí úlohy",
            "Náhradní projekty",
            "Organizace zkoušek"
        ]
    );
    assert!(course.sections[1].source.id.ends_with(":section:141188"));
    let activity = &course.sections[1].activities[0];
    assert!(activity.inline_html.contains("12. Grafové algoritmy"));
    assert!(
        activity
            .detail_html
            .as_ref()
            .unwrap()
            .contains("Asymptotická")
    );
    assert!(
        activity
            .files
            .iter()
            .any(|f| f.source.url.contains("mod_folder/content/0/01_"))
    );
    assert_eq!(course.sections[1].activities.len(), 2);
    assert_eq!(snapshot(&dir.0), before);
}
#[test]
fn course_should_reject_login_and_conflicting_code() {
    let dir = collection();
    assert!(read_saved_course(&dir.0.join("course.html"), Some("IFJ")).is_err());
    dir.write("course.html", include_str!("fixtures/moodle/login.html"));
    let before = snapshot(&dir.0);
    assert!(read_saved_course(&dir.0.join("course.html"), Some("IAL")).is_err());
    assert_eq!(snapshot(&dir.0), before);
}
#[test]
fn capture_should_reject_missing_contradicted_and_unknown_context() {
    for (from, to, code) in [
        ("course-302503", "", "missing-course-context"),
        ("course-302503", "course-999", "foreign-course"),
        ("cmid-712821", "cmid-999999", "unknown-module"),
    ] {
        let dir = collection();
        dir.write(
            "Přednášky/Prezentace k přednáškám/activity.html",
            include_str!("fixtures/moodle/ial-presentations.html").replace(from, to),
        );
        let course = read_saved_course(&dir.0.join("course.html"), None).unwrap();
        assert!(
            course.diagnostics.iter().any(|d| d.code == code),
            "{:?}",
            course.diagnostics
        );
        assert!(course.sections[1].activities[0].detail_html.is_none());
    }
}
#[test]
fn capture_should_reject_ambiguous_copies() {
    let dir = collection();
    dir.write(
        "duplicate.html",
        include_str!("fixtures/moodle/ial-presentations.html"),
    );
    let course = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    assert!(
        course
            .diagnostics
            .iter()
            .any(|d| d.code == "ambiguous-capture")
    );
    assert!(course.sections[1].activities[0].detail_html.is_none());
}
