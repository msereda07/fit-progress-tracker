use fit_progress_tracker::import::browser::{BrowserOptions, BrowserSession};
use reqwest::Url;
use std::path::PathBuf;

#[test]
fn should_refuse_foreign_login_target_before_browser_launch() {
    let options = BrowserOptions {
        executable: Some(PathBuf::from("/does/not/exist")),
        start_url: Url::parse("https://example.com/").unwrap(),
    };
    assert_eq!(
        BrowserSession::login(&options).err().unwrap().code,
        "invalid-start-url"
    );
}
#[test]
fn should_report_missing_browser_without_exposing_protocol_data() {
    let options = BrowserOptions {
        executable: Some(PathBuf::from("/does/not/exist")),
        start_url: Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap(),
    };
    let e = BrowserSession::login(&options).err().unwrap();
    assert_eq!(e.code, "browser-start-failed");
    assert_eq!(e.to_string(), "browser: browser-start-failed");
}
