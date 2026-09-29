# Stack research

**Context:** Rust 2024 project already uses reqwest and tokio; CLI is first. Do not select precise new dependency versions before phase planning.

| Concern | Recommendation | Confidence |
|---|---|---|
| Manifest | TOML files named `<CODE>.toml`, parsed and validated in Rust | High: updated user decision in Phase 1 discussion |
| Import | Shared normalized course/section/item model with separate saved-HTML, Moodle-live, and public-web adapters | High: prevents tying storage to a source |
| HTTP | Reuse reqwest/tokio already in Cargo.toml; reuse one authenticated client/session for Moodle files | High for existing deps; medium for auth details |
| HTML | Choose a maintained HTML parser and HTML→Markdown converter only after evaluating saved Moodle example and ISS page; avoid regex-based markup parsing | Medium |
| CLI | Start with native argument parsing or a small CLI library only if subcommands demand it; no TUI dependency needed for first release | High |
| Moodle API | Probe actual site capabilities before choosing an API client or SSO flow; Moodle's external services are site-configured | High |

Moodle docs: https://moodledev.io/docs/5.0/apis/subsystems/external ; file handling: https://moodledev.io/docs/5.0/apis/subsystems/external/files .
