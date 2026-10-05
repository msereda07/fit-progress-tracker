use std::collections::BTreeMap;

#[derive(Clone, Copy)]
pub enum ProbeKind {
    Root,
    Activity,
}
#[derive(Debug, PartialEq, Eq)]
pub enum ProbeProjection {
    Known(BTreeMap<String, Vec<u8>>),
    Unknown(&'static str),
}

// This experiment deliberately refuses ambiguous legacy scaffolding. A parser
// can identify a heading, but cannot recover its author from identical bytes.
pub fn probe_generated(markdown: &str, kind: ProbeKind, owner: &str) -> ProbeProjection {
    if markdown.len() > 1024 * 1024 {
        return ProbeProjection::Unknown("probe input limit");
    }
    if markdown.is_empty() || markdown.contains('\0') {
        return ProbeProjection::Unknown("missing/corrupt historical Markdown");
    }
    let mut blocks = BTreeMap::new();
    let mut lines = markdown.lines().peekable();
    match kind {
        ProbeKind::Activity => {
            let Some(anchor) = lines.next() else {
                unreachable!()
            };
            let Some(cm) = anchor_id(anchor, "cm-") else {
                return ProbeProjection::Unknown("missing activity anchor");
            };
            if !owner.ends_with(&format!(":cm:{cm}")) {
                return ProbeProjection::Unknown("foreign activity owner");
            }
            if lines.next() != Some("") || !lines.next().is_some_and(|l| l.starts_with("# ")) {
                return ProbeProjection::Unknown("unsupported activity scaffold");
            }
            let body = lines.collect::<Vec<_>>().join("\n");
            blocks.insert(owner.to_owned(), body.trim().as_bytes().to_vec());
        }
        ProbeKind::Root => {
            if !lines.next().is_some_and(|l| l.starts_with("# ")) {
                return ProbeProjection::Unknown("missing root title");
            }
            let mut current: Option<String> = None;
            let mut payload = String::new();
            while let Some(line) = lines.next() {
                let section = anchor_id(line, "section-");
                let cm = anchor_id(line, "cm-");
                if section.is_some() || cm.is_some() {
                    if let Some(key) = current.take() {
                        if blocks
                            .insert(key, payload.trim().as_bytes().to_vec())
                            .is_some()
                        {
                            return ProbeProjection::Unknown("duplicate stable key");
                        }
                    }
                    payload.clear();
                    if let Some(section) = section {
                        current = Some(format!("{owner}:section:{section}"));
                        if lines.next() != Some("")
                            || !lines.next().is_some_and(|l| l.starts_with("## "))
                        {
                            return ProbeProjection::Unknown("unsupported section scaffold");
                        }
                    } else {
                        current = Some(format!("{owner}:cm:{}", cm.unwrap()));
                        if lines.peek() == Some(&"") {
                            lines.next();
                        }
                        if lines.peek().is_some_and(|l| l.starts_with("### [")) {
                            return ProbeProjection::Unknown(
                                "linked h3: generated title or authored Label",
                            );
                        }
                    }
                } else if current.is_some() {
                    payload.push_str(line);
                    payload.push('\n');
                } else if !line.is_empty() {
                    return ProbeProjection::Unknown("content before stable section");
                }
            }
            if let Some(key) = current {
                if blocks
                    .insert(key, payload.trim().as_bytes().to_vec())
                    .is_some()
                {
                    return ProbeProjection::Unknown("duplicate stable key");
                }
            }
            if blocks.is_empty() {
                return ProbeProjection::Unknown("missing root blocks");
            }
        }
    }
    ProbeProjection::Known(blocks)
}

fn anchor_id<'a>(line: &'a str, prefix: &str) -> Option<&'a str> {
    let value = line
        .strip_prefix("<a id=\"")?
        .strip_suffix("\"></a>")?
        .strip_prefix(prefix)?;
    (!value.is_empty() && value.bytes().all(|b| b.is_ascii_digit())).then_some(value)
}
