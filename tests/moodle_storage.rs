mod support;
use fit_progress_tracker::{
    import::{Section, Source},
    storage::{import as store, manifest},
};
use std::collections::BTreeSet;
use support::*;
fn source() -> Source {
    Source {
        id: "moodle:https://moodle.vut.cz:course:302503:cm:712826".into(),
        url: "https://moodle.vut.cz/mod/folder/view.php?id=712826".into(),
    }
}
fn input() -> store::ArtifactInput {
    store::ArtifactInput {
        id: "artifact-1".into(),
        owner_source_id: "moodle:https://moodle.vut.cz:course:302503".into(),
        work_item_id: None,
        source_url: "https://moodle.vut.cz/course/view.php?id=302503".into(),
        source_urls: vec![],
        preferred_path: "IAL.md".into(),
        upstream: b"# Algoritmy\n".to_vec(),
        rendered: b"# Algoritmy\n".to_vec(),
        reuse_local: None,
    }
}
fn doc() -> toml_edit::DocumentMut {
    let mut doc = manifest::new_subject("IAL", "Algoritmy");
    doc["moodle"]["source_id"] = toml_edit::value("moodle:https://moodle.vut.cz:course:302503");
    doc
}

fn phase04_course(body: &str) -> fit_progress_tracker::import::Course {
    let mut c = fit_progress_tracker::import::moodle::read_course_html(
        include_str!("fixtures/moodle/ial-course.html"),
        "https://moodle.vut.cz/course/view.php?id=302503",
        None,
    )
    .unwrap();
    c.sections.truncate(1);
    c.sections[0].summary_html = String::new();
    c.sections[0].activities.truncate(1);
    let a = &mut c.sections[0].activities[0];
    a.kind = fit_progress_tracker::import::ActivityKind::Label;
    a.inline_html = body.into();
    a.detail_html = None;
    a.files.clear();
    c.direct_files.clear();
    c
}
fn phase04_publish(
    c: &fit_progress_tracker::import::Course,
    dir: &FixtureDir,
) -> toml_edit::DocumentMut {
    fit_progress_tracker::import::saved::publish_course(
        c,
        &dir.0,
        fit_progress_tracker::import::MaterialInput::Live(&[]),
    )
    .unwrap();
    manifest::load(&dir.0.join("IAL.toml")).unwrap().0
}
fn phase04_root(d: &toml_edit::DocumentMut) -> &toml_edit::Table {
    store::artifact(d, d["moodle"]["root_artifact_id"].as_str().unwrap()).unwrap()
}
#[test]
fn should_ignore_supported_moodle_presentation_attributes_in_note_comparison() {
    use fit_progress_tracker::import::refresh::*;
    let c = phase04_course("");
    let mut activity = c.sections[0].activities[0].clone();
    activity.kind = fit_progress_tracker::import::ActivityKind::Page;
    let observe = |html: &str| {
        let mut activity = activity.clone();
        activity.detail_html = Some(html.into());
        observe_note(NoteInput::Activity(&activity), true)
    };
    let plain = "<p><a href='https://example.org/manual'>Manual</a></p><pre><code>run</code></pre><table><tr><th>Header</th></tr></table>";
    let decorated = "<p dir='ltr'><a href='https://example.org/manual' target='_blank' rel='nofollow'>Manual</a></p><pre dir='ltr'><code>run</code></pre><table border='1'><tr><th align='center'>Header</th></tr></table>";
    let (Projection::Known(plain), Projection::Known(decorated)) =
        (observe(plain), observe(decorated))
    else {
        panic!("supported formatting must have a complete observation");
    };
    assert_eq!(compare_known(&plain, &decorated), ContentComparison::Same);
    assert!(matches!(
        observe("<p><a href='https://example.org/manual' onclick='run()'>Manual</a></p>"),
        Projection::Unknown(UnknownReason::UnsupportedSyntax)
    ));
    assert!(matches!(
        observe("<p dir='rtl'>Manual</p>"),
        Projection::Unknown(UnknownReason::UnsupportedSyntax)
    ));
}
#[test]
fn should_preserve_definition_lists_and_teletype_in_semantic_baselines() {
    use fit_progress_tracker::import::refresh::*;
    let c = phase04_course("");
    let mut activity = c.sections[0].activities[0].clone();
    activity.kind = fit_progress_tracker::import::ActivityKind::Page;
    let observe = |html: &str| {
        let mut activity = activity.clone();
        activity.detail_html = Some(html.into());
        match observe_note(NoteInput::Activity(&activity), true) {
            Projection::Known(observation) => observation,
            other => panic!("expected complete note observation: {other:?}"),
        }
    };
    let html = "<dl><dt>Command?</dt><dd>Use <tt>cargo test</tt>.</dd></dl>";
    let observation = observe(html);
    let bytes = encode_observation(&observation, "artifact-A", "version:1").unwrap();
    let restored = decode_observation(
        &bytes,
        "artifact-A",
        &observation.owner_source_id,
        observation.kind,
        "version:1",
    )
    .unwrap();
    assert_eq!(restored, observation);
    assert_eq!(
        compare_known(&observation, &observe(&html.replace("tt>", "code>"))),
        ContentComparison::Same
    );
    for changed in [
        html.replace("Command?", "Which command?"),
        html.replace("cargo test", "cargo build"),
        html.replace("<dt>Command?</dt>", "<dd>Command?</dd>"),
    ] {
        assert_eq!(
            compare_known(&observation, &observe(&changed)),
            ContentComparison::Changed
        );
    }
}
#[test]
fn should_phase04_source_observation_parity() {
    use ContentComparison::{Changed, Same, Unknown};
    use UnknownReason::*;
    use fit_progress_tracker::import::{ActivityKind, markdown, refresh::*};
    let c = phase04_course("");
    let mut selected = c.sections[0].activities[0].clone();
    selected.kind = ActivityKind::Page;
    selected.source.url = format!(
        "https://moodle.vut.cz/mod/page/view.php?id={}",
        selected.source.id.rsplit(':').next().unwrap()
    );
    let observe = |html: &str| {
        let mut a = selected.clone();
        a.detail_html = Some(html.into());
        observe_note(NoteInput::Activity(&a), true)
    };
    let known = |p: Projection| match p {
        Projection::Known(o) => o,
        other => panic!("expected complete: {other:?}"),
    };
    let compare = |a: Projection, b: Projection| match (a, b) {
        (Projection::Known(a), Projection::Known(b)) => compare_known(&a, &b),
        (Projection::Unknown(reason), _) | (_, Projection::Unknown(reason)) => Unknown { reason },
    };
    let mut count = 0;
    let mut check = |name: &str, actual: ContentComparison, expected: ContentComparison| {
        count += 1;
        assert_eq!(actual, expected, "{name}");
    };
    // Literal expected outcomes, independent of both production and the feasibility helper.
    for (name, a, b, expected) in [
        (
            "decorative",
            "<p>Read <em>carefully</em> now</p>",
            "<p class='x' style='color:red'>Read <strong>carefully</strong> now</p>",
            Same,
        ),
        (
            "whitespace",
            "<p> Read  carefully\n now </p>",
            "<p>Read carefully now</p>",
            Same,
        ),
        ("boundaries", "<p>a <em>b</em> c</p>", "<p>a b c</p>", Same),
        (
            "no invented space",
            "<p>a<em>b</em>c</p>",
            "<p>abc</p>",
            Same,
        ),
        ("case", "<p>Read</p>", "<p>read</p>", Changed),
        ("punctuation", "<p>Read!</p>", "<p>Read?</p>", Changed),
        ("number", "<p>Study 12</p>", "<p>Study 13</p>", Changed),
        ("word order", "<p>one two</p>", "<p>two one</p>", Changed),
        (
            "block order",
            "<p>one</p><p>two</p>",
            "<p>two</p><p>one</p>",
            Changed,
        ),
        ("heading", "<h2>Read</h2>", "<h3>Read</h3>", Changed),
        (
            "no language",
            "<pre><code>a  b\n</code></pre>",
            "<pre><code class='language-rust'>a  b\n</code></pre>",
            Changed,
        ),
        (
            "language",
            "<pre><code class='language-rust'>a  b\n</code></pre>",
            "<pre><code class='language-python'>a  b\n</code></pre>",
            Changed,
        ),
        (
            "declarations",
            "<pre><code lang='rust'>x</code></pre>",
            "<pre><code class='language-rust'>x</code></pre>",
            Same,
        ),
        (
            "code spaces",
            "<pre><code>a  b\n</code></pre>",
            "<pre><code>a b\n</code></pre>",
            Changed,
        ),
        (
            "code newline",
            "<pre><code>x\n</code></pre>",
            "<pre><code>x</code></pre>",
            Changed,
        ),
        (
            "decoded exact",
            "<pre><code>a&amp;<span>b</span>\n</code></pre>",
            "<pre><code>a&amp;b\n</code></pre>",
            Same,
        ),
        (
            "inline code",
            "<p><code>a  b</code></p>",
            "<p><code>a b</code></p>",
            Changed,
        ),
        (
            "backticks",
            "<pre><code>```a````b`</code></pre>",
            "<pre><code>```a````c`</code></pre>",
            Changed,
        ),
        (
            "ID absence",
            "<h3>Read</h3>",
            "<h3 id='one'>Read</h3>",
            Changed,
        ),
        (
            "ID value",
            "<h3 id='one'>Read</h3>",
            "<h3 id='two'>Read</h3>",
            Changed,
        ),
        (
            "anchor position",
            "<a name='one'></a><p>Read</p>",
            "<p>Read</p><a name='one'></a>",
            Changed,
        ),
        (
            "anchor parity",
            "<a name='one'></a>",
            "<a id='one'></a>",
            Same,
        ),
        (
            "list start",
            "<ol start='2'><li>a</li></ol>",
            "<ol start='3'><li>a</li></ol>",
            Changed,
        ),
        (
            "numbered div",
            "<div>2. a</div><div>3. b</div>",
            "<div>1. a</div><div>2. b</div>",
            Changed,
        ),
        (
            "div parity",
            "<div>2. a</div><div>3. b</div>",
            "<ol start='2'><li>a</li><li>b</li></ol>",
            Same,
        ),
        (
            "list order",
            "<ul><li>a</li><li>b</li></ul>",
            "<ul><li>b</li><li>a</li></ul>",
            Changed,
        ),
        (
            "cells",
            "<table><tr><td>a</td><td>b</td></tr></table>",
            "<table><tr><td>ab</td><td></td></tr></table>",
            Changed,
        ),
        (
            "colspan",
            "<table><tr><td colspan='2'>a</td></tr></table>",
            "<table><tr><td>a</td></tr></table>",
            Changed,
        ),
        (
            "rowspan",
            "<table><tr><th rowspan='2'>a</th></tr></table>",
            "<table><tr><th>a</th></tr></table>",
            Changed,
        ),
        (
            "table wrapper",
            "<table><tr><td>a</td></tr></table>",
            "<table><tbody><tr><td>a</td></tr></tbody></table>",
            Same,
        ),
        (
            "image target",
            "<img src='https://external.example/a' alt='Proof'>",
            "<img src='https://external.example/b' alt='Proof'>",
            Changed,
        ),
        (
            "image alt",
            "<img src='https://external.example/a' alt='Proof'>",
            "<img src='https://external.example/a' alt='Other'>",
            Changed,
        ),
        (
            "playlist",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A'></iframe>",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=B'></iframe>",
            Changed,
        ),
        (
            "playlist title",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='One'></iframe>",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='Two'></iframe>",
            Changed,
        ),
        (
            "link label",
            "<a href='https://external.example/a'>Read</a>",
            "<a href='https://external.example/a'>Study</a>",
            Changed,
        ),
        (
            "external query",
            "<a href='https://external.example/a?q=1'>Read</a>",
            "<a href='https://external.example/a?q=2'>Read</a>",
            Changed,
        ),
        (
            "fragment",
            "<a href='https://external.example/a#one'>Read</a>",
            "<a href='https://external.example/a#two'>Read</a>",
            Changed,
        ),
        (
            "empty fragment",
            "<a href='https://external.example/a'>Read</a>",
            "<a href='https://external.example/a#'>Read</a>",
            Changed,
        ),
        (
            "escapes",
            "<p>[a] *b* _c_ \\ d &amp; e</p>",
            "<p>[a] *b* _c_ \\ d &amp; f</p>",
            Changed,
        ),
        (
            "entities",
            "<p>č &#269; &amp; 😺</p>",
            "<p>č č &amp; 😺</p>",
            Same,
        ),
        ("Unicode", "<p>č 😺</p>", "<p>c 😺</p>", Changed),
        (
            "quote",
            "<blockquote>Read</blockquote>",
            "<p>Read</p>",
            Changed,
        ),
        ("deleted", "<del>Read</del>", "Read", Changed),
        ("break", "<p>a<br>b</p>", "<p>ab</p>", Changed),
        ("rule", "<p>a</p><hr><p>b</p>", "<p>a</p><p>b</p>", Changed),
        ("empty", "", "", Same),
        (
            "conflicting language",
            "<pre lang='rust'><code class='language-python'>x</code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "meaningful unsupported",
            "<ol reversed><li>a</li></ol>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "bad span",
            "<table><tr><td rowspan='0'>a</td></tr></table>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "video",
            "<video src='https://external.example/a'></video>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "unsafe image",
            "<img src='javascript:evil()'>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "duplicate attr",
            "<h3 id='one' id='two'>Read</h3>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "nested code attr",
            "<pre><code><span id='one'>x</span></code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "secret code DOM",
            "<pre><code><script>SECRET_SENTINEL</script>x</code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "language control",
            "<pre><code lang='rust&#10;python'>x</code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
    ] {
        let oa = observe(a);
        let ob = observe(b);
        check(name, compare(oa.clone(), ob.clone()), expected);
        // Every supported pair survives the real codec, not Debug or a test helper.
        for p in [oa, ob] {
            if let Projection::Known(o) = p {
                let bytes = encode_observation(&o, "artifact-A", "version:1").unwrap();
                let decoded = decode_observation(
                    &bytes,
                    "artifact-A",
                    &o.owner_source_id,
                    o.kind,
                    "version:1",
                )
                .unwrap();
                assert_eq!(o, decoded, "{name}: codec roundtrip");
            }
        }
    }
    let mut a = selected.clone();
    a.detail_html = Some("<p>first text</p>".into());
    let rendered = markdown::render_activity(&a, "index.md", &Default::default()).unwrap();
    let legacy = project_legacy(
        rendered.as_bytes(),
        SemanticKind::Activity,
        &a.source.id,
        None,
    )
    .unwrap();
    check(
        "partial repeat",
        compare_legacy(&legacy, &known(observe("<p>first text</p>"))),
        Unknown {
            reason: LostAttributes,
        },
    );
    check(
        "first retained change",
        compare_legacy(&legacy, &known(observe("<p>new text</p>"))),
        Changed,
    );
    for (old, new) in [
        (
            "<pre><code class='language-rust'>x\n</code></pre>",
            "<pre><code class='language-python'>x\n</code></pre>",
        ),
        (
            "<h3 id='one'>Read</h3><p>Text</p>",
            "<h3 id='two'>Read</h3><p>Text</p>",
        ),
    ] {
        a.detail_html = Some(old.into());
        let old_bytes = markdown::render_activity(&a, "index.md", &Default::default()).unwrap();
        a.detail_html = Some(new.into());
        assert_eq!(
            old_bytes,
            markdown::render_activity(&a, "index.md", &Default::default()).unwrap()
        );
        let evidence = project_legacy(
            old_bytes.as_bytes(),
            SemanticKind::Activity,
            &a.source.id,
            None,
        )
        .unwrap();
        check(
            "actual legacy losses",
            compare_legacy(&evidence, &known(observe(new))),
            Unknown {
                reason: LostAttributes,
            },
        );
    }
    a.detail_html = Some("<pre><code>a  b\n</code></pre>".into());
    let old_code = markdown::render_activity(&a, "index.md", &Default::default()).unwrap();
    check(
        "legacy code body",
        compare_legacy(
            &project_legacy(
                old_code.as_bytes(),
                SemanticKind::Activity,
                &a.source.id,
                None,
            )
            .unwrap(),
            &known(observe("<pre><code>a b\n</code></pre>")),
        ),
        Changed,
    );
    let mut generated = c.clone();
    generated.sections[0].activities[0].kind = ActivityKind::LinkOnly;
    generated.sections[0].activities[0].title = "Authored".into();
    generated.sections[0].activities[0].source.url = "https://external.example/A#one".into();
    let mut authored = generated.clone();
    authored.sections[0].activities[0].kind = ActivityKind::Label;
    authored.sections[0].activities[0].inline_html =
        "<h3><a href='https://external.example/A#one'>Authored</a></h3>".into();
    let old_root = markdown::render_course(&generated, "IAL.md", &Default::default()).unwrap();
    assert_eq!(
        old_root,
        markdown::render_course(&authored, "IAL.md", &Default::default()).unwrap()
    );
    let evidence =
        project_legacy(old_root.as_bytes(), SemanticKind::Root, &c.source.id, None).unwrap();
    let generated_old = known(observe_note(NoteInput::Root(&generated), true));
    let authored_old = known(observe_note(NoteInput::Root(&authored), true));
    generated.sections[0].activities[0].title = "Renamed".into();
    authored.sections[0].activities[0].inline_html =
        "<h3><a href='https://external.example/A#one'>Renamed</a></h3>".into();
    let generated_new = known(observe_note(NoteInput::Root(&generated), true));
    let authored_new = known(observe_note(NoteInput::Root(&authored), true));
    check(
        "fresh generated rename",
        compare_known(&generated_old, &generated_new),
        Same,
    );
    check(
        "fresh authored rename",
        compare_known(&authored_old, &authored_new),
        Changed,
    );
    check(
        "complete repeat",
        compare_known(&generated_old, &generated_old),
        Same,
    );
    for observation in [&generated_new, &authored_new] {
        check(
            "legacy collision",
            compare_legacy(&evidence, observation),
            Unknown {
                reason: AmbiguousAuthorship,
            },
        );
    }
    for _event in ["repeat", "restart", "ack", "bulk", "restore", "return"] {
        check(
            "event not old proof",
            compare_legacy(&evidence, &authored_new),
            Unknown {
                reason: AmbiguousAuthorship,
            },
        );
        check(
            "candidate same is not adoption",
            compare_known(&authored_new, &authored_new),
            Same,
        );
    }
    for destination in [
        "https://external.example/B#one",
        "https://external.example/A#two",
    ] {
        let mut g = generated.clone();
        g.sections[0].activities[0].source.url = destination.into();
        let mut l = authored.clone();
        l.sections[0].activities[0].inline_html =
            format!("<h3><a href='{destination}'>Renamed</a></h3>");
        for (old, next) in [
            (
                &generated_old,
                known(observe_note(NoteInput::Root(&g), true)),
            ),
            (
                &authored_old,
                known(observe_note(NoteInput::Root(&l), true)),
            ),
        ] {
            check("retained target", compare_legacy(&evidence, &next), Changed);
            check("complete target", compare_known(old, &next), Changed);
        }
    }
    for kind in [ActivityKind::Label, ActivityKind::LinkOnly] {
        let mut forged = authored.clone();
        forged.sections[0].activities[0].kind = kind;
        check(
            "incoming kind not proof",
            compare_legacy(
                &evidence,
                &known(observe_note(NoteInput::Root(&forged), true)),
            ),
            Unknown {
                reason: AmbiguousAuthorship,
            },
        );
    }
    let mut alternate = selected.clone();
    alternate.kind = ActivityKind::Assignment;
    alternate.detail_html = Some("<p>Read</p>".into());
    check(
        "kind not blanket change",
        compare(
            observe_note(NoteInput::Activity(&alternate), true),
            observe("<p>Read</p>"),
        ),
        Same,
    );
    let mut duplicate = generated.clone();
    let extra = duplicate.sections[0].activities[0].clone();
    duplicate.sections[0].activities.push(extra);
    check(
        "duplicate key",
        compare(
            observe_note(NoteInput::Root(&duplicate), true),
            observe_note(NoteInput::Root(&generated), true),
        ),
        Unknown {
            reason: CorruptHistory,
        },
    );
    let mut unbalanced = known(observe("<p>Read</p>"));
    unbalanced.blocks.values_mut().next().unwrap().payload.pop();
    check(
        "unbalanced",
        compare_known(&unbalanced, &known(observe("<p>Read</p>"))),
        Unknown {
            reason: CorruptHistory,
        },
    );
    let mut foreign = generated_old.clone();
    foreign.owner_source_id = "moodle:https://other.example:course:1".into();
    check(
        "foreign owner",
        compare_known(&generated_old, &foreign),
        Unknown {
            reason: ForeignEvidence,
        },
    );
    let long = format!("<pre><code>{}</code></pre>", "`a  b\n".repeat(10000));
    check("long exact", compare(observe(&long), observe(&long)), Same);
    check(
        "long change",
        compare(observe(&long), observe(&long.replacen("a  b", "a b", 1))),
        Changed,
    );
    let mut root = generated.clone();
    let mut section = root.sections[0].clone();
    section.source.id = format!("{}:section:999", c.source.id);
    section.source.url = "https://moodle.vut.cz/course/section.php?id=999".into();
    section.activities.clear();
    root.sections.push(section);
    let before = known(observe_note(NoteInput::Root(&root), true));
    root.title = "Renamed course".into();
    root.sections[0].title = "Renamed section".into();
    root.sections.reverse();
    let moved = root.sections[1].activities.pop().unwrap();
    root.sections[0].activities.push(moved);
    check(
        "organisation",
        compare_known(&before, &known(observe_note(NoteInput::Root(&root), true))),
        Same,
    );
    let base = selected.source.url.as_str();
    let url = |s: &str| observe(&format!("<a href='{s}'>Read</a>"));
    check(
        "qualified transport",
        compare(url(base), url(&format!("{base}&forceview=1"))),
        Same,
    );
    for other in [
        base.replace(selected.source.id.rsplit(':').next().unwrap(), "999") + "&forceview=1",
        base.replace("moodle.vut.cz", "other.example") + "&forceview=1",
        base.replace("/page/", "/folder/") + "&forceview=1",
        format!("{base}&x=1"),
        format!(
            "{base}&id={}&forceview=1",
            selected.source.id.rsplit(':').next().unwrap()
        ),
        format!("{base}#authored"),
        "https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1".into(),
    ] {
        check(
            "unqualified target",
            compare(url(base), url(&other)),
            Changed,
        );
    }
    check(
        "file transport unbound",
        compare(
            url("https://moodle.vut.cz/pluginfile.php/a.pdf"),
            url("https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1"),
        ),
        Changed,
    );
    assert!(matches!(
        target(
            base,
            &format!("{base}&forceview=1"),
            "moodle:https://moodle.vut.cz:course:302503:cm:999",
            &ActivityKind::Page
        )
        .unwrap(),
        LinkTarget::Web { .. }
    ));
    let mut forged = known(url(base));
    for t in &mut forged.blocks.values_mut().next().unwrap().payload {
        if let StudyToken::LinkStart(LinkTarget::Moodle { owner_id, .. }) = t {
            *owner_id = "moodle:https://moodle.vut.cz:course:302503:cm:999".into();
        }
    }
    check(
        "requalify historical target",
        compare_known(&forged, &known(url(base))),
        Unknown {
            reason: ForeignEvidence,
        },
    );
    let private = "<p>Study</p><nav>ACCOUNT_SENTINEL</nav><form><input value='PASSWORD_SENTINEL'>FORM_SENTINEL</form><script>SCRIPT_SENTINEL</script><style>STYLE_SENTINEL</style><span class='sr-only'>HIDDEN_SENTINEL</span><a href='https://example.com/?token=SECRET_SENTINEL'>SECRET_LABEL</a>";
    check(
        "privacy",
        compare(observe("<p>Study</p>"), observe(private)),
        Same,
    );
    let clean = known(observe(private));
    let bytes = encode_observation(&clean, "artifact-A", "version:1").unwrap();
    assert!(!String::from_utf8(bytes).unwrap().contains("SENTINEL"));
    check(
        "false authority",
        compare(
            observe_note(NoteInput::Activity(&selected), false),
            observe(""),
        ),
        Unknown {
            reason: IncompleteContent,
        },
    );
    let mut missing = selected.clone();
    missing.detail_html = None;
    check(
        "omitted detail",
        compare(
            observe_note(NoteInput::Activity(&missing), true),
            observe(""),
        ),
        Unknown {
            reason: IncompleteContent,
        },
    );
    // All fixed limits: exact supported boundaries and one-byte/row/token overflow.
    for (max, make) in [
        (1024 * 1024, 0),
        (1024 * 1024, 1),
        (4096, 2),
        (128, 3),
        (16384, 4),
        (128, 5),
        (INPUT_LIMIT, 6),
    ] {
        for n in [max - 1, max, max + 1] {
            let html = match make {
                0 => format!("<pre><code>{}</code></pre>", "x".repeat(n)),
                1 => format!("<p>{}</p>", "x".repeat(n)),
                2 => format!("<h3 id='{}'>Read</h3>", "a".repeat(n)),
                3 => format!("<pre><code lang='{}'>x</code></pre>", "a".repeat(n)),
                4 => format!(
                    "<img src='https://external.example/{}'>",
                    "a".repeat(n - 25)
                ),
                5 => format!("{}x{}", "<div>".repeat(n), "</div>".repeat(n)),
                _ => format!("<script>{}</script>", " ".repeat(n - 17)),
            };
            check(
                "limits +/-1",
                compare(observe(&html), observe(&html)),
                if n > max {
                    Unknown {
                        reason: ResourceLimit,
                    }
                } else {
                    Same
                },
            );
        }
    }
    for n in [INPUT_LIMIT - 1, INPUT_LIMIT, INPUT_LIMIT + 1] {
        let mut root = generated.clone();
        root.sections[0].summary_html = "<script></script>".into();
        root.sections[0].activities[0].inline_html =
            format!("<script>{}</script>", " ".repeat(n - 34));
        let o = observe_note(NoteInput::Root(&root), true);
        check(
            "aggregate input",
            compare(o.clone(), o),
            if n > INPUT_LIMIT {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let mut text = rendered.clone();
        text.push_str(&" ".repeat(n - text.len()));
        let result =
            match project_legacy(text.as_bytes(), SemanticKind::Activity, &a.source.id, None) {
                Ok(e) => compare_legacy(&e, &known(observe("<p>first text</p>"))),
                Err(reason) => Unknown { reason },
            };
        check(
            "legacy input",
            result,
            Unknown {
                reason: if n > INPUT_LIMIT {
                    ResourceLimit
                } else {
                    LostAttributes
                },
            },
        );
    }
    for n in [99999, 100000, 100001] {
        let mut o = known(observe(""));
        o.organisation.clear();
        o.blocks.values_mut().next().unwrap().payload = vec![StudyToken::Text("x".into()); n];
        check(
            "tokens",
            compare_known(&o, &o),
            if n > 100000 {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        o.organisation.push(OrganisationBlock {
            source_id: o.owner_source_id.clone(),
            title: "row".into(),
            section_id: None,
            position: 0,
        });
        check(
            "organisation counts",
            compare_known(&o, &o),
            if n + 1 > 100000 {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let md = format!(
            "<a id=\"cm-{}\"></a>\n\n# Note\n\n{}",
            a.source.id.rsplit(':').next().unwrap(),
            "x\n\n".repeat(n)
        );
        let result = match project_legacy(md.as_bytes(), SemanticKind::Activity, &a.source.id, None)
        {
            Ok(_) => Same,
            Err(reason) => Unknown { reason },
        };
        check(
            "legacy tokens",
            result,
            if n > 100000 {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    for n in [9999, 10000, 10001] {
        let mut root = c.clone();
        root.sections[0].activities.clear();
        for i in 1..n {
            let mut b = c.sections[0].activities[0].clone();
            b.source.id = format!("{}:cm:{i}", c.source.id);
            root.sections[0].activities.push(b);
        }
        let o = observe_note(NoteInput::Root(&root), true);
        check(
            "blocks",
            compare(o.clone(), o),
            if n > 10000 {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let md = format!(
            "# Course\n\n<a id=\"section-1\"></a>\n\n## Section\n\n{}",
            (1..=n)
                .map(|i| format!(
                    "<a id=\"cm-{i}\"></a>\n\n### [Read](https://external.example/A)\n\n"
                ))
                .collect::<String>()
        );
        let result = match project_legacy(md.as_bytes(), SemanticKind::Root, &c.source.id, None) {
            Ok(_) => Same,
            Err(reason) => Unknown { reason },
        };
        check(
            "legacy blocks",
            result,
            if n > 10000 {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    for (bytes, owner, reason) in [
        (Vec::new(), a.source.id.clone(), MissingHistory),
        (vec![0], a.source.id.clone(), CorruptHistory),
        (vec![255], a.source.id.clone(), CorruptHistory),
        (
            b"# title\n".to_vec(),
            a.source.id.clone(),
            UnsupportedSyntax,
        ),
        (
            rendered.as_bytes().to_vec(),
            "moodle:https://moodle.vut.cz:course:999:cm:999".into(),
            ForeignEvidence,
        ),
        (
            vec![b' '; INPUT_LIMIT + 1],
            a.source.id.clone(),
            ResourceLimit,
        ),
    ] {
        assert_eq!(
            project_legacy(&bytes, SemanticKind::Activity, &owner, None).err(),
            Some(reason)
        );
        count += 1;
    }
    let o = known(observe("<p>Read</p>"));
    let bytes = encode_observation(&o, "artifact-A", "version:1").unwrap();
    for (artifact, owner, publication, reason) in [
        (
            "artifact-B",
            o.owner_source_id.as_str(),
            "version:1",
            ForeignEvidence,
        ),
        (
            "artifact-A",
            o.owner_source_id.as_str(),
            "version:2",
            ForeignEvidence,
        ),
        (
            "artifact-A",
            o.owner_source_id.as_str(),
            "candidate:candidate-1",
            ForeignEvidence,
        ),
        ("artifact-A", "foreign", "version:1", ForeignEvidence),
    ] {
        assert_eq!(
            decode_observation(&bytes, artifact, owner, o.kind, publication).err(),
            Some(reason)
        );
        count += 1;
    }
    let text = String::from_utf8(bytes.clone()).unwrap();
    assert_eq!(
        decode_observation(
            text.replace(FORMAT, "future-v9").as_bytes(),
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(UnsupportedFormat)
    );
    assert_eq!(
        decode_observation(
            b"corrupt",
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(CorruptHistory)
    );
    let mut duplicate: toml_edit::DocumentMut = text.parse().unwrap();
    let b = duplicate["blocks"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap()
        .clone();
    duplicate["blocks"]
        .as_array_of_tables_mut()
        .unwrap()
        .push(b);
    assert_eq!(
        decode_observation(
            duplicate.to_string().as_bytes(),
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(CorruptHistory)
    );
    let candidate = encode_observation(&o, "artifact-A", "candidate:candidate-1").unwrap();
    assert_eq!(
        decode_observation(
            &candidate,
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(ForeignEvidence)
    );
    assert!(
        decode_observation(
            &candidate,
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "candidate:candidate-1"
        )
        .is_ok()
    );
    for n in [SIDECAR_LIMIT - 1, SIDECAR_LIMIT, SIDECAR_LIMIT + 1] {
        let mut padded = text.clone();
        padded.push_str(&" ".repeat(n - padded.len()));
        assert_eq!(
            decode_observation(
                padded.as_bytes(),
                "artifact-A",
                &o.owner_source_id,
                o.kind,
                "version:1"
            )
            .err(),
            if n > SIDECAR_LIMIT {
                Some(ResourceLimit)
            } else {
                None
            }
        );
        count += 1;
    }
    // Complete bound bridges use persisted old source, not incoming kind certificates.
    for (old, new, expected) in [
        (&generated_old, &generated_new, Same),
        (&authored_old, &authored_new, Changed),
        (&o, &o, Same),
        (&o, &known(observe("<p>Changed</p>")), Changed),
    ] {
        let dir = FixtureDir::new();
        let mut d = doc();
        let mut i = input();
        i.owner_source_id = old.owner_source_id.clone();
        if old.kind == SemanticKind::Activity {
            i.source_url = selected.source.url.clone();
        }
        store::publish_artifact(&dir.0, &mut d, &i).unwrap();
        let encoded = encode_observation(old, &i.id, "version:1").unwrap();
        dir.write(".fit-proof.bin", encoded);
        let v = d["artifacts"]
            .as_array_of_tables_mut()
            .unwrap()
            .get_mut(0)
            .unwrap()["versions"]
            .as_array_of_tables_mut()
            .unwrap()
            .get_mut(0)
            .unwrap();
        v["semantic_baseline"] = toml_edit::value(".fit-proof.bin");
        v["semantic_format"] = toml_edit::value(FORMAT);
        v["semantic_kind"] = toml_edit::value(old.kind.name());
        let projection = Projection::Known(new.clone());
        let assessment = store::assess_artifact(
            &dir.0,
            &d,
            &i,
            old.kind,
            Some(&projection),
            MaterialProvenance::ObservedBytes,
            &fit_progress_tracker::import::ContentAuthority::Complete,
        )
        .unwrap();
        assert_eq!(assessment.upstream, expected);
        count += 1;
        let row = &d["artifacts"].as_array_of_tables().unwrap().get(0).unwrap()["versions"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap();
        assert_eq!(
            store::load_observation(
                &dir.0,
                row,
                &i.id,
                &i.owner_source_id,
                old.kind,
                "version:2"
            )
            .err(),
            Some(ForeignEvidence)
        );
        count += 1;
    }
    for n in [SIDECAR_LIMIT - 1, SIDECAR_LIMIT, SIDECAR_LIMIT + 1] {
        let mut observation = known(observe(""));
        observation.organisation.clear();
        let block = observation.blocks.values_mut().next().unwrap();
        let overhead = observation.owner_source_id.len()
            + block.source_id.len()
            + format!("{}:detail", block.source_id).len();
        let mut remaining = n - overhead;
        while remaining > 0 {
            let len = remaining.min(1024 * 1024);
            block.payload.push(StudyToken::Text("x".repeat(len)));
            remaining -= len;
        }
        assert_eq!(
            validate(&observation).err(),
            if n > SIDECAR_LIMIT {
                Some(ResourceLimit)
            } else {
                None
            }
        );
        count += 1;
    }
    for (a, b) in [
        (
            "<a href='https://external.example/A'>Read</a>",
            "<a href='https://external.example/B'>Read</a>",
        ),
        (
            "<h3 id='one'>A</h3><h3 id='two'>B</h3>",
            "<h3 id='two'>A</h3><h3 id='one'>B</h3>",
        ),
        (
            "<table><tr><td colspan='2'>A</td></tr></table>",
            "<table><tr><td>A</td></tr></table>",
        ),
    ] {
        assert_eq!(compare(observe(a), observe(b)), Changed);
        count += 1;
    }
    let duplicate = format!(
        "{old_root}\n{}",
        old_root
            .split("<a id=\"cm-")
            .nth(1)
            .map(|s| format!("<a id=\"cm-{s}"))
            .unwrap()
    );
    assert_eq!(
        project_legacy(duplicate.as_bytes(), SemanticKind::Root, &c.source.id, None).err(),
        Some(CorruptHistory)
    );
    count += 1;
    let unsafe_codec = text.replace(
        "text = \"Read\"",
        "text = \"Read\", href = \"javascript:evil()\"",
    );
    assert_eq!(
        decode_observation(
            unsafe_codec.as_bytes(),
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(UnsupportedSyntax)
    );
    count += 1;
    let changed_format = text.replace(FORMAT, "study-v1");
    assert_eq!(
        decode_observation(
            changed_format.as_bytes(),
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "version:1"
        )
        .err(),
        Some(UnsupportedFormat)
    );
    count += 1;
    let candidate_changed = encode_observation(
        &known(observe("<p>Changed</p>")),
        "artifact-A",
        "candidate:candidate-2",
    )
    .unwrap();
    assert_eq!(
        decode_observation(
            &candidate_changed,
            "artifact-A",
            &o.owner_source_id,
            o.kind,
            "candidate:candidate-1"
        )
        .err(),
        Some(ForeignEvidence)
    );
    count += 1;
    println!(
        "production source matrix: {count} literal comparison/budget checks plus codec/binding invariants"
    );
    let dir = FixtureDir::new();
    let d = phase04_publish(
        &phase04_course(
            "<pre><code class='language-rust'>a  b\n</code></pre><h3 id='one'>Read</h3>",
        ),
        &dir,
    );
    let v = phase04_root(&d)["versions"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    assert_eq!(
        v.get("semantic_format").and_then(toml_edit::Item::as_str),
        Some("study-source-v1")
    );
    let bytes =
        std::fs::read_to_string(dir.0.join(v["semantic_baseline"].as_str().unwrap())).unwrap();
    assert!(bytes.contains("language = \"rust\""));
    assert!(bytes.contains("publication_ref = \"version:1\""));
    assert!(bytes.contains("id = \"one\""));
}
#[test]
fn should_phase04_content_matrix() {
    for edited in [false, true] {
        let dir = FixtureDir::new();
        let a = phase04_course("<pre><code class='language-rust'>a</code></pre>");
        let d = phase04_publish(&a, &dir);
        let old = phase04_root(&d)["path"].as_str().unwrap().to_owned();
        let baseline = snapshot(&dir.0);
        if edited {
            dir.write(&old, b"exact personal notes");
        }
        let b = phase04_course("<pre><code class='language-python'>a</code></pre>");
        let d = phase04_publish(&b, &dir);
        let root = phase04_root(&d);
        assert_eq!(
            root["versions"].as_array_of_tables().unwrap().len(),
            2,
            "equal-display attribute change must publish"
        );
        let review = root["reviews"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap();
        assert_eq!(
            review["kind"].as_str(),
            Some(if edited { "conflict" } else { "update" })
        );
        assert_eq!(review["previous_version"].as_integer(), Some(1));
        assert_eq!(review["published_version"].as_integer(), Some(2));
        if edited {
            assert_eq!(
                std::fs::read(dir.0.join(&old)).unwrap(),
                b"exact personal notes"
            );
        }
        for (p, bytes) in baseline.iter().filter(|(p, _)| p.contains(".fit-")) {
            assert_eq!(&std::fs::read(dir.0.join(p)).unwrap(), bytes);
        }
        let after = snapshot(&dir.0);
        phase04_publish(&b, &dir);
        assert_eq!(snapshot(&dir.0), after);
        let d = phase04_publish(&a, &dir);
        assert_eq!(
            phase04_root(&d)["versions"]
                .as_array_of_tables()
                .unwrap()
                .len(),
            3
        );
        assert_eq!(
            phase04_root(&d)["reviews"]
                .as_array_of_tables()
                .unwrap()
                .len(),
            2
        );
        let reviews = phase04_root(&d)["reviews"].as_array_of_tables().unwrap();
        assert_eq!(reviews.get(0).unwrap()["state"].as_str(), Some("pending"));
        assert_eq!(reviews.get(1).unwrap()["kind"].as_str(), Some("update"));
        assert_eq!(
            reviews.get(1).unwrap()["previous_version"].as_integer(),
            Some(2)
        );
    }
    let dir = FixtureDir::new();
    let a = phase04_course("<p>Read <em>carefully</em> now</p>");
    phase04_publish(&a, &dir);
    let before = snapshot(&dir.0);
    phase04_publish(
        &phase04_course("<p>Read <strong>carefully</strong> now</p>"),
        &dir,
    );
    assert_eq!(
        snapshot(&dir.0),
        before,
        "display decoration cannot create a source revision"
    );
    use fit_progress_tracker::import::{
        ContentAuthority,
        refresh::{ContentComparison, MaterialProvenance, SemanticKind},
    };
    use store::PublicationOutcome;
    let dir = FixtureDir::new();
    let mut large = input();
    large.preferred_path = "large.pdf".into();
    large.upstream = vec![b'x'; fit_progress_tracker::import::refresh::SIDECAR_LIMIT + 1];
    large.rendered = large.upstream.clone();
    let mut d = doc();
    store::publish_artifact(&dir.0, &mut d, &large).unwrap();
    let a = store::assess_artifact(
        &dir.0,
        &d,
        &large,
        SemanticKind::Binary,
        None,
        MaterialProvenance::ObservedBytes,
        &ContentAuthority::Complete,
    )
    .unwrap();
    assert_eq!(
        a.upstream,
        ContentComparison::Same,
        "note/codec limits are not a binary file cap"
    );
    assert_eq!(a.local_edited, Some(false));
    *large.upstream.last_mut().unwrap() = b'y';
    large.rendered = large.upstream.clone();
    assert_eq!(
        store::assess_artifact(
            &dir.0,
            &d,
            &large,
            SemanticKind::Binary,
            None,
            MaterialProvenance::ObservedBytes,
            &ContentAuthority::Complete
        )
        .unwrap()
        .upstream,
        ContentComparison::Changed
    );
    // Binary and exact local separation, including loss of the rendered comparison.
    for local in ["clean", "edited", "missing"] {
        for upstream in ["same", "changed", "unknown"] {
            let dir = FixtureDir::new();
            let mut d = doc();
            let mut i = input();
            i.preferred_path = "material.pdf".into();
            i.upstream = b"PDF A".to_vec();
            i.rendered = i.upstream.clone();
            let first = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
            let path = first.path.unwrap();
            match local {
                "edited" => dir.write(&path, b"personal bytes"),
                "missing" => std::fs::remove_file(dir.0.join(&path)).unwrap(),
                _ => {}
            }
            if upstream == "changed" {
                i.upstream = b"PDF B".to_vec();
                i.rendered = i.upstream.clone();
            }
            if upstream == "unknown" {
                let v = store::artifact(&d, &i.id).unwrap()["versions"]
                    .as_array_of_tables()
                    .unwrap()
                    .get(0)
                    .unwrap();
                std::fs::remove_file(dir.0.join(v["source_baseline"].as_str().unwrap())).unwrap();
            }
            let a = store::assess_artifact(
                &dir.0,
                &d,
                &i,
                SemanticKind::Binary,
                None,
                MaterialProvenance::ObservedBytes,
                &ContentAuthority::Complete,
            )
            .unwrap();
            assert_eq!(
                a.local_edited,
                if upstream == "unknown" {
                    None
                } else {
                    Some(local == "edited")
                }
            );
            assert!(matches!(
                (upstream, a.upstream),
                ("same", ContentComparison::Same)
                    | ("changed", ContentComparison::Changed)
                    | ("unknown", ContentComparison::Unknown { .. })
            ));
            let old_versions = store::artifact(&d, &i.id).unwrap()["versions"].to_string();
            let result = store::publish_assessed_artifact(&dir.0, &mut d, &i, None, &a).unwrap();
            if upstream == "changed" {
                assert_eq!(
                    result.outcome,
                    if local == "edited" {
                        PublicationOutcome::Conflict
                    } else {
                        PublicationOutcome::ContentUpdated
                    }
                );
                assert_ne!(result.path.as_deref(), Some(path.as_str()));
                assert_eq!(
                    store::artifact(&d, &i.id).unwrap()["versions"]
                        .as_array_of_tables()
                        .unwrap()
                        .len(),
                    2
                );
            } else {
                assert_eq!(
                    store::artifact(&d, &i.id).unwrap()["versions"].to_string(),
                    old_versions
                );
            }
            if local == "edited" {
                assert_eq!(std::fs::read(dir.0.join(path)).unwrap(), b"personal bytes");
            }
        }
    }
    // A missing rendered baseline must not invent clean/conflict from current bytes.
    let dir = FixtureDir::new();
    let mut d = doc();
    let mut i = input();
    i.upstream = b"A".to_vec();
    i.rendered = b"render A".to_vec();
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    let v = store::artifact(&d, &i.id).unwrap()["versions"]
        .as_array_of_tables()
        .unwrap()
        .get(0)
        .unwrap();
    std::fs::remove_file(dir.0.join(v["rendered_baseline"].as_str().unwrap())).unwrap();
    i.upstream = b"B".to_vec();
    i.rendered = b"render B".to_vec();
    let a = store::assess_artifact(
        &dir.0,
        &d,
        &i,
        SemanticKind::Binary,
        None,
        MaterialProvenance::ObservedBytes,
        &ContentAuthority::Complete,
    )
    .unwrap();
    assert_eq!(a.upstream, ContentComparison::Changed);
    assert_eq!(a.local_edited, None);
    let result = store::publish_assessed_artifact(&dir.0, &mut d, &i, None, &a).unwrap();
    assert_eq!(result.outcome, PublicationOutcome::ComparisonUnverified);
    assert_eq!(
        store::artifact(&d, &i.id).unwrap()["versions"]
            .as_array_of_tables()
            .unwrap()
            .len(),
        1
    );
    assert!(store::artifact(&d, &i.id).unwrap().get("reviews").is_none());
    // Required semantic persistence failing AFTER display/source writes cannot advance success.
    let dir = FixtureDir::new();
    let c = phase04_course("<p>A</p>");
    let mut d = phase04_publish(&c, &dir);
    let id = d["moodle"]["root_artifact_id"].as_str().unwrap().to_owned();
    let mut i = input();
    i.id = id.clone();
    i.upstream = b"B".to_vec();
    i.rendered = b"B".to_vec();
    let projection = fit_progress_tracker::import::refresh::observe_note(
        fit_progress_tracker::import::refresh::NoteInput::Root(&phase04_course("<p>B</p>")),
        true,
    );
    let a = store::assess_artifact(
        &dir.0,
        &d,
        &i,
        SemanticKind::Root,
        Some(&projection),
        MaterialProvenance::ObservedBytes,
        &ContentAuthority::Complete,
    )
    .unwrap();
    assert_eq!(a.upstream, ContentComparison::Changed);
    let mut invalid = projection;
    if let fit_progress_tracker::import::refresh::Projection::Known(o) = &mut invalid {
        o.blocks
            .values_mut()
            .find(|b| !b.payload.is_empty())
            .unwrap()
            .payload
            .pop();
    }
    let versions = store::artifact(&d, &id).unwrap()["versions"].to_string();
    let path = store::artifact(&d, &id).unwrap()["path"].to_string();
    let result = store::publish_assessed_artifact(&dir.0, &mut d, &i, Some(&invalid), &a).unwrap();
    assert_eq!(result.outcome, PublicationOutcome::Failed);
    assert_eq!(
        store::artifact(&d, &id).unwrap()["versions"].to_string(),
        versions
    );
    assert_eq!(store::artifact(&d, &id).unwrap()["path"].to_string(), path);
    assert!(store::artifact(&d, &id).unwrap().get("reviews").is_none());
    let dir = FixtureDir::new();
    let mut c = phase04_course("");
    c.sections[0].activities.clear();
    c.sections[0].summary_html = "<p>first summary</p>".into();
    let mut d = phase04_publish(&c, &dir);
    let id = d["moodle"]["root_artifact_id"].as_str().unwrap().to_owned();
    let t = d["artifacts"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
        .find(|t| t["id"].as_str() == Some(&id))
        .unwrap();
    for v in t["versions"].as_array_of_tables_mut().unwrap().iter_mut() {
        for k in ["semantic_kind", "semantic_format", "semantic_baseline"] {
            v.remove(k);
        }
    }
    dir.write("IAL.toml", d.to_string());
    c.sections[0].summary_html = "<p>changed summary</p>".into();
    let d = phase04_publish(&c, &dir);
    assert_eq!(
        phase04_root(&d)["versions"]
            .as_array_of_tables()
            .unwrap()
            .len(),
        2,
        "unambiguous first root body change"
    );
    assert_eq!(
        phase04_root(&d)["reviews"]
            .as_array_of_tables()
            .unwrap()
            .get(0)
            .unwrap()["kind"]
            .as_str(),
        Some("update")
    );
}
#[test]
fn should_phase04_unverified_baselines() {
    let dir = FixtureDir::new();
    let a = phase04_course("<h3 id='one'>Read</h3>");
    let mut d = phase04_publish(&a, &dir);
    let id = d["moodle"]["root_artifact_id"].as_str().unwrap().to_owned();
    let t = d["artifacts"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
        .find(|t| t["id"].as_str() == Some(&id))
        .unwrap();
    for v in t["versions"].as_array_of_tables_mut().unwrap().iter_mut() {
        for k in ["semantic_kind", "semantic_format", "semantic_baseline"] {
            v.remove(k);
        }
    }
    dir.write("IAL.toml", d.to_string());
    let old = phase04_root(&d)["versions"].to_string();
    let path = phase04_root(&d)["path"].as_str().unwrap().to_owned();
    dir.write(&path, b"notes");
    let b = phase04_course("<h3 id='two'>Read</h3>");
    let d = phase04_publish(&b, &dir);
    assert_eq!(
        phase04_root(&d)
            .get("comparison_status")
            .and_then(toml_edit::Item::as_str),
        Some("unverified")
    );
    assert_eq!(phase04_root(&d)["versions"].to_string(), old);
    assert_eq!(phase04_root(&d)["path"].as_str(), Some(path.as_str()));
    let before = snapshot(&dir.0);
    phase04_publish(&b, &dir);
    assert_eq!(snapshot(&dir.0), before, "repeat cannot adopt candidate");
    assert_eq!(std::fs::read(dir.0.join(path)).unwrap(), b"notes");
    // Changed fresh candidates never promote the successful legacy revision, even after ack.
    let changed = phase04_course("<h3 id='three'>Different</h3>");
    let mut d = phase04_publish(&changed, &dir);
    assert_eq!(phase04_root(&d)["versions"].to_string(), old);
    assert_eq!(
        phase04_root(&d)["candidates"]
            .as_array_of_tables()
            .unwrap()
            .len(),
        1
    );
    let row = d["artifacts"]
        .as_array_of_tables_mut()
        .unwrap()
        .iter_mut()
        .find(|t| t["id"].as_str() == Some(&id))
        .unwrap();
    row["personal_ack"] = toml_edit::value(true);
    dir.write("IAL.toml", d.to_string());
    let before = snapshot(&dir.0);
    phase04_publish(&changed, &dir);
    assert_eq!(snapshot(&dir.0), before);
    // Restart with safe missing/corrupt/future/foreign payloads is Unknown, never fallback/adoption.
    use fit_progress_tracker::import::{ContentAuthority, refresh::*};
    for mode in [
        "missing",
        "corrupt",
        "future",
        "foreign",
        "candidate-ref",
        "unverified-authority",
    ] {
        let dir = FixtureDir::new();
        let c = phase04_course("<p>Read</p>");
        let mut d = phase04_publish(&c, &dir);
        let id = d["moodle"]["root_artifact_id"].as_str().unwrap().to_owned();
        let v = d["artifacts"]
            .as_array_of_tables_mut()
            .unwrap()
            .iter_mut()
            .find(|t| t["id"].as_str() == Some(&id))
            .unwrap()["versions"]
            .as_array_of_tables_mut()
            .unwrap()
            .get_mut(0)
            .unwrap();
        let semantic = v["semantic_baseline"].as_str().unwrap().to_owned();
        let original = std::fs::read_to_string(dir.0.join(&semantic)).unwrap();
        match mode {
            "missing" => std::fs::remove_file(dir.0.join(&semantic)).unwrap(),
            "corrupt" => dir.write(&semantic, b"corrupt"),
            "future" => dir.write(&semantic, original.replace(FORMAT, "future-v9")),
            "foreign" => dir.write(
                &semantic,
                original.replace(
                    &format!("artifact_id = \"{id}\""),
                    "artifact_id = \"foreign\"",
                ),
            ),
            "candidate-ref" => dir.write(
                &semantic,
                original.replace(
                    "publication_ref = \"version:1\"",
                    "publication_ref = \"candidate:candidate-1\"",
                ),
            ),
            _ => {
                v["content_authority"] = toml_edit::value("unverified");
                v["content_reason"] = toml_edit::value("incomplete-content");
            }
        }
        dir.write("IAL.toml", d.to_string());
        let versions = phase04_root(&d)["versions"].to_string();
        let d = phase04_publish(&c, &dir);
        assert_eq!(phase04_root(&d)["versions"].to_string(), versions, "{mode}");
        assert_eq!(
            phase04_root(&d)["comparison_status"].as_str(),
            Some("unverified")
        );
        let reconciled = snapshot(&dir.0);
        phase04_publish(&c, &dir);
        assert_eq!(snapshot(&dir.0), reconciled, "{mode}: repeat");
    }
    // Malformed optional references refuse BEFORE any file publication or mutation.
    let dir = FixtureDir::new();
    let c = phase04_course("<p>Read</p>");
    let d = phase04_publish(&c, &dir);
    let mut i = input();
    i.id = d["moodle"]["root_artifact_id"].as_str().unwrap().into();
    for (key, value) in [
        ("semantic_baseline", toml_edit::value("../escape")),
        ("semantic_format", toml_edit::value(7)),
        ("content_authority", toml_edit::value(false)),
        ("content_authority", toml_edit::value("guessed")),
    ] {
        let mut bad = d.clone();
        let v = bad["artifacts"]
            .as_array_of_tables_mut()
            .unwrap()
            .iter_mut()
            .find(|t| t["id"].as_str() == Some(&i.id))
            .unwrap()["versions"]
            .as_array_of_tables_mut()
            .unwrap()
            .get_mut(0)
            .unwrap();
        v[key] = value;
        let before = snapshot(&dir.0);
        let serialized = bad.to_string();
        assert!(
            store::assess_artifact(
                &dir.0,
                &bad,
                &i,
                SemanticKind::Root,
                Some(&observe_note(NoteInput::Root(&c), true)),
                MaterialProvenance::ObservedBytes,
                &ContentAuthority::Complete
            )
            .is_err()
        );
        assert_eq!(bad.to_string(), serialized);
        assert_eq!(snapshot(&dir.0), before);
    }
}
#[test]
fn metadata_should_keep_one_work_and_hand_edits_across_move() {
    let mut d = doc();
    let section = Section {
        source: Source {
            id: "moodle:https://moodle.vut.cz:course:302503:section:141189".into(),
            url: "https://moodle.vut.cz/course/section.php?id=141189".into(),
        },
        title: "Domácí úlohy".into(),
        summary_html: String::new(),
        capture_dir: None,
        activities: vec![],
    };
    let sid = store::upsert_section(&mut d, &section, "Domácí úlohy").unwrap();
    let id = store::upsert_work(&mut d, &source(), &sid, "Zadání", "note", None).unwrap();
    manifest::rate(&mut d, &id, 7).unwrap();
    manifest::toggle_done(&mut d, &id).unwrap();
    d = d
        .to_string()
        .replace("rating = 7", "rating = 7 # keep\nprivate = 'mine'")
        .parse()
        .unwrap();
    let same = store::upsert_work(&mut d, &source(), &sid, "New title", "note", None).unwrap();
    assert_eq!(same, id);
    assert_eq!(d["items"].as_array_of_tables().unwrap().len(), 1);
    assert!(d.to_string().contains("rating = 7 # keep"));
    assert!(d.to_string().contains("private = 'mine'"));
    assert_eq!(
        d["items"].as_array_of_tables().unwrap().get(0).unwrap()["title"].as_str(),
        Some("Zadání")
    );
}
#[test]
fn should_preserve_manual_collision_edits_versions_and_restore() {
    let dir = FixtureDir::new();
    dir.write("IAL.md", b"");
    let mut d = doc();
    let mut i = input();
    let a = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(a.path.as_deref(), Some("IAL-2.md"));
    dir.write("IAL-2.md", b"my notes");
    let before = d.to_string();
    let tree = snapshot(&dir.0);
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(d.to_string(), before);
    assert_eq!(snapshot(&dir.0), tree);
    i.rendered = b"# Changed link\n".to_vec();
    let changed = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(changed.path.as_deref(), Some("IAL-3.md"));
    assert_eq!(std::fs::read(dir.0.join("IAL-2.md")).unwrap(), b"my notes");
    std::fs::remove_file(dir.0.join("IAL-3.md")).unwrap();
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(std::fs::read(dir.0.join("IAL-3.md")).unwrap(), i.rendered);
    assert_eq!(std::fs::read(dir.0.join("IAL.md")).unwrap(), b"");
    store::validate_metadata(&dir.0, &d).unwrap();
    let (_, untracked) = fit_progress_tracker::storage::discovery::statuses(&dir.0, &d).unwrap();
    assert_eq!(untracked, vec!["IAL.md"]);
    let tree = snapshot(&dir.0);
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    assert_eq!(snapshot(&dir.0), tree);
}
#[test]
fn metadata_should_reject_unsafe_version_paths() {
    let dir = FixtureDir::new();
    let mut d = doc();
    store::publish_artifact(&dir.0, &mut d, &input()).unwrap();
    let bad = d
        .to_string()
        .replace("source_baseline = \"", "source_baseline = \"../")
        .parse()
        .unwrap();
    assert!(store::validate_metadata(&dir.0, &bad).is_err());
    assert!(
        store::select_artifact_path(
            &dir.0,
            &d,
            "artifact-9",
            "../escape",
            false,
            &BTreeSet::new()
        )
        .is_err()
    );
}
#[test]
fn should_clear_failed_status_on_identical_success_without_replacing_annotations() {
    let dir = FixtureDir::new();
    let mut d = doc();
    let i = input();
    let first = store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    dir.write(first.path.as_ref().unwrap(), b"my annotations");
    store::record_failure(&mut d, &i, "failed", "transfer unavailable").unwrap();
    let count = d["artifacts"].as_array_of_tables().unwrap().get(0).unwrap()["versions"]
        .as_array_of_tables()
        .unwrap()
        .len();
    store::publish_artifact(&dir.0, &mut d, &i).unwrap();
    let t = d["artifacts"].as_array_of_tables().unwrap().get(0).unwrap();
    assert_eq!(t["status"].as_str(), Some("generated"));
    assert!(t.get("diagnostic").is_none());
    assert_eq!(t["versions"].as_array_of_tables().unwrap().len(), count);
    assert_eq!(
        std::fs::read(dir.0.join(first.path.unwrap())).unwrap(),
        b"my annotations"
    );
}
#[cfg(unix)]
#[test]
fn should_refuse_symlink_publication_and_preserve_manifest_conflict() {
    let dir = FixtureDir::new();
    dir.write("outside", b"mine");
    std::os::unix::fs::symlink(dir.0.join("outside"), dir.0.join("IAL.md")).unwrap();
    assert!(store::publish_artifact(&dir.0, &mut doc(), &input()).is_err());
    let path = dir.0.join("IAL.toml");
    manifest::publish_new(&path, &doc()).unwrap();
    let old = std::fs::read(&path).unwrap();
    dir.write("IAL.toml", b"# editor\ncode='IAL'\n");
    assert!(manifest::replace_checked(&path, &old, &doc()).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"# editor\ncode='IAL'\n");
}
