use fit_progress_tracker::storage::manifest;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new(text: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "fit-manifest-{}-{}.toml",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::write(&path, text).unwrap();
        Self(path)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_file(&self.0).unwrap();
    }
}

const TEXT: &str = "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[sections]]\ntitle = 'Week'\nid = 'week'\n[[items]]\ntitle = 'Study'\nid = 'manual-1'\nextra = 'preserve' # hand note\nrating = 0 # my weight\ndone = false\n[[items]]\nid = 'manual-2'\ntitle = 'Other'\nrating = 11\ndone = false\n[future]\nnotes = 'leave alone'\n";

#[test]
fn rating_edit_preserves_comments_and_other_weights() {
    let fixture = Fixture::new(TEXT);
    let (mut doc, original) = manifest::load(&fixture.0).unwrap();
    manifest::rate(&mut doc, "manual-1", 10).unwrap();
    manifest::replace_checked(&fixture.0, &original, &doc).unwrap();
    let result = fs::read_to_string(&fixture.0).unwrap();
    assert_eq!(
        result,
        TEXT.replace("rating = 0 # my weight", "rating = 10 # my weight")
    );
}

#[test]
fn rating_invalid_disk_and_conflicting_snapshot_do_not_replace_bytes() {
    let fixture = Fixture::new(&TEXT.replace("rating = 11", "rating = -1"));
    let invalid = fs::read(&fixture.0).unwrap();
    assert!(manifest::load(&fixture.0).is_err());
    assert_eq!(fs::read(&fixture.0).unwrap(), invalid);

    fs::write(&fixture.0, TEXT).unwrap();
    let (mut doc, original) = manifest::load(&fixture.0).unwrap();
    manifest::rate(&mut doc, "manual-1", 3).unwrap();
    let edited = TEXT.replace("extra = 'preserve'", "extra = 'new edit'");
    fs::write(&fixture.0, &edited).unwrap();
    assert!(manifest::replace_checked(&fixture.0, &original, &doc).is_err());
    assert_eq!(fs::read_to_string(&fixture.0).unwrap(), edited);
}
