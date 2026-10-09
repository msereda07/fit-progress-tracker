# Obsidian SSO bridge for the Moodle importer (OBS-07)

Status: research and specification only; no Rust or plugin code changed.
Citation key: `file:line` refers to this worktree; URLs were fetched or searched on 2026-10-08; `UNVERIFIED` marks claims nobody has proven yet on the student's host.

## Recommendation

**Chosen option: B, a plugin-owned `<webview>` with a dedicated persistent partition (`persist:fpt-moodle`).** The plugin reads the partition's cookies (HttpOnly ones included) through `@electron/remote`, filters them to `moodle.vut.cz`, and pipes them to the Rust binary on stdin (`--session-stdin`).

Why B wins:

- Obsidian's own Web viewer core plugin shows that `<webview>` guests can navigate to arbitrary external HTTPS sites inside Obsidian (https://obsidian.md/help/plugins/web-viewer, https://obsidian.md/changelog/2024-12-18-desktop-v1.8.0/). That covers the redirect chain moodle.vut.cz -> id.vut.cz -> moodle.vut.cz.
- A Electron `BrowserWindow` (A) created from the renderer is likely to inherit Obsidian's "do not navigate away from the app" guards. Obsidian attaches those when any `WebContents` is created, and a third-party plugin had to strip them from popup windows with `removeAllListeners('will-navigate')` (https://github.com/imonroe/obsidian-webview-ua-override, section "Obsidian will not let the window navigate"). B avoids that fight.
- A partition the plugin names itself never receives Obsidian's `create-browser-session` IPC. Obsidian's header rewrite (deleting `sec-fetch-dest`/`sec-ch-ua`, the Google UA hack) and adblock hooks therefore never attach to it (same README, sections "The problem" and "The fix").
- The login stays inside Obsidian, which is what OBS-07 asks for. The Rust CDP path (C) opens an external Chrome and needs a Chrome binary (`src/import/browser.rs:301-314`).
- The Rust side barely changes. The existing cookie validator `cookie_jar` (`src/import/browser.rs:617-718`) already accepts a CDP-shaped cookie array and drops everything that is not `moodle.vut.cz`. `MoodleSession` already detects SSO expiry (`src/import/http.rs:356-360`, `src/import/http.rs:437-438`).

The CLI keeps its existing Chrome login (`import-moodle --url` without `--session-stdin`, `src/import/live.rs:402-415`) for terminal use. The plugin does not use it, so it is not part of the chosen design.

## Options

| | A: BrowserWindow via `@electron/remote` | **B: plugin `<webview>` + own partition (chosen)** | C: Rust Chrome CDP + persisted profile | D: hybrid (B login, C fallback) |
|---|---|---|---|---|
| Feasible in current Obsidian | Probably. `@electron/remote` is reachable from plugins and used in practice (https://github.com/imonroe/obsidian-webview-ua-override calls `remote.require`, `remote.webContents.fromId`, `session.setUserAgent`; https://forum.obsidian.md/t/fail-to-load-web-extension-in-obsidian/58410). Not in the public typings: `obsidian@1.13.1` `obsidian.d.ts` has no `electron`/`webview` symbols (grep of `/tmp/opencode/sso-research/package/obsidian.d.ts`, only `Platform.isDesktopApp` at :4838). Navigation guards are a risk (see Recommendation). | Yes. `<webview>` is enabled in Obsidian windows because the core Web viewer and plugins such as Surfing use it (https://github.com/PKM-er/Obsidian-Surfing, https://deepwiki.com/jldiaz/Obsidian-Surfing/7.4-electron-integration-and-webview-api). A custom `partition` attribute works (webview-ua-override README, "The fix" step 1). Cookie read still needs `@electron/remote`. | Yes, already proven (`src/import/browser.rs:340-354`, `src/import/live.rs:388-433`). | Yes, but there are two auth surfaces to test and explain. |
| Where the session persists | `<userData>/Partitions/<name>` (Electron layout per the webview-ua-override README, "Why the partition is not called vault-something"). Outside the vault. | Same: `<obsidian userData>/Partitions/fpt-moodle/`. Outside the vault. The name must **not** start with `vault-`, because Obsidian deletes unknown `vault-*` partitions at startup (same README section, measured on 1.13.7). | A persisted Chrome `--user-data-dir` (today it is a temporary `OwnedStage`, `src/import/browser.rs:343`, `:320`) moved to e.g. `$XDG_STATE_HOME/fit-progress-tracker/chrome`. | Both locations. |
| HttpOnly cookie access | Yes: `session.cookies.get({url})` returns all cookies including HttpOnly (https://www.electronjs.org/docs/latest/api/cookies). | Yes, through `remote.session.fromPartition('persist:fpt-moodle').cookies.get(...)`. `document.cookie` would **not** see HttpOnly cookies, so `@electron/remote` is required. | Yes: CDP `Network.getCookies` (`src/import/browser.rs:537-541`). | Yes |
| Expiry detection | Rust `session: expired` / `login-or-error-page` (`src/import/live.rs:57-59`) plus `cookies` `changed` event cause `expired` (Electron cookies doc). | Same | Same; Rust can also refresh from the live browser (`src/import/live.rs:76`). | Same |
| Disconnect | `session.clearStorageData()` on the partition (UNVERIFIED on Obsidian's Electron 43, but the API is standard Electron) | Same, plus delete the partition directory on next start if clearing failed | Delete the persisted Chrome profile directory | Both |
| Cookies to Rust | stdin JSON | stdin JSON | none (in-process) | stdin JSON or in-process |
| Main threats | Obsidian internals change; navigation guards; remote callbacks are async (README, "Popups and the user agent") | Plaintext cookie store on disk (https://github.com/KingGloose/obsidian-session-bridge, "Security & privacy"); `@electron/remote` removal; webview permission defaults on a fresh partition (webview-ua-override README, "What to expect") | Long-lived Chrome profile with a CDP port on 127.0.0.1 during use (`src/import/browser.rs:322-323`); a separate external window, so OBS-07's "Obsidian-hosted" requirement is not met | Union of B and C |

Rejected:

- **A:** same capability as B, but it adds the navigation-guard risk and gives no benefit.
- **C:** fails OBS-07's "Obsidian-hosted web view" requirement and needs Chrome installed.
- **D:** doubles the support surface. If `@electron/remote` is unavailable, the plugin should show an error naming the CLI fallback rather than silently switching.
- **Bearer token:** a VUT OAuth Bearer token does not grant Moodle access (task fact; Moodle redirects to SSO).

## Rust contract

All additions are opt-in. Existing commands behave as before when `--session-stdin` is absent.

### New global flag `--session-stdin`

- Placement: a global flag before the command, like `--root`/`--json` (`src/cli.rs:449-460`). Example: `fit-progress-tracker --root <vault> --json --session-stdin import-moodle --url <course> --destination <dir>`.
- Behaviour: read stdin to EOF, maximum 256 KiB (`usage` error if exceeded), and parse it as the schema below. Build the jar with the existing `cookie_jar` validator, which must become `pub(crate)` (`src/import/browser.rs:617`). Pass the real target URL list; validation is `src/import/browser.rs:604-616`.
- When set, `run_explicit`/`run_selection` skip `BrowserSession::login` and use `MoodleSession::new(jar)` (`src/import/http.rs:362`). The refresh closure given to `collect_with` returns `Ok(None)` (signature at `src/import/live.rs:86`), so expiry stops the run instead of re-reading a browser.
- Allowed only with `--json` and with `session-check`, `moodle-courses`, or `import-moodle --url`. Any other combination is a `usage` error starting with `--session-stdin` (picked up by `error_code`, `src/cli.rs:271`).
- Never accepted: cookies in argv, environment variables, or files. The binary must not log, echo, or persist cookie values. `LiveError` already prints only `stage: code` (`src/import/http.rs:32-35`).

### Cookie JSON schema (stdin)

```json
{
  "v": 1,
  "origin": "https://moodle.vut.cz",
  "cookies": [
    {
      "name": "MoodleSession",
      "value": "<opaque>",
      "domain": "moodle.vut.cz",
      "path": "/",
      "secure": true,
      "httpOnly": true,
      "session": true,
      "expires": -1,
      "sameSite": "Lax"
    }
  ]
}
```

Rules, matching `cookie_jar`:

- `v` must be 1 and `origin` must equal `https://moodle.vut.cz`; otherwise `usage`.
- `cookies` has at most 1000 entries (`src/import/browser.rs:621`).
- `domain` must be `moodle.vut.cz` or `.moodle.vut.cz`. Anything else is silently dropped by Rust (`src/import/browser.rs:630`), and the plugin must not send it in the first place. **id.vut.cz SSO cookies are deliberately excluded**: Rust never follows redirects to SSO and treats them as expiry (`src/import/http.rs:437-438`), so sending them would only widen exposure.
- `name`, `value`, and `path` must pass the character checks at `src/import/browser.rs:663-676`. `expires` must be a finite number in Unix seconds (ignored when `session` is true, `src/import/browser.rs:677-697`). `sameSite`, when present, must be one of `Strict|Lax|None` (`src/import/browser.rs:704-710`).
- Mapping from Electron cookies to this schema, done by the plugin:
  - `session = cookie.session`
  - `expires = cookie.expirationDate ?? -1`
  - `sameSite`: `lax`->`Lax`, `strict`->`Strict`, `no_restriction`->`None`, `unspecified`->omit (Electron values per https://www.electronjs.org/docs/latest/api/cookies)
  - `hostOnly` cookies get `domain` without a leading dot.
- If no usable cookie remains, the result is `cookies: missing-moodle-cookies` (`src/import/browser.rs:714-716`) and maps to `auth_expired`.

### New command `session-check`

`--json --session-stdin session-check [--url HTTPS_COURSE_URL]`

- Without `--url`: fetch `https://moodle.vut.cz/my/` through `MoodleSession::page` (`src/import/http.rs:498`), which rejects SSO redirects and login pages (`src/import/http.rs:522-523`). The `/my/` choice is UNVERIFIED: the dashboard should require login, but the host proof below confirms it.
- With `--url`: additionally run `verify_course_document` (`src/import/http.rs:106`). This is the "protected page proof".
- Optional `--file URL`: run `MoodleSession::download` into an `OwnedStage` and discard the file. Report `protected_moodle` (`src/import/http.rs:275-277`). This is the "protected file proof".
- Success result: `{"authenticated": true, "checked": ["page", "course", "file"], "protected_file": true|false}`. No user name or ID is returned (UNVERIFIED whether the dashboard HTML exposes one; not needed).

### New command `moodle-courses`

`--json --session-stdin moodle-courses [--semester YEAR/TERM]`

- Non-interactive listing of enrolled courses, so the plugin can render the picker that `--live select` shows interactively today (`src/cli.rs:11`, `src/cli.rs:591-593`; `--live select` is rejected under `--json`, `src/cli.rs:253-258`).
- Result: `{"courses": [{"url": "https://moodle.vut.cz/course/view.php?id=N", "title": "...", "code": "IZP"|null, "semester": "2025/2026 winter"|null}]}`.
- The plugin then calls `import-moodle --url <chosen> --destination <dir> --session-stdin` once per course. How it reuses the selection parser behind `run_selection` (`src/import/live.rs:464-515`) is an implementation detail for that phase (UNVERIFIED which internal function to factor out).

### New error code `auth_expired`

- Add it to `error_code` (`src/cli.rs:266-283`) **after** the `partial` check: if a partial import was already retained, the code stays `partial`, with a warning such as `{"code": "auth_expired"}`.
- It triggers when the message contains `session: expired`, `session: login-or-error-page`, or `cookies: missing-moodle-cookies` (strings produced by `LiveError` Display, `src/import/http.rs:32-35`; codes at `src/import/http.rs:438`, `:523`, `src/import/browser.rs:715`).
- The plugin reacts by showing "Session expired -> Reconnect". Envelope shape is unchanged (`src/cli.rs:484-488`).

## Plugin flow

1. **Capability check** (desktop only, `Platform.isDesktopApp`, `obsidian.d.ts:4838`): `try { remote = require('@electron/remote') }`. On failure, show "Moodle login needs Obsidian desktop with Electron remote; use the CLI `import-moodle --url` instead" and stop.
2. **Connect** (screen 04):
   - Open a plugin view (a `WorkspaceLeaf` via `getLeaf`, `obsidian.d.ts:7892`) or a modal containing `<webview partition="persist:fpt-moodle" src="https://moodle.vut.cz/my/">`. Use the in-memory `partition="fpt-moodle-temp"` when "Remember this device" is off.
   - Create the element with `partition` set before attaching it (Electron ordering requirement noted in the webview-ua-override README, "The fix" step 3).
   - Deny `permissionrequest` events.
   - The student completes VUT SSO in the webview. The plugin never reads form fields or injects scripts into the login page.
3. **Login detection:** on `did-navigate`, when the URL origin is `https://moodle.vut.cz` and the path does not start with `/login/` or `/auth/` (mirrors `sso_url`, `src/import/http.rs:356-360`), gather cookies and run `session-check`. On `ok`, show "Connected" and close the webview.
4. **Gather cookies:** `remote.session.fromPartition(P).cookies.get({url: 'https://moodle.vut.cz/'})`, map them to the schema, and keep the result only in a local variable.
5. **Run a command:** `child_process.spawn(bin, ['--root', vault, '--json', '--session-stdin', ...args], {stdio: ['pipe','pipe','pipe'], env: <inherited, no additions>})`. Write the JSON to `stdin`, call `end()`, parse the one stdout line, and drop the variable.
6. **Session restored** (on plugin load with remember on): gather cookies, then run `session-check`. On `ok` show "Session restored"; on `auth_expired` show "Session expired -> Reconnect", which reopens step 2 on the same partition. The SSO IdP may still have a valid session, giving a one-click re-login (UNVERIFIED for id.vut.cz).
7. **Mid-import expiry:** `auth_expired` or a `partial` with an `auth_expired` warning prompts Reconnect. The user then re-runs the import, which preserves local edits per the existing refresh rules.

## Session storage

- **Remember on:** cookies live only in Electron's partition store at `<obsidian userData>/Partitions/fpt-moodle/` (layout per the webview-ua-override README). On Linux `userData` is normally `~/.config/obsidian` (UNVERIFIED on the student's host; the host proof prints it via `remote.app.getPath('userData')`). That path is outside every vault.
- The partition name must not begin with `vault-`, otherwise Obsidian's startup sweep deletes it (webview-ua-override README, measured on 1.13.7). If Obsidian later "fixes" the sweep to delete all unknown partitions, the only effect is that "remember" stops surviving restarts: the student re-logs in, and the plugin reports "Session expired".
- Persistent cookies are flushed to disk about every 30 s; the plugin calls `cookies.flushStore()` after a successful connect (https://www.electronjs.org/docs/latest/api/cookies). Session-only cookies (`MoodleSession` is likely one, UNVERIFIED) are not retained across restarts in Electron. "Remember" therefore only survives an Obsidian restart if Moodle or VUT SSO issues persistent cookies. The host proof measures this; if it fails, the UI must say "remembered until Obsidian quits".
- **Remember off:** in-memory partition with no `persist:` prefix, so nothing is written to disk (Electron partition semantics, UNVERIFIED for Obsidian's build).
- **Never stored:** in `data.json` of the plugin (that lives in `<vault>/.obsidian/plugins/...`, inside the vault), in `.fpt.toml`, in `<CODE>.toml`, in logs, or in temp files. The plugin settings may store only the boolean `rememberDevice`.
- The Rust binary stores nothing. The jar lives in memory for one process.

## Disconnect

The "Disconnect" button:

1. Calls `remote.session.fromPartition('persist:fpt-moodle').clearStorageData()` (cookies, localStorage, cache), then `cookies.flushStore()`.
2. Verifies that `cookies.get({url:'https://moodle.vut.cz/'})` returns `[]` and shows "Disconnected; local Moodle session cleared".
3. If step 1 throws, records `pendingWipe: true` in plugin settings (no secret) and deletes `<userData>/Partitions/fpt-moodle/` on the next plugin load, before any webview uses it.

Disconnect does **not** log the student out of VUT SSO server-side. The UI states this, and offers "also open VUT logout" as an optional link (UNVERIFIED logout URL).

## Threats

| Threat | Mitigation |
|---|---|
| Cookie leakage through argv/env (`/proc/<pid>/cmdline`, `environ`) | stdin only; Rust rejects any other channel by design. Child env is inherited unchanged. |
| A temp file left behind after a crash | No temp file at all: stdin was chosen over a 0600 file because a pipe leaves no residue and needs no cleanup path. |
| Over-broad cookie export (Google, other sites in the partition) | A dedicated partition used only for VUT, filtered to `moodle.vut.cz` by both plugin and Rust (`src/import/browser.rs:630`). id.vut.cz cookies are never exported. |
| Plaintext cookie DB on disk (`Partitions/fpt-moodle/Cookies`) readable by same-user processes (https://github.com/KingGloose/obsidian-session-bridge, "Security & privacy") | This is the opt-in cost of "Remember this device", disclosed in the UI. The off setting uses an in-memory partition. Disconnect wipes it. |
| Password capture | The plugin never injects preload or scripts into the login webview and never reads inputs. The webview has no `nodeintegration` or `preload`. |
| Vault sync or sharing leaks auth | Nothing auth-related is written under the vault (see Session storage). |
| Malicious page in the webview gaining Node or permissions | No `nodeintegration`. Deny `permissionrequest`. A fresh partition has no session-level permission check handler (webview-ua-override README, "What to expect"), accepted because the webview only loads moodle.vut.cz/id.vut.cz. Block navigation to other origins via `will-navigate` on the guest (UNVERIFIED that SSO needs no third-party origin; the host proof logs the origins). |
| `@electron/remote` removed in a future Obsidian | The capability check fails closed and points to the CLI fallback. |
| Device-bound session credentials making copied cookies useless (session-bridge README) | Rust uses the same cookies from the same machine shortly after; `session-check` proves it works before any import. |
| Rust following redirects to an attacker or SSO with cookies | Already prevented: no automatic redirects, the SSO redirect is an error, and external redirects switch to a cookie-free client (`src/import/http.rs:313`, `:437-444`; test at `:1046`). |
| Expired session yields a login page saved as content | Existing login-page detection (`src/import/http.rs:98-104`, `:522-523`, `:579-580`). |

## Host proof

The student runs this on their own machine with their own credentials; the agent never logs in. Every step is read-only toward the vault except step 8. Record each observed value in `.planning` notes, never the cookie values.

1. Update Obsidian desktop, then note the version and Electron version (Help -> About; dev console `process.versions.electron`).
2. Open the dev console (Ctrl+Shift+I) and run `const remote = require('@electron/remote'); remote.app.getPath('userData')`. Record the path and confirm it is outside the vault. **Gate:** `require` succeeds.
3. In the console, create the test webview:
   ```js
   const w = document.createElement('webview');
   w.setAttribute('partition', 'persist:fpt-moodle');
   w.src = 'https://moodle.vut.cz/my/';
   w.style.cssText = 'position:fixed;inset:10%;z-index:9999;background:#fff';
   w.addEventListener('did-navigate', e => console.log('nav', new URL(e.url).origin + new URL(e.url).pathname));
   document.body.appendChild(w);
   ```
   Log in through VUT SSO yourself. **Gate:** the dashboard renders, and the logged origins are only `moodle.vut.cz` and `id.vut.cz`. Record any others.
4. Run `const s = remote.session.fromPartition('persist:fpt-moodle'); (await s.cookies.get({url:'https://moodle.vut.cz/'})).map(c => ({name:c.name, domain:c.domain, httpOnly:c.httpOnly, session:c.session, exp:c.expirationDate}))`. **Gate:** at least one HttpOnly `moodle.vut.cz` cookie is listed. Record which ones are session-only versus persistent. Do not paste values.
5. After the Rust contract ships: from the console, spawn `fit-progress-tracker --root <vault> --json --session-stdin session-check --url <one enrolled course URL>`, with the mapped JSON written to stdin. **Gate:** `{"ok":true,...,"result":{"authenticated":true}}`. Repeat with `--file <a protected PDF URL>` and expect `protected_file: true`.
6. **Remember:** run `await s.cookies.flushStore()`, quit Obsidian fully, reopen, and repeat step 4, then step 5. Record whether the session survived. This decides the "remembered until Obsidian quits" wording.
7. **Expiry:** wait out the session or delete only the `MoodleSession` cookie (`await s.cookies.remove('https://moodle.vut.cz/', 'MoodleSession')`, cookie name UNVERIFIED), then repeat step 5. **Gate:** `"code":"auth_expired"`.
8. **Disconnect:** run `await s.clearStorageData(); await s.cookies.flushStore(); (await s.cookies.get({})).length`. **Gate:** `0`. Then quit and relaunch Obsidian and confirm it is still `0`, and that `<userData>/Partitions/fpt-moodle/` contains no Moodle cookies.
9. Confirm the vault is clean: `git -C <vault> status` / search the vault for `MoodleSession` and expect no hits.
