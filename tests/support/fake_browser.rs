use std::path::PathBuf;
use std::time::Duration;

fn main() {
    if std::env::var_os("FPT_FAKE_EXIT").is_some() {
        return;
    }
    let args: Vec<_> = std::env::args().collect();
    assert!(
        args.iter()
            .any(|a| a == "--remote-debugging-address=127.0.0.1")
    );
    assert!(args.iter().any(|a| a == "--remote-debugging-port=0"));
    assert!(
        !args
            .iter()
            .any(|a| a == "--no-sandbox" || a.starts_with("--remote-allow-origins"))
    );
    let profile = PathBuf::from(
        args.iter()
            .find_map(|a| a.strip_prefix("--user-data-dir="))
            .unwrap(),
    );
    assert_eq!(std::env::var_os("TMPDIR").unwrap(), profile.as_os_str());
    let port = std::env::var("FPT_FAKE_PORT").unwrap();
    std::fs::write(
        profile.join("DevToolsActivePort"),
        format!("{port}\n/devtools/browser/fixture\n"),
    )
    .unwrap();
    loop {
        std::thread::sleep(Duration::from_millis(100));
    }
}
