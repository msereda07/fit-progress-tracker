mod support;
use serde_json::Value;
use std::process::{Command, Output};
use support::FixtureDir;

const NOTICE: &str =
    "Complete VUT SSO/MFA in the dedicated Chrome window. Close the window to cancel.";

/// Compiles the fake browser, which exits at once so login fails after the notice.
fn live_url_import(json: bool) -> Output {
    let dir = FixtureDir::new();
    let browser = dir.0.join("fake-browser");
    let compiled = Command::new("rustc")
        .args(["--edition", "2024"])
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/support/fake_browser.rs"
        ))
        .arg("-o")
        .arg(&browser)
        .status()
        .unwrap();
    assert!(compiled.success());
    let mut command = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"));
    command.arg("--root").arg(&dir.0);
    if json {
        command.arg("--json");
    }
    command
        .args([
            "import-moodle",
            "--url",
            "https://moodle.vut.cz/course/view.php?id=302503",
            "--destination",
        ])
        .arg(dir.0.join("subject"))
        .arg("--browser")
        .arg(&browser)
        .env("FPT_FAKE_EXIT", "1")
        .output()
        .unwrap()
}

#[test]
fn should_keep_json_url_import_to_one_envelope_line_and_empty_stderr() {
    let output = live_url_import(true);
    assert!(!output.status.success());
    assert!(output.stderr.is_empty(), "stderr: {:?}", output.stderr);
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(stdout.lines().count(), 1, "{stdout}");
    let envelope: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(envelope["ok"], false);
    assert_eq!(
        envelope["warnings"],
        serde_json::json!([{"source_id": "", "code": "login-notice", "message": NOTICE}])
    );
}

#[test]
fn should_print_login_notice_to_stdout_and_error_to_stderr_in_text_mode() {
    let output = live_url_import(false);
    assert!(!output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!("{NOTICE}\n")
    );
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains("browser-closed")
    );
}
