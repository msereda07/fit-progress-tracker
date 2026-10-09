//! Cross-process contract of `--session-stdin`: the plugin pipes Moodle cookies as the
//! first stdin line. Every case here fails before any network request.
mod support;
use serde_json::{Value, json};
use std::io::Write;
use std::process::{Child, Command, Output, Stdio};
use std::sync::mpsc;
use std::time::Duration;
use support::FixtureDir;

const SECRET: &str = "never-print-this-cookie-value";
const COURSE: &str = "https://moodle.vut.cz/course/view.php?id=302503";

fn spawn(root: &FixtureDir, args: &[&str]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run CLI")
}

/// Writes `input`, closes stdin, and returns the output.
fn run(args: &[&str], input: &str) -> Output {
    let root = FixtureDir::new();
    let mut child = spawn(&root, args);
    // The binary may exit before reading (usage errors), so a broken pipe is fine.
    let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
    child.wait_with_output().unwrap()
}

fn envelope(output: &Output) -> Value {
    assert!(output.stderr.is_empty(), "{:?}", output.stderr);
    let stdout = String::from_utf8(output.stdout.clone()).unwrap();
    assert!(!stdout.contains(SECRET), "{stdout}");
    let lines: Vec<_> = stdout.lines().collect();
    assert_eq!(lines.len(), 1, "{stdout}");
    serde_json::from_str(lines[0]).unwrap()
}

fn payload(cookies: Value) -> String {
    format!(
        "{}\n",
        json!({"v": 1, "origin": "https://moodle.vut.cz", "cookies": cookies})
    )
}

fn cookie(domain: &str) -> Value {
    json!({"name": "C", "value": SECRET, "domain": domain, "path": "/", "secure": true,
           "httpOnly": true, "session": true, "expires": -1})
}

#[test]
fn should_accept_session_stdin_only_with_json_and_session_commands() {
    let output = run(&["--session-stdin", "moodle-courses"], "");
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains("--session-stdin requires --json")
    );
    for args in [
        vec!["--json", "--session-stdin", "list-semesters"],
        vec![
            "--json",
            "--session-stdin",
            "import-moodle",
            "--html",
            "x.html",
            "--destination",
            "d",
        ],
        vec![
            "--json",
            "--session-stdin",
            "import-moodle",
            "--url",
            COURSE,
            "--destination",
            "d",
            "--browser",
            "/does/not/exist",
        ],
        vec!["--json", "moodle-courses"],
        vec!["--json", "session-check"],
        vec!["--json", "check-moodle", "--url", COURSE],
        vec![
            "--json",
            "--session-stdin",
            "session-check",
            "--cookies",
            SECRET,
        ],
    ] {
        let output = run(&args, &payload(json!([cookie("moodle.vut.cz")])));
        assert!(!output.status.success(), "{args:?}");
        let envelope = envelope(&output);
        assert_eq!(envelope["ok"], false);
        assert_eq!(envelope["error"]["code"], "usage", "{args:?}: {envelope}");
    }
}

#[test]
fn should_classify_payload_errors_without_echoing_cookie_values() {
    let cases = [
        (String::new(), "usage"),
        (format!("{SECRET}\n"), "usage"),
        (
            format!(
                "{}\n",
                json!({"v": 1, "origin": "https://id.vut.cz", "cookies": [cookie("moodle.vut.cz")]})
            ),
            "usage",
        ),
        (
            format!(
                "{}\n",
                json!({"v": 1, "origin": "https://moodle.vut.cz", "cookies": [], "password": SECRET})
            ),
            "usage",
        ),
        (format!("{}\n", "x".repeat(300 * 1024)), "usage"),
        (
            payload(json!([cookie("id.vut.cz"), cookie(".google.com")])),
            "auth_expired",
        ),
        (payload(json!([])), "auth_expired"),
    ];
    for command in [
        vec!["session-check"],
        vec!["moodle-courses"],
        vec!["check-moodle", "--url", COURSE],
    ] {
        for (input, code) in &cases {
            let mut args = vec!["--json", "--session-stdin"];
            args.extend(&command);
            let output = run(&args, input);
            assert!(!output.status.success());
            let envelope = envelope(&output);
            assert_eq!(envelope["command"], command[0]);
            assert_eq!(envelope["error"]["code"], *code, "{command:?}: {envelope}");
        }
    }
}

#[test]
fn should_read_only_the_payload_line_while_events_stdin_stays_open() {
    let root = FixtureDir::new();
    let destination = root.0.join("subject");
    let mut child = spawn(
        &root,
        &[
            "--json",
            "--events",
            "--session-stdin",
            "import-moodle",
            "--url",
            COURSE,
            "--destination",
            destination.to_str().unwrap(),
        ],
    );
    let mut stdin = child.stdin.take().unwrap();
    stdin
        .write_all(payload(json!([cookie("id.vut.cz")])).as_bytes())
        .unwrap();
    stdin.flush().unwrap();
    // Stdin stays open: the run must end on its own instead of waiting for EOF.
    let (done, finished) = mpsc::channel();
    std::thread::spawn(move || done.send(child.wait_with_output()));
    let output = finished
        .recv_timeout(Duration::from_secs(60))
        .expect("CLI waited for stdin EOF after the payload line")
        .unwrap();
    drop(stdin);
    let envelope = envelope(&output);
    assert_eq!(envelope["command"], "import-moodle");
    assert_eq!(envelope["error"]["code"], "auth_expired");
    assert!(!destination.exists());
}
