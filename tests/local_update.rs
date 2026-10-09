mod support;
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::Command;
use support::{FixtureDir, collection};

const SEM: &str = "2026-2027/winter";

fn json(root: &FixtureDir, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .arg("--json")
        .args(args)
        .output()
        .expect("run CLI");
    let value: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(output.status.success(), "{value}");
    value
}

fn import(root: &FixtureDir, input: &FixtureDir, destination: &Path) {
    json(
        root,
        &[
            "import-moodle",
            "--html",
            input.0.join("course.html").to_str().unwrap(),
            "--destination",
            destination.to_str().unwrap(),
        ],
    );
}

/// Reads the value from both JSON surfaces and asserts they agree.
fn last_update(root: &FixtureDir) -> Value {
    let listed = json(root, &["list-subjects", "--semester", SEM])["result"]["subjects"][0]
        ["last_local_update"]
        .clone();
    let items = json(root, &["list-items", "--semester", SEM, "--subject", "IAL"])["result"]
        ["subject"]["last_local_update"]
        .clone();
    assert_eq!(listed, items);
    listed
}

fn is_utc_stamp(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 20
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 => *c == b'-',
            10 => *c == b'T',
            13 | 16 => *c == b':',
            19 => *c == b'Z',
            _ => c.is_ascii_digit(),
        })
}

#[test]
fn import_records_last_local_update_only_when_material_changes() {
    let input = collection();
    let root = FixtureDir::new();
    let destination = root.0.join("2026-2027/winter/IAL-Algoritmy");
    let manifest = destination.join("IAL.toml");

    import(&root, &input, &destination);
    let first = last_update(&root);
    let first = first.as_str().expect("set by first import").to_owned();
    assert!(is_utc_stamp(&first), "{first}");
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    assert_eq!(doc["sync"]["last_local_update"].as_str(), Some(&*first));

    // Study commands never move the timestamp.
    let item = json(
        &root,
        &["list-items", "--semester", SEM, "--subject", "IAL"],
    )["result"]["items"][0]
        .clone();
    json(
        &root,
        &[
            "rate",
            "--semester",
            SEM,
            "--subject",
            "IAL",
            "--section",
            item["section"].as_str().unwrap(),
            "--item",
            item["number"].as_str().unwrap(),
            "--rating",
            "4",
        ],
    );
    assert_eq!(last_update(&root), first.as_str());

    // An unchanged re-import publishes nothing new and leaves the manifest bytes alone.
    let before = fs::read(&manifest).unwrap();
    import(&root, &input, &destination);
    assert_eq!(fs::read(&manifest).unwrap(), before);
    assert_eq!(last_update(&root), first.as_str());

    // Backdate the stamp so a rewrite is observable within the same second.
    let backdated = String::from_utf8(before)
        .unwrap()
        .replace(&first, "2000-01-01T00:00:00Z");
    fs::write(&manifest, backdated).unwrap();
    input.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
        include_str!("fixtures/moodle/ial-assignment.html").replace("nezasahujte", "neměňte"),
    );
    import(&root, &input, &destination);
    let updated = last_update(&root);
    let updated = updated.as_str().expect("set by changed import");
    assert!(is_utc_stamp(updated), "{updated}");
    assert!(updated >= first.as_str(), "{updated} < {first}");
}
