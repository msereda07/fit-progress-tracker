mod support;
use serde_json::Value;
use std::process::{Command, Stdio};
use support::{FixtureDir, collection};

/// Runs the CLI with piped stdin kept open until the process exits.
fn run(root: &FixtureDir, flags: &[&str], args: &[&str]) -> (std::process::Output, Vec<Value>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .args(flags)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run CLI");
    let stdin = child.stdin.take().unwrap();
    let output = child.wait_with_output().unwrap();
    drop(stdin);
    let lines = String::from_utf8(output.stdout.clone())
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("{l:?}: {e}")))
        .collect();
    (output, lines)
}

fn saved_import(input: &FixtureDir, root: &FixtureDir) -> Vec<String> {
    vec![
        "import-moodle".into(),
        "--html".into(),
        input.0.join("course.html").to_str().unwrap().into(),
        "--destination".into(),
        root.0.join("subject").to_str().unwrap().into(),
    ]
}

#[test]
fn should_print_events_before_one_final_envelope_for_saved_import() {
    let (input, root) = (collection(), FixtureDir::new());
    std::fs::remove_file(
        input
            .0
            .join("Přednášky/Prezentace k přednáškám/03_2026_Zasobnik_fronta.pdf"),
    )
    .unwrap();
    let args = saved_import(&input, &root);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (output, lines) = run(&root, &["--json", "--events"], &args);
    assert!(output.status.success(), "{lines:?}");
    assert!(output.stderr.is_empty(), "{:?}", output.stderr);
    let (envelope, events) = lines.split_last().unwrap();
    assert_eq!(envelope["ok"], true);
    assert_eq!(envelope["command"], "import-moodle");
    assert_eq!(lines.iter().filter(|l| l.get("ok").is_some()).count(), 1);
    assert!(!events.is_empty());
    for event in events {
        assert_eq!(event["v"], 1);
        assert!(matches!(
            event["event"].as_str(),
            Some("phase" | "count" | "file")
        ));
        assert!(event.get("ok").is_none());
    }
    assert_eq!(events[0]["event"], "phase");
    assert_eq!(events[0]["phase"], "pages");
    let work_items = envelope["result"]["work_items"].as_u64();
    let published = events
        .iter()
        .find(|e| e["event"] == "count" && e["phase"] == "publish")
        .unwrap();
    assert_eq!(published["done"].as_u64(), work_items);
    assert_eq!(published["total"].as_u64(), work_items);
    let files: Vec<_> = events.iter().filter(|e| e["event"] == "file").collect();
    assert!(files.iter().any(|e| e["outcome"] == "downloaded"));
    assert!(files.iter().any(|e| e["outcome"] == "failed"));

    let (output, repeated) = run(&root, &["--json", "--events"], &args);
    assert!(output.status.success());
    let repeated: Vec<_> = repeated.iter().filter(|e| e["event"] == "file").collect();
    assert!(repeated.iter().any(|e| e["outcome"] == "unchanged"));
    assert!(!repeated.iter().any(|e| e["outcome"] == "downloaded"));
}

#[test]
fn should_keep_json_without_events_to_exactly_one_line() {
    let (input, root) = (collection(), FixtureDir::new());
    let args = saved_import(&input, &root);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (output, lines) = run(&root, &["--json"], &args);
    assert!(output.status.success());
    assert_eq!(lines.len(), 1);
}

#[test]
fn should_reject_events_without_json_as_usage() {
    let (input, root) = (collection(), FixtureDir::new());
    let args = saved_import(&input, &root);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (output, _) = run(&root, &["--events"], &args);
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains("--events requires --json")
    );
    assert!(!root.0.join("subject").exists());
}
