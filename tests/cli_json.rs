mod support;
use serde_json::Value;
use std::fs;
use std::process::Command;
use support::{FixtureDir, collection};

const SEM: &str = "2026-2027/winter";

/// Runs the CLI in JSON mode; asserts the envelope contract shared by every call.
fn json(root: &FixtureDir, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .arg("--json")
        .args(args)
        .output()
        .expect("run CLI");
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(output.stderr.is_empty(), "stderr: {:?}", output.stderr);
    assert_eq!(stdout.lines().count(), 1, "{stdout}");
    let value: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(value["v"], 1);
    assert_eq!(
        value["ok"].as_bool().unwrap(),
        output.status.success(),
        "{value}"
    );
    value
}

fn study(root: &FixtureDir, command: &str, extra: &[&str]) -> Value {
    let mut args = vec![command, "--semester", SEM, "--subject", "IZP"];
    args.extend_from_slice(extra);
    json(root, &args)
}

fn subject_with_subtasks(root: &FixtureDir) -> std::path::PathBuf {
    let created = json(
        root,
        &[
            "create-subject",
            "--semester",
            SEM,
            "--code",
            "IZP",
            "--title",
            "Intro",
        ],
    );
    assert_eq!(
        study(root, "add-section", &["--title", "Week"])["result"]["id"],
        "week"
    );
    let added = study(
        root,
        "add",
        &["--section", "week", "--kind", "task", "--title", "Study"],
    );
    assert_eq!(added["result"]["id"], "manual-1");
    assert_eq!(added["result"]["note"], Value::Null);
    for (title, rating) in [("Spec", "3"), ("Impl", "4")] {
        let sub = study(
            root,
            "add-subtask",
            &[
                "--section",
                "week",
                "--item",
                "Study",
                "--title",
                title,
                "--rating",
                rating,
            ],
        );
        assert_eq!(sub["result"]["address"], format!("Study/{title}"));
    }
    created["result"]["manifest"].as_str().unwrap().into()
}

#[test]
fn study_commands_return_item_tree_and_weighted_progress() {
    let root = FixtureDir::new();
    let manifest = subject_with_subtasks(&root);
    let done = study(
        &root,
        "done",
        &[
            "--section",
            "week",
            "--item",
            "manual-1/Spec",
            "--set",
            "true",
        ],
    );
    assert_eq!(done["result"]["done"], true);
    assert_eq!(done["result"]["progress"]["completed_weight"], 3);
    assert_eq!(done["result"]["progress"]["total_weight"], 7);
    assert_eq!(done["result"]["progress"]["percent"], 42);

    let listed = study(&root, "list-items", &[])["result"].clone();
    assert_eq!(listed["subject"]["code"], "IZP");
    assert_eq!(listed["subject"]["manifest"], manifest.to_str().unwrap());
    assert_eq!(listed["sections"][0]["id"], "week");
    assert_eq!(listed["sections"][0]["path"], Value::Null);
    let item = &listed["items"][0];
    assert_eq!(item["address"], "manual-1");
    assert_eq!(item["number"], "1");
    assert_eq!(item["status"], "FILELESS");
    assert_eq!(item["state"], "working");
    assert_eq!(item["progress"]["rated_items"], 2);
    let spec = &item["subtasks"][0];
    assert_eq!(spec["address"], "manual-1/Spec");
    assert_eq!(spec["number"], "1.1");
    assert_eq!(spec["section"], "week");
    assert_eq!(
        (spec["rating"].clone(), spec["done"].clone()),
        (3.into(), true.into())
    );
    assert_eq!(item["subtasks"][1]["state"], "not done");

    let rated = study(
        &root,
        "rate",
        &["--section", "week", "--item", "1.2", "--rating", "5"],
    );
    assert_eq!(rated["result"]["progress"]["total_weight"], 8);
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let subtasks = doc["items"][0]["subtasks"].as_array_of_tables().unwrap();
    assert_eq!(subtasks.get(0).unwrap()["done"].as_bool(), Some(true));
    assert_eq!(subtasks.get(1).unwrap()["rating"].as_integer(), Some(5));

    let subjects = json(&root, &["list-subjects", "--semester", SEM])["result"].clone();
    assert_eq!(subjects["subjects"][0]["moodle_source_id"], Value::Null);
    assert_eq!(subjects["subjects"][0]["progress"]["total_weight"], 8);
    assert_eq!(
        json(&root, &["list-semesters"])["result"]["semesters"][0],
        SEM
    );
}

#[test]
fn done_set_is_idempotent_and_cannot_reopen_parent_completed_by_children() {
    let root = FixtureDir::new();
    let manifest = subject_with_subtasks(&root);
    let set = ["--section", "week", "--item", "Study/Spec", "--set", "true"];
    assert_eq!(study(&root, "done", &set)["result"]["done"], true);
    let before = fs::read(&manifest).unwrap();
    assert_eq!(study(&root, "done", &set)["result"]["done"], true);
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let working = study(
        &root,
        "done",
        &["--section", "week", "--item", "Study", "--set", "false"],
    );
    assert_eq!(working["result"]["done"], false);
    assert_eq!(fs::read(&manifest).unwrap(), before);

    study(
        &root,
        "done",
        &["--section", "week", "--item", "Study/Impl", "--set", "true"],
    );
    let before = fs::read(&manifest).unwrap();
    let reopen = study(
        &root,
        "done",
        &["--section", "week", "--item", "Study", "--set", "false"],
    );
    assert_eq!(reopen["error"]["code"], "failed");
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let invalid = study(&root, "done", &["--item", "Study", "--set", "yes"]);
    assert_eq!(invalid["error"]["code"], "usage");
}

#[test]
fn errors_and_interactive_commands_are_reported_as_json() {
    let root = FixtureDir::new();
    assert_eq!(
        json(&root, &["list-semesters"])["result"]["semesters"],
        Value::Array(vec![])
    );
    assert_eq!(
        json(&root, &["list-subjects", "--semester", SEM])["result"]["subjects"],
        Value::Array(vec![])
    );
    json(
        &root,
        &[
            "create-subject",
            "--semester",
            SEM,
            "--code",
            "IZP",
            "--title",
            "Intro",
        ],
    );
    for (args, code) in [
        (
            &["rate", "--semester", SEM, "--subject", "IFJ"][..],
            "failed",
        ),
        (
            &["rate", "--semester", SEM, "--subject", "IZP"][..],
            "usage",
        ),
        (
            &[
                "rate",
                "--semester",
                SEM,
                "--subject",
                "IZP",
                "--item",
                "x",
                "--rating",
                "11",
            ][..],
            "usage",
        ),
        (
            &[
                "rate",
                "--semester",
                SEM,
                "--subject",
                "IZP",
                "--item",
                "x",
                "--rating",
                "2",
            ][..],
            "failed",
        ),
        (
            &["list-items", "--semester", SEM, "--bogus", "1"][..],
            "usage",
        ),
        (&["frobnicate"][..], "usage"),
        (&[][..], "usage"),
        (&["help"][..], "usage"),
        (&["import-moodle", "--live", "select"][..], "usage"),
    ] {
        let value = json(&root, args);
        assert_eq!(value["ok"], false, "{args:?}");
        assert_eq!(value["error"]["code"], code, "{args:?}: {value}");
        assert!(!value["error"]["message"].as_str().unwrap().is_empty());
    }
}

#[test]
fn saved_import_exposes_sections_sources_and_unavailable_attachments() {
    let input = collection();
    fs::remove_file(
        input
            .0
            .join("Přednášky/Prezentace k přednáškám/02_2026_ADT_seznamy.pdf"),
    )
    .unwrap();
    let root = FixtureDir::new();
    let destination = root.0.join("2026-2027/winter/IAL-Algoritmy");
    let imported = json(
        &root,
        &[
            "import-moodle",
            "--html",
            input.0.join("course.html").to_str().unwrap(),
            "--destination",
            destination.to_str().unwrap(),
        ],
    );
    assert_eq!(imported["result"]["mode"], "offline");
    assert_eq!(imported["result"]["root_note"], "IAL.md");
    assert!(
        imported["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["code"] == "unavailable-file"),
        "{imported}"
    );

    let listed = json(
        &root,
        &["list-items", "--semester", SEM, "--subject", "IAL"],
    )["result"]
        .clone();
    for section in listed["sections"].as_array().unwrap() {
        assert!(
            section["path"].is_string() && section["source_url"].is_string(),
            "{section}"
        );
    }
    let items = listed["items"].as_array().unwrap();
    assert!(
        items.iter().all(|i| i["source_url"].is_string()),
        "{listed}"
    );
    let attachments: Vec<&Value> = items
        .iter()
        .flat_map(|i| i["attachments"].as_array().unwrap())
        .collect();
    let published = attachments
        .iter()
        .find(|a| {
            a["path"]
                .as_str()
                .is_some_and(|p| p.ends_with("01_2026_Uvod_a_slozitost.pdf"))
        })
        .expect("published attachment");
    assert!(
        destination
            .join(published["path"].as_str().unwrap())
            .is_file()
    );
    let missing = attachments
        .iter()
        .find(|a| a["status"] == "unavailable")
        .expect("unavailable attachment");
    assert_eq!(missing["path"], Value::Null);
    assert!(!missing["diagnostic"].as_str().unwrap().is_empty());
}
