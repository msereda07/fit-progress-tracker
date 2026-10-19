use crate::import::sink::{Console, Sink, count_event, phase_event};
use crate::storage::{discovery, manifest, workspace};
use serde_json::{Value as Json, json};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

const HELP: &str = r#"Commands:
  import-moodle --html PATH --destination SUBJECT_DIR [--code CODE]
  import-moodle --url HTTPS_COURSE_URL --destination SUBJECT_DIR [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE]
  import-moodle --live select [--semester YEAR/TERM] [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE]
  import-web --url PUBLIC_COURSE_URL --destination SUBJECT_DIR [--code CODE] [--title TITLE] [--depth N] [--max-file-mib N]
  import-web --destination SUBJECT_DIR [--depth N] [--max-file-mib N]  (refresh recorded web sources)
  links --semester YEAR/TERM --subject CODE  (links in imported notes not yet stored locally)
  import-links --semester YEAR/TERM --subject CODE --urls "URL URL..." [--max-file-mib N]
  --json --session-stdin session-check [--url HTTPS_COURSE_URL] [--file MOODLE_FILE_URL]
  --json --session-stdin moodle-courses [--semester YEAR/TERM]
  --json --session-stdin check-moodle --url HTTPS_COURSE_URL [--destination SUBJECT_DIR] [--code CODE] [--depth N]
  --json --session-stdin import-moodle --url HTTPS_COURSE_URL --destination SUBJECT_DIR [--code CODE] [--depth N] [--max-file-mib N]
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
  done --semester YEAR/TERM --subject CODE [--section ID] --item ID|TITLE/PATH|1.2 [--set true|false]
  project-notes --semester YEAR/TERM --subject CODE  (write fpt_* frontmatter into .md notes)
  adopt --semester YEAR/TERM --folder RELATIVE_DIR [--code CODE --title TITLE]  (dry-run plan)
  adopt --semester YEAR/TERM --folder RELATIVE_DIR --apply --base-sha256 HASH|none [--code CODE --title TITLE]
  semester YEAR/TERM  (interactive shell)
  exit                (interactive shell)
  help, --help

Options:
  --root PATH  Workspace directory (default: current directory)
  --json       Print one JSON result object; one-shot commands only (not the shell,
               help or --live select). Place before the command.
  --events     With --json: print NDJSON progress events (phase, count, file) before the
               final result object and read stdin: a `cancel` line or EOF stops the run.
  --session-stdin  With --json: read Moodle cookies as one JSON line from stdin
               ({"v":1,"origin":"https://moodle.vut.cz","cookies":[...]}; cookies may
               also hold www.fit.vut.cz ones for FIT website files); with --events,
               cancel lines follow it. Never pass cookies as arguments or environment.
  --semester   Defaults to the last selected semester when omitted
  --section    Required for numbered paths; disambiguates titles between sections

Run without a command to enter the interactive shell. Shell commands accept
double-quoted arguments and escaped quotes (\"). add, rate, and done prompt
for missing values in the shell; one-shot commands require all values.
Saved import is offline. Live import opens a temporary Chrome window for VUT SSO;
close that window to cancel. Depth defaults to 1; file limit defaults to 512 MiB.
Failed or incomplete live imports retain usable output and return non-success.
Explicit destinations bypass semester preferences and can use any folder name.
--live select chooses one Moodle course into the active local semester without
changing preferences. Standard study commands still discover CODE-title folders.
import-web fetches public (non-Moodle) course pages without logging in. It crawls
same-site pages up to --depth, saves them as Markdown under web/ and downloads
linked course files; off-site links and files behind a login stay links. It
adds to an existing subject manifest (Moodle-imported or not) or creates one
with --code. Re-running it refreshes without overwriting local edits or progress.
import-links fetches picked links into the folder and section of the note that
links them: a page becomes <Title>/index.md with every file it links beside it, a
file is downloaded there. A Moodle activity linked from the course root note goes
to its course section, titled as on the course page (an earlier copy in "Additional
sources" moves there once); other root-note links go to "Additional sources".
Later import-moodle and import-web runs re-fetch them. Page files behind a separate
login stay links and are not listed by links again; their page retries them. With
--json --session-stdin, Moodle links use the piped Moodle session and FIT website
links its www.fit.vut.cz cookies; other links are always fetched anonymously."#;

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
        workspace::safe_path(&entry.path())?;
        let mut candidates = Vec::new();
        for file in fs::read_dir(entry.path()).map_err(|e| e.to_string())? {
            let file = file.map_err(|e| e.to_string())?;
            let path = file.path();
            let is_subject = path.extension().is_some_and(|ext| ext == "toml")
                && path
                    .file_stem()
                    .is_some_and(|stem| workspace::code(&stem.to_string_lossy()).is_ok());
            if is_subject {
                workspace::safe_path(&path)?;
                candidates.push(path);
            }
        }
        candidates.sort();
        if candidates.len() > 1 {
            return Err(format!(
                "multiple subject manifests in {}: {} and {}",
                entry.path().display(),
                candidates[0].display(),
                candidates[1].display()
            ));
        }
        found.extend(candidates);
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
    let code = path
        .file_stem()
        .ok_or_else(|| format!("{}: invalid manifest name", path.display()))?
        .to_string_lossy();
    if let Some((prefix, _)) = folder.split_once('-')
        && workspace::code(prefix).is_ok()
        && prefix != code
    {
        return Err(format!(
            "{}: folder code {prefix} must match manifest {code}",
            path.display()
        ));
    }
    let code = code.as_ref();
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

/// Command output: text lines print immediately; JSON mode collects one result object.
struct Out {
    json: bool,
    result: Json,
    warnings: Vec<Json>,
    /// `--json --events`: progress events go to stdout ahead of the envelope.
    events: bool,
    stop: Arc<AtomicBool>,
    /// `--session-stdin`: the first stdin line is the Moodle cookie payload.
    session_stdin: bool,
}

impl Out {
    fn new(json: bool) -> Self {
        Self {
            json,
            result: Json::Null,
            warnings: Vec::new(),
            events: false,
            stop: Arc::new(AtomicBool::new(false)),
            session_stdin: false,
        }
    }

    /// Reads the payload line, then hands the rest of stdin to the cancel watcher.
    fn session_payload(
        &mut self,
        command: &str,
    ) -> Result<crate::import::session::SessionPayload, String> {
        if !self.session_stdin {
            return Err(format!("--session-stdin is required for {command}"));
        }
        let payload = crate::import::session::read_payload(&mut io::stdin().lock())?;
        if self.events {
            watch_stdin(self.stop.clone());
        }
        Ok(payload)
    }

    fn line(&self, text: impl std::fmt::Display) {
        if !self.json {
            println!("{text}");
        }
    }

    fn push_warning(&mut self, code: &str, message: &str) {
        self.warnings
            .push(json!({"source_id": "", "code": code, "message": message}));
    }

    fn diagnostics(&mut self, diagnostics: &[crate::import::Diagnostic], echo_text: bool) {
        for d in diagnostics {
            if self.json {
                self.warnings.push(json!({
                    "source_id": d.source_id,
                    "code": d.code,
                    "message": d.message,
                }));
            } else if echo_text {
                eprintln!("{} [{}]: {}", d.source_id, d.code, d.message);
            }
        }
    }
}

/// Live-import lines: terminal text as before, or envelope warnings in JSON mode.
impl Sink for Out {
    fn notice(&mut self, code: &'static str, message: &str) -> io::Result<()> {
        if self.json {
            self.push_warning(code, message);
            Ok(())
        } else {
            Console.notice(code, message)
        }
    }

    fn warning(&mut self, code: &'static str, message: &str) {
        if self.json {
            self.push_warning(code, message);
        } else {
            Console.warning(code, message);
        }
    }

    /// `report_import` already records report diagnostics as warnings in JSON mode.
    fn echo_diagnostic(&mut self, diagnostic: &crate::import::Diagnostic) {
        if !self.json {
            Console.echo_diagnostic(diagnostic);
        }
    }

    fn event(&mut self, event: Json) {
        if self.events {
            let mut stdout = io::stdout().lock();
            let _ = writeln!(stdout, "{event}").and_then(|()| stdout.flush());
        }
    }

    fn cancelled(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
}

/// Sets `stop` on a `cancel` line or EOF. Only started for `--json --events`.
fn watch_stdin(stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut line = String::new();
        loop {
            line.clear();
            match io::stdin().lock().read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) if line.trim() == "cancel" => break,
                Ok(_) => {}
            }
        }
        stop.store(true, Ordering::SeqCst);
    });
}

fn json_command(args: &[String]) -> Result<(), String> {
    let interactive = match args.first().map(String::as_str) {
        None | Some("help" | "--help") => true,
        Some("import-moodle") => args.iter().any(|a| a == "--live"),
        _ => false,
    } || args.get(1).is_some_and(|s| s == "--help");
    if interactive {
        return Err(
            "--json requires a one-shot command; the shell, help and --live select are interactive"
                .into(),
        );
    }
    Ok(())
}

/// Machine-readable class of a CLI error message; unknown messages are `failed`.
fn error_code(message: &str) -> &'static str {
    if message.contains("import: cancelled") || message.contains("adopt: cancelled") {
        "cancelled"
    } else if message.contains("changed since read; retry") {
        "conflict"
    } else if message.contains("partial live import retained")
        || message.contains("partial web import retained")
    {
        "partial"
    } else if [
        "session: expired",
        "session: login-or-error-page",
        "cookies: missing-moodle-cookies",
    ]
    .iter()
    .any(|m| message.contains(m))
    {
        "auth_expired"
    } else if message.starts_with("--")
        || message.starts_with("missing --")
        || message.starts_with("unknown command:")
        || matches!(
            message,
            "invalid or repeated option" | "option requires a value" | "unknown option"
        )
    {
        "usage"
    } else {
        "failed"
    }
}

fn abs(path: &Path) -> Result<String, String> {
    std::path::absolute(path)
        .map(|p| p.display().to_string())
        .map_err(|e| format!("{}: {e}", path.display()))
}

fn subject_json(path: &Path, doc: &toml_edit::DocumentMut) -> Result<Json, String> {
    Ok(json!({
        "code": doc.get("code").and_then(toml_edit::Item::as_str),
        "title": doc.get("title").and_then(toml_edit::Item::as_str),
        "manifest": abs(path)?,
        "folder": abs(path.parent().ok_or("manifest has no parent")?)?,
        "last_local_update": doc
            .get("sync")
            .and_then(|s| s.get("last_local_update"))
            .and_then(toml_edit::Item::as_str),
    }))
}

fn sections_json(doc: &toml_edit::DocumentMut) -> Result<Vec<Json>, String> {
    manifest::entries(doc, "sections")?
        .iter()
        .map(|s| {
            Ok(json!({
                "id": manifest::field(s, "id")?,
                "title": manifest::field(s, "title")?,
                "path": s.get("path").and_then(toml_edit::Item::as_str),
                "source_url": s.get("source_url").and_then(toml_edit::Item::as_str),
            }))
        })
        .collect()
}

fn attachments_json(doc: &toml_edit::DocumentMut, id: &str) -> Vec<Json> {
    let text = |t: &toml_edit::Table, key: &str| {
        t.get(key)
            .and_then(toml_edit::Item::as_str)
            .map(str::to_owned)
    };
    doc.get("artifacts")
        .and_then(toml_edit::Item::as_array_of_tables)
        .into_iter()
        .flat_map(|a| a.iter())
        .filter(|a| a.get("work_item_id").and_then(toml_edit::Item::as_str) == Some(id))
        .map(|a| {
            let pending = a
                .get("reviews")
                .and_then(toml_edit::Item::as_array_of_tables)
                .map_or(0, |r| {
                    r.iter()
                        .filter(|r| {
                            r.get("state").and_then(toml_edit::Item::as_str) == Some("pending")
                        })
                        .count()
                });
            json!({
                "id": text(a, "id"),
                "path": text(a, "path"),
                "source_url": text(a, "source_url"),
                "status": text(a, "status"),
                "diagnostic": text(a, "diagnostic"),
                "pending_reviews": pending,
            })
        })
        .collect()
}

/// One item node; `status` is present only for root items. `address` is the
/// `--item` title path, absent when a title on the path contains '/'.
fn item_json(
    doc: &toml_edit::DocumentMut,
    entry: &toml_edit::Table,
    section: &str,
    status: Option<&str>,
    address: Option<String>,
    number: String,
    inherited: bool,
) -> Result<Json, String> {
    let root = status.is_some();
    let text = |key: &str| entry.get(key).and_then(toml_edit::Item::as_str);
    let children = entry
        .get("subtasks")
        .and_then(toml_edit::Item::as_array_of_tables)
        .filter(|c| !c.is_empty());
    let mut subtasks = Vec::new();
    if let Some(children) = children {
        let inherit = manifest::completes_children(entry, inherited);
        for (index, child) in children.iter().enumerate() {
            let title = manifest::field(child, "title")?;
            let child_address = address
                .as_deref()
                .filter(|_| !title.contains('/'))
                .map(|a| format!("{a}/{title}"));
            let child_number = format!("{number}.{}", index + 1);
            subtasks.push(item_json(
                doc,
                child,
                section,
                None,
                child_address,
                child_number,
                inherit,
            )?);
        }
    }
    let progress = match children {
        Some(_) => manifest::subtree_progress(entry, inherited)?.to_json()?,
        None => Json::Null,
    };
    let id = if root {
        Some(manifest::field(entry, "id")?)
    } else {
        None
    };
    Ok(json!({
        "id": id,
        "address": address,
        "number": number,
        "section": section,
        "kind": if root { text("kind") } else { None },
        "title": manifest::field(entry, "title")?,
        "path": text("path"),
        "companions": if root {
            entry
                .get("companions")
                .and_then(toml_edit::Item::as_array)
                .map(|a| a.iter().filter_map(toml_edit::Value::as_str).collect())
                .unwrap_or_else(Vec::<&str>::new)
        } else {
            Vec::new()
        },
        "status": status,
        "rating": manifest::rating(entry)?,
        "done": entry.get("done").and_then(toml_edit::Item::as_bool).unwrap_or(false),
        "state": manifest::completion_state(entry),
        "progress": progress,
        "source_url": if root { text("source_url") } else { None },
        "attachments": id.map_or_else(Vec::new, |id| attachments_json(doc, id)),
        "subtasks": subtasks,
    }))
}

fn report_import(
    out: &mut Out,
    report: &crate::import::ImportReport,
    mode: &str,
) -> Result<(), String> {
    out.line(format!(
        "{} ({mode}; {} work items)",
        report.manifest.display(),
        report.work_items
    ));
    if let Some(note) = &report.root_note {
        out.line(format!("Markdown: {note}"));
    }
    out.result = json!({
        "manifest": abs(&report.manifest)?,
        "root_note": report.root_note,
        "work_items": report.work_items,
        "mode": mode,
        "organisation": report.organisation.iter().map(|c| json!({
            "source_id": c.source_id,
            "work_item_id": c.work_item_id,
            "title": c.title,
            "reason": c.reason,
        })).collect::<Vec<_>>(),
    });
    out.diagnostics(&report.diagnostics, mode == "offline");
    Ok(())
}

pub fn run(args: impl IntoIterator<Item = String>) -> ExitCode {
    let mut args = args.into_iter().collect::<Vec<_>>();
    let mut root = None;
    let mut json = false;
    let mut events = false;
    let mut session_stdin = false;
    let parsed = loop {
        match args.first().map(String::as_str) {
            Some("--root") if root.is_none() => {
                if args.len() < 2 {
                    break Err("--root requires a path".to_owned());
                }
                root = Some(PathBuf::from(&args[1]));
                args.drain(0..2);
            }
            Some("--json") if !json => {
                json = true;
                args.remove(0);
            }
            Some("--events") if !events => {
                events = true;
                args.remove(0);
            }
            Some("--session-stdin") if !session_stdin => {
                session_stdin = true;
                args.remove(0);
            }
            _ => break Ok(()),
        }
    };
    let parsed = parsed.and_then(|()| {
        if events && !json {
            return Err("--events requires --json".to_owned());
        }
        if session_stdin && !json {
            return Err("--session-stdin requires --json".to_owned());
        }
        if session_stdin
            && !matches!(
                args.first().map(String::as_str),
                Some(
                    "session-check"
                        | "moodle-courses"
                        | "check-moodle"
                        | "import-moodle"
                        | "import-links"
                )
            )
        {
            return Err(
                "--session-stdin supports only session-check, moodle-courses, check-moodle, import-moodle --url and import-links"
                    .to_owned(),
            );
        }
        Ok(())
    });
    let mut out = Out::new(json);
    out.session_stdin = session_stdin;
    if events && parsed.is_ok() {
        out.events = true;
        // Session commands start the watcher after reading their payload line.
        if !session_stdin {
            watch_stdin(out.stop.clone());
        }
    }
    let outcome = parsed.and_then(|()| {
        let root = match root {
            Some(root) => root,
            None => std::env::current_dir().map_err(|e| e.to_string())?,
        };
        workspace::safe_path(&root)?;
        if json {
            json_command(&args)?;
        } else if args.is_empty() {
            return shell(&root);
        }
        dispatch(&root, &args, None, &mut out)
    });
    if json {
        let command = args.first().map_or("", String::as_str);
        let envelope = match &outcome {
            Ok(()) => json!({
                "v": 1, "ok": true, "command": command,
                "result": out.result, "warnings": out.warnings,
            }),
            Err(e) => json!({
                "v": 1, "ok": false, "command": command,
                "error": {"code": error_code(e), "message": e},
                "warnings": out.warnings,
            }),
        };
        println!("{envelope}");
    } else if let Err(e) = &outcome {
        eprintln!("{e}");
    }
    if outcome.is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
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
    dispatch(root, &["list-semesters".into()], None, &mut Out::new(false))?;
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
        if let Err(e) = dispatch(root, &args, Some(&active), &mut Out::new(false)) {
            eprintln!("{e}");
        }
    }
    Ok(())
}

fn dispatch(
    root: &Path,
    args: &[String],
    active: Option<&str>,
    out: &mut Out,
) -> Result<(), String> {
    let command = args.first().map(String::as_str).unwrap_or("--help");
    if matches!(command, "help" | "--help") || args.get(1).is_some_and(|s| s == "--help") {
        println!("{HELP}");
        return Ok(());
    }
    let mut resolved = args.to_vec();
    if command == "adopt" {
        resolved = expand_switches(&resolved);
    }
    let options = flags(&resolved[1..])?;
    if (!matches!(
        command,
        "list-semesters" | "import-moodle" | "import-web" | "session-check" | "check-moodle"
    ) || (command == "import-moodle" && options.get("--live") == Some(&"select")))
        && !options.contains_key("--semester")
    {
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
    execute(root, command, &options, out)
}

/// `--apply` is a bare switch; rewrite it to `--apply true` so `flags` keeps option pairs.
fn expand_switches(args: &[String]) -> Vec<String> {
    let mut expanded = vec![args[0].clone()];
    let mut i = 1;
    while i < args.len() {
        expanded.push(args[i].clone());
        if args[i] == "--apply" && args.get(i + 1).is_none_or(|next| next.starts_with("--")) {
            expanded.push("true".into());
            i += 1;
        } else {
            expanded.extend(args.get(i + 1).cloned());
            i += 2;
        }
    }
    expanded
}

fn execute(
    root: &Path,
    command: &str,
    options: &std::collections::HashMap<&str, &str>,
    out: &mut Out,
) -> Result<(), String> {
    match command {
        "import-moodle" if out.session_stdin => {
            if ["--html", "--live", "--browser"]
                .iter()
                .any(|k| options.contains_key(k))
                || !options.contains_key("--url")
            {
                return Err(
                    "--session-stdin requires import-moodle --url without --browser".into(),
                );
            }
            allowed(
                options,
                &[
                    "--url",
                    "--destination",
                    "--depth",
                    "--max-file-mib",
                    "--code",
                ],
            )?;
            let limits = live_limits(options)?;
            let destination = Path::new(
                options
                    .get("--destination")
                    .ok_or("missing --destination")?,
            );
            let payload = out.session_payload(command)?;
            let report = crate::import::session::import_course(
                &payload,
                options["--url"],
                destination,
                options.get("--code").copied(),
                &limits,
                out,
            )?;
            report_import(out, &report, "live")?;
        }
        "import-web" => {
            allowed(
                options,
                &[
                    "--url",
                    "--destination",
                    "--code",
                    "--title",
                    "--depth",
                    "--max-file-mib",
                ],
            )?;
            let limits = live_limits(options)?;
            let destination = Path::new(
                options
                    .get("--destination")
                    .ok_or("missing --destination")?,
            );
            let urls: Vec<&str> = options.get("--url").copied().into_iter().collect();
            let report = crate::import::web::run(
                &urls,
                destination,
                options.get("--code").copied(),
                options.get("--title").copied(),
                &limits,
                out,
            )?;
            report_import(out, &report, "web")?;
        }
        "links" => {
            allowed(options, &["--semester", "--subject"])?;
            let path = selected_manifest(root, options)?;
            let notes = crate::import::web::unresolved_links(&path)?;
            for note in &notes {
                out.line(format!("{} ({})", note.title, note.path));
                for link in &note.links {
                    let status = link.status.as_deref().map(|s| format!(", {s}")).unwrap_or_default();
                    out.line(format!("  [{}{status}] {} {}", link.kind, link.label, link.url));
                }
            }
            out.result = json!({
                "manifest": abs(&path)?,
                "notes": notes.iter().map(|n| json!({
                    "path": n.path,
                    "title": n.title,
                    "links": n.links.iter().map(|l| json!({
                        "url": l.url,
                        "label": l.label,
                        "kind": l.kind,
                        "origin": l.origin,
                        "status": l.status,
                        "diagnostic": l.diagnostic,
                    })).collect::<Vec<_>>(),
                })).collect::<Vec<_>>(),
            });
        }
        "import-links" => {
            allowed(options, &["--semester", "--subject", "--urls", "--max-file-mib"])?;
            let path = selected_manifest(root, options)?;
            let urls: Vec<&str> = options
                .get("--urls")
                .ok_or("missing --urls")?
                .split_whitespace()
                .collect();
            let limits = live_limits(options)?;
            let (jar, fit) = if out.session_stdin {
                let payload = out.session_payload(command)?;
                let mut roots = vec![reqwest::Url::parse("https://moodle.vut.cz/").unwrap()];
                roots.extend(
                    urls.iter()
                        .filter_map(|u| reqwest::Url::parse(u).ok())
                        .filter(|u| u.host_str() == Some("moodle.vut.cz")),
                );
                (Some(payload.jar(&roots)?), Some(payload.fit_jar()?))
            } else {
                (None, None)
            };
            let report = crate::import::web::import_links(
                &urls,
                path.parent().ok_or("manifest has no parent")?,
                jar,
                fit,
                &limits,
                out,
            )?;
            report_import(out, &report, "links")?;
        }
        "session-check" => {
            allowed(options, &["--url", "--file"])?;
            let limits = live_limits(options)?;
            let payload = out.session_payload(command)?;
            out.result = crate::import::session::session_check(
                &payload,
                options.get("--url").copied(),
                options.get("--file").copied(),
                &limits,
            )?;
        }
        "moodle-courses" => {
            allowed(options, &["--semester"])?;
            let dir = options
                .get("--semester")
                .map(|s| semester(root, s))
                .transpose()?;
            let payload = out.session_payload(command)?;
            let terms = crate::import::session::list_courses(&payload)?;
            let mut result = Vec::new();
            for term in &terms {
                let mut courses = Vec::new();
                for course in &term.courses {
                    let (mut destination, mut manifest) = (None, None);
                    if let (Some(dir), Some(code)) = (&dir, &course.code) {
                        match selection_destination(dir, code, &course.title) {
                            Ok(path) => {
                                let toml = path.join(format!("{code}.toml"));
                                if toml.is_file() {
                                    manifest = Some(abs(&toml)?);
                                }
                                destination = Some(abs(&path)?);
                            }
                            Err(e) => out.push_warning(
                                "destination-unresolved",
                                &format!("{}: {e}", course.url),
                            ),
                        }
                    }
                    courses.push(json!({
                        "url": course.url,
                        "course_id": crate::import::moodle::endpoint_id(&course.url, "/course/view.php"),
                        "title": course.title,
                        "code": course.code,
                        "destination": destination,
                        "manifest": manifest,
                    }));
                }
                result.push(json!({"title": term.title, "courses": courses}));
            }
            out.result = json!({"semester": options.get("--semester"), "terms": result});
        }
        "check-moodle" => {
            allowed(options, &["--url", "--destination", "--code", "--depth"])?;
            let url = options.get("--url").ok_or("missing --url")?;
            let limits = live_limits(options)?;
            let payload = out.session_payload(command)?;
            let check = crate::import::session::check_course(
                &payload,
                url,
                options.get("--destination").map(Path::new),
                options.get("--code").copied(),
                &limits,
                out,
            )?;
            out.diagnostics(&check.diagnostics, false);
            out.result = check.result;
        }
        "import-moodle" => {
            if options.contains_key("--live") {
                allowed(
                    options,
                    &[
                        "--live",
                        "--semester",
                        "--browser",
                        "--depth",
                        "--max-file-mib",
                        "--code",
                    ],
                )?;
                if options.get("--live") != Some(&"select") {
                    return Err("--live must be select".into());
                }
                let dir = semester(root, options.get("--semester").ok_or("missing --semester")?)?;
                if !dir.is_dir() {
                    return Err("selected semester directory does not exist".into());
                }
                let limits = live_limits(options)?;
                if let Some(code) = options.get("--code") {
                    workspace::code(code)?;
                }
                let report = crate::import::live::run_selection(
                    options.get("--browser").map(Path::new),
                    &limits,
                    out,
                    |terms| {
                        for (i, term) in terms.iter().enumerate() {
                            println!("{}. {}", i + 1, term.title);
                        }
                        let term = choose_index("Choose Moodle term", terms.len())?;
                        for (i, course) in terms[term].courses.iter().enumerate() {
                            println!(
                                "{}. {} [{}]",
                                i + 1,
                                course.title,
                                course.code.as_deref().unwrap_or("?")
                            );
                        }
                        let course = &terms[term].courses
                            [choose_index("Choose one course", terms[term].courses.len())?];
                        let code = match (options.get("--code").copied(), course.code.as_deref()) {
                            (Some(a), Some(b)) if a != b => {
                                return Err("--code conflicts with selected course".into());
                            }
                            (Some(c), _) | (_, Some(c)) => c.to_owned(),
                            _ => {
                                let c = prompt("Course code")?.ok_or("selection cancelled")?;
                                workspace::code(&c)?;
                                c
                            }
                        };
                        let destination = selection_destination(&dir, &code, &course.title)?;
                        Ok((course.url.clone(), Some(code), destination))
                    },
                )?;
                report_import(out, &report, "live")?;
                return Ok(());
            }
            if options.contains_key("--html") && options.contains_key("--url") {
                return Err("--html and --url are mutually exclusive".into());
            }
            if let Some(url) = options.get("--url") {
                allowed(
                    options,
                    &[
                        "--url",
                        "--destination",
                        "--browser",
                        "--depth",
                        "--max-file-mib",
                        "--code",
                    ],
                )?;
                let limits = live_limits(options)?;
                let destination = Path::new(
                    options
                        .get("--destination")
                        .ok_or("missing --destination")?,
                );
                let report = crate::import::live::run_explicit(
                    url,
                    destination,
                    options.get("--browser").map(Path::new),
                    &limits,
                    options.get("--code").copied(),
                    out,
                )?;
                report_import(out, &report, "live")?;
                return Ok(());
            }
            allowed(options, &["--html", "--destination", "--code"])?;
            let report = crate::import::saved::import_saved_with_sink(
                Path::new(options.get("--html").ok_or("missing --html")?),
                Path::new(
                    options
                        .get("--destination")
                        .ok_or("missing --destination")?,
                ),
                options.get("--code").copied(),
                out,
            )?;
            out.event(count_event(
                "publish",
                report.work_items,
                Some(report.work_items),
            ));
            for change in &report.organisation {
                out.line(format!(
                    "organisation: {} ({})",
                    change.title, change.reason
                ));
            }
            report_import(out, &report, "offline")?;
        }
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
            out.line(path.display());
            out.result = json!({"manifest": abs(&path)?, "folder": abs(&subject)?});
        }
        "list-semesters" => {
            allowed(&options, &[])?;
            let mut semesters = Vec::new();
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
                            let semester = format!("{}/{term}", year_name.to_string_lossy());
                            out.line(&semester);
                            semesters.push(semester);
                        }
                    }
                }
            }
            out.result = json!({"semesters": semesters});
        }
        "list-subjects" => {
            allowed(&options, &["--semester"])?;
            let dir = semester(
                &root,
                options.get("--semester").ok_or("missing --semester")?,
            )?;
            let mut subjects = Vec::new();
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
                out.line(format!("{code} {title} {stats}"));
                let mut subject = subject_json(&path, &doc)?;
                subject["moodle_source_id"] = json!(
                    doc.get("moodle")
                        .and_then(|m| m.get("source_id"))
                        .and_then(toml_edit::Item::as_str)
                );
                subject["progress"] = stats.to_json()?;
                subjects.push(subject);
            }
            out.result = json!({"subjects": subjects});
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
                "done" => &["--semester", "--subject", "--section", "--item", "--set"],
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
                    out.line(&id);
                    out.result = json!({"id": id, "manifest": abs(&path)?});
                }
                "list-sections" => {
                    let stats = save_progress(&path, &mut doc, &original)?;
                    for entry in manifest::entries(&doc, "sections")?.iter() {
                        out.line(format!(
                            "{} {}",
                            manifest::field(entry, "id")?,
                            manifest::field(entry, "title")?
                        ));
                    }
                    out.line(format!("{} {stats}", options["--subject"]));
                    out.result = json!({
                        "sections": sections_json(&doc)?,
                        "progress": stats.to_json()?,
                    });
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
                    out.line(&id);
                    out.result = json!({
                        "id": id,
                        "note": note.as_deref().map(abs).transpose()?,
                        "manifest": abs(&path)?,
                    });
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
                    out.line(format!("{item}/{title}"));
                    out.line(format!("{} {stats}", options["--subject"]));
                    out.result = json!({
                        "address": format!("{item}/{title}"),
                        "progress": stats.to_json()?,
                        "manifest": abs(&path)?,
                    });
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
                    out.line(&id);
                    out.result = json!({"id": id, "manifest": abs(&path)?});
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
                    let mut items = Vec::new();
                    for (entry, status) in manifest::entries(&doc, "items")?.iter().zip(statuses) {
                        let section = manifest::field(entry, "section")?;
                        let number = numbers.entry(section).or_default();
                        *number += 1;
                        out.line(format!(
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
                        ));
                        if let Some(children) = entry
                            .get("subtasks")
                            .and_then(toml_edit::Item::as_array_of_tables)
                        {
                            list_children(
                                out,
                                children,
                                manifest::field(entry, "title")?,
                                &number.to_string(),
                            )?;
                        }
                        if out.json {
                            let id = manifest::field(entry, "id")?;
                            items.push(item_json(
                                &doc,
                                entry,
                                section,
                                Some(status),
                                Some(id.to_owned()),
                                number.to_string(),
                                false,
                            )?);
                        }
                    }
                    for relative in &untracked {
                        out.line(format!("UNTRACKED {relative}"));
                    }
                    out.line(format!("{} {stats}", options["--subject"]));
                    out.result = json!({
                        "subject": subject_json(&path, &doc)?,
                        "sections": sections_json(&doc)?,
                        "items": items,
                        "untracked": untracked,
                        "progress": stats.to_json()?,
                    });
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
                    out.line(format!("{item} rating={rating}"));
                    out.line(format!("{} {stats}", options["--subject"]));
                    out.result = json!({
                        "item": item,
                        "rating": rating,
                        "progress": stats.to_json()?,
                        "manifest": abs(&path)?,
                    });
                }
                "done" => {
                    let item = options.get("--item").ok_or("missing --item")?;
                    let section = options.get("--section").copied();
                    let done = match options.get("--set").copied() {
                        None => manifest::toggle_target(&mut doc, section, item)?,
                        Some("true") => manifest::set_done_target(&mut doc, section, item, true)?,
                        Some("false") => manifest::set_done_target(&mut doc, section, item, false)?,
                        Some(_) => return Err("--set must be true or false".into()),
                    };
                    let stats = save_progress(&path, &mut doc, &original)?;
                    out.line(format!("{item} done={done}"));
                    out.line(format!("{} {stats}", options["--subject"]));
                    out.result = json!({
                        "item": item,
                        "done": done,
                        "progress": stats.to_json()?,
                        "manifest": abs(&path)?,
                    });
                }
                _ => unreachable!(),
            }
        }
        "adopt" => {
            allowed(
                options,
                &[
                    "--semester",
                    "--folder",
                    "--apply",
                    "--base-sha256",
                    "--code",
                    "--title",
                ],
            )?;
            let request = crate::storage::adopt::Request {
                semester: options.get("--semester").ok_or("missing --semester")?,
                folder: options.get("--folder").ok_or("missing --folder")?,
                apply: options.get("--apply") == Some(&"true"),
                base_sha256: options.get("--base-sha256").copied(),
                code: options.get("--code").copied(),
                title: options.get("--title").copied(),
            };
            let result = crate::storage::adopt::run(root, &request, out)?;
            let count = |key: &str| result[key].as_array().map_or(0, Vec::len);
            out.line(format!(
                "{}: {} sections, {} items, {} skipped",
                result["mode"].as_str().unwrap_or(""),
                count("sections"),
                count("items"),
                count("skipped")
            ));
            out.result = result;
        }
        "project-notes" => {
            allowed(options, &["--semester", "--subject"])?;
            let path = selected_manifest(root, options)?;
            let (doc, _) = load_subject(&path)?;
            let report = crate::storage::projection::project(path.parent().unwrap(), &doc)?;
            for written in &report.written {
                out.line(format!("written {written}"));
            }
            let diagnostics = report
                .skipped
                .iter()
                .map(|(path, reason)| crate::import::Diagnostic {
                    source_id: path.clone(),
                    code: "projection-skipped",
                    message: format!("{path}: {reason}"),
                })
                .collect::<Vec<_>>();
            out.diagnostics(&diagnostics, true);
            out.line(format!(
                "{} written, {} unchanged, {} skipped",
                report.written.len(),
                report.unchanged,
                report.skipped.len()
            ));
            out.result = json!({
                "written": report.written,
                "unchanged": report.unchanged,
                "skipped": report.skipped.iter().map(|(path, reason)| json!({
                    "path": path,
                    "reason": reason,
                })).collect::<Vec<_>>(),
            });
        }
        _ => return Err(format!("unknown command: {command}\n{HELP}")),
    }
    Ok(())
}

fn live_limits(
    options: &std::collections::HashMap<&str, &str>,
) -> Result<crate::import::http::Limits, String> {
    fn number(input: &str, label: &str) -> Result<u64, String> {
        if input.is_empty() || !input.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("{label} must be a nonnegative integer"));
        }
        input.parse().map_err(|_| format!("{label} is too large"))
    }
    let depth = number(options.get("--depth").copied().unwrap_or("1"), "--depth")?;
    let depth = u32::try_from(depth).map_err(|_| "--depth is too large")?;
    crate::import::http::Limits::new(
        depth,
        number(
            options.get("--max-file-mib").copied().unwrap_or("512"),
            "--max-file-mib",
        )?,
    )
    .map_err(|e| e.to_string())
}
fn choose_index(label: &str, count: usize) -> Result<usize, String> {
    for _ in 0..20 {
        let value = prompt(label)?.ok_or("selection cancelled")?;
        if let Ok(index) = value.parse::<usize>() {
            if (1..=count).contains(&index) {
                return Ok(index - 1);
            }
        }
        eprintln!("Choose a number from 1 to {count}.");
    }
    Err("too many invalid selections".into())
}
fn selection_destination(dir: &Path, code: &str, title: &str) -> Result<PathBuf, String> {
    workspace::code(code)?;
    let mut matches = vec![];
    for path in subject_manifests(dir)? {
        let (doc, _) = load_subject(&path)?;
        if doc.get("code").and_then(toml_edit::Item::as_str) == Some(code) {
            matches.push(path.parent().unwrap().to_owned());
        }
    }
    if matches.len() > 1 {
        return Err(format!("duplicate subject code: {code}"));
    }
    if let Some(path) = matches.pop() {
        return Ok(path);
    }
    let base = title
        .rsplit_once('(')
        .filter(|_| title.ends_with(')'))
        .map(|(s, _)| s.trim())
        .unwrap_or(title);
    let mut ascii = String::new();
    for c in base.chars() {
        let letter = match c {
            'á' | 'ä' => 'a',
            'Á' | 'Ä' => 'A',
            'č' => 'c',
            'Č' => 'C',
            'ď' => 'd',
            'Ď' => 'D',
            'é' | 'ě' => 'e',
            'É' | 'Ě' => 'E',
            'í' => 'i',
            'Í' => 'I',
            'ň' => 'n',
            'Ň' => 'N',
            'ó' | 'ö' => 'o',
            'Ó' | 'Ö' => 'O',
            'ř' => 'r',
            'Ř' => 'R',
            'š' => 's',
            'Š' => 'S',
            'ť' => 't',
            'Ť' => 'T',
            'ú' | 'ů' | 'ü' => 'u',
            'Ú' | 'Ů' | 'Ü' => 'U',
            'ý' => 'y',
            'Ý' => 'Y',
            'ž' => 'z',
            'Ž' => 'Z',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        };
        if ascii.len() >= 120 {
            break;
        }
        ascii.push(letter);
    }
    let slug = workspace::slug(&ascii).unwrap_or_else(|_| code.into());
    let path = dir.join(format!("{code}-{slug}"));
    workspace::safe_path(&path)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::http::tests::{Server, reply, runtime, session};
    use crate::import::{
        http::{CourseTarget, Limits, OwnedStage},
        live::{collect_with, finish_collection},
    };
    #[test]
    fn should_classify_cli_errors_for_json_clients() {
        for (message, code) in [
            ("/w/IZP.toml changed since read; retry", "conflict"),
            (
                "partial live import retained at /w/IAL.toml; protected_published=1 failures=2",
                "partial",
            ),
            ("missing --semester", "usage"),
            ("--events requires --json", "usage"),
            ("--session-stdin: cookies: invalid-cookie", "usage"),
            ("cookies: missing-moodle-cookies", "auth_expired"),
            ("session: expired", "auth_expired"),
            ("session: login-or-error-page", "auth_expired"),
            ("import: cancelled", "cancelled"),
            ("import: cancelled; stage: cleanup", "cancelled"),
            ("--rating must be an integer from 1 to 10", "usage"),
            ("invalid or repeated option", "usage"),
            ("unknown command: x", "usage"),
            ("/w/IZP.toml: item a: done must be a Boolean", "failed"),
            ("subject not found: IZP", "failed"),
        ] {
            assert_eq!(error_code(message), code, "{message}");
        }
    }
    #[test]
    fn should_keep_active_destination_and_reuse_existing_subject_with_czech_title() {
        let dir = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let semester = dir.root().join("2026-2027/winter");
        workspace::ensure_dir(&semester).unwrap();
        let path = selection_destination(
            &semester,
            "IFJ",
            "Formální jazyky a překladače (IFJ 26/27Z)",
        )
        .unwrap();
        assert_eq!(
            path.file_name().unwrap(),
            "IFJ-Formalni-jazyky-a-prekladace"
        );
        workspace::ensure_dir(&path).unwrap();
        manifest::publish_new(
            &path.join("IFJ.toml"),
            &manifest::new_subject("IFJ", "My subject"),
        )
        .unwrap();
        assert_eq!(
            selection_destination(&semester, "IFJ", "Renamed title").unwrap(),
            path
        );
        let other = semester.join("IFJ-Other");
        workspace::ensure_dir(&other).unwrap();
        manifest::publish_new(
            &other.join("IFJ.toml"),
            &manifest::new_subject("IFJ", "Other"),
        )
        .unwrap();
        assert!(selection_destination(&semester, "IFJ", "Any").is_err());
    }
    #[test]
    fn should_preserve_shell_active_semester_over_malformed_preference_before_live_browser() {
        let dir = OwnedStage::new(&std::env::temp_dir()).unwrap();
        workspace::ensure_dir(&dir.root().join("2026-2027/winter")).unwrap();
        fs::write(dir.root().join(".fpt.toml"), "bad=[\n").unwrap();
        let args = vec![
            "import-moodle".into(),
            "--live".into(),
            "select".into(),
            "--browser".into(),
            "/does/not/exist".into(),
        ];
        let error = dispatch(
            dir.root(),
            &args,
            Some("2026-2027/winter"),
            &mut Out::new(false),
        )
        .unwrap_err();
        assert!(error.contains("browser-start-failed"));
        assert_eq!(
            fs::read_to_string(dir.root().join(".fpt.toml")).unwrap(),
            "bad=[\n"
        );
    }
    #[test]
    fn should_run_live_fixture_pipeline_then_use_actual_study_commands() {
        let server = Server::with_factory(|addr| {
            let mut html = include_str!("../tests/fixtures/moodle/ial-course.html")
                .replace("https://moodle.vut.cz", &format!("http://{addr}"));
            html = html
                .replace(
                    "/pluginfile.php/1372005/mod_folder/intro/02_2026_ADT_seznamy.pdf",
                    "/not-file.html",
                )
                .replace(
                    "/pluginfile.php/1372005/mod_folder/intro/03_2026_Zasobnik_fronta.pdf",
                    "/not-file.html",
                );
            vec![
                reply(200, "Content-Type: text/html\r\n", html.as_bytes(), true),
                reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4", true),
                reply(403, "", b"denied", true),
            ]
        });
        let dir = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let target = CourseTarget {
            url: server.url("/course/view.php?id=302503"),
            course_id: "302503".into(),
        };
        let mut s = session(&server, None);
        let mut stages = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let collected = runtime()
            .block_on(collect_with(
                &mut s,
                &target,
                None,
                &Limits::new(0, 1).unwrap(),
                &mut stages,
                &mut Out::new(false),
                |_| Ok(None),
            ))
            .unwrap();
        let destination = dir.root().join("2026-2027/winter/IAL-Algoritmy");
        let report = finish_collection(&collected, &destination, &mut Out::new(false)).unwrap();
        let (doc, _) = manifest::load(&report.manifest).unwrap();
        let id = doc["items"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .find(|t| t["kind"].as_str() == Some("file"))
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let options = std::collections::HashMap::from([
            ("--semester", "2026-2027/winter"),
            ("--subject", "IAL"),
            ("--item", id.as_str()),
            ("--rating", "7"),
        ]);
        execute(dir.root(), "rate", &options, &mut Out::new(false)).unwrap();
        let mut options = options;
        options.remove("--rating");
        execute(dir.root(), "done", &options, &mut Out::new(false)).unwrap();
        let mut json_out = Out::new(true);
        finish_collection(&collected, &destination, &mut json_out).unwrap();
        assert_eq!(json_out.warnings.len(), 1, "{:?}", json_out.warnings);
        assert_eq!(json_out.warnings[0]["source_id"], "");
        assert_eq!(json_out.warnings[0]["code"], "live-summary");
        assert!(
            json_out.warnings[0]["message"]
                .as_str()
                .unwrap()
                .starts_with("live: protected_published=")
        );
        let (doc, _) = manifest::load(&report.manifest).unwrap();
        let item = doc["items"]
            .as_array_of_tables()
            .unwrap()
            .iter()
            .find(|t| t["id"].as_str() == Some(&id))
            .unwrap();
        assert_eq!(item["rating"].as_integer(), Some(7));
        assert_eq!(item["done"].as_bool(), Some(true));
    }
}

fn list_children(
    out: &Out,
    children: &toml_edit::ArrayOfTables,
    path: &str,
    number: &str,
) -> Result<(), String> {
    for (index, child) in children.iter().enumerate() {
        let title = manifest::field(child, "title")?;
        let full_path = format!("{path}/{title}");
        let child_number = format!("{number}.{}", index + 1);
        out.line(format!(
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
        ));
        if let Some(nested) = child
            .get("subtasks")
            .and_then(toml_edit::Item::as_array_of_tables)
        {
            list_children(out, nested, &full_path, &child_number)?;
        }
    }
    Ok(())
}
