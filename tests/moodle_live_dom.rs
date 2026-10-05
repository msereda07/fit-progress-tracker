use fit_progress_tracker::import::moodle::{
    apply_activity_html, apply_section_html, read_course_html,
};
const URL: &str = "https://moodle.vut.cz/course/view.php?id=302503";
#[test]
fn should_bind_live_root_and_activity_to_explicit_source() {
    let html = include_str!("fixtures/moodle/ial-course.html").replace(
        "<a href=\"https://moodle.vut.cz/course/view.php?id=302503\">Kurz</a>",
        "",
    );
    let mut c = read_course_html(&html, URL, None).unwrap();
    assert!(c.input_dir.is_none());
    let url = "https://moodle.vut.cz/mod/folder/view.php?id=712821";
    let detail = include_str!("fixtures/moodle/ial-presentations.html");
    for (from, to, code) in [
        ("course-302503", "course-999", "foreign-course"),
        ("course-302503", "", "missing-course-context"),
        ("cmid-712821", "cmid-712826", "module-id-mismatch"),
        (
            "page-mod-folder-view",
            "page-mod-page-view",
            "invalid-activity-type",
        ),
    ] {
        assert_eq!(
            apply_activity_html(&mut c, url, &detail.replace(from, to)).unwrap_err(),
            code
        );
        assert!(c.sections[1].activities[0].detail_html.is_none());
    }
    apply_activity_html(&mut c, url, detail).unwrap();
    assert!(
        c.sections[1].activities[0]
            .detail_html
            .as_ref()
            .unwrap()
            .contains("Asymptotická")
    );
    assert!(c.sections[1].activities[0].capture.is_none());
    assert!(read_course_html(&html, &URL.replace("302503", "999"), None).is_err());
    assert!(
        read_course_html(
            &html.replace("folder/view.php?id=712821", "folder/view.php?id=999"),
            URL,
            None
        )
        .is_err()
    );
}
#[test]
fn should_extract_summary_media_and_reconcile_observed_module_ownership() {
    let html=include_str!("fixtures/moodle/ial-course.html").replace("<p>Rozdělení studentů do místností.</p>","<p><a href='https://files.example/intro.pdf'>manual</a><a download href='https://files.example/no-extension'>data</a><video src='https://files.example/lecture.webm'></video><object data='https://files.example/document.pdf'></object><a href='https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/intro/01_2026_Uvod_a_slozitost.pdf'>lecture alias</a></p>");
    let c = read_course_html(&html, URL, None).unwrap();
    let refs = c.direct_files.values().flatten().collect::<Vec<_>>();
    assert_eq!(refs.len(), 4);
    assert!(refs.iter().all(|f| f.owner_id == c.source.id));
    assert!(refs.iter().all(|f| !f.source.url.contains("01_")));
}
#[test]
fn should_merge_only_known_selected_course_section() {
    let mut c =
        read_course_html(include_str!("fixtures/moodle/ial-course.html"), URL, None).unwrap();
    apply_section_html(
        &mut c,
        "https://moodle.vut.cz/course/section.php?id=141188",
        include_str!("fixtures/moodle/ial-section.html"),
    )
    .unwrap();
    assert_eq!(c.sections[1].activities.len(), 2);
    assert!(
        apply_section_html(
            &mut c,
            "https://moodle.vut.cz/course/section.php?id=999",
            include_str!("fixtures/moodle/ial-section.html")
        )
        .is_err()
    );
}
#[test]
fn should_not_mutate_section_when_response_contains_unknown_module() {
    let mut c =
        read_course_html(include_str!("fixtures/moodle/ial-course.html"), URL, None).unwrap();
    let before = c.sections[1].summary_html.clone();
    let bad = "<html><body class='course-302503'><div class='course-content'><div data-for='section' data-id='141188'><div class='summarytext'>unaccepted changes</div><ul><li class='activity' data-id='999'></li></ul></div></div></body></html>";
    assert!(
        apply_section_html(
            &mut c,
            "https://moodle.vut.cz/course/section.php?id=141188",
            bad
        )
        .is_err()
    );
    assert_eq!(c.sections[1].summary_html, before);
}
#[test]
fn should_keep_assignment_student_status_out_of_educational_detail() {
    let html = include_str!("fixtures/moodle/ial-course.html")
        .replace(
            "modtype_folder\" data-id=\"712826",
            "modtype_assign\" data-id=\"712826",
        )
        .replace("folder/view.php?id=712826", "assign/view.php?id=712826");
    let mut c = read_course_html(&html, URL, None).unwrap();
    let detail=include_str!("fixtures/moodle/ial-assignment.html").replace("page-mod-folder-view","page-mod-assign-view").replace("<p>Do hlavičkových souborů nezasahujte!</p>","<table class='submissionstatustable'><tr><td>private grade/account data</td></tr></table>");
    apply_activity_html(
        &mut c,
        "https://moodle.vut.cz/mod/assign/view.php?id=712826",
        &detail,
    )
    .unwrap();
    let detail = c.sections[2].activities[1].detail_html.as_ref().unwrap();
    assert!(detail.contains("STUDIS"));
    assert!(!detail.contains("private grade"));
}
#[test]
fn should_reject_useful_kind_with_interactive_endpoint_and_section_href_mismatch() {
    let root = include_str!("fixtures/moodle/ial-course.html");
    assert!(
        read_course_html(
            &root.replace("folder/view.php?id=712821", "forum/view.php?id=712821"),
            URL,
            None
        )
        .is_err()
    );
    let mut c = read_course_html(root, URL, None).unwrap();
    let before = c.sections[1].activities[0].inline_html.clone();
    let count = c.sections[1].activities[0].files.len();
    let html = "<html><body class='course-302503'><div class='course-content'><div data-for='section' data-id='141188'><ul><li class='activity modtype_folder' data-id='712821'><div class='activityname'><a href='/mod/folder/view.php?id=999'>wrong source</a></div><div class='activity-altcontent'><a href='/pluginfile.php/999/foreign.pdf'>wrong file</a></div></li></ul></div></div></body></html>";
    assert!(
        apply_section_html(
            &mut c,
            "https://moodle.vut.cz/course/section.php?id=141188",
            html
        )
        .is_err()
    );
    assert_eq!(c.sections[1].activities[0].inline_html, before);
    assert_eq!(c.sections[1].activities[0].files.len(), count);
}
