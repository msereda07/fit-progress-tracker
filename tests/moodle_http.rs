use fit_progress_tracker::import::http::{
    Limits, VerifiedPage, course_target, verify_course_document,
};

#[test]
fn should_reject_unsafe_targets_and_limits() {
    assert_eq!(
        course_target("https://moodle.vut.cz/course/view.php?id=302503")
            .unwrap()
            .course_id,
        "302503"
    );
    for url in [
        "http://moodle.vut.cz/course/view.php?id=1",
        "https://moodle.vut.cz.evil.test/course/view.php?id=1",
        "https://u:p@moodle.vut.cz/course/view.php?id=1",
        "https://moodle.vut.cz/course/view.php?id=1&id=2",
        "https://moodle.vut.cz/course/view.php?id=abc",
        "https://moodle.vut.cz/course/view.php?id=1&token=secret",
    ] {
        assert_eq!(course_target(url).err().unwrap().code, "invalid-course-url");
    }
    assert_eq!(Limits::new(1, 512).unwrap().max_file_bytes, 536_870_912);
    assert_eq!(Limits::new(1, 0).err().unwrap().code, "invalid-file-limit");
    assert_eq!(
        Limits::new(1, u64::MAX).err().unwrap().code,
        "invalid-file-limit"
    );
}

#[test]
fn should_require_selected_course_content_not_login_or_foreign_html() {
    let target = course_target("https://moodle.vut.cz/course/view.php?id=302503").unwrap();
    let page = VerifiedPage {
        source_url: target.url.to_string(),
        html: include_str!("fixtures/moodle/ial-course.html").into(),
    };
    verify_course_document(&page, &target).unwrap();
    for html in [
        include_str!("fixtures/moodle/login.html").to_owned(),
        page.html.replace("course-302503", "course-999"),
        "<html><h1>permission denied</h1></html>".into(),
    ] {
        assert!(
            verify_course_document(
                &VerifiedPage {
                    source_url: target.url.to_string(),
                    html
                },
                &target
            )
            .is_err()
        );
    }
}
