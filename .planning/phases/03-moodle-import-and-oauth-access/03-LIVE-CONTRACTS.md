# Live Moodle implementation contracts

Spec: `03-BROWSER-SSO-DESIGN.md`, approved 2026-10-04. Execution: Native, only after implementation authorization. GSD frontmatter/XML takes precedence over the writing-plans document template.

## Global constraints

- Preserve all dirty saved/local code and unrelated Cargo changes. No staging, commits, branches, worktrees, `.env` reads, OAuth retries or changes to `src/logic/vutis/auth.rs`. No roadmap/state changes. Planning itself does not authorize execution.
- Only new direct crates: `tungstenite = "=0.30.0"`, `serde_json = "=1.0.151"`. Add reqwest `cookies` and tokio `rt`, `net`, `time` as required without changing existing version constraints/resolutions unnecessarily. No Node, browser framework, extra TLS backend or browser installation. Ordinary lockfile/transitive/build-script review during authorized execution; approved packages do not require another speculative permission gate.
- HTTPS exact `https://moodle.vut.cz` for authenticated requests. Public HTTP(S) direct files use a separate cookie-free, authorization-free client. Disable automatic redirects, Referer and system proxies for these bounded clients; preserve normal TLS validation. Maximum five redirect hops, each revalidated. Reject userinfo/control characters/secret query keys through existing `clean_url` policy. Never print reqwest/CDP/browser error debug values.
- HTML: 10 MiB decoded bytes/page, at most 100 accepted pages; depth default 1 (root = 0). File limit default 512 MiB, positive integer with checked MiB multiplication and usize capacity validation. Stream bytes, not only Content-Length. Serial downloads/publication; no archive expansion or execution.
- Browser: fresh owned private temporary profile, loopback debugging with ephemeral port, no reuse/attachment to existing profiles/processes. Never add `--no-sandbox` or `--remote-allow-origins=*`. Host-specific changes require an observed failure and review, not blanket bypasses.
- All authenticated state stays in memory or the owned temporary browser profile. No raw HTML/account DOM/cookies/CDP responses in subject files, fixtures, logs or evidence. Display only sanitized educational labels and enumerated stage/status results.

## Existing interfaces and invariants

`import_saved(&Path, &Path, Option<&str>) -> Result<ImportReport, String>` remains unchanged. Actual `Course` currently includes `input_dir: PathBuf`; `Activity.capture` and `Section.capture_dir` are optional filesystem provenance. Current `saved.rs` resolves local files and collects full-buffer `ArtifactInput`s before publishing. Refactor these boundaries, not the renderer/storage semantics.

```rust
// Existing src/storage/import.rs -- keep public API compatible
pub struct ArtifactInput {
    pub id: String, pub owner_source_id: String, pub work_item_id: Option<String>,
    pub source_url: String, pub source_urls: Vec<String>, pub preferred_path: String,
    pub upstream: Vec<u8>, pub rendered: Vec<u8>, pub reuse_local: Option<PathBuf>,
}
pub fn publish_artifact(subject: &Path, doc: &mut DocumentMut,
    input: &ArtifactInput) -> Result<PublishedArtifact, String>;
pub fn record_failure(doc: &mut DocumentMut, input: &ArtifactInput,
    status: &str, message: &str) -> Result<(), String>;
```

Use existing upsert_section/upsert_work, artifact_for_url, artifact_baselines, select_artifact_path, validate_metadata and checked manifest writes. Preserve comments, personal titles/ratings/done/subtasks, manual files, immutable upstream/rendered baselines, numbered collision/version copies, missing-path restoration and cycle-edge policy. Never use annotated destination bytes as upstream. Existing aliases can never silently merge two existing work rows.

## New HTTP contracts — 03-05

Definitions belong in `src/import/http.rs`. Structs containing cookies/client/protocol data do not derive Debug. LiveError implements Display using static stage/code only; neither source URL queries nor raw underlying errors are interpolated.

```rust
pub struct LiveError { pub stage: &'static str, pub code: &'static str }
pub struct Limits { pub depth: u32, pub max_file_bytes: u64 }
impl Limits { pub fn new(depth: u32, max_file_mib: u64) -> Result<Self, LiveError>; }
pub struct CourseTarget { pub url: reqwest::Url, pub course_id: String }
pub fn course_target(url: &str) -> Result<CourseTarget, LiveError>;
pub struct VerifiedPage { pub source_url: String, pub html: String }
pub struct OwnedStage { /* private unique root + owned paths */ }
impl OwnedStage {
    pub fn new(parent: &Path) -> Result<Self, LiveError>;
    pub fn root(&self) -> &Path;
    pub fn cleanup(&mut self) -> Result<(), LiveError>;
}
pub struct StagedFile {
    // All fields private. Construction is owned by the completed downloader.
    source: crate::import::Source, owner_id: String,
    original_url: String, final_url: String, path: PathBuf,
    bytes: u64, protected_moodle: bool,
    stage_root: PathBuf, max_bytes: u64,
}
impl StagedFile {
    pub fn source(&self) -> &crate::import::Source;
    pub fn owner_id(&self) -> &str;
    pub fn original_url(&self) -> &str;
    pub fn final_url(&self) -> &str;
    pub fn path(&self) -> &Path;
    pub fn bytes(&self) -> u64;
    pub fn protected_moodle(&self) -> bool;
    pub fn protection_warning(&self) -> Option<LiveError>;
    pub(crate) fn stage_root(&self) -> &Path;
    pub(crate) fn max_bytes(&self) -> u64;
}
pub struct MoodleSession { /* private approved origin, Arc<Jar>, two clients */ }
impl MoodleSession {
    pub fn new(jar: std::sync::Arc<reqwest::cookie::Jar>) -> Result<Self, LiveError>;
    pub async fn page(&self, url: &reqwest::Url) -> Result<VerifiedPage, LiveError>;
    pub async fn download(&self, file: &crate::import::FileReference,
        stage: &mut OwnedStage, limits: &Limits) -> Result<StagedFile, LiveError>;
}
pub fn verify_course_document(page: &VerifiedPage, target: &CourseTarget)
    -> Result<(), LiveError>;
```

`page` checks successful HTML MIME/purpose and rejects login/error documents. `verify_course_document` additionally requires selected course body marker, genuine course sections and heading; unknown/foreign/HTTP-200 login fails before acceptance. `download` requires nonempty successful completed bytes, checks MIME and a bounded prefix, rejects HTML/login/permission errors even when labeled application/pdf; PDF requires `%PDF-`. ZIP expects ZIP magic; SVG may be valid XML, not automatically mistaken for HTML. Extensionless responses with attachment disposition or non-HTML media MIME are supported; missing MIME can succeed with a recognized signature or explicit plaintext-file evidence, not arbitrary HTML. Preserve source URLs and functional queries; final redirect URL is provenance, not a replacement identity. A Moodle resource endpoint redirect to a public file is followed only by switching to the public client and validating public addresses; it cannot count as protected Moodle proof. SSO/login redirect is always an access error, not a public-download switch.

Public address policy rejects loopback, private, link-local, multicast, unspecified and metadata addresses (IPv4, IPv6, mapped IPv4) on initial URL and every hop. Resolve DNS using tokio, validate all resolved addresses, then bind reqwest connection resolution to those exact approved addresses for that hop (ClientBuilder resolve_to_addrs); no second unchecked lookup or proxy. Unit tests exercise internal injected resolver/client transport under cfg(test); production CLI cannot enable loopback network fetching. Browser debugging is a separate explicitly owned loopback boundary, never governed by a general fetch bypass.

Stage allocation uses create_new/unique directories, Unix mode 0700 directory and 0600 files, regular no-symlink owned paths. StagedFile internally retains its trusted stage root and byte limit so publication can validate containment/size through accessors without trusting caller-created paths. Partial stage bytes are removed on interruption/limit/MIME failure. Explicit cleanup runs on every outcome, with Drop fallback. Cleanup failure reports only its owned safe path, never asserts deletion, and retains the original failure as well. Ten-second connect, 30-second request headers/CDP operation, 60-second per-chunk idle and finite total download (30 minutes) deadlines; login 10 minutes. Tests supply short deadlines through internal constructors, not production reset flags.

`protected_moodle` requires completed authenticated Moodle bytes plus an anonymous cookie-free control that cannot retrieve accepted file content. Same origin/cookie existence alone is not protection proof. Control requests use the same origin/hop/MIME policy and bounded prefix reading; abort accepted public binary control bodies without staging a second full download, mark protection false. Anonymous login/permission/SSO redirect counts as denial; generic transport failure does not prove protection and yields a visible unverified-protection diagnostic. Known actual IAL gate independently asserts this distinction. A direct public external attachment never has protected_moodle=true.

## New browser contracts — 03-06

```rust
pub struct BrowserOptions { pub executable: Option<PathBuf>, pub start_url: reqwest::Url }
pub struct BrowserSession { /* owned child/profile, persistent browser websocket */ }
impl BrowserSession {
    pub fn login(options: &BrowserOptions) -> Result<Self, LiveError>;
    pub fn cookies_for(&mut self, urls: &[reqwest::Url])
        -> Result<std::sync::Arc<reqwest::cookie::Jar>, LiveError>;
    pub fn cleanup(&mut self) -> Result<(), LiveError>;
}
```

Concrete CDP route: one persistent browser WebSocket from DevToolsActivePort. On THAT connection issue Target.createTarget with the validated start URL; keep returned targetId. Target.attachToTarget(targetId, flatten=true) returns a sessionId valid only on that connection. All Runtime.evaluate and Network.getCookies messages carry that sessionId. Never send Network commands to bare browser target or reuse sessionId on another connection. No global Storage.getCookies/Network.getAllCookies, full DOM serialization or account-input reads.

Parse DevToolsActivePort only within the owned profile. Exact `127.0.0.1:<port>` HTTP `/json/version` and browser `ws://127.0.0.1:<port>/devtools/browser/<id>` must agree with owned file path/port; reject credentials, queries, fragments, nonloopback hosts, other ports and discovery redirects. CDP bounded text frames (1 MiB), monotonic u64 request IDs, one request at a time, strict result/error envelopes and session matches; skip bounded unrelated events, handle ping/pong/close, cumulative response deadline survives event floods. Validate every JSON Value field before use; errors are static codes.

Poll a read-only expression that checks location.origin first and returns booleans for course body marker/sections or #customfrontpage only on Moodle. It does not read form fields, document HTML, localStorage or SSO DOM. Cookies requested only once Moodle-ready. Network.getCookies includes explicit approved URLs for course, customfrontpage and discovered Moodle file/activity paths; refresh jar for newly discovered relevant paths with cookies_for while owned browser remains alive. Filter cookie domains to `moodle.vut.cz` or `.moodle.vut.cz` (reject broad `.vut.cz`), matching path, finite expiry/session/security fields and valid names/values; reject CRLF/invalid attributes. Build Set-Cookie values solely in memory for Jar.add_cookie_str with Domain, Path, expiry-derived Max-Age, Secure, HttpOnly and SameSite, letting Jar enforce URL/path/expiry. Reject unsupported partitioned cookies rather than widen scope. Empty/expired cookies do not prove access. HTTP verification is mandatory after handoff.

Launch discovered google-chrome/chromium/chromium-browser or explicit executable directly, not a shell. Args: new user-data-dir, --remote-debugging-address=127.0.0.1, --remote-debugging-port=0, --no-first-run, --no-default-browser-check. Null browser stdout/stderr to avoid secret debug logs. Bounded process exit polling and kill/wait only owned child; profile removed after process stops. Window-close cancellation and login timeout are safe errors. Test fake browser utility owns only fixture profile and emulates DevToolsActivePort/HTTP/CDP. Never introduce production test-reset knobs. Uncatchable OS termination cannot guarantee cleanup; document safe orphan path recovery, no persistent session cache.

## Shared DOM/model contracts — 03-08

```rust
// Add to Course; change input_dir from PathBuf to Option<PathBuf>.
// Saved = Some(canonical input directory); live = None. No manufactured local capture.
// Course.direct_files: BTreeMap<String, Vec<FileReference>> keyed by actual section source ID.
pub fn read_course_html(html: &str, source_url: &str, code: Option<&str>)
    -> Result<crate::import::Course, String>;
pub fn apply_activity_html(course: &mut crate::import::Course,
    source_url: &str, html: &str) -> Result<(), String>;
pub fn apply_section_html(course: &mut crate::import::Course,
    source_url: &str, html: &str) -> Result<(), String>;
```

Reuse read-only saved scanner around string/DOM functions; read_saved_course still derives its validated saved base URL, then sets input_dir/captures. Live passes actual verified source URL, not guessed anchors. Root data-id must cross-check module sourceURL numeric id; activity source URL, body course-N/cmid-N and body page type must all match known selected-course module. `apply_activity_html` does not require root h1/course sections. `apply_section_html` requires selected course plus known section ID and merges educational content into that section, never replaces whole course from a partial page. Error strings: `missing-course-context`, `foreign-course`, `unknown-module`, `module-id-mismatch`, `invalid-activity-type`, `unknown-section`, `login-or-error-page`; adapter turns these into existing Diagnostic codes, safe messages.

Extract all useful direct links in section summaries and activity inline/detail fragments with scraper: a[href] extension/resource/pluginfile hints and a[download], img[src], video/audio[src], source[src], object[data]. Skip theme/account chrome, unsafe URLs, external HTML pages and forum/quiz actions. Support mod/assign as Assignment. Root useful content belongs to its observed section; do not synthesize a section/activity/progress task. A summary reference whose exact canonical URL already has one uniquely observed module owner reuses that module FileReference and link target, not a second course-level work. If multiple module owners claim that URL, preserve existing distinct module semantics, report ambiguous-summary-owner, and do not invent another root work. Otherwise `direct_files` owner_id is COURSE id; key carries real section ownership; file work source id is course + ':file:' + normalized URL. Same course-level URL repeated across summaries gets one work, deterministic first observed section. Reconcile summaries after accepted activity details so newly observed exact ownership also prevents duplication. Activity files retain module ownership; assignment support files are artifacts only. Do not coalesce distinct module/course owners by bytes or filename.

## Shared publication contracts — 03-09

```rust
pub enum MaterialInput<'a> { Saved, Live(&'a [MaterialResult]) }
pub struct MaterialResult {
    pub reference: crate::import::FileReference,
    pub staged: Result<StagedFile, LiveError>,
}
pub fn publish_course(course: &crate::import::Course, destination: &Path,
    materials: MaterialInput<'_>) -> Result<crate::import::ImportReport, String>;
```

Define MaterialInput/MaterialResult in mod.rs during 03-08 so parallel downstream plans share concrete types. Make saved module public in 03-08 and factor its existing saved-only publication into an implemented private helper. Implement publish_course in saved.rs during 03-09; consumers import crate::import::saved::publish_course, avoiding mod.rs ownership overlap with 03-10. Saved uses Some input_dir and original matcher; Live rejects filesystem capture fields and resolves ONLY exact reference source+owner+original_url staged associations (including external files). Check stage root ownership, regular path, recorded byte size/limit before publication; no subject path adoption from equal basenames. StagedFile construction fields involving owned path/protection must be restricted to the downloader; expose accessors if needed rather than allowing callers to forge trust. MaterialResult failure preserves work/source and old usable artifact, persists safe diagnostic and aliases, continues other files.

Replace eager binary_inputs with lightweight pending descriptors and load ONE bounded file just before publish_artifact. Vec API means approximately two incoming file-sized buffers plus sequential old-baseline/comparison buffers; it is NOT constant-memory end-to-end. Bound every material read to validated max bytes + 1, release file buffers before next material; never retain a Vec of binary ArtifactInputs. Stream networking to disk, retain only paths/results. Keep existing exact byte baselines/no-clobber logic; don't replace it with hashes or adopt edited local bytes. Failure alias metadata must be validated against primary AND alias owner/URLs; two distinct artifacts claiming same owner+canonical alias are rejected pre-publication. Retain successful old links if regular/safe, use real final published collision/version paths for new links.

Saved-input size policy: preserve the existing offline command with no new fixed
512 MiB cap and no live limit flag. Open each safe regular source, obtain its size
from that open file's metadata, check addressable capacity and checked `size + 1`,
then read through `take(size + 1)` into one fallibly allocated buffer. Require the
completed read length to equal the observed size; growth/truncation returns a
visible `saved-source-changed` failure and retains any prior usable artifact. Stable
large files remain supported subject to existing address-space/allocation capacity.
Saved baseline reads use the same observed-size bounded helper. This is a bound
against an unbounded/changed stream, not a new maximum size or constant-memory
claim. Live staged reads separately enforce downloader-recorded `bytes()` and
`max_bytes()` and trusted stage containment.

## Collection and command contracts — 03-10–12

```rust
pub struct LiveCollection {
    pub course: crate::import::Course, pub materials: Vec<MaterialResult>,
    pub protected_files: usize, pub truncated: bool, pub access_expired: bool,
}
pub async fn collect_course(session: &mut MoodleSession, browser: &mut BrowserSession,
    target: &CourseTarget, code: Option<&str>, limits: &Limits,
    stage: &mut OwnedStage) -> Result<LiveCollection, LiveError>;
pub struct EnrolledCourse { pub url: String, pub title: String, pub code: Option<String> }
pub struct MoodleTerm { pub title: String, pub courses: Vec<EnrolledCourse> }
pub fn read_frontpage(html: &str, source_url: &str) -> Result<Vec<MoodleTerm>, String>;
```

MoodleSession supports updating its shared Jar from browser.cookies_for relevant URLs without rebuilding its origin policy; define `replace_cookies(&mut self, Arc<Jar>) -> Result<(),LiveError>` in 03-05. Initial course access failure returns Err; later expiry returns validated partial collection with access_expired=true and failures for unattempted files. Serial breadth-first useful-page traversal: root depth 0; only selected root's verified numeric modules/sections enter registry. At each page check requested/final canonical identity plus course/module context before accepting or following links. Cross-links to known modules may be queued at next depth; unknown modules, foreign courses, forums/quizzes, external pages/edit/submission URLs remain links. Deduplicate normalized identities, stop cycles, cap accepted pages including root; visible diagnostics/truncated state when budget cuts reachable pages. Files on accepted pages are not another depth level. Refresh target-scoped path cookies before file requests, not unrestricted collection.

CLI shapes (existing pair-only flags remain):

1. `import-moodle --html PATH --destination DIR [--code CODE]`: unchanged offline; rejects every live-only flag and never launches browser/reads semester preferences.
2. `import-moodle --url HTTPS_COURSE_URL --destination DIR [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE]`: explicit live; no --live or --semester. Destination independent of malformed preferences.
3. `import-moodle --live select [--semester YEAR/TERM] [--browser PATH] [--depth N] [--max-file-mib N] [--code CODE]`: --url omitted, --destination/--html forbidden. `select` is the required value for pair-only parser, not boolean syntax. Resolve active semester from explicit > shell active > last_semester; require a valid existing semester before browser launch; do not set preferences during import. Authenticate customfrontpage, prompt numbered term then ONE course, EOF/invalid selections cause safe cancellation/re-prompt with finite input; selected source term does not change local destination. Reuse same browser/session, fetch selected course, confirm/supply missing code; conflicts fail. Existing unique CODE subject in active semester is reused subject to course identity checks; duplicate code refuses. Otherwise create CODE-title, transliterate Czech diacritics to ASCII for workspace::slug; unknown unsafe punctuation converted to separators, empty slug uses validated code. No bulk or term->semester guessing.

Explicit live wiring in 03-11 uses real browser/session + collect_course + publish_course, sync CLI current-thread Tokio runtime. Both success/error paths explicitly cleanup owned resources. Live report distinguishes page verified, protected count, file failures/truncated and publication failures; no protected Moodle file => publish usable partial results with failures, return non-success and keep LIVE-04 open. Ordinary file failure continues, session expiry during traversal terminates further authenticated requests and publishes already validated partial material safely, non-success. Never automatically relogin/OAuth retry. CLI prints waiting instructions and close-window cancellation, not browser stderr/account data. Real process tests use fake browser for lifecycle/error paths, not a production loopback-fetch override. Successful whole-pipeline fixture tests call CLI orchestration with cfg(test) internal transport factories; real production success is established by ignored actual acceptance.

## Concrete test seeds (copy to owning suites, then extend)

03-05 `tests/moodle_http.rs` (public policy tests; real loopback transport cases are internal cfg(test) tests using the same implementation):
```rust
use fit_progress_tracker::import::http::{course_target, Limits};
#[test]
fn should_reject_unsafe_targets_and_zero_limit() {
    assert_eq!(course_target("https://moodle.vut.cz/course/view.php?id=302503").unwrap().course_id, "302503");
    for u in ["http://moodle.vut.cz/course/view.php?id=1", "https://moodle.vut.cz.evil.test/course/view.php?id=1", "https://u:p@moodle.vut.cz/course/view.php?id=1"] {
        assert_eq!(course_target(u).err().unwrap().code, "invalid-course-url");
    }
    assert_eq!(Limits::new(1, 0).err().unwrap().code, "invalid-file-limit");
    assert_eq!(Limits::new(1, 512).unwrap().max_file_bytes, 536_870_912);
}
```

03-08 `tests/moodle_live_dom.rs`:
```rust
use fit_progress_tracker::import::moodle::{read_course_html, apply_activity_html};
#[test]
fn should_bind_live_activity_to_requested_module_and_course() {
    let mut c = read_course_html(include_str!("fixtures/moodle/ial-course.html"),
        "https://moodle.vut.cz/course/view.php?id=302503", None).unwrap();
    assert!(c.input_dir.is_none());
    let html = include_str!("fixtures/moodle/ial-presentations.html");
    let url = "https://moodle.vut.cz/mod/folder/view.php?id=712821";
    assert_eq!(apply_activity_html(&mut c, url, &html.replace("course-302503", "course-999")).unwrap_err(), "foreign-course");
    assert_eq!(apply_activity_html(&mut c, url, &html.replace("cmid-712821", "cmid-712826")).unwrap_err(), "module-id-mismatch");
    apply_activity_html(&mut c, url, html).unwrap();
    assert!(c.sections[1].activities[0].detail_html.is_some());
}
```

03-11 `tests/moodle_live_cli.rs`:
```rust
use std::process::Command;
#[test]
fn should_reject_mixed_saved_live_flags_before_browser() {
    let out = Command::new(env!("CARGO_BIN_EXE_fit-progress-tracker"))
        .args(["import-moodle", "--html", "missing.html", "--url",
            "https://moodle.vut.cz/course/view.php?id=302503", "--destination", "unused",
            "--browser", "/does/not/exist"])
        .output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("mutually exclusive"));
}
```

No fabricated passing evidence. Each suite must add its named fixture cases before behavior changes, capture behavioral RED then GREEN with nonzero selected counts; compile-only RED is reported honestly. Loopback HTTP/WS fixtures use std listeners, finite request counts/deadlines and fixture-local sentinel cookies. Fake child process tests compile a std-only utility with rustc into owned test temp, no dependencies/scripts in production. Real Chrome tests stay ignored by default, require display/student participation, allocate only under `/tmp/opencode` and never use original subject destinations.

03-09 `tests/moodle_live_publish.rs` public shared-entry seed (trusted staged successful download cases belong to internal saved.rs cfg(test) fixture tests):
```rust
mod support;
use fit_progress_tracker::import::{MaterialInput, moodle::read_saved_course, saved::publish_course};
#[test]
fn should_preserve_shared_saved_publication_on_identical_repeat() {
    let dir = support::collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let out = dir.0.join("output");
    let r = publish_course(&c, &out, MaterialInput::Saved).unwrap();
    assert_eq!(r.work_items, 4);
    let before = support::snapshot(&out);
    publish_course(&c, &out, MaterialInput::Saved).unwrap();
    assert_eq!(support::snapshot(&out), before);
}
```

03-12 `tests/moodle_frontpage.rs` seed:
```rust
use fit_progress_tracker::import::moodle::read_frontpage;
#[test]
fn should_parse_scoped_term_cards_and_refuse_login() {
    let terms = read_frontpage(include_str!("../examples/index.php.html"),
        "https://moodle.vut.cz/local/customfrontpage/index.php").unwrap();
    assert!(terms.iter().any(|t| t.courses.iter().any(|c|
        c.url == "https://moodle.vut.cz/course/view.php?id=302519" && c.code.as_deref() == Some("IFJ"))));
    assert!(read_frontpage(include_str!("fixtures/moodle/login.html"),
        "https://moodle.vut.cz/local/customfrontpage/index.php").is_err());
}
```

## Review focus

1. CDP session IDs scoped to one connection and malformed/flooded envelopes: 03-06 tests.
2. Misleading/missing MIME, HTTP-200 login PDF and external redirect credentials: 03-05 tests.
3. Unlisted/foreign module or data-id mismatch despite same host: 03-08/10 tests.
4. Annotated destination, alias collision, failed publication and bounded sequential loading: 03-09 tests.
5. Cancellation/expiry/cleanup failure including partial import: 03-06/10/11 tests and real gates.
