use fit_progress_tracker::import::{
    FileReference, Source,
    browser::{BrowserOptions, BrowserSession},
    http::{Limits, MoodleSession, OwnedStage, course_target, verify_course_document},
};
use std::path::Path;
mod support;

#[test]
#[ignore = "opens a dedicated Chrome window; requires student VUT SSO participation"]
fn should_prove_real_ial_session() {
    let target = course_target("https://moodle.vut.cz/course/view.php?id=302503").unwrap();
    let file=FileReference{source:Source{id:"moodle:https://moodle.vut.cz:course:302503:cm:712821:file:https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf".into(),url:"https://moodle.vut.cz/pluginfile.php/1372005/mod_folder/content/0/01_2026_Uvod_a_slozitost.pdf?forcedownload=1".into()},owner_id:"moodle:https://moodle.vut.cz:course:302503:cm:712821".into(),label:"IAL lecture PDF".into()};
    let mut browser = BrowserSession::login(&BrowserOptions {
        executable: None,
        start_url: target.url.clone(),
    })
    .unwrap();
    let profile = browser.profile_path().to_owned();
    let mut stage = OwnedStage::new(Path::new("/tmp/opencode")).unwrap();
    let stage_path = stage.root().to_owned();
    let result = (|| {
        let jar = browser.cookies_for(&[
            target.url.clone(),
            reqwest::Url::parse(&file.source.url).unwrap(),
        ])?;
        let session = MoodleSession::new(jar)?;
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let page = session.page(&target.url).await?;
            verify_course_document(&page, &target)?;
            println!("course=verified");
            let downloaded = session
                .download(&file, &mut stage, &Limits::new(1, 512)?)
                .await?;
            assert!(
                std::fs::read(downloaded.path())
                    .unwrap()
                    .starts_with(b"%PDF-")
            );
            println!(
                "pdf_bytes={} protected={} protection_warning={}",
                downloaded.bytes(),
                downloaded.protected_moodle(),
                downloaded.protection_warning().is_some()
            );
            if !downloaded.protected_moodle() {
                return Err(fit_progress_tracker::import::http::LiveError {
                    stage: "protection",
                    code: "not-proven",
                });
            }
            Ok(())
        })
    })();
    let stage_cleanup = stage.cleanup();
    let browser_cleanup = browser.cleanup();
    assert!(stage_cleanup.is_ok(), "stage cleanup failed");
    assert!(browser_cleanup.is_ok(), "browser cleanup failed");
    assert!(!stage_path.exists());
    assert!(!profile.exists());
    println!("cleanup=complete");
    if let Err(e) = result {
        panic!("{e}");
    }
}

fn validate_local_links(root: &Path) {
    for (path, bytes) in support::snapshot(root) {
        if !path.ends_with(".md") {
            continue;
        }
        let text = String::from_utf8(bytes).unwrap();
        for tail in text.split("](").skip(1) {
            let target = tail.split(')').next().unwrap();
            if target.starts_with("http") || target.starts_with('#') {
                continue;
            }
            let (path_part, fragment) = target
                .split_once('#')
                .map(|(p, f)| (p, Some(f)))
                .unwrap_or((target, None));
            let mut bytes = Vec::new();
            let mut chars = path_part.bytes();
            while let Some(b) = chars.next() {
                if b == b'%' {
                    let a = (chars.next().unwrap() as char).to_digit(16).unwrap();
                    let b = (chars.next().unwrap() as char).to_digit(16).unwrap();
                    bytes.push((a * 16 + b) as u8);
                } else {
                    bytes.push(b);
                }
            }
            let resolved = root
                .join(&path)
                .parent()
                .unwrap()
                .join(String::from_utf8(bytes).unwrap())
                .canonicalize()
                .unwrap();
            assert!(resolved.starts_with(root.canonicalize().unwrap()));
            assert!(resolved.is_file());
            if let Some(fragment) = fragment {
                if resolved.extension().is_some_and(|e| e == "md") {
                    assert!(
                        std::fs::read_to_string(resolved)
                            .unwrap()
                            .contains(&format!("id=\"{fragment}\""))
                    );
                }
            }
        }
    }
}
fn actual_import(root: &Path, destination: &Path, number: u8) {
    println!("Real IAL import {number}/3: complete SSO in the new dedicated Chrome window.");
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args([
            "--root",
            root.to_str().unwrap(),
            "import-moodle",
            "--url",
            "https://moodle.vut.cz/course/view.php?id=302503",
            "--destination",
            destination.to_str().unwrap(),
            "--depth",
            "1",
        ])
        .env("TMPDIR", "/tmp/opencode")
        .output()
        .unwrap();
    if !output.status.success() {
        panic!(
            "live import failed: {}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.contains("protected_published="));
    assert!(!stdout.contains("protected_published=0 "));
    assert!(stdout.contains("failures=0"));
}
#[test]
#[ignore = "requires three fresh student SSO logins; imports only an owned temporary subject"]
fn should_import_and_reimport_real_ial() {
    let dir = support::FixtureDir::new();
    let destination = dir.0.join("IAL-subject");
    actual_import(&dir.0, &destination, 1);
    use fit_progress_tracker::storage::manifest;
    let path = destination.join("IAL.toml");
    let (mut doc, _) = manifest::load(&path).unwrap();
    let root_id = doc["moodle"]["root_artifact_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let note = doc["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|a| a["id"].as_str() == Some(&root_id))
        .unwrap()["path"]
        .as_str()
        .unwrap()
        .to_owned();
    let annotation = format!(
        "{}\n\nPersonal acceptance annotation.\n",
        std::fs::read_to_string(destination.join(&note)).unwrap()
    );
    std::fs::write(destination.join(&note), annotation.as_bytes()).unwrap();
    let item = doc["items"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
        .find(|i| i["kind"].as_str() == Some("file"))
        .unwrap();
    let id = item["id"].as_str().unwrap().to_owned();
    let section = item["section"].as_str().unwrap().to_owned();
    item["personal_tag"] = toml_edit::value("acceptance");
    manifest::rate(&mut doc, &id, 7).unwrap();
    manifest::add_subtask(&mut doc, &section, &id, "Read material", Some(7)).unwrap();
    manifest::toggle_done(&mut doc, &id).unwrap();
    let manual =
        manifest::add_item(&mut doc, &section, "task", "Personal local task", None).unwrap();
    manifest::refresh_progress(&mut doc).unwrap();
    std::fs::write(
        &path,
        doc.to_string()
            .replace("rating = 7", "rating = 7 # personal complexity"),
    )
    .unwrap();
    actual_import(&dir.0, &destination, 2);
    assert_eq!(
        std::fs::read(destination.join(&note)).unwrap(),
        annotation.as_bytes()
    );
    let (doc, _) = manifest::load(&path).unwrap();
    let item = doc["items"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|i| i["id"].as_str() == Some(&id))
        .unwrap();
    assert_eq!(item["rating"].as_integer(), Some(7));
    assert_eq!(item["personal_tag"].as_str(), Some("acceptance"));
    assert!(
        item["subtasks"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .any(|t| t["title"].as_str() == Some("Read material"))
    );
    assert!(doc.to_string().contains("# personal complexity"));
    assert!(
        doc["items"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .any(|i| i["id"].as_str() == Some(&manual))
    );
    let pdf = doc["artifacts"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .find(|a| {
            a["source_url"]
                .as_str()
                .is_some_and(|u| u.contains("01_2026_Uvod_a_slozitost.pdf"))
                && a.get("path").is_some()
        })
        .unwrap()["path"]
        .as_str()
        .unwrap()
        .to_owned();
    let original = std::fs::read(destination.join(&pdf)).unwrap();
    assert!(original.starts_with(b"%PDF-"));
    std::fs::remove_file(destination.join(&pdf)).unwrap();
    actual_import(&dir.0, &destination, 3);
    assert_eq!(std::fs::read(destination.join(&pdf)).unwrap(), original);
    assert_eq!(
        std::fs::read(destination.join(&note)).unwrap(),
        annotation.as_bytes()
    );
    validate_local_links(&destination);
    let (doc, _) = manifest::load(&path).unwrap();
    let items = doc["items"].as_array_of_tables().unwrap();
    let mut sources = std::collections::HashSet::new();
    for item in items {
        if let Some(source) = item.get("source_id").and_then(toml_edit::Item::as_str) {
            assert!(sources.insert(source));
        }
    }
    println!("Real live subject verified: {}", destination.display());
    println!(
        "manual state/comments/annotations retained; deleted PDF restored; local targets valid"
    );
    std::mem::forget(dir);
}

#[test]
#[ignore = "requires one fresh student SSO login; selects IAL into an owned temporary summer semester"]
fn should_select_real_ial_into_active_local_semester() {
    use std::io::{Read, Write};
    let dir = support::FixtureDir::new();
    let semester = dir.0.join("2026-2027/summer");
    std::fs::create_dir_all(&semester).unwrap();
    println!(
        "Final picker check: complete SSO in the new Chrome window; the harness selects the current winter term and IAL."
    );
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args([
            "--root",
            dir.0.to_str().unwrap(),
            "import-moodle",
            "--live",
            "select",
            "--semester",
            "2026-2027/summer",
        ])
        .env("TMPDIR", "/tmp/opencode")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = child.stdout.take().unwrap();
    let mut errors = child.stderr.take().unwrap();
    let stderr = std::thread::spawn(move || {
        let mut bytes = vec![];
        errors.read_to_end(&mut bytes).unwrap();
        bytes
    });
    let mut text = Vec::new();
    let mut stage = 0;
    let mut byte = [0];
    while output.read(&mut byte).unwrap() > 0 {
        text.push(byte[0]);
        assert!(text.len() < 1024 * 1024);
        let value = String::from_utf8_lossy(&text);
        if stage == 0 && value.ends_with("Choose Moodle term: ") {
            let index = value
                .lines()
                .find_map(|l| {
                    let (n, title) = l.split_once(". ")?;
                    if title.contains("Zimní") && title.contains("2026/2027") {
                        n.parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .expect("current winter source term is listed");
            writeln!(input, "{index}").unwrap();
            input.flush().unwrap();
            text.clear();
            stage = 1;
        } else if stage == 1 && value.ends_with("Choose one course: ") {
            let index = value
                .lines()
                .find_map(|l| {
                    let (n, title) = l.split_once(". ")?;
                    if title.contains("[IAL]") {
                        n.parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .expect("IAL is listed in selected term");
            writeln!(input, "{index}").unwrap();
            input.flush().unwrap();
            text.clear();
            stage = 2;
        }
    }
    drop(input);
    let status = child.wait().unwrap();
    let errors = stderr.join().unwrap();
    assert!(
        status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&text),
        String::from_utf8_lossy(&errors)
    );
    assert_eq!(stage, 2);
    assert!(!dir.0.join(".fpt.toml").exists());
    let folders: Vec<_> = std::fs::read_dir(&semester)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(folders.len(), 1);
    assert!(
        folders[0]
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("IAL-")
    );
    let (doc, _) =
        fit_progress_tracker::storage::manifest::load(&folders[0].join("IAL.toml")).unwrap();
    assert_eq!(doc["code"].as_str(), Some("IAL"));
    validate_local_links(&folders[0]);
    println!("Real picker verified: {}", folders[0].display());
    println!("one IAL course; source winter/local summer mismatch preserved; no preference write");
    std::mem::forget(dir);
}
