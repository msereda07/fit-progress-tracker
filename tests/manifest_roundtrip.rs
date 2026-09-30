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

#[test]
fn completion_checked_write_preserves_inline_comment_and_conflicting_editor_bytes() {
    let original = TEXT.replace("done = false", "done = false # hand edit");
    let fixture = Fixture::new(&original);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    manifest::toggle_done(&mut doc, "manual-1").unwrap();
    let external = original.replace("extra = 'preserve'", "extra = 'editor'");
    fs::write(&fixture.0, &external).unwrap();
    assert!(manifest::replace_checked(&fixture.0, &bytes, &doc).is_err());
    assert_eq!(fs::read_to_string(&fixture.0).unwrap(), external);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    manifest::toggle_done(&mut doc, "manual-1").unwrap();
    manifest::replace_checked(&fixture.0, &bytes, &doc).unwrap();
    assert_eq!(
        fs::read_to_string(&fixture.0).unwrap(),
        external.replacen("done = false # hand edit", "done = true # hand edit", 1)
    );
}

#[test]
fn completion_write_failure_does_not_change_original() {
    let fixture = Fixture::new(TEXT);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    manifest::toggle_done(&mut doc, "manual-1").unwrap();
    let missing = fixture
        .0
        .with_file_name("nonexistent-manifest-parent")
        .join("IZP.toml");
    assert!(manifest::replace_checked(&missing, &bytes, &doc).is_err());
    assert_eq!(fs::read_to_string(&fixture.0).unwrap(), TEXT);
}

#[test]
fn subtasks_nested_tables_attach_to_correct_root_and_retain_order_and_comments() {
    let text = "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Project'\ndone = false # keep\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0 # zero\ndone = false\n[[items.subtasks.subtasks]]\ntitle = 'Chapter'\ndone = false\n[[items.subtasks]]\ntitle = 'Write'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n";
    let fixture = Fixture::new(text);
    let (doc, original) = manifest::load(&fixture.0).unwrap();
    let roots = manifest::entries(&doc, "items").unwrap();
    let children = roots
        .get(0)
        .unwrap()
        .get("subtasks")
        .unwrap()
        .as_array_of_tables()
        .unwrap();
    assert_eq!(
        children.get(0).unwrap().get("title").unwrap().as_str(),
        Some("Read")
    );
    assert_eq!(
        children.get(1).unwrap().get("title").unwrap().as_str(),
        Some("Write")
    );
    assert_eq!(
        roots
            .get(1)
            .unwrap()
            .get("subtasks")
            .unwrap()
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()
            .get("title")
            .unwrap()
            .as_str(),
        Some("Read")
    );
    assert_eq!(original, text.as_bytes());
    assert_eq!(doc.to_string(), text);
}

#[test]
fn subtasks_reject_duplicate_roots_and_nested_siblings_without_rewriting() {
    let base = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'one'\nsection = 'week'\ntitle = 'Same'\ndone = false\n[[items]]\nid = 'two'\nsection = 'week'\ntitle = 'Other'\ndone = false\n";
    for text in [
        base.replace("title = 'Other'", "title = 'Same'"),
        format!(
            "{base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\ndone = false\n"
        ),
        format!("{base}[[items.subtasks]]\ntitle = 'Read'\nrating = -1\ndone = false\n"),
        format!("{base}[[items.subtasks]]\ntitle = 'Read'\ndone = 'no'\n"),
        format!("{base}[[items.subtasks]]\ntitle = 'Read'\ndone = false\ndone_override = 'yes'\n"),
        format!("{base}subtasks = 'not an array of tables'\n"),
    ] {
        let fixture = Fixture::new(&text);
        assert!(manifest::load(&fixture.0).is_err(), "should reject {text}");
        assert_eq!(fs::read(&fixture.0).unwrap(), text.as_bytes());
    }
}

#[test]
fn subtasks_legacy_done_parent_reopens_without_erasing_child_or_comments() {
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = true # parent\ndone_override = true # manual\n[[items.subtasks]]\ntitle = 'Read'\ndone = false # child\n";
    let fixture = Fixture::new(text);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    assert_eq!(manifest::toggle_done(&mut doc, "project").unwrap(), false);
    manifest::replace_checked(&fixture.0, &bytes, &doc).unwrap();
    let saved = fs::read_to_string(&fixture.0).unwrap();
    assert!(saved.contains("done = false # parent"));
    assert!(saved.contains("done_override = false # manual"));
    assert!(saved.contains("done = false # child"));
    let (doc, _) = manifest::load(&fixture.0).unwrap();
    assert_eq!(
        doc["items"].as_array_of_tables().unwrap().get(0).unwrap()["done"].as_bool(),
        Some(false)
    );
}

#[test]
fn subtasks_legacy_parent_done_alone_counts_for_ancestors_then_rederives() {
    let text = "code = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Research'\ndone = true # legacy manual override\n[[items.subtasks.subtasks]]\ntitle = 'Read'\ndone = false # untouched\n";
    let fixture = Fixture::new(text);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    let parent = doc["items"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(manifest::completion_state(parent), "done");
    assert_eq!(
        manifest::toggle_target(&mut doc, Some("week"), "Project/Research").unwrap(),
        false
    );
    manifest::replace_checked(&fixture.0, &bytes, &doc).unwrap();
    let saved = fs::read_to_string(&fixture.0).unwrap();
    assert!(
        saved.contains("done = false # legacy manual override")
            && saved.contains("done = false # untouched")
    );
    let (doc, _) = manifest::load(&fixture.0).unwrap();
    assert_eq!(
        manifest::completion_state(doc["items"].as_array_of_tables().unwrap().get(0).unwrap()),
        "not done"
    );
}

#[test]
fn progress_two_maximum_ratings_publish_checked_and_keep_hand_edits() {
    let text = "# student\ncode = 'IZP'\ntitle = 'Intro'\n[[items]]\nid = 'project'\nsection = 'week'\ntitle = 'Project'\nrating = 7 # inactive\ndone = false\n[[items.subtasks]]\ntitle = 'First'\nrating = 9223372036854775807 # keep\ndone = true\n[[items.subtasks]]\ntitle = 'Second'\nrating = 9223372036854775807\ndone = false\n";
    let fixture = Fixture::new(text);
    let (mut doc, bytes) = manifest::load(&fixture.0).unwrap();
    let stats = manifest::refresh_progress(&mut doc).unwrap();
    assert_eq!(
        stats.to_string(),
        "[#####     ] 50% rated 9223372036854775807/18446744073709551614; unrated 0"
    );
    manifest::replace_checked(&fixture.0, &bytes, &doc).unwrap();
    let saved = fs::read_to_string(&fixture.0).unwrap();
    assert!(saved.starts_with("# student\ncode = 'IZP'\ntitle = 'Intro'\nprogress = \"[#####     ] 50%\"\nunrated = 0\n"), "{saved}");
    assert!(
        saved.contains("rating = 9223372036854775807 # keep\ndone = true")
            && saved.contains("rating = 7 # inactive")
    );
    assert!(saved.contains("progress = \"[#####     ] 50%\""));
    assert_eq!(
        manifest::refresh_progress(&mut doc).unwrap().to_string(),
        stats.to_string()
    );
    assert_eq!(fs::read_to_string(&fixture.0).unwrap(), doc.to_string());
}

#[test]
fn progress_rejects_unsafe_nested_path_before_refreshing_stale_bars() {
    let text = "code = 'IZP'\ntitle = 'Intro'\nprogress = 'old' # keep\n[[items]]\nid = 'one'\ntitle = 'Project'\ndone = false\n[[items.subtasks]]\ntitle = 'Read'\nrating = 0\ndone = true\npath = '../outside.md'\n";
    let fixture = Fixture::new(text);
    assert!(manifest::load(&fixture.0).is_err());
    assert_eq!(fs::read(&fixture.0).unwrap(), text.as_bytes());
}
