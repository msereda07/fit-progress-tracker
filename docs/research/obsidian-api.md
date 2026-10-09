# Obsidian plugin API research (desktop study-tracker plugin)

Researched 2026-10-08. The type signatures quoted below come from the current `obsidian.d.ts`
(https://raw.githubusercontent.com/obsidianmd/obsidian-api/master/obsidian.d.ts), which already
mentions APIs up to `@since 1.12.2`. The installed app on this machine is Obsidian 1.13.7 running on Electron 43
(see section 8).

Confidence markers: **VERIFIED** means the claim was checked against a primary source or the
local install. **INFERRED** means it follows from sources but was not exercised. **UNVERIFIED**
means it has not been checked at all.

## 1. Plugin skeleton (official obsidian-sample-plugin)

Source: https://github.com/obsidianmd/obsidian-sample-plugin (`master`, fetched 2026-10-08). VERIFIED.

The source now lives in `src/` (`src/main.ts` and `src/settings.ts`). The build bundles that into a
root `main.js`. `package.json` uses `"type": "module"`, and linting uses ESLint 9 with
`eslint-plugin-obsidianmd`.

`package.json` scripts and devDependencies:

```json
"scripts": {
  "dev": "node esbuild.config.mjs",
  "build": "tsc -noEmit -skipLibCheck && node esbuild.config.mjs production",
  "version": "node version-bump.mjs && git add manifest.json versions.json",
  "lint": "eslint ."
},
"devDependencies": {
  "@eslint/js": "^9.39.4",
  "@types/node": "^22.15.17",
  "esbuild": "0.25.5",
  "eslint": "^9.39.4",
  "eslint-plugin-obsidianmd": "^0.4.0",
  "globals": "^17.6.0",
  "jiti": "^2.6.1",
  "obsidian": "latest",
  "typescript": "^5.8.3",
  "typescript-eslint": "^8.59.1"
}
```

`esbuild.config.mjs` (abridged):

```js
import esbuild from 'esbuild';
import process from 'process';
import { builtinModules } from 'node:module';
const prod = process.argv[2] === 'production';
const context = await esbuild.context({
  banner: { js: banner },
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron', '@codemirror/autocomplete', '@codemirror/collab',
    '@codemirror/commands', '@codemirror/language', '@codemirror/lint', '@codemirror/search',
    '@codemirror/state', '@codemirror/view', '@lezer/common', '@lezer/highlight', '@lezer/lr',
    ...builtinModules],
  format: 'cjs', target: 'es2021', logLevel: 'info',
  sourcemap: prod ? false : 'inline', treeShaking: true, outfile: 'main.js', minify: prod,
});
if (prod) { await context.rebuild(); process.exit(0); } else { await context.watch(); }
```

Because `electron` and every Node builtin (`builtinModules`) are marked external, `require('child_process')`
and `require('electron')` stay as runtime `require` calls in the bundled `main.js`.

`tsconfig.json`:

```json
{ "compilerOptions": {
    "inlineSourceMap": true, "inlineSources": true, "module": "ESNext", "target": "ES2021",
    "strict": true, "noImplicitReturns": true, "noFallthroughCasesInSwitch": true,
    "noUncheckedIndexedAccess": true, "moduleResolution": "node", "isolatedModules": true,
    "skipLibCheck": true, "forceConsistentCasingInFileNames": true,
    "allowSyntheticDefaultImports": true, "lib": ["ES2021", "DOM"] },
  "include": ["src/**/*.ts"] }
```

`manifest.json` (the sample's values; set `isDesktopOnly: true` for this plugin, see section 7):

```json
{ "id": "sample-plugin", "name": "Sample Plugin", "version": "1.0.0", "minAppVersion": "1.0.0",
  "description": "...", "author": "Obsidian", "authorUrl": "https://obsidian.md",
  "fundingUrl": "https://obsidian.md/pricing", "isDesktopOnly": false }
```

`versions.json` maps each plugin version to the minimum app version it supports:
`{ "1.0.0": "1.0.0" }`.

Recommendation: use `minAppVersion` of at least `"1.7.2"` if you `await workspace.revealLeaf()`,
because that method is `@since 1.7.2`. Manifest field reference: https://docs.obsidian.md/Reference/Manifest

## 2. Side panels and UI

Sources: `obsidian.d.ts` (link above), the sample plugin's `src/main.ts`, and
https://docs.obsidian.md/Plugins/User+interface/Views. Signatures VERIFIED; the snippet is INFERRED
(it was not run).

- `Plugin.registerView(type, (leaf) => new MyView(leaf))` registers a custom view. `ItemView` requires
  `getViewType()` and `getDisplayText()`. It optionally takes `getIcon()`, and it builds its UI in
  `onOpen()` / `onClose()` using `this.contentEl`.
- `workspace.getRightLeaf(split: boolean): WorkspaceLeaf | null` (`@since 0.9.7`). There is also `getLeftLeaf`.
- `workspace.revealLeaf(leaf): Promise<void>` (`@since 1.7.2`). Await it so the view is not deferred.
- `workspace.getLeavesOfType(type)` returns existing leaves, and `detachLeavesOfType(type)` closes them.
- `Modal` (`new MyModal(app).open()`, building UI in `onOpen()` with `this.contentEl`), `PluginSettingTab` with
  `display()` and `new Setting(containerEl).setName().addText(...)`, then `this.addSettingTab(...)`. The
  sample plugin does exactly this in `src/settings.ts`.
- `this.addRibbonIcon('dice', 'Tooltip', (evt) => ...)` and `this.addCommand({ id, name, callback })`.
  You can also use `checkCallback` or `editorCallback`.

```ts
const VIEW = 'fpt-progress';
class ProgressView extends ItemView {
  getViewType() { return VIEW; }
  getDisplayText() { return 'Study progress'; }
  getIcon() { return 'graduation-cap'; }
  async onOpen() { this.contentEl.empty(); this.contentEl.createEl('h4', { text: 'Progress' }); }
}
// onload():
this.registerView(VIEW, (leaf) => new ProgressView(leaf));
this.addRibbonIcon('graduation-cap', 'Open study progress', () => this.activate());
this.addCommand({ id: 'open-progress', name: 'Open study progress', callback: () => this.activate() });
async activate() {
  const { workspace } = this.app;
  let leaf = workspace.getLeavesOfType(VIEW)[0] ?? null;
  if (!leaf) { leaf = workspace.getRightLeaf(false); await leaf?.setViewState({ type: VIEW, active: true }); }
  if (leaf) await workspace.revealLeaf(leaf);
}
```

Theming: style the view with Obsidian CSS variables in the plugin's `styles.css`. Obsidian loads
this file automatically. Useful variables include `--background-primary`, `--background-secondary`,
`--text-normal`, `--text-muted`, `--interactive-accent`, `--color-green`, `--color-red`,
`--font-ui-small`, and `--size-4-2`. These follow light and dark themes automatically. Reference:
https://docs.obsidian.md/Reference/CSS+variables/CSS+variables

## 3. Desktop Node access

Sources: `obsidian.d.ts`,
https://docs.obsidian.md/Plugins/Getting+started/Mobile+development, and
https://docs.obsidian.md/Plugins/Releasing/Submission+requirements+for+plugins.

- **Node builtins.** On desktop, plugins run in the renderer with Node integration, so
  `require('child_process')` works. The sample's esbuild config externalizes `builtinModules` for
  exactly this reason, and the docs say "The Node.js API, and the Electron API aren't available on mobile devices". VERIFIED (docs).
  `execFile` and `spawn` behave as normal Node calls (INFERRED). The child process inherits Obsidian's
  environment, and its working directory is whatever Obsidian's is, so always pass `cwd` explicitly.
- **Platform check.** `Platform.isDesktopApp: boolean` is documented as "We're running the `Electron`-based desktop app". VERIFIED.
- **Vault path.** `FileSystemAdapter.getBasePath(): string` returns "the absolute path to the vault" (VERIFIED).
  Always guard it with `instanceof`:
- **Plugin folder.** `PluginManifest.dir?: string` is the "Vault path to the plugin folder in the config directory", so it is
  vault-relative, typically `.obsidian/plugins/<id>`. VERIFIED.
- **Settings file.** `loadData()` and `saveData(data)` use "`data.json` in the plugin folder", meaning
  `<vault>/<configDir>/plugins/<id>/data.json`. `loadData()` returns `null` if nothing has been saved yet. VERIFIED.

```ts
import { FileSystemAdapter, Platform } from 'obsidian';
import { execFile } from 'child_process';
import * as path from 'path';

if (!Platform.isDesktopApp) return;
const adapter = this.app.vault.adapter;
if (!(adapter instanceof FileSystemAdapter)) return;
const vaultRoot = adapter.getBasePath();
const pluginDirAbs = path.join(vaultRoot, this.manifest.dir!); // e.g. .obsidian/plugins/fpt
execFile('fpt', ['status', '--json'], { cwd: vaultRoot, timeout: 60_000 }, (err, stdout, stderr) => { /* ... */ });
```

Also note: `Plugin.registerCliHandler(command, description, flags, handler)` (`@since 1.12.2`) exists in
the current typings. It is relevant if the plugin ever wants to be driven by Obsidian's own CLI. VERIFIED (typings only).

## 4. Frontmatter and external modifications

Sources: `obsidian.d.ts` and https://docs.obsidian.md/Reference/TypeScript+API/FileManager/processFrontMatter.

- **Reading.** `metadataCache.getFileCache(file: TFile): CachedMetadata | null`, then read `.frontmatter`, which is a plain
  object or undefined. VERIFIED.
- **Events.** `metadataCache.on('changed', (file, data, cache) => ...)` fires "when a file has been indexed, and its (updated) cache is now available".
  It is *not* fired on rename, so hook `vault.on('rename')` for those. `on('resolved', () => ...)` fires "when all files have been resolved", again after every
  modification following the initial load. VERIFIED.
- **Writing.** `app.fileManager.processFrontMatter(file, (fm) => { fm.key = v; }, options?)` atomically reads,
  mutates, and saves the frontmatter. The callback must be synchronous. It throws `YAMLParseError` on bad YAML. VERIFIED.
- **Vault events.** `vault.on('modify' | 'create' | 'delete' | 'rename', ...)`. The `create` event also fires for every existing file at vault load,
  so register handlers inside `workspace.onLayoutReady` to skip those. VERIFIED.
- **External writers.** If an external process (for example the Rust CLI) writes a `.md` file in the vault, the desktop
  `FileSystemAdapter` file watcher picks it up and emits `vault 'modify'`. The metadata cache then
  reindexes and emits `metadataCache 'changed'`. INFERRED from general Obsidian behaviour; it was not tested here.
  The CLI's TOML manifests are not Markdown, so the metadata cache never indexes them. `vault.on('modify')` may
  still fire for them, and only if the vault contains them. UNVERIFIED. For TOML, prefer
  re-running `fpt` or reading the file with `fs` when the view opens or refreshes.

```ts
this.registerEvent(this.app.metadataCache.on('changed', (file, _data, cache) => {
  const fm = cache.frontmatter; if (fm?.subject) this.view?.refresh(file, fm);
}));
```

## 5. Graph: sizing and colouring nodes by property

Sources: https://docs.obsidian.md/Reference/CSS+variables/Plugins/Graph,
https://github.com/ElsaTam/obsidian-extended-graph, and its wiki
(https://github.com/ElsaTam/obsidian-extended-graph/wiki/Statistical-visualization,
https://github.com/ElsaTam/obsidian-extended-graph/wiki/Properties,
https://github.com/ElsaTam/obsidian-extended-graph/wiki/Graph-states,
https://github.com/ElsaTam/obsidian-extended-graph/wiki/Performances).

**Core graph.**
- *Colour.* The core graph has no public API. Colour comes only from **Groups**, which take a search
  query plus a colour. A search query can match a property value (`[status:done]`), so colour by
  discrete property value works. This is stored in `.obsidian/graph.json` (INFERRED).
- *Size.* Node size is fixed to link count, and you cannot set it from a property. The CSS variables
  (`--graph-node`, `--graph-node-tag`, and similar) only change the global colours. VERIFIED (docs list only colour variables).

**Extended Graph** (id `extended-graph`, manifest `isDesktopOnly: true`, `minAppVersion` 1.7.0, 234 stars,
latest release 2.7.7 on 2025-10-17, last push 2026-02-13, 47 open issues). Details are VERIFIED from the
GitHub API and wiki unless marked otherwise.
- *Size by a numeric property.* Use the "Individual node size" setting: "You can choose the size of a file node
  with a property. Number values found for the specified property will be used as the base size
  instead of the default size (100)". There is also node size or colour by statistical metrics
  (links, centralities, age, and so on), mapped linearly into a configurable min/max range.
- *Colour by property.* The Properties feature draws **coloured arcs around nodes**, one ring per
  displayed property, with the same settings as Tags. It does not recolour the node fill.
  For fill colour by a property value, use core Groups.
- *Where config lives.* Plugin settings and saved "graph states" live in the plugin's
  `data.json` (`.obsidian/plugins/extended-graph/data.json`; INFERRED from the standard `saveData`).
  States must be saved manually.
- *Stability.* The README says "Since the core graph plugin lacks an API and documentation, many features are experimental".
  The default maximum node limit is 20 (configurable), and the author has tested about 600 nodes. Because it patches
  undocumented internals of the core graph plugin, Obsidian updates can break it.

**Alternative: render our own graph in an ItemView.** Bundle sizes are from bundlephobia
(https://bundlephobia.com/package/d3-force, https://bundlephobia.com/package/force-graph,
https://bundlephobia.com/package/pixi.js), checked 2026-10-08.

| Option | min / gzip | Effort |
|---|---|---|
| `d3-force` 3.0.0 + own `<canvas>` 2D drawing | 15 KB / 5.7 KB | Medium. You write the drawing, zoom/pan, and hit-testing (about 300 to 500 LOC). Full control of size and colour from frontmatter. |
| `force-graph` 1.52 (canvas, d3-based) | 173 KB / 57 KB | Low. `nodeVal` / `nodeColor` accessors, built-in zoom/drag/click. |
| `pixi.js` 8.22 (WebGL) + d3-force | 925 KB / 265 KB | High. Only worth it beyond several thousand nodes. |

Recommendation: a study-subject graph will be tens to hundreds of nodes, so either `force-graph` or
`d3-force` with canvas is enough. Read the colours with
`getComputedStyle(document.body).getPropertyValue('--graph-node')` so the graph matches the theme.

## 6. Electron from plugins (remote, BrowserWindow, sessions, cookies, webview)

Sources:
- https://github.com/imonroe/obsidian-webview-ua-override (README, written against `obsidian.asar` 1.13.7)
- https://community.obsidian.md/plugins/webview-ua-override
- https://forum.obsidian.md/t/cant-sign-in-to-google-in-web-viewer-401-malformed/117394
- https://www.electronjs.org/docs/latest/breaking-changes (the `remote` module was removed in Electron 14)
- https://www.electronjs.org/docs/latest/api/cookies
- https://stackoverflow.com/questions/69233435/uncaught-error-electron-remote-is-disabled-for-this-webcontents
- Local asar inspection (section 8)

What each piece of evidence shows:

- **`require('electron')`** works in desktop plugins: `electron` is external in the sample esbuild config.
  In the renderer it only gives renderer-side modules (`ipcRenderer`, `webFrame`, `shell`, `clipboard`, ...).
  `electron.remote` is **gone**, because Electron removed the built-in `remote` in v14, and Obsidian 1.13.7 runs Electron 43.
  VERIFIED (Electron breaking changes plus the local Electron version).
- **`@electron/remote`** is shipped and enabled by Obsidian:
  - The local `obsidian.asar` contains the string `@electron/remote` 10 times and `enableRemoteModule` once. VERIFIED.
  - The community plugin *Web Viewer UA Override* (built against 1.13.7) does
    `const remote = require('@electron/remote')`, then calls `remote.webContents.fromId(...)`,
    `remote.getCurrentWebContents()`, `remote.require('vm')`, and `session.setUserAgent()` on a partition.
    VERIFIED by third-party code; not run locally.
  - Plugins targeting 1.7 to 1.9 used the same pattern. INFERRED (no per-version check).
- **BrowserWindow.** `new (require('@electron/remote').BrowserWindow)({ webPreferences: { partition: 'persist:fpt-moodle' } })`
  should work, because remote proxies main-process constructors. INFERRED: not executed. The cited plugin confirms that
  real popup `BrowserWindow`s get created on a chosen session once Obsidian's `setWindowOpenHandler` is replaced.
- **Callback pitfall.** Callbacks passed through remote run asynchronously. Synchronous main-process
  handlers (`setWindowOpenHandler`, permission handlers) therefore must be compiled in main through
  `remote.require('vm').runInThisContext(...)`. The cited README explains this. VERIFIED (third-party analysis).
- **Sessions and cookies.** `remote.session.fromPartition('persist:fpt-moodle').cookies.get({ url })` returns
  `Cookie` objects that include `httpOnly: true` cookies. The Electron Cookies API exposes all cookies, with
  `httpOnly` as a field. VERIFIED for the Electron API; INFERRED for use through remote in Obsidian (not run).
- **Obsidian's own partitions are hooked.** Obsidian creates `persist:vault-<appId>` for the Web Viewer via
  `app.getWebviewPartition()` and an IPC `create-browser-session`. That installs UA rewriting, an
  adblock `onBeforeRequest`, and a permission sandbox. Obsidian also overwrites the default session's
  `webRequest.onBefore*` registration methods with no-ops, so a plugin cannot hook requests on the default
  session. Use a **separate, never-announced partition** (for example `persist:fpt-moodle`) to get a clean session.
  VERIFIED (third-party deminified code).
- **`<webview>` and the core Web Viewer.** The core Web Viewer plugin and Canvas web embeds use
  `<webview>` elements with that partition. The local asar contains `webviewTag` (2 hits) and `getWebviewPartition`
  (3 hits). A plugin can create its own `<webview partition="persist:fpt-moodle" src="...">` inside an ItemView.
  INFERRED: the tag is enabled for the main window because the Web Viewer uses it, but no plugin-created
  webview was tested here.

Sketch (INFERRED, untested):

```ts
const remote = require('@electron/remote');
const ses = remote.session.fromPartition('persist:fpt-moodle');
const win = new remote.BrowserWindow({ width: 1000, height: 800, webPreferences: { partition: 'persist:fpt-moodle' } });
await win.loadURL('https://moodle.vut.cz/login/index.php');
win.on('closed', async () => {
  const cookies = await ses.cookies.get({ url: 'https://moodle.vut.cz' }); // includes HttpOnly MoodleSession
});
```

Risk: `@electron/remote` is an undocumented internal of Obsidian, not part of the plugin API, so a
future release could remove it. Feature-detect with `try { require('@electron/remote') } catch {}`.

## 7. Community plugin guidelines (child_process, binaries)

Sources: https://docs.obsidian.md/Plugins/Releasing/Submission+requirements+for+plugins,
https://docs.obsidian.md/Developer+policies, https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines.
VERIFIED for the quoted parts.

- "Node.js and Electron APIs are only allowed on desktop … If your plugin uses any of these APIs, you
  **must** set `isDesktopOnly` to `true`". `child_process` falls under this.
- The developer policies prohibit client-side telemetry. Network use must be disclosed ("Clearly explain
  which remote services are used and why they're needed").
- The policies also restrict obfuscated code and code that self-updates or downloads code outside the normal update
  mechanism. Bundling or downloading native binaries for `child_process` would face review scrutiny. UNVERIFIED wording;
  read the policy page before any public release.
- This plugin is personal and side-loaded into `.obsidian/plugins/<id>/`, so none of these rules
  are enforced. Still set `isDesktopOnly: true`, and call the user-installed `fpt` binary on `PATH` (or a
  path set in the settings) rather than shipping a binary inside the plugin folder.

## 8. Installed Obsidian on this machine

Read-only inspection; Obsidian was not launched and `~/.config/obsidian` was not read. VERIFIED.

- `readlink -f $(command -v obsidian)` resolves to
  `/nix/store/ckjmr9l08k8dgxj87wrpik8njbz22q68-obsidian-1.13.7/bin/obsidian`.
- That file is a bash wrapper:
  `exec /nix/store/11qmppilsdcb33rz262wl2xnl5qa9snr-electron-43.1.0/bin/electron .../share/obsidian/app.asar`
  (plus Wayland flags), so this is the **NixOS system Electron 43.1.0**, not a bundled Electron.
  Third-party sources cite the official build as Electron 43.3.0.
- `share/obsidian/` holds `app.asar` (586 KB) and `obsidian.asar` (25.8 MB), and both contain `"version": "1.13.7"`.
- So the **installed version is Obsidian 1.13.7 (installer/asar)**. That is well above `revealLeaf` (1.7.2) and
  `registerCliHandler` (1.12.2).
- `obsidian.asar` contains `@electron/remote` (10 matches), `enableRemoteModule` (1), `webviewTag` (2),
  `getWebviewPartition` (3), and `nodeIntegration` (2), which supports section 6.

Reference for the nixpkgs package: https://search.nixos.org/packages?query=obsidian
