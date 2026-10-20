//! Differential fuzz driver: applies a list of manifest operations through the crate's public
//! `storage::manifest` functions and prints the resulting TOML bytes.
//!
//! stdin:  {"manifest": "<toml text>", "ops": [ {"op": "...", ...}, ... ]}
//! stdout: the resulting manifest bytes (nothing if the starting manifest fails to load)
//! stderr: one line per op, `ok` or `err: <message>`; a failing op does not stop the sequence
//! exit:   0 when the manifest loaded and every op was attempted, 3 when it failed to load
//!
//! Ops: rate{section?,target,weight}, done{section?,target,done}, add_item{section,kind,title,path?},
//! add_subtask{section,target,title,weight?}, add_section{title}, refresh{}.

use fit_progress_tracker::storage::manifest;
use serde_json::Value;
use std::io::{Read, Write};
use std::path::PathBuf;

fn text<'a>(op: &'a Value, key: &str) -> &'a str {
    op.get(key)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("op field {key} must be a string"))
}

fn opt_text<'a>(op: &'a Value, key: &str) -> Option<&'a str> {
    op.get(key).and_then(Value::as_str)
}

fn int(op: &Value, key: &str) -> i64 {
    op.get(key)
        .and_then(Value::as_i64)
        .unwrap_or_else(|| panic!("op field {key} must be an integer"))
}

fn main() {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .expect("read stdin");
    let request: Value = serde_json::from_str(&input).expect("stdin must be JSON");
    let start = request["manifest"].as_str().expect("manifest string");
    let ops = request["ops"].as_array().expect("ops array");

    let dir: PathBuf =
        std::env::temp_dir().join(format!("fpt-toml-fuzz-rs-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let path = dir.join("IZP.toml");
    std::fs::write(&path, start).expect("write manifest");
    let loaded = manifest::load(&path);
    let _ = std::fs::remove_dir_all(&dir);
    let (mut doc, _) = match loaded {
        Ok(loaded) => loaded,
        Err(error) => {
            eprintln!("load: {error}");
            std::process::exit(3);
        }
    };
    for op in ops {
        let result: Result<(), String> = match text(op, "op") {
            "rate" => manifest::rate_target(
                &mut doc,
                opt_text(op, "section"),
                text(op, "target"),
                int(op, "weight"),
            ),
            "done" => manifest::set_done_target(
                &mut doc,
                opt_text(op, "section"),
                text(op, "target"),
                op.get("done").and_then(Value::as_bool).expect("done bool"),
            )
            .map(|_| ()),
            "add_item" => manifest::add_item(
                &mut doc,
                text(op, "section"),
                text(op, "kind"),
                text(op, "title"),
                opt_text(op, "path"),
            )
            .map(|_| ()),
            "add_subtask" => manifest::add_subtask(
                &mut doc,
                text(op, "section"),
                text(op, "target"),
                text(op, "title"),
                op.get("weight").and_then(Value::as_i64),
            ),
            "add_section" => manifest::add_section(&mut doc, text(op, "title")).map(|_| ()),
            "refresh" => manifest::refresh_progress(&mut doc).map(|_| ()),
            other => panic!("unknown op {other}"),
        };
        match result {
            Ok(()) => eprintln!("ok"),
            Err(error) => eprintln!("err: {error}"),
        }
    }
    std::io::stdout()
        .write_all(doc.to_string().as_bytes())
        .expect("write stdout");
}
