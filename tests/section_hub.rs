mod support;
use fit_progress_tracker::import::import_saved;
use fit_progress_tracker::storage::manifest;
use std::fs;
use std::path::Path;
use support::*;

const HUB: &str = "Přednášky/Přednášky.md";

fn percent_decode(s: &str) -> String {
    let mut out = Vec::new();
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let hi = (bytes.next().unwrap() as char).to_digit(16).unwrap();
            let lo = (bytes.next().unwrap() as char).to_digit(16).unwrap();
            out.push((hi * 16 + lo) as u8);
        } else {
            out.push(b);
        }
    }
    String::from_utf8(out).unwrap()
}
/// Relative Markdown link targets of `note` (a subject-relative path).
fn targets(root: &Path, note: &str) -> Vec<String> {
    let text = fs::read_to_string(root.join(note)).unwrap();
    text.split("](")
        .skip(1)
        .map(|after| after.split(')').next().unwrap())
        .filter(|t| !t.starts_with("http") && !t.starts_with('#'))
        .map(|t| percent_decode(t.split('#').next().unwrap()))
        .collect()
}
fn resolve(root: &Path, note: &str, target: &str) -> std::path::PathBuf {
    let mut path = root.join(note);
    path.pop();
    for part in target.split('/') {
        match part {
            ".." => {
                path.pop();
            }
            part => path.push(part),
        }
    }
    path
}
fn imported() -> (FixtureDir, FixtureDir) {
    let input = collection();
    let out = FixtureDir::new();
    import_saved(&input.0.join("course.html"), &out.0, None).unwrap();
    (input, out)
}
fn item_ids(root: &Path) -> Vec<String> {
    let (doc, _) = manifest::load(&root.join("IAL.toml")).unwrap();
    doc["items"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn hub_should_link_course_note_items_and_attachments_in_source_order() {
    let (_input, out) = imported();
    let text = fs::read_to_string(out.0.join(HUB)).unwrap();
    assert!(text.starts_with("# Přednášky\n"), "{text}");
    assert!(text.contains("## Linked materials"));
    assert!(text.ends_with("\n## Moje poznámky\n"), "{text}");
    let links = targets(&out.0, HUB);
    assert_eq!(links[0], "../IAL.md", "{text}");
    for link in &links {
        assert!(resolve(&out.0, HUB, link).is_file(), "{link} in\n{text}");
    }
    let position = |needle: &str| {
        links
            .iter()
            .position(|l| l.ends_with(needle))
            .unwrap_or_else(|| panic!("{needle} not linked in\n{text}"))
    };
    let note = position("Prezentace k přednáškám/index.md");
    let pdfs = [
        "01_2026_Uvod_a_slozitost.pdf",
        "02_2026_ADT_seznamy.pdf",
        "03_2026_Zasobnik_fronta.pdf",
    ]
    .map(position);
    assert!(note < pdfs[0] && pdfs[0] < pdfs[1] && pdfs[1] < pdfs[2]);
    let root = fs::read_to_string(out.0.join("IAL.md")).unwrap();
    assert!(root.contains("](P%C5%99edn%C3%A1%C5%A1ky/P%C5%99edn%C3%A1%C5%A1ky.md)"));
    assert!(
        targets(&out.0, "IAL.md")
            .iter()
            .any(|l| l == "Přednášky/Přednášky.md")
    );
    for hub in ["Domácí úlohy/Domácí úlohy.md", "Úvod/Úvod.md"] {
        assert!(out.0.join(hub).is_file(), "{hub}");
    }
}

#[test]
fn hubs_should_not_add_progress_items() {
    let (_input, out) = imported();
    let (doc, _) = manifest::load(&out.0.join("IAL.toml")).unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    assert_eq!(items.len(), 4);
    assert!(items.iter().all(|t| {
        t.get("path")
            .and_then(|p| p.as_str())
            .is_none_or(|p| !p.ends_with("/Přednášky.md"))
    }));
    let hub = doc["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|a| a.get("path").and_then(|p| p.as_str()) == Some(HUB))
        .unwrap();
    assert!(hub.get("work_item_id").is_none());
    assert_eq!(hub["status"].as_str(), Some("generated"));
}

#[test]
fn unchanged_reimport_should_write_nothing() {
    let (input, out) = imported();
    let before = snapshot(&out.0);
    import_saved(&input.0.join("course.html"), &out.0, None).unwrap();
    assert_eq!(snapshot(&out.0), before);
}

#[test]
fn edited_hub_should_be_kept_and_reviewed_when_generated_content_changes() {
    let (input, out) = imported();
    let ids = item_ids(&out.0);
    let hub = out.0.join(HUB);
    let mut edited = fs::read_to_string(&hub).unwrap();
    edited.push_str("\nMoje vlastní poznámka.\n");
    fs::write(&hub, &edited).unwrap();
    let before = snapshot(&out.0);
    import_saved(&input.0.join("course.html"), &out.0, None).unwrap();
    assert_eq!(
        snapshot(&out.0),
        before,
        "unchanged source must not touch the hub"
    );

    input.write(
        "course.html",
        include_str!("fixtures/moodle/ial-course.html")
            .replace("Prezentace k přednáškám", "Prezentace přednášek"),
    );
    import_saved(&input.0.join("course.html"), &out.0, None).unwrap();
    assert_eq!(fs::read_to_string(&hub).unwrap(), edited);
    let (doc, _) = manifest::load(&out.0.join("IAL.toml")).unwrap();
    let artifact = doc["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|a| {
            a["owner_source_id"]
                .as_str()
                .is_some_and(|o| o.ends_with(":cm:hub-141188"))
        })
        .unwrap();
    let review = artifact["reviews"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(review["kind"].as_str(), Some("conflict"));
    assert_eq!(review["state"].as_str(), Some("pending"));
    let incoming = out.0.join(review["incoming_path"].as_str().unwrap());
    assert!(
        fs::read_to_string(incoming)
            .unwrap()
            .contains("Prezentace přednášek")
    );
    assert_eq!(item_ids(&out.0), ids);
}
