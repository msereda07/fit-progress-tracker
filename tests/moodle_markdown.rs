mod support;
use fit_progress_tracker::import::{LinkMap, markdown::*, moodle::read_saved_course};
use support::*;
#[test]
fn render_should_encode_destinations_from_each_note() {
    let target = "Přednášky/Prezentace k přednáškám/a (1)#%.pdf";
    assert_eq!(
        relative_link("IAL.md", target, None).unwrap(),
        "P%C5%99edn%C3%A1%C5%A1ky/Prezentace%20k%20p%C5%99edn%C3%A1%C5%A1k%C3%A1m/a%20%281%29%23%25.pdf"
    );
    assert_eq!(
        relative_link("Přednášky/Prezentace k přednáškám/index.md", target, None).unwrap(),
        "a%20%281%29%23%25.pdf"
    );
    assert_eq!(
        relative_link("Přednášky/index.md", "IAL-2.md", Some("cm-712826")).unwrap(),
        "../IAL-2.md#cm-712826"
    );
    assert!(relative_link("IAL.md", "../escape.pdf", None).is_err());
}
#[test]
fn render_should_keep_content_and_remove_chrome() {
    let dir = collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let md = render_course(&c, "IAL.md", &LinkMap::new()).unwrap();
    assert!(
        md.lines().any(|l| l
            .strip_prefix("1.")
            .is_some_and(|s| s.trim_start().starts_with("Organizační informace"))),
        "{md}"
    );
    assert!(md.contains("12. Grafové algoritmy"));
    assert!(md.contains("*Půlsemestrální zkouška.*"));
    assert!(md.contains("STUDIS"));
    assert!(md.contains("https://www.youtube.com/playlist?list=PLZ_Q5Euh9Kd8"));
    assert!(!md.contains("Vybrat aktivitu"));
    assert!(!md.contains("iframe"));
    let detail = render_activity(
        &c.sections[1].activities[0],
        "Přednášky/index.md",
        &LinkMap::new(),
    )
    .unwrap();
    assert!(detail.contains("Asymptotická"));
    assert!(detail.contains("03_2026_Zasobnik_fronta.pdf"));
    assert!(!detail.contains("Stáhnout složku"));
}
#[test]
fn render_should_localize_verified_maps_and_drop_unsafe_links() {
    let mut map = LinkMap::new();
    map.insert(
        "https://moodle.vut.cz/pluginfile.php/a.pdf".into(),
        "Přednášky/a.pdf".into(),
    );
    let html = "<p>Čtěte <em>pozorně</em>: <a href='https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1'>pdf</a><script>bad</script><span class='sr-only'>hidden</span><a href='javascript:evil()'>plain</a><a href='https://example.com/?token=secret'>secret link</a></p>";
    let md = fragment(html, "https://moodle.vut.cz/", "IAL.md", &map).unwrap();
    assert!(md.contains("[pdf](P%C5%99edn%C3%A1%C5%A1ky/a.pdf)"), "{md}");
    assert!(md.contains("*pozorně*"));
    for bad in ["javascript", "secret", "hidden", "bad"] {
        assert!(!md.contains(bad), "{md}");
    }
}
#[test]
fn match_should_use_activity_context_and_preserve_unreferenced_files() {
    let dir = collection();
    dir.write(
        "Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf",
        b"mine",
    );
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.is_empty(), "{d:?}");
    assert_eq!(map.len(), 6);
    assert!(map.values().all(|p| !p.contains("Opora")));
    dir.write(
        "Přednášky/Prezentace k přednáškám/duplicate/01_2026_Uvod_a_slozitost.pdf",
        b"different",
    );
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.iter().any(|d| d.code == "ambiguous-local-file"));
    assert!(map.keys().all(|u| !u.contains("01_")));
}
#[test]
fn render_should_keep_cycle_edges_online_and_localize_acyclic_edges() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let root = c.source.url.clone();
    c.sections[1].activities[0]
        .detail_html
        .as_mut()
        .unwrap()
        .push_str(&format!("<a href='{root}'>course</a>"));
    let (blocked, d) = cycle_source_links(&c).unwrap();
    assert!(!d.is_empty());
    let target = c.sections[1].activities[0].source.url.clone();
    assert!(blocked[&root].contains(&target));
    assert!(blocked[&target].contains(&root));
    let mut map = LinkMap::new();
    map.insert(target.clone(), "activity.md".into());
    map.insert(
        c.sections[2].activities[1].source.url.clone(),
        "assignment.md".into(),
    );
    for key in &blocked[&root] {
        map.remove(key);
    }
    let md = render_course(&c, "IAL.md", &map).unwrap();
    assert!(md.contains(&target));
    assert!(md.contains("assignment.md"));
}
#[test]
fn render_should_keep_nested_numbered_headings_out_of_topic_lists() {
    let md = fragment(
        "<div><div><h3>1. domácí úloha</h3></div></div>",
        "https://moodle.vut.cz/",
        "IAL.md",
        &LinkMap::new(),
    )
    .unwrap();
    assert!(md.starts_with("### "), "{md}");
    assert!(!md.contains("1. 1."));
}
#[test]
fn match_should_disambiguate_folder_listing_subpaths() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/download/c201/Makefile",
        b"first",
    );
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/download/c203/Makefile",
        b"second",
    );
    let a = &mut c.sections[2].activities[1];
    a.files.push(fit_progress_tracker::import::FileReference {
        source: fit_progress_tracker::import::Source {
            id: format!("{}:file:make", a.source.id),
            url: "https://moodle.vut.cz/pluginfile.php/1372010/mod_folder/content/0/c201/Makefile"
                .into(),
        },
        owner_id: a.source.id.clone(),
        label: "Makefile".into(),
    });
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.is_empty(), "{d:?}");
    assert!(map.values().any(|p| p.ends_with("download/c201/Makefile")));
}
#[test]
fn match_should_keep_external_same_basename_link_online() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let a = &mut c.sections[1].activities[0];
    a.files.push(fit_progress_tracker::import::FileReference {
        source: fit_progress_tracker::import::Source {
            id: format!("{}:file:external", a.source.id),
            url: "https://external.example/01_2026_Uvod_a_slozitost.pdf".into(),
        },
        owner_id: a.source.id.clone(),
        label: "external".into(),
    });
    let (map, _) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(!map.contains_key("https://external.example/01_2026_Uvod_a_slozitost.pdf"));
}
#[test]
fn render_should_only_localize_fragments_to_emitted_activity_anchor() {
    let dir = collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let a = &c.sections[1].activities[0];
    let mut map = LinkMap::new();
    map.insert(a.source.url.clone(), "activity.md".into());
    let html = format!(
        "<a href='{}#module-712821'>known</a><a href='{}#module-999'>unknown</a>",
        a.source.url, a.source.url
    );
    let md = fragment(&html, &c.source.url, "IAL.md", &map).unwrap();
    assert!(md.contains("activity.md#cm-712821"));
    assert!(md.contains("#module-999"));
    let detail = render_activity(a, "activity.md", &map).unwrap();
    assert!(detail.contains("id=\"cm-712821\""));
}
