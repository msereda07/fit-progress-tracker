use crate::storage::{manifest, workspace};
use std::fs;
use std::path::{Path, PathBuf};

const HELP: &str = "Commands: create-subject --semester YEAR/TERM --code CODE --title TITLE; list-semesters; list-subjects --semester YEAR/TERM; list-sections --semester YEAR/TERM --subject CODE; list-items --semester YEAR/TERM --subject CODE. Optional global --root PATH (default: cwd).";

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
        workspace::safe_path(&entry.path())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        for file in fs::read_dir(entry.path()).map_err(|e| e.to_string())? {
            let file = file.map_err(|e| e.to_string())?;
            if file.path().extension().is_some_and(|ext| ext == "toml") {
                workspace::safe_path(&file.path())?;
                found.push(file.path());
            }
        }
    }
    found.sort();
    Ok(found)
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
    let command = args.first().map(String::as_str).unwrap_or("--help");
    if command == "--help" || args.get(1).is_some_and(|s| s == "--help") {
        println!("{HELP}");
        return Ok(());
    }
    let options = flags(&args[1..])?;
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
                let (doc, _) = manifest::load(&path)?;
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
                    workspace::safe_path(&year.path())?;
                    if !year.file_type().map_err(|e| e.to_string())?.is_dir() {
                        continue;
                    }
                    for term in ["winter", "summer"] {
                        let label = format!("{}/{term}", year.file_name().to_string_lossy());
                        if workspace::semester_parts(&label).is_ok()
                            && year.path().join(term).is_dir()
                        {
                            workspace::safe_path(&year.path().join(term))?;
                            println!("{label}");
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
                let (doc, _) = manifest::load(&path)?;
                let code = doc
                    .get("code")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("{}: missing code", path.display()))?;
                let title = doc
                    .get("title")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| format!("{}: missing title", path.display()))?;
                println!("{code} {title}");
            }
        }
        "list-items" | "list-sections" => {
            allowed(&options, &["--semester", "--subject"])?;
            semester(
                &root,
                options.get("--semester").ok_or("missing --semester")?,
            )?;
            workspace::code(options.get("--subject").ok_or("missing --subject")?)?;
            return Err(format!("{command} is not implemented yet"));
        }
        _ => return Err(format!("unknown command: {command}\n{HELP}")),
    }
    Ok(())
}
