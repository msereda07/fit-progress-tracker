use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::Command;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Workspace(PathBuf);

impl Workspace {
    fn new() -> Self {
        loop {
            let path = std::env::temp_dir().join(format!(
                "fit-progress-tracker-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("cannot create test workspace: {error}"),
            }
        }
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove test workspace");
    }
}

fn cli(root: &Workspace, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .args(args)
        .output()
        .expect("run CLI")
}

fn shell(root: &Workspace, input: &str) -> std::process::Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn shell_semester_switch_and_listing_survive_restart_without_subject_preference() {
    let root = Workspace::new();
    let winter = manual_subject(&root);
    let summer = cli(
        &root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/summer",
            "--code",
            "IFJ",
            "--title",
            "Languages",
        ],
    );
    assert!(summer.status.success());
    assert!(!root.0.join(".fpt.toml").exists());
    assert!(
        cli(&root, &["list-subjects", "--semester", "2026-2027/winter"])
            .status
            .success()
    );
    assert!(manual_command(&root, "list-items", &[]).status.success());
    assert!(!root.0.join(".fpt.toml").exists());
    let first = shell(
        &root,
        "2026-2027/winter\nlist-subjects\nsemester 2026-2027/summer\nlist-subjects\nexit\n",
    );
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let out = String::from_utf8_lossy(&first.stdout);
    assert!(
        out.contains("IZP Intro") && out.contains("IFJ Languages"),
        "{out}"
    );
    assert!(out.find("IZP Intro") < out.find("IFJ Languages"), "{out}");
    let preference = root.0.join(".fpt.toml");
    let pref = fs::read_to_string(&preference).unwrap();
    let doc = pref.parse::<toml_edit::DocumentMut>().unwrap();
    assert_eq!(
        doc.len(),
        1,
        "preference must contain only last_semester: {pref}"
    );
    assert_eq!(doc["last_semester"].as_str(), Some("2026-2027/summer"));
    assert!(
        !fs::read_to_string(winter.join("IZP.toml"))
            .unwrap()
            .contains("last_semester")
    );
    let second = shell(&root, "\nlist-subjects\nexit\n");
    assert!(second.status.success());
    let out = String::from_utf8_lossy(&second.stdout);
    assert!(
        out.contains("2026-2027/summer")
            && out.contains("IFJ Languages")
            && !out.contains("IZP Intro"),
        "{out}"
    );
    let fallback = cli(&root, &["list-subjects"]);
    assert!(String::from_utf8_lossy(&fallback.stdout).contains("IFJ Languages"));
    let explicit = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(String::from_utf8_lossy(&explicit.stdout).contains("IZP Intro"));
}

#[test]
fn shell_semester_rejects_malformed_preference_and_invalid_selection() {
    let root = Workspace::new();
    let empty = shell(&root, "bad\n2026-2027/winter\nexit\n");
    assert!(
        empty.status.success(),
        "{}",
        String::from_utf8_lossy(&empty.stderr)
    );
    let pref = root.0.join(".fpt.toml");
    let original = fs::read(&pref).unwrap();
    let bad = "last_semester = '2026-2028/winter'\n";
    fs::write(&pref, bad).unwrap();
    let result = shell(&root, "exit\n");
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(
        !result.status.success() && error.contains(".fpt.toml") && error.contains("last_semester"),
        "{error}"
    );
    assert_eq!(fs::read(&pref).unwrap(), bad.as_bytes());
    fs::write(&pref, "last_semester = [\n").unwrap();
    let result = shell(&root, "exit\n");
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(
        !result.status.success() && error.contains("line") && error.contains("column"),
        "{error}"
    );
    fs::write(&pref, original).unwrap();
}

#[test]
fn legacy_preference_is_untouched_and_not_used() {
    let root = Workspace::new();
    let winter = manual_subject(&root).join("IZP.toml");
    let summer = cli(
        &root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/summer",
            "--code",
            "IFJ",
            "--title",
            "Languages",
        ],
    );
    assert!(summer.status.success());
    let winter_bytes = fs::read(&winter).unwrap();
    let legacy = root.0.join(".fit-progress-tracker.toml");
    let malformed = b"last_semester = [\nprivate = 'do not touch'\n";
    fs::write(&legacy, malformed).unwrap();

    let missing = cli(&root, &["list-subjects"]);
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("missing --semester"));
    assert!(!root.0.join(".fpt.toml").exists());
    let explicit = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(explicit.status.success());
    assert!(String::from_utf8_lossy(&explicit.stdout).contains("IZP Intro"));
    assert_eq!(fs::read(&legacy).unwrap(), malformed);

    let first = shell(&root, "2026-2027/winter\nsemester 2026-2027/summer\nexit\n");
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let pref = root.0.join(".fpt.toml");
    let doc = fs::read_to_string(&pref)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    assert_eq!(doc.len(), 1);
    assert_eq!(doc["last_semester"].as_str(), Some("2026-2027/summer"));
    let restart = shell(&root, "\nlist-subjects\nexit\n");
    assert!(restart.status.success());
    assert!(String::from_utf8_lossy(&restart.stdout).contains("IFJ Languages"));
    let fallback = cli(&root, &["list-subjects"]);
    assert!(fallback.status.success());
    assert!(String::from_utf8_lossy(&fallback.stdout).contains("IFJ Languages"));
    assert!(!String::from_utf8_lossy(&fallback.stdout).contains("IZP Intro"));
    assert_eq!(fs::read(&legacy).unwrap(), malformed);
    assert_eq!(fs::read(&winter).unwrap(), winter_bytes);
}

#[test]
fn legacy_preference_does_not_replace_malformed_new_preference() {
    let root = Workspace::new();
    manual_subject(&root);
    let legacy = root.0.join(".fit-progress-tracker.toml");
    let old = b"last_semester = [\n";
    fs::write(&legacy, old).unwrap();
    let pref = root.0.join(".fpt.toml");
    let malformed = b"last_semester = [\n";
    fs::write(&pref, malformed).unwrap();
    let restart = shell(&root, "");
    assert!(!restart.status.success());
    assert!(String::from_utf8_lossy(&restart.stderr).contains(".fpt.toml"));
    let explicit = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(explicit.status.success());
    assert_eq!(fs::read(&pref).unwrap(), malformed);
    assert_eq!(fs::read(&legacy).unwrap(), old);
}

#[test]
fn shell_prompts_missing_inputs_and_uses_quoted_titles() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    let output = shell(
        &root,
        "2026-2027/winter\nadd\nIZP\nweek-one\ntask\nRead chapter one\nrate --subject IZP\nmanual-1\n7\ndone\nIZP\nmanual-1\nadd --subject IZP --section week-one --kind task --title \"My \\\"quoted\\\" notes\"\nlist-items --subject IZP\nexit\n",
    );
    let out = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        out.contains("Read chapter one")
            && out.contains("rating=7 done=true")
            && out.contains("My \"quoted\" notes"),
        "{out}"
    );
    assert!(
        fs::read_to_string(dir.join("IZP.toml"))
            .unwrap()
            .contains("rating = 7")
    );
    assert!(
        !cli(&root, &["rate", "--subject", "IZP", "--item", "manual-1"])
            .status
            .success(),
        "one-shot must not prompt"
    );
    let help = cli(&root, &["--help"]);
    let text = String::from_utf8_lossy(&help.stdout);
    for command in [
        "create-subject",
        "list-semesters",
        "list-subjects",
        "add-section",
        "list-sections",
        "add",
        "list-items",
        "register",
        "rate",
        "done",
        "semester",
        "exit",
        "--root",
    ] {
        assert!(text.contains(command), "missing {command}: {text}");
    }
}

#[test]
fn help_and_help_flag_show_the_same_readable_command_list() {
    let root = Workspace::new();
    let named = cli(&root, &["help"]);
    let flagged = cli(&root, &["--help"]);
    assert!(
        named.status.success(),
        "{}",
        String::from_utf8_lossy(&named.stderr)
    );
    assert!(flagged.status.success());
    assert_eq!(named.stdout, flagged.stdout);
    let text = String::from_utf8_lossy(&named.stdout);
    assert!(text.starts_with("Commands:\n"), "{text}");
    assert!(text.contains("\n  create-subject "), "{text}");
    assert!(text.contains("\n  rate "), "{text}");
    assert!(text.contains("\n  done "), "{text}");
    assert!(text.contains("\nOptions:\n"), "{text}");
}

#[test]
fn shell_reloads_external_edits_and_survives_parse_errors() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let mut child = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .arg("--root")
        .arg(&root.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap(); // Available semesters
    line.clear();
    stdout.read_line(&mut line).unwrap(); // semester listing
    stdin.write_all(b"2026-2027/winter\n").unwrap();
    line.clear();
    stdout.read_line(&mut line).unwrap(); // active semester after selection
    assert!(line.contains("Active semester"), "{line}");
    fs::write(&manifest, "code = 'IZP'\ntitle = 'Externally edited'\n[[items]]\nid = 'external'\nsection = 'week'\nkind = 'task'\ntitle = 'Disk first'\ndone = false\n").unwrap();
    stdin.write_all(b"list-items --subject IZP\n").unwrap();
    line.clear();
    stdout.read_line(&mut line).unwrap();
    assert!(line.contains("Disk first"), "{line}");
    let broken = "code = 'IZP'\ntitle = [\n";
    fs::write(&manifest, broken).unwrap();
    stdin
        .write_all(b"done --subject IZP --item external\n")
        .unwrap();
    stdin.write_all(b"--help\n").unwrap();
    line.clear();
    stdout.read_line(&mut line).unwrap(); // derived subject bar from list-items
    assert!(line.contains("unrated"), "{line}");
    line.clear();
    stdout.read_line(&mut line).unwrap();
    assert!(line.contains("Commands:"), "{line}"); // command failed and shell accepted next command
    fs::write(&manifest, "code = 'IZP'\ntitle = 'Repaired'\n[[items]]\nid = 'external'\nsection = 'week'\nkind = 'task'\ntitle = 'Repaired item'\ndone = false\n").unwrap();
    stdin
        .write_all(b"done --subject IZP --item external\nexit\n")
        .unwrap();
    drop(stdin);
    let result = child.wait_with_output().unwrap();
    let err = String::from_utf8_lossy(&result.stderr);
    assert!(result.status.success(), "{err}");
    assert!(
        err.contains("IZP.toml") && err.contains("line") && err.contains("column"),
        "{err}"
    );
    assert!(
        fs::read_to_string(manifest)
            .unwrap()
            .contains("done = true")
    );
}

#[test]
fn create_subject_keeps_existing_manifest() {
    let root = Workspace::new();
    let manifest = root
        .0
        .join("2026-2027/winter/IZP-Introduction-to-Programming/IZP.toml");
    let args = [
        "create-subject",
        "--semester",
        "2026-2027/winter",
        "--code",
        "IZP",
        "--title",
        "Introduction-to-Programming",
    ];
    let created = cli(&root, &args);
    assert!(
        created.status.success(),
        "create failed: {}",
        String::from_utf8_lossy(&created.stderr)
    );
    let original = fs::read(&manifest).expect("manifest created");
    let listed = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(
        listed.status.success(),
        "list failed: {}",
        String::from_utf8_lossy(&listed.stderr)
    );
    let output = String::from_utf8_lossy(&listed.stdout);
    assert!(output.contains("IZP") && output.contains("Introduction-to-Programming"));
    let repeated = cli(&root, &args);
    assert!(!repeated.status.success(), "duplicate create must fail");
    assert_eq!(fs::read(manifest).unwrap(), original);
}

#[test]
fn lists_both_terms_and_uses_current_directory_by_default() {
    let root = Workspace::new();
    for term in ["winter", "summer"] {
        let output = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
            .current_dir(&root.0)
            .args([
                "create-subject",
                "--semester",
                &format!("2026-2027/{term}"),
                "--code",
                "IZP",
                "--title",
                "Intro",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let output = cli(&root, &["list-semesters"]);
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success()
            && text.contains("2026-2027/winter")
            && text.contains("2026-2027/summer")
    );
}

#[cfg(unix)]
#[test]
fn unrelated_root_symlinks_do_not_block_semester_listing_or_shell() {
    use std::os::unix::fs::symlink;
    let root = Workspace::new();
    manual_subject(&root);
    symlink("2026-2027", root.0.join("latest")).unwrap();
    symlink("2026-2027", root.0.join("2027-2028")).unwrap();
    symlink("winter", root.0.join("2026-2027/summer")).unwrap();
    let listed = cli(&root, &["list-semesters"]);
    assert!(
        listed.status.success(),
        "{}",
        String::from_utf8_lossy(&listed.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&listed.stdout).trim(),
        "2026-2027/winter"
    );
    let session = shell(&root, "2026-2027/winter\nlist-subjects\nexit\n");
    assert!(
        session.status.success(),
        "{}",
        String::from_utf8_lossy(&session.stderr)
    );
    assert!(String::from_utf8_lossy(&session.stdout).contains("IZP Intro"));
}

#[test]
fn rejects_invalid_paths_and_duplicate_codes_without_touching_existing_files() {
    let root = Workspace::new();
    for (semester, code, title) in [
        ("../winter", "IZP", "Intro"),
        ("2026-2028/winter", "IZP", "Intro"),
        ("2026-2027/fall", "IZP", "Intro"),
        ("2026-2027/winter", "../IZP", "Intro"),
        ("2026-2027/winter", "IZP", "../escape"),
    ] {
        assert!(
            !cli(
                &root,
                &[
                    "create-subject",
                    "--semester",
                    semester,
                    "--code",
                    code,
                    "--title",
                    title
                ]
            )
            .status
            .success()
        );
    }
    assert!(
        cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IZP",
                "--title",
                "Intro"
            ]
        )
        .status
        .success()
    );
    let manifest = root.0.join("2026-2027/winter/IZP-Intro/IZP.toml");
    let before = fs::read(&manifest).unwrap();
    assert!(
        !cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IZP",
                "--title",
                "Other"
            ]
        )
        .status
        .success()
    );
    assert_eq!(fs::read(manifest).unwrap(), before);
}

#[test]
fn repeated_title_separators_create_safe_subject_section_and_note_names() {
    let root = Workspace::new();
    let created = cli(
        &root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/winter",
            "--code",
            "IZP",
            "--title",
            "  Week--One__  ",
        ],
    );
    assert!(
        created.status.success(),
        "{}",
        String::from_utf8_lossy(&created.stderr)
    );
    let dir = root.0.join("2026-2027/winter/IZP-Week-One");
    assert!(dir.join("IZP.toml").exists());
    let section = manual_command(&root, "add-section", &["--title", "  Week  Two-- "]);
    assert!(section.status.success());
    assert_eq!(String::from_utf8_lossy(&section.stdout).trim(), "week-two");
    let note = manual_command(
        &root,
        "add",
        &[
            "--section",
            "week-two",
            "--kind",
            "note",
            "--title",
            "  Read__ More-- ",
        ],
    );
    assert!(
        note.status.success(),
        "{}",
        String::from_utf8_lossy(&note.stderr)
    );
    assert!(dir.join("read-more.md").exists());
    for bad in ["   --__  ", "Chapter/One", "Chapter\\One", "Chapter.One"] {
        assert!(
            !manual_command(&root, "add-section", &["--title", bad])
                .status
                .success(),
            "{bad}"
        );
    }
}

#[test]
fn malformed_manifest_reports_location_and_preserves_bytes() {
    let root = Workspace::new();
    assert!(
        cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IZP",
                "--title",
                "Intro"
            ]
        )
        .status
        .success()
    );
    let manifest = root.0.join("2026-2027/winter/IZP-Intro/IZP.toml");
    let malformed = b"code = 'IZP'\ntitle = [\n";
    fs::write(&manifest, malformed).unwrap();
    let output = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(
        !output.status.success()
            && error.contains("IZP.toml")
            && error.contains("line")
            && error.contains("column"),
        "{error}"
    );
    assert_eq!(fs::read(manifest).unwrap(), malformed);
}

#[test]
fn unrelated_toml_is_not_a_subject_manifest() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    fs::write(
        dir.join("settings.toml"),
        "code = 'IZP'\ntitle = 'Imposter'\n",
    )
    .unwrap();
    let list = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(list.status.success());
    assert!(String::from_utf8_lossy(&list.stdout).starts_with("IZP Intro [          ] not rated"));
    fs::write(dir.join("settings.toml"), "not valid = [\n").unwrap();
    let fixture = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\ndone = false\n";
    fs::write(&manifest, fixture).unwrap();
    for output in [
        cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]),
        manual_command(&root, "rate", &["--item", "one", "--rating", "3"]),
        manual_command(&root, "done", &["--item", "one"]),
        cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IFJ",
                "--title",
                "Languages",
            ],
        ),
    ] {
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("done = true")
    );
    assert_eq!(
        fs::read_to_string(dir.join("settings.toml")).unwrap(),
        "not valid = [\n"
    );
    fs::remove_file(&manifest).unwrap();
    let absent = manual_command(&root, "done", &["--item", "one"]);
    assert!(!absent.status.success());
    assert!(String::from_utf8_lossy(&absent.stderr).contains("subject not found"));
}

#[test]
fn real_manifest_with_mismatched_code_is_not_selected_or_overwritten() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let wrong = "code = 'IFJ'\ntitle = 'Wrong'\n[[items]]\nid = 'one'\ndone = false\n";
    fs::write(&manifest, wrong).unwrap();
    for output in [
        cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]),
        manual_command(&root, "done", &["--item", "one"]),
        cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "OTHER",
                "--title",
                "Other",
            ],
        ),
    ] {
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("IZP.toml: code must match IZP"));
    }
    assert_eq!(fs::read_to_string(manifest).unwrap(), wrong);
}

#[cfg(unix)]
#[test]
fn refuses_symlink_escape_for_root_descendants() {
    use std::os::unix::fs::symlink;
    let root = Workspace::new();
    let outside = Workspace::new();
    symlink(&outside.0, root.0.join("2026-2027")).unwrap();
    assert!(
        !cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IZP",
                "--title",
                "Intro"
            ]
        )
        .status
        .success()
    );
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
}

#[test]
fn existing_subject_directory_is_not_reused() {
    let root = Workspace::new();
    let subject = root.0.join("2026-2027/winter/IZP-Intro");
    fs::create_dir_all(&subject).unwrap();
    fs::write(subject.join("notes.md"), "student notes").unwrap();
    let output = cli(
        &root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/winter",
            "--code",
            "IZP",
            "--title",
            "Intro",
        ],
    );
    assert!(!output.status.success());
    assert_eq!(
        fs::read_to_string(subject.join("notes.md")).unwrap(),
        "student notes"
    );
    assert!(!subject.join("IZP.toml").exists());
}

fn manual_subject(root: &Workspace) -> PathBuf {
    let output = cli(
        root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/winter",
            "--code",
            "IZP",
            "--title",
            "Intro",
        ],
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    root.0.join("2026-2027/winter/IZP-Intro")
}

fn manual_command(root: &Workspace, command: &str, extra: &[&str]) -> std::process::Output {
    let mut args = vec![
        command,
        "--semester",
        "2026-2027/winter",
        "--subject",
        "IZP",
    ];
    args.extend_from_slice(extra);
    cli(root, &args)
}

#[test]
fn manual_items_survive_restart_and_note_collision_preserves_bytes() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let section = manual_command(&root, "add-section", &["--title", "Week One"]);
    assert!(
        section.status.success(),
        "{}",
        String::from_utf8_lossy(&section.stderr)
    );
    let section_id = String::from_utf8(section.stdout)
        .unwrap()
        .trim()
        .to_string();
    assert!(
        String::from_utf8_lossy(&manual_command(&root, "list-sections", &[]).stdout)
            .contains(&section_id)
    );
    let note = manual_command(
        &root,
        "add",
        &[
            "--section",
            &section_id,
            "--kind",
            "note",
            "--title",
            "Read Me",
        ],
    );
    assert!(
        note.status.success(),
        "{}",
        String::from_utf8_lossy(&note.stderr)
    );
    let task = manual_command(
        &root,
        "add",
        &[
            "--section",
            &section_id,
            "--kind",
            "task",
            "--title",
            "Practice",
        ],
    );
    assert!(
        task.status.success(),
        "{}",
        String::from_utf8_lossy(&task.stderr)
    );
    let text = fs::read_to_string(&manifest).unwrap();
    assert!(
        text.contains("path = \"read-me.md\"") && text.contains("title = \"Practice\""),
        "{text}"
    );
    let listed = manual_command(&root, "list-items", &[]);
    let output = String::from_utf8_lossy(&listed.stdout);
    assert!(
        listed.status.success()
            && output.contains("Read Me")
            && output.contains("Practice")
            && output.contains("FILELESS")
            && output.contains(&section_id),
        "{output}"
    );
    let original_note = fs::read(dir.join("read-me.md")).unwrap();
    let original_manifest = fs::read(&manifest).unwrap();
    assert!(
        !manual_command(
            &root,
            "add",
            &[
                "--section",
                &section_id,
                "--kind",
                "note",
                "--title",
                "Read Me"
            ]
        )
        .status
        .success()
    );
    assert_eq!(fs::read(dir.join("read-me.md")).unwrap(), original_note);
    assert_eq!(fs::read(&manifest).unwrap(), original_manifest);
    let bad = manual_command(
        &root,
        "add",
        &["--section", "missing", "--kind", "note", "--title", "Other"],
    );
    assert!(!bad.status.success());
    assert!(!dir.join("other.md").exists());
}

#[test]
fn manual_items_require_explicit_registration_and_keep_missing_records() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let section = manual_command(&root, "add-section", &["--title", "Week One"]);
    assert!(section.status.success());
    fs::create_dir(dir.join("extras")).unwrap();
    fs::write(dir.join("extras/own.md"), "mine").unwrap();
    let manifest = dir.join("IZP.toml");
    let before = fs::read(&manifest).unwrap();
    let listed = manual_command(&root, "list-items", &[]);
    let listed_text = String::from_utf8_lossy(&listed.stdout);
    assert!(
        listed_text.contains("UNTRACKED extras/own.md")
            && !listed_text.contains("UNTRACKED IZP.toml")
    );
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let registered = manual_command(
        &root,
        "register",
        &[
            "--section",
            "week-one",
            "--path",
            "extras/own.md",
            "--title",
            "Own",
        ],
    );
    assert!(
        registered.status.success(),
        "{}",
        String::from_utf8_lossy(&registered.stderr)
    );
    let text =
        String::from_utf8_lossy(&manual_command(&root, "list-items", &[]).stdout).to_string();
    assert!(
        text.contains("TRACKED") && !text.contains("UNTRACKED extras/own.md"),
        "{text}"
    );
    let mut edited = fs::read_to_string(&manifest).unwrap();
    edited.push_str("rating = 8 # keep\n");
    fs::write(&manifest, edited).unwrap();
    fs::remove_file(dir.join("extras/own.md")).unwrap();
    let text =
        String::from_utf8_lossy(&manual_command(&root, "list-items", &[]).stdout).to_string();
    assert!(text.contains("MISSING") && text.contains("Own"), "{text}");
    assert!(
        fs::read_to_string(manifest)
            .unwrap()
            .contains("rating = 8 # keep")
    );
}

#[test]
fn register_nested_file_with_manifest_name_but_not_root_manifest() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    fs::create_dir(dir.join("extras")).unwrap();
    fs::write(dir.join("extras/IZP.toml"), "my notes").unwrap();
    let nested = manual_command(
        &root,
        "register",
        &[
            "--section",
            "week-one",
            "--path",
            "extras/IZP.toml",
            "--title",
            "Notes",
        ],
    );
    assert!(
        nested.status.success(),
        "{}",
        String::from_utf8_lossy(&nested.stderr)
    );
    let manifest = dir.join("IZP.toml");
    let before = fs::read(&manifest).unwrap();
    let root_file = manual_command(
        &root,
        "register",
        &[
            "--section",
            "week-one",
            "--path",
            "IZP.toml",
            "--title",
            "Bad",
        ],
    );
    assert!(!root_file.status.success());
    assert!(
        String::from_utf8_lossy(&root_file.stderr).contains("cannot register subject manifest")
    );
    assert_eq!(fs::read(&manifest).unwrap(), before);
    assert!(
        String::from_utf8_lossy(&manual_command(&root, "list-items", &[]).stdout)
            .contains("Notes TRACKED")
    );
}

#[test]
fn manual_items_detect_hand_edited_missing_and_malicious_paths_without_writes() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let fixture = "code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'intro'\ntitle = 'Intro'\n[[items]]\nid = 'manual-custom'\nsection = 'intro'\nkind = 'note'\ntitle = 'Gone'\npath = 'gone.md'\nrating = 9\ndone = true\n[[items]]\nid = 'manual-task'\nsection = 'intro'\nkind = 'task'\ntitle = 'No attachment'\ndone = false\n";
    fs::write(&manifest, fixture).unwrap();
    let output = manual_command(&root, "list-items", &[]);
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success()
            && text.contains("manual-custom intro note Gone MISSING")
            && text.contains("manual-task intro task No attachment FILELESS"),
        "{text}"
    );
    let refreshed = fs::read_to_string(&manifest).unwrap();
    assert!(
        refreshed.contains("progress = \"[##########] 100%\"")
            && refreshed.contains("unrated = 1")
            && refreshed.contains("rating = 9\ndone = true")
    );
    assert!(manual_command(&root, "list-items", &[]).status.success());
    assert_eq!(fs::read_to_string(&manifest).unwrap(), refreshed);
    let malicious = fixture.replace("gone.md", "../outside.md");
    fs::write(&manifest, &malicious).unwrap();
    assert!(!manual_command(&root, "list-items", &[]).status.success());
    assert_eq!(fs::read_to_string(&manifest).unwrap(), malicious);
}

#[test]
fn rejects_escaping_path() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    let manifest = dir.join("IZP.toml");
    let original = fs::read(&manifest).unwrap();
    for path in ["../elsewhere", "/etc/passwd", "extras/../../oops"] {
        let output = manual_command(
            &root,
            "register",
            &["--section", "week-one", "--path", path, "--title", "Bad"],
        );
        assert!(!output.status.success(), "{path}");
        assert!(!String::from_utf8_lossy(&output.stderr).contains("unknown command"));
        assert_eq!(fs::read(&manifest).unwrap(), original);
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc/passwd", dir.join("outside.md")).unwrap();
        let output = manual_command(
            &root,
            "register",
            &[
                "--section",
                "week-one",
                "--path",
                "outside.md",
                "--title",
                "Bad",
            ],
        );
        assert!(!output.status.success());
        assert_eq!(fs::read(&manifest).unwrap(), original);
        let output = manual_command(&root, "list-items", &[]);
        assert!(!String::from_utf8_lossy(&output.stdout).contains("UNTRACKED outside.md"));
    }
}

#[test]
fn rating_cli_bounds_and_disk_values_across_processes() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    fs::write(&manifest, "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'custom'\ntitle = 'Study'\nkind = 'task'\nsection = 'week'\ndone = false\n").unwrap();
    for rating in ["0", "11", "-1", "1.5", "none"] {
        let before = fs::read(&manifest).unwrap();
        let output = manual_command(&root, "rate", &["--item", "custom", "--rating", rating]);
        assert!(!output.status.success(), "{rating}");
        assert_eq!(fs::read(&manifest).unwrap(), before);
    }
    for rating in ["1", "10"] {
        let output = manual_command(&root, "rate", &["--item", "custom", "--rating", rating]);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            fs::read_to_string(&manifest)
                .unwrap()
                .contains(&format!("rating = {rating}"))
        );
    }
    let listed = manual_command(&root, "list-items", &[]);
    assert!(String::from_utf8_lossy(&listed.stdout).contains("rating=10"));
    let edited = fs::read_to_string(&manifest)
        .unwrap()
        .replace("rating = 10", "rating = 0");
    fs::write(&manifest, edited).unwrap();
    assert!(
        String::from_utf8_lossy(&manual_command(&root, "list-items", &[]).stdout)
            .contains("rating=0")
    );
    let edited = fs::read_to_string(&manifest)
        .unwrap()
        .replace("rating = 0", "rating = 11");
    fs::write(&manifest, edited).unwrap();
    assert!(
        String::from_utf8_lossy(&manual_command(&root, "list-items", &[]).stdout)
            .contains("rating=11")
    );
}

#[test]
fn completion_toggles_after_restart_and_keeps_external_edits_and_missing_link() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let fixture = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'custom'\nsection = 'week'\nkind = 'note'\ntitle = 'Gone'\npath = 'gone.md'\nrating = 11 # keep\ndone = false # my status\n";
    fs::write(&manifest, fixture).unwrap();
    for (before, after) in [(false, true), (true, false)] {
        let output = manual_command(&root, "done", &["--item", "custom"]);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let text = fs::read_to_string(&manifest).unwrap();
        assert!(
            text.contains(&format!("done = {after} # my status")),
            "{text}"
        );
        assert!(text.contains("rating = 11 # keep"));
        assert!(!text.contains(&format!("done = {before} # my status")));
        if after {
            fs::write(
                &manifest,
                text.replace("title = 'Gone'", "title = 'New title'\nprivate = 'mine'"),
            )
            .unwrap();
        }
    }
    let listed = manual_command(&root, "list-items", &[]);
    let text = String::from_utf8_lossy(&listed.stdout);
    assert!(
        text.contains("New title MISSING rating=11 done=false"),
        "{text}"
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("private = 'mine'")
    );
}

#[test]
fn completion_rejects_invalid_manifest_and_unknown_item_without_writes() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    let fixture = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\ndone = false\n";
    fs::write(&manifest, fixture).unwrap();
    assert!(
        !manual_command(&root, "done", &["--item", "missing"])
            .status
            .success()
    );
    assert_eq!(fs::read_to_string(&manifest).unwrap(), fixture);
    let malformed = "code = 'IZP'\ntitle = [\n";
    fs::write(&manifest, malformed).unwrap();
    let result = manual_command(&root, "done", &["--item", "one"]);
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(
        !result.status.success()
            && error.contains("IZP.toml")
            && error.contains("line")
            && error.contains("column"),
        "{error}"
    );
    assert_eq!(fs::read_to_string(&manifest).unwrap(), malformed);
}

#[test]
fn add_subtask_converts_hand_edited_empty_array_without_losing_parent_state() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let edited = "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 6 # my weight\ndone = true # my status\nprivate = 'mine'\nsubtasks = [] # planned work\n";
    fs::write(&manifest, edited).unwrap();

    let added = manual_command(
        &root,
        "add-subtask",
        &["--section", "week", "--item", "Project", "--title", "Read"],
    );
    assert!(
        added.status.success(),
        "{}",
        String::from_utf8_lossy(&added.stderr)
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(
        saved.contains("# student") && saved.contains("private = 'mine'"),
        "{saved}"
    );
    assert!(
        saved.contains("[[items.subtasks]] # planned work"),
        "{saved}"
    );
    assert!(saved.contains("rating = 6 # my weight"), "{saved}");
    assert!(saved.contains("done = false # my status"), "{saved}");
    let doc = saved.parse::<toml_edit::DocumentMut>().unwrap();
    let parent = doc["items"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(parent["rating"].as_integer(), Some(6));
    assert_eq!(parent["done"].as_bool(), Some(false));
    let child = parent["subtasks"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(child["title"].as_str(), Some("Read"));
    assert_eq!(child["rating"].as_integer(), Some(6));
    assert_eq!(child["done"].as_bool(), Some(false));
    let listed = manual_command(&root, "list-items", &[]);
    assert!(
        listed.status.success(),
        "{}",
        String::from_utf8_lossy(&listed.stderr)
    );
    assert!(String::from_utf8_lossy(&listed.stdout).contains("Project/Read"));
    assert_eq!(fs::read_to_string(&manifest).unwrap(), saved);
}

#[test]
fn subtask_happy_path_survives_restart_and_preserves_hand_edits() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    assert!(
        manual_command(&root, "add-section", &["--title", "Week Two"])
            .status
            .success()
    );
    assert!(
        manual_command(
            &root,
            "add",
            &[
                "--section",
                "week-one",
                "--kind",
                "task",
                "--title",
                "Project"
            ]
        )
        .status
        .success()
    );
    assert!(
        manual_command(&root, "rate", &["--item", "manual-1", "--rating", "6"])
            .status
            .success()
    );
    assert!(
        manual_command(&root, "done", &["--item", "manual-1"])
            .status
            .success()
    );
    let edited = fs::read_to_string(&manifest)
        .unwrap()
        .replace("rating = 6", "rating = 6 # my weight\nprivate = 'mine'");
    fs::write(&manifest, edited).unwrap();

    let first = manual_command(
        &root,
        "add-subtask",
        &[
            "--section",
            "week-one",
            "--item",
            "Project",
            "--title",
            "Read",
        ],
    );
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let text = fs::read_to_string(&manifest).unwrap();
    assert!(
        text.contains("[[items.subtasks]]")
            && text.contains("rating = 6 # my weight")
            && text.contains("private = 'mine'"),
        "{text}"
    );
    let doc = text.parse::<toml_edit::DocumentMut>().unwrap();
    let parent = doc["items"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(parent.get("done").unwrap().as_bool(), Some(false));
    assert_eq!(parent.get("rating").unwrap().as_integer(), Some(6));
    assert_eq!(
        parent
            .get("subtasks")
            .unwrap()
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()
            .get("rating")
            .unwrap()
            .as_integer(),
        Some(6)
    );

    for (item, title, rating) in [
        ("Project/Read", "Chapter", Some("3")),
        ("Project/Read/Chapter", "Exercise", None),
    ] {
        let mut args = vec!["--section", "week-one", "--item", item, "--title", title];
        if let Some(rating) = rating {
            args.extend(["--rating", rating]);
        }
        let result = manual_command(&root, "add-subtask", &args);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
    let listed = manual_command(&root, "list-items", &[]);
    let output = String::from_utf8_lossy(&listed.stdout);
    assert!(
        listed.status.success()
            && output.contains("Project/Read")
            && output.contains("Project/Read/Chapter/Exercise"),
        "{output}"
    );
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let read = doc["items"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap()
        .get("subtasks")
        .unwrap()
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    let chapter = read
        .get("subtasks")
        .unwrap()
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(chapter.get("rating").unwrap().as_integer(), Some(3));
    assert_eq!(
        chapter
            .get("subtasks")
            .unwrap()
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()
            .get("rating")
            .unwrap()
            .as_integer(),
        Some(3)
    );
    assert_eq!(read.get("rating").unwrap().as_integer(), Some(6));

    let before = fs::read(&manifest).unwrap();
    let duplicate = manual_command(
        &root,
        "add-subtask",
        &[
            "--section",
            "week-one",
            "--item",
            "Project",
            "--title",
            "Read",
        ],
    );
    assert!(!duplicate.status.success());
    assert_eq!(fs::read(&manifest).unwrap(), before);
    for (section, target, rating) in [
        ("week-two", "Project", "2"),
        ("week-one", "Project/No such child", "2"),
        ("week-one", "Project", "0"),
        ("week-one", "Project", "11"),
    ] {
        let rejected = manual_command(
            &root,
            "add-subtask",
            &[
                "--section",
                section,
                "--item",
                target,
                "--title",
                "No write",
                "--rating",
                rating,
            ],
        );
        assert!(!rejected.status.success(), "{section} {target} {rating}");
        assert_eq!(fs::read(&manifest).unwrap(), before);
    }
    assert!(
        manual_command(
            &root,
            "add-subtask",
            &[
                "--section",
                "week-one",
                "--item",
                "Project/Read/Chapter",
                "--title",
                "Read"
            ]
        )
        .status
        .success()
    );
    assert!(
        manual_command(
            &root,
            "add",
            &[
                "--section",
                "week-two",
                "--kind",
                "task",
                "--title",
                "Project"
            ]
        )
        .status
        .success()
    );
    assert!(
        manual_command(
            &root,
            "add-subtask",
            &[
                "--section",
                "week-two",
                "--item",
                "Project",
                "--title",
                "Read"
            ]
        )
        .status
        .success()
    );
    let shell_output = shell(&root, "2026-2027/winter\nlist-items --subject IZP\nexit\n");
    assert!(shell_output.status.success());
    assert!(
        String::from_utf8_lossy(&shell_output.stdout).contains("Project/Read/Chapter/Exercise")
    );
}

#[test]
fn subtask_happy_path_rejects_top_level_duplicates_before_file_creation() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    let first = manual_command(
        &root,
        "add",
        &["--section", "week-one", "--kind", "note", "--title", "Read"],
    );
    assert!(first.status.success());
    let note = dir.join("read.md");
    let note_bytes = fs::read(&note).unwrap();
    let before = fs::read(&manifest).unwrap();
    let duplicate = manual_command(
        &root,
        "add",
        &["--section", "week-one", "--kind", "task", "--title", "Read"],
    );
    assert!(!duplicate.status.success());
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let duplicate = manual_command(
        &root,
        "add",
        &["--section", "week-one", "--kind", "note", "--title", "Read"],
    );
    assert!(!duplicate.status.success());
    assert_eq!(fs::read(&note).unwrap(), note_bytes);
    assert_eq!(fs::read(&manifest).unwrap(), before);
    fs::write(dir.join("other.md"), "existing").unwrap();
    let duplicate = manual_command(
        &root,
        "register",
        &[
            "--section",
            "week-one",
            "--path",
            "other.md",
            "--title",
            "Read",
        ],
    );
    assert!(!duplicate.status.success());
    assert_eq!(fs::read(&manifest).unwrap(), before);
    assert_eq!(
        fs::read_to_string(dir.join("other.md")).unwrap(),
        "existing"
    );
}

#[test]
fn subtask_happy_path_inherits_hand_edited_zero_but_not_explicit_rating() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    assert!(
        manual_command(&root, "add-section", &["--title", "Week One"])
            .status
            .success()
    );
    assert!(
        manual_command(
            &root,
            "add",
            &["--section", "week-one", "--kind", "task", "--title", "Zero"]
        )
        .status
        .success()
    );
    assert!(
        manual_command(
            &root,
            "add",
            &[
                "--section",
                "week-one",
                "--kind",
                "task",
                "--title",
                "Rated"
            ]
        )
        .status
        .success()
    );
    let edited = fs::read_to_string(&manifest)
        .unwrap()
        .replace("done = false", "rating = 0 # zero\ndone = false");
    fs::write(&manifest, edited).unwrap();
    assert!(
        manual_command(
            &root,
            "add-subtask",
            &[
                "--section",
                "week-one",
                "--item",
                "Zero",
                "--title",
                "Child"
            ]
        )
        .status
        .success()
    );
    assert!(
        manual_command(
            &root,
            "add-subtask",
            &[
                "--section",
                "week-one",
                "--item",
                "Rated",
                "--title",
                "Child",
                "--rating",
                "7"
            ]
        )
        .status
        .success()
    );
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    for (index, expected) in [(0, 0), (1, 7)] {
        assert_eq!(
            items
                .get(index)
                .unwrap()
                .get("subtasks")
                .unwrap()
                .as_array_of_tables()
                .unwrap()
                .get(0)
                .unwrap()
                .get("rating")
                .unwrap()
                .as_integer(),
            Some(expected)
        );
    }
    assert_eq!(
        items.get(1).unwrap().get("rating").unwrap().as_integer(),
        Some(0)
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("rating = 0 # zero")
    );
}

const SELECTOR_TREE: &str = "code = 'IZP'\ntitle = 'Intro'\n[[sections]]\nid = 'week-one'\ntitle = 'One'\n[[sections]]\nid = 'week-two'\ntitle = 'Two'\n[[items]]\nid = 'one'\nsection = 'week-one'\nkind = 'task'\ntitle = 'Project'\ndone = false # parent note\n[[items.subtasks]]\ntitle = 'Finished'\ndone = true\n[[items.subtasks]]\ntitle = 'Research'\ndone = false # research note\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false # child note\n[[items]]\nid = 'two'\nsection = 'week-two'\nkind = 'task'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Research'\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false\n";

#[test]
fn root_id_title_collision_rejects_mutations_but_legacy_id_and_number_work() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'manual-1'\nsection = 'week'\nkind = 'task'\ntitle = 'Alpha'\ndone = false\n[[items]]\nid = 'manual-2'\nsection = 'week'\nkind = 'task'\ntitle = 'manual-1'\ndone = false\n[[items]]\nid = 'legacy-id'\nsection = 'week'\nkind = 'task'\ntitle = 'Other'\ndone = false\n";
    fs::write(&manifest, text).unwrap();
    for (command, extra) in [
        ("done", vec!["--section", "week", "--item", "manual-1"]),
        (
            "rate",
            vec!["--section", "week", "--item", "manual-1", "--rating", "7"],
        ),
        (
            "add-subtask",
            vec!["--section", "week", "--item", "manual-1", "--title", "Read"],
        ),
    ] {
        let result = manual_command(&root, command, &extra);
        assert!(!result.status.success(), "{command}");
        assert!(String::from_utf8_lossy(&result.stderr).contains("numeric path"));
        assert_eq!(fs::read(&manifest).unwrap(), text.as_bytes());
    }
    assert!(
        manual_command(&root, "done", &["--section", "week", "--item", "2"])
            .status
            .success()
    );
    assert!(
        manual_command(&root, "done", &["--section", "week", "--item", "legacy-id"])
            .status
            .success()
    );
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    assert_eq!(items.get(0).unwrap()["done"].as_bool(), Some(false));
    assert_eq!(items.get(1).unwrap()["done"].as_bool(), Some(true));
    assert_eq!(items.get(2).unwrap()["done"].as_bool(), Some(true));
}

#[test]
fn numeric_looking_titles_use_title_paths_and_digit_collision_rejects() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\nkind = 'task'\ntitle = '1'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\nkind = 'task'\ntitle = '1.2 Notes'\ndone = false\n[[items]]\nid = 'three'\nsection = 'week'\nkind = 'task'\ntitle = '2'\ndone = false\n";
    fs::write(&manifest, text).unwrap();
    for (command, extra) in [
        ("done", vec!["--section", "week", "--item", "2"]),
        (
            "rate",
            vec!["--section", "week", "--item", "2", "--rating", "4"],
        ),
    ] {
        let result = manual_command(&root, command, &extra);
        assert!(!result.status.success(), "{command}");
        assert!(String::from_utf8_lossy(&result.stderr).contains("ambiguous"));
        assert_eq!(fs::read(&manifest).unwrap(), text.as_bytes());
    }
    assert!(
        manual_command(&root, "done", &["--section", "week", "--item", "1/Read"])
            .status
            .success()
    );
    assert!(
        manual_command(
            &root,
            "rate",
            &["--section", "week", "--item", "1.2 Notes", "--rating", "6"]
        )
        .status
        .success()
    );
    assert!(
        manual_command(&root, "done", &["--section", "week", "--item", "3"])
            .status
            .success()
    );
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    assert_eq!(
        items.get(0).unwrap()["subtasks"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()["done"]
            .as_bool(),
        Some(true)
    );
    assert_eq!(items.get(1).unwrap()["rating"].as_integer(), Some(6));
    assert_eq!(items.get(1).unwrap()["done"].as_bool(), Some(false));
    assert_eq!(items.get(2).unwrap()["done"].as_bool(), Some(true));
}

#[test]
fn subtask_selectors_numbered_and_title_paths_are_section_local() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    fs::write(&manifest, SELECTOR_TREE).unwrap();
    let listing = manual_command(&root, "list-items", &[]);
    let display = String::from_utf8_lossy(&listing.stdout);
    assert!(
        listing.status.success()
            && display.contains("1.2.1")
            && display
                .lines()
                .filter(|line| line.starts_with("  1.1 "))
                .count()
                == 2,
        "{display}"
    );
    let before = fs::read(&manifest).unwrap();
    let missing_section = manual_command(&root, "done", &["--item", "1.2.1"]);
    assert!(!missing_section.status.success());
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let ambiguous = manual_command(&root, "done", &["--item", "Project/Research/Read"]);
    assert!(!ambiguous.status.success());
    assert!(String::from_utf8_lossy(&ambiguous.stderr).contains("--section"));
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let rated = manual_command(
        &root,
        "rate",
        &["--section", "week-two", "--item", "1.1.1", "--rating", "7"],
    );
    assert!(
        rated.status.success(),
        "{}",
        String::from_utf8_lossy(&rated.stderr)
    );
    let done = manual_command(
        &root,
        "done",
        &["--section", "week-one", "--item", "Project/Research/Read"],
    );
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
    let doc = fs::read_to_string(&manifest)
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    let read = |root: usize, child: usize| {
        items.get(root).unwrap()["subtasks"]
            .as_array_of_tables()
            .unwrap()
            .get(child)
            .unwrap()["subtasks"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()
    };
    assert_eq!(read(0, 1)["done"].as_bool(), Some(true));
    assert_eq!(read(1, 0)["done"].as_bool(), Some(false));
    assert_eq!(read(1, 0)["rating"].as_integer(), Some(7));
    let next = manual_command(&root, "done", &["--section", "week-two", "--item", "1.1.1"]);
    assert!(next.status.success());
    let added = manual_command(
        &root,
        "add-subtask",
        &[
            "--section",
            "week-two",
            "--item",
            "1.1",
            "--title",
            "Review",
        ],
    );
    assert!(
        added.status.success(),
        "{}",
        String::from_utf8_lossy(&added.stderr)
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("title = \"Review\"")
    );
}

#[test]
fn subtask_selectors_parent_override_rolls_up_and_reopens_without_changing_leaves() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    fs::write(&manifest, SELECTOR_TREE).unwrap();
    let done = manual_command(&root, "done", &["--section", "week-one", "--item", "1.2"]);
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
    let listing = String::from_utf8(manual_command(&root, "list-items", &[]).stdout).unwrap();
    assert!(
        listing.contains("Project")
            && listing.contains("state=done")
            && listing.contains("Read FILELESS rating=unrated done=false"),
        "{listing}"
    );
    let text = fs::read_to_string(&manifest).unwrap();
    assert!(
        text.contains("done_override = true") && text.contains("done = false # child note"),
        "{text}"
    );
    let reopened = manual_command(
        &root,
        "done",
        &["--section", "week-one", "--item", "Project/Research"],
    );
    assert!(reopened.status.success());
    let listing = String::from_utf8(manual_command(&root, "list-items", &[]).stdout).unwrap();
    assert!(listing.contains("state=working"), "{listing}");
    assert!(
        !fs::read_to_string(&manifest)
            .unwrap()
            .contains("done_override = true")
    );
    let sibling = manual_command(&root, "done", &["--section", "week-one", "--item", "1.1"]);
    assert!(sibling.status.success());
    let listing = String::from_utf8(manual_command(&root, "list-items", &[]).stdout).unwrap();
    assert!(listing.contains("state=not done"), "{listing}");
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("done = false # child note")
    );
}

#[test]
fn derived_done_parent_cannot_claim_reopened_without_reopening_child() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'parent'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\ndone = false # derived\n[[items.subtasks]]\ntitle = 'Read'\nrating = 4\ndone = true # child\n";
    fs::write(&manifest, text).unwrap();
    for _ in 0..2 {
        let result = manual_command(&root, "done", &["--section", "week", "--item", "Project"]);
        assert!(
            !result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
        assert!(String::from_utf8_lossy(&result.stderr).contains("reopen a child"));
        assert_eq!(fs::read(&manifest).unwrap(), text.as_bytes());
    }
    assert!(
        manual_command(
            &root,
            "done",
            &["--section", "week", "--item", "Project/Read"]
        )
        .status
        .success()
    );
    let listed = manual_command(&root, "list-items", &[]);
    assert!(String::from_utf8_lossy(&listed.stdout).contains("state=not done"));
}

#[test]
fn subtask_selectors_unique_full_title_path_needs_no_section() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = SELECTOR_TREE.replacen("title = 'Research'", "title = 'Practice'", 1);
    fs::write(&manifest, text).unwrap();
    let result = manual_command(&root, "done", &["--item", "Project/Practice/Read"]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let text = fs::read_to_string(manifest).unwrap();
    assert!(
        text.contains("title = 'Practice'\ndone = false # research note")
            && text.contains("title = 'Read'\ndone = true # child note")
    );
}

#[test]
fn subtask_selectors_legacy_parent_and_slash_title_preserve_comments_and_fail_safely() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = SELECTOR_TREE
        .replace(
            "done = false # parent note",
            "done = true # parent note\ndone_override = true # override note",
        )
        .replace("title = 'Finished'", "title = 'Read/Write'");
    fs::write(&manifest, &text).unwrap();
    let before = fs::read(&manifest).unwrap();
    let failed = manual_command(
        &root,
        "done",
        &["--section", "week-one", "--item", "Project/Read/Write"],
    );
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("numeric"));
    assert_eq!(fs::read(&manifest).unwrap(), before);
    let off = manual_command(&root, "done", &["--section", "week-one", "--item", "1"]);
    assert!(
        off.status.success(),
        "{}",
        String::from_utf8_lossy(&off.stderr)
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(
        saved.contains("done = false # parent note")
            && saved.contains("done_override = false # override note")
            && saved.contains("done = false # child note"),
        "{saved}"
    );
    let listing = String::from_utf8(manual_command(&root, "list-items", &[]).stdout).unwrap();
    assert!(listing.contains("state=working"), "{listing}");
    let slash = manual_command(&root, "done", &["--section", "week-one", "--item", "1.1"]);
    assert!(slash.status.success());
    let duplicate = saved.replace("title = 'Research'", "title = 'Read/Write'");
    fs::write(&manifest, &duplicate).unwrap();
    let failed = manual_command(
        &root,
        "rate",
        &["--section", "week-one", "--item", "1.1", "--rating", "3"],
    );
    assert!(!failed.status.success());
    assert_eq!(fs::read(&manifest).unwrap(), duplicate.as_bytes());
}

const PROGRESS_TREE: &str = "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 99 # inactive parent\ndone = false\n[[items.subtasks]]\ntitle = 'Finished'\nrating = 4\ndone = true\n[[items.subtasks]]\ntitle = 'Research'\nrating = 88 # inactive intermediate\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Read'\nrating = 6\ndone = false # keep child\n[[items.subtasks.subtasks]]\ntitle = 'Unrated'\ndone = false\n";

#[test]
fn weighted_progress_rates_and_completes_leaves_in_cli_and_toml() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    fs::write(&manifest, PROGRESS_TREE).unwrap();
    let listed = manual_command(&root, "list-items", &[]);
    let out = String::from_utf8_lossy(&listed.stdout);
    assert!(
        listed.status.success(),
        "{}",
        String::from_utf8_lossy(&listed.stderr)
    );
    assert!(
        out.contains("[####      ] 40% rated 4/10; unrated 1"),
        "{out}"
    );
    assert!(
        out.contains("Research") && out.contains("[          ] 0%"),
        "{out}"
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(saved.contains("progress = \"[####      ] 40%\""), "{saved}");
    assert!(saved.contains("unrated = 1"), "{saved}");
    assert!(
        saved.contains("rating = 99 # inactive parent")
            && saved.contains("done = false # keep child")
    );

    let rated = manual_command(
        &root,
        "rate",
        &[
            "--section",
            "week",
            "--item",
            "Project/Research/Unrated",
            "--rating",
            "2",
        ],
    );
    assert!(
        rated.status.success(),
        "{}",
        String::from_utf8_lossy(&rated.stderr)
    );
    assert!(
        String::from_utf8_lossy(&rated.stdout).contains("[###       ] 33% rated 4/12; unrated 0")
    );
    let done = manual_command(
        &root,
        "done",
        &["--section", "week", "--item", "Project/Research/Read"],
    );
    assert!(
        done.status.success(),
        "{}",
        String::from_utf8_lossy(&done.stderr)
    );
    assert!(
        String::from_utf8_lossy(&done.stdout).contains("[########  ] 83% rated 10/12; unrated 0")
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(saved.contains("progress = \"[########  ] 83%\""), "{saved}");
}

#[test]
fn weighted_progress_intermediate_override_and_reopen_keep_child_states() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    fs::write(&manifest, PROGRESS_TREE).unwrap();
    let done = manual_command(
        &root,
        "done",
        &["--section", "week", "--item", "Project/Research"],
    );
    assert!(done.status.success());
    let out = String::from_utf8_lossy(&done.stdout);
    assert!(
        out.contains("[##########] 100% rated 10/10; unrated 1"),
        "{out}"
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(
        saved.contains("done = false # keep child") && saved.contains("done_override = true"),
        "{saved}"
    );
    let reopened = manual_command(
        &root,
        "done",
        &["--section", "week", "--item", "Project/Research"],
    );
    assert!(reopened.status.success());
    assert!(
        String::from_utf8_lossy(&reopened.stdout)
            .contains("[####      ] 40% rated 4/10; unrated 1")
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(saved.contains("done = false # keep child") && !saved.contains("done_override = true"));
}

#[test]
fn not_rated_and_zero_weight_are_distinct_on_disk_and_cli() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let empty = manual_command(&root, "list-items", &[]);
    assert!(
        String::from_utf8_lossy(&empty.stdout)
            .contains("[          ] not rated rated 0/0; unrated 0")
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("progress = \"[          ] not rated\"")
    );
    fs::write(&manifest, "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'parent'\ntitle = 'Parent'\nsection = 'week'\nkind = 'task'\nrating = 11\ndone = false\n[[items.subtasks]]\ntitle = 'No rating'\ndone = false\n").unwrap();
    let listed = manual_command(&root, "list-items", &[]);
    assert!(
        String::from_utf8_lossy(&listed.stdout)
            .contains("[          ] not rated rated 0/0; unrated 1")
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("unrated = 1")
    );
    fs::write(&manifest, "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'zero'\nsection = 'week'\nkind = 'task'\ntitle = 'Zero'\nrating = 0\ndone = true\n").unwrap();
    let listed = manual_command(&root, "list-items", &[]);
    assert!(
        String::from_utf8_lossy(&listed.stdout)
            .contains("[          ] 0% (zero rated weight) rated 0/0; unrated 0")
    );
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains("progress = \"[          ] 0% (zero rated weight)\"")
    );
}

#[test]
fn weighted_progress_hand_rated_eleven_and_subject_listing_do_not_write_on_scan() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'hand'\nsection = 'week'\nkind = 'task'\ntitle = 'Hand'\nrating = 11 # my estimate\ndone = true\n[[items]]\nid = 'unrated'\nsection = 'week'\nkind = 'task'\ntitle = 'Unrated'\ndone = false\n";
    fs::write(&manifest, text).unwrap();
    let subjects = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(subjects.status.success());
    assert!(
        String::from_utf8_lossy(&subjects.stdout)
            .contains("[##########] 100% rated 11/11; unrated 1")
    );
    assert_eq!(fs::read_to_string(&manifest).unwrap(), text);
    let listed = manual_command(&root, "list-items", &[]);
    assert!(listed.status.success());
    assert!(
        String::from_utf8_lossy(&listed.stdout)
            .contains("[##########] 100% rated 11/11; unrated 1")
    );
    let saved = fs::read_to_string(&manifest).unwrap();
    assert!(saved.contains("rating = 11 # my estimate") && saved.contains("unrated = 1"));
}

const REFRESH_TREE: &str = "# student\ncode = 'IZP'\ntitle = 'Intro'\nprivate = 'leave me'\nprogress = '[          ] not rated' # subject bar\nunrated = 9 # coverage\n[[sections]]\nid = 'week'\ntitle = 'Week'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 99 # inactive\ndone = false\nprogress = '[          ] not rated' # parent bar\n[[items.subtasks]]\ntitle = 'Research'\ndone = false\nprogress = '[          ] not rated' # nested bar\n[[items.subtasks.subtasks]]\ntitle = 'Read'\nrating = 4 # student estimate\ndone = false # hand state\nprivate = 'child note'\n[[items.subtasks.subtasks]]\ntitle = 'Zero'\nrating = 0 # rated zero\ndone = true\n[[items.subtasks.subtasks]]\ntitle = 'Unrated'\ndone = false\n";

#[test]
fn removing_last_child_refreshes_leaf_without_touching_other_subject() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    assert!(
        cli(
            &root,
            &[
                "create-subject",
                "--semester",
                "2026-2027/winter",
                "--code",
                "IFJ",
                "--title",
                "Languages"
            ]
        )
        .status
        .success()
    );
    let neighbor = root.0.join("2026-2027/winter/IFJ-Languages/IFJ.toml");
    let neighbor_bytes = fs::read(&neighbor).unwrap();
    for subtasks in ["", "subtasks = [] # empty children\n"] {
        let hand_edit = format!(
            "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\nkind = 'task'\ntitle = 'Project'\nrating = 5 # own rating\ndone = false # reopened\nprivate = 'keep' # note\nprogress = '[##########] 100%' # stale bar\n{subtasks}"
        );
        fs::write(&manifest, &hand_edit).unwrap();
        let listed = manual_command(&root, "list-items", &[]);
        assert!(
            listed.status.success(),
            "{}",
            String::from_utf8_lossy(&listed.stderr)
        );
        let out = String::from_utf8_lossy(&listed.stdout);
        assert!(
            out.contains("Project FILELESS rating=5 done=false state=not done number=1"),
            "{out}"
        );
        assert!(!out.contains("number=1 progress="), "{out}");
        assert!(out.contains("rated 0/5; unrated 0"), "{out}");
        let saved = fs::read_to_string(&manifest).unwrap();
        assert!(!saved.contains("stale bar"), "{saved}");
        assert!(
            saved.contains(
                "rating = 5 # own rating\ndone = false # reopened\nprivate = 'keep' # note"
            ),
            "{saved}"
        );
        assert!(saved.contains(subtasks), "{saved}");
        assert_eq!(fs::read(&neighbor).unwrap(), neighbor_bytes);
        assert!(manual_command(&root, "list-items", &[]).status.success());
        assert_eq!(fs::read_to_string(&manifest).unwrap(), saved);
    }
}

#[test]
fn weighted_refresh_selected_read_updates_stale_bars_and_keeps_neighbor_bytes() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    let other = cli(
        &root,
        &[
            "create-subject",
            "--semester",
            "2026-2027/winter",
            "--code",
            "IFJ",
            "--title",
            "Languages",
        ],
    );
    assert!(other.status.success());
    let neighbor = root.0.join("2026-2027/winter/IFJ-Languages/IFJ.toml");
    let untouched = fs::read(&neighbor).unwrap();
    let hand_edit = REFRESH_TREE
        .replace(
            "rating = 4 # student estimate",
            "rating = 8 # student estimate",
        )
        .replace("done = false # hand state", "done = true # hand state");
    fs::write(&manifest, &hand_edit).unwrap();
    let subjects = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(subjects.status.success());
    assert!(String::from_utf8_lossy(&subjects.stdout).contains("rated 8/8; unrated 1"));
    assert_eq!(fs::read(&manifest).unwrap(), hand_edit.as_bytes());
    assert_eq!(fs::read(&neighbor).unwrap(), untouched);
    let listed = manual_command(&root, "list-items", &[]);
    assert!(
        listed.status.success(),
        "{}",
        String::from_utf8_lossy(&listed.stderr)
    );
    assert!(
        String::from_utf8_lossy(&listed.stdout).contains("[##########] 100% rated 8/8; unrated 1")
    );
    let expected = hand_edit
        .replace("'[          ] not rated'", "\"[##########] 100%\"")
        .replace("unrated = 9 # coverage", "unrated = 1 # coverage");
    assert_eq!(fs::read(&manifest).unwrap(), expected.as_bytes());
    assert_eq!(fs::read(&neighbor).unwrap(), untouched);
    assert!(manual_command(&root, "list-items", &[]).status.success());
    assert_eq!(fs::read(&manifest).unwrap(), expected.as_bytes());
}

#[test]
fn weighted_refresh_rejects_invalid_nested_paths_and_sections_before_write() {
    let root = Workspace::new();
    let manifest = manual_subject(&root).join("IZP.toml");
    for (bad, command) in [
        (
            REFRESH_TREE.replace(
                "private = 'child note'",
                "path = '../outside.md' # unsafe\nprivate = 'child note'",
            ),
            "list-items",
        ),
        (
            REFRESH_TREE.replace("id = 'week'", "id = 42 # bad section"),
            "list-sections",
        ),
    ] {
        fs::write(&manifest, &bad).unwrap();
        let result = manual_command(&root, command, &[]);
        assert!(
            !result.status.success(),
            "{command} should reject invalid input"
        );
        assert_eq!(fs::read(&manifest).unwrap(), bad.as_bytes());
    }
}

#[test]
fn weighted_refresh_each_selected_command_combines_mutation_with_derived_bars() {
    let root = Workspace::new();
    let dir = manual_subject(&root);
    let manifest = dir.join("IZP.toml");
    fs::write(dir.join("own.md"), "personal notes").unwrap();
    for (command, flags) in [
        ("list-sections", vec![]),
        ("add-section", vec!["--title", "Extra"]),
        (
            "add",
            vec![
                "--section",
                "week",
                "--kind",
                "task",
                "--title",
                "Extra task",
            ],
        ),
        (
            "register",
            vec!["--section", "week", "--path", "own.md", "--title", "Own"],
        ),
        (
            "rate",
            vec![
                "--section",
                "week",
                "--item",
                "Project/Research/Read",
                "--rating",
                "7",
            ],
        ),
        (
            "done",
            vec!["--section", "week", "--item", "Project/Research/Read"],
        ),
    ] {
        fs::write(&manifest, REFRESH_TREE).unwrap();
        let result = manual_command(&root, command, &flags);
        assert!(
            result.status.success(),
            "{command}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let doc = fs::read_to_string(&manifest).unwrap();
        assert!(
            !doc.contains("progress = '[          ] not rated'"),
            "{command}: {doc}"
        );
        assert!(doc.contains("rating = 0 # rated zero") && doc.contains("private = 'child note'"));
    }
}
