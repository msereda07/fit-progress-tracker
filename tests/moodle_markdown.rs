#[path = "support/semantic_probe.rs"]
mod semantic_probe;
mod support;
use fit_progress_tracker::import::{LinkMap, markdown::*, moodle::read_saved_course};
use support::*;

#[test]
fn should_phase04_semantic_probe() {
    use ContentComparison::{Changed, Same, Unknown};
    use UnknownReason::*;
    use fit_progress_tracker::import::ActivityKind;
    use semantic_probe::*;
    let mut counts = [0usize; 3];
    let mut failures = Vec::new();
    let mut check = |name: &str, actual: ContentComparison, expected: ContentComparison| {
        counts[match expected {
            Same => 0,
            Changed => 1,
            Unknown { .. } => 2,
        }] += 1;
        if actual != expected {
            failures.push(format!("{name}: expected {expected:?}, got {actual:?}"));
        }
    };
    let compare = |a: &Projection, b: &Projection| match (a, b) {
        (Projection::Known(a), Projection::Known(b)) => compare_known(a, b),
        (Projection::Unknown(reason), _) | (_, Projection::Unknown(reason)) => {
            Unknown { reason: *reason }
        }
    };
    let known = |p: Projection| match p {
        Projection::Known(o) => o,
        other => panic!("required complete observation: {other:?}"),
    };
    let input = collection();
    let course = read_saved_course(&input.0.join("course.html"), None).unwrap();
    let activity = &course.sections[2].activities[1];
    let old = render_activity(activity, "index.md", &LinkMap::new()).unwrap();
    let legacy = project_legacy(
        old.as_bytes(),
        SemanticKind::Activity,
        &activity.source.id,
        None,
    )
    .unwrap();
    let observed = known(observe_note(NoteInput::Activity(activity), true));
    check(
        "partial activity repeat",
        compare_legacy(&legacy, &observed),
        Unknown {
            reason: LostAttributes,
        },
    );
    let mut incoming = activity.clone();
    incoming.detail_html = incoming
        .detail_html
        .map(|h| h.replace("nezasahujte", "neměňte"));
    let new = render_activity(&incoming, "index.md", &LinkMap::new()).unwrap();
    assert_ne!(old, new);
    check(
        "first retained assignment text",
        compare_legacy(
            &legacy,
            &known(observe_note(NoteInput::Activity(&incoming), true)),
        ),
        Changed,
    );
    incoming = activity.clone();
    incoming.title = "Organisation rename".into();
    check(
        "fresh activity generated title",
        compare_known(
            &observed,
            &known(observe_note(NoteInput::Activity(&incoming), true)),
        ),
        Same,
    );
    check(
        "legacy activity title",
        compare_legacy(
            &legacy,
            &known(observe_note(NoteInput::Activity(&incoming), true)),
        ),
        Unknown {
            reason: LostAttributes,
        },
    );

    // Actual fragment observations establish whether historical bytes even carry
    // the required evidence. They are not guessed Markdown/parser fixtures.
    let render = |html| fragment(html, &course.source.url, "IAL.md", &LinkMap::new()).unwrap();
    let language_a = render("<pre><code class='language-rust'>a  b\n</code></pre>");
    let language_b = render("<pre><code class='language-python'>a  b\n</code></pre>");
    let anchor_a = render("<h3 id='authored-one'>Study</h3><p>Text</p>");
    let anchor_b = render("<h3 id='authored-two'>Study</h3><p>Text</p>");
    assert_eq!(language_a, language_b, "actual sanitizer drops language");
    assert_eq!(anchor_a, anchor_b, "actual sanitizer drops authored IDs");

    // A supported empty-inline LinkOnly and authored Label emit *identical*
    // legacy bytes for the same owner/cm. For a title-only change the required
    // comparison is equal in the first case and unequal in the second.
    let mut link_course = course.clone();
    link_course.sections.truncate(1);
    link_course.sections[0].summary_html.clear();
    link_course.sections[0].activities.truncate(1);
    let a = &mut link_course.sections[0].activities[0];
    a.kind = ActivityKind::LinkOnly;
    a.title = "Authored".into();
    a.source.url = "https://external.example/A#one".into();
    a.inline_html.clear();
    a.detail_html = None;
    let mut label_course = link_course.clone();
    label_course.sections[0].activities[0].kind = ActivityKind::Label;
    label_course.sections[0].activities[0].inline_html =
        "<h3><a href='https://external.example/A#one'>Authored</a></h3>".into();
    let link_old = render_course(&link_course, "IAL.md", &LinkMap::new()).unwrap();
    let label_old = render_course(&label_course, "IAL.md", &LinkMap::new()).unwrap();
    let link_observed = known(observe_note(NoteInput::Root(&link_course), true));
    let label_observed = known(observe_note(NoteInput::Root(&label_course), true));
    assert_eq!(
        link_old, label_old,
        "reproduction must use an actual byte collision"
    );
    link_course.sections[0].activities[0].title = "Renamed".into();
    label_course.sections[0].activities[0].inline_html =
        "<h3><a href='https://external.example/A#one'>Renamed</a></h3>".into();
    let link_new = render_course(&link_course, "IAL.md", &LinkMap::new()).unwrap();
    let label_new = render_course(&label_course, "IAL.md", &LinkMap::new()).unwrap();
    assert_eq!(link_new, label_new);
    let projection = project_legacy(
        link_old.as_bytes(),
        SemanticKind::Root,
        &course.source.id,
        None,
    )
    .unwrap();
    let link_next = known(observe_note(NoteInput::Root(&link_course), true));
    let label_next = known(observe_note(NoteInput::Root(&label_course), true));
    check(
        "actual legacy generated collision",
        compare_legacy(&projection, &link_next),
        Unknown {
            reason: AmbiguousAuthorship,
        },
    );
    check(
        "actual legacy authored collision",
        compare_legacy(&projection, &label_next),
        Unknown {
            reason: AmbiguousAuthorship,
        },
    );
    check(
        "fresh generated rename",
        compare_known(&link_observed, &link_next),
        Same,
    );
    check(
        "fresh authored rename",
        compare_known(&label_observed, &label_next),
        Changed,
    );
    check(
        "fresh exact repeat",
        compare_known(&link_observed, &link_observed),
        Same,
    );
    for (name, old_observation, new_observation, expected) in [
        (
            "complete generated history bridge",
            &link_observed,
            &link_next,
            Same,
        ),
        (
            "complete authored history bridge",
            &label_observed,
            &label_next,
            Changed,
        ),
    ] {
        let proof = qualify_history(
            link_old.as_bytes(),
            old_observation,
            "study-source-v1",
            "root",
            "version:1",
            "root",
            "version:1",
        )
        .unwrap();
        let bridge = project_legacy(
            link_old.as_bytes(),
            SemanticKind::Root,
            &course.source.id,
            Some(&proof),
        )
        .unwrap();
        check(name, compare_legacy(&bridge, new_observation), expected);
    }
    let frozen_slots = projection.retained.clone();
    for action in [
        "repeat",
        "restart",
        "acknowledge",
        "bulk acknowledge",
        "exact history recovery",
        "source return",
    ] {
        // Operational events furnish no HistoricalProof. Candidate knowledge is
        // never fed into the successful historical lane.
        check(
            action,
            compare_legacy(&projection, &label_next),
            Unknown {
                reason: AmbiguousAuthorship,
            },
        );
        check(
            "known candidate repeat does not qualify success",
            compare_known(&label_next, &label_next),
            Same,
        );
        assert!(projection.complete.is_none());
        assert_eq!(projection.retained, frozen_slots);
    }
    for destination in [
        "https://external.example/B#one",
        "https://external.example/A#two",
    ] {
        let mut changed = link_course.clone();
        changed.sections[0].activities[0].source.url = destination.into();
        let next = known(observe_note(NoteInput::Root(&changed), true));
        check(
            "retained invariant generated target",
            compare_legacy(&projection, &next),
            Changed,
        );
        check(
            "fresh generated target",
            compare_known(&link_observed, &next),
            Changed,
        );
        let mut changed = label_course.clone();
        changed.sections[0].activities[0].inline_html =
            format!("<h3><a href='{destination}'>Renamed</a></h3>");
        let next = known(observe_note(NoteInput::Root(&changed), true));
        check(
            "retained invariant authored target",
            compare_legacy(&projection, &next),
            Changed,
        );
        check(
            "fresh authored target",
            compare_known(&label_observed, &next),
            Changed,
        );
    }

    // Every source fragment in the matrix enters through an actual normalized
    // Activity before sanitizer/htmd; expected results are literal, not helper-derived.
    let mut selected = activity.clone();
    selected.inline_html.clear();
    selected.kind = ActivityKind::Page;
    selected.source.url = "https://moodle.vut.cz/mod/page/view.php?id=712826".into();
    let observation = |html: &str| {
        let mut a = selected.clone();
        a.detail_html = Some(html.into());
        observe_note(NoteInput::Activity(&a), true)
    };
    let shared_map = LinkMap::from([
        ("https://external.example/A".into(), "retained.md".into()),
        ("https://external.example/B".into(), "retained.md".into()),
    ]);
    let old_target = "<a href='https://external.example/A'>Read</a>";
    let new_target = "<a href='https://external.example/B'>Read</a>";
    assert_eq!(
        fragment(old_target, &selected.source.url, "index.md", &shared_map).unwrap(),
        fragment(new_target, &selected.source.url, "index.md", &shared_map).unwrap()
    );
    check(
        "equal localized display retains original targets",
        compare(&observation(old_target), &observation(new_target)),
        Changed,
    );
    for (name, a, b) in [
        (
            "same-display authored anchor order",
            "<h3 id='one'>A</h3><h3 id='two'>B</h3>",
            "<h3 id='two'>A</h3><h3 id='one'>B</h3>",
        ),
        (
            "same-display meaningful cell spans",
            "<table><tr><td colspan='2'>A</td></tr></table>",
            "<table><tr><td>A</td></tr></table>",
        ),
    ] {
        assert_eq!(
            fragment(a, &selected.source.url, "index.md", &LinkMap::new()).unwrap(),
            fragment(b, &selected.source.url, "index.md", &LinkMap::new()).unwrap()
        );
        check(name, compare(&observation(a), &observation(b)), Changed);
    }
    let pairs: &[(&str, &str, &str, ContentComparison)] = &[
        (
            "class/style/emphasis",
            "<p>Read <em>carefully</em> now</p>",
            "<p class='x' style='color:red'>Read <strong>carefully</strong> now</p>",
            Same,
        ),
        (
            "ordinary whitespace",
            "<p> Read  carefully\n now </p>",
            "<p>Read carefully now</p>",
            Same,
        ),
        (
            "decorative boundary",
            "<p>a <em>b</em> c</p>",
            "<p>a b c</p>",
            Same,
        ),
        (
            "no invented word boundary",
            "<p>a<em>b</em>c</p>",
            "<p>abc</p>",
            Same,
        ),
        ("case", "<p>Read</p>", "<p>read</p>", Changed),
        ("punctuation", "<p>Read!</p>", "<p>Read?</p>", Changed),
        ("numbers", "<p>Study 12</p>", "<p>Study 13</p>", Changed),
        ("word order", "<p>one two</p>", "<p>two one</p>", Changed),
        (
            "block order",
            "<p>one</p><p>two</p>",
            "<p>two</p><p>one</p>",
            Changed,
        ),
        ("heading depth", "<h2>Read</h2>", "<h3>Read</h3>", Changed),
        (
            "known no language to rust",
            "<pre><code>a  b\n</code></pre>",
            "<pre><code class='language-rust'>a  b\n</code></pre>",
            Changed,
        ),
        (
            "known rust to python",
            "<pre><code class='language-rust'>a  b\n</code></pre>",
            "<pre><code class='language-python'>a  b\n</code></pre>",
            Changed,
        ),
        (
            "language declaration parity",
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
            "code terminal newline",
            "<pre><code>x\n</code></pre>",
            "<pre><code>x</code></pre>",
            Changed,
        ),
        (
            "decoded code descendants",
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
            "absent authored ID",
            "<h3>Read</h3>",
            "<h3 id='one'>Read</h3>",
            Changed,
        ),
        (
            "authored heading ID",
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
            "anchor name/id parity",
            "<a name='one'></a>",
            "<a id='one'></a>",
            Same,
        ),
        (
            "explicit ordered start",
            "<ol start='2'><li>a</li></ol>",
            "<ol start='3'><li>a</li></ol>",
            Changed,
        ),
        (
            "numbered div start",
            "<div>2. a</div><div>3. b</div>",
            "<div>1. a</div><div>2. b</div>",
            Changed,
        ),
        (
            "numbered div parity",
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
            "table cells",
            "<table><tr><td>a</td><td>b</td></tr></table>",
            "<table><tr><td>ab</td><td></td></tr></table>",
            Changed,
        ),
        (
            "table colspan",
            "<table><tr><td colspan='2'>a</td></tr></table>",
            "<table><tr><td>a</td></tr></table>",
            Changed,
        ),
        (
            "table rowspan",
            "<table><tr><th rowspan='2'>a</th></tr></table>",
            "<table><tr><th>a</th></tr></table>",
            Changed,
        ),
        (
            "table wrapper parity",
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
            "playlist target",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A'></iframe>",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=B'></iframe>",
            Changed,
        ),
        (
            "playlist label",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='One'></iframe>",
            "<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='Two'></iframe>",
            Changed,
        ),
        (
            "authored link label",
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
            "external fragment",
            "<a href='https://external.example/a#one'>Read</a>",
            "<a href='https://external.example/a#two'>Read</a>",
            Changed,
        ),
        (
            "fragment absent vs empty",
            "<a href='https://external.example/a'>Read</a>",
            "<a href='https://external.example/a#'>Read</a>",
            Changed,
        ),
        (
            "escaped punctuation",
            "<p>[a] *b* _c_ \\ d &amp; e</p>",
            "<p>[a] *b* _c_ \\ d &amp; f</p>",
            Changed,
        ),
        (
            "entity Unicode parity",
            "<p>č &#269; &amp; 😺</p>",
            "<p>č č &amp; 😺</p>",
            Same,
        ),
        ("Unicode intact", "<p>č 😺</p>", "<p>c 😺</p>", Changed),
        (
            "quote",
            "<blockquote>Read</blockquote>",
            "<p>Read</p>",
            Changed,
        ),
        ("deleted", "<del>Read</del>", "Read", Changed),
        ("line break", "<p>a<br>b</p>", "<p>ab</p>", Changed),
        ("rule", "<p>a</p><hr><p>b</p>", "<p>a</p><p>b</p>", Changed),
        ("known empty", "", "", Same),
        (
            "conflicting language",
            "<pre lang='rust'><code class='language-python'>x</code></pre>",
            "<pre><code>x</code></pre>",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "meaningful unsupported attr",
            "<ol reversed><li>a</li></ol>",
            "<ol><li>a</li></ol>",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "invalid spans",
            "<table><tr><td rowspan='0'>a</td></tr></table>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "unsupported media",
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
            "malformed duplicate attr",
            "<h3 id='one' id='two'>Read</h3>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "nested code meaningful attr",
            "<pre><code><span id='one'>x</span></code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "code secret DOM refused",
            "<pre><code><script>SECRET_SENTINEL</script>x</code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
        (
            "unsafe language control",
            "<pre><code lang='rust&#10;python'>x</code></pre>",
            "",
            Unknown {
                reason: UnsupportedSyntax,
            },
        ),
    ];
    for &(name, a, b, expected) in pairs {
        check(name, compare(&observation(a), &observation(b)), expected);
    }
    let mut malformed = known(observation("<p>Read</p>"));
    malformed.blocks.values_mut().next().unwrap().payload.pop();
    check(
        "unbalanced old tokens",
        compare_known(&malformed, &known(observation("<p>Read</p>"))),
        Unknown {
            reason: CorruptHistory,
        },
    );
    let mut duplicate = link_course.clone();
    let duplicate_activity = duplicate.sections[0].activities[0].clone();
    duplicate.sections[0].activities.push(duplicate_activity);
    check(
        "duplicate fresh stable key",
        compare(
            &observe_note(NoteInput::Root(&duplicate), true),
            &observe_note(NoteInput::Root(&link_course), true),
        ),
        Unknown {
            reason: CorruptHistory,
        },
    );
    let mut alternate = selected.clone();
    alternate.kind = ActivityKind::Assignment;
    alternate.detail_html = Some("<p>Read</p>".into());
    check(
        "kind not blanket content difference",
        compare(
            &observe_note(NoteInput::Activity(&alternate), true),
            &observation("<p>Read</p>"),
        ),
        Same,
    );
    let long = format!("<pre><code>{}</code></pre>", "`a  b\n".repeat(10000));
    check(
        "long exact code",
        compare(&observation(&long), &observation(&long)),
        Same,
    );
    let altered = long.replacen("a  b", "a b", 1);
    check(
        "long code first change",
        compare(&observation(&long), &observation(&altered)),
        Changed,
    );

    // Legacy losses are actual full render_activity bytes, not hand-invented loss markers.
    for (name, a, b) in [
        (
            "legacy code language",
            "<pre><code class='language-rust'>a  b\n</code></pre>",
            "<pre><code class='language-python'>a  b\n</code></pre>",
        ),
        (
            "legacy authored anchor",
            "<h3 id='authored-one'>Study</h3><p>Text</p>",
            "<h3 id='authored-two'>Study</h3><p>Text</p>",
        ),
    ] {
        let mut source = selected.clone();
        source.detail_html = Some(a.into());
        let bytes = render_activity(&source, "index.md", &LinkMap::new()).unwrap();
        source.detail_html = Some(b.into());
        assert_eq!(
            bytes,
            render_activity(&source, "index.md", &LinkMap::new()).unwrap()
        );
        let old = project_legacy(
            bytes.as_bytes(),
            SemanticKind::Activity,
            &source.source.id,
            None,
        );
        // Heading syntax is retained but IDs are not; an unsupported retained
        // heading cannot prove equality, and must not obscure the loss reason.
        let comparison = match old {
            Ok(old) => compare_legacy(
                &old,
                &known(observe_note(NoteInput::Activity(&source), true)),
            ),
            Err(reason) => Unknown { reason },
        };
        check(
            name,
            comparison,
            Unknown {
                reason: LostAttributes,
            },
        );
    }
    let mut code = selected.clone();
    code.detail_html = Some("<pre><code>a  b\n</code></pre>".into());
    let bytes = render_activity(&code, "index.md", &LinkMap::new()).unwrap();
    let old_code = project_legacy(
        bytes.as_bytes(),
        SemanticKind::Activity,
        &code.source.id,
        None,
    )
    .unwrap();
    code.detail_html = Some("<pre><code>a b\n</code></pre>".into());
    check(
        "retained code body whitespace",
        compare_legacy(
            &old_code,
            &known(observe_note(NoteInput::Activity(&code), true)),
        ),
        Changed,
    );

    // Independently retained old revision. Current/manual kinds are never supplied
    // as HistoricalProof; rejected binding attempts cannot construct that type.
    let proof = qualify_history(
        old.as_bytes(),
        &observed,
        "study-source-v1",
        "artifact-A",
        "version:1",
        "artifact-A",
        "version:1",
    )
    .unwrap();
    let bridge = project_legacy(
        old.as_bytes(),
        SemanticKind::Activity,
        &activity.source.id,
        Some(&proof),
    )
    .unwrap();
    check(
        "complete old bridge same",
        compare_legacy(&bridge, &observed),
        Same,
    );
    let mut changed = activity.clone();
    changed.detail_html = changed
        .detail_html
        .map(|s| s.replace("nezasahujte", "neměňte"));
    check(
        "complete old bridge changed",
        compare_legacy(
            &bridge,
            &known(observe_note(NoteInput::Activity(&changed), true)),
        ),
        Changed,
    );
    for (name, artifact, revision, format, expected) in [
        (
            "swapped old version",
            "artifact-A",
            "version:2",
            "study-source-v1",
            ForeignEvidence,
        ),
        (
            "foreign artifact",
            "artifact-B",
            "version:1",
            "study-source-v1",
            ForeignEvidence,
        ),
        (
            "candidate not successful proof",
            "artifact-A",
            "candidate:candidate-1",
            "study-source-v1",
            ForeignEvidence,
        ),
        (
            "future historical format",
            "artifact-A",
            "version:1",
            "future-v9",
            UnsupportedFormat,
        ),
    ] {
        let reason = qualify_history(
            old.as_bytes(),
            &observed,
            format,
            artifact,
            revision,
            "artifact-A",
            "version:1",
        )
        .err()
        .unwrap();
        check(name, Unknown { reason }, Unknown { reason: expected });
    }
    for kind in [ActivityKind::Label, ActivityKind::LinkOnly] {
        let mut incoming = link_course.clone();
        incoming.sections[0].activities[0].kind = kind;
        incoming.sections[0].activities[0].inline_html =
            "<h3><a href='https://external.example/A#one'>Renamed</a></h3>".into();
        check(
            "incoming/manual kind cannot make history",
            compare_legacy(
                &projection,
                &known(observe_note(NoteInput::Root(&incoming), true)),
            ),
            Unknown {
                reason: AmbiguousAuthorship,
            },
        );
    }
    let mut foreign = observed.clone();
    foreign.owner_source_id = "moodle:https://other.example:course:302503:cm:712826".into();
    check(
        "foreign observation",
        compare_known(&observed, &foreign),
        Unknown {
            reason: ForeignEvidence,
        },
    );
    let swapped = project_legacy(
        new.as_bytes(),
        SemanticKind::Activity,
        &activity.source.id,
        Some(&proof),
    )
    .err()
    .unwrap();
    check(
        "different old rendered bytes",
        Unknown { reason: swapped },
        Unknown {
            reason: ForeignEvidence,
        },
    );

    // Root stable keys ignore ordering/association/title, not ordered payload.
    let mut root = link_course.clone();
    let mut second = root.sections[0].clone();
    second.source.id = format!("{}:section:999", root.source.id);
    second.source.url = "https://moodle.vut.cz/course/section.php?id=999".into();
    second.activities.clear();
    root.sections.push(second);
    let before = known(observe_note(NoteInput::Root(&root), true));
    root.title = "Renamed course".into();
    root.sections[0].title = "Renamed section".into();
    root.sections.reverse();
    let moved = root.sections[1].activities.pop().unwrap();
    root.sections[0].activities.push(moved);
    check(
        "root organisation rename reorder move",
        compare_known(&before, &known(observe_note(NoteInput::Root(&root), true))),
        Same,
    );

    // Each URL qualifies against its own owner/type/origin. Same local paths
    // cannot authorize removal of unknown queries or meaningful fragments.
    let url = |href: &str| observation(&format!("<a href='{href}'>Read</a>"));
    let base = "https://moodle.vut.cz/mod/page/view.php?id=712826";
    check(
        "owner-bound forceview",
        compare(&url(base), &url(&format!("{base}&forceview=1"))),
        Same,
    );
    for (name, other) in [
        (
            "wrong cm",
            "https://moodle.vut.cz/mod/page/view.php?id=999&forceview=1",
        ),
        (
            "wrong origin",
            "https://other.example/mod/page/view.php?id=712826&forceview=1",
        ),
        (
            "wrong type",
            "https://moodle.vut.cz/mod/folder/view.php?id=712826&forceview=1",
        ),
        (
            "unknown query",
            "https://moodle.vut.cz/mod/page/view.php?id=712826&x=1",
        ),
        (
            "duplicate ID",
            "https://moodle.vut.cz/mod/page/view.php?id=712826&id=712826&forceview=1",
        ),
        (
            "meaningful Moodle fragment",
            "https://moodle.vut.cz/mod/page/view.php?id=712826#authored",
        ),
        (
            "unbound file transport",
            "https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1",
        ),
    ] {
        check(name, compare(&url(base), &url(other)), Changed);
    }
    check(
        "unbound file query remains meaningful",
        compare(
            &url("https://moodle.vut.cz/pluginfile.php/a.pdf"),
            &url("https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1"),
        ),
        Changed,
    );
    let ownerless = target(
        base,
        &format!("{base}&forceview=1"),
        "moodle:https://moodle.vut.cz:course:302503:cm:999",
        &ActivityKind::Page,
    )
    .unwrap();
    assert!(
        matches!(ownerless, LinkTarget::Web { .. }),
        "incoming aliases cannot qualify old owner"
    );
    let mut forged = known(url(base));
    for t in &mut forged.blocks.values_mut().next().unwrap().payload {
        if let StudyToken::LinkStart(LinkTarget::Moodle { owner_id, .. }) = t {
            *owner_id = "moodle:https://moodle.vut.cz:course:302503:cm:999".into();
        }
    }
    check(
        "historical target requalifies own owner",
        compare_known(&forged, &known(url(base))),
        Unknown {
            reason: ForeignEvidence,
        },
    );

    let safe = "<p>Study</p>";
    let private = "<p>Study</p><nav>ACCOUNT_SENTINEL</nav><form><input value='PASSWORD_SENTINEL'>FORM_SENTINEL</form><script>SCRIPT_SENTINEL</script><style>STYLE_SENTINEL</style><span class='sr-only'>HIDDEN_SENTINEL</span><a href='https://example.com/?token=SECRET_SENTINEL'>SECRET_LABEL</a>";
    let sanitized = observation(private);
    check(
        "educational privacy allowlist",
        compare(&observation(safe), &sanitized),
        Same,
    );
    let debug = format!("{sanitized:?}");
    for secret in [
        "ACCOUNT_SENTINEL",
        "PASSWORD_SENTINEL",
        "FORM_SENTINEL",
        "SCRIPT_SENTINEL",
        "STYLE_SENTINEL",
        "HIDDEN_SENTINEL",
        "SECRET_SENTINEL",
        "SECRET_LABEL",
    ] {
        assert!(!debug.contains(secret));
    }
    check(
        "authority false even empty",
        compare(
            &observe_note(NoteInput::Activity(&selected), false),
            &observation(""),
        ),
        Unknown {
            reason: IncompleteContent,
        },
    );
    let mut missing = selected.clone();
    missing.detail_html = None;
    check(
        "omitted detail is incomplete",
        compare(
            &observe_note(NoteInput::Activity(&missing), true),
            &observation(""),
        ),
        Unknown {
            reason: IncompleteContent,
        },
    );

    // Resource and malformed historical boundaries. All overflow is all-or-Unknown.
    for (name, bytes, kind, owner, expected) in [
        (
            "empty history",
            Vec::new(),
            SemanticKind::Activity,
            activity.source.id.clone(),
            MissingHistory,
        ),
        (
            "NUL history",
            vec![0],
            SemanticKind::Activity,
            activity.source.id.clone(),
            CorruptHistory,
        ),
        (
            "invalid UTF8 history",
            vec![255],
            SemanticKind::Activity,
            activity.source.id.clone(),
            CorruptHistory,
        ),
        (
            "malformed scaffold",
            b"# title\n".to_vec(),
            SemanticKind::Activity,
            activity.source.id.clone(),
            UnsupportedSyntax,
        ),
        (
            "foreign old owner",
            old.as_bytes().to_vec(),
            SemanticKind::Activity,
            "moodle:https://moodle.vut.cz:course:999:cm:999".into(),
            ForeignEvidence,
        ),
        (
            "duplicate historical key",
            format!(
                "{link_old}\n{}",
                link_old
                    .split("<a id=\"cm-")
                    .nth(1)
                    .map(|s| format!("<a id=\"cm-{s}"))
                    .unwrap()
            )
            .into_bytes(),
            SemanticKind::Root,
            course.source.id.clone(),
            CorruptHistory,
        ),
        (
            "legacy byte overflow",
            vec![b' '; INPUT + 1],
            SemanticKind::Root,
            course.source.id.clone(),
            ResourceLimit,
        ),
    ] {
        let reason = project_legacy(&bytes, kind, &owner, None).err().unwrap();
        check(name, Unknown { reason }, Unknown { reason: expected });
    }
    for n in [STRING - 1, STRING, STRING + 1] {
        let html = format!("<pre><code>{}</code></pre>", "x".repeat(n));
        check(
            "code string +/-1",
            compare(&observation(&html), &observation(&html)),
            if n > STRING {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let html = format!("<p>{}</p>", "x".repeat(n));
        check(
            "ordinary text string +/-1",
            compare(&observation(&html), &observation(&html)),
            if n > STRING {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    for (name, max, make) in [
        ("anchor", ID, 0),
        ("language", LANGUAGE, 1),
        ("URL", URL, 2),
    ] {
        for n in [max - 1, max, max + 1] {
            let html = match make {
                0 => format!("<h3 id='{}'>Read</h3>", "a".repeat(n)),
                1 => format!("<pre><code lang='{}'>x</code></pre>", "a".repeat(n)),
                _ => format!(
                    "<img src='https://external.example/{}'>",
                    "a".repeat(n - 25)
                ),
            };
            check(
                name,
                compare(&observation(&html), &observation(&html)),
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
    for n in [DEPTH - 1, DEPTH, DEPTH + 1] {
        let html = format!("{}x{}", "<div>".repeat(n), "</div>".repeat(n));
        check(
            "depth +/-1",
            compare(&observation(&html), &observation(&html)),
            if n > DEPTH {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    for n in [INPUT - 1, INPUT, INPUT + 1] {
        // Padding is removed chrome, but input still receives the pre-parse bound.
        let html = format!("<script>{}</script>", " ".repeat(n - 17));
        assert_eq!(html.len(), n);
        check(
            "selected byte +/-1",
            compare(&observation(&html), &observation(&html)),
            if n > INPUT {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let mut c = link_course.clone();
        c.sections[0].summary_html = "<script></script>".into();
        c.sections[0].activities[0].inline_html =
            format!("<script>{}</script>", " ".repeat(n - 34));
        let o = observe_note(NoteInput::Root(&c), true);
        check(
            "aggregate educational bytes +/-1",
            compare(&o, &o),
            if n > INPUT {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let mut legacy = old.clone();
        legacy.push_str(&" ".repeat(n - legacy.len()));
        let evidence = project_legacy(
            legacy.as_bytes(),
            SemanticKind::Activity,
            &activity.source.id,
            None,
        );
        let result = match evidence {
            Ok(e) => compare_legacy(&e, &observed),
            Err(reason) => Unknown { reason },
        };
        check(
            "legacy byte +/-1",
            result,
            Unknown {
                reason: if n > INPUT {
                    ResourceLimit
                } else {
                    LostAttributes
                },
            },
        );
    }
    for n in [SIDECAR - 1, SIDECAR, SIDECAR + 1] {
        for (encoded, decoded) in [(n, 0), (0, n)] {
            let result = match sidecar_budget(encoded, decoded) {
                Ok(()) => Same,
                Err(reason) => Unknown { reason },
            };
            check(
                "sidecar encoded/decoded budget +/-1",
                result,
                if n > SIDECAR {
                    Unknown {
                        reason: ResourceLimit,
                    }
                } else {
                    Same
                },
            );
        }
    }
    for n in [TOKENS - 1, TOKENS, TOKENS + 1] {
        let markdown = format!(
            "<a id=\"cm-712826\"></a>\n\n# Note\n\n{}",
            "x\n\n".repeat(n)
        );
        let budget = project_legacy(
            markdown.as_bytes(),
            SemanticKind::Activity,
            &selected.source.id,
            None,
        );
        check(
            "legacy retained token budget +/-1",
            match budget {
                Ok(_) => Same,
                Err(reason) => Unknown { reason },
            },
            if n > TOKENS {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let mut o = known(observation(""));
        o.organisation.clear();
        o.blocks.values_mut().next().unwrap().payload = vec![StudyToken::Text("x".into()); n];
        check(
            "token budget +/-1",
            compare_known(&o, &o),
            if n > TOKENS {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        o.organisation.push(OrganisationBlock {
            source_id: o.owner_source_id.clone(),
            title: "Organisation consumes tokens".into(),
            section_id: None,
            position: 0,
        });
        check(
            "organisation included in token budget",
            compare_known(&o, &o),
            if n + 1 > TOKENS {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    for (name, old, new, observed, expected) in [
        (
            "binary exact",
            Some(b"PDF".as_slice()),
            b"PDF".as_slice(),
            true,
            Same,
        ),
        (
            "binary change",
            Some(b"PDF".as_slice()),
            b"NEW".as_slice(),
            true,
            Changed,
        ),
        (
            "binary missing history",
            None,
            b"PDF".as_slice(),
            true,
            Unknown {
                reason: MissingHistory,
            },
        ),
        (
            "retained binary not observation",
            Some(b"PDF".as_slice()),
            b"PDF".as_slice(),
            false,
            Unknown {
                reason: IncompleteContent,
            },
        ),
    ] {
        check(name, compare_binary(old, new, observed), expected);
    }
    // Exercise reserved contract variants without pretending they produce note observations.
    assert_eq!(
        format!("{:?}/{:?}", SemanticKind::Binary, SourceKind::Course),
        "Binary/Course"
    );
    for n in [BLOCKS - 1, BLOCKS, BLOCKS + 1] {
        let mut md = String::from("# Root\n\n<a id=\"section-1\"></a>\n\n## Section\n\n");
        for i in 0..n {
            md.push_str(&format!(
                "<a id=\"cm-{i}\"></a>\n\n### [Read](https://external.example/A)\n\n"
            ));
        }
        let budget = project_legacy(md.as_bytes(), SemanticKind::Root, &course.source.id, None);
        check(
            "legacy retained block budget +/-1",
            match budget {
                Ok(_) => Same,
                Err(reason) => Unknown { reason },
            },
            if n > BLOCKS {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
        let mut c = link_course.clone();
        c.sections.clear();
        for i in 0..n {
            let mut s = link_course.sections[0].clone();
            s.activities.clear();
            s.source.id = format!("{}:section:{i}", c.source.id);
            s.summary_html.clear();
            c.sections.push(s);
        }
        let o = observe_note(NoteInput::Root(&c), true);
        check(
            "block budget +/-1",
            compare(&o, &o),
            if n > BLOCKS {
                Unknown {
                    reason: ResourceLimit,
                }
            } else {
                Same
            },
        );
    }
    drop(check);
    println!(
        "semantic matrix: {} cases: {} Same, {} Changed, {} Unknown",
        counts.iter().sum::<usize>(),
        counts[0],
        counts[1],
        counts[2]
    );
    assert!(counts.iter().all(|&n| n > 0));
    assert!(
        failures.is_empty(),
        "COMPATIBILITY GATE FAILED:\n{}",
        failures.join("\n")
    );
}
#[test]
fn render_should_encode_destinations_from_each_note() {
    let target = "Přednášky/Prezentace k přednáškám/a (1)#%.pdf";
    assert_eq!(
        relative_link("IAL.md", target, None).unwrap(),
        "P%C5%99edn%C3%A1%C5%A1ky/Prezentace%20k%20p%C5%99edn%C3%A1%C5%A1k%C3%A1m/a%20%281%29%23%25.pdf"
    );
    assert_eq!(
        relative_link("Přednášky/Prezentace k přednáškám/index.md", target, None).unwrap(),
        "a%20%281%29%23%25.pdf"
    );
    assert_eq!(
        relative_link("Přednášky/index.md", "IAL-2.md", Some("cm-712826")).unwrap(),
        "../IAL-2.md#cm-712826"
    );
    assert!(relative_link("IAL.md", "../escape.pdf", None).is_err());
}
#[test]
fn render_should_keep_content_and_remove_chrome() {
    let dir = collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let md = render_course(&c, "IAL.md", &LinkMap::new()).unwrap();
    assert!(
        md.lines().any(|l| l
            .strip_prefix("1.")
            .is_some_and(|s| s.trim_start().starts_with("Organizační informace"))),
        "{md}"
    );
    assert!(md.contains("12. Grafové algoritmy"));
    assert!(md.contains("*Půlsemestrální zkouška.*"));
    assert!(md.contains("STUDIS"));
    assert!(md.contains("https://www.youtube.com/playlist?list=PLZ_Q5Euh9Kd8"));
    assert!(!md.contains("Vybrat aktivitu"));
    assert!(!md.contains("iframe"));
    let detail = render_activity(
        &c.sections[1].activities[0],
        "Přednášky/index.md",
        &LinkMap::new(),
    )
    .unwrap();
    assert!(detail.contains("Asymptotická"));
    assert!(detail.contains("03_2026_Zasobnik_fronta.pdf"));
    assert!(!detail.contains("Stáhnout složku"));
}
#[test]
fn render_should_localize_verified_maps_and_drop_unsafe_links() {
    let mut map = LinkMap::new();
    map.insert(
        "https://moodle.vut.cz/pluginfile.php/a.pdf".into(),
        "Přednášky/a.pdf".into(),
    );
    let html = "<p>Čtěte <em>pozorně</em>: <a href='https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1'>pdf</a><script>bad</script><span class='sr-only'>hidden</span><a href='javascript:evil()'>plain</a><a href='https://example.com/?token=secret'>secret link</a></p>";
    let md = fragment(html, "https://moodle.vut.cz/", "IAL.md", &map).unwrap();
    assert!(md.contains("[pdf](P%C5%99edn%C3%A1%C5%A1ky/a.pdf)"), "{md}");
    assert!(md.contains("*pozorně*"));
    for bad in ["javascript", "secret", "hidden", "bad"] {
        assert!(!md.contains(bad), "{md}");
    }
}
#[test]
fn match_should_use_activity_context_and_preserve_unreferenced_files() {
    let dir = collection();
    dir.write(
        "Přednášky/Samostudium/Opora-IAL-2014-verze-14-N.pdf",
        b"mine",
    );
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.is_empty(), "{d:?}");
    assert_eq!(map.len(), 6);
    assert!(map.values().all(|p| !p.contains("Opora")));
    dir.write(
        "Přednášky/Prezentace k přednáškám/duplicate/01_2026_Uvod_a_slozitost.pdf",
        b"different",
    );
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.iter().any(|d| d.code == "ambiguous-local-file"));
    assert!(map.keys().all(|u| !u.contains("01_")));
}
#[test]
fn render_should_keep_cycle_edges_online_and_localize_acyclic_edges() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let root = c.source.url.clone();
    c.sections[1].activities[0]
        .detail_html
        .as_mut()
        .unwrap()
        .push_str(&format!("<a href='{root}'>course</a>"));
    let (blocked, d) = cycle_source_links(&c).unwrap();
    assert!(!d.is_empty());
    let target = c.sections[1].activities[0].source.url.clone();
    assert!(blocked[&root].contains(&target));
    assert!(blocked[&target].contains(&root));
    let mut map = LinkMap::new();
    map.insert(target.clone(), "activity.md".into());
    map.insert(
        c.sections[2].activities[1].source.url.clone(),
        "assignment.md".into(),
    );
    for key in &blocked[&root] {
        map.remove(key);
    }
    let md = render_course(&c, "IAL.md", &map).unwrap();
    assert!(md.contains(&target));
    assert!(md.contains("assignment.md"));
}
#[test]
fn render_should_keep_nested_numbered_headings_out_of_topic_lists() {
    let md = fragment(
        "<div><div><h3>1. domácí úloha</h3></div></div>",
        "https://moodle.vut.cz/",
        "IAL.md",
        &LinkMap::new(),
    )
    .unwrap();
    assert!(md.starts_with("### "), "{md}");
    assert!(!md.contains("1. 1."));
}
#[test]
fn match_should_disambiguate_folder_listing_subpaths() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/download/c201/Makefile",
        b"first",
    );
    dir.write(
        "Domácí úlohy/Zadání_1_domácí_úlohy/download/c203/Makefile",
        b"second",
    );
    let a = &mut c.sections[2].activities[1];
    a.files.push(fit_progress_tracker::import::FileReference {
        source: fit_progress_tracker::import::Source {
            id: format!("{}:file:make", a.source.id),
            url: "https://moodle.vut.cz/pluginfile.php/1372010/mod_folder/content/0/c201/Makefile"
                .into(),
        },
        owner_id: a.source.id.clone(),
        label: "Makefile".into(),
    });
    let (map, d) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(d.is_empty(), "{d:?}");
    assert!(map.values().any(|p| p.ends_with("download/c201/Makefile")));
}
#[test]
fn match_should_keep_external_same_basename_link_online() {
    let dir = collection();
    let mut c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let a = &mut c.sections[1].activities[0];
    a.files.push(fit_progress_tracker::import::FileReference {
        source: fit_progress_tracker::import::Source {
            id: format!("{}:file:external", a.source.id),
            url: "https://external.example/01_2026_Uvod_a_slozitost.pdf".into(),
        },
        owner_id: a.source.id.clone(),
        label: "external".into(),
    });
    let (map, _) = resolve_local_files(
        &c,
        &dir.0,
        &fit_progress_tracker::storage::manifest::new_subject("IAL", "Algoritmy"),
    )
    .unwrap();
    assert!(!map.contains_key("https://external.example/01_2026_Uvod_a_slozitost.pdf"));
}
#[test]
fn render_should_only_localize_fragments_to_emitted_activity_anchor() {
    let dir = collection();
    let c = read_saved_course(&dir.0.join("course.html"), None).unwrap();
    let a = &c.sections[1].activities[0];
    let mut map = LinkMap::new();
    map.insert(a.source.url.clone(), "activity.md".into());
    let html = format!(
        "<a href='{}#module-712821'>known</a><a href='{}#module-999'>unknown</a>",
        a.source.url, a.source.url
    );
    let md = fragment(&html, &c.source.url, "IAL.md", &map).unwrap();
    assert!(md.contains("activity.md#cm-712821"));
    assert!(md.contains("#module-999"));
    let detail = render_activity(a, "activity.md", &map).unwrap();
    assert!(detail.contains("id=\"cm-712821\""));
}
