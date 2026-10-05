# Browser-authenticated live Moodle import

Date: 2026-10-04
Status: Approved by the user on 2026-10-04; native implementation planning in progress
Workflow: GSD Phase 3, initialized with `gsd-sdk query init.plan-phase 3`

## Approved goal

The user explicitly moved browser-based Moodle/VUT SSO into Phase 3 after the
VUT-Bearer route failed. The student logs in in a browser, and the CLI imports one
course's pages and protected attachments into portable subject Markdown and TOML.
Actual protected page/file retrieval remains the acceptance requirement.

The earlier OAuth-only restriction is superseded by context D-17–D-19. The existing
saved importer, personal-state preservation and Obsidian link rules remain the
foundation. Bulk-semester import remains Phase 6.

## Proposed user flow

```sh
cargo run --locked -- import-moodle \
  --url "https://moodle.vut.cz/course/view.php?id=302503" \
  --destination "/path/to/IAL" \
  --depth 1
```

The command opens a dedicated Chrome/Chromium window at the selected course. The
student completes VUT SSO and MFA normally. The CLI detects return to genuine Moodle
content, transfers only the relevant Moodle cookies into its in-memory session,
and verifies the same course via HTTP before starting the import. Passwords are
entered only in the browser; the CLI does not fill/read login forms.

`--html` and `--url` are mutually exclusive. Existing saved commands continue to
work without a browser. `--code` retains the existing title-code validation.
`--depth` controls linked selected-course pages, default 1; it does not constrain
direct attachments found on those pages. `--browser PATH` optionally selects a
Chrome/Chromium executable. The initial connector discovers installed compatible
Chrome/Chromium binaries; Firefox is not silently treated as CDP-compatible.

An explicit course URL is the first vertical slice and supports the supplied IAL
course. The subsequent Phase 3 plan adds term/course selection from the authenticated
`local/customfrontpage/index.php` when `--url` is omitted, using the selected active
semester destination convention. This does not enable bulk import.

## Browser/session boundary

- Launch only a process owned by this import, with a new private temporary
  `--user-data-dir`. Never attach to the student's existing browser/profile.
- Chrome 136+ requires a non-default profile for remote debugging. Chrome 153 is
  installed in this environment; this is a capability check, not a successful login.
- Use loopback-only remote debugging, an ephemeral port and `DevToolsActivePort`
  discovered beneath the owned profile. Validate both HTTP and WebSocket endpoints
  as that exact loopback address/port before connecting.
- Use a small bounded CDP request/response loop over WebSocket, matching IDs and
  tolerating unrelated events. Poll a read-only Moodle origin/content-ready predicate
  in the owned tab. Do not inspect SSO form inputs or credentials.
- Call target-scoped `Network.getCookies` with explicit Moodle URLs, not unrestricted
  browser cookie collection. Retain only matching Moodle cookie domains/paths and
  relevant expiry/security attributes. Do not transfer VUT SSO cookies to the CLI.
- Load the filtered cookies into `reqwest::cookie::Jar` in memory, scoped to Moodle.
  Verify genuine selected-course HTML through HTTP; cookie existence alone is not
  evidence that the session works.
- Initial login timeout: 10 minutes, with readable waiting state and cancellation
  when the owned browser closes. CDP/HTTP operations have bounded read/connect
  timeouts; waiting for login must not become an unbounded socket read.
- Close only the owned browser and remove only the owned profile/staging directories
  on success, cancellation or error. On cleanup failure, report a safe cleanup path,
  without cookie data, and never claim it was deleted.

Browser authentication data temporarily exists in the owned browser profile under
OS temporary storage. The application does not keep it between imports or serialize
it into subject folders, Markdown, TOML, `.fpt.toml` or logs. This first version
requires login again for a new live command rather than retaining a cookie cache.

## HTTP and content verification

Reuse reqwest/tokio, with one Moodle-authenticated client for course/activity/file
requests and a separate unauthenticated client for direct external downloads.

- Validate the input as an HTTPS Moodle course URL with a numeric course ID.
- Disable automatic redirects. Follow a finite redirect chain only after validating
  each target; Moodle cookie requests remain on the approved Moodle origin.
- A redirect to SSO/login is an expired/failed-session result. Do not follow it with
  app credentials, save the login page as study material, or silently switch auth.
- Require successful HTML content with matching course context before normalization.
  A permission/error page or HTTP-200 login form is not a usable course.
- Keep page traversal on the selected Moodle course and useful activity types.
  Forums/quizzes stay source links; other courses and external pages are not crawled.
- Stream each file to an owned staging file with timeout and byte accounting.
  Validate expected content: an HTML login/error body cannot become a PDF/archive.
  The live acceptance PDF must have its real PDF signature.
- Direct external files permitted by D-08 use the public client, with no Moodle
  cookies/authorization. Successful URL-proven downloads may become local links;
  filename coincidence alone still cannot localize an external saved-page link.
- A file failure retains source identity and a visible failure, while other files
  continue. If no protected Moodle attachment is retrieved, report partial live
  results and leave LIVE-04/Phase 3 open.

Use a 10 MiB page limit, 100 accepted course pages and five redirect hops initially,
matching the saved importer scale. `--max-file-mib` defaults to 512 and accepts a
positive integer; larger direct files remain visible with a size-limit diagnostic
and can be retried with a higher limit. Enforce the limit on streamed bytes, not
only Content-Length. Files do not inherit the much smaller HTML-page limit.

## Shared importer integration

Refactor at existing boundaries rather than duplicate the saved pipeline:

1. Separate Moodle DOM normalization from local sibling-file scanning. A live
   adapter can normalize fetched HTML strings with verified source context; the
   saved adapter retains its read-only local scanner and existing tests.
2. Split `import_saved` into its input adapter and a shared publication operation.
   The shared operation accepts the normalized Course plus verified source-material
   associations and the explicit destination.
3. A live download supplies its original URL/source identity and owned staging path.
   This explicit provenance bypasses filename guessing, including external files;
   it does not bypass path safety, code/course identity checks or no-clobber writes.
4. Feed verified staged bytes to existing source/work upserts and artifact publication.
   Retain manual titles/comments/ratings/subtasks, immutable versions and alias
   conflict refusal. Existing annotated destination bytes are not upstream content.
5. Build local links only from successfully published/verified artifacts, including
   actual version/collision paths. Retain the established cycle-link policy.

Downloaded source HTML is normalized in memory; browser/cookie responses and raw
account chrome are not durable subject artifacts. Private download staging lives
outside the subject and is cleaned after successful publication or error handling.

## Dependencies and files

Proposed new direct dependencies, verified as documented releases:

- `tungstenite = "=0.30.0"`: bounded local CDP WebSocket transport; no extra TLS backend
  needed for the verified loopback `ws://` connection.
- `serde_json = "=1.0.151"`: CDP/discovery JSON; no separate serde derive dependency
  required for the small validated protocol envelopes.

Enable reqwest's `cookies` feature and explicit tokio runtime/time features as
needed, preserving current versions and unrelated Cargo edits. No browser framework,
Node helper/runtime requirement, browser install or unconstrained cargo update.
These dependency changes are proposed here and are not installed yet.

Expected responsibilities:

- `src/import/browser.rs`: owned browser lifecycle, CDP, Moodle cookie handoff.
- `src/import/http.rs`: origin-scoped session, bounded requests/downloads, redacted errors.
- `src/import/live.rs`: selected-course fetch traversal and verified material records.
- `src/import/moodle.rs`: reusable DOM normalization plus preserved saved adapter.
- `src/import/saved.rs`: shared non-destructive publication entry point.
- `src/cli.rs`: live options, session waiting state and term/course selection.

## Verification and execution checkpoint

Use std-based loopback HTTP/WebSocket fixtures and temporary files for automated
tests: CDP ID/event handling, close/timeout/cancellation, private-profile cleanup,
cookie origin/path isolation, rejected SSO redirects/HTTP-200 login content,
protected PDF verification, direct-external credential isolation, file failures,
selected-course/depth limits, publication/progress preservation and relative links.
Keep existing 83 saved/local tests green. No production test-reset hooks or real
credential fixtures are needed.

Then run one real browser-login acceptance with the student's participation, using
a temporary destination first. Verify the IAL protected course and at least one
protected PDF, inspect Markdown/local links and repeat to test preservation. Record
only sanitized stage/status evidence. Browser launch or successful mock fixtures
alone cannot complete LIVE-04.

## Evidence sources

- `03-LIVE-ACCESS-PROBE.md`: current VUT API/Moodle access boundary.
- https://developer.chrome.com/blog/remote-debugging-port : non-default profile requirement.
- https://chromedevtools.github.io/devtools-protocol/tot/Network/ : target-scoped cookies.
- ChromeDevTools protocol browser JSON: `Network.getCookies.urls` explicitly scopes retrieval.
- https://docs.rs/reqwest/0.13.5/reqwest/cookie/struct.Jar.html : cookie provider API;
  implementation must use the repository's locked reqwest version unless required otherwise.
- https://docs.rs/tungstenite/0.30.0/tungstenite/ : WebSocket transport.
- https://docs.rs/serde_json/1.0.151/serde_json/ : JSON handling.

The installed browser and documented APIs make this design implementation-ready for
review. The actual Moodle cookie handoff and protected-file success are unverified
until the real acceptance checkpoint runs.
