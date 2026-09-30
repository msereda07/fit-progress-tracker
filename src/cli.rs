use crate::storage::{discovery, manifest, workspace};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const HELP: &str = r#"Commands:
  create-subject --semester YEAR/TERM --code CODE --title TITLE
  list-semesters
  list-subjects --semester YEAR/TERM
  add-section --semester YEAR/TERM --subject CODE --title TITLE
  list-sections --semester YEAR/TERM --subject CODE
  add --semester YEAR/TERM --subject CODE --section ID --kind note|task --title TITLE
  add-subtask --semester YEAR/TERM --subject CODE --section ID --item ID|TITLE/PATH|1.2 --title TITLE [--rating 1..10]
  register --semester YEAR/TERM --subject CODE --section ID --path RELATIVE --title TITLE
  list-items --semester YEAR/TERM --subject CODE
  rate --semester YEAR/TERM --subject CODE [--section ID] --item ID|TITLE/PATH|1.2 --rating 1..10
  done --semester YEAR/TERM --subject CODE [--section ID] --item ID|TITLE/PATH|1.2
  semester YEAR/TERM  (interactive shell)
  exit                (interactive shell)
  help, --help

Options:
  --root PATH  Workspace directory (default: current directory)
  --semester   Defaults to the last selected semester when omitted
  --section    Required for numbered paths; disambiguates titles between sections

Run without a command to enter the interactive shell. Shell commands accept
double-quoted arguments and escaped quotes (\"). add, rate, and done prompt
for missing values in the shell; one-shot commands require all values."#;

fn shell_words(line: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quoted = false;
    let mut started = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' if quoted && chars.peek() == Some(&'"') => {
                word.push(chars.next().unwrap());
            }
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    words.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            c => {
                word.push(c);
                started = true;
            }
        }
    }
    if quoted {
        return Err("unterminated double quote".into());
    }
    if started {
        words.push(word);
    }
    Ok(words)
}

fn fill_shell_options(args: &mut Vec<String>) -> Result<bool, String> {
    let required: &[&str] = match args.first().map(String::as_str) {
        Some("add") => &["--subject", "--section", "--kind", "--title"],
        Some("add-subtask") => &["--subject", "--section", "--item", "--title"],
        Some("rate") => &["--subject", "--item", "--rating"],
        Some("done") => &["--subject", "--item"],
        _ => return Ok(true),
    };
    let missing = {
        let options = flags(&args[1..])?;
        required
            .iter()
            .filter(|name| !options.contains_key(**name))
            .copied()
            .collect::<Vec<_>>()
    };
    for name in missing {
        let Some(input) = prompt(name)? else {
            return Ok(false);
        };
        args.extend([name.to_owned(), input]);
    }
    Ok(true)
}

fn flags(args: &[String]) -> Result<std::collections::HashMap<&str, &str>, String> {
    let mut options = std::collections::HashMap::new();
    let mut pairs = args.chunks_exact(2);
    for pair in &mut pairs {
        if !pair[0].starts_with("--")
            || options.insert(pair[0].as_str(), pair[1].as_str()).is_some()
        {
            return Err("invalid or repeated option".into());
        }
    }
    if !pairs.remainder().is_empty() {
        return Err("option requires a value".into());
    }
    Ok(options)
}

fn allowed(options: &std::collections::HashMap<&str, &str>, names: &[&str]) -> Result<(), String> {
    if options.keys().any(|key| !names.contains(key)) {
        return Err("unknown option".into());
    }
    Ok(())
}

fn semester(root: &Path, input: &str) -> Result<PathBuf, String> {
    let (year, term) = workspace::semester_parts(input)?;
    let path = root.join(year).join(term);
    workspace::safe_path(&path)?;
    Ok(path)
}

fn subject_manifests(dir: &Path) -> Result<Vec<PathBuf>, String> {
    workspace::safe_path(dir)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some((code, _)) = name.split_once('-') else {
            continue;
        };
        if workspace::code(code).is_err() {
            continue;
        }
        workspace::safe_path(&entry.path())?;
        for file in fs::read_dir(entry.path()).map_err(|e| e.to_string())? {
            let file = file.map_err(|e| e.to_string())?;
            if file.file_name() == format!("{code}.toml").as_str() {
                workspace::safe_path(&file.path())?;
                found.push(file.path());
            }
        }
    }
    found.sort();
    Ok(found)
}

fn load_subject(path: &Path) -> Result<(toml_edit::DocumentMut, Vec<u8>), String> {
    let (doc, bytes) = manifest::load(path)?;
    let folder = path
        .parent()
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy();
    let (code, _) = folder.split_once('-').unwrap(); // filtered by subject_manifests
    if doc.get("code").and_then(|v| v.as_str()) != Some(code) {
        return Err(format!("{}: code must match {code}", path.display()));
    }
    Ok((doc, bytes))
}

fn save_progress(
    path: &Path,
    doc: &mut toml_edit::DocumentMut,
    original: &[u8],
) -> Result<manifest::Progress, String> {
    let stats = manifest::refresh_progress(doc)?;
    if doc.to_string().as_bytes() != original {
        manifest::replace_checked(path, original, doc)?;
    }
    Ok(stats)
}

fn selected_manifest(
    root: &Path,
    options: &std::collections::HashMap<&str, &str>,
) -> Result<PathBuf, String> {
    let dir = semester(root, options.get("--semester").ok_or("missing --semester")?)?;
    let code = options.get("--subject").ok_or("missing --subject")?;
    workspace::code(code)?;
    let mut selected = None;
    for path in subject_manifests(&dir)? {
        let (doc, _) = load_subject(&path)?;
        if doc.get("code").and_then(|v| v.as_str()) == Some(code) {
            if selected.replace(path).is_some() {
                return Err(format!("duplicate subject code: {code}"));
            }
        }
    }
    selected.ok_or_else(|| format!("subject not found: {code}"))
}

pub fn run(args: impl IntoIterator<Item = String>) -> Result<(), String> {
    let mut args = args.into_iter().collect::<Vec<_>>();
    let root = if args.first().is_some_and(|s| s == "--root") {
        if args.len() < 2 {
            return Err("--root requires a path".into());
        }
        let path = PathBuf::from(&args[1]);
        args.drain(0..2);
        path
    } else {
        std::env::current_dir().map_err(|e| e.to_string())?
    };
    workspace::safe_path(&root)?;
    if args.is_empty() {
        return shell(&root);
    }
    dispatch(&root, &args, None)
}

fn prompt(label: &str) -> Result<Option<String>, String> {
    print!("{label}: ");
    io::stdout().flush().map_err(|e| e.to_string())?;
    let mut line = String::new();
    if io::stdin()
        .read_line(&mut line)
        .map_err(|e| e.to_string())?
        == 0
    {
        return Ok(None);
    }
    Ok(Some(line.trim().to_owned()))
}

fn shell(root: &Path) -> Result<(), String> {
    println!("Available semesters:");
    dispatch(root, &["list-semesters".into()], None)?;
    let saved = workspace::last_semester(root)?;
    let mut active = loop {
        let label = match &saved {
            Some(s) => format!("Semester [{s}] (Enter to confirm)"),
            None => "Semester YEAR/TERM".to_owned(),
        };
        let Some(input) = prompt(&label)? else {
            return Ok(());
        };
        let selected = if input.is_empty() {
            saved.as_deref().unwrap_or("")
        } else {
            &input
        };
        match workspace::save_semester(root, selected) {
            Ok(()) => break selected.to_owned(),
            Err(e) => eprintln!("{e}"),
        }
    };
    println!("Active semester: {active}. Type --help for commands.");
    while let Some(line) = prompt("fit")? {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line == "exit" {
            break;
        }
        if let Some(input) = line.strip_prefix("semester ") {
            match workspace::save_semester(root, input.trim()) {
                Ok(()) => {
                    active = input.trim().to_owned();
                    println!("Active semester: {active}");
                }
                Err(e) => eprintln!("{e}"),
            }
            continue;
        }
        let mut args = match shell_words(line) {
            Ok(args) => args,
            Err(e) => {
                eprintln!("{e}");
                continue;
            }
        };
        match fill_shell_options(&mut args) {
            Ok(true) => (),
            Ok(false) => break,
            Err(e) => {
                eprintln!("{e}");
                continue;
            }
        }
        if let Err(e) = dispatch(root, &args, Some(&active)) {
            eprintln!("{e}");
        }
    }
    Ok(())
}

fn dispatch(root: &Path, args: &[String], active: Option<&str>) -> Result<(), String> {
    let command = args.first().map(String::as_str).unwrap_or("--help");
    if matches!(command, "help" | "--help") || args.get(1).is_some_and(|s| s == "--help") {
        println!("{HELP}");
        return Ok(());
    }
    let mut resolved = args.to_vec();
    let options = flags(&resolved[1..])?;
    if !matches!(command, "list-semesters") && !options.contains_key("--semester") {
        // Explicit flags bypass malformed saved preference; defaults use only validated state.
        let fallback = if let Some(active) = active {
            Some(active.to_owned())
        } else {
            workspace::last_semester(root)?
        };
        if let Some(fallback) = fallback {
            resolved.extend(["--semester".to_owned(), fallback]);
        }
    }
    let options = flags(&resolved[1..])?;
    execute(root, command, &options)
}

fn execute(
    root: &Path,
    command: &str,
    options: &std::collections::HashMap<&str, &str>,
) -> Result<(), String> {
    match command {
        "create-subject" => {
            allowed(&options, &["--semester", "--code", "--title"])?;
            let dir = semester(
                &root,
                options.get("--semester").ok_or("missing --semester")?,
            )?;
            let code = options.get("--code").ok_or("missing --code")?;
            workspace::code(code)?;
            let title = options.get("--title").ok_or("missing --title")?;
            let slug = workspace::slug(title)?;
            for path in subject_manifests(&dir)? {
                let (doc, _) = load_subject(&path)?;
                if doc.get("code").and_then(|v| v.as_str()) == Some(code)
                    || path
                        .file_name()
                        .is_some_and(|name| name.to_string_lossy() == format!("{code}.toml"))
                {
                    return Err(format!("subject code already exists: {code}"));
                }
            }
            let subject = dir.join(format!("{code}-{slug}"));
            workspace::safe_path(&subject)?;
            if subject.exists() {
                return Err(format!(
                    "subject path already exists: {}",
                    subject.display()
                ));
            }
            workspace::ensure_dir(&subject)?;
            let path = subject.join(format!("{code}.toml"));
            manifest::publish_new(&path, &manifest::new_subject(code, title))?;
            println!("{}", path.display());
        }
        "list-semesters" => {
            allowed(&options, &[])?;
            if root.exists() {
                for year in fs::read_dir(&root).map_err(|e| e.to_string())? {
                    let year = year.map_err(|e| e.to_string())?;
                    let year_name = year.file_name();
                    let label = format!("{}/winter", year_name.to_string_lossy());
                    if workspace::semester_parts(&label).is_err()
                        || !year.file_type().map_err(|e| e.to_string())?.is_dir()
                    {
                        continue;
                    }
                    workspace::safe_path(&year.path())?;
                    for term in ["winter", "summer"] {
                        let path = year.path().join(term);
                        if fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir()) {
                            workspace::safe_path(&path)?;
                            println!("{}/{term}", year_name.to_string_lossy());
                        }
                    }
                }
            }
        }
        "list-subjects" => {
            allowed(&options, &["--semester"])?;
            let dir = semester(
                &root,
                options.get("--semester").ok_or("missing --semester")?,
            )?;
            for path in subject_manifests(&dir)? {
                let (mut doc, _) = load_subject(&path)?;
                let stats = manifest::refresh_progress(&mut doc)?;
                let code = doc
                    .get("code")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("{}: missing code", path.display()))?;
                let title = doc
                    .get("title")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("{}: missing title", path.display()))?;
                println!("{code} {title} {stats}");
            }
        }
        "add-section" | "add" | "add-subtask" | "register" | "list-items" | "list-sections"
        | "rate" | "done" => {
            let names: &[&str] = match command {
                "add-section" => &["--semester", "--subject", "--title"],
                "add" => &["--semester", "--subject", "--title", "--section", "--kind"],
                "add-subtask" => &[
                    "--semester",
                    "--subject",
                    "--section",
                    "--item",
                    "--title",
                    "--rating",
                ],
                "register" => &["--semester", "--subject", "--title", "--section", "--path"],
                "rate" => &["--semester", "--subject", "--section", "--item", "--rating"],
                "done" => &["--semester", "--subject", "--section", "--item"],
                _ => &["--semester", "--subject"],
            };
            allowed(&options, names)?;
            let path = selected_manifest(&root, &options)?;
            let (mut doc, original) = load_subject(&path)?;
            match command {
                "add-section" => {
                    let title = options.get("--title").ok_or("missing --title")?;
                    let id = manifest::add_section(&mut doc, title)?;
                    save_progress(&path, &mut doc, &original)?;
                    println!("{id}");
                }
                "list-sections" => {
                    let stats = save_progress(&path, &mut doc, &original)?;
                    for entry in manifest::entries(&doc, "sections")?.iter() {
                        println!(
                            "{} {}",
                            manifest::field(entry, "id")?,
                            manifest::field(entry, "title")?
                        );
                    }
                    println!("{} {stats}", options["--subject"]);
                }
                "add" => {
                    let section = options.get("--section").ok_or("missing --section")?;
                    let kind = options.get("--kind").ok_or("missing --kind")?;
                    if !matches!(*kind, "note" | "task") {
                        return Err("--kind must be note or task".into());
                    }
                    let title = options.get("--title").ok_or("missing --title")?;
                    let filename = if *kind == "note" {
                        Some(format!(
                            "{}.md",
                            workspace::slug(title)?.to_ascii_lowercase()
                        ))
                    } else {
                        None
                    };
                    let id =
                        manifest::add_item(&mut doc, section, kind, title, filename.as_deref())?;
                    let note = filename
                        .as_ref()
                        .map(|name| path.parent().unwrap().join(name));
                    let initial = format!("# {title}\n");
                    if let Some(note) = &note {
                        workspace::safe_path(note)?;
                        let mut file = OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .open(note)
                            .map_err(|e| format!("{}: {e}", note.display()))?;
                        if let Err(e) = file
                            .write_all(initial.as_bytes())
                            .and_then(|_| file.sync_all())
                        {
                            if fs::read(note).is_ok_and(|bytes| bytes == initial.as_bytes()) {
                                if fs::remove_file(note).is_err() {
                                    return Err(format!(
                                        "{}: {e}; recover note at {}",
                                        note.display(),
                                        note.display()
                                    ));
                                }
                            } else {
                                return Err(format!(
                                    "{}: {e}; recover note at {}",
                                    note.display(),
                                    note.display()
                                ));
                            }
                            return Err(format!("{}: {e}", note.display()));
                        }
                    }
                    if let Err(e) = save_progress(&path, &mut doc, &original) {
                        if let Some(note) = &note {
                            if fs::read(note).is_ok_and(|bytes| bytes == initial.as_bytes()) {
                                if fs::remove_file(note).is_err() {
                                    return Err(format!("{e}; recover note at {}", note.display()));
                                }
                            } else {
                                return Err(format!("{e}; recover note at {}", note.display()));
                            }
                        }
                        return Err(e);
                    }
                    println!("{id}");
                }
                "add-subtask" => {
                    let section = options.get("--section").ok_or("missing --section")?;
                    let item = options.get("--item").ok_or("missing --item")?;
                    let title = options.get("--title").ok_or("missing --title")?;
                    let rating = options
                        .get("--rating")
                        .map(|input| {
                            let weight = input
                                .parse::<i64>()
                                .map_err(|_| "--rating must be an integer from 1 to 10")?;
                            if !(1..=10).contains(&weight)
                                || !input.bytes().all(|c| c.is_ascii_digit())
                            {
                                return Err("--rating must be an integer from 1 to 10");
                            }
                            Ok(weight)
                        })
                        .transpose()?;
                    manifest::add_subtask(&mut doc, section, item, title, rating)?;
                    let stats = save_progress(&path, &mut doc, &original)?;
                    println!("{item}/{title}");
                    println!("{} {stats}", options["--subject"]);
                }
                "register" => {
                    let relative = options.get("--path").ok_or("missing --path")?;
                    let file = discovery::relative_file(path.parent().unwrap(), relative)?;
                    if !fs::metadata(&file)
                        .map_err(|e| format!("{}: {e}", file.display()))?
                        .is_file()
                    {
                        return Err(format!("not a regular file: {}", file.display()));
                    }
                    if file == path {
                        return Err("cannot register subject manifest".into());
                    }
                    let id = manifest::add_item(
                        &mut doc,
                        options.get("--section").ok_or("missing --section")?,
                        "note",
                        options.get("--title").ok_or("missing --title")?,
                        Some(relative),
                    )?;
                    save_progress(&path, &mut doc, &original)?;
                    println!("{id}");
                }
                "list-items" => {
                    let (statuses, untracked) = discovery::statuses(path.parent().unwrap(), &doc)?;
                    for entry in manifest::entries(&doc, "items")?.iter() {
                        for key in ["section", "kind", "title"] {
                            manifest::field(entry, key)?;
                        }
                    }
                    let stats = save_progress(&path, &mut doc, &original)?;
                    let mut numbers = std::collections::HashMap::<&str, usize>::new();
                    for (entry, status) in manifest::entries(&doc, "items")?.iter().zip(statuses) {
                        let section = manifest::field(entry, "section")?;
                        let number = numbers.entry(section).or_default();
                        *number += 1;
                        println!(
                            "{} {} {} {} {status} rating={} done={} state={} number={}{}",
                            manifest::field(entry, "id")?,
                            section,
                            manifest::field(entry, "kind")?,
                            manifest::field(entry, "title")?,
                            manifest::rating(entry)?
                                .map_or_else(|| "unrated".into(), |n| n.to_string()),
                            entry.get("done").and_then(|v| v.as_bool()).unwrap_or(false),
                            manifest::completion_state(entry),
                            number,
                            entry
                                .get("progress")
                                .and_then(toml_edit::Item::as_str)
                                .map_or_else(String::new, |bar| format!(" progress={bar}"))
                        );
                        if let Some(children) = entry
                            .get("subtasks")
                            .and_then(toml_edit::Item::as_array_of_tables)
                        {
                            list_children(
                                children,
                                manifest::field(entry, "title")?,
                                &number.to_string(),
                            )?;
                        }
                    }
                    for relative in untracked {
                        println!("UNTRACKED {relative}");
                    }
                    println!("{} {stats}", options["--subject"]);
                }
                "rate" => {
                    let item = options.get("--item").ok_or("missing --item")?;
                    let input = options.get("--rating").ok_or("missing --rating")?;
                    let rating: i64 = input
                        .parse()
                        .map_err(|_| "--rating must be an integer from 1 to 10")?;
                    if !(1..=10).contains(&rating) || !input.bytes().all(|c| c.is_ascii_digit()) {
                        return Err("--rating must be an integer from 1 to 10".into());
                    }
                    manifest::rate_target(
                        &mut doc,
                        options.get("--section").copied(),
                        item,
                        rating,
                    )?;
                    let stats = save_progress(&path, &mut doc, &original)?;
                    println!("{item} rating={rating}");
                    println!("{} {stats}", options["--subject"]);
                }
                "done" => {
                    let item = options.get("--item").ok_or("missing --item")?;
                    let done =
                        manifest::toggle_target(&mut doc, options.get("--section").copied(), item)?;
                    let stats = save_progress(&path, &mut doc, &original)?;
                    println!("{item} done={done}");
                    println!("{} {stats}", options["--subject"]);
                }
                _ => unreachable!(),
            }
        }
        _ => return Err(format!("unknown command: {command}\n{HELP}")),
    }
    Ok(())
}

fn list_children(
    children: &toml_edit::ArrayOfTables,
    path: &str,
    number: &str,
) -> Result<(), String> {
    for (index, child) in children.iter().enumerate() {
        let title = manifest::field(child, "title")?;
        let full_path = format!("{path}/{title}");
        let child_number = format!("{number}.{}", index + 1);
        println!(
            "  {child_number} {full_path} FILELESS rating={} done={} state={}{}",
            manifest::rating(child)?.map_or_else(|| "unrated".into(), |n| n.to_string()),
            child
                .get("done")
                .and_then(toml_edit::Item::as_bool)
                .unwrap_or(false),
            manifest::completion_state(child),
            child
                .get("progress")
                .and_then(toml_edit::Item::as_str)
                .map_or_else(String::new, |bar| format!(" progress={bar}"))
        );
        if let Some(nested) = child
            .get("subtasks")
            .and_then(toml_edit::Item::as_array_of_tables)
        {
            list_children(nested, &full_path, &child_number)?;
        }
    }
    Ok(())
}
