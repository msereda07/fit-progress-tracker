use super::{FileReference, Source, moodle};
use crate::storage::workspace;
use reqwest::{Client, Response, Url, cookie::Jar, redirect::Policy};
use scraper::Html;
use std::collections::HashSet;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::net::IpAddr;
#[cfg(test)]
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::time::{Instant, timeout_at};

const MOODLE: &str = "https://moodle.vut.cz";
/// FIT website; its course files under `/private/` need its own VUT SSO session.
pub(crate) const FIT: &str = "https://www.fit.vut.cz";
const PAGE_BYTES: u64 = 10 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LiveError {
    pub stage: &'static str,
    pub code: &'static str,
}
impl LiveError {
    pub(crate) fn new(stage: &'static str, code: &'static str) -> Self {
        Self { stage, code }
    }
    /// The caller asked to stop; `Display` is `import: cancelled`.
    pub(crate) fn cancelled() -> Self {
        Self::new("import", "cancelled")
    }
}
impl fmt::Display for LiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.stage, self.code)
    }
}
impl std::error::Error for LiveError {}
pub struct Limits {
    pub depth: u32,
    pub max_file_bytes: u64,
}
impl Limits {
    pub fn new(depth: u32, max_file_mib: u64) -> Result<Self, LiveError> {
        let bytes = max_file_mib
            .checked_mul(1024 * 1024)
            .filter(|n| *n > 0 && *n <= isize::MAX as u64)
            .ok_or(LiveError::new("options", "invalid-file-limit"))?;
        Ok(Self {
            depth,
            max_file_bytes: bytes,
        })
    }
}
pub struct CourseTarget {
    pub url: Url,
    pub course_id: String,
}
pub fn course_target(input: &str) -> Result<CourseTarget, LiveError> {
    let fail = LiveError::new("options", "invalid-course-url");
    let safe = moodle::clean_url(MOODLE, input).ok_or(fail)?;
    let url = Url::parse(&safe).map_err(|_| fail)?;
    if !input.starts_with("https://")
        || url.origin().ascii_serialization() != MOODLE
        || url.path() != "/course/view.php"
        || url.fragment().is_some()
    {
        return Err(fail);
    }
    let ids: Vec<_> = url
        .query_pairs()
        .filter(|(k, _)| k == "id")
        .map(|(_, v)| v.into_owned())
        .collect();
    if ids.len() != 1
        || ids[0].is_empty()
        || !ids[0].bytes().all(|b| b.is_ascii_digit())
        || ids[0].bytes().all(|b| b == b'0')
    {
        return Err(fail);
    }
    Ok(CourseTarget {
        url,
        course_id: ids[0].clone(),
    })
}
pub struct VerifiedPage {
    pub source_url: String,
    pub html: String,
}
fn rejected_html(html: &str) -> bool {
    let doc = Html::parse_document(html);
    doc.select(&moodle::selector(
        ".loginform, form[action*='/login/'], .errorbox, body#page-login-index, body#page-error",
    ))
    .next()
    .is_some()
}
fn login_html(html: &str) -> bool {
    let doc = Html::parse_document(html);
    doc.select(&moodle::selector(
        ".loginform, form[action*='/login/'], body#page-login-index",
    ))
    .next()
    .is_some()
}
pub fn verify_course_document(page: &VerifiedPage, target: &CourseTarget) -> Result<(), LiveError> {
    let fail = LiveError::new("course", "invalid-course-content");
    let url = Url::parse(&page.source_url).map_err(|_| fail)?;
    if url.origin() != target.url.origin()
        || moodle::endpoint_id(&page.source_url, "/course/view.php").as_deref()
            != Some(&target.course_id)
        || rejected_html(&page.html)
    {
        return Err(fail);
    }
    let doc = Html::parse_document(&page.html);
    let marker = format!("course-{}", target.course_id);
    if !doc
        .select(&moodle::selector("body"))
        .any(|b| b.value().classes().any(|c| c == marker))
        || doc
            .select(&moodle::selector(".course-content [data-for='section']"))
            .next()
            .is_none()
        || doc
            .select(&moodle::selector(".page-header-headings h1"))
            .next()
            .is_none()
    {
        return Err(fail);
    }
    Ok(())
}

pub struct OwnedStage {
    root: PathBuf,
    cleaned: bool,
    retain_on_drop: bool,
}
impl OwnedStage {
    pub fn new(parent: &Path) -> Result<Self, LiveError> {
        // The system temp dir may sit behind an OS symlink (macOS: /var -> /private/var).
        let parent = &fs::canonicalize(parent).map_err(|_| LiveError::new("stage", "missing-parent"))?;
        workspace::safe_path(parent).map_err(|_| LiveError::new("stage", "unsafe-parent"))?;
        if !parent.is_dir() {
            return Err(LiveError::new("stage", "missing-parent"));
        }
        for _ in 0..32 {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| LiveError::new("stage", "clock"))?
                .as_nanos();
            let root = parent.join(format!(
                "fpt-session-{}-{stamp}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&root) {
                Ok(()) => {
                    return Ok(Self {
                        root,
                        cleaned: false,
                        retain_on_drop: false,
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return Err(LiveError::new("stage", "create-failed")),
            }
        }
        Err(LiveError::new("stage", "allocation-failed"))
    }
    pub fn root(&self) -> &Path {
        &self.root
    }
    pub(crate) fn retain_on_drop(&mut self) {
        self.retain_on_drop = true;
    }
    pub fn cleanup(&mut self) -> Result<(), LiveError> {
        if self.cleaned {
            return Ok(());
        }
        workspace::safe_path(&self.root).map_err(|_| LiveError::new("cleanup", "unsafe-stage"))?;
        match fs::remove_dir_all(&self.root) {
            Ok(()) => {
                self.cleaned = true;
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                self.cleaned = true;
                Ok(())
            }
            Err(_) => Err(LiveError::new("cleanup", "stage-remove-failed")),
        }
    }
    fn allocate(&self) -> Result<PartialFile, LiveError> {
        if self.cleaned {
            return Err(LiveError::new("stage", "already-cleaned"));
        }
        workspace::safe_path(&self.root).map_err(|_| LiveError::new("stage", "unsafe-stage"))?;
        let path = self.root.join(format!(
            "download-{}.part",
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(&path)
            .map_err(|_| LiveError::new("stage", "file-create-failed"))?;
        Ok(PartialFile {
            path,
            file,
            keep: false,
        })
    }
}
/// Removes `fpt-session-<pid>-*` directories under `parent` that belong to the user
/// owning `own` and to a dead process. A directory whose Chrome `SingletonLock`
/// names a live process is kept. Best effort: returns how many were removed.
pub(crate) fn sweep_dead_sessions(parent: &Path, own: &Path) -> usize {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(uid) = fs::metadata(own).map(|m| m.uid()) else {
            return 0;
        };
        let alive = |pid: u32| {
            let proc = Path::new("/proc");
            // Without /proc liveness is unknown, so nothing is treated as dead.
            !proc.join("self").exists() || proc.join(pid.to_string()).exists()
        };
        let Ok(entries) = fs::read_dir(parent) else {
            return 0;
        };
        let mut removed = 0;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid) = name
                .to_str()
                .and_then(|n| n.strip_prefix("fpt-session-"))
                .and_then(|n| n.split('-').next())
                .and_then(|p| p.parse::<u32>().ok())
            else {
                continue;
            };
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_dir() || meta.uid() != uid || alive(pid) {
                continue;
            }
            let chrome_alive = fs::read_link(path.join("SingletonLock"))
                .ok()
                .and_then(|l| l.to_str()?.rsplit('-').next()?.parse::<u32>().ok())
                .is_some_and(alive);
            if !chrome_alive && fs::remove_dir_all(&path).is_ok() {
                removed += 1;
            }
        }
        removed
    }
    #[cfg(not(unix))]
    {
        let _ = (parent, own);
        0
    }
}
impl Drop for OwnedStage {
    fn drop(&mut self) {
        if !self.retain_on_drop {
            let _ = self.cleanup();
        }
    }
}
struct PartialFile {
    path: PathBuf,
    file: File,
    keep: bool,
}
impl Drop for PartialFile {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_file(&self.path);
        }
    }
}
pub struct StagedFile {
    source: Source,
    owner_id: String,
    original_url: String,
    final_url: String,
    path: PathBuf,
    bytes: u64,
    protected_moodle: bool,
    stage_root: PathBuf,
    max_bytes: u64,
    protection_warning: Option<LiveError>,
}
impl StagedFile {
    pub fn source(&self) -> &Source {
        &self.source
    }
    pub fn owner_id(&self) -> &str {
        &self.owner_id
    }
    pub fn original_url(&self) -> &str {
        &self.original_url
    }
    pub fn final_url(&self) -> &str {
        &self.final_url
    }
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn bytes(&self) -> u64 {
        self.bytes
    }
    pub fn protected_moodle(&self) -> bool {
        self.protected_moodle
    }
    pub fn protection_warning(&self) -> Option<LiveError> {
        self.protection_warning
    }
    pub(crate) fn stage_root(&self) -> &Path {
        &self.stage_root
    }
    pub(crate) fn max_bytes(&self) -> u64 {
        self.max_bytes
    }
}
#[derive(Clone, Copy)]
struct Deadlines {
    headers: Duration,
    idle: Duration,
    total: Duration,
}
impl Default for Deadlines {
    fn default() -> Self {
        Self {
            headers: Duration::from_secs(30),
            idle: Duration::from_secs(60),
            total: Duration::from_secs(30 * 60),
        }
    }
}
pub struct MoodleSession {
    origin: Url,
    jar: Arc<Jar>,
    authenticated: Client,
    fit_origin: Url,
    /// Client with FIT website cookies; only ever sent to `fit_origin`.
    fit: Option<Client>,
    deadlines: Deadlines,
    #[cfg(test)]
    fixture_public: Option<SocketAddr>,
}
fn builder() -> reqwest::ClientBuilder {
    Client::builder()
        .redirect(Policy::none())
        .referer(false)
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
}
pub(crate) fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let b = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_broadcast()
                && !ip.is_documentation()
                && b[0] != 0
                && b[0] < 224
                && !(b[0] == 100 && (64..=127).contains(&b[1]))
                && !(b[0] == 198 && (b[1] == 18 || b[1] == 19))
                && !(b[0] == 192 && b[1] == 0 && b[2] == 0)
        }
        IpAddr::V6(ip) => ip
            .to_ipv4()
            .map(|v| public_ip(IpAddr::V4(v)))
            .unwrap_or_else(|| {
                !ip.is_loopback()
                    && !ip.is_unspecified()
                    && !ip.is_multicast()
                    && !ip.is_unique_local()
                    && !ip.is_unicast_link_local()
                    && ip.segments()[..2] != [0x2001, 0xdb8]
            }),
    }
}
fn safe_url(url: &Url) -> Result<(), LiveError> {
    if moodle::clean_url(url.as_str(), url.as_str()).as_deref() != Some(url.as_str())
        || url.fragment().is_some()
    {
        return Err(LiveError::new("http", "unsafe-url"));
    }
    Ok(())
}
fn sso_url(url: &Url) -> bool {
    url.host_str() == Some("id.vut.cz")
        || url.path().starts_with("/login/")
        || url.path().starts_with("/auth/")
}
impl MoodleSession {
    pub fn new(jar: Arc<Jar>) -> Result<Self, LiveError> {
        let authenticated = builder()
            .cookie_provider(jar.clone())
            .build()
            .map_err(|_| LiveError::new("http", "client-build"))?;
        Ok(Self {
            origin: Url::parse(MOODLE).unwrap(),
            jar,
            authenticated,
            fit_origin: Url::parse(FIT).unwrap(),
            fit: None,
            deadlines: Deadlines::default(),
            #[cfg(test)]
            fixture_public: None,
        })
    }
    pub fn replace_cookies(&mut self, jar: Arc<Jar>) -> Result<(), LiveError> {
        let client = builder()
            .cookie_provider(jar.clone())
            .build()
            .map_err(|_| LiveError::new("http", "client-build"))?;
        self.jar = jar;
        self.authenticated = client;
        Ok(())
    }
    /// Sends `jar` with every request to the FIT website, so its login-only files download.
    pub fn set_fit_cookies(&mut self, jar: Arc<Jar>) -> Result<(), LiveError> {
        self.fit = Some(
            builder()
                .cookie_provider(jar)
                .build()
                .map_err(|_| LiveError::new("http", "client-build"))?,
        );
        Ok(())
    }
    fn fit_client(&self, url: &Url) -> Option<&Client> {
        self.fit
            .as_ref()
            .filter(|_| url.origin() == self.fit_origin.origin())
    }
    fn moodle_url(&self, url: &Url) -> bool {
        url.origin() == self.origin.origin()
    }
    async fn public_client(&self, url: &Url, deadline: Instant) -> Result<Client, LiveError> {
        remaining(deadline)?;
        if self.moodle_url(url) {
            return builder()
                .build()
                .map_err(|_| LiveError::new("http", "client-build"));
        }
        let host = url
            .host_str()
            .ok_or(LiveError::new("http", "missing-host"))?;
        #[cfg(test)]
        if let Some(addr) = self.fixture_public {
            if url.host_str() == Some("127.0.0.1")
                && url.port_or_known_default() == Some(addr.port())
            {
                return builder()
                    .build()
                    .map_err(|_| LiveError::new("http", "client-build"));
            }
        }
        let port = url
            .port_or_known_default()
            .ok_or(LiveError::new("http", "missing-port"))?;
        let addresses: Vec<_> = timeout_at(
            deadline.min(Instant::now() + Duration::from_secs(10)),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| LiveError::new("http", "dns-timeout"))?
        .map_err(|_| LiveError::new("http", "dns-failed"))?
        .collect();
        validate_public_addresses(&addresses)?;
        builder()
            .resolve_to_addrs(host, &addresses)
            .build()
            .map_err(|_| LiveError::new("http", "client-build"))
    }
    async fn fetch(
        &self,
        start: &Url,
        authenticated: bool,
        page: bool,
        deadline: Instant,
    ) -> Result<(Response, Url), LiveError> {
        let mut url = start.clone();
        let mut visited = HashSet::new();
        let mut previous_moodle = self.moodle_url(start);
        for hops in 0..=5 {
            remaining(deadline)?;
            safe_url(&url)?;
            if sso_url(&url) {
                return Err(
                    if self.moodle_url(&url)
                        || (previous_moodle && url.host_str() == Some("id.vut.cz"))
                    {
                        LiveError::new("session", "expired")
                    } else {
                        LiveError::new("file", "login-page")
                    },
                );
            }
            if page && !self.moodle_url(&url) {
                return Err(LiveError::new("http", "foreign-page-origin"));
            }
            if !visited.insert(url.to_string()) {
                return Err(LiveError::new("http", "redirect-loop"));
            }
            let response = if authenticated && self.moodle_url(&url) {
                timeout_at(
                    deadline.min(Instant::now() + self.deadlines.headers),
                    self.authenticated
                        .get(url.clone())
                        .timeout(remaining(deadline)?)
                        .send(),
                )
                .await
            } else if let Some(client) = self.fit_client(&url) {
                timeout_at(
                    deadline.min(Instant::now() + self.deadlines.headers),
                    client.get(url.clone()).timeout(remaining(deadline)?).send(),
                )
                .await
            } else {
                let client = self.public_client(&url, deadline).await?;
                timeout_at(
                    deadline.min(Instant::now() + self.deadlines.headers),
                    client.get(url.clone()).timeout(remaining(deadline)?).send(),
                )
                .await
            }
            .map_err(|_| LiveError::new("http", "headers-timeout"))?
            .map_err(|_| LiveError::new("http", "request-failed"))?;
            if response.status().is_redirection() {
                if hops == 5 {
                    return Err(LiveError::new("http", "redirect-limit"));
                }
                let next = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|h| h.to_str().ok())
                    .ok_or(LiveError::new("http", "invalid-redirect"))?;
                previous_moodle = self.moodle_url(&url);
                url = url
                    .join(next)
                    .map_err(|_| LiveError::new("http", "invalid-redirect"))?;
                continue;
            }
            return Ok((response, url));
        }
        Err(LiveError::new("http", "redirect-limit"))
    }
    async fn chunk(
        &self,
        response: &mut Response,
        deadline: Instant,
    ) -> Result<Option<Vec<u8>>, LiveError> {
        remaining(deadline)?;
        timeout_at(
            deadline.min(Instant::now() + self.deadlines.idle),
            response.chunk(),
        )
        .await
        .map_err(|_| LiveError::new("http", "body-timeout"))?
        .map_err(|_| LiveError::new("http", "body-failed"))
        .map(|c| c.map(|b| b.to_vec()))
    }
    pub async fn page(&self, url: &Url) -> Result<VerifiedPage, LiveError> {
        if !self.moodle_url(url) {
            return Err(LiveError::new("http", "foreign-page-origin"));
        }
        let deadline = Instant::now() + self.deadlines.total;
        let (mut response, final_url) = self.fetch(url, true, true, deadline).await?;
        if matches!(response.status().as_u16(), 401 | 403) {
            return Err(LiveError::new("session", "denied"));
        }
        if !response.status().is_success() {
            return Err(LiveError::new("page", "http-status"));
        }
        let mime = mime(&response);
        if mime != "text/html" && mime != "application/xhtml+xml" {
            return Err(LiveError::new("page", "expected-html"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = self.chunk(&mut response, deadline).await? {
            if bytes.len() as u64 + chunk.len() as u64 > PAGE_BYTES {
                return Err(LiveError::new("page", "page-limit"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let html = String::from_utf8(bytes).map_err(|_| LiveError::new("page", "invalid-utf8"))?;
        if login_html(&html) {
            return Err(LiveError::new("session", "login-or-error-page"));
        }
        if rejected_html(&html) {
            return Err(LiveError::new("page", "error-page"));
        }
        Ok(VerifiedPage {
            source_url: final_url.into(),
            html,
        })
    }
    pub fn is_moodle(&self, url: &Url) -> bool {
        self.moodle_url(url)
    }
    /// Where a Moodle link leads off Moodle: its redirect target, or the link Moodle shows
    /// for a URL activity it does not redirect. `None` when it stays on Moodle.
    pub async fn moodle_target(&self, url: &Url) -> Result<Option<Url>, LiveError> {
        let deadline = Instant::now() + self.deadlines.total;
        let (mut response, final_url) = self.fetch(url, true, false, deadline).await?;
        if !self.moodle_url(&final_url) {
            return Ok(Some(final_url));
        }
        if !response.status().is_success()
            || !matches!(mime(&response).as_str(), "text/html" | "application/xhtml+xml")
        {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = self.chunk(&mut response, deadline).await? {
            if bytes.len() as u64 + chunk.len() as u64 > PAGE_BYTES {
                return Err(LiveError::new("page", "page-limit"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let html = String::from_utf8_lossy(&bytes);
        if login_html(&html) {
            return Err(LiveError::new("session", "login-or-error-page"));
        }
        let doc = Html::parse_document(&html);
        Ok(doc
            .select(&moodle::selector(".urlworkaround a[href]"))
            .filter_map(|a| moodle::clean_url(final_url.as_str(), a.value().attr("href")?))
            .filter_map(|u| Url::parse(&u).ok())
            .find(|u| !self.moodle_url(u)))
    }
    /// A page outside Moodle, fetched without cookies. Redirects may change origin
    /// (http→https, www); crawls enforce their own scope on the final URL.
    pub async fn public_page(&self, url: &Url) -> Result<VerifiedPage, LiveError> {
        if self.moodle_url(url) {
            return Err(LiveError::new("http", "moodle-origin"));
        }
        let deadline = Instant::now() + self.deadlines.total;
        let (mut response, final_url) =
            self.fetch(url, false, false, deadline)
                .await
                .map_err(|e| match e.code {
                    "login-page" => LiveError::new("page", "login-required"),
                    _ => e,
                })?;
        if matches!(response.status().as_u16(), 401 | 403) {
            return Err(LiveError::new("page", "denied"));
        }
        if !response.status().is_success() {
            return Err(LiveError::new("page", "http-status"));
        }
        let mime = mime(&response);
        if mime != "text/html" && mime != "application/xhtml+xml" {
            return Err(LiveError::new("page", "expected-html"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = self.chunk(&mut response, deadline).await? {
            if bytes.len() as u64 + chunk.len() as u64 > PAGE_BYTES {
                return Err(LiveError::new("page", "page-limit"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let html = String::from_utf8(bytes).map_err(|_| LiveError::new("page", "invalid-utf8"))?;
        Ok(VerifiedPage {
            source_url: final_url.into(),
            html,
        })
    }
    pub async fn download(
        &self,
        file: &FileReference,
        stage: &mut OwnedStage,
        limits: &Limits,
    ) -> Result<StagedFile, LiveError> {
        let mut start =
            Url::parse(&file.source.url).map_err(|_| LiveError::new("file", "invalid-url"))?;
        start.set_fragment(None);
        let deadline = Instant::now() + self.deadlines.total;
        let (mut response, mut final_url) = self.fetch(&start, true, false, deadline).await?;
        if response.status().is_success()
            && self.moodle_url(&final_url)
            && final_url.path() == "/mod/resource/view.php"
            && matches!(
                mime(&response).as_str(),
                "text/html" | "application/xhtml+xml"
            )
        {
            let mut html = Vec::new();
            while let Some(chunk) = self.chunk(&mut response, deadline).await? {
                if html.len() as u64 + chunk.len() as u64 > PAGE_BYTES {
                    return Err(LiveError::new("file", "page-limit"));
                }
                html.extend_from_slice(&chunk);
            }
            let html =
                String::from_utf8(html).map_err(|_| LiveError::new("file", "unexpected-html"))?;
            let url = moodle::resource_download_url(&html, &final_url).map_err(|error| {
                if error == "login-or-error-page" {
                    LiveError::new("session", "login-or-error-page")
                } else {
                    LiveError::new("file", "unexpected-html")
                }
            })?;
            (response, final_url) = self.fetch(&url, true, false, deadline).await?;
        }
        if matches!(response.status().as_u16(), 401 | 403) {
            return Err(LiveError::new(
                if self.moodle_url(&final_url) {
                    "session"
                } else {
                    "file"
                },
                "denied",
            ));
        }
        if !response.status().is_success() {
            return Err(LiveError::new("file", "http-status"));
        }
        if response
            .content_length()
            .is_some_and(|n| n > limits.max_file_bytes)
        {
            return Err(LiveError::new("file", "size-limit"));
        }
        let content_type = mime(&response);
        let attachment = is_attachment(&response);
        let mut partial = stage.allocate()?;
        let mut prefix = Vec::new();
        let mut received = 0u64;
        while let Some(chunk) = self.chunk(&mut response, deadline).await? {
            received = received
                .checked_add(chunk.len() as u64)
                .ok_or(LiveError::new("file", "size-limit"))?;
            if received > limits.max_file_bytes {
                return Err(LiveError::new("file", "size-limit"));
            }
            let count = (4096 - prefix.len()).min(chunk.len());
            prefix.extend_from_slice(&chunk[..count]);
            partial
                .file
                .write_all(&chunk)
                .map_err(|_| LiveError::new("stage", "write-failed"))?;
        }
        if received == 0 {
            return Err(LiveError::new("file", "empty-file"));
        }
        verify_file(&start, &content_type, attachment, &prefix).map_err(|e| {
            if e.code == "login-page" && self.moodle_url(&final_url) {
                LiveError::new("session", "login-or-error-page")
            } else {
                e
            }
        })?;
        partial
            .file
            .sync_all()
            .map_err(|_| LiveError::new("stage", "sync-failed"))?;
        let (protected_moodle, protection_warning) =
            if self.moodle_url(&start) && self.moodle_url(&final_url) {
                self.protection_control(&start, deadline).await
            } else {
                (false, None)
            };
        partial.keep = true;
        Ok(StagedFile {
            source: file.source.clone(),
            owner_id: file.owner_id.clone(),
            original_url: start.into(),
            final_url: final_url.into(),
            path: partial.path.clone(),
            bytes: received,
            protected_moodle,
            stage_root: stage.root.clone(),
            max_bytes: limits.max_file_bytes,
            protection_warning,
        })
    }
    async fn protection_control(
        &self,
        start: &Url,
        deadline: Instant,
    ) -> (bool, Option<LiveError>) {
        let result = self.fetch(start, false, false, deadline).await;
        let (mut response, _) = match result {
            Err(e) if e.stage == "session" => return (true, None),
            Err(_) => return (false, Some(LiveError::new("protection", "unverified"))),
            Ok(r) => r,
        };
        if matches!(response.status().as_u16(), 401 | 403) {
            return (true, None);
        }
        if !response.status().is_success() {
            return (false, Some(LiveError::new("protection", "unverified")));
        }
        let content_type = mime(&response);
        let attachment = is_attachment(&response);
        let mut prefix = Vec::new();
        let deadline = deadline.min(Instant::now() + self.deadlines.headers);
        while prefix.len() < 4096 {
            match self.chunk(&mut response, deadline).await {
                Ok(Some(c)) => {
                    let n = (4096 - prefix.len()).min(c.len());
                    prefix.extend_from_slice(&c[..n]);
                }
                Ok(None) => break,
                Err(_) => return (false, Some(LiveError::new("protection", "unverified"))),
            }
        }
        if verify_file(start, &content_type, attachment, &prefix).is_ok() && !prefix.is_empty() {
            (false, None)
        } else if std::str::from_utf8(&prefix).is_ok_and(rejected_html) {
            (true, None)
        } else {
            (false, Some(LiveError::new("protection", "unverified")))
        }
    }
}
fn remaining(deadline: Instant) -> Result<Duration, LiveError> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or(LiveError::new("http", "total-timeout"))
}
fn validate_public_addresses(addresses: &[std::net::SocketAddr]) -> Result<(), LiveError> {
    if addresses.is_empty() || addresses.iter().any(|a| !public_ip(a.ip())) {
        Err(LiveError::new("http", "non-public-address"))
    } else {
        Ok(())
    }
}
fn mime(response: &Response) -> String {
    response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}
fn is_attachment(response: &Response) -> bool {
    response
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|s| s.to_ascii_lowercase().starts_with("attachment"))
}
fn verify_file(url: &Url, mime: &str, attachment: bool, prefix: &[u8]) -> Result<(), LiveError> {
    let text = String::from_utf8_lossy(prefix);
    let lower = text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .to_ascii_lowercase();
    let filename = super::markdown::file_name(url.as_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let plaintext = mime == "text/plain"
        || mime == "text/csv"
        || filename.ends_with(".txt")
        || filename.ends_with(".c")
        || filename.ends_with(".h")
        || filename == "makefile";
    let xml_body = lower
        .strip_prefix("<?xml")
        .and_then(|s| s.split_once("?>"))
        .map(|(_, rest)| rest.trim_start())
        .unwrap_or(&lower);
    let svg =
        (filename.ends_with(".svg") || mime == "image/svg+xml") && xml_body.starts_with("<svg");
    if mime == "text/html"
        || mime == "application/xhtml+xml"
        || [
            "<!doctype html",
            "<html",
            "<head",
            "<body",
            "<form",
            "<script",
        ]
        .iter()
        .any(|p| xml_body.starts_with(p))
        || (!plaintext && !svg && rejected_html(&text))
    {
        return Err(LiveError::new(
            "file",
            if login_html(&text) {
                "login-page"
            } else {
                "unexpected-html"
            },
        ));
    }
    if let Ok(json) = serde_json::from_slice::<serde_json::Value>(prefix) {
        if json.get("exception").is_some()
            || json.get("errorcode").is_some()
            || json.get("error").is_some()
        {
            return Err(LiveError::new("file", "error-response"));
        }
    }
    if filename.ends_with(".pdf") || mime == "application/pdf" {
        return if prefix.starts_with(b"%PDF-") {
            Ok(())
        } else {
            Err(LiveError::new("file", "invalid-pdf"))
        };
    }
    if filename.ends_with(".zip") || mime == "application/zip" {
        return if prefix.starts_with(b"PK\x03\x04")
            || prefix.starts_with(b"PK\x05\x06")
            || prefix.starts_with(b"PK\x07\x08")
        {
            Ok(())
        } else {
            Err(LiveError::new("file", "invalid-zip"))
        };
    }
    if svg {
        return Ok(());
    }
    let signature = prefix.starts_with(b"%PDF-")
        || prefix.starts_with(b"\x89PNG\r\n\x1a\n")
        || prefix.starts_with(b"\xff\xd8\xff")
        || prefix.starts_with(b"GIF87a")
        || prefix.starts_with(b"GIF89a")
        || prefix.starts_with(b"\x1f\x8b")
        || prefix.starts_with(b"OggS")
        || prefix.starts_with(b"ID3")
        || prefix.starts_with(b"PK\x03\x04")
        || (prefix.len() > 8 && &prefix[4..8] == b"ftyp");
    if signature
        || attachment
        || (!mime.is_empty()
            && (mime.starts_with("application/")
                || mime.starts_with("image/")
                || mime.starts_with("audio/")
                || mime.starts_with("video/")
                || mime == "text/plain"
                || mime == "text/csv"))
        || (plaintext && std::str::from_utf8(prefix).is_ok())
    {
        Ok(())
    } else {
        Err(LiveError::new("file", "unknown-file-content"))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::{Mutex, atomic::AtomicBool};
    use std::thread;

    pub(crate) struct Reply {
        bytes: Vec<u8>,
        delay: Duration,
        before_headers: Duration,
    }
    pub(crate) fn reply(status: u16, headers: &str, body: &[u8], length: bool) -> Reply {
        let length = if length {
            format!("Content-Length: {}\r\n", body.len())
        } else {
            String::new()
        };
        let mut bytes =
            format!("HTTP/1.1 {status} test\r\nConnection: close\r\n{headers}{length}\r\n")
                .into_bytes();
        bytes.extend_from_slice(body);
        Reply {
            bytes,
            delay: Duration::ZERO,
            before_headers: Duration::ZERO,
        }
    }
    pub(crate) struct Server {
        addr: SocketAddr,
        requests: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
        thread: Option<thread::JoinHandle<()>>,
    }
    impl Server {
        pub(crate) fn new(replies: Vec<Reply>) -> Self {
            Self::with_factory(|_| replies)
        }
        pub(crate) fn with_factory(make: impl FnOnce(SocketAddr) -> Vec<Reply>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let replies = make(addr);
            listener.set_nonblocking(true).unwrap();
            let requests = Arc::new(Mutex::new(vec![]));
            let stop = Arc::new(AtomicBool::new(false));
            let logs = requests.clone();
            let end = stop.clone();
            let thread = thread::spawn(move || {
                for reply in replies {
                    let deadline = std::time::Instant::now() + Duration::from_secs(5);
                    let mut stream = loop {
                        match listener.accept() {
                            Ok((s, _)) => break s,
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                                if end.load(Ordering::Relaxed)
                                    || std::time::Instant::now() > deadline
                                {
                                    return;
                                }
                                thread::sleep(Duration::from_millis(2));
                            }
                            Err(_) => return,
                        }
                    };
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut input = Vec::new();
                    let mut buf = [0; 1024];
                    loop {
                        match stream.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                input.extend_from_slice(&buf[..n]);
                                if input.windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                                if input.len() > 16384 {
                                    return;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    logs.lock()
                        .unwrap()
                        .push(String::from_utf8_lossy(&input).to_ascii_lowercase());
                    if !reply.before_headers.is_zero() {
                        thread::sleep(reply.before_headers);
                    }
                    if !reply.delay.is_zero() {
                        let split = reply
                            .bytes
                            .windows(4)
                            .position(|w| w == b"\r\n\r\n")
                            .unwrap()
                            + 4;
                        let _ = stream.write_all(&reply.bytes[..split]);
                        let _ = stream.flush();
                        thread::sleep(reply.delay);
                        let _ = stream.write_all(&reply.bytes[split..]);
                    } else {
                        let _ = stream.write_all(&reply.bytes);
                    }
                }
            });
            Self {
                addr,
                requests,
                stop,
                thread: Some(thread),
            }
        }
        pub(crate) fn url(&self, path: &str) -> Url {
            Url::parse(&format!("http://{}{path}", self.addr)).unwrap()
        }
    }
    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(thread) = self.thread.take() {
                thread.join().unwrap();
            }
        }
    }
    pub(crate) fn session(server: &Server, public: Option<&Server>) -> MoodleSession {
        let jar = Arc::new(Jar::default());
        jar.add_cookie_str("session=fixture-only; Path=/", &server.url("/"));
        let mut s = MoodleSession::new(jar).unwrap();
        s.origin = server.url("/");
        s.fixture_public = public.map(|s| s.addr);
        s.deadlines = Deadlines {
            headers: Duration::from_millis(500),
            idle: Duration::from_millis(50),
            total: Duration::from_secs(2),
        };
        s
    }
    fn file(url: Url) -> FileReference {
        FileReference {
            source: Source {
                id: "fixture:file:1".into(),
                url: url.into(),
            },
            owner_id: "fixture:course:1".into(),
            label: "fixture".into(),
        }
    }
    pub(crate) fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }
    fn stage() -> OwnedStage {
        OwnedStage::new(&std::env::temp_dir()).unwrap()
    }

    #[test]
    fn should_reject_non_public_and_mapped_addresses() {
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.1.2.3",
            "224.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::127.0.0.1",
        ] {
            assert!(!public_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public_ip(ip.parse().unwrap()), "{ip}");
        }
        assert!(
            validate_public_addresses(&[
                "8.8.8.8:80".parse().unwrap(),
                "127.0.0.1:80".parse().unwrap()
            ])
            .is_err()
        );
        assert!(
            validate_public_addresses(&[
                "8.8.8.8:80".parse().unwrap(),
                "1.1.1.1:80".parse().unwrap()
            ])
            .is_ok()
        );
    }
    #[test]
    fn should_verify_protected_pdf_with_anonymous_denial_and_clean_owned_stage() {
        let server = Server::new(vec![
            reply(
                200,
                "Content-Type: application/pdf\r\n",
                b"%PDF-1.4\nfixture",
                true,
            ),
            reply(403, "", b"denied", true),
        ]);
        let s = session(&server, None);
        let mut stage = stage();
        let path = stage.root().to_owned();
        let f = runtime()
            .block_on(s.download(
                &file(server.url("/a.pdf")),
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            ))
            .unwrap();
        assert!(f.protected_moodle());
        assert_eq!(f.bytes(), 16);
        assert!(fs::read(f.path()).unwrap().starts_with(b"%PDF-"));
        assert_eq!(f.stage_root(), path);
        assert_eq!(f.max_bytes(), 1024 * 1024);
        let requests = server.requests.lock().unwrap();
        assert!(requests[0].contains("cookie: session=fixture-only"));
        assert!(!requests[1].contains("cookie:"));
        drop(requests);
        stage.cleanup().unwrap();
        assert!(!path.exists());
        stage.cleanup().unwrap();
    }
    #[test]
    fn should_not_claim_public_pdf_or_failed_control_is_protected() {
        for control in [
            reply(
                200,
                "Content-Type: application/pdf\r\n",
                b"%PDF-1.4\npublic",
                true,
            ),
            Reply {
                bytes: vec![],
                delay: Duration::ZERO,
                before_headers: Duration::ZERO,
            },
        ] {
            let server = Server::new(vec![
                reply(
                    200,
                    "Content-Type: application/pdf\r\n",
                    b"%PDF-1.4\nfile",
                    true,
                ),
                control,
            ]);
            let s = session(&server, None);
            let mut stage = stage();
            let f = runtime()
                .block_on(s.download(
                    &file(server.url("/a.pdf")),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .unwrap();
            assert!(!f.protected_moodle());
        }
    }
    #[test]
    fn should_switch_external_redirect_to_cookie_free_transport() {
        let public = Server::new(vec![reply(
            200,
            "Content-Type: application/pdf\r\n",
            b"%PDF-1.4\npublic",
            true,
        )]);
        let origin = Server::new(vec![reply(
            302,
            &format!("Location: {}\r\n", public.url("/a.pdf")),
            b"",
            true,
        )]);
        let s = session(&origin, Some(&public));
        let mut stage = stage();
        let f = runtime()
            .block_on(s.download(
                &file(origin.url("/a.pdf")),
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            ))
            .unwrap();
        assert!(!f.protected_moodle());
        let request = &public.requests.lock().unwrap()[0];
        for header in ["cookie:", "authorization:", "referer:"] {
            assert!(!request.contains(header));
        }
    }
    #[test]
    fn should_not_report_external_access_denial_as_moodle_session_failure() {
        for status in [401, 403] {
            let public = Server::new(vec![reply(status, "", b"denied", true)]);
            let origin = Server::new(vec![reply(
                302,
                &format!("Location: {}\r\n", public.url("/private.pdf")),
                b"",
                true,
            )]);
            let s = session(&origin, Some(&public));
            let mut stage = stage();
            let error = runtime()
                .block_on(s.download(
                    &file(origin.url("/private.pdf")),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .err()
                .unwrap();
            assert_eq!((error.stage, error.code), ("file", "denied"));
            let requests = public.requests.lock().unwrap();
            assert!(!requests[0].contains("cookie:"));
            assert!(!requests[0].contains("authorization:"));
        }
    }
    #[test]
    fn should_refuse_sso_redirect_and_redirect_loop_before_following() {
        for (location, expected) in [
            (
                "https://id.vut.cz/auth/common/oauth2/authorize?secret=not-logged",
                "expired",
            ),
            ("/a.pdf", "redirect-loop"),
        ] {
            let server = Server::new(vec![reply(
                303,
                &format!("Location: {location}\r\n"),
                b"",
                true,
            )]);
            let s = session(&server, None);
            let mut stage = stage();
            let error = runtime()
                .block_on(s.download(
                    &file(server.url("/a.pdf")),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .err()
                .unwrap();
            assert_eq!(error.code, expected);
            assert!(!error.to_string().contains("secret"));
            assert_eq!(server.requests.lock().unwrap().len(), 1);
        }
    }
    #[test]
    fn should_download_pdf_from_validated_resource_viewer() {
        let viewer = b"<html><body id='page-mod-resource-view' class='cmid-12'><div id='region-main'><div class='resourceworkaround'><a href='/pluginfile.php/99/mod_resource/content/1/assignment.pdf' onclick=\"this.target='_blank'\">Assignment</a></div></div></body></html>";
        let server = Server::new(vec![
            reply(200, "Content-Type: text/html\r\n", viewer, true),
            reply(
                200,
                "Content-Type: application/pdf\r\n",
                b"%PDF-1.4\nok",
                true,
            ),
            reply(403, "", b"denied", true),
        ]);
        let s = session(&server, None);
        let mut stage = stage();
        let downloaded = runtime()
            .block_on(s.download(
                &file(server.url("/mod/resource/view.php?id=12")),
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            ))
            .unwrap();
        assert!(downloaded.final_url().ends_with("/assignment.pdf"));
        assert!(downloaded.protected_moodle());
        assert!(fs::read(downloaded.path()).unwrap().starts_with(b"%PDF-"));
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests[1].contains("cookie: session=fixture-only"));
    }
    #[test]
    fn should_send_fit_website_cookies_only_to_the_fit_website() {
        let pdf = || reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4\nfit", true);
        let fit = Server::new(vec![pdf(), pdf()]);
        let moodle_server = Server::new(vec![]);
        let url = fit.url("/study/course/IFJ/private/l1.pdf");
        let jar = Arc::new(Jar::default());
        jar.add_cookie_str("fitsess=fixture-fit; Path=/", &fit.url("/"));
        let mut stage = stage();
        let limits = Limits::new(1, 1).unwrap();
        for with_cookies in [true, false] {
            let mut s = session(&moodle_server, Some(&fit));
            s.fit_origin = fit.url("/");
            if with_cookies {
                s.set_fit_cookies(jar.clone()).unwrap();
            }
            let downloaded = runtime()
                .block_on(s.download(&file(url.clone()), &mut stage, &limits))
                .unwrap();
            assert!(fs::read(downloaded.path()).unwrap().starts_with(b"%PDF-"));
        }
        let requests = fit.requests.lock().unwrap();
        assert!(requests[0].contains("cookie: fitsess=fixture-fit"));
        assert!(!requests[1].contains("cookie:"));
        assert!(moodle_server.requests.lock().unwrap().is_empty());
    }
    #[test]
    fn should_reject_unbound_or_foreign_resource_viewer_links() {
        let url = Url::parse("https://moodle.vut.cz/mod/resource/view.php?id=12").unwrap();
        let viewer = "<html><body id='page-mod-resource-view' class='cmid-12'><div id='region-main'><div class='resourceworkaround'><a href='/pluginfile.php/99/assignment.pdf'>Assignment</a></div></div></body></html>";
        assert!(moodle::resource_download_url(viewer, &url).is_ok());
        for html in [
            viewer.replace("cmid-12", "cmid-13"),
            viewer.replace(
                "/pluginfile.php/99/assignment.pdf",
                "https://files.example/a.pdf",
            ),
            viewer.replace(
                "/pluginfile.php/99/assignment.pdf",
                "/mod/assign/view.php?id=99",
            ),
            viewer.replace(
                "</a>",
                "</a><a href='/pluginfile.php/100/other.pdf'>Other</a>",
            ),
        ] {
            assert!(moodle::resource_download_url(&html, &url).is_err());
        }
    }
    #[test]
    fn should_keep_moodle_downloads_working_after_an_external_login_redirect() {
        for login in ["/login/", "https://id.vut.cz/auth/"] {
            let public = Server::new(vec![reply(
                302,
                &format!("Location: {login}\r\n"),
                b"",
                true,
            )]);
            let origin = Server::new(vec![
                reply(
                    302,
                    &format!("Location: {}\r\n", public.url("/private.pdf")),
                    b"",
                    true,
                ),
                reply(
                    200,
                    "Content-Type: application/pdf\r\n",
                    b"%PDF-1.4\nok",
                    true,
                ),
                reply(403, "", b"denied", true),
            ]);
            let s = session(&origin, Some(&public));
            let mut stage = stage();
            let rt = runtime();
            let error = rt
                .block_on(s.download(
                    &file(origin.url("/external.pdf")),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .err()
                .unwrap();
            assert_eq!((error.stage, error.code), ("file", "login-page"));
            let downloaded = rt
                .block_on(s.download(
                    &file(origin.url("/moodle.pdf")),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .unwrap();
            assert!(downloaded.protected_moodle());
            let requests = public.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(!requests[0].contains("cookie:"));
            assert!(!requests[0].contains("authorization:"));
        }
    }
    #[test]
    fn should_enforce_streamed_size_and_remove_partial_or_timed_out_files() {
        let mut huge = b"%PDF-1.4\n".to_vec();
        huge.extend_from_slice(&[b'x'; 80]);
        let mut slow = reply(
            200,
            "Content-Type: application/pdf\r\n",
            b"%PDF-1.4\n",
            true,
        );
        slow.delay = Duration::from_millis(120);
        for (r, limit, code) in [
            (
                reply(200, "Content-Type: application/pdf\r\n", &huge, false),
                32,
                "size-limit",
            ),
            (slow, 1024, "body-timeout"),
            (
                reply(
                    200,
                    "Content-Type: application/pdf\r\n",
                    include_bytes!("../../tests/fixtures/moodle/login.html"),
                    true,
                ),
                1024,
                "login-or-error-page",
            ),
        ] {
            let server = Server::new(vec![r]);
            let s = session(&server, None);
            let mut stage = stage();
            let error = runtime()
                .block_on(s.download(
                    &file(server.url("/a.pdf")),
                    &mut stage,
                    &Limits {
                        depth: 1,
                        max_file_bytes: limit,
                    },
                ))
                .err()
                .unwrap();
            assert_eq!(error.code, code);
            assert_eq!(fs::read_dir(stage.root()).unwrap().count(), 0);
        }
    }
    #[test]
    fn should_reject_sixth_redirect_and_accept_bounded_html_page() {
        let replies = (1..=6)
            .map(|n| reply(302, &format!("Location: /r{n}\r\n"), b"", true))
            .collect();
        let server = Server::new(replies);
        let s = session(&server, None);
        let e = runtime()
            .block_on(s.page(&server.url("/r0")))
            .err()
            .unwrap();
        assert_eq!(e.code, "redirect-limit");
        assert_eq!(server.requests.lock().unwrap().len(), 6);
        let server = Server::new(vec![reply(
            200,
            "Content-Type: text/html\r\n",
            include_bytes!("../../tests/fixtures/moodle/ial-course.html"),
            true,
        )]);
        let s = session(&server, None);
        let page = runtime()
            .block_on(s.page(&server.url("/course/view.php?id=302503")))
            .unwrap();
        assert!(page.html.contains("Grafové algoritmy"));
    }
    #[test]
    fn should_accept_supported_binary_svg_and_plaintext_not_false_pdf() {
        for (name, mime, body) in [
            ("a.zip", "application/zip", b"PK\x03\x04".as_slice()),
            (
                "a.svg",
                "image/svg+xml",
                b"<?xml version='1.0'?><svg/>".as_slice(),
            ),
            ("Makefile", "", b"all:\n\tcc main.c\n".as_slice()),
            ("download", "", b"%PDF-1.4".as_slice()),
        ] {
            verify_file(
                &Url::parse(&format!("https://moodle.vut.cz/{name}")).unwrap(),
                mime,
                false,
                body,
            )
            .unwrap();
        }
        assert!(
            verify_file(
                &Url::parse("https://moodle.vut.cz/a.pdf").unwrap(),
                "application/pdf",
                true,
                b"{\"errorcode\":\"denied\"}"
            )
            .is_err()
        );
    }
    #[test]
    fn should_honor_cookie_path_expiry_and_replacement() {
        use reqwest::cookie::CookieStore;
        let jar = Arc::new(Jar::default());
        let root = Url::parse("https://moodle.vut.cz/").unwrap();
        jar.add_cookie_str("scoped=fixture; Path=/mod/", &root);
        jar.add_cookie_str("expired=no; Max-Age=0; Path=/", &root);
        assert!(jar.cookies(&root).is_none());
        assert!(
            jar.cookies(&root.join("mod/page/view.php").unwrap())
                .unwrap()
                .to_str()
                .unwrap()
                .contains("scoped=fixture")
        );
        let mut s = MoodleSession::new(jar).unwrap();
        s.replace_cookies(Arc::new(Jar::default())).unwrap();
        assert!(
            s.jar
                .cookies(&root.join("mod/page/view.php").unwrap())
                .is_none()
        );
    }
    #[test]
    fn should_reject_mislabeled_error_fragments_and_xml_html_without_false_protection() {
        for body in [
            b"<div class='loginform'>please login</div>".as_slice(),
            b"<?xml version='1.0'?><html><body><div class='errorbox'>denied</div></body></html>"
                .as_slice(),
        ] {
            let server = Server::new(vec![
                reply(
                    200,
                    "Content-Type: application/octet-stream\r\n",
                    body,
                    true,
                ),
                reply(
                    200,
                    "Content-Type: application/octet-stream\r\n",
                    body,
                    true,
                ),
            ]);
            let s = session(&server, None);
            let mut stage = stage();
            let result = runtime().block_on(s.download(
                &file(server.url("/resource")),
                &mut stage,
                &Limits::new(1, 1).unwrap(),
            ));
            assert!(result.is_err());
            assert_eq!(fs::read_dir(stage.root()).unwrap().count(), 0);
        }
    }
    #[test]
    fn should_not_mark_public_svg_or_plaintext_examples_as_login_denial() {
        for (path, mime, body) in [
            (
                "/example.txt",
                "text/plain",
                b"Example: <div class='loginform'>login</div>".as_slice(),
            ),
            (
                "/example.svg",
                "image/svg+xml",
                b"<svg xmlns='http://www.w3.org/2000/svg'><g class='errorbox'/></svg>".as_slice(),
            ),
        ] {
            let server = Server::new(vec![
                reply(200, &format!("Content-Type: {mime}\r\n"), body, true),
                reply(200, &format!("Content-Type: {mime}\r\n"), body, true),
            ]);
            let s = session(&server, None);
            let mut stage = stage();
            let result = runtime()
                .block_on(s.download(
                    &file(server.url(path)),
                    &mut stage,
                    &Limits::new(1, 1).unwrap(),
                ))
                .unwrap();
            assert!(!result.protected_moodle());
        }
    }
    #[test]
    fn should_not_allow_svg_to_override_pdf_zip_or_html_type_evidence() {
        for (path, mime) in [
            ("/a.pdf", "image/svg+xml"),
            ("/a.svg", "application/pdf"),
            ("/a.svg", "text/html"),
            ("/a.zip", "image/svg+xml"),
        ] {
            assert!(
                verify_file(
                    &Url::parse(&format!("https://moodle.vut.cz{path}")).unwrap(),
                    mime,
                    false,
                    b"<svg/>"
                )
                .is_err(),
                "{path} {mime}"
            );
        }
    }
    #[test]
    fn should_share_total_deadline_across_redirect_headers_and_protection_control() {
        let mut first = reply(302, "Location: /r1\r\n", b"", true);
        first.before_headers = Duration::from_millis(60);
        let mut second = reply(302, "Location: /r2\r\n", b"", true);
        second.before_headers = Duration::from_millis(60);
        let server = Server::new(vec![
            first,
            second,
            reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4", true),
        ]);
        let mut s = session(&server, None);
        s.deadlines.total = Duration::from_millis(80);
        let mut stage1 = stage();
        assert!(
            runtime()
                .block_on(s.download(
                    &file(server.url("/a.pdf")),
                    &mut stage1,
                    &Limits::new(1, 1).unwrap()
                ))
                .is_err()
        );
        assert!(server.requests.lock().unwrap().len() <= 2);
        let mut authenticated = reply(200, "Content-Type: application/pdf\r\n", b"%PDF-1.4", true);
        authenticated.before_headers = Duration::from_millis(60);
        let mut delayed = reply(403, "", b"denied", true);
        delayed.before_headers = Duration::from_millis(60);
        let server = Server::new(vec![authenticated, delayed]);
        let mut s = session(&server, None);
        s.deadlines.total = Duration::from_millis(80);
        let mut stage2 = stage();
        let file = runtime()
            .block_on(s.download(
                &file(server.url("/a.pdf")),
                &mut stage2,
                &Limits::new(1, 1).unwrap(),
            ))
            .unwrap();
        assert!(!file.protected_moodle());
        assert!(file.protection_warning().is_some());
    }
}
