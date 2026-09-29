use std::fs;
use std::path::PathBuf;
use std::process::Command;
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
    assert!(created.status.success(), "create failed: {}", String::from_utf8_lossy(&created.stderr));
    let original = fs::read(&manifest).expect("manifest created");
    let listed = cli(&root, &["list-subjects", "--semester", "2026-2027/winter"]);
    assert!(listed.status.success(), "list failed: {}", String::from_utf8_lossy(&listed.stderr));
    let output = String::from_utf8_lossy(&listed.stdout);
    assert!(output.contains("IZP") && output.contains("Introduction-to-Programming"));
    let repeated = cli(&root, &args);
    assert!(!repeated.status.success(), "duplicate create must fail");
    assert_eq!(fs::read(manifest).unwrap(), original);
}
