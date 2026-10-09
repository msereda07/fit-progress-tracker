use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const SEMESTER: &str = "2026-2027/winter";

struct Root(PathBuf);

impl Root {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("fpt-adopt-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join(SEMESTER)).unwrap();
        Self(path)
    }

    fn term(&self) -> PathBuf {
        self.0.join(SEMESTER)
    }

    fn write(&self, path: &str, bytes: &str) {
        let full = self.0.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, bytes).unwrap();
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"));
        command.arg("--root").arg(&self.0).arg("--json").args(args);
        command
    }

    /// Runs one command and returns its envelope (the only stdout line).
    fn json(&self, args: &[&str]) -> Value {
        let output = self.command(args).output().expect("run CLI");
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert_eq!(stdout.lines().count(), 1, "{stdout}");
        assert!(output.stderr.is_empty(), "stderr: {:?}", output.stderr);
        serde_json::from_str(&stdout).unwrap()
    }

    fn ok(&self, args: &[&str]) -> Value {
        let envelope = self.json(args);
        assert_eq!(envelope["ok"], true, "{envelope}");
        envelope["result"].clone()
    }

    fn adopt(&self, folder: &str, extra: &[&str]) -> Value {
        let mut args = vec!["adopt", "--semester", SEMESTER, "--folder", folder];
        args.extend_from_slice(extra);
        self.json(&args)
    }

    fn list_items(&self, code: &str) -> Value {
        self.ok(&["list-items", "--semester", SEMESTER, "--subject", code])
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn visit(base: &Path, dir: &Path, found: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let relative = path.strip_prefix(base).unwrap().display().to_string();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.file_type().is_symlink() {
                found.insert(relative, b"<symlink>".to_vec());
            } else if meta.is_dir() {
                found.insert(relative, b"<dir>".to_vec());
                visit(base, &path, found);
            } else {
                found.insert(relative, fs::read(&path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    visit(dir, dir, &mut found);
    found
}

fn paths(items: &Value) -> Vec<&str> {
    items
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["path"].as_str().unwrap())
        .collect()
}

fn populate(root: &Root, folder: &str) {
    let base = format!("{SEMESTER}/{folder}");
    root.write(&format!("{base}/readme.txt"), "root file");
    root.write(&format!("{base}/intro.md"), "# Intro\n");
    root.write(&format!("{base}/intro.pdf"), "%PDF intro");
    root.write(&format!("{base}/lectures/10 Graphs.pdf"), "%PDF 10");
    root.write(&format!("{base}/lectures/2 Lists.pdf"), "%PDF 2");
    root.write(&format!("{base}/labs/a/task.md"), "a");
    root.write(&format!("{base}/labs/b/task.md"), "b");
    root.write(&format!("{base}/.obsidian/app.json"), "{}");
    root.write(&format!("{base}/.fit-state.toml"), "x = 1\n");
    root.write(&format!("{base}/lectures/.hidden.pdf"), "hidden");
    #[cfg(unix)]
    std::os::unix::fs::symlink("/etc/hostname", root.0.join(&base).join("link.txt")).unwrap();
}

#[test]
fn folder_without_manifest_needs_code_then_applies() {
    let root = Root::new("create");
    populate(&root, "Algoritmy");
    let rel = format!("{SEMESTER}/Algoritmy");
    let before = snapshot(&root.0);

    let plan = root.adopt(&rel, &[]);
    assert_eq!(plan["ok"], true, "{plan}");
    let plan = &plan["result"];
    assert_eq!(plan["mode"], "plan");
    assert_eq!(plan["placement"], "ok");
    assert_eq!(plan["needs"], serde_json::json!(["code", "title"]));
    assert!(plan["manifest"].is_null() && plan["base_sha256"].is_null());
    assert!(plan.get("added").is_none());
    assert_eq!(
        plan["existing"],
        serde_json::json!({"items": 0, "rated": 0, "done": 0})
    );
    let sections: Vec<_> = plan["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["title"].as_str().unwrap(), s["new"].as_bool().unwrap()))
        .collect();
    assert_eq!(
        sections,
        [("labs", true), ("lectures", true), ("General", true)]
    );
    // Natural order, companion folded into the note, collision titled by path.
    assert_eq!(
        paths(&plan["items"]),
        [
            "labs/a/task.md",
            "labs/b/task.md",
            "lectures/2 Lists.pdf",
            "lectures/10 Graphs.pdf",
            "intro.md",
            "readme.txt"
        ]
    );
    let items = plan["items"].as_array().unwrap();
    assert_eq!(items[0]["title"], "task");
    assert_eq!(items[1]["title"], "labs/b/task.md");
    assert_eq!(items[0]["kind"], "note");
    assert_eq!(items[2]["kind"], "file");
    assert_eq!(items[4]["companions"], serde_json::json!(["intro.pdf"]));
    let skipped: Vec<_> = plan["skipped"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["path"].as_str().unwrap())
        .collect();
    assert!(skipped.contains(&".obsidian") && skipped.contains(&".fit-state.toml"));
    assert!(skipped.contains(&"lectures/.hidden.pdf"));
    #[cfg(unix)]
    assert!(skipped.contains(&"link.txt"));
    assert_eq!(snapshot(&root.0), before, "plan must not write");

    // Apply refuses until code and title are known.
    let refused = root.adopt(&rel, &["--apply", "--base-sha256", "none"]);
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "usage");
    assert_eq!(snapshot(&root.0), before);

    let applied = root.adopt(
        &rel,
        &[
            "--apply",
            "--base-sha256",
            "none",
            "--code",
            "IAL",
            "--title",
            "Algoritmy",
        ],
    );
    assert_eq!(applied["ok"], true, "{applied}");
    let applied = &applied["result"];
    assert_eq!(applied["mode"], "apply");
    assert_eq!(
        applied["added"],
        serde_json::json!({"sections": 3, "items": 6})
    );
    assert!(
        applied["manifest"]
            .as_str()
            .unwrap()
            .ends_with("Algoritmy/IAL.toml")
    );
    assert_eq!(applied["base_sha256"].as_str().unwrap().len(), 64);

    // Only the manifest appeared; every user file is byte-identical.
    let mut after = snapshot(&root.0);
    assert!(after.remove(&format!("{rel}/IAL.toml")).is_some());
    assert_eq!(after, before);

    let listed = root.list_items("IAL");
    assert_eq!(listed["subject"]["title"], "Algoritmy");
    let section_titles: Vec<_> = listed["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].as_str().unwrap())
        .collect();
    assert_eq!(section_titles, ["labs", "lectures", "General"]);
    let intro = listed["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["path"] == "intro.md")
        .unwrap();
    assert_eq!(intro["section"], "general");
    assert_eq!(intro["companions"], serde_json::json!(["intro.pdf"]));
    assert_eq!(intro["status"], "TRACKED");
    let untracked = listed["untracked"].as_array().unwrap();
    assert!(!untracked.iter().any(|p| p == "intro.pdf"), "{untracked:?}");

    // Re-running adopt on the adopted folder plans nothing.
    let again = root.ok(&["adopt", "--semester", SEMESTER, "--folder", &rel]);
    assert_eq!(again["needs"], serde_json::json!([]));
    assert_eq!(again["items"], serde_json::json!([]));
    assert_eq!(again["existing"]["items"], 6);
}

#[test]
fn inferred_code_needs_nothing() {
    let root = Root::new("infer");
    root.write(&format!("{SEMESTER}/IZP-Programovani-v-C/a.md"), "a");
    let rel = format!("{SEMESTER}/IZP-Programovani-v-C");
    let plan = root.ok(&["adopt", "--semester", SEMESTER, "--folder", &rel]);
    assert_eq!(plan["needs"], serde_json::json!([]));
    assert_eq!(plan["code"], "IZP");
    assert_eq!(plan["title"], "Programovani v C");
    root.ok(&[
        "adopt",
        "--semester",
        SEMESTER,
        "--folder",
        &rel,
        "--apply",
        "--base-sha256",
        "none",
    ]);
    assert_eq!(root.list_items("IZP")["items"].as_array().unwrap().len(), 1);
}

#[test]
fn existing_manifest_is_append_only_and_second_apply_is_noop() {
    let root = Root::new("append");
    for args in [
        &["create-subject", "--code", "IAL", "--title", "Algoritmy"][..],
        &["add-section", "--subject", "IAL", "--title", "Week"][..],
        &[
            "add",
            "--subject",
            "IAL",
            "--section",
            "week",
            "--kind",
            "task",
            "--title",
            "Own",
        ][..],
        &[
            "rate",
            "--subject",
            "IAL",
            "--item",
            "manual-1",
            "--rating",
            "7",
        ][..],
        &[
            "done",
            "--subject",
            "IAL",
            "--item",
            "manual-1",
            "--set",
            "true",
        ][..],
    ] {
        let mut full = args.to_vec();
        full.extend(["--semester", SEMESTER]);
        root.ok(&full);
    }
    let rel = format!("{SEMESTER}/IAL-Algoritmy");
    root.write(&format!("{rel}/Week/slides.pdf"), "%PDF");
    root.write(&format!("{rel}/notes.md"), "mine\n");

    let plan = root.ok(&["adopt", "--semester", SEMESTER, "--folder", &rel]);
    assert_eq!(plan["needs"], serde_json::json!([]));
    assert_eq!(
        plan["existing"],
        serde_json::json!({"items": 1, "rated": 1, "done": 1})
    );
    assert_eq!(
        plan["sections"],
        serde_json::json!([{"title": "Week", "new": false}, {"title": "General", "new": true}])
    );
    let hash = plan["base_sha256"].as_str().unwrap().to_owned();
    let manifest = fs::read(PathBuf::from(plan["manifest"].as_str().unwrap())).unwrap();
    assert_eq!(hash.len(), 64);

    let apply = |hash: &str| root.adopt(&rel, &["--apply", "--base-sha256", hash]);
    let applied = apply(&hash);
    assert_eq!(applied["ok"], true, "{applied}");
    assert_eq!(
        applied["result"]["added"],
        serde_json::json!({"sections": 1, "items": 2})
    );
    let after = fs::read(PathBuf::from(
        applied["result"]["manifest"].as_str().unwrap(),
    ))
    .unwrap();
    assert_ne!(after, manifest);

    let listed = root.list_items("IAL");
    let own = &listed["items"][0];
    assert_eq!(
        (
            own["id"].as_str(),
            own["rating"].as_i64(),
            own["done"].as_bool()
        ),
        (Some("manual-1"), Some(7), Some(true))
    );
    assert_eq!(listed["items"].as_array().unwrap().len(), 3);

    // Second apply with the new hash: nothing to add, file untouched.
    let second = apply(applied["result"]["base_sha256"].as_str().unwrap());
    assert_eq!(second["ok"], true, "{second}");
    assert_eq!(
        second["result"]["added"],
        serde_json::json!({"sections": 0, "items": 0})
    );
    assert_eq!(second["result"]["items"], serde_json::json!([]));
    let manifest_path = PathBuf::from(second["result"]["manifest"].as_str().unwrap());
    assert_eq!(fs::read(&manifest_path).unwrap(), after);
    assert_eq!(
        second["result"]["base_sha256"],
        applied["result"]["base_sha256"]
    );
}

#[test]
fn stale_or_malformed_base_hash_is_rejected() {
    let root = Root::new("conflict");
    let rel = format!("{SEMESTER}/IAL-Algoritmy");
    root.ok(&[
        "create-subject",
        "--semester",
        SEMESTER,
        "--code",
        "IAL",
        "--title",
        "Algoritmy",
    ]);
    let plan = root.ok(&["adopt", "--semester", SEMESTER, "--folder", &rel]);
    let hash = plan["base_sha256"].as_str().unwrap().to_owned();
    let manifest = PathBuf::from(plan["manifest"].as_str().unwrap());

    let mut edited = fs::read(&manifest).unwrap();
    edited.extend_from_slice(b"# edited meanwhile\n");
    fs::write(&manifest, &edited).unwrap();

    let stale = root.adopt(&rel, &["--apply", "--base-sha256", &hash]);
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["error"]["code"], "conflict", "{stale}");
    assert!(
        stale["error"]["message"]
            .as_str()
            .unwrap()
            .contains("changed since read; retry")
    );
    assert_eq!(fs::read(&manifest).unwrap(), edited);

    let malformed = root.adopt(&rel, &["--apply", "--base-sha256", "abc"]);
    assert_eq!(malformed["error"]["code"], "usage", "{malformed}");
    let missing = root.adopt(&rel, &["--apply"]);
    assert_eq!(missing["error"]["code"], "usage", "{missing}");
    let plan_with_hash = root.adopt(&rel, &["--base-sha256", &hash]);
    assert_eq!(plan_with_hash["error"]["code"], "usage", "{plan_with_hash}");

    // A manifest that appeared after planning an empty folder is also a conflict.
    let none = root.adopt(&rel, &["--apply", "--base-sha256", "none"]);
    assert_eq!(none["error"]["code"], "conflict", "{none}");
}

#[test]
fn folder_outside_semester_reports_suggested_path() {
    let root = Root::new("outside");
    root.write("Loose/IAL-notes/a.md", "a");
    let plan = root.ok(&[
        "adopt",
        "--semester",
        SEMESTER,
        "--folder",
        "Loose/IAL-notes",
    ]);
    assert_eq!(plan["placement"], "outside-semester");
    let suggested = plan["suggested_path"].as_str().unwrap();
    assert!(
        suggested.ends_with("2026-2027/winter/IAL-notes"),
        "{suggested}"
    );
    assert!(!root.term().join("IAL-notes").exists());

    for bad in ["../x", "/tmp", "missing-dir"] {
        let failed = root.adopt(bad, &[]);
        assert_eq!(failed["ok"], false, "{bad}");
    }
}

#[test]
fn events_stream_scan_index_commit_before_the_envelope() {
    let root = Root::new("events");
    let rel = format!("{SEMESTER}/IAL-Algoritmy");
    root.write(&format!("{rel}/a.md"), "a");
    let mut child = root
        .command(&[
            "--events",
            "adopt",
            "--semester",
            SEMESTER,
            "--folder",
            &rel,
            "--apply",
            "--base-sha256",
            "none",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // Keep stdin open until the envelope arrives: EOF means cancel.
    let stdin = child.stdin.take().unwrap();
    let mut lines = Vec::new();
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let line = line.unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        let last = value.get("ok").is_some();
        lines.push(value);
        if last {
            break;
        }
    }
    drop(stdin);
    assert!(child.wait().unwrap().success());
    let events: Vec<_> = lines[..lines.len() - 1]
        .iter()
        .map(|e| (e["event"].as_str().unwrap(), e["phase"].as_str().unwrap()))
        .collect();
    let first = |wanted: (&str, &str)| events.iter().position(|e| *e == wanted).unwrap();
    assert!(first(("phase", "scan")) < first(("phase", "index")));
    assert!(first(("phase", "index")) < first(("phase", "commit")));
    assert!(first(("phase", "commit")) < first(("count", "commit")));
    let envelope = lines.last().unwrap();
    assert_eq!(envelope["ok"], true, "{envelope}");
    assert_eq!(envelope["command"], "adopt");
    assert!(lines.iter().all(|l| l["v"] == 1));
}
