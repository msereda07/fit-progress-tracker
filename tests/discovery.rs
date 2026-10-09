use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

struct Root(PathBuf);

impl Root {
    fn new(name: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("fpt-discovery-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("2026-2027/winter")).unwrap();
        Self(path)
    }

    fn term(&self) -> PathBuf {
        self.0.join("2026-2027/winter")
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
            .arg("--root")
            .arg(&self.0)
            .args(args)
            .arg("--semester")
            .arg("2026-2027/winter")
            .output()
            .expect("run CLI")
    }
}

impl Drop for Root {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn manifest(dir: &Path, file: &str, code: &str) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join(file),
        format!("code = '{code}'\ntitle = 'T'\n[[items]]\nid = 'one'\ndone = false\n"),
    )
    .unwrap();
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn adopted_folder_is_listed_and_usable() {
    let root = Root::new("adopted");
    manifest(&root.term().join("Algoritmy"), "IAL.toml", "IAL");
    fs::write(
        root.term().join("Algoritmy/.fit-state.toml"),
        "not valid = [\n",
    )
    .unwrap();
    let list = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .args(["--json", "list-subjects", "--semester", "2026-2027/winter"])
        .output()
        .unwrap();
    assert!(list.status.success(), "{}", stderr(&list));
    assert!(String::from_utf8_lossy(&list.stdout).contains("IAL"));
    for command in [
        &["rate", "--subject", "IAL", "--item", "one", "--rating", "3"][..],
        &["done", "--subject", "IAL", "--item", "one"][..],
    ] {
        let output = root.run(command);
        assert!(output.status.success(), "{}", stderr(&output));
    }
    let text = fs::read_to_string(root.term().join("Algoritmy/IAL.toml")).unwrap();
    assert!(
        text.contains("rating = 3") && text.contains("done = true"),
        "{text}"
    );
    let created = root.run(&["create-subject", "--code", "IAL", "--title", "Again"]);
    assert!(!created.status.success());
    assert!(stderr(&created).contains("subject code already exists"));
}

#[test]
fn folder_prefix_disagreeing_with_manifest_is_an_error() {
    let root = Root::new("prefix");
    manifest(&root.term().join("IZP-Intro"), "IFJ.toml", "IFJ");
    let list = root.run(&["list-subjects"]);
    assert!(!list.status.success());
    assert!(stderr(&list).contains("must match"), "{}", stderr(&list));
}

#[test]
fn two_subject_manifests_in_one_folder_are_an_error() {
    let root = Root::new("two");
    manifest(&root.term().join("Mixed"), "IAL.toml", "IAL");
    manifest(&root.term().join("Mixed"), "IZP.toml", "IZP");
    let list = root.run(&["list-subjects"]);
    assert!(!list.status.success());
    let err = stderr(&list);
    assert!(
        err.contains("IAL.toml") && err.contains("IZP.toml"),
        "{err}"
    );
}

#[test]
fn duplicate_code_across_folders_is_still_rejected() {
    let root = Root::new("dup");
    manifest(&root.term().join("Algoritmy"), "IAL.toml", "IAL");
    manifest(&root.term().join("IAL-Other"), "IAL.toml", "IAL");
    let done = root.run(&["done", "--subject", "IAL", "--item", "one"]);
    assert!(!done.status.success());
    assert!(
        stderr(&done).contains("duplicate subject code"),
        "{}",
        stderr(&done)
    );
}
