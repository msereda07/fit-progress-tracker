#![allow(dead_code)]
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
static NEXT: AtomicU64 = AtomicU64::new(0);
pub struct FixtureDir(pub PathBuf);
impl FixtureDir {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "fpt-moodle-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    pub fn write(&self, path: &str, bytes: impl AsRef<[u8]>) {
        let path = self.0.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
}
impl Drop for FixtureDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
pub fn collection() -> FixtureDir {
    let dir = FixtureDir::new();
    dir.write(
        "course.html",
        include_str!("../fixtures/moodle/ial-course.html"),
    );
    dir.write(
        "Přednášky/section.html",
        include_str!("../fixtures/moodle/ial-section.html"),
    );
    dir.write(
        "Přednášky/Prezentace k přednáškám/activity.html",
        include_str!("../fixtures/moodle/ial-presentations.html"),
    );
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/activity.html",
        include_str!("../fixtures/moodle/ial-assignment.html"),
    );
    for name in [
        "01_2026_Uvod_a_slozitost.pdf",
        "02_2026_ADT_seznamy.pdf",
        "03_2026_Zasobnik_fronta.pdf",
    ] {
        dir.write(
            &format!("Přednášky/Prezentace k přednáškám/{name}"),
            format!("%PDF-1.4\n{name}\n"),
        );
    }
    dir
}
pub fn snapshot(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                walk(root, &path, out);
            } else if meta.is_file() {
                out.insert(
                    path.strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                    fs::read(path).unwrap(),
                );
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}
