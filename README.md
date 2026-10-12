# FIT Learning Tracker

A local-first study tracker for FIT VUT courses, with a Rust CLI and an Obsidian desktop plugin.
Import Moodle material, organize it by semester and subject, and track complexity-weighted study progress.
Subject TOML files store your study state alongside ordinary notes and course files.

## Features

- Import a saved Moodle HTML page offline, or import live Moodle pages and course files through VUT sign-in.
- Add existing subject folders through the Obsidian study workspace.
- Browse subjects, sections, items, and subtasks.
- Rate complexity from 1 to 10 and mark study work complete.
- View a study graph with node sizes based on complexity and colors based on completion.
- Open linked study notes and course attachments from the item inspector.

Unrated work appears separately and does not contribute to complexity-weighted progress.
The CLI and plugin use the same subject manifests.

## Install

Run the commands below from the repository root.

### Requirements

- A current stable Rust toolchain with Cargo.
- Node.js 22 or newer and pnpm 10 to build the plugin.
- Obsidian desktop 1.5.0 or newer.
- Bash for the install script (Linux or macOS).
- Network access for the first dependency installation and live Moodle imports.

### 1. Install the CLI

```sh
cargo install --path . --locked
fit-progress-tracker --help
```

Cargo installs the executable into `~/.cargo/bin` by default.
Make sure that this directory is on your terminal's `PATH`.
Obsidian can use the absolute executable path, even when its `PATH` differs from your terminal.

### 2. Install the Obsidian plugin

Open your vault in Obsidian once to create its `.obsidian` directory.
Then run:

```sh
bash obsidian-plugin/install.sh "/absolute/path/to/My Vault"
```

The script installs locked pnpm dependencies and builds the plugin.
It copies these files into `<vault>/.obsidian/plugins/fit-tracker/`:

```text
main.js
manifest.json
styles.css
```

The script preserves existing plugin settings in `data.json` and other vault files.
Run the same command to update the plugin after source changes.
The script supports the standard `.obsidian` configuration directory.
It installs the plugin only. Install the CLI separately with the command above.

### 3. Enable and configure the plugin

1. Restart Obsidian.
2. Open **Settings → Community plugins**.
3. Turn off **Restricted mode** and enable **FIT Tracker**.
4. Open **Settings → FIT Tracker**.
5. Set **CLI binary** to the absolute executable path, such as `/home/you/.cargo/bin/fit-progress-tracker`.
6. Leave **Workspace root** empty to use the vault folder.
7. Leave **Semester** empty to use the latest discovered semester, or enter a value such as `2026-2027/winter`.

For study notes inside Obsidian, keep your semester folders inside the vault.
**Workspace root** identifies the folder that contains academic-year folders, not an individual subject folder.

## Use the Obsidian plugin

Open the graduation-cap ribbon button or run **FIT Tracker: Open study workspace** from the command palette.

- Select a semester or add one through the semester selector.
- Connect Moodle through the embedded VUT sign-in window, then select courses to import.
- Use **Remember this device** to retain the Moodle session locally until it expires.
- Use **Choose local folder** to preview and add existing material.
- Run **FIT Tracker: Import saved Moodle page** to import an offline HTML export.
- Open a course to browse its study graph, then select an item to rate it or mark it complete.

The plugin does not store your password in subject manifests.
**Disconnect** clears the local Moodle session.

## Use the CLI

Replace the example vault path with your workspace path.
Use `winter` or `summer` in semester values.

```sh
# Create a subject and view its sections.
fit-progress-tracker --root "/absolute/path/to/My Vault" create-subject \
  --semester 2026-2027/winter --code IAL --title "Algorithms"
fit-progress-tracker --root "/absolute/path/to/My Vault" list-sections \
  --semester 2026-2027/winter --subject IAL

# Import a saved Moodle course page into a subject folder.
fit-progress-tracker --root "/absolute/path/to/My Vault" import-moodle \
  --html "/path/to/course.html" \
  --destination "/absolute/path/to/My Vault/2026-2027/winter/IAL-Algorithms" --code IAL

# Select one live Moodle course through browser sign-in.
fit-progress-tracker --root "/absolute/path/to/My Vault" import-moodle \
  --live select --semester 2026-2027/winter

# Add a public (non-Moodle) course site to the subject; re-run without --url to refresh.
fit-progress-tracker import-web \
  --url https://www.fit.vut.cz/study/course/IFJ/public/materials/ \
  --destination "/absolute/path/to/My Vault/2026-2027/winter/IFJ-Compilers" --code IFJ --depth 1
fit-progress-tracker import-web \
  --destination "/absolute/path/to/My Vault/2026-2027/winter/IFJ-Compilers"

# Read subjects as JSON for integrations.
fit-progress-tracker --root "/absolute/path/to/My Vault" --json list-subjects \
  --semester 2026-2027/winter
```

Live CLI import requires Chrome or a compatible Chromium browser.
Use `--browser /path/to/browser` to select the executable.
The Obsidian plugin uses its embedded sign-in window instead.
Explicit `--destination` paths are independent of `--root`. Use an absolute path to import into your vault.

`import-web` fetches public pages anonymously. It crawls same-site pages up to `--depth`, writes them as Markdown under `web/`, and downloads linked course files.
Off-site links and files behind the FIT login (such as `/private/` lecture PDFs) stay as links.
It adds to an existing subject manifest, or creates one when you pass `--code`.
Refresh keeps your local note edits, ratings and completion; when the upstream page changes, the new content goes into a versioned copy.

Run `fit-progress-tracker --help` for item, rating, completion, subtask, and folder-adoption commands.
Run without a command to enter the interactive shell.

## Local storage

```text
My Vault/
├── .obsidian/plugins/fit-tracker/
├── .fpt.toml
└── 2026-2027/
    └── winter/
        └── IAL-Algorithms/
            ├── IAL.toml
            └── ... notes and course files
```

Each `<CODE>.toml` is the authoritative, human-editable record of subject items, ratings, subtasks, sources, and completion.
The workspace `.fpt.toml` holds app preferences, including the selected semester.
Notes and downloaded files remain ordinary files in the subject folder.

## Development

```sh
# Rust CLI build and tests, from the repository root.
cargo build --locked
cargo test --all-targets
cargo build --release --locked

# Plugin dependency installation, tests, and production build.
pnpm --dir obsidian-plugin install --frozen-lockfile
FPT_BIN="$PWD/target/debug/fit-progress-tracker" pnpm --dir obsidian-plugin test
pnpm --dir obsidian-plugin build

# Watch the plugin source during development.
pnpm --dir obsidian-plugin dev
```

The release CLI is `target/release/fit-progress-tracker`.
Plugin integration tests require a built CLI. `FPT_BIN` selects that executable.
The plugin build produces `obsidian-plugin/main.js` and bundles view styles into `obsidian-plugin/styles.css`.
After a plugin build, run the install script and restart Obsidian to load the new version.
