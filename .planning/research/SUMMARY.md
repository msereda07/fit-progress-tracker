# Research summary

- **Stack:** Reuse the existing Rust/reqwest/tokio scaffold for CLI and HTTP. Choose TOML/HTML libraries during phase planning after checking sample input; no claimed versions without validation.
- **Model:** One TOML subject manifest holds stable source IDs, relative file paths, personal ratings, completion, subtasks and import fingerprints. Course files and Markdown remain directly accessible.
- **Key challenge:** Moodle exposes external services, but enabled endpoints are site-specific; the VUTIS API page returned 403 from this environment. Whether VUTIS gives Moodle access remains unverified. Verify against a real student session and fall back to interactive Moodle login if necessary.
- **Public page:** The ISS site exposes nested directory listings and large historical files; constrain crawl to the course site's links, user-chosen depth, and explicit local download status. Off-site links remain URLs.
- **Order:** Storage/progress → saved Moodle HTML → public pages → live semester import, with an early API/auth feasibility check.

Sources: https://moodledev.io/docs/5.0/apis/subsystems/external ; https://moodledev.io/docs/5.0/apis/subsystems/files ; https://www.fit.vut.cz/study/course/ISS/public/ ; https://doc.vut.cz/cs/VUTIS/API (unavailable: 403 at research time).
