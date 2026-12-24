# FIT Learning Tracker

A local study tracker for FIT VUT courses. It has an Obsidian desktop plugin and a command-line tool (CLI).
It crawls and imports course material from Moodle or public course websites and tracks your progress per semester and subject.
Your study state stays in plain TOML files next to your notes and course files.

## Features

- Crawl course material from FIT Moodle (through VUT sign-in), public course websites, or a saved Moodle HTML page.
- Probe a start page into a semester and subject catalog, or fetch any course URL directly with configurable crawl depth, URL whitelists, and content-type filters (`doc`, `web`, `img`, `code`, `video`).
- Add a folder that you already have on disk as a subject.
- Download the shared student materials of a subject (lecture slides, notes, past exams) from the FIT Nextcloud, read-only and with their own progress.
- Rate each item from 1 to 10 for complexity, add subtasks, and mark items as done.
- Explore subjects in an interactive Study Graph:
  - Node size reflects complexity, color reflects completion, and icons distinguish content types (`doc`, `web`, `img`, `code`, `video`, and unfetched links).
  - Unfetched or out-of-range links appear as gray nodes: click once to run a read-only depth-1 preview scan, click again to import, or press `Delete` / right-click a node to convert it back to a link.
  - Scope the graph to any folder from Obsidian's File Explorer, view multi-subject tinted zones, freeze the layout, and auto-collapse dense subtrees within an adjustable on-screen node budget.
- Open notes and course files directly from the graph and the item inspector.

Progress is weighted by complexity. Unrated items show separately and do not count.

## Requirements

- Node.js 22.19 or newer, and pnpm 10 or newer.
- Obsidian desktop 1.11.5 or newer.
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
- In **Fetch**, use the default FIT Moodle **Start page URL** or enter any course URL. Click **Sign in to VUT Moodle** when authentication is needed.
  - When a start page exposes a semester/subject catalog, pick one or more subjects from the probed list; otherwise enter a **Subject code** (and optional title).
  - Expand **Additional settings** to adjust **Crawl depth**, **Allowed page URLs**, or **Allowed content types** right before clicking **Fetch**.
- Turn on **Remember this device** to keep the VUT session until it expires. **Disconnect** deletes the session.
- Click **Choose local folder** to add material that you already have.
- Run **FIT Tracker: Import saved Moodle page** to import an HTML page that you saved from Moodle.
- Open a course to see its Study Graph. Select an item to rate it, add subtasks, or mark it as done in the inspector.

The plugin does not store your password.

![Study workspace with probed VUT Moodle catalog and crawl settings](docs/screenshots/study-workspace.png)
*Study workspace: pick subjects from a probed semester catalog, configure crawl depth, URL whitelists, and content types, or adopt a local folder.*

### Study Graph

- **Folder scoping & subject zones**: Click any folder in Obsidian's left File Explorer (or right-click → **Show folder in Study Graph**) to scope the graph to that semester, subject, or section. Multi-subject views group each subject into a tinted zone with a **Subjects** toolbar menu to center any subject.
- **Subject map**: The legend under the graph lists the subjects of the semester. Click a subject to put it on the map or take it off; the others keep their place, and the choice is still there after a restart. In the graph of one subject, the same click starts a map. **All subjects** in the dropdown shows every subject.
- **Nextcloud**: This button above the graph shows or hides the shared materials of the subjects on the graph. The choice is remembered.
- **Nextcloud preview**: The search button next to it lists all subjects on the share. Choose one to see its files, also when the subject is not in your workspace. Files that are not downloaded are gray. Click a gray file to see its path and size, and click it again to download it. To download a folder, right-click it. To download everything, use **Download N files** above the graph.
- **Live updates**: The graph redraws when a `<CODE>.toml` file of a subject on it changes, also when the CLI, a sync, or another editor changed it. For this, the study folder must be inside the vault.
- **Size by pages**: An unrated document is drawn by an estimate from its page count (PDF, DOCX, PPTX, Markdown, and plain text): 10 pages are about 2/10, 50 pages about 5/10, and 200 or more 10/10. The node stays dashed and shows, for example, `~5`. The estimate is not written to your study files and does not count toward progress. To accept it, press **Rate** in the inspector.
- **Gray nodes & depth-1 preview scan**: Unfetched links appear as gray nodes. Click a gray node once to scan its depth-1 children (highlighting newly discovered links without downloading files); click again to import. Press `Delete` or right-click a fetched node to remove its local file and turn it back into a link.
- **Quick navigation**: Double-click a note or section hub to jump straight to that file or section.
- **Freeze mode**: Click the snowflake button in the graph toolbar to pin the layout; dragging a node still gives it and its direct children brief local inertia before settling.
- **Auto-collapse groups & fast forces**: Powered by a spatial-hash force engine. Large graphs stay responsive by folding deeper or off-screen groups into proportionally larger `+N` parent nodes to stay near **Max nodes on screen** (configurable in the graph's Settings popover or by clicking the `N shown · M grouped` footer pill). Zoom in or click any `+N` parent node to expand it.

![Multi-subject Study Graph with color-tinted subject zones and auto-collapsed clusters](docs/screenshots/study-graph-zones.png)
*Semester-wide Study Graph showing tinted subject zones (`IAL`, `IFJ`, `INP`) and auto-collapsed `+N` clusters within the on-screen node budget.*

![Single-subject Study Graph alongside the FIT Tracker inspector](docs/screenshots/study-graph-inspector.png)
*Single-subject view (`IAL · Algorithms`) with complexity-sized nodes, gray unfetched links, and the FIT Tracker inspector for ratings, subtasks, and study notes.*

### Shared materials (Nextcloud)

FIT students keep slides, notes, and past exams in a shared folder on `nextcloud.fit.vutbr.cz`. The plugin can download them into your vault, per subject.

1. In the plugin settings, paste the public link (`https://nextcloud.fit.vutbr.cz/s/...`) into **Share link**.
2. A dialog checks the link once and lists your subjects that have a folder, with their sizes. Choose the subjects and click **Download**.
3. The **FIT subjects** panel opens and shows the progress. There you can turn **Shared materials** on or off for each subject.

You can also download from the **Fetch** card. When the link is connected, **Fetch** also downloads the shared materials of the subjects that you select. The card shows the size of each subject and the total. To leave out the materials of a subject, turn off its **Nextcloud** switch. To download only the materials, turn on the switch and leave the subject itself unselected.

To download only some folders of a subject, or its recordings, click **...** next to **Sync** and then **Choose folders**. Recordings are off by default because they take many gigabytes.

- The files go into `<subject>/Nextcloud/` and have their own list, ratings, and progress. The progress of the subject itself does not change.
- To keep all shared materials apart from your subjects, turn on **One folder for all subjects** in the settings. The files then go into `Nextcloud/<CODE>/` at the top of your workspace. The setting also moves the files that are already downloaded, and Obsidian updates the links to them. Materials of a subject that is not in your workspace always go there.
- **Changes available** shows that the shared folder changed. Nothing downloads until you click **Sync**.
- A sync never overwrites a file that you edited. It saves the server version next to it as `<name> (server YYYY-MM-DD)`.
- To delete a local file, select it in the Study Graph and press `Delete`. The server copy stays. To get the file back, click its folder in the graph and use **Deleted files** in the inspector.
- **Full check** (in the **...** menu) compares every file. Use it if you think that a change was missed.

**Keep the link private.** Anyone who has it can also change and delete the shared files. The plugin only lists and downloads. It stores the link in Obsidian's secret storage, not in your notes or in `data.json`. On Linux, Obsidian encrypts it only if a system keyring is available. **Disconnect** in the settings forgets the link; downloaded files stay.

The plugin contacts the server when Obsidian starts (if a subject of the selected semester is turned on), when you connect a link, when you first open the FIT subjects panel, the **Fetch** card, or the plugin settings, when you click **Refresh** in the panel, when you preview a subject in the graph, and when you download.

### Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Start page | `https://moodle.vut.cz/local/customfrontpage/index.php` | Default URL where a new crawl begins. |
| Crawl depth | `1` | Link levels a crawl follows from the start page (`0–5`). `0` imports the start page only; out-of-range links stay as gray nodes. |
| Allowed page URLs | `moodle.vut.cz`, `fit.vut.cz`, `fit.vutbr.cz` | Comma-separated hosts or `host/path` prefixes fetched automatically (subdomains included). |
| Allowed content types | `Docs`, `Web`, `Images`, `Code`, `Video` (all enabled) | Resource types (`doc`, `web`, `img`, `code`, `video`) fetched automatically. |
| Workspace root | the vault folder | The folder that contains the year folders, for example `2026-2027/`. |
| Semester | the latest semester | `YEAR/TERM`, for example `2026-2027/winter`. |
| Share link | none | Public Nextcloud link. Connecting it adds the **Nextcloud** switches to **Fetch** and the **Shared materials** switches to the FIT subjects panel. |
| One folder for all subjects | off | Keeps shared materials in `Nextcloud/<CODE>/` at the top of the workspace instead of in `<subject>/Nextcloud/`. Changing it moves the downloaded files. |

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

# Crawl a course URL using URL and content-type whitelists (run again without --url to refresh).
fit-progress-tracker crawl --url https://www.fit.vut.cz/study/course/IFJ/public/materials/ \
  --destination "$VAULT/2026-2027/winter/IFJ-Compilers" --code IFJ \
  --depth 1 --allow-urls fit.vut.cz --allow-types doc,web,code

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
- `crawl` (and `import-web`) follows whitelisted links up to `--depth` and saves pages as Markdown alongside downloaded files; links outside the whitelist or depth limit remain recorded as links.
- A re-import keeps your note edits, ratings, and completion. If the source page changed, the new version goes into a separate copy.
- `nextcloud-check`, `nextcloud-list`, and `nextcloud-sync` need `--json --session-stdin`. They read the share link as one JSON line from standard input, for example `{"v":1,"share":"https://nextcloud.fit.vutbr.cz/s/..."}`, so that it does not appear in the process list.
- Run `fit-progress-tracker` without a command to start the interactive shell.
- Run `fit-progress-tracker --help` for all commands, including subtasks and folder adoption.

## Where your data lives

```text
My Vault/
├── .obsidian/plugins/fit-tracker/
├── .fpt.toml                  app preferences, for example the selected semester
├── Nextcloud/ISS/             shared materials, if they are kept in one folder
└── 2026-2027/
    └── winter/
        └── IAL-Algorithms/
            ├── IAL.toml       items, ratings, subtasks, sources, completion
            ├── Nextcloud/     shared materials with their own IAL.toml
            └── ...            notes and course files
```

Each `<CODE>.toml` is the record of one subject. You can edit it by hand.
Notes and downloaded files are ordinary files.

## Development

| Folder | Contents |
| --- | --- |
| `packages/core` | Crawl, import, storage, and study logic. The plugin and the CLI both use it. |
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
