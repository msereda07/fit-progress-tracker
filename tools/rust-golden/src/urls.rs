//! URL behaviour goldens.
//!
//! `relative_link` is public and is tested directly. `clean_url`, `url_key` and `endpoint_id`
//! are `pub(crate)`, so they are observed *through* public readers:
//!
//! * route A (`clean_url` + `url_key`): `read_course_html` on a probe page whose section summary
//!   holds `<a download href=H>`. `Course.direct_files` then exposes `clean_url(section_url, H)` as
//!   the file URL and `url_key(clean)` as the suffix of the file source id.
//! * route B (`clean_url`): `markdown::fragment("<a href=H>x</a>", base, ..)` shows the cleaned
//!   URL in the link destination, or drops the link text when `clean_url` is `None`.
//! * route C (`url_key` + `known_fragment`): the same fragment with a link map keyed by the
//!   route-A key, showing whether and how the link is localised.
//! * `endpoint_id(url, "/course/view.php")`: `read_course_html(page(course-N), url)`.
//! * `endpoint_id(url, "/course/section.php")`: `apply_section_html` on a course with candidate sections.
//! * `endpoint_id(clean_url(url), "/mod/*/view.php")`: the `module-id-mismatch` gate of `read_course_html`.
use crate::{Out, kind_name};
use fit_progress_tracker::import::LinkMap;
use fit_progress_tracker::import::markdown::{fragment, relative_link};
use fit_progress_tracker::import::moodle::{apply_section_html, read_course_html};
use reqwest::Url;
use serde_json::{Value, json};

const DEFAULT: &str = "https://moodle.vut.cz";

fn attr(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;")
}

fn candidates(url: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut run = String::new();
    for ch in url.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            run.push(ch);
        } else if !run.is_empty() {
            if !out.contains(&run) && out.len() < 6 {
                out.push(std::mem::take(&mut run));
            } else {
                run.clear();
            }
        }
    }
    for d in ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] {
        if !out.iter().any(|c| c == d) {
            out.push(d.to_owned());
        }
    }
    out
}

fn origin_of(url: &str) -> Option<String> {
    let o = Url::parse(url).ok()?.origin().ascii_serialization();
    (o != "null").then_some(o)
}

fn course_page(id: &str, sections: &[(String, &str)]) -> String {
    let mut s = format!(
        "<html><body class=\"course-{id}\"><div class=\"page-header-headings\"><h1>Probe (IAL)</h1></div><div class=\"course-content\">"
    );
    for (sid, summary) in sections {
        s.push_str(&format!(
            "<div data-for=\"section\" data-id=\"{sid}\" data-sectionname=\"S\"><div class=\"summarytext\">{summary}</div></div>"
        ));
    }
    s.push_str("</div></body></html>");
    s
}

fn route_a(origin: &str, href: &str) -> Value {
    let page = course_page(
        "7",
        &[(
            "5".into(),
            &format!("<a download href=\"{}\">x</a>", attr(href)),
        )],
    );
    match read_course_html(&page, &format!("{origin}/course/view.php?id=7"), None) {
        Err(e) => json!({"error": e}),
        Ok(c) => {
            let prefix = format!("{}:file:", c.source.id);
            let files: Vec<Value> = c
                .direct_files
                .values()
                .flatten()
                .map(|f| {
                    json!({
                        "url": f.source.url,
                        "key": f.source.id.strip_prefix(&prefix),
                        "label": f.label,
                    })
                })
                .collect();
            json!({"files": files})
        }
    }
}

fn frag(base: &str, href: &str, links: &LinkMap) -> Value {
    let html = format!("<a href=\"{}\">x</a>", attr(href));
    match fragment(&html, base, "IAL.md", links) {
        Ok(md) => json!({"ok": md}),
        Err(e) => json!({"error": e}),
    }
}

fn section_url(origin: &str) -> String {
    format!("{origin}/course/section.php?id=5")
}

fn clean_cases() -> Vec<(&'static str, String, String)> {
    let mut v: Vec<(&'static str, String, String)> = Vec::new();
    let mut add = |group: &'static str, href: &str| v.push((group, DEFAULT.to_owned(), href.to_owned()));
    for h in [
        "https://moodle.vut.cz/",
        "http://moodle.vut.cz/",
        "HTTPS://MOODLE.VUT.CZ/Path",
        "https://moodle.vut.cz:443/a",
        "http://moodle.vut.cz:80/a",
        "https://moodle.vut.cz:8443/a",
        "http://moodle.vut.cz:443/a",
        "https://moodle.vut.cz./a",
        "https://moodle.vut.cz",
        "https://moodle.vut.cz?x=1",
        "https://moodle.vut.cz#f",
        "https://external.example/a/b.pdf",
        "https://EXTERNAL.example/%7Euser/",
        "https://127.0.0.1/a",
        "https://127.0.0.1:3000/a",
        "https://0x7f.1/a",
        "https://[::1]/a",
        "https://[::1]:8443/a",
        "https://[2001:db8::1]/a",
        "https://[2001:DB8:0:0:0:0:0:1]/a",
        "http://[::ffff:192.0.2.1]/a",
        "https://xn--hkyrky-ptac70bc.cz/a",
        "https://háčky.cz/a",
        "https://a.b/%",
        "https://moodle.vut.cz//a//b",
        "https://moodle.vut.cz/a/./b/../c",
        "https://moodle.vut.cz/a/%2e%2e/b",
        "https://moodle.vut.cz/a/%2E/b",
    ] {
        add("absolute", h);
    }
    for h in [
        "https://user@moodle.vut.cz/a",
        "https://user:pw@moodle.vut.cz/a",
        "https://:pw@moodle.vut.cz/a",
        "ftp://moodle.vut.cz/a",
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        "mailto:a@b.cz",
        "data:text/plain,hi",
        "file:///etc/passwd",
        "blob:https://moodle.vut.cz/uuid",
        "tel:+420123",
        "about:blank",
        "ws://moodle.vut.cz/a",
        "wss://moodle.vut.cz/a",
        "http:",
        "https://",
        "http://:80/",
        "https://exa mple.com/",
        "https://moodle.vut.cz:99999/a",
        "https://moodle.vut.cz:abc/a",
        "https://[::1/a",
        "//external.example/a",
        "///a",
        "http:/moodle.vut.cz/a",
        "https:moodle.vut.cz/a",
        "https:a/b",
    ] {
        add("rejected-or-odd-scheme", h);
    }
    for h in [
        "https://moodle.vut.cz/a\tb",
        "https://moodle.vut.cz/a\nb",
        "https://moodle.vut.cz/a\rb",
        "https://moodle.vut.cz/a\u{7f}b",
        "https://moodle.vut.cz/a\u{85}b",
        "https://moodle.vut.cz/a\u{200b}b",
        "https://moodle.vut.cz/a\u{a0}b",
        " https://moodle.vut.cz/a",
        "https://moodle.vut.cz/a ",
        "\thttps://moodle.vut.cz/a",
        "https://moodle.vut.cz/a b",
        "https://moodle.vut.cz/a%20b",
        "",
        " ",
        "   #f",
    ] {
        add("whitespace-control", h);
    }
    for h in [
        "a",
        "./a",
        "../a",
        "../../a",
        "../../../a",
        "/abs/x",
        "/",
        "//other.example/x",
        "//other.example",
        "?q=1",
        "#frag",
        ".",
        "..",
        "a/../b",
        "a/./b",
        "a//b",
        "%2e%2e/x",
        "%2E/x",
        "a\\b",
        "\\\\host\\x",
        "/a\\b",
        "a?x=1#y",
        "../section.php?id=9",
        "../mod/page/view.php?id=5",
        "/mod/page/view.php?id=5",
        "view.php?id=3",
        "section.php?id=5#section-5",
        "#section-5",
        "#module-1",
        "?id=5",
    ] {
        add("relative", h);
    }
    for h in [
        "https://moodle.vut.cz/course/view.php?id=7#",
        "https://moodle.vut.cz/course/view.php?id=7#frag",
        "https://moodle.vut.cz/course/view.php?id=7#a b",
        "https://moodle.vut.cz/course/view.php?id=7#%41",
        "https://moodle.vut.cz/course/view.php?id=7#ü",
        "https://moodle.vut.cz/course/view.php?id=7#module-12",
        "https://x.example/a#a#b",
        "https://x.example/a#/path?q",
        "https://x.example/#!hash",
        "https://x.example/a#\"q\"",
        "https://x.example/a#`x`",
        "https://x.example/a#<b>",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#module-712821",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#cm-712821",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#module-999",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#section-712821",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#module-",
        "https://moodle.vut.cz/mod/page/view.php?id=712821#module-12a",
        "https://moodle.vut.cz/course/section.php?id=5",
        "https://moodle.vut.cz/course/section.php?id=5#section-5",
        "https://moodle.vut.cz/course/section.php?id=5#x",
    ] {
        add("fragment", h);
    }
    for key in [
        "sesskey",
        "token",
        "wstoken",
        "access_token",
        "client_secret",
        "client_token",
        "password",
        "signature",
        "sig",
    ] {
        add("secret-key", &format!("https://moodle.vut.cz/a?{key}=abc"));
    }
    for h in [
        "https://moodle.vut.cz/a?SESSKEY=abc",
        "https://moodle.vut.cz/a?TOKEN=abc",
        "https://moodle.vut.cz/a?Sig=abc",
        "https://moodle.vut.cz/a?x=1&sesskey=abc",
        "https://moodle.vut.cz/a?sesskey",
        "https://moodle.vut.cz/a?sesskey=",
        "https://moodle.vut.cz/a?se%73skey=1",
        "https://moodle.vut.cz/a?%73ig=1",
        "https://moodle.vut.cz/a?tokens=1",
        "https://moodle.vut.cz/a?mytoken=1",
        "https://moodle.vut.cz/a?x=token",
        "https://moodle.vut.cz/a?x=sesskey&y=2",
        "https://moodle.vut.cz/a?a=1&wstoken=zzz&b=2",
        "https://moodle.vut.cz/a?pass=1",
        "https://moodle.vut.cz/a?sig%3D=1",
        "https://moodle.vut.cz/a?sig+x=1",
        "https://moodle.vut.cz/a#sesskey=1",
        "https://moodle.vut.cz/a?x=1#token=abc",
    ] {
        add("secret-key", h);
    }
    for h in [
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?time=123",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1&time=5",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?time=5&forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=0&x=1",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?x=1&forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?FORCEDOWNLOAD=1",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1&forcedownload=2",
        "https://moodle.vut.cz/pluginfile.php/1/mod_resource/content/1/a.pdf?forcedownload=1#page=2",
        "https://moodle.vut.cz/webservice/pluginfile.php/1/a.pdf?forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php?forcedownload=1",
        "https://moodle.vut.cz/x/pluginfile.php/y?time=1",
        "https://moodle.vut.cz/pluginfile.phpx/y?time=1",
        "https://moodle.vut.cz/a.pdf?forcedownload=1",
        "https://moodle.vut.cz/draftfile.php/1/a.pdf?forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php/1/a%20b.pdf?forcedownload=1",
        "https://moodle.vut.cz/pluginfile.php/1/č.pdf?time=1&x=a b",
        "https://moodle.vut.cz/pluginfile.php/1/a.pdf?time",
        "https://moodle.vut.cz/pluginfile.php/1/a.pdf?time=",
        "https://moodle.vut.cz/theme/image.php/boost/core/1/f/pdf",
        "https://moodle.vut.cz/theme/image.php/boost/core/1/f/pdf?x=1",
    ] {
        add("pluginfile", h);
    }
    for h in [
        "https://moodle.vut.cz/course/view.php?id=7",
        "https://moodle.vut.cz/course/view.php?id=007",
        "https://moodle.vut.cz/course/view.php?id=7&sectionid=3",
        "https://moodle.vut.cz/course/view.php?sectionid=3&id=7",
        "https://moodle.vut.cz/course/view.php?id=7&id=8",
        "https://moodle.vut.cz/course/view.php?id=",
        "https://moodle.vut.cz/course/view.php?id=abc",
        "https://moodle.vut.cz/course/view.php?id=7a",
        "https://moodle.vut.cz/course/view.php?id=-1",
        "https://moodle.vut.cz/course/view.php?id=%37",
        "https://moodle.vut.cz/course/view.php?id=+7",
        "https://moodle.vut.cz/course/view.php?id=7%00",
        "https://moodle.vut.cz/course/view.php?ID=7",
        "https://moodle.vut.cz/course/view.php?name=x",
        "https://moodle.vut.cz/course/view.php/extra?id=7",
        "https://moodle.vut.cz/course/view.php#id=7",
        "https://moodle.vut.cz/course/section.php?id=5&extra=1",
        "https://moodle.vut.cz/course/section.php?extra=1&id=5",
        "https://moodle.vut.cz/course/section.php?id=",
        "https://moodle.vut.cz/mod/page/view.php?id=123&forceview=1",
        "https://moodle.vut.cz/mod/page/view.php?forceview=1&id=123",
        "https://moodle.vut.cz/mod/resource/view.php?id=1&redirect=1",
        "https://moodle.vut.cz/mod/folder/view.php?id=2",
        "https://moodle.vut.cz/mod/assign/view.php?id=3&action=view",
        "https://moodle.vut.cz/mod/forum/view.php?id=4",
        "https://moodle.vut.cz/mod/forum/view.php?id=4&id=5",
        "https://moodle.vut.cz/mod/page/index.php?id=1",
        "https://moodle.vut.cz/mod/view.php?id=1",
        "https://moodle.vut.cz/mod//view.php?id=1",
        "https://moodle.vut.cz/mod/page/view.php?id=0123",
        "https://moodle.vut.cz/mod/page/view.php",
        "https://moodle.vut.cz/MOD/page/view.php?id=1",
        "https://moodle.vut.cz/mod/page/view.php/?id=1",
        "https://moodle.vut.cz/mod/page/view.php?id=1&x=a+b&y=~z",
        "https://external.example/mod/page/view.php?id=1&x=2",
        "https://external.example/course/view.php?id=7&x=2",
    ] {
        add("moodle-ids", h);
    }
    for h in [
        "https://x.example/a?q=a+b",
        "https://x.example/a?q=a%20b",
        "https://x.example/a?q=a%2Bb",
        "https://x.example/a?q=~x",
        "https://x.example/a?q=%7Ex",
        "https://x.example/a?q=č",
        "https://x.example/a?q=%C4%8D",
        "https://x.example/a?q=%c4%8d",
        "https://x.example/p/č.pdf",
        "https://x.example/p/%C4%8D.pdf",
        "https://x.example/p/%c4%8d.pdf",
        "https://x.example/a b",
        "https://x.example/a?q=a b",
        "https://x.example/a?q=a%2",
        "https://x.example/a?q=%zz",
        "https://x.example/a?q=%",
        "https://x.example/a?a=1&a=2",
        "https://x.example/a?a=&b",
        "https://x.example/a?=x",
        "https://x.example/a?&&a=1&&",
        "https://x.example/a?a=1;b=2",
        "https://x.example/a?q=*",
        "https://x.example/a?q='\"<>",
        "https://x.example/a?q=a=b",
        "https://x.example/a?q=😺",
        "https://x.example/a?q=%F0%9F%98%BA",
        "https://x.example/a?q=\\",
        "https://x.example/a?q=!$()*,-./:;@_",
        "https://x.example/a?q=[]{}|^`",
        "https://x.example/a?q=%25",
        "https://x.example/a?q=%2525",
        "https://x.example/a?q=a%26b&r=c%3Dd",
        "https://x.example/a?q=a%23b",
        "https://x.example/p/a%2Fb",
        "https://x.example/p/a%252Fb",
        "https://x.example/p/a;b",
        "https://x.example/p/a,b",
        "https://x.example/p/(a)",
        "https://x.example/p/[a]",
        "https://x.example/p/{a}",
        "https://x.example/p/a|b",
        "https://x.example/p/a^b",
        "https://x.example/p/a`b",
        "https://x.example/p/a\"b",
        "https://x.example/p/a'b",
        "https://x.example/p/a<b>",
        "https://x.example/p/a\\b",
        "https://x.example/p/~user/+plus",
        "https://x.example/p/%7euser",
        "https://x.example/p/é\u{301}",
        "https://x.example/p/%e9",
        "https://x.example/p/%E9%FF",
        "https://x.example/a?q=%E9%FF",
        "https://x.example/a?q=a+b+c&r=d+e",
        "https://x.example/a?+=+",
        "https://x.example/a?q=%2b%2B+%20",
        "https://x.example/a?k%20ey=v",
        "https://x.example/a?k+ey=v",
        "https://x.example/a?%C4%8D=1",
        "https://x.example/a?č=1",
        "https://x.example/a?q=A-Z_a.z~0*9",
    ] {
        add("encoding", h);
    }
    drop(add);
    for (origin, href) in [
        ("http://moodle.vut.cz", "a/b?x=1"),
        ("https://moodle.vut.cz:8443", "/a"),
        ("https://moodle.vut.cz:8443", "../x"),
        ("https://moodle.vut.cz:8443", "?q=1"),
        ("http://[::1]:8080", "x"),
        ("http://[::1]:8080", "//other.example/x"),
        ("http://[::1]:8080", "/pluginfile.php/1/a.pdf?forcedownload=1"),
        ("http://127.0.0.1", "/pluginfile.php/1/a.pdf?time=1"),
        ("https://moodle.example.org", "pluginfile.php/1/x.pdf?x=1&time=1"),
        ("https://moodle.vut.cz", "/mod/page/view.php?id=9&forceview=1#module-9"),
    ] {
        v.push(("origin-variant", origin.to_owned(), href.to_owned()));
    }
    v
}

fn clean_url_table() -> Value {
    let mut rows = Vec::new();
    for (group, origin, href) in clean_cases() {
        let base = section_url(&origin);
        let a = route_a(&origin, &href);
        let b = frag(&base, &href, &LinkMap::new());
        let c = match a["files"][0]["key"].as_str() {
            Some(key) => {
                let mut map = LinkMap::new();
                map.insert(key.to_owned(), "dir/note.md".to_owned());
                frag(&base, &href, &map)
            }
            None => Value::Null,
        };
        rows.push(json!({
            "group": group,
            "origin": origin,
            "base": base,
            "href": href,
            "route_a_direct_files": a,
            "route_b_fragment": b,
            "route_c_fragment_localised": c,
        }));
    }
    json!({
        "routes": {
            "route_a_direct_files": "read_course_html: <a download href> in a section summary; files[0].url = clean_url(base, href), files[0].key = url_key(clean_url)",
            "route_b_fragment": "markdown::fragment(<a href>x</a>, base, IAL.md, {}); dropped link text means clean_url returned None",
            "route_c_fragment_localised": "same with LinkMap {url_key: dir/note.md}; null when route A produced no file",
        },
        "cases": rows,
    })
}

fn base_cases() -> Value {
    let cases: &[(&str, &str)] = &[
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "d"),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "../d"),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "/d"),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "?y=2"),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "#g"),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", ""),
        ("https://moodle.vut.cz/a/b/c.html?x=1#f", "//o.example/d"),
        ("https://moodle.vut.cz/a/b/", "c"),
        ("https://moodle.vut.cz/a/b", "c"),
        ("https://moodle.vut.cz", "c"),
        ("https://moodle.vut.cz/", "../../c"),
        ("http://[::1]:8080/x/y", "z"),
        ("https://moodle.vut.cz:8443/p", "q"),
        ("not a url", "a"),
        ("", "https://moodle.vut.cz/a"),
        ("/relative/base", "a"),
        ("file:///a/b", "c"),
        ("ftp://h/a", "b"),
        ("data:text/plain,hi", "x"),
        ("mailto:a@b", "c"),
        ("https://user:pw@moodle.vut.cz/", "a"),
        ("https://moodle.vut.cz/a?sesskey=1", "b"),
        ("https://moodle.vut.cz/a?sesskey=1", ""),
        ("https://moodle.vut.cz/a?sesskey=1", "#f"),
        ("https://moodle.vut.cz/a?x=1", "?"),
        ("https://moodle.vut.cz/a?x=1", "#"),
        ("https://moodle.vut.cz/a/b", "https://other.example/c"),
        ("https://moodle.vut.cz/a/b", "HTTP://OTHER.example:80/c"),
        ("https://moodle.vut.cz/čeština/a", "b č"),
        ("https://moodle.vut.cz/a b/c", "d"),
        ("https://moodle.vut.cz/a;p/b", "c"),
        ("https://moodle.vut.cz/course/view.php?id=7", "section.php?id=5"),
        ("https://moodle.vut.cz/course/view.php?id=7", "../mod/page/view.php?id=9"),
        ("https://moodle.vut.cz/course/view.php?id=7", "#module-9"),
        ("http://moodle.vut.cz/a", "https://moodle.vut.cz/a"),
        ("https://moodle.vut.cz/a", "//moodle.vut.cz:443/b"),
        ("https://moodle.vut.cz/a", "\\\\other.example\\b"),
        ("https://moodle.vut.cz/a/b/c", "../../../../d"),
        ("https://moodle.vut.cz/a/b/c", "./././d"),
        ("https://moodle.vut.cz/a/b/c", ".%2e/d"),
    ];
    let rows: Vec<Value> = cases
        .iter()
        .map(|(base, href)| {
            json!({
                "base": base,
                "href": href,
                "fragment": frag(base, href, &LinkMap::new()),
            })
        })
        .collect();
    json!({"note": "markdown::fragment(<a href=H>x</a>, base_url=base, IAL.md, {}) - exercises clean_url with arbitrary bases", "cases": rows})
}

fn endpoint_inputs() -> Vec<&'static str> {
    vec![
        "https://moodle.vut.cz/course/view.php?id=7",
        "https://moodle.vut.cz/course/view.php?id=007",
        "https://moodle.vut.cz/course/view.php?id=7&extra=1",
        "https://moodle.vut.cz/course/view.php?extra=1&id=7",
        "https://moodle.vut.cz/course/view.php?id=7&id=8",
        "https://moodle.vut.cz/course/view.php?id=",
        "https://moodle.vut.cz/course/view.php?id=abc",
        "https://moodle.vut.cz/course/view.php?id=7#frag",
        "https://moodle.vut.cz/course/view.php?id=7#",
        "https://moodle.vut.cz/course/view.php?id=%37",
        "https://moodle.vut.cz/course/view.php?id=+7",
        "https://moodle.vut.cz/course/view.php?ID=7",
        "https://moodle.vut.cz/course/view.php",
        "https://moodle.vut.cz/course/view.php?",
        "https://moodle.vut.cz/course/view.php/?id=7",
        "https://moodle.vut.cz/course//view.php?id=7",
        "https://moodle.vut.cz/Course/view.php?id=7",
        "HTTPS://MOODLE.VUT.CZ/course/view.php?id=7",
        "https://moodle.vut.cz:443/course/view.php?id=7",
        "https://moodle.vut.cz:8443/course/view.php?id=7",
        "http://moodle.vut.cz/course/view.php?id=7",
        "http://[::1]:8080/course/view.php?id=7",
        "https://moodle.vut.cz/course/view.php?id=7&sesskey=abc",
        "https://user@moodle.vut.cz/course/view.php?id=7",
        "https://moodle.vut.cz/course/view.php?id=7 ",
        " https://moodle.vut.cz/course/view.php?id=7",
        "https://moodle.vut.cz/course/./view.php?id=7",
        "https://moodle.vut.cz/x/../course/view.php?id=7",
        "https://moodle.vut.cz/course/view.php?id=٧",
        "https://moodle.vut.cz/course/view.php?id=7&x=a+b",
        "https://moodle.vut.cz/course/view.php?id=7&x=~",
        "https://moodle.vut.cz/course/view.php?id=7&x=č",
        "https://moodle.vut.cz/course/view.php?id=12345678901234567890",
        "https://moodle.vut.cz/course/section.php?id=5",
        "https://moodle.vut.cz/course/section.php?id=005",
        "https://moodle.vut.cz/course/section.php?id=5&extra=1",
        "https://moodle.vut.cz/course/section.php?id=5#section-5",
        "https://moodle.vut.cz/course/section.php?id=5&id=6",
        "https://moodle.vut.cz/course/section.php?id=",
        "https://moodle.vut.cz/course/section.php?id=x",
        "https://moodle.vut.cz/course/section.php?id=%35",
        "https://moodle.vut.cz/course/section.php",
        "https://moodle.vut.cz:443/course/section.php?id=5",
        "https://moodle.vut.cz:8443/course/section.php?id=5",
        "http://[::1]:8080/course/section.php?id=5",
        "https://moodle.vut.cz/course/section.php?id=5&token=abc",
        "https://moodle.vut.cz/mod/page/view.php?id=7",
        "https://moodle.vut.cz/mod/page/view.php?id=7&forceview=1",
        "https://moodle.vut.cz/mod/page/view.php?id=7#module-7",
        "https://moodle.vut.cz/mod/page/view.php?id=7&id=8",
        "https://moodle.vut.cz/mod/page/view.php?id=007",
        "https://moodle.vut.cz/mod/page/view.php?id=",
        "https://moodle.vut.cz/mod/page/view.php",
        "https://moodle.vut.cz/mod/resource/view.php?id=7",
        "https://moodle.vut.cz/mod/folder/view.php?id=7",
        "https://moodle.vut.cz/mod/assign/view.php?id=7",
        "https://moodle.vut.cz/mod/forum/view.php?id=7",
        "https://moodle.vut.cz/mod/url/view.php?id=7",
        "https://moodle.vut.cz/mod/page/index.php?id=7",
        "https://moodle.vut.cz:443/mod/page/view.php?id=7",
        "https://moodle.vut.cz:8443/mod/page/view.php?id=7",
        "https://external.example/mod/page/view.php?id=7",
        "https://moodle.vut.cz/mod/page/view.php?id=7&sesskey=abc",
        "https://moodle.vut.cz/MOD/page/view.php?id=7",
    ]
}

fn endpoint_course_view(url: &str) -> Value {
    for cand in candidates(url) {
        if read_course_html(&course_page(&cand, &[("5".into(), "")]), url, None).is_ok() {
            return json!(cand);
        }
    }
    Value::Null
}

fn endpoint_section(url: &str) -> Value {
    let Some(origin) = origin_of(url) else {
        return json!({"error": "no-origin"});
    };
    let cands = candidates(url);
    let secs = |tag: &str| -> Vec<(String, String)> {
        cands.iter().map(|c| (c.clone(), format!("<p>{tag} {c}</p>"))).collect()
    };
    let build = |tag: &str| {
        let owned = secs(tag);
        let refs: Vec<(String, &str)> = owned.iter().map(|(c, s)| (c.clone(), s.as_str())).collect();
        course_page("7", &refs)
    };
    let mut course = match read_course_html(&build("orig"), &format!("{origin}/course/view.php?id=7"), None) {
        Ok(c) => c,
        Err(e) => return json!({"error": format!("setup: {e}")}),
    };
    match apply_section_html(&mut course, url, &build("changed")) {
        Err(e) => json!({"error": e}),
        Ok(()) => {
            let changed: Vec<String> = course
                .sections
                .iter()
                .filter(|s| s.summary_html.contains("changed"))
                .map(|s| s.source.id.rsplit(':').next().unwrap().to_owned())
                .collect();
            json!({"updated_section_ids": changed})
        }
    }
}

fn endpoint_module(url: &str) -> Value {
    let Some(origin) = origin_of(url) else {
        return json!({"error": "no-origin"});
    };
    let path = Url::parse(url).map(|u| u.path().to_owned()).unwrap_or_default();
    let class = path
        .strip_prefix("/mod/")
        .and_then(|p| p.strip_suffix("/view.php"))
        .filter(|p| !p.is_empty() && !p.contains('/'))
        .map(|p| format!("modtype_{p}"))
        .unwrap_or_else(|| "modtype_page".to_owned());
    let cands = candidates(url);
    let mut passing = Vec::new();
    let mut detail = Value::Null;
    let mut last_error = Value::Null;
    for cand in &cands {
        let page = format!(
            "<html><body class=\"course-7\"><div class=\"page-header-headings\"><h1>Probe (IAL)</h1></div><div class=\"course-content\"><div data-for=\"section\" data-id=\"5\" data-sectionname=\"S\"><ul><li class=\"activity {class}\" data-id=\"{cand}\"><div class=\"activityname\"><a href=\"{}\" data-activityname=\"T\">T</a></div></li></ul></div></div></body></html>",
            attr(url)
        );
        match read_course_html(&page, &format!("{origin}/course/view.php?id=7"), None) {
            Ok(c) => {
                if detail.is_null() {
                    let a = &c.sections[0].activities[0];
                    detail = json!({"kind": kind_name(&a.kind), "url": a.source.url, "id": a.source.id});
                }
                passing.push(cand.clone());
            }
            Err(e) if e == "module-id-mismatch" => {}
            Err(e) => {
                last_error = json!(e);
                passing.push(cand.clone());
            }
        }
    }
    let checked = passing.len() < cands.len();
    json!({
        "checked": checked,
        "passing_ids": if checked { json!(passing) } else { Value::Null },
        "first_success": detail,
        "other_error": last_error,
    })
}

fn endpoint_table() -> Value {
    let rows: Vec<Value> = endpoint_inputs()
        .into_iter()
        .map(|url| {
            json!({
                "url": url,
                "course_view": endpoint_course_view(url),
                "course_section": endpoint_section(url),
                "module_view_after_clean_url": endpoint_module(url),
            })
        })
        .collect();
    json!({
        "note": "endpoint_id observed via readers; see src/urls.rs header. course_view = id value accepted for body class course-N (null: foreign-course for all candidates 0-9 and digit runs in the URL).",
        "cases": rows,
    })
}

fn relative_link_table() -> Value {
    let mut cases: Vec<(&str, &str, Option<&str>)> = vec![
        ("IAL.md", "a.pdf", None),
        ("IAL.md", "dir/a.pdf", None),
        ("dir/index.md", "dir/a.pdf", None),
        ("dir/index.md", "a.pdf", None),
        ("a/b/c.md", "a/x.md", None),
        ("a/b/c.md", "d/e.md", None),
        ("a/b/c.md", "a/b/c.md", None),
        ("a/b/c.md", "a/b/c/d.md", None),
        ("a/b/c/d/e.md", "x/y.md", None),
        ("a/index.md", "a/b/index.md", Some("cm-1")),
        ("IAL.md", "IAL.md", Some("section-5")),
        ("Přednášky/Prezentace k přednáškám/index.md", "Přednášky/Prezentace k přednáškám/a (1)#%.pdf", None),
        ("IAL.md", "Přednášky/Prezentace k přednáškám/a (1)#%.pdf", None),
        ("Přednášky/index.md", "IAL-2.md", Some("cm-712826")),
        ("IAL.md", "a.pdf", Some("a b")),
        ("IAL.md", "a.pdf", Some("č")),
        ("IAL.md", "a.pdf", Some("a/b")),
        ("IAL.md", "a.pdf", Some("#")),
        ("IAL.md", "a.pdf", Some("")),
        ("IAL.md", "a.pdf", Some("%41")),
        ("IAL.md", "a.pdf", Some("a+b")),
        ("IAL.md", "a.pdf", Some("~x")),
        ("IAL.md", "a.pdf", Some("a(b)")),
        ("IAL.md", "a.pdf", Some("a'b")),
        ("IAL.md", "a.pdf", Some("a*b")),
        ("IAL.md", "a.pdf", Some("a!b")),
        ("IAL.md", "a.pdf", Some("a.b-c_d")),
        ("IAL.md", "a.pdf", Some("😺")),
        ("IAL.md", "a b.pdf", None),
        ("IAL.md", "a+b.pdf", None),
        ("IAL.md", "a~b.pdf", None),
        ("IAL.md", "a(1).pdf", None),
        ("IAL.md", "a'b.pdf", None),
        ("IAL.md", "a*b.pdf", None),
        ("IAL.md", "a!b.pdf", None),
        ("IAL.md", "a#b.pdf", None),
        ("IAL.md", "a%b.pdf", None),
        ("IAL.md", "a%41.pdf", None),
        ("IAL.md", "čeština.pdf", None),
        ("IAL.md", "😺.pdf", None),
        ("IAL.md", "a&b.pdf", None),
        ("IAL.md", "a=b.pdf", None),
        ("IAL.md", "a,b;c.pdf", None),
        ("IAL.md", "a[b].pdf", None),
        ("IAL.md", "a@b.pdf", None),
        ("IAL.md", "a:b.pdf", None),
        ("IAL.md", "a$b.pdf", None),
        ("IAL.md", "a?b.pdf", None),
        ("IAL.md", "a\\b.pdf", None),
        ("IAL.md", "A.PDF", None),
        ("IAL.md", ".hidden", None),
        ("IAL.md", "dir/.hidden", None),
        ("IAL.md", "a.", None),
        ("IAL.md", "a..b", None),
        ("IAL.md", "e\u{301}.pdf", None),
        ("IAL.md", "\u{e9}.pdf", None),
        ("IAL.md", "a\tb.pdf", None),
        ("IAL.md", "a\nb.pdf", None),
        // Path::components quirks: empty segments, interior dots and trailing slashes survive split('/').
        ("IAL.md", "a//b", None),
        ("IAL.md", "a/", None),
        ("IAL.md", "a/./b", None),
        ("IAL.md", "a/b/", None),
        ("a//b.md", "a/x.md", None),
        ("a/", "a/x.md", None),
        ("a/b/", "a/x.md", None),
        ("a/./b.md", "a/x.md", None),
        // Rejected: parent/current/root components, empty paths.
        ("IAL.md", "../escape.pdf", None),
        ("../IAL.md", "a.pdf", None),
        ("./IAL.md", "a.pdf", None),
        ("IAL.md", "./a.pdf", None),
        ("a/../IAL.md", "a.pdf", None),
        ("IAL.md", "a/../b.pdf", None),
        ("/IAL.md", "a.pdf", None),
        ("IAL.md", "/a.pdf", None),
        ("", "a.pdf", None),
        ("IAL.md", "", None),
        (".", "a.pdf", None),
        ("IAL.md", "..", None),
        ("IAL.md", ".", None),
        ("//IAL.md", "a.pdf", None),
        ("C:\\x\\IAL.md", "a.pdf", None),
        ("IAL.md", "C:\\x\\a.pdf", None),
    ];
    cases.sort_by_key(|_| 0); // stable no-op: keep the literal order above
    let rows: Vec<Value> = cases
        .iter()
        .map(|(note, target, frag)| {
            let result = match relative_link(note, target, *frag) {
                Ok(s) => json!({"ok": s}),
                Err(e) => json!({"error": e}),
            };
            json!({"note": note, "target": target, "fragment": frag, "result": result})
        })
        .collect();
    json!({"cases": rows})
}

pub fn generate(out: &mut Out) {
    out.json("urls/clean_url.json", &clean_url_table());
    out.json("urls/clean_url_bases.json", &base_cases());
    out.json("urls/endpoint_id.json", &endpoint_table());
    out.json("urls/relative_link.json", &relative_link_table());
    out.json(
        "urls/unreachable.json",
        &json!({
            "pub(crate) not callable from outside the crate": [
                {"function": "moodle::clean_url(base, href)", "observed_via": "route A/B (see urls/clean_url.json)", "gap": "none for http(s)-joinable input; base is restricted to section URLs (route A) or arbitrary (route B)"},
                {"function": "moodle::url_key(url)", "observed_via": "route A (key of a cleaned URL) and route C (localisation)", "gap": "url_key of a string that is not a clean_url output, and of unparseable strings (identity), cannot be fed directly"},
                {"function": "moodle::endpoint_id(input, path)", "observed_via": "course/view.php, course/section.php and /mod/*/view.php gates", "gap": "result for the other paths (e.g. a /mod/*/view.php path that does not match the activity class gate) and the raw Some(id) value; only equality with candidate ids 0-9 and digit runs is observable"},
                {"function": "markdown::decode(s)", "observed_via": null, "gap": "completely unreachable; only used inside the crate"},
                {"function": "moodle::selector, moodle::text, moodle::resource_download_url", "observed_via": null, "gap": "pub(crate); resource_download_url is exercised only by the live importer"},
            ],
            "refresh": [
                {"function": "refresh::HistoricalProof / bound_history", "gap": "bound_history is pub(crate): project_legacy(.., Some(proof)) is unreachable for the production refresh module; the test-only semantic_probe::qualify_history path is dumped in probe/functions.json"},
                {"function": "refresh private helpers (valid_ref, inert, limit, ...)", "gap": "observable only through encode/decode/observe verdicts"},
            ],
        }),
    );
}
