# Plan: migrate the CLI from Rust to TypeScript

Branch: `typescript-migration` (from `graph-d3-force` @ 04ab886). Commit per phase, no push.
Rust feature work was frozen until Phase 4 landed (2026-10-22); new features now go to TS.

## Progress log

One line per step; newest last. Read this first to know where the migration is.

| Phase | State | Commits / note |
|---|---|---|
| 0 Harness + goldens | done | 6b87e81, ea87949, 88d8f0f |
| 1 Core storage | done | 440abb9, df35d21 |
| 2 TS CLI (local) | done | fa8c196, b75e538 |
| 2P Plugin in-process | done, smoke test passed | 515a082, 2d25b3e |
| 3 Pure import layers | done, reviewed | 586f998 + review fix |
| 5a Network transport | done | 6b78e83, a18a166 |
| 5b Live + web import | done, reviewed, manual SSO pending | Phase 5b commit |
| 6 Plugin imports + packaging | done, reviewed, Obsidian smoke test pending | Phase 6 commit |
| 7 Cutover | needs user approval | - |
| 4 Publication + saved import | done, reviewed | Phase 4 commit; 2026-10-22: core 335 + 1 skipped, ports 13+1s/10/4/4/4/2/3 plus cross 9/9, TS leg 72 + 6 pending (live/session), Rust 78/78, plugin 106/107 (links only) |

Last gate numbers (2026-10-22): core 266/266, plugin 107/107, Rust leg 78/78,
TS leg 62 passed + 16 pending (all import/session).

- 2026-10-22: Phase 3 review (Sonnet, golden recheck) and Phase 4 (Opus) restarted after rate limits.
- 2026-10-22: Phase 3 review fixed: U+E000/caret URLs, mixed-slash links (0/95 divergences vs
  rust-url), trailing `\r` in lines(), probe goldens byte- and row-pinned. Core 286/286.
- 2026-10-22: Phase 4 committed (a9369ee); Rust freeze lifted.
- 2026-10-23: Phase 5b (Opus) and Phase 4 review (Sonnet) restarted after rate limits.
- 2026-10-24: Phase 4 review: no data loss, 9 scenarios + 191 corpus pages identical both ways;
  cross-test hardening (no silent skip in CI, 9 scenarios) in progress. Phase 5b running.
- 2026-10-24: Phase 5b gate green, uncommitted: core 402 + 4 skipped (ports live 8, web 18, session 4,
  cli.rs 2-4, moodle_live 1; web cross 6/6; 3 real-SSO tests opt-in), TS leg 78/78 with ts-pending.json
  empty, Rust 78/78, plugin 107/107. Manual VUT SSO acceptance pending.
- 2026-10-25: Phase 6 code done, uncommitted: plugin spawns bundled `fpt-cli.mjs` (execPath + ELECTRON_RUN_AS_NODE, then `node`; `CLI binary` optional), install.sh builds/installs it, npm bin package `fit-progress-tracker`, README updated; plugin 118/118 on TS and Rust CLI, TS leg 78/78, Rust 78/78. Manual Obsidian smoke test pending.
- 2026-10-25: Phase 6 committed (af7206b). Reviews: 5b cancel-after-payload bug fixed (stdin
  resumed); Phase 6 launcher fallback fix in progress. Pending user: SSO checks, Obsidian smoke test.
- 2026-10-25: Phase 6 review fixed (probe-once launcher, no re-run on crash, Node >= 22.19 check).
  All code phases 0-6 done: TS leg 78/78, Rust 78/78, plugin 130/130. Next: user checks, then Phase 7.

## Decision

Port the whole `fit-progress-tracker` CLI to TypeScript on Node 22, using the plugin's toolchain
(pnpm, strict TS, vitest, esbuild). The port covers:
- about 18.8k lines of live Rust in `src/` (19.2k including dead code);
- 11.1k lines in `tests/`, plus 79 tests inside the source files.

This supersedes the "JSON mode on the Rust CLI, not a TypeScript rewrite" decision in
`docs/plans/json-mode.md` (2026-10-08), at the user's request (2026-10-19). The risks that
document named shape this plan:
- byte-exact TOML edits;
- conflict-safe writes;
- the progress rules;
- the proven browser SSO;
- the test suite.

The answer is **parity first**: every phase is gated on existing behaviour. That behaviour is
proven by running the same black-box tests against both CLIs, and by golden files that the Rust
code generates.

Out of scope:
- new features;
- Obsidian mobile;
- changes to the `--json` contract (v1 stays);
- changes to any on-disk format: subject TOML, `.fpt.toml`, `.fit-*` baselines, semantic sidecars.

## Starting point: reuse `origin/typescript-rewrite`

The earlier attempt (commit 56135b5, 2026-10-13, base 2100560) adds `obsidian-plugin/src/engine/`
(2.6k lines) and 43 tests. It is an in-process `Engine` that ports the local storage slice:
- `toml/`: a format-preserving TOML document, validated with `smol-toml`;
- `storage/{manifest,edit,progress,adopt,adopt-scan,discovery,projection,frontmatter,notes,subjects,workspace}`;
- `json.ts`: the contract's result builders;
- `errors.ts`: the envelope's error classification.

Checked on 2026-10-20:
- **Tests and types.** Its 43 tests pass and `tsc --noEmit` is clean.
- **TOML output.** Its `TomlDocument` and Rust `toml_edit =0.25.15` applied the same five
  hand-picked edits to the same manifest. Every output was byte-identical. The edits were:
  - a no-op round trip;
  - a third-level subtask `done`, keeping its comment;
  - a top-level `title` replacement plus `progress`/`unrated` inserts;
  - a key removal;
  - an `[[items.subtasks]]` append.

  It also turns `subtasks = [] # planned work` into an array of tables and keeps the comment.
  This is a probe, not proof. The Phase 1 differential fuzz gate is what establishes parity.
- **Drift since its base.** Of the Rust it ports, `storage/{manifest,adopt,projection,discovery,workspace}.rs`
  are unchanged since 2100560. `cli.rs` changed by 20 lines (help text and the `fit_jar` argument
  of `import-links`). `storage/import.rs` (+72 lines) and `import/*` (+1.6k lines) changed too,
  but the old attempt never ported those.
- **Error classification.** `errors.ts` classifies errors by message substring. Phase 2 must check
  it against Rust's `error_code` in `cli.rs`; keeping its own tests is not enough.

Consequences:
- Keep its `TomlDocument` rather than a library. The best npm candidate,
  `@rainbowatcher/toml-edit-js` (WASM `toml_edit`), cannot address top-level keys or delete array
  entries. `@decimalturn/toml-patch` corrupted a file when editing a third-level subtask.
- Move the engine into `packages/core`.
- Drop its unused `linkedom` and `turndown-plugin-gfm` dependencies.
- The salvaged storage uses synchronous fs (`renameSync`, `fsyncSync`). That is acceptable
  in-process for one small manifest, and should be documented as such.

## Target layout

```
pnpm-workspace.yaml
packages/core/      # pure library: toml, storage, import (model, html, markdown, refresh, publish), net (http, cdp), session
packages/cli/       # argv grammar, envelope, events, cancel watcher, help, shell, stdio; bin "fit-progress-tracker"
packages/harness/   # runCli(), FixtureDir/collection helpers (from tests/support/mod.rs), fake browser, golden helpers (dev only)
tools/rust-golden/  # dev-only Rust crate (path dependency on the repo) that writes goldens; deleted at cutover
obsidian-plugin/    # unchanged UI; uses core in-process for study commands, spawns the CLI for imports
tests/fixtures/     # shared, unchanged
src/, tests/*.rs, Cargo.*   # kept until cutover
```

### Plugin integration

- **Study commands run in-process through `core`.** These are `list-*`, `create-subject`, `add*`,
  `register`, `rate`, `done`, `adopt` and `project-notes`, as in the old `Engine`. The result
  shapes are unchanged.
- **Imports keep spawning a CLI.** This covers `import-*`, `links`, `import-links`, `session-check`,
  `moodle-courses` and `check-moodle`. Spawning keeps a crash or hang out of Obsidian, keeps
  kill-based cancellation, and keeps parsing off the UI thread. Obsidian's renderer `fetch`
  cannot set `Cookie` or read manual redirects.
- **The plugin ships the CLI.** It bundles `cli.mjs` and runs it with a Node runtime chosen in
  Phase 0 (see the open decisions). The `CLI binary` setting becomes optional, and `Backend` gains a
  prefix-arguments field.
- **Writer queue.** `replace_checked` is not a lock (`manifest.rs`, comment above
  `replace_checked`). An import holds its manifest snapshot for the whole download. If a study
  write lands meanwhile, the import fails at the end with `changed since read; retry`, after
  possibly 10 minutes of work.
  - The plugin backend gets a per-subject writer queue: study writes to a subject wait while an
    import of that subject runs, or show "import running".
  - This queue needs a test.
  - This is an existing hazard, not a new one, because the plugin already runs study commands and
    imports as separate processes.

## Library map

| Rust | TypeScript | Notes |
|---|---|---|
| `toml_edit =0.25.15` | `smol-toml` 1.9 (validation and reading, `integersAsBigInt`) + the salvaged `TomlDocument` | Ratings go up to `i64::MAX`, so use `bigint` end to end. |
| `scraper =0.27` (html5ever) | `parse5` 8, plus `cheerio` 1.2 (which is built on parse5) for the roughly 25 simple selectors | Both build trees per HTML5. `parseFragment(context, html)` maps to `parse_fragment`, and `onParseError` feeds the observer's fail-closed rule. Not linkedom, htmlparser2 or node-html-parser. |
| `htmd =0.5.5` | `turndown` 7.2 + about 6 custom rules (escape, list items, tables, images, Rust whitespace trim) | Probe: 10/10 IAL fixture fragments byte-identical, 40/42 corpus cases. The 2 misses are htmd quirks on input the sanitiser does not produce. Known risk: turndown re-parses the sanitised HTML with domino, while the observer uses parse5. See Phase 3 for the gate and the fallback. |
| `reqwest` + cookie jar | `undici` `request()` (no automatic redirects), one `Agent` per trust zone, `connect.lookup` for the public-IP guard; `tough-cookie` 6, one jar per origin | Not `fetch-cookie`: it follows redirects with a single jar, which breaks per-hop isolation. Pin the undici major to the oldest Node runtime the plugin will use (undici 8 needs Node >= 22.19). |
| `tungstenite` (CDP) | `ws` 8 + a hand-written client of about 150 lines | `puppeteer-core` and `playwright-core` add their own launch flags and discovery. That breaks the fake-browser flag contract and changes what the SSO page sees. |
| `tokio` | native async, `AbortSignal.any` + `AbortSignal.timeout` | |
| `serde_json` | `JSON` | Optional fields must be explicit `null`. Rust emits sorted keys, so canonicalise key order before byte-level diffs. |
| hand-rolled SHA-256 | `node:crypto` | |
| argv parsing, shell prompts | hand-written (about 80 lines) + `node:readline` | `parseArgs`, commander and yargs change the grammar and the error texts. `error_code` classifies by message text, so those texts are part of the contract. |
| `ratatui`, `crossterm` | **delete** | Dead legacy TUI. |

No new dependencies for content-disposition, mime or p-limit. The Rust code uses only a prefix
check, a `;` split, and sequential downloads.

## Contract details that must survive the port

Each item needs a test before its phase closes.

### CLI surface
- **Argv grammar:**
  - Global flags come only before the command, and each only once.
  - Options are strict `--key value` pairs, and a value may start with `--`.
  - Exact errors: `invalid or repeated option`, `option requires a value`, `unknown option`.
  - `--apply` is the only bare switch.
- **Global-flag validation:**
  - `--root requires a path`.
  - `--events requires --json` and `--session-stdin requires --json`. These are printed in text
    mode.
  - `--session-stdin` is accepted only by a whitelist of commands.
  - `--json` rejects the shell, `help` and `import-moodle --live select`.
  - `<cmd> --help` prints help.
  - `live_limits`: `--depth` and `--max-file-mib` take digits only, with defaults 1 and 512.
- **Envelope:**
  - Shape `{v:1, ok, command, result|error, warnings}`, exit code 0 or 1.
  - JSON mode prints one stdout line and leaves stderr empty. Install a Node `warning` handler,
    and always print an envelope, even on an unexpected throw.
- **Events and cancellation:**
  - Events are NDJSON `phase`, `count` and `file` lines, with the envelope last.
  - The stdin watcher runs only with `--events`, and starts after the session payload line.
  - A `cancel` line, EOF or a read error stops the run. Partial downloads are removed.
  - After the envelope: destroy stdin, set `exitCode`, and never call `process.exit()` before
    stdout drains.
- **Interactive selection:**
  - `choose_index` gives up after 20 invalid tries.
  - `selection_destination` transliterates Czech diacritics, caps the slug at 120 characters, and
    checks for duplicate codes.

### Network
- **Session payload:**
  - The first line is at most 256 KiB, with strict keys.
  - Cookie validation follows `site_cookie_jar` in `browser.rs`.
  - Cookie values never appear in messages.
- **HTTP:**
  - Manual redirects: at most 5 hops, with loop and invalid-`Location` errors.
  - SSO-host detection gives `session: expired` or `file: login-page`.
  - The public-IP guard applies.
  - Deadlines: 10 s connect, 30 s headers, 60 s idle, 30 min total.
  - Size caps: 10 MiB for pages, 512 MiB for files.
  - `verify_file` sniffs content, and an anonymous refetch decides `protected_moodle`.
- **Staging:**
  - Directories are created 0700 and files 0600.
  - Cleanup uses `try/finally` in place of `Drop`, plus `sweep_dead_sessions`.

### Storage and text
- **Writes:**
  - `replace_checked` compares the original bytes, writes a temp file, compares again, renames,
    then fsyncs the directory.
  - `hard_link` publishes without overwriting.
- **Paths:**
  - `safe_path` rejects `..` and symlink components.
  - Follow Rust `Path::components` semantics.
  - Read directories with `encoding: 'buffer'` so non-UTF-8 names are detected.
- **Ordering:** sort by UTF-8 byte order where Rust uses `BTreeMap`. Natural sort compares UTF-8
  bytes.
- **Text:**
  - Rust `trim` and `split_whitespace` use Unicode White_Space. JS `\s` differs: it includes U+FEFF
    and misses U+0085.
  - Measure in bytes vs code points as Rust does.
  - Never apply Unicode normalisation.
- **Refresh baselines:** the following must be identical, or existing subjects report false
  changes after the switch.
  - Semantic sidecars: `format = "study-source-v1"`, with block keys `{id}:{summary|inline|detail}`.
  - Rendered Markdown bytes.
  - `relative_link`, `url_key` and `clean_url`.

### Accepted deviations

These differences from Rust are deliberate and must stay out of byte-compared goldens. They were
recorded after the Phase 2 review (2026-10-21).
- **TOML parse error detail:** the header `TOML parse error at line N, column M` matches Rust,
  but the reason line, some positions and the underline width come from `smol-toml`, not
  `toml_edit`. Parse errors are classified `failed` either way.
- **`list-semesters` order:** TS sorts. Rust prints raw `read_dir` order, which is undefined.
- **JSON key order:** TS prints keys in insertion order; Rust's serde_json prints them sorted.
  Parsed results are identical, and goldens compare canonicalised JSON.
- **Browser timeouts near the login deadline (Phase 5a):** a CDP call that times out because the
  login deadline passed reports `login-timeout` / `fit-login-timeout`. Rust reports
  `cdp-timeout` only when Chrome genuinely hangs in the last 30 s; TS cannot tell that apart
  from Node's slower replies losing the race.
- **Late CDP replies:** the reply to a call abandoned on timeout is dropped instead of failing the
  next call. Any other mismatched reply id is still `unexpected-cdp-response`.
- **Cookie prefixes:** tough-cookie enforces `__Host-`/`__Secure-` rules that reqwest's jar
  (suspected) does not. Chrome never hands over such cookies, so TS is only stricter.
- **Public-IP guard (stricter than Rust on purpose):** NAT64 `64:ff9b::/96` and 6to4 `2002::/16`
  addresses are checked by their embedded IPv4 address, and `fec0::/10` and `100::/64` are
  rejected. Rust accepts all of these; that is a Rust gap to fix later, not a parity target.
- **Subject folders with non-UTF-8 names:** TS skips them; Rust still lists their manifest.
  Matching Rust would mean byte paths through all of core. Non-UTF-8 files inside a subject are
  handled like Rust (lossy listing, adopt skips them as `non-utf8-name`).

## Phases

Each phase ends with its gate green on the TS code **and** still green on Rust. Every phase ends
in its own commit on this branch.

Dependency graph:

```
0 -> 1 -> 2 -> 3 -> 4 -> 5b -> 6 -> 7
          2 -> 2P (plugin in-process)
     1 -> 5a (transport) -> 5b
```

### Phase 0 - Baseline and parity harness

1. **Delete dead Rust:** `legacy_tui_main.rs`, `app.rs`, `ui.rs`, `pages/`, `logic/`,
   `models.rs`, and the `ratatui`/`crossterm` dependencies. `cargo test --all-targets` must stay
   green.
2. **Set up the pnpm workspace and `packages/harness`:**
   - `runCli({args, stdin, keepStdinOpen, env})` runs whatever `FPT_BIN` points to.
   - Port the `FixtureDir` and `collection` helpers from `tests/support/mod.rs`.
   - Add snapshot helpers and a canonical-JSON compare.
3. **Port the 77 black-box tests** to vitest on the harness, running against **Rust** first. That
   proves the harness itself. The ten files are `local_cli` (44), `adopt` (6), `note_projection`
   (6), `cli_json` (4), `discovery` (4), `moodle_live_cli` (4), `import_events` (3),
   `session_bridge` (3), `live_output` (2) and `local_update` (1).
4. **Build `tools/rust-golden`.** It writes the course model as JSON, rendered Markdown, semantic
   sidecars, and `url_key`/`clean_url` output over the fixture corpus. It also replaces
   `tests/support/semantic_probe.rs` with checked-in JSON goldens.
5. **Check the runtime.** Read `process.versions.node` inside the user's Obsidian, and test whether
   `ELECTRON_RUN_AS_NODE=1` works there. This decides the undici major and the plugin's runtime
   (open decision 2).
6. **CI matrix:** run the harness suite with `FPT_BIN=rust` and with `FPT_BIN=ts`. Expected TS
   failures go in an allowlist that may only shrink.

Gate:
- The harness suite is fully green against Rust.
- The goldens are committed.
- The Node version and the RunAsNode result are recorded in this file.

Findings (2026-10-20):
- **Rust baseline:** `cargo test --all-targets --locked --no-fail-fast` gives 225 passed,
  0 failed, 4 ignored. It is unchanged after deleting the dead TUI and placeholder code and the
  `ratatui`/`crossterm` dependencies.
  - Note: this worktree's `target/` had been copied from another checkout. `live_output`
    therefore failed until `tests/live_output.rs` was touched, because the cached test binary
    still pointed at the old checkout's `fake_browser.rs`.
- **Obsidian runtime:** Obsidian 1.13.7 (Nix) runs Electron 43.1.0, which includes Node 24.18.0.
  - `ELECTRON_RUN_AS_NODE=1` works.
  - undici 8.12.3 (`engines >=22.19`) loads and builds an `Agent` with `connect.lookup`.
  - Unverified: the official Obsidian AppImage and dmg builds may disable RunAsNode at build
    time. Re-check there before relying on this, or keep system `node` as the fallback.

### Phase 1 - Core storage (salvage)

1. Move the `engine/` from `origin/typescript-rewrite` into `packages/core`, with its 43 tests.
2. Add the missing cases as unit tests:
   - `tests/manifest_roundtrip.rs` (10 tests);
   - the TOML-text assertions in `local_cli.rs`;
   - the in-source tests of `projection.rs` (4), `adopt.rs` (2) and `manifest.rs` (1).
3. Add a TOML differential fuzz test. Random sequences of rate, done, add-subtask, add-item,
   remove and refresh-progress are applied with `toml_edit` (through `rust-golden`) and with
   `TomlDocument`, and the resulting bytes are compared.

Gate: the core unit tests pass, and the fuzz test runs 1,000 sequences with no byte diff.

### Phase 2 - CLI shell, local commands, events and cancellation

1. **Build `packages/cli`:**
   - the argv grammar and all the global-flag validation listed above;
   - the envelope, plus `error_code` checked against the Rust implementation;
   - text-mode output (the stdout/stderr split and `safe_display`);
   - `help`, `--help` and the `HELP` text;
   - the interactive shell (`label: ` prompts, `shell_words`, retry limits, `semester`, `exit`);
   - `.fpt.toml` semester handling.
2. **Events and cancellation:** the event sink (`phase_event`, `count_event`, `file_event`) and
   the stdin `cancel` watcher. `adopt` already streams and cancels.
3. **`--live select` without the live part:** `choose_index`, `selection_destination` and
   `live_limits`. These are pure, so they can be unit-tested here.
4. **Bundle** with esbuild into a single ESM `cli.mjs`.

Gate, on TS:
- the harness tests `adopt`, `discovery`, `local_cli`, the non-import cases of `cli_json`, and
  `session_bridge` test 1 (the command whitelist);
- the `cli.rs` in-source test 1 (error classification);
- the adopt streaming and cancel cases of `obsidian-plugin/tests/backend.test.ts`, run against the
  TS CLI.

### Phase 2P - Plugin study commands in-process

This phase can start once Phase 2 is done, and it delivers value early. The plugin calls `core`
in-process for study commands. Imports keep spawning the **Rust** CLI until Phase 5b. Add the
per-subject writer queue and its test.

Gate:
- the plugin vitest suite passes;
- a manual Obsidian smoke test passes: rate, done, add a subtask, and adopt a folder;
- a Rust import, then a TS study edit, then a Rust re-import gives no conflict and no false
  change.

Result (2026-10-21): committed as 515a082. Plugin build ok, 90/90 tests with the Rust CLI for
imports, cross test green. Manual Obsidian smoke test reported passing by the user.

### Phase 3 - Pure import layers (no I/O)

1. **Model types.** Port `import/mod.rs`: `Source`, `Diagnostic`, `ActivityKind`, `Course`,
   `Section`, `Activity`, `FileReference`.
2. **URL utilities.** Port `clean_url`, `url_key`, `endpoint_id` and `relative_link`, with about
   200 golden cases. These must include form-urlencoded edge cases (`+`, `~`, non-ASCII), which
   are not yet verified.
3. **Markdown rendering.** Port the `markdown.rs` sanitiser and the turndown rules, seeded from
   the probe in `/tmp/tsmig-html/sanitize.mjs`.
   - Add a parse differential: the sanitised HTML is parsed by domino (inside turndown) and by
     parse5, and the trees must agree over the fixture corpus plus a malformed-input corpus.
   - If this, or the golden gate, finds a divergence that a rule cannot fix, switch to the
     fallback. The fallback ports htmd's walker over the parse5 tree, about 600 lines, which
     removes the second parse.
4. **Moodle readers.** Port course, activity, section, frontpage and files.
5. **Refresh logic.** Port the `refresh.rs` observer, the sidecar encoder and decoder,
   `compare_known`, `compare_legacy` and `project_legacy`.

Gate:
- 100% byte match against the goldens for fragments, rendered notes, the course model and
  sidecars. For example, the IAL root-note sidecar is 8,807 bytes.
- Every Rust-written sidecar decodes, and the `compare_*` verdicts match.
- Unit ports of `moodle_markdown` (10), `moodle_frontpage` (2) and `moodle_live_dom` (7) pass.

Result (2026-10-22): 100% byte match on every golden category (markdown 1034/1034, sidecar
11/11, model, probe, refresh, cycles, compare, saved, urls) and the 19 unit ports pass.
- **Markdown engine:** the fallback, htmd's walker over the parse5 tree (`import/htmd.ts`).
  turndown matched 188/197 fragment goldens; the misses were htmd conversion rules (block link
  text, empty list items, inline-code spacing, fence length), not parsing. turndown is now a dev
  dependency used only by the parse differential, which still passes.
- **Fail-closed parsing:** parse5's `onParseError` reports tokenizer errors only, so
  `import/treeerrors.ts` ports html5ever 0.39's tree-builder error checks for body-context
  fragments. Without it 17 observations were `known` where Rust says `UnsupportedSyntax`.
- **rust-url differences reproduced:** `^` stays literal in paths, and a relative `///a` is an
  empty-host error. Known limit: a URL already containing U+E000 skips the `^` handling.
- The pure URL and text helpers live in `src/shared/` so storage (and the plugin bundle) can use
  them without pulling in `src/import`.

### Phase 4 - Publication and saved import

1. Port the `storage/import.rs` pipeline: artifacts, versions, candidates, reviews, baselines,
   `validate_metadata` and `record_local_update`.
2. Port `saved.rs` end to end (`import-moodle --html`).

Gate:
- These tests pass as black-box `import-moodle --html` runs that compare snapshot trees:
  `moodle_saved` (4), `moodle_import` (14), `section_hub` (4) and `moodle_storage` (10),
  including their `should_phase04_*` cases. `moodle_live_publish` (4) passes too.
- The in-source tests pass: `storage/import.rs` (2) and `saved.rs` (3).
- The harness tests `local_update`, `note_projection` and the import cases of `cli_json` pass.
- **Forward cross test:** a Rust import, then a TS refresh, gives all `Same`.
- **Reverse cross test:** a TS import, then a Rust refresh, gives all `Same`. Rust
  `validate_metadata`, `list-items` and `rate` accept the manifests TS wrote.

### Phase 5a - Transport (can run in parallel with Phases 2 to 4)

1. **`net/http`** on undici and tough-cookie. Origins, deadlines and DNS are injected through
   constructor options, replacing the `#[cfg(test)]` hooks.
2. **`net/cdp`** on ws, plus the browser lifecycle and `fit_cookie_jar`.
   `tests/support/fake_browser.rs` becomes `fake-browser.mjs`, with the same flag and `TMPDIR`
   assertions. A `ws.WebSocketServer` stands in for the CDP endpoint.
3. **Session payload parsing:** `session::read_payload` and the cookie validation.

Gate:
- the in-source tests of `http` (18) and `browser` (11) pass, ported;
- the `read_payload` cases of `session` (8) pass;
- `moodle_http` (2) and `moodle_browser` (2) pass.

### Phase 5b - Live and web import (after Phases 4 and 5a)

Carry over from the Phase 5a review: call `sweepDeadSessions` where Rust does (`live.rs:520`,
`session.rs:217`, `web.rs:2179`), and point the private URL helpers in `net/urls.ts` and
`net/html.ts` at the Phase 3 `import/` versions.

1. Port `live.rs` (the collector and `page_links`), `--live select` end to end, `session.rs`
   (`session_check`, `list_courses`, `import_course`, `check_course`), and `web.rs` (the crawl,
   `links`, `import-links` and the extras refresh).

Gate:
- These in-source tests pass: `live` (8), `web` (18), the rest of `session`, and `cli.rs` tests
  2 to 4.
- `moodle_live` (1) passes.
- These harness tests pass: `moodle_live_cli`, `import_events`, `live_output`, and
  `session_bridge` tests 2 and 3.
- The forward and reverse cross tests pass for web imports.
- **Manual acceptance against real VUT SSO:**
  - fetch a protected course page;
  - download a protected PDF;
  - check expiry and reconnect.

  This is the original Phase 3 acceptance bar. The three ignored `browser_session.rs` tests become
  an opt-in vitest project.

### Phase 6 - Plugin imports and packaging

1. The plugin spawns the bundled TS `cli.mjs` for imports, using the runtime chosen in Phase 0.
2. Update `install.sh` and the README. Publish an npm `bin` package for terminal use.
3. Fix the stale `FPT_BIN` fallbacks in `obsidian-plugin/tests/backend.test.ts:7` and
   `integration.test.ts:16`. Check whether `start.test.ts`, `graph-layout.test.ts` and
   `inspector-model.test.ts` spawn the CLI.

Gate:
- the plugin suite and `integration.test.ts` pass against the TS CLI;
- a manual Obsidian smoke test on a real vault passes, covering a saved import, a live import, a
  web import, cancellation, and expiry.

### Phase 7 - Cutover

1. Snapshot the vault (a git commit or a tar archive) before the TS CLI first writes to it.
2. Use TS on the real vault for one week. Downgrade path: reinstall the Rust binary. The Phase 4
   and 5b reverse cross tests guarantee that Rust reads TS-written state.
3. Then delete `src/`, the Rust tests, `Cargo.*`, `tools/rust-golden` and the Rust CI leg. Keep
   the goldens as plain fixtures.

Gate: the full TS suite is green, and the user approves the deletion.

## Test accounting

| Rust tests | Count | Destination |
|---|---|---|
| Black-box `tests/*.rs` (10 files) | 77 | harness: Phase 0, then gates in Phases 2, 4 and 5b |
| Library-level `tests/*.rs` (14 files) | ~74 | TS unit tests or black-box ports: Phases 1, 3, 4, 5a and 5b, as listed in each gate |
| In-source `#[cfg(test)]` | 79 | `http` 18 and `browser` 11 (5a); `web` 18, `live` 8 and the rest of `session` (5b); `session` `read_payload` (5a); `saved` 3 and `import` 2 (4); `projection` 4, `adopt` 2 and `manifest` 1 (1); `cli` 4 (2 and 5b) |
| Ignored, real SSO | 3 | opt-in vitest project (5b) |
| Plugin tests needing a CLI | 14 | Phases 2 and 6 |

## Agents and models

Available routing: categories run Claude first, with GPT only as a quota fallback. Sonnet 5.5
backs `deep-low` and `unspecified-high`; Opus 5.5 backs `deep-high`, `architect` and `ultrabrain`.
The `plan-reviewer` agent is gated behind the user-started ulw-plan workflow, so a GPT model
cannot be chosen directly.

The rule: the reviewer is never the model that wrote the phase. Phases 3 and 4 also get a second
reviewer that recomputes the goldens independently.

| Phase | Implementer | Reviewer |
|---|---|---|
| 0 harness + goldens | Sonnet (`deep-low`) | Opus (`architect`) |
| 1 storage salvage | Sonnet | Opus |
| 2 CLI | Sonnet | Opus |
| 2P plugin in-process | Sonnet | Opus |
| 3 pure import layers | Opus (`deep-high`) | Sonnet + golden recheck |
| 4 publication / saved import | Opus | Sonnet + golden recheck |
| 5a transport | Sonnet | Opus |
| 5b live and web import | Opus | Sonnet |
| 6 plugin and packaging | Sonnet | Opus |

Phase 5a runs in its own worktree, alongside Phases 2 to 4. It shares only Phase 1 storage and
does not touch `storage/import.rs` or `refresh`.

## Risks

| Risk | Mitigation |
|---|---|
| False "changed" verdicts on existing subjects after the switch | Byte-identical sidecar and Markdown goldens (Phase 3); forward and reverse cross tests (Phases 4 and 5b) |
| TOML edits drift from `toml_edit` in untested shapes | Differential fuzz (Phase 1); `smol-toml` validates every write before publish |
| turndown's domino parse disagrees with parse5 | Parse differential and goldens (Phase 3); fallback to the htmd walker over parse5 |
| Study writes during an import force the import to retry | Per-subject writer queue in the plugin (Phase 2P) |
| Rust work lands in parallel (Phase 4 safe re-import in Rust is mid-flight; `stable` and fix branches keep moving) | Freeze Rust feature work (open decision 1), or port each Rust change with its tests; the harness against both CLIs catches misses |
| Obsidian's embedded Node is too old for undici 8, or RunAsNode is disabled | Measured in Phase 0; pin undici to match, or use system `node` |
| Live SSO can't run in CI | Fake browser and fake CDP in CI; scripted manual acceptance (Phase 5b) |
| A bad TS write damages the real vault | Vault snapshot and documented downgrade path (Phase 7), proven by the reverse cross tests |
| Windows/macOS fs differences (`link`, directory fsync, EPERM on rename) | Same behaviour as Rust today; test on macOS (the `mac-fix` branch shows macOS users) |

## Open decisions

1. **Freeze Rust feature work?** Recommended: yes, including the in-flight safe re-import plans
   (Phase 4 of the Rust roadmap), until Phase 4 of this plan lands. Then continue that feature in
   TS.
2. **Plugin runtime for the bundled CLI.** Recommended: Electron's Node (`ELECTRON_RUN_AS_NODE`)
   if Phase 0 shows it works and is new enough; otherwise system `node` (Node 22 is already a
   README requirement). A Node SEA binary (73 MB, probed clean) only if neither works.
3. **Markdown engine.** Recommended: turndown with custom rules (it reuses a library and passed
   the probe), behind the Phase 3 parse differential. The htmd walker over parse5 is the
   fallback.
4. **Distribution.** Recommended: an npm `bin` package plus the CLI bundled into the plugin, with
   no SEA binaries.
