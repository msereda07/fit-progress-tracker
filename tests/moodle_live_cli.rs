use std::process::Command;
fn run(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args(args)
        .output()
        .unwrap()
}
#[test]
fn should_reject_mixed_saved_live_flags_before_browser() {
    let r = run(&[
        "import-moodle",
        "--html",
        "missing.html",
        "--url",
        "https://moodle.vut.cz/course/view.php?id=302503",
        "--destination",
        "unused",
        "--browser",
        "/does/not/exist",
    ]);
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("mutually exclusive"));
}
#[test]
fn should_validate_live_options_before_browser_start() {
    for (flag, value) in [
        ("--depth", "-1"),
        ("--depth", "abc"),
        ("--max-file-mib", "0"),
        ("--max-file-mib", "18446744073709551615"),
    ] {
        let r = run(&[
            "import-moodle",
            "--url",
            "https://moodle.vut.cz/course/view.php?id=302503",
            "--destination",
            "unused",
            "--browser",
            "/does/not/exist",
            flag,
            value,
        ]);
        assert!(!r.status.success());
        assert!(!String::from_utf8_lossy(&r.stderr).contains("browser-start-failed"));
    }
    let r = run(&[
        "import-moodle",
        "--url",
        "https://external.example/course/view.php?id=1",
        "--destination",
        "unused",
        "--browser",
        "/does/not/exist",
    ]);
    assert!(String::from_utf8_lossy(&r.stderr).contains("invalid-course-url"));
}
#[test]
fn should_keep_saved_live_only_options_rejected_and_live_browser_failure_clear() {
    let r = run(&[
        "import-moodle",
        "--html",
        "missing.html",
        "--destination",
        "unused",
        "--depth",
        "1",
    ]);
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("unknown option"));
    let r = run(&[
        "import-moodle",
        "--url",
        "https://moodle.vut.cz/course/view.php?id=302503",
        "--destination",
        "unused",
        "--browser",
        "/does/not/exist",
    ]);
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("browser-start-failed"));
}
#[test]
fn should_reject_selection_conflicts_and_missing_semester_before_browser() {
    let r = run(&[
        "import-moodle",
        "--live",
        "select",
        "--url",
        "https://moodle.vut.cz/course/view.php?id=302503",
        "--semester",
        "2026-2027/winter",
        "--browser",
        "/does/not/exist",
    ]);
    assert!(!r.status.success());
    assert!(String::from_utf8_lossy(&r.stderr).contains("unknown option"));
    let r = run(&[
        "import-moodle",
        "--live",
        "wrong",
        "--browser",
        "/does/not/exist",
    ]);
    assert!(String::from_utf8_lossy(&r.stderr).contains("--live must be select"));
}
