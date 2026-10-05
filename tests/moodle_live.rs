use fit_progress_tracker::import::{live::page_links, moodle::read_course_html};
#[test]
fn should_only_follow_known_useful_selected_course_pages() {
    let html = include_str!("fixtures/moodle/ial-course.html");
    let c = read_course_html(
        html,
        "https://moodle.vut.cz/course/view.php?id=302503",
        None,
    )
    .unwrap();
    let augmented = format!(
        "{html}<a href='https://moodle.vut.cz/mod/folder/view.php?id=999'>unknown</a><a href='https://moodle.vut.cz/course/view.php?id=999'>other course</a><a href='https://external.example/a.html'>external</a>"
    );
    let links = page_links(&c, &augmented, &c.source.url);
    assert_eq!(links.len(), 3);
    assert!(links.iter().any(|l| l.ends_with("id=712821")));
    assert!(
        !links
            .iter()
            .any(|l| l.contains("id=999") || l.contains("forum"))
    );
}
