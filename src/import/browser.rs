use super::{
    http::{FIT, LiveError, OwnedStage, course_target},
    moodle,
    sink::{Console, Sink},
};
use crate::storage::workspace;
use reqwest::{Url, cookie::Jar};
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tungstenite::{Message, WebSocket, protocol::WebSocketConfig};

const MOODLE: &str = "https://moodle.vut.cz";
const OPERATION: Duration = Duration::from_secs(30);
/// Sign-in page of the FIT website; with a live VUT SSO session it redirects straight back.
const FIT_LOGIN_URL: &str = "https://www.fit.vut.cz/login/?referer=https%3A%2F%2Fwww.fit.vut.cz%2F";
/// Upper bound for the FIT website sign-in, navigation and cookie read together.
const FIT_LOGIN_WAIT: Duration = Duration::from_secs(45);
pub struct BrowserOptions {
    pub executable: Option<PathBuf>,
    pub start_url: Url,
}
struct DeadlineStream {
    stream: TcpStream,
    deadline: Instant,
}
impl DeadlineStream {
    fn wait(&self) -> std::io::Result<Duration> {
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::TimedOut))
    }
    fn shutdown(&self, how: Shutdown) -> std::io::Result<()> {
        self.stream.shutdown(how)
    }
}
impl Read for DeadlineStream {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        self.stream.set_read_timeout(Some(self.wait()?))?;
        self.stream.read(bytes)
    }
}
impl std::io::Write for DeadlineStream {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.stream.set_write_timeout(Some(self.wait()?))?;
        std::io::Write::write(&mut self.stream, bytes)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.stream.set_write_timeout(Some(self.wait()?))?;
        std::io::Write::flush(&mut self.stream)
    }
}
struct Cdp {
    socket: WebSocket<DeadlineStream>,
    next: u64,
    timeout: Duration,
}
impl Cdp {
    fn connect(url: &Url, wait: Duration) -> Result<Self, LiveError> {
        let deadline = Instant::now() + wait;
        let port = url
            .port()
            .ok_or(LiveError::new("browser", "invalid-debug-endpoint"))?;
        let stream = TcpStream::connect_timeout(
            &SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            wait.min(Duration::from_secs(5)),
        )
        .map_err(|_| LiveError::new("browser", "debug-connect-failed"))?;
        stream
            .set_read_timeout(Some(wait))
            .map_err(|_| LiveError::new("browser", "socket-config"))?;
        stream
            .set_write_timeout(Some(wait))
            .map_err(|_| LiveError::new("browser", "socket-config"))?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(1024 * 1024))
            .max_frame_size(Some(1024 * 1024));
        let (socket, _) = tungstenite::client::client_with_config(
            url.as_str(),
            DeadlineStream { stream, deadline },
            Some(config),
        )
        .map_err(|_| LiveError::new("browser", "debug-handshake-failed"))?;
        Ok(Self {
            socket,
            next: 0,
            timeout: OPERATION,
        })
    }
    fn bounds(&mut self, deadline: Instant) -> Result<(), LiveError> {
        deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or(LiveError::new("browser", "cdp-timeout"))?;
        self.socket.get_mut().deadline = deadline;
        Ok(())
    }
    fn call(
        &mut self,
        method: &str,
        params: Value,
        session: Option<&str>,
    ) -> Result<Value, LiveError> {
        let deadline = Instant::now() + self.timeout;
        self.bounds(deadline)?;
        self.next = self
            .next
            .checked_add(1)
            .ok_or(LiveError::new("browser", "cdp-id-overflow"))?;
        let id = self.next;
        let mut request = json!({"id":id,"method":method,"params":params});
        if let Some(session) = session {
            request["sessionId"] = Value::String(session.into());
        }
        self.socket
            .send(Message::Text(request.to_string().into()))
            .map_err(|_| LiveError::new("browser", "cdp-send-failed"))?;
        for _ in 0..256 {
            self.bounds(deadline)?;
            let message = self.socket.read().map_err(|e| match e {
                tungstenite::Error::Io(ref io)
                    if matches!(
                        io.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    LiveError::new("browser", "cdp-timeout")
                }
                _ => LiveError::new("browser", "cdp-closed-or-invalid"),
            })?;
            match message {
                Message::Text(data) => {
                    let v: Value = serde_json::from_str(&data)
                        .map_err(|_| LiveError::new("browser", "invalid-cdp-json"))?;
                    if let Some(reply_id) = v.get("id") {
                        let reply_id = reply_id
                            .as_u64()
                            .ok_or(LiveError::new("browser", "invalid-cdp-id"))?;
                        if reply_id != id {
                            return Err(LiveError::new("browser", "unexpected-cdp-response"));
                        }
                        if v.get("sessionId").and_then(Value::as_str) != session {
                            return Err(LiveError::new("browser", "wrong-cdp-session"));
                        }
                        if v.get("error").is_some() {
                            let transient = v
                                .get("error")
                                .and_then(|e| e.get("message"))
                                .and_then(Value::as_str)
                                .is_some_and(|s| {
                                    s.contains("context was destroyed")
                                        || s.contains("Cannot find context")
                                        || s.contains("Cannot find default execution context")
                                });
                            return Err(LiveError::new(
                                "browser",
                                if transient {
                                    "context-changing"
                                } else {
                                    "cdp-error"
                                },
                            ));
                        }
                        if v.get("result").is_none_or(|v| !v.is_object()) {
                            return Err(LiveError::new("browser", "invalid-cdp-result"));
                        }
                        return Ok(v["result"].clone());
                    }
                    if v.get("method").and_then(Value::as_str).is_none() {
                        return Err(LiveError::new("browser", "invalid-cdp-envelope"));
                    }
                }
                Message::Ping(_) => {
                    self.bounds(deadline)?;
                    self.socket
                        .flush()
                        .map_err(|_| LiveError::new("browser", "cdp-send-failed"))?;
                }
                Message::Pong(_) => (),
                _ => return Err(LiveError::new("browser", "cdp-closed-or-invalid")),
            }
        }
        Err(LiveError::new("browser", "cdp-event-limit"))
    }
}
fn valid_start(url: &Url) -> Result<(), LiveError> {
    let clean = moodle::clean_url(MOODLE, url.as_str());
    if url.origin().ascii_serialization() != MOODLE
        || url.fragment().is_some()
        || clean.as_deref() != Some(url.as_str())
    {
        return Err(LiveError::new("browser", "invalid-start-url"));
    }
    if url.path() == "/local/customfrontpage/index.php" && url.query().is_none() {
        return Ok(());
    }
    course_target(url.as_str())
        .map(|_| ())
        .map_err(|_| LiveError::new("browser", "invalid-start-url"))
}
fn active_port(profile: &Path) -> Result<(u16, String), LiveError> {
    let path = profile.join("DevToolsActivePort");
    workspace::safe_path(&path).map_err(|_| LiveError::new("browser", "unsafe-active-port"))?;
    let file = fs::File::open(path).map_err(|_| LiveError::new("browser", "debug-not-ready"))?;
    let mut data = String::new();
    file.take(4097)
        .read_to_string(&mut data)
        .map_err(|_| LiveError::new("browser", "invalid-active-port"))?;
    if data.len() > 4096 {
        return Err(LiveError::new("browser", "invalid-active-port"));
    }
    let mut lines = data.lines();
    let port = lines
        .next()
        .ok_or(LiveError::new("browser", "debug-not-ready"))?
        .parse::<u16>()
        .map_err(|_| LiveError::new("browser", "invalid-active-port"))?;
    let path = lines
        .next()
        .ok_or(LiveError::new("browser", "debug-not-ready"))?
        .to_owned();
    if port == 0
        || lines.any(|s| !s.is_empty())
        || !path.strip_prefix("/devtools/browser/").is_some_and(opaque)
    {
        return Err(LiveError::new("browser", "invalid-active-port"));
    }
    Ok((port, path))
}
fn opaque(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn debug_url(value: &str, port: u16, path: &str) -> Result<Url, LiveError> {
    let url = Url::parse(value).map_err(|_| LiveError::new("browser", "invalid-debug-endpoint"))?;
    if url.scheme() != "ws"
        || url.host_str() != Some("127.0.0.1")
        || url.port() != Some(port)
        || url.path() != path
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(LiveError::new("browser", "invalid-debug-endpoint"));
    }
    Ok(url)
}
fn discover(port: u16, path: &str, wait: Duration) -> Result<Url, LiveError> {
    let path = path.to_owned();
    // A dedicated short-lived runtime also permits callers already running Tokio.
    thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| LiveError::new("browser", "runtime-failed"))?;
        runtime.block_on(async move {
            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .timeout(wait)
                .build()
                .map_err(|_| LiveError::new("browser", "discovery-client"))?;
            let mut r = client
                .get(format!("http://127.0.0.1:{port}/json/version"))
                .send()
                .await
                .map_err(|_| LiveError::new("browser", "discovery-failed"))?;
            if r.status() != reqwest::StatusCode::OK {
                return Err(LiveError::new("browser", "discovery-status"));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = r
                .chunk()
                .await
                .map_err(|_| LiveError::new("browser", "discovery-failed"))?
            {
                if bytes.len() + chunk.len() > 65536 {
                    return Err(LiveError::new("browser", "discovery-limit"));
                }
                bytes.extend_from_slice(&chunk);
            }
            let v: Value = serde_json::from_slice(&bytes)
                .map_err(|_| LiveError::new("browser", "discovery-json"))?;
            debug_url(
                v.get("webSocketDebuggerUrl")
                    .and_then(Value::as_str)
                    .ok_or(LiveError::new("browser", "discovery-json"))?,
                port,
                &path,
            )
        })
    })
    .join()
    .map_err(|_| LiveError::new("browser", "discovery-worker"))?
}
fn executable(options: &BrowserOptions) -> Result<PathBuf, LiveError> {
    if let Some(path) = &options.executable {
        return Ok(path.clone());
    }
    let paths = std::env::var_os("PATH").ok_or(LiveError::new("browser", "browser-not-found"))?;
    for name in ["google-chrome", "chromium", "chromium-browser"] {
        for directory in std::env::split_paths(&paths) {
            let path = directory.join(name);
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    Err(LiveError::new("browser", "browser-not-found"))
}
fn launch_command(executable: &Path, profile: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .env("TMPDIR", profile)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--remote-debugging-address=127.0.0.1",
            "--remote-debugging-port=0",
            "--no-first-run",
            "--no-default-browser-check",
            "about:blank",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}
pub struct BrowserSession {
    child: Option<Child>,
    profile: OwnedStage,
    cdp: Option<Cdp>,
    session: Option<String>,
    drop_notice: bool,
}
impl BrowserSession {
    pub fn login(options: &BrowserOptions) -> Result<Self, LiveError> {
        Self::login_with(options, &mut Console)
    }
    pub fn login_with(options: &BrowserOptions, sink: &mut dyn Sink) -> Result<Self, LiveError> {
        valid_start(&options.start_url)?;
        let executable = executable(options)?;
        let profile = OwnedStage::new(&std::env::temp_dir())?;
        let child = launch_command(&executable, profile.root())
            .spawn()
            .map_err(|_| LiveError::new("browser", "browser-start-failed"))?;
        Self::with_notice(options, profile, child, Duration::from_secs(10 * 60), sink)
    }
    #[cfg(test)]
    fn from_child(
        options: &BrowserOptions,
        profile: OwnedStage,
        child: Child,
        login_wait: Duration,
    ) -> Result<Self, LiveError> {
        Self::owned(profile, child).finish_login(options, login_wait, &mut Console)
    }
    fn owned(mut profile: OwnedStage, child: Child) -> Self {
        profile.retain_on_drop();
        Self {
            child: Some(child),
            profile,
            cdp: None,
            session: None,
            drop_notice: true,
        }
    }
    /// The caller surfaced cleanup failures itself; `Drop` must not print them again.
    pub(crate) fn failures_reported(&mut self) {
        self.drop_notice = false;
    }
    fn with_notice(
        options: &BrowserOptions,
        profile: OwnedStage,
        child: Child,
        login_wait: Duration,
        sink: &mut dyn Sink,
    ) -> Result<Self, LiveError> {
        let browser = Self::owned(profile, child);
        sink.notice(
            "login-notice",
            "Complete VUT SSO/MFA in the dedicated Chrome window. Close the window to cancel.",
        )
        .map_err(|_| LiveError::new("browser", "waiting-output-failed"))?;
        browser.finish_login(options, login_wait, sink)
    }
    fn finish_login(
        mut self,
        options: &BrowserOptions,
        login_wait: Duration,
        sink: &mut dyn Sink,
    ) -> Result<Self, LiveError> {
        let result = self.initialize(options, login_wait, &*sink);
        if let Err(error) = result {
            if let Err(cleanup) = self.cleanup() {
                sink.warning(
                    "browser-cleanup-failed",
                    &format!(
                        "{cleanup}; recover owned browser profile at {}",
                        self.profile.root().display()
                    ),
                );
            }
            return Err(error);
        }
        Ok(self)
    }
    fn ensure_running(&mut self) -> Result<(), LiveError> {
        match self
            .child
            .as_mut()
            .ok_or(LiveError::new("browser", "browser-closed"))?
            .try_wait()
        {
            Ok(None) => Ok(()),
            _ => Err(LiveError::new("browser", "browser-closed")),
        }
    }
    fn initialize(
        &mut self,
        options: &BrowserOptions,
        login_wait: Duration,
        sink: &dyn Sink,
    ) -> Result<(), LiveError> {
        let startup = Instant::now() + Duration::from_secs(30).min(login_wait);
        let (port, path) = loop {
            self.ensure_running()?;
            if sink.cancelled() {
                return Err(LiveError::cancelled());
            }
            if Instant::now() >= startup {
                return Err(LiveError::new("browser", "startup-timeout"));
            }
            match active_port(self.profile.root()) {
                Ok(port) => break port,
                Err(e) if e.code == "debug-not-ready" => thread::sleep(Duration::from_millis(50)),
                Err(e) => return Err(e),
            }
        };
        let remaining = startup.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(LiveError::new("browser", "startup-timeout"));
        }
        let ws = discover(port, &path, remaining)?;
        let remaining = startup.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(LiveError::new("browser", "startup-timeout"));
        }
        let mut cdp = Cdp::connect(&ws, remaining)?;
        let target = cdp.call(
            "Target.createTarget",
            json!({"url":options.start_url.as_str()}),
            None,
        )?;
        let target = target
            .get("targetId")
            .and_then(Value::as_str)
            .filter(|s| opaque(s))
            .ok_or(LiveError::new("browser", "invalid-target-id"))?;
        let attached = cdp.call(
            "Target.attachToTarget",
            json!({"targetId":target,"flatten":true}),
            None,
        )?;
        let session = attached
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| opaque(s))
            .ok_or(LiveError::new("browser", "invalid-session-id"))?
            .to_owned();
        self.cdp = Some(cdp);
        self.session = Some(session.clone());
        let expected = course_target(options.start_url.as_str())
            .ok()
            .map(|t| {
                format!(
                    "body.course-{} .course-content [data-for=section]",
                    t.course_id
                )
            })
            .unwrap_or_else(|| "#customfrontpage".into());
        let expression = format!(
            "location.origin === '{}' ? ({{ready: !!document.querySelector('{}'), denied: !!document.querySelector('.errorbox, body#page-error')}}) : ({{ready:false,denied:false}})",
            MOODLE, expected
        );
        let deadline = Instant::now() + login_wait;
        loop {
            self.ensure_running()?;
            if sink.cancelled() {
                return Err(LiveError::cancelled());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(LiveError::new("browser", "login-timeout"));
            }
            let cdp = self.cdp.as_mut().unwrap();
            cdp.timeout = OPERATION.min(remaining);
            let response = match cdp.call(
                "Runtime.evaluate",
                json!({"expression":expression,"returnByValue":true}),
                Some(&session),
            ) {
                Ok(v) => v,
                Err(e) if e.code == "context-changing" => {
                    thread::sleep(Duration::from_millis(100));
                    continue;
                }
                Err(e) => return Err(e),
            };
            let values = response
                .get("result")
                .and_then(|v| v.get("value"))
                .ok_or(LiveError::new("browser", "invalid-readiness-result"))?;
            let ready = values
                .get("ready")
                .and_then(Value::as_bool)
                .ok_or(LiveError::new("browser", "invalid-readiness-result"))?;
            let denied = values
                .get("denied")
                .and_then(Value::as_bool)
                .ok_or(LiveError::new("browser", "invalid-readiness-result"))?;
            if denied {
                return Err(LiveError::new("browser", "course-denied"));
            }
            if ready {
                cdp.timeout = OPERATION;
                return Ok(());
            }
            thread::sleep(Duration::from_millis(250).min(remaining));
        }
    }
    pub fn profile_path(&self) -> &Path {
        self.profile.root()
    }
    pub fn cookies_for(&mut self, urls: &[Url]) -> Result<Arc<Jar>, LiveError> {
        validate_cookie_urls(urls, MOODLE)?;
        self.ensure_running()?;
        let session = self
            .session
            .as_deref()
            .ok_or(LiveError::new("browser", "missing-session"))?;
        let response = self
            .cdp
            .as_mut()
            .ok_or(LiveError::new("browser", "browser-closed"))?
            .call(
                "Network.getCookies",
                json!({"urls":urls.iter().map(Url::as_str).collect::<Vec<_>>()}),
                Some(session),
            )?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| LiveError::new("cookies", "clock"))?
            .as_secs_f64();
        cookie_jar(
            response
                .get("cookies")
                .ok_or(LiveError::new("cookies", "invalid-response"))?,
            urls,
            now,
        )
    }
    /// Signs the owned tab in to the FIT website (reusing the VUT SSO session) and returns
    /// its cookies. Callers treat any error as "no FIT files", never as an import failure.
    pub fn fit_cookies(&mut self, sink: &dyn Sink) -> Result<Arc<Jar>, LiveError> {
        self.fit_cookies_within(FIT_LOGIN_WAIT, sink)
    }
    fn fit_cookies_within(
        &mut self,
        wait: Duration,
        sink: &dyn Sink,
    ) -> Result<Arc<Jar>, LiveError> {
        let result = self.fit_login(wait, sink);
        if let Some(cdp) = self.cdp.as_mut() {
            cdp.timeout = OPERATION;
        }
        result
    }
    fn fit_login(&mut self, wait: Duration, sink: &dyn Sink) -> Result<Arc<Jar>, LiveError> {
        use reqwest::cookie::CookieStore;
        self.ensure_running()?;
        let session = self
            .session
            .clone()
            .ok_or(LiveError::new("browser", "missing-session"))?;
        let deadline = Instant::now() + wait;
        self.cdp
            .as_mut()
            .ok_or(LiveError::new("browser", "browser-closed"))?
            .call(
                "Page.navigate",
                json!({"url":FIT_LOGIN_URL}),
                Some(&session),
            )?;
        let expression = format!(
            "location.origin === '{FIT}' && !location.pathname.startsWith('/login/')"
        );
        loop {
            self.ensure_running()?;
            if sink.cancelled() {
                return Err(LiveError::cancelled());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(LiveError::new("browser", "fit-login-timeout"));
            }
            let cdp = self.cdp.as_mut().unwrap();
            cdp.timeout = OPERATION.min(remaining);
            let response = match cdp.call(
                "Runtime.evaluate",
                json!({"expression":expression,"returnByValue":true}),
                Some(&session),
            ) {
                Ok(v) => v,
                Err(e) if e.code == "context-changing" => {
                    thread::sleep(Duration::from_millis(100).min(remaining));
                    continue;
                }
                Err(e) => return Err(e),
            };
            let done = response
                .get("result")
                .and_then(|v| v.get("value"))
                .and_then(Value::as_bool)
                .ok_or(LiveError::new("browser", "invalid-readiness-result"))?;
            if done {
                break;
            }
            thread::sleep(Duration::from_millis(250).min(remaining));
        }
        let root = Url::parse(&format!("{FIT}/")).unwrap();
        let cdp = self.cdp.as_mut().unwrap();
        cdp.timeout = OPERATION;
        let response = cdp.call(
            "Network.getCookies",
            json!({"urls":[root.as_str()]}),
            Some(&session),
        )?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| LiveError::new("cookies", "clock"))?
            .as_secs_f64();
        let jar = fit_cookie_jar(
            response
                .get("cookies")
                .ok_or(LiveError::new("cookies", "invalid-response"))?,
            now,
        )?;
        if jar.cookies(&root).is_none() {
            return Err(LiveError::new("cookies", "missing-fit-cookies"));
        }
        Ok(jar)
    }
    pub fn cleanup(&mut self) -> Result<(), LiveError> {
        if let Some(mut cdp) = self.cdp.take() {
            cdp.timeout = Duration::from_secs(1);
            let _ = cdp.call("Browser.close", json!({}), None);
            let _ = cdp.socket.get_mut().shutdown(Shutdown::Both);
        }
        if let Some(child) = self.child.as_mut() {
            let graceful = Instant::now() + Duration::from_secs(1);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < graceful => {
                        thread::sleep(Duration::from_millis(20))
                    }
                    Ok(None) => {
                        child
                            .kill()
                            .map_err(|_| LiveError::new("cleanup", "browser-kill-failed"))?;
                        let deadline = Instant::now() + Duration::from_secs(3);
                        loop {
                            match child.try_wait() {
                                Ok(Some(_)) => break,
                                Ok(None) if Instant::now() < deadline => {
                                    thread::sleep(Duration::from_millis(20))
                                }
                                _ => return Err(LiveError::new("cleanup", "browser-wait-failed")),
                            }
                        }
                        break;
                    }
                    Err(_) => return Err(LiveError::new("cleanup", "browser-wait-failed")),
                }
            }
        }
        self.child = None;
        self.session = None;
        self.profile.cleanup()
    }
}
impl Drop for BrowserSession {
    fn drop(&mut self) {
        if let Err(error) = self.cleanup() {
            if self.drop_notice {
                Console.warning(
                    "browser-cleanup-failed",
                    &format!(
                        "{error}; recover owned browser profile at {}",
                        self.profile.root().display()
                    ),
                );
            }
        }
    }
}
fn validate_cookie_urls(urls: &[Url], origin: &str) -> Result<(), LiveError> {
    if urls.is_empty()
        || urls.len() > 200
        || urls.iter().any(|u| {
            u.origin().ascii_serialization() != origin
                || u.fragment().is_some()
                || moodle::clean_url(origin, u.as_str()).as_deref() != Some(u.as_str())
        })
    {
        return Err(LiveError::new("cookies", "invalid-urls"));
    }
    Ok(())
}
/// Validates CDP- or plugin-shaped cookies; keeps only unexpired `moodle.vut.cz` ones.
pub(crate) fn cookie_jar(cookies: &Value, urls: &[Url], now: f64) -> Result<Arc<Jar>, LiveError> {
    let (jar, added) = site_cookie_jar(cookies, urls, now, MOODLE, &["moodle.vut.cz", ".moodle.vut.cz"])?;
    if added == 0 {
        return Err(LiveError::new("cookies", "missing-moodle-cookies"));
    }
    Ok(jar)
}

/// The same validation for FIT website cookies (`/`-scoped `www.fit.vut.cz` ones); the
/// jar is empty when the payload has none.
pub(crate) fn fit_cookie_jar(cookies: &Value, now: f64) -> Result<Arc<Jar>, LiveError> {
    let root = Url::parse(&format!("{FIT}/")).unwrap();
    site_cookie_jar(cookies, &[root], now, FIT, &["www.fit.vut.cz", ".www.fit.vut.cz", ".fit.vut.cz"])
        .map(|(jar, _)| jar)
}

fn site_cookie_jar(
    cookies: &Value,
    urls: &[Url],
    now: f64,
    origin: &str,
    domains: &[&str],
) -> Result<(Arc<Jar>, usize), LiveError> {
    validate_cookie_urls(urls, origin)?;
    let cookies = cookies
        .as_array()
        .filter(|a| a.len() <= 1000)
        .ok_or(LiveError::new("cookies", "invalid-response"))?;
    let jar = Arc::new(Jar::default());
    let mut added = 0;
    for c in cookies {
        let domain = c
            .get("domain")
            .and_then(Value::as_str)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        if !domains.contains(&domain) || c.get("partitionKey").is_some() {
            continue;
        }
        let name = c
            .get("name")
            .and_then(Value::as_str)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let value = c
            .get("value")
            .and_then(Value::as_str)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let path = c
            .get("path")
            .and_then(Value::as_str)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let session = c
            .get("session")
            .and_then(Value::as_bool)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let expires = c
            .get("expires")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let secure = c
            .get("secure")
            .and_then(Value::as_bool)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        let http_only = c
            .get("httpOnly")
            .and_then(Value::as_bool)
            .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
            || value
                .bytes()
                .any(|b| b <= 32 || b >= 127 || matches!(b, b'"' | b',' | b';' | b'\\'))
            || !path.starts_with('/')
            || path
                .chars()
                .any(|c| c.is_control() || matches!(c, ';' | '"' | '\\'))
        {
            return Err(LiveError::new("cookies", "invalid-cookie"));
        }
        if !session && expires <= now {
            continue;
        }
        if !urls.iter().any(|u| {
            u.path() == path
                || (u.path().starts_with(path)
                    && (path.ends_with('/') || u.path().as_bytes().get(path.len()) == Some(&b'/')))
        }) {
            continue;
        }
        let mut header = format!("{name}={value}; Path={path}");
        if let Some(parent) = domain.strip_prefix('.') {
            header.push_str(&format!("; Domain={parent}"));
        }
        if !session {
            let seconds = (expires - now).floor();
            if !(1.0..=i64::MAX as f64).contains(&seconds) {
                continue;
            }
            header.push_str(&format!("; Max-Age={}", seconds as i64));
        }
        if secure {
            header.push_str("; Secure");
        }
        if http_only {
            header.push_str("; HttpOnly");
        }
        if let Some(same) = c.get("sameSite") {
            let same = same
                .as_str()
                .filter(|s| matches!(*s, "Strict" | "Lax" | "None"))
                .ok_or(LiveError::new("cookies", "invalid-cookie"))?;
            header.push_str(&format!("; SameSite={same}"));
        }
        jar.add_cookie_str(&header, &Url::parse(origin).unwrap());
        added += 1;
    }
    Ok((jar, added))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct Server {
        port: u16,
        stop: Arc<AtomicBool>,
        thread: Option<thread::JoinHandle<()>>,
    }
    impl Server {
        fn new(
            discovery: bool,
            mut handler: impl FnMut(Value) -> Vec<Message> + Send + 'static,
        ) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let port = listener.local_addr().unwrap().port();
            let stop = Arc::new(AtomicBool::new(false));
            let stopped = stop.clone();
            let thread = thread::spawn(move || {
                let accept = || -> Option<TcpStream> {
                    let end = Instant::now() + Duration::from_secs(5);
                    loop {
                        match listener.accept() {
                            Ok((s, _)) => {
                                s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                                s.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
                                return Some(s);
                            }
                            Err(_) if stopped.load(Ordering::Relaxed) || Instant::now() > end => {
                                return None;
                            }
                            Err(_) => thread::sleep(Duration::from_millis(2)),
                        }
                    }
                };
                if discovery {
                    let Some(mut s) = accept() else {
                        return;
                    };
                    let mut buffer = Vec::new();
                    let mut byte = [0];
                    while buffer.len() < 16384 {
                        match s.read(&mut byte) {
                            Ok(1) => {
                                buffer.push(byte[0]);
                                if buffer.ends_with(b"\r\n\r\n") {
                                    break;
                                }
                            }
                            _ => return,
                        }
                    }
                    assert!(String::from_utf8_lossy(&buffer).starts_with("GET /json/version "));
                    let body=json!({"webSocketDebuggerUrl":format!("ws://127.0.0.1:{port}/devtools/browser/fixture")}).to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    s.write_all(response.as_bytes()).unwrap();
                }
                let Some(stream) = accept() else {
                    return;
                };
                let Ok(mut ws) = tungstenite::accept(stream) else {
                    return;
                };
                loop {
                    match ws.read() {
                        Ok(Message::Text(t)) => {
                            let request: Value = serde_json::from_str(&t).unwrap();
                            for message in handler(request) {
                                if ws.send(message).is_err() {
                                    return;
                                }
                            }
                        }
                        Ok(Message::Pong(_)) => (),
                        _ => return,
                    }
                    if stopped.load(Ordering::Relaxed) {
                        return;
                    }
                }
            });
            Self {
                port,
                stop,
                thread: Some(thread),
            }
        }
        fn url(&self) -> Url {
            Url::parse(&format!(
                "ws://127.0.0.1:{}/devtools/browser/fixture",
                self.port
            ))
            .unwrap()
        }
    }
    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(t) = self.thread.take() {
                t.join().unwrap();
            }
        }
    }
    fn answer(request: &Value, result: Value) -> Message {
        let mut response = json!({"id":request["id"],"result":result});
        if let Some(session) = request.get("sessionId") {
            response["sessionId"] = session.clone();
        }
        Message::Text(response.to_string().into())
    }
    fn cookie(name: &str, domain: &str, path: &str) -> Value {
        json!({"name":name,"value":"fixture-only","domain":domain,"path":path,"session":true,"expires":-1,"secure":true,"httpOnly":true,"sameSite":"Lax"})
    }

    #[test]
    fn should_match_cdp_id_and_session_while_tolerating_events_and_ping() {
        let server = Server::new(false, |request| {
            assert_eq!(request["sessionId"], "owned-session");
            vec![
                Message::Ping(vec![1].into()),
                Message::Text(
                    json!({"method":"Runtime.fixture","sessionId":"other"})
                        .to_string()
                        .into(),
                ),
                answer(&request, json!({"ok":true})),
            ]
        });
        let mut cdp = Cdp::connect(&server.url(), Duration::from_secs(1)).unwrap();
        assert_eq!(
            cdp.call("Network.getCookies", json!({}), Some("owned-session"))
                .unwrap()["ok"],
            true
        );
        let _ = cdp.socket.get_mut().shutdown(Shutdown::Both);
    }
    #[test]
    fn should_refuse_wrong_ids_sessions_malformed_and_remote_errors_without_leaks() {
        for case in ["id", "session", "json", "error"] {
            let server = Server::new(false, move |request| {
                let message=match case {"id"=>json!({"id":999,"result":{}}).to_string(),"session"=>json!({"id":request["id"],"sessionId":"wrong","result":{}}).to_string(),"error"=>json!({"id":request["id"],"sessionId":"owned","error":{"message":"secret-cookie-data","code":-1}}).to_string(),_=>"not JSON secret-cookie-data".into()};
                vec![Message::Text(message.into())]
            });
            let mut cdp = Cdp::connect(&server.url(), Duration::from_secs(1)).unwrap();
            let e = cdp.call("test", json!({}), Some("owned")).err().unwrap();
            assert!(!e.to_string().contains("secret"));
            let _ = cdp.socket.get_mut().shutdown(Shutdown::Both);
        }
    }
    #[test]
    fn should_bound_unrelated_event_flood_and_empty_response_wait() {
        for flood in [false, true] {
            let server = Server::new(false, move |_| {
                if flood {
                    (0..257)
                        .map(|_| Message::Text("{\"method\":\"Runtime.fixture\"}".into()))
                        .collect()
                } else {
                    vec![]
                }
            });
            let mut cdp = Cdp::connect(&server.url(), Duration::from_secs(1)).unwrap();
            cdp.timeout = Duration::from_millis(80);
            let e = cdp.call("test", json!({}), None).err().unwrap();
            assert_eq!(
                e.code,
                if flood {
                    "cdp-event-limit"
                } else {
                    "cdp-timeout"
                }
            );
            let _ = cdp.socket.get_mut().shutdown(Shutdown::Both);
        }
    }
    #[test]
    fn should_reject_debug_endpoint_host_port_path_and_query_mismatches() {
        let path = "/devtools/browser/owned";
        debug_url("ws://127.0.0.1:9234/devtools/browser/owned", 9234, path).unwrap();
        for url in [
            "ws://localhost:9234/devtools/browser/owned",
            "ws://127.0.0.1:9235/devtools/browser/owned",
            "ws://127.0.0.1:9234/devtools/browser/other",
            "ws://127.0.0.1:9234/devtools/browser/owned?token=secret",
            "ws://user@127.0.0.1:9234/devtools/browser/owned",
        ] {
            assert!(debug_url(url, 9234, path).is_err());
        }
        let mut profile = OwnedStage::new(&std::env::temp_dir()).unwrap();
        fs::write(
            profile.root().join("DevToolsActivePort"),
            "9234\n/devtools/browser/owned\n",
        )
        .unwrap();
        assert_eq!(active_port(profile.root()).unwrap(), (9234, path.into()));
        fs::write(
            profile.root().join("DevToolsActivePort"),
            "0\n/devtools/browser/owned\n",
        )
        .unwrap();
        assert!(active_port(profile.root()).is_err());
        profile.cleanup().unwrap();
    }
    #[test]
    fn should_filter_cookie_domains_paths_expiry_partition_and_attributes() {
        use reqwest::cookie::CookieStore;
        let url = Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap();
        let mut expired = cookie("expired", "moodle.vut.cz", "/");
        expired["session"] = json!(false);
        expired["expires"] = json!(999);
        let mut partition = cookie("partition", "moodle.vut.cz", "/");
        partition["partitionKey"] = json!({"topLevelSite":"https://moodle.vut.cz"});
        let cookies = json!([
            cookie("session", "moodle.vut.cz", "/"),
            cookie("sso", ".vut.cz", "/"),
            cookie("scope", "moodle.vut.cz", "/mod/"),
            expired,
            partition
        ]);
        let jar = cookie_jar(&cookies, &[url.clone()], 1000.0).unwrap();
        assert_eq!(
            jar.cookies(&url).unwrap().to_str().unwrap(),
            "session=fixture-only"
        );
        assert!(
            jar.cookies(&Url::parse("https://id.vut.cz/").unwrap())
                .is_none()
        );
        assert!(
            jar.cookies(&Url::parse("http://moodle.vut.cz/").unwrap())
                .is_none()
        );
        for key in ["name", "value", "path"] {
            let mut bad = cookie("session", "moodle.vut.cz", "/");
            bad[key] = json!("evil\r\nCookie: bad");
            let e = cookie_jar(&json!([bad]), &[url.clone()], 1000.0)
                .err()
                .unwrap();
            assert_eq!(e.code, "invalid-cookie");
            assert!(!e.to_string().contains("evil"));
        }
        assert!(cookie_jar(&json!([cookie("sso", ".vut.cz", "/")]), &[url], 1000.0).is_err());
    }
    fn fake_program(stage: &OwnedStage) -> PathBuf {
        let executable = stage.root().join("fake-browser");
        let status = Command::new("rustc")
            .args(["--edition", "2024", "tests/support/fake_browser.rs", "-o"])
            .arg(&executable)
            .status()
            .unwrap();
        assert!(status.success());
        executable
    }
    #[test]
    fn should_route_owned_child_session_and_cleanup_on_success_timeout_or_close() {
        let utility = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let executable = fake_program(&utility);
        for behavior in ["ready", "timeout", "closed"] {
            let server = Server::new(true, move |request| {
                let result = match request["method"].as_str().unwrap() {
                    "Target.createTarget" => {
                        assert_eq!(
                            request["params"]["url"],
                            "https://moodle.vut.cz/course/view.php?id=302503"
                        );
                        assert!(request.get("sessionId").is_none());
                        json!({"targetId":"target"})
                    }
                    "Target.attachToTarget" => {
                        assert_eq!(request["params"]["targetId"], "target");
                        assert_eq!(request["params"]["flatten"], true);
                        json!({"sessionId":"owned-session"})
                    }
                    "Runtime.evaluate" => {
                        assert_eq!(request["sessionId"], "owned-session");
                        let expression = request["params"]["expression"].as_str().unwrap();
                        assert!(expression.contains("location.origin"));
                        assert!(!expression.contains("outerHTML"));
                        assert!(!expression.contains("password"));
                        json!({"result":{"value":{"ready":behavior=="ready","denied":false}}})
                    }
                    "Network.getCookies" => {
                        assert_eq!(request["sessionId"], "owned-session");
                        assert_eq!(request["params"]["urls"].as_array().unwrap().len(), 1);
                        json!({"cookies":[cookie("session","moodle.vut.cz","/")]})
                    }
                    "Browser.close" => json!({}),
                    other => panic!("unexpected fixture method {other}"),
                };
                vec![answer(&request, result)]
            });
            let profile = OwnedStage::new(utility.root()).unwrap();
            let path = profile.root().to_owned();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                    0o700
                );
            }
            let options = BrowserOptions {
                executable: Some(executable.clone()),
                start_url: Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap(),
            };
            let mut command = launch_command(&executable, &path);
            command.env("FPT_FAKE_PORT", server.port.to_string());
            if behavior == "closed" {
                command.env("FPT_FAKE_EXIT", "1");
            }
            let child = command.spawn().unwrap();
            let result =
                BrowserSession::from_child(&options, profile, child, Duration::from_millis(250));
            if behavior == "ready" {
                let mut browser = result.unwrap();
                let jar = browser.cookies_for(&[options.start_url]).unwrap();
                use reqwest::cookie::CookieStore;
                assert!(jar.cookies(&Url::parse(MOODLE).unwrap()).is_some());
                browser.cleanup().unwrap();
                browser.cleanup().unwrap();
            } else {
                assert_eq!(
                    result.err().unwrap().code,
                    if behavior == "closed" {
                        "browser-closed"
                    } else {
                        "login-timeout"
                    }
                );
            }
            assert!(!path.exists());
        }
    }
    /// Runs `check` against a logged-in fake browser whose FIT sign-in page reports
    /// `fit_done`; returns every CDP method the fixture saw with its params.
    fn with_fit_browser(
        fit_done: bool,
        check: impl FnOnce(&mut BrowserSession),
    ) -> Vec<(String, Value)> {
        let utility = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let executable = fake_program(&utility);
        let seen: Arc<std::sync::Mutex<Vec<(String, Value)>>> = Arc::default();
        let log = seen.clone();
        let server = Server::new(true, move |request| {
            let method = request["method"].as_str().unwrap().to_owned();
            let params = request["params"].clone();
            let fit_expression = params["expression"]
                .as_str()
                .is_some_and(|e| e.contains("fit.vut.cz"));
            log.lock().unwrap().push((method.clone(), params.clone()));
            let result = match method.as_str() {
                "Target.createTarget" => json!({"targetId":"target"}),
                "Target.attachToTarget" => json!({"sessionId":"owned-session"}),
                "Runtime.evaluate" if fit_expression => {
                    assert_eq!(request["sessionId"], "owned-session");
                    json!({"result":{"value":fit_done}})
                }
                "Runtime.evaluate" => {
                    json!({"result":{"value":{"ready":true,"denied":false}}})
                }
                "Page.navigate" => {
                    assert_eq!(request["sessionId"], "owned-session");
                    json!({"frameId":"frame"})
                }
                "Network.getCookies" => {
                    assert_eq!(request["sessionId"], "owned-session");
                    json!({"cookies":[
                        cookie("fit-sid", "www.fit.vut.cz", "/"),
                        cookie("fit-scoped", "www.fit.vut.cz", "/private/"),
                        cookie("moodle-sid", "moodle.vut.cz", "/"),
                    ]})
                }
                "Browser.close" => json!({}),
                other => panic!("unexpected fixture method {other}"),
            };
            vec![answer(&request, result)]
        });
        let profile = OwnedStage::new(utility.root()).unwrap();
        let path = profile.root().to_owned();
        let options = BrowserOptions {
            executable: Some(executable.clone()),
            start_url: Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap(),
        };
        let child = launch_command(&executable, &path)
            .env("FPT_FAKE_PORT", server.port.to_string())
            .spawn()
            .unwrap();
        let mut browser =
            BrowserSession::from_child(&options, profile, child, Duration::from_secs(1)).unwrap();
        check(&mut browser);
        browser.cleanup().unwrap();
        assert!(!path.exists());
        drop(server);
        let seen = seen.lock().unwrap().clone();
        seen
    }
    #[test]
    fn should_read_fit_cookies_after_the_tab_signs_in_to_the_fit_website() {
        use reqwest::cookie::CookieStore;
        let seen = with_fit_browser(true, |browser| {
            let jar = browser
                .fit_cookies_within(Duration::from_secs(5), &Console)
                .unwrap();
            let root = Url::parse("https://www.fit.vut.cz/").unwrap();
            // Only the `/`-scoped FIT cookie is kept; Moodle and sub-path cookies are not.
            assert_eq!(
                jar.cookies(&root).unwrap().to_str().unwrap(),
                "fit-sid=fixture-only"
            );
            assert!(jar.cookies(&Url::parse(MOODLE).unwrap()).is_none());
        });
        let navigations: Vec<_> = seen.iter().filter(|(m, _)| m == "Page.navigate").collect();
        assert_eq!(navigations.len(), 1);
        assert_eq!(navigations[0].1["url"], FIT_LOGIN_URL);
        let cookie_reads: Vec<_> = seen
            .iter()
            .filter(|(m, p)| m == "Network.getCookies" && p["urls"][0] == "https://www.fit.vut.cz/")
            .collect();
        assert_eq!(cookie_reads.len(), 1);
        assert_eq!(cookie_reads[0].1["urls"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn should_time_out_the_fit_sign_in_without_reading_cookies() {
        let seen = with_fit_browser(false, |browser| {
            let e = browser
                .fit_cookies_within(Duration::from_millis(300), &Console)
                .err()
                .unwrap();
            assert_eq!(e.code, "fit-login-timeout");
            // The Moodle cookie path still works on the same session afterwards.
            let moodle = Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap();
            assert!(browser.cookies_for(&[moodle]).is_ok());
        });
        assert!(seen.iter().any(|(m, _)| m == "Page.navigate"));
        assert!(!seen.iter().any(|(m, p)| {
            m == "Network.getCookies" && p["urls"][0] == "https://www.fit.vut.cz/"
        }));
    }
    #[test]
    fn should_bound_trickled_continuation_frames_by_absolute_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut ws = tungstenite::accept(s).unwrap();
            let _ = ws.read().unwrap();
            let tcp = ws.get_mut();
            let _ = tcp.write_all(&[0x01, 1, b'{']);
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(15));
                if tcp.write_all(&[0x00, 1, b' ']).is_err() {
                    return;
                }
            }
            let _ = tcp.write_all(&[0x80, 1, b'}']);
        });
        let url = Url::parse(&format!("ws://127.0.0.1:{port}/devtools/browser/fixture")).unwrap();
        let mut cdp = Cdp::connect(&url, Duration::from_secs(1)).unwrap();
        cdp.timeout = Duration::from_millis(80);
        let start = Instant::now();
        let e = cdp.call("test", json!({}), None).err().unwrap();
        let _ = cdp.socket.get_mut().shutdown(Shutdown::Both);
        server.join().unwrap();
        assert_eq!(e.code, "cdp-timeout");
        assert!(start.elapsed() < Duration::from_millis(250));
    }
    #[test]
    fn should_stop_owned_child_before_profile_removal_when_waiting_output_fails() {
        struct BrokenOutput;
        impl Write for BrokenOutput {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let utility = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let executable = fake_program(&utility);
        let profile = OwnedStage::new(utility.root()).unwrap();
        let path = profile.root().to_owned();
        let options = BrowserOptions {
            executable: Some(executable.clone()),
            start_url: Url::parse("https://moodle.vut.cz/course/view.php?id=302503").unwrap(),
        };
        let child = launch_command(&executable, &path)
            .env("FPT_FAKE_PORT", "1")
            .spawn()
            .unwrap();
        let pid = child.id();
        let e = BrowserSession::with_notice(
            &options,
            profile,
            child,
            Duration::from_secs(1),
            &mut crate::import::sink::WriterSink(BrokenOutput),
        )
        .err()
        .unwrap();
        assert_eq!(e.code, "waiting-output-failed");
        assert!(!path.exists());
        #[cfg(target_os = "linux")]
        assert!(!Path::new("/proc").join(pid.to_string()).exists());
    }
    #[test]
    fn should_retain_owned_profile_on_field_drop_while_shutdown_is_unconfirmed() {
        let utility = OwnedStage::new(&std::env::temp_dir()).unwrap();
        let executable = fake_program(&utility);
        let mut profile = OwnedStage::new(utility.root()).unwrap();
        let path = profile.root().to_owned();
        profile.retain_on_drop();
        let mut child = launch_command(&executable, &path)
            .env("FPT_FAKE_PORT", "1")
            .spawn()
            .unwrap();
        assert!(child.try_wait().unwrap().is_none());
        // This is the field-destruction path after shutdown cannot be confirmed.
        drop(profile);
        assert!(path.is_dir());
        child.kill().unwrap();
        child.wait().unwrap();
        fs::remove_dir_all(&path).unwrap();
    }
}
