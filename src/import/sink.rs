//! Output channel for the live import path. Nothing under `import::live` or
//! `import::browser` writes to stdout/stderr directly; the caller (`cli.rs`)
//! decides whether a line becomes terminal text or a JSON envelope warning.
use super::Diagnostic;
use serde_json::{Value as Json, json};
use std::io::{self, Write};

pub trait Sink {
    /// Informational line (stdout in text mode). Fails when the line cannot be delivered.
    fn notice(&mut self, code: &'static str, message: &str) -> io::Result<()>;
    /// Problem line (stderr in text mode).
    fn warning(&mut self, code: &'static str, message: &str);
    /// Echoes a diagnostic that `ImportReport` also carries, so structured
    /// sinks ignore it and only terminals print it (stderr).
    fn echo_diagnostic(&mut self, diagnostic: &Diagnostic);
    /// Progress event (`--json --events` only); ignored by default.
    fn event(&mut self, _event: Json) {}
    /// True once the caller asked to stop (stdin `cancel` or EOF with `--events`).
    fn cancelled(&self) -> bool {
        false
    }
}

pub fn phase_event(phase: &str) -> Json {
    json!({"v": 1, "event": "phase", "phase": phase})
}

pub fn count_event(phase: &str, done: usize, total: Option<usize>) -> Json {
    json!({"v": 1, "event": "count", "phase": phase, "done": done, "total": total})
}

/// One file step; `failure` is `(code, message)` for `failed` and `skipped`.
pub fn file_event(
    done: usize,
    total: usize,
    source_id: &str,
    title: &str,
    outcome: &str,
    failure: Option<(&str, &str)>,
) -> Json {
    let mut event = json!({
        "v": 1, "event": "file", "phase": "files", "done": done, "total": total,
        "source_id": source_id, "title": title, "outcome": outcome,
    });
    if let Some((code, message)) = failure {
        event["code"] = code.into();
        event["message"] = message.into();
    }
    event
}

/// Strips control characters from untrusted text before it reaches a terminal.
pub(crate) fn safe_display(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

/// Plain terminal output: notices to stdout, warnings and diagnostics to stderr.
pub struct Console;

impl Sink for Console {
    fn notice(&mut self, _code: &'static str, message: &str) -> io::Result<()> {
        writeln!(io::stdout().lock(), "{message}")
    }

    fn warning(&mut self, _code: &'static str, message: &str) {
        let _ = writeln!(io::stderr().lock(), "{message}");
    }

    fn echo_diagnostic(&mut self, d: &Diagnostic) {
        let _ = writeln!(
            io::stderr().lock(),
            "{} [{}]: {}",
            safe_display(&d.source_id),
            d.code,
            safe_display(&d.message)
        );
    }
}

/// Test sink that records events and reports cancellation once `cancel_after_files`
/// file events were seen.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct RecordingSink {
    pub events: Vec<Json>,
    pub cancel_after_files: Option<usize>,
}

#[cfg(test)]
impl Sink for RecordingSink {
    fn notice(&mut self, _: &'static str, _: &str) -> io::Result<()> {
        Ok(())
    }

    fn warning(&mut self, _: &'static str, _: &str) {}

    fn echo_diagnostic(&mut self, _: &Diagnostic) {}

    fn event(&mut self, event: Json) {
        self.events.push(event);
    }

    fn cancelled(&self) -> bool {
        self.cancel_after_files
            .is_some_and(|n| self.events.iter().filter(|e| e["event"] == "file").count() >= n)
    }
}

/// Test sink that sends every line to one injected writer.
#[cfg(test)]
pub(crate) struct WriterSink<W: Write>(pub W);

#[cfg(test)]
impl<W: Write> Sink for WriterSink<W> {
    fn notice(&mut self, _code: &'static str, message: &str) -> io::Result<()> {
        writeln!(self.0, "{message}")
    }

    fn warning(&mut self, _code: &'static str, message: &str) {
        let _ = writeln!(self.0, "{message}");
    }

    fn echo_diagnostic(&mut self, _: &Diagnostic) {}
}
