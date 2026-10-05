use fit_progress_tracker::import::moodle::read_frontpage;
const BASE: &str = "https://moodle.vut.cz/local/customfrontpage/index.php";
#[test]
fn should_parse_scoped_terms_and_digit_codes() {
    let terms = read_frontpage(include_str!("fixtures/moodle/frontpage.html"), BASE).unwrap();
    assert!(terms.iter().any(|t| t.title == "Zimní semestr 2026/2027"));
    assert!(terms.iter().flat_map(|t| &t.courses).any(|c| c.url
        == "https://moodle.vut.cz/course/view.php?id=302519"
        && c.code.as_deref() == Some("IFJ")));
    assert!(
        terms
            .iter()
            .flat_map(|t| &t.courses)
            .any(|c| c.code.as_deref() == Some("0A9"))
    );
}
#[test]
fn should_ignore_navigation_deduplicate_cards_and_leave_missing_code_uninvented() {
    let html = "<a href='https://moodle.vut.cz/course/view.php?id=99'>nav</a><div id='customfrontpage'><a aria-controls='collapse-term'><h4>Term</h4></a><div class='collapse' id='collapse-term'><div class='course-card'><div class='course-title'><a href='/course/view.php?id=1'>Unknown title</a><a href='/course/view.php?id=1'>duplicate</a><a href='https://evil.example/course/view.php?id=2'>foreign</a></div></div></div></div>";
    let terms = read_frontpage(html, BASE).unwrap();
    assert_eq!(terms.len(), 1);
    assert_eq!(terms[0].courses.len(), 1);
    assert!(terms[0].courses[0].code.is_none());
    assert_eq!(
        terms[0].courses[0].url,
        "https://moodle.vut.cz/course/view.php?id=1"
    );
    assert!(read_frontpage(include_str!("fixtures/moodle/login.html"), BASE).is_err());
}
