# FIT Learning Tracker

A local study tracker for FIT VUT courses. It has an Obsidian desktop plugin and a command-line tool (CLI).
It imports course material from Moodle and tracks your progress per semester and subject.
Your study state stays in plain TOML files next to your notes and course files.

## Features

- Import a course from Moodle through the VUT sign-in, or from a saved Moodle HTML page.
- Import public course web pages and the files that they link.
- Add a folder that you already have on disk as a subject.
- Rate each item from 1 to 10 for complexity, and mark it as done.
- Show each subject as a graph: node size is complexity, node color is completion.
- Open notes and course files from the graph and the item inspector.

Progress is weighted by complexity. Unrated items show separately and do not count.

## Requirements

- Node.js 22.19 or newer, and pnpm 10 or newer.
- Obsidian desktop 1.5.0 or newer.
- Bash, to run the install script (Linux or macOS).
- Chrome or Chromium, for live Moodle imports from the CLI only.

## Install the Obsidian plugin

1. Open your vault in Obsidian once. This creates its `.obsidian` folder.
2. From the repository root, run the install script:

   ```sh
   bash obsidian-plugin/install.sh "/absolute/path/to/My Vault"
   ```

3. Restart Obsidian.
4. Open **Settings → Community plugins**, turn off **Restricted mode**, and enable **FIT Tracker**.

The script builds the plugin and copies `main.js`, `fpt-cli.mjs`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/fit-tracker/`.
It keeps your plugin settings (`data.json`).
To update the plugin, run the same command again and reload the plugin.

The plugin contains its own copy of the CLI (`fpt-cli.mjs`). It runs the CLI with the Node.js runtime of Obsidian, or with `node` from `PATH`.

## Use the plugin

Click the graduation-cap icon in the ribbon, or run **FIT Tracker: Open study workspace**.

- Select a semester, or add one with **Add semester…**.
- Connect Moodle in the VUT sign-in window. Then select courses and click **Import**.
- Turn on **Remember this device** to keep the Moodle session until it expires. **Disconnect** deletes the session.
- Click **Choose local folder** to add material that you already have.
- Run **FIT Tracker: Import saved Moodle page** to import an HTML page that you saved from Moodle.
- Open a course to see its study graph. Select an item to rate it or mark it as done.

The plugin does not store your password.

### Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Crawl depth | 1 | How many link levels a Moodle import follows from the course page (0–5). 0 imports the course page only. |
| Allowed hosts | `moodle.vut.cz`, `fit.vut.cz`, `fit.vutbr.cz` | Hosts that an import fetches linked pages from, with their subdomains. |
| Allowed activity types | `page`, `folder`, `assign`, `url` | Moodle activities that an import opens. Files on the course page download in all cases. |
| Workspace root | the vault folder | The folder that contains the year folders, for example `2026-2027/`. |
| Semester | the latest semester | `YEAR/TERM`, for example `2026-2027/winter`. |

Keep the semester folders inside the vault. Obsidian can then open your notes.

## Use the CLI

Build and link the CLI:

```sh
pnpm install --frozen-lockfile
pnpm --filter fit-progress-tracker build
pnpm --dir packages/cli link --global
fit-progress-tracker --help
```

You can also run `packages/cli/bin/fit-progress-tracker` without linking it.

Examples (use `winter` or `summer` as the term):

```sh
VAULT="/absolute/path/to/My Vault"

# Create a subject and list its sections.
fit-progress-tracker --root "$VAULT" create-subject --semester 2026-2027/winter --code IAL --title "Algorithms"
fit-progress-tracker --root "$VAULT" list-sections --semester 2026-2027/winter --subject IAL

# Import a saved Moodle course page.
fit-progress-tracker --root "$VAULT" import-moodle --html /path/to/course.html \
  --destination "$VAULT/2026-2027/winter/IAL-Algorithms" --code IAL

# Select a live Moodle course in the browser and import it.
fit-progress-tracker --root "$VAULT" import-moodle --live select --semester 2026-2027/winter

# Import a public course site. Run it again without --url to refresh it.
fit-progress-tracker import-web --url https://www.fit.vut.cz/study/course/IFJ/public/materials/ \
  --destination "$VAULT/2026-2027/winter/IFJ-Compilers" --code IFJ --depth 1

# List the items with their IDs. Then rate one item and mark it as done.
fit-progress-tracker --root "$VAULT" list-items --semester 2026-2027/winter --subject IAL
fit-progress-tracker --root "$VAULT" rate --semester 2026-2027/winter --subject IAL --item moodle-file-2 --rating 7
fit-progress-tracker --root "$VAULT" done --semester 2026-2027/winter --subject IAL --item moodle-file-2

# Print the subjects as JSON.
fit-progress-tracker --root "$VAULT" --json list-subjects --semester 2026-2027/winter
```

Notes:

- `--destination` does not depend on `--root`. Give an absolute path.
- A live import opens Chrome or Chromium for the sign-in. To use a different browser, add `--browser /path/to/browser`.
- `import-web` does not sign in. It follows same-site links up to `--depth` and saves pages as Markdown under `web/`. Links to other sites and to files behind the FIT login stay as links.
- A re-import keeps your note edits, ratings, and completion. If the source page changed, the new version goes into a separate copy.
- Run `fit-progress-tracker` without a command to start the interactive shell.
- Run `fit-progress-tracker --help` for all commands, including subtasks and folder adoption.

## Where your data lives

```text
My Vault/
├── .obsidian/plugins/fit-tracker/
├── .fpt.toml                  app preferences, for example the selected semester
└── 2026-2027/
    └── winter/
        └── IAL-Algorithms/
            ├── IAL.toml       items, ratings, subtasks, sources, completion
            └── ...            notes and course files
```

Each `<CODE>.toml` is the record of one subject. You can edit it by hand.
Notes and downloaded files are ordinary files.

## Development

| Folder | Contents |
| --- | --- |
| `packages/core` | Import, storage, and study logic. The plugin and the CLI both use it. |
| `packages/cli` | The `fit-progress-tracker` CLI. |
| `packages/harness` | End-to-end tests that run the CLI. |
| `obsidian-plugin` | The Obsidian plugin. |
| `tests` | Moodle fixtures and expected Markdown output for the tests. |

```sh
# CLI and core: install, typecheck, build the CLI, and run all tests.
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test

# Plugin: install, test, and build (the build also builds the CLI).
pnpm --dir obsidian-plugin install --frozen-lockfile
pnpm --dir obsidian-plugin test
pnpm --dir obsidian-plugin build

# Plugin: rebuild on every change.
pnpm --dir obsidian-plugin dev
```

The plugin tests run the built CLI. To test against a different build, set `FPT_BIN` to its path.
The plugin build writes `obsidian-plugin/main.js` and `obsidian-plugin/fpt-cli.mjs`, and adds the view styles to `obsidian-plugin/styles.css`.
