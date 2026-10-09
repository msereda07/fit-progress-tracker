mod support;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use support::{FixtureDir, collection, snapshot};

const SEM: &str = "2026-2027/winter";
const NOTE: &str = "Domácí úlohy/Zadání_1_domácí_úlohy/index.md";
const ITEM: &str = "moodle-cm-712826";

fn json(root: &FixtureDir, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .arg("--json")
        .args(args)
        .output()
        .expect("run CLI");
    assert!(output.stderr.is_empty(), "stderr: {:?}", output.stderr);
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(value["ok"], true, "{value}");
    value
}

fn import(root: &FixtureDir, input: &FixtureDir) -> PathBuf {
    reimport(root, input);
    root.0.join("2026-2027/winter/IAL-Algoritmy")
}

/// Runs a saved import and returns the reported root note.
fn reimport(root: &FixtureDir, input: &FixtureDir) -> Value {
    let destination = root.0.join("2026-2027/winter/IAL-Algoritmy");
    json(
        root,
        &[
            "import-moodle",
            "--html",
            input.0.join("course.html").to_str().unwrap(),
            "--destination",
            destination.to_str().unwrap(),
        ],
    )["result"]["root_note"]
        .clone()
}

fn study(root: &FixtureDir, command: &str, extra: &[&str]) -> Value {
    let mut args = vec![command, "--semester", SEM, "--subject", "IAL"];
    args.extend_from_slice(extra);
    json(root, &args)
}

fn project(root: &FixtureDir) -> Value {
    study(root, "project-notes", &[])
}

/// Imported subject with the assignment note rated 4 and projected once.
fn projected() -> (FixtureDir, FixtureDir, PathBuf, String) {
    let input = collection();
    let root = FixtureDir::new();
    let subject = import(&root, &input);
    let body = fs::read_to_string(subject.join(NOTE)).unwrap();
    study(&root, "rate", &["--item", ITEM, "--rating", "4"]);
    let result = project(&root)["result"].clone();
    assert_eq!(result["written"], serde_json::json!(["IAL.md", NOTE]));
    (input, root, subject, body)
}

fn manifest(subject: &PathBuf) -> String {
    fs::read_to_string(subject.join("IAL.toml")).unwrap()
}

#[test]
fn should_project_study_state_into_frontmatter_and_keep_body() {
    let (_input, root, subject, body) = projected();
    assert_eq!(
        fs::read_to_string(subject.join(NOTE)).unwrap(),
        format!(
            "---\nfpt_id: {ITEM}\nfpt_subject: IAL\nfpt_kind: item\nfpt_rating: 4\n\
             fpt_rated: true\nfpt_done: false\nfpt_state: not done\n---\n{body}"
        )
    );
    let course = fs::read_to_string(subject.join("IAL.md")).unwrap();
    assert!(
        course.starts_with("---\nfpt_subject: IAL\nfpt_kind: course\nfpt_progress: 0\n---\n# "),
        "{course}"
    );

    study(&root, "done", &["--item", ITEM, "--set", "true"]);
    let result = project(&root)["result"].clone();
    assert_eq!(result["written"], serde_json::json!(["IAL.md", NOTE]));
    let note = fs::read_to_string(subject.join(NOTE)).unwrap();
    assert!(
        note.contains("\nfpt_done: true\nfpt_state: done\n---\n"),
        "{note}"
    );
    assert!(note.ends_with(&body));
    let course = fs::read_to_string(subject.join("IAL.md")).unwrap();
    assert!(course.contains("\nfpt_progress: 100\n"), "{course}");
}

#[test]
fn should_write_nothing_on_second_projection() {
    let (_input, root, subject, _) = projected();
    let before = snapshot(&subject);
    let result = project(&root)["result"].clone();
    assert_eq!(result["written"], serde_json::json!([]));
    assert_eq!(result["unchanged"], 2);
    assert_eq!(result["skipped"], serde_json::json!([]));
    assert_eq!(snapshot(&subject), before);
}

#[test]
fn should_keep_user_frontmatter_and_body_edits_when_reprojecting() {
    let (_input, root, subject, _) = projected();
    let path = subject.join(NOTE);
    let edited = fs::read_to_string(&path)
        .unwrap()
        .replacen("---\n", "---\ntags:\n  - exam\n", 1)
        .replace("fpt_state: not done", "fpt_state: bogus")
        + "\nMy own notes.\n";
    fs::write(&path, &edited).unwrap();
    let result = project(&root)["result"].clone();
    assert_eq!(result["written"], serde_json::json!([NOTE]));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        edited.replace("fpt_state: bogus", "fpt_state: not done")
    );
}

#[test]
fn should_not_treat_projection_as_local_edit_on_reimport() {
    let (input, root, subject, _) = projected();
    let projected_note = fs::read(subject.join(NOTE)).unwrap();
    let before = manifest(&subject);
    assert_eq!(reimport(&root, &input), "IAL.md");
    assert_eq!(manifest(&subject), before);
    assert_eq!(fs::read(subject.join(NOTE)).unwrap(), projected_note);

    // Upstream change: a projection-only local copy yields an update, not a conflict.
    let activity = input
        .0
        .join("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html");
    let html = fs::read_to_string(&activity).unwrap();
    fs::write(
        &activity,
        html.replace("nezasahujte!", "vůbec nezasahujte!"),
    )
    .unwrap();
    reimport(&root, &input);
    let after = manifest(&subject);
    assert!(
        after.contains("reason = \"upstream-content-changed\""),
        "{after}"
    );
    assert!(!after.contains("kind = \"conflict\""), "{after}");
    assert_eq!(fs::read(subject.join(NOTE)).unwrap(), projected_note);
}

#[test]
fn should_still_report_conflict_for_body_edit_after_projection() {
    let (input, root, subject, _) = projected();
    let path = subject.join(NOTE);
    let mut note = fs::read_to_string(&path).unwrap();
    note.push_str("\nMy own notes.\n");
    fs::write(&path, note).unwrap();
    let activity = input
        .0
        .join("Domácí úlohy/Zadání_1_domácí_úlohy/activity.html");
    let html = fs::read_to_string(&activity).unwrap();
    fs::write(
        &activity,
        html.replace("nezasahujte!", "vůbec nezasahujte!"),
    )
    .unwrap();
    import(&root, &input);
    let after = manifest(&subject);
    assert!(after.contains("kind = \"conflict\""), "{after}");
}

#[test]
fn should_skip_malformed_frontmatter_with_warning() {
    let input = collection();
    let root = FixtureDir::new();
    let subject = import(&root, &input);
    let path = subject.join(NOTE);
    let malformed = format!("---\ntitle: open\n{}", fs::read_to_string(&path).unwrap());
    fs::write(&path, &malformed).unwrap();
    let projected = project(&root);
    let skipped = projected["result"]["skipped"].as_array().unwrap();
    assert_eq!(skipped.len(), 1, "{projected}");
    assert_eq!(skipped[0]["path"], NOTE);
    assert!(
        skipped[0]["reason"]
            .as_str()
            .unwrap()
            .starts_with("malformed-frontmatter"),
        "{projected}"
    );
    assert_eq!(
        projected["result"]["written"],
        serde_json::json!(["IAL.md"])
    );
    assert!(
        projected["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["code"] == "projection-skipped" && w["source_id"] == NOTE),
        "{projected}"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), malformed);
}
