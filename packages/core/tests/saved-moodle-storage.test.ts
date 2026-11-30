// Port of tests/moodle_storage.rs (10 tests, same names). The Rust library calls become the TS library
// calls; `Err(String)` is a thrown Error and `Result<_, UnknownReason>` is a thrown RefreshFailure
// (checked through `tryReason`). `toml_edit` item `.to_string()` comparisons use `dump`, a rendering of
// the table text that changes exactly when the item changes.

import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import { FixtureDir, fixture, readText, snapshot } from "../../harness/src/index";
import { publishCourse } from "../src/import/saved";
import { renderActivity, renderCourse } from "../src/import/markdown";
import type { Activity, Course, Section, Source } from "../src/import/model";
import { readCourseHtml } from "../src/import/moodle";
import {
	type ContentComparison,
	compareKnown,
	compareLegacy,
	decodeObservation,
	encodeObservation,
	FORMAT,
	INPUT_LIMIT,
	type LinkTarget,
	observationEq,
	observeNote,
	type Projection,
	projectLegacy,
	SIDECAR_LIMIT,
	type StudyObservation,
	type StudyToken,
	target,
	tryReason,
	type UnknownReason,
	validate,
} from "../src/import/refresh";
import { utf8 } from "../src/shared/text";
import { sortedKeys } from "../src/shared/text";
import { statuses } from "../src/storage/discovery";
import { rateTarget, toggleTarget } from "../src/storage/edit";
import {
	type ArtifactInput,
	artifact,
	assessArtifact,
	COMPLETE,
	loadObservation,
	publishArtifact,
	publishAssessedArtifact,
	recordFailure,
	selectArtifactPath,
	upsertSection,
	upsertWork,
	validateMetadata,
} from "../src/storage/import";
import { entries, load, newSubject, publishNew, replaceChecked } from "../src/storage/manifest";
import { type Table, TomlDocument } from "../src/toml/document";

const SAME: ContentComparison = { verdict: "Same" };
const CHANGED: ContentComparison = { verdict: "Changed" };
const unknown = (reason: UnknownReason): ContentComparison => ({ verdict: "Unknown", reason });
const none = (): Map<string, string> => new Map();

/** Rust `slice[index]` / `.unwrap()` on a position that must exist. */
function at<T>(items: readonly T[], index = 0): T {
	const found = items[index];
	if (found === undefined) throw new Error(`missing element ${index}`);
	return found;
}
function must<T>(value: T | undefined | null): T {
	if (value === undefined || value === null) throw new Error("unwrap on None");
	return value;
}
/** `item["key"].as_array_of_tables().unwrap()`. */
function aot(table: Table, key: string): Table[] {
	return must(table.aot(key));
}
function dumpTable(t: Table): string {
	const children = [...t.children.values()].map((c) => (Array.isArray(c) ? c.map(dumpTable).join("") : dumpTable(c))).join("");
	return t.header + t.lines.map((l) => l.raw).join("") + children;
}
/** Stand-in for `Item::to_string()` of an array of tables / table: equal exactly when the text is equal. */
function dump(item: Table | readonly Table[]): string {
	return Array.isArray(item) ? (item as readonly Table[]).map(dumpTable).join("") : dumpTable(item as Table);
}
/** Rust `str::replace` replaces every occurrence. */
const rep = (s: string, from: string, to: string): string => s.split(from).join(to);
const lastSegment = (id: string): string => id.slice(id.lastIndexOf(":") + 1);
const errOf = (f: () => unknown): UnknownReason | null => {
	const r = tryReason(f);
	return "err" in r ? r.err : null;
};
const bytesText = (b: Uint8Array): string => Buffer.from(b).toString("utf8");
const known = (p: Projection): StudyObservation => {
	if (!("known" in p)) throw new Error(`expected complete: ${JSON.stringify(p)}`);
	return p.known;
};
const compare = (a: Projection, b: Projection): ContentComparison => {
	if ("known" in a && "known" in b) return compareKnown(a.known, b.known);
	return unknown("unknown" in a ? a.unknown : (b as { unknown: UnknownReason }).unknown);
};
/** `observation.blocks.values_mut().next()`: the first block in key (byte) order. */
const firstBlock = (o: StudyObservation) => must(o.blocks.get(at(sortedKeys(o.blocks))));

function source(): Source {
	return { id: "moodle:https://moodle.vut.cz:course:302503:cm:712826", url: "https://moodle.vut.cz/mod/folder/view.php?id=712826" };
}
function input(): ArtifactInput {
	return {
		id: "artifact-1",
		owner_source_id: "moodle:https://moodle.vut.cz:course:302503",
		work_item_id: null,
		source_url: "https://moodle.vut.cz/course/view.php?id=302503",
		source_urls: [],
		preferred_path: "IAL.md",
		upstream: utf8("# Algoritmy\n"),
		rendered: utf8("# Algoritmy\n"),
		reuse_local: null,
	};
}
function doc(): TomlDocument {
	const d = newSubject("IAL", "Algoritmy");
	const moodle = d.setTable(d.root, "moodle");
	d.setValue(moodle, "source_id", "moodle:https://moodle.vut.cz:course:302503");
	return d;
}

function phase04Course(body: string): Course {
	const c = readCourseHtml(fixture("moodle/ial-course.html"), "https://moodle.vut.cz/course/view.php?id=302503", null);
	c.sections.length = 1;
	const section = at(c.sections);
	section.summary_html = "";
	section.activities.length = 1;
	const a = at(section.activities);
	a.kind = "label";
	a.inline_html = body;
	a.detail_html = null;
	a.files = [];
	c.direct_files.clear();
	return c;
}
async function phase04Publish(c: Course, dir: FixtureDir): Promise<TomlDocument> {
	await publishCourse(c, dir.path, { kind: "live", results: [] });
	return load(dir.join("IAL.toml")).doc;
}
function rootId(d: TomlDocument): string {
	return must(must(d.root.table("moodle")).str("root_artifact_id"));
}
function phase04Root(d: TomlDocument): Table {
	return must(artifact(d, rootId(d)));
}
function row(d: TomlDocument, id: string): Table {
	return must(aot(d.root, "artifacts").find((t) => t.str("id") === id));
}
function firstVersion(d: TomlDocument, id: string): Table {
	return at(aot(row(d, id), "versions"));
}

describe("moodle_storage", () => {
	it("should_ignore_supported_moodle_presentation_attributes_in_note_comparison", () => {
		const c = phase04Course("");
		const activity: Activity = structuredClone(at(at(c.sections).activities));
		activity.kind = "page";
		const observe = (html: string): Projection => {
			const a = structuredClone(activity);
			a.detail_html = html;
			return observeNote({ activity: a }, true);
		};
		const plain =
			"<p><a href='https://example.org/manual'>Manual</a></p><pre><code>run</code></pre><table><tr><th>Header</th></tr></table>";
		const decorated =
			"<p dir='ltr'><a href='https://example.org/manual' target='_blank' rel='nofollow'>Manual</a></p><pre dir='ltr'><code>run</code></pre><table border='1'><tr><th align='center'>Header</th></tr></table>";
		const p = observe(plain);
		const q = observe(decorated);
		if (!("known" in p) || !("known" in q)) throw new Error("supported formatting must have a complete observation");
		expect(compareKnown(p.known, q.known)).toEqual(SAME);
		expect(observe("<p><a href='https://example.org/manual' onclick='run()'>Manual</a></p>")).toEqual({ unknown: "UnsupportedSyntax" });
		expect(observe("<p dir='rtl'>Manual</p>")).toEqual({ unknown: "UnsupportedSyntax" });
	});

	it("should_preserve_definition_lists_and_teletype_in_semantic_baselines", () => {
		const c = phase04Course("");
		const activity: Activity = structuredClone(at(at(c.sections).activities));
		activity.kind = "page";
		const observe = (html: string): StudyObservation => {
			const a = structuredClone(activity);
			a.detail_html = html;
			const p = observeNote({ activity: a }, true);
			if (!("known" in p)) throw new Error(`expected complete note observation: ${JSON.stringify(p)}`);
			return p.known;
		};
		const html = "<dl><dt>Command?</dt><dd>Use <tt>cargo test</tt>.</dd></dl>";
		const observation = observe(html);
		const bytes = encodeObservation(observation, "artifact-A", "version:1");
		const restored = decodeObservation(bytes, "artifact-A", observation.owner_source_id, observation.kind, "version:1");
		expect(observationEq(restored, observation)).toBe(true);
		expect(compareKnown(observation, observe(rep(html, "tt>", "code>")))).toEqual(SAME);
		for (const changed of [
			rep(html, "Command?", "Which command?"),
			rep(html, "cargo test", "cargo build"),
			rep(html, "<dt>Command?</dt>", "<dd>Command?</dd>"),
		]) {
			expect(compareKnown(observation, observe(changed))).toEqual(CHANGED);
		}
	});

	it(
		"should_phase04_source_observation_parity",
		async () => {
			const c = phase04Course("");
			const selected: Activity = structuredClone(at(at(c.sections).activities));
			selected.kind = "page";
			selected.source.url = `https://moodle.vut.cz/mod/page/view.php?id=${lastSegment(selected.source.id)}`;
			const observe = (html: string): Projection => {
				const a = structuredClone(selected);
				a.detail_html = html;
				return observeNote({ activity: a }, true);
			};
			const check = (name: string, actual: ContentComparison, expected: ContentComparison) => {
				expect(actual, name).toEqual(expected);
			};
			const U = unknown("UnsupportedSyntax");
			// Literal expected outcomes, independent of both production and the feasibility helper.
			const matrix: [string, string, string, ContentComparison][] = [
				["decorative", "<p>Read <em>carefully</em> now</p>", "<p class='x' style='color:red'>Read <strong>carefully</strong> now</p>", SAME],
				["whitespace", "<p> Read  carefully\n now </p>", "<p>Read carefully now</p>", SAME],
				["boundaries", "<p>a <em>b</em> c</p>", "<p>a b c</p>", SAME],
				["no invented space", "<p>a<em>b</em>c</p>", "<p>abc</p>", SAME],
				["case", "<p>Read</p>", "<p>read</p>", CHANGED],
				["punctuation", "<p>Read!</p>", "<p>Read?</p>", CHANGED],
				["number", "<p>Study 12</p>", "<p>Study 13</p>", CHANGED],
				["word order", "<p>one two</p>", "<p>two one</p>", CHANGED],
				["block order", "<p>one</p><p>two</p>", "<p>two</p><p>one</p>", CHANGED],
				["heading", "<h2>Read</h2>", "<h3>Read</h3>", CHANGED],
				["no language", "<pre><code>a  b\n</code></pre>", "<pre><code class='language-rust'>a  b\n</code></pre>", CHANGED],
				[
					"language",
					"<pre><code class='language-rust'>a  b\n</code></pre>",
					"<pre><code class='language-python'>a  b\n</code></pre>",
					CHANGED,
				],
				["declarations", "<pre><code lang='rust'>x</code></pre>", "<pre><code class='language-rust'>x</code></pre>", SAME],
				["code spaces", "<pre><code>a  b\n</code></pre>", "<pre><code>a b\n</code></pre>", CHANGED],
				["code newline", "<pre><code>x\n</code></pre>", "<pre><code>x</code></pre>", CHANGED],
				["decoded exact", "<pre><code>a&amp;<span>b</span>\n</code></pre>", "<pre><code>a&amp;b\n</code></pre>", SAME],
				["inline code", "<p><code>a  b</code></p>", "<p><code>a b</code></p>", CHANGED],
				["backticks", "<pre><code>```a````b`</code></pre>", "<pre><code>```a````c`</code></pre>", CHANGED],
				["ID absence", "<h3>Read</h3>", "<h3 id='one'>Read</h3>", CHANGED],
				["ID value", "<h3 id='one'>Read</h3>", "<h3 id='two'>Read</h3>", CHANGED],
				["anchor position", "<a name='one'></a><p>Read</p>", "<p>Read</p><a name='one'></a>", CHANGED],
				["anchor parity", "<a name='one'></a>", "<a id='one'></a>", SAME],
				["list start", "<ol start='2'><li>a</li></ol>", "<ol start='3'><li>a</li></ol>", CHANGED],
				["numbered div", "<div>2. a</div><div>3. b</div>", "<div>1. a</div><div>2. b</div>", CHANGED],
				["div parity", "<div>2. a</div><div>3. b</div>", "<ol start='2'><li>a</li><li>b</li></ol>", SAME],
				["list order", "<ul><li>a</li><li>b</li></ul>", "<ul><li>b</li><li>a</li></ul>", CHANGED],
				["cells", "<table><tr><td>a</td><td>b</td></tr></table>", "<table><tr><td>ab</td><td></td></tr></table>", CHANGED],
				["colspan", "<table><tr><td colspan='2'>a</td></tr></table>", "<table><tr><td>a</td></tr></table>", CHANGED],
				["rowspan", "<table><tr><th rowspan='2'>a</th></tr></table>", "<table><tr><th>a</th></tr></table>", CHANGED],
				["table wrapper", "<table><tr><td>a</td></tr></table>", "<table><tbody><tr><td>a</td></tr></tbody></table>", SAME],
				[
					"image target",
					"<img src='https://external.example/a' alt='Proof'>",
					"<img src='https://external.example/b' alt='Proof'>",
					CHANGED,
				],
				[
					"image alt",
					"<img src='https://external.example/a' alt='Proof'>",
					"<img src='https://external.example/a' alt='Other'>",
					CHANGED,
				],
				[
					"playlist",
					"<iframe src='https://www.youtube.com/embed/videoseries?list=A'></iframe>",
					"<iframe src='https://www.youtube.com/embed/videoseries?list=B'></iframe>",
					CHANGED,
				],
				[
					"playlist title",
					"<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='One'></iframe>",
					"<iframe src='https://www.youtube.com/embed/videoseries?list=A' title='Two'></iframe>",
					CHANGED,
				],
				[
					"link label",
					"<a href='https://external.example/a'>Read</a>",
					"<a href='https://external.example/a'>Study</a>",
					CHANGED,
				],
				[
					"external query",
					"<a href='https://external.example/a?q=1'>Read</a>",
					"<a href='https://external.example/a?q=2'>Read</a>",
					CHANGED,
				],
				[
					"fragment",
					"<a href='https://external.example/a#one'>Read</a>",
					"<a href='https://external.example/a#two'>Read</a>",
					CHANGED,
				],
				[
					"empty fragment",
					"<a href='https://external.example/a'>Read</a>",
					"<a href='https://external.example/a#'>Read</a>",
					CHANGED,
				],
				["escapes", "<p>[a] *b* _c_ \\ d &amp; e</p>", "<p>[a] *b* _c_ \\ d &amp; f</p>", CHANGED],
				["entities", "<p>č &#269; &amp; 😺</p>", "<p>č č &amp; 😺</p>", SAME],
				["Unicode", "<p>č 😺</p>", "<p>c 😺</p>", CHANGED],
				["quote", "<blockquote>Read</blockquote>", "<p>Read</p>", CHANGED],
				["deleted", "<del>Read</del>", "Read", CHANGED],
				["break", "<p>a<br>b</p>", "<p>ab</p>", CHANGED],
				["rule", "<p>a</p><hr><p>b</p>", "<p>a</p><p>b</p>", CHANGED],
				["empty", "", "", SAME],
				["conflicting language", "<pre lang='rust'><code class='language-python'>x</code></pre>", "", U],
				["meaningful unsupported", "<ol reversed><li>a</li></ol>", "", U],
				["bad span", "<table><tr><td rowspan='0'>a</td></tr></table>", "", U],
				["video", "<video src='https://external.example/a'></video>", "", U],
				["unsafe image", "<img src='javascript:evil()'>", "", U],
				["duplicate attr", "<h3 id='one' id='two'>Read</h3>", "", U],
				["nested code attr", "<pre><code><span id='one'>x</span></code></pre>", "", U],
				["secret code DOM", "<pre><code><script>SECRET_SENTINEL</script>x</code></pre>", "", U],
				["language control", "<pre><code lang='rust&#10;python'>x</code></pre>", "", U],
			];
			for (const [name, a, b, expected] of matrix) {
				const oa = observe(a);
				const ob = observe(b);
				check(name, compare(oa, ob), expected);
				// Every supported pair survives the real codec, not Debug or a test helper.
				for (const p of [oa, ob]) {
					if ("known" in p) {
						const o = p.known;
						const bytes = encodeObservation(o, "artifact-A", "version:1");
						const decoded = decodeObservation(bytes, "artifact-A", o.owner_source_id, o.kind, "version:1");
						expect(observationEq(o, decoded), `${name}: codec roundtrip`).toBe(true);
					}
				}
			}
			const a: Activity = structuredClone(selected);
			a.detail_html = "<p>first text</p>";
			const rendered = renderActivity(a, "index.md", none());
			const legacy = projectLegacy(utf8(rendered), "activity", a.source.id, null);
			check("partial repeat", compareLegacy(legacy, known(observe("<p>first text</p>"))), unknown("LostAttributes"));
			check("first retained change", compareLegacy(legacy, known(observe("<p>new text</p>"))), CHANGED);
			for (const [old, next] of [
				["<pre><code class='language-rust'>x\n</code></pre>", "<pre><code class='language-python'>x\n</code></pre>"],
				["<h3 id='one'>Read</h3><p>Text</p>", "<h3 id='two'>Read</h3><p>Text</p>"],
			] as const) {
				a.detail_html = old;
				const oldBytes = renderActivity(a, "index.md", none());
				a.detail_html = next;
				expect(oldBytes).toBe(renderActivity(a, "index.md", none()));
				const evidence = projectLegacy(utf8(oldBytes), "activity", a.source.id, null);
				check("actual legacy losses", compareLegacy(evidence, known(observe(next))), unknown("LostAttributes"));
			}
			a.detail_html = "<pre><code>a  b\n</code></pre>";
			const oldCode = renderActivity(a, "index.md", none());
			check(
				"legacy code body",
				compareLegacy(projectLegacy(utf8(oldCode), "activity", a.source.id, null), known(observe("<pre><code>a b\n</code></pre>"))),
				CHANGED,
			);
			const generated: Course = structuredClone(c);
			{
				const g = at(at(generated.sections).activities);
				g.kind = "link-only";
				g.title = "Authored";
				g.source.url = "https://external.example/A#one";
			}
			const authored: Course = structuredClone(generated);
			{
				const l = at(at(authored.sections).activities);
				l.kind = "label";
				l.inline_html = "<h3><a href='https://external.example/A#one'>Authored</a></h3>";
			}
			const gen = () => at(at(generated.sections).activities);
			const aut = () => at(at(authored.sections).activities);
			const oldRoot = renderCourse(generated, "IAL.md", none());
			expect(oldRoot).toBe(renderCourse(authored, "IAL.md", none()));
			const evidence = projectLegacy(utf8(oldRoot), "root", c.source.id, null);
			const generatedOld = known(observeNote({ root: generated }, true));
			const authoredOld = known(observeNote({ root: authored }, true));
			gen().title = "Renamed";
			aut().inline_html = "<h3><a href='https://external.example/A#one'>Renamed</a></h3>";
			const generatedNew = known(observeNote({ root: generated }, true));
			const authoredNew = known(observeNote({ root: authored }, true));
			check("fresh generated rename", compareKnown(generatedOld, generatedNew), SAME);
			check("fresh authored rename", compareKnown(authoredOld, authoredNew), CHANGED);
			check("complete repeat", compareKnown(generatedOld, generatedOld), SAME);
			for (const observation of [generatedNew, authoredNew]) {
				check("legacy collision", compareLegacy(evidence, observation), unknown("AmbiguousAuthorship"));
			}
			for (const _event of ["repeat", "restart", "ack", "bulk", "restore", "return"]) {
				check("event not old proof", compareLegacy(evidence, authoredNew), unknown("AmbiguousAuthorship"));
				check("candidate same is not adoption", compareKnown(authoredNew, authoredNew), SAME);
			}
			for (const destination of ["https://external.example/B#one", "https://external.example/A#two"]) {
				const g: Course = structuredClone(generated);
				at(at(g.sections).activities).source.url = destination;
				const l: Course = structuredClone(authored);
				at(at(l.sections).activities).inline_html = `<h3><a href='${destination}'>Renamed</a></h3>`;
				for (const [old, next] of [
					[generatedOld, known(observeNote({ root: g }, true))],
					[authoredOld, known(observeNote({ root: l }, true))],
				] as const) {
					check("retained target", compareLegacy(evidence, next), CHANGED);
					check("complete target", compareKnown(old, next), CHANGED);
				}
			}
			for (const kind of ["label", "link-only"] as const) {
				const forged: Course = structuredClone(authored);
				at(at(forged.sections).activities).kind = kind;
				check(
					"incoming kind not proof",
					compareLegacy(evidence, known(observeNote({ root: forged }, true))),
					unknown("AmbiguousAuthorship"),
				);
			}
			const alternate: Activity = structuredClone(selected);
			alternate.kind = "assignment";
			alternate.detail_html = "<p>Read</p>";
			check("kind not blanket change", compare(observeNote({ activity: alternate }, true), observe("<p>Read</p>")), SAME);
			const duplicate: Course = structuredClone(generated);
			{
				const acts = at(duplicate.sections).activities;
				acts.push(structuredClone(at(acts)));
			}
			check(
				"duplicate key",
				compare(observeNote({ root: duplicate }, true), observeNote({ root: generated }, true)),
				unknown("CorruptHistory"),
			);
			const unbalanced = known(observe("<p>Read</p>"));
			firstBlock(unbalanced).payload.pop();
			check("unbalanced", compareKnown(unbalanced, known(observe("<p>Read</p>"))), unknown("CorruptHistory"));
			const foreign: StudyObservation = structuredClone(generatedOld);
			foreign.owner_source_id = "moodle:https://other.example:course:1";
			check("foreign owner", compareKnown(generatedOld, foreign), unknown("ForeignEvidence"));
			const long = `<pre><code>${"`a  b\n".repeat(10000)}</code></pre>`;
			check("long exact", compare(observe(long), observe(long)), SAME);
			check("long change", compare(observe(long), observe(long.replace("a  b", () => "a b"))), CHANGED);
			const root: Course = structuredClone(generated);
			const section = structuredClone(at(root.sections));
			section.source.id = `${c.source.id}:section:999`;
			section.source.url = "https://moodle.vut.cz/course/section.php?id=999";
			section.activities.length = 0;
			root.sections.push(section);
			const before = known(observeNote({ root }, true));
			root.title = "Renamed course";
			at(root.sections).title = "Renamed section";
			root.sections.reverse();
			const moved = must(at(root.sections, 1).activities.pop());
			at(root.sections).activities.push(moved);
			check("organisation", compareKnown(before, known(observeNote({ root }, true))), SAME);
			const base = selected.source.url;
			const url = (s: string): Projection => observe(`<a href='${s}'>Read</a>`);
			check("qualified transport", compare(url(base), url(`${base}&forceview=1`)), SAME);
			for (const other of [
				`${rep(base, lastSegment(selected.source.id), "999")}&forceview=1`,
				`${rep(base, "moodle.vut.cz", "other.example")}&forceview=1`,
				`${rep(base, "/page/", "/folder/")}&forceview=1`,
				`${base}&x=1`,
				`${base}&id=${lastSegment(selected.source.id)}&forceview=1`,
				`${base}#authored`,
				"https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1",
			]) {
				check("unqualified target", compare(url(base), url(other)), CHANGED);
			}
			check(
				"file transport unbound",
				compare(url("https://moodle.vut.cz/pluginfile.php/a.pdf"), url("https://moodle.vut.cz/pluginfile.php/a.pdf?forcedownload=1")),
				CHANGED,
			);
			expect(target(base, `${base}&forceview=1`, "moodle:https://moodle.vut.cz:course:302503:cm:999", "page").kind).toBe("web");
			const forged = known(url(base));
			for (const t of firstBlock(forged).payload) {
				if (t.type === "link-start" && t.target.kind === "moodle") {
					(t.target as Extract<LinkTarget, { kind: "moodle" }>).owner_id = "moodle:https://moodle.vut.cz:course:302503:cm:999";
				}
			}
			check("requalify historical target", compareKnown(forged, known(url(base))), unknown("ForeignEvidence"));
			const priv =
				"<p>Study</p><nav>ACCOUNT_SENTINEL</nav><form><input value='PASSWORD_SENTINEL'>FORM_SENTINEL</form><script>SCRIPT_SENTINEL</script><style>STYLE_SENTINEL</style><span class='sr-only'>HIDDEN_SENTINEL</span><a href='https://example.com/?token=SECRET_SENTINEL'>SECRET_LABEL</a>";
			check("privacy", compare(observe("<p>Study</p>"), observe(priv)), SAME);
			const clean = known(observe(priv));
			expect(bytesText(encodeObservation(clean, "artifact-A", "version:1"))).not.toContain("SENTINEL");
			check("false authority", compare(observeNote({ activity: selected }, false), observe("")), unknown("IncompleteContent"));
			const missing: Activity = structuredClone(selected);
			missing.detail_html = null;
			check("omitted detail", compare(observeNote({ activity: missing }, true), observe("")), unknown("IncompleteContent"));
			// All fixed limits: exact supported boundaries and one-byte/row/token overflow.
			for (const [max, make] of [
				[1024 * 1024, 0],
				[1024 * 1024, 1],
				[4096, 2],
				[128, 3],
				[16384, 4],
				[128, 5],
				[INPUT_LIMIT, 6],
			] as const) {
				for (const n of [max - 1, max, max + 1]) {
					let html: string;
					switch (make) {
						case 0:
							html = `<pre><code>${"x".repeat(n)}</code></pre>`;
							break;
						case 1:
							html = `<p>${"x".repeat(n)}</p>`;
							break;
						case 2:
							html = `<h3 id='${"a".repeat(n)}'>Read</h3>`;
							break;
						case 3:
							html = `<pre><code lang='${"a".repeat(n)}'>x</code></pre>`;
							break;
						case 4:
							html = `<img src='https://external.example/${"a".repeat(n - 25)}'>`;
							break;
						case 5:
							html = `${"<div>".repeat(n)}x${"</div>".repeat(n)}`;
							break;
						default:
							html = `<script>${" ".repeat(n - 17)}</script>`;
					}
					check("limits +/-1", compare(observe(html), observe(html)), n > max ? unknown("ResourceLimit") : SAME);
				}
			}
			for (const n of [INPUT_LIMIT - 1, INPUT_LIMIT, INPUT_LIMIT + 1]) {
				const r: Course = structuredClone(generated);
				at(r.sections).summary_html = "<script></script>";
				at(at(r.sections).activities).inline_html = `<script>${" ".repeat(n - 34)}</script>`;
				const o = observeNote({ root: r }, true);
				check("aggregate input", compare(o, o), n > INPUT_LIMIT ? unknown("ResourceLimit") : SAME);
				const text = rendered + " ".repeat(n - Buffer.byteLength(rendered));
				const projected = tryReason(() => projectLegacy(utf8(text), "activity", a.source.id, null));
				const result = "ok" in projected ? compareLegacy(projected.ok, known(observe("<p>first text</p>"))) : unknown(projected.err);
				check("legacy input", result, unknown(n > INPUT_LIMIT ? "ResourceLimit" : "LostAttributes"));
			}
			for (const n of [99999, 100000, 100001]) {
				const o = known(observe(""));
				o.organisation.length = 0;
				firstBlock(o).payload = Array.from({ length: n }, (): StudyToken => ({ type: "text", text: "x" }));
				check("tokens", compareKnown(o, o), n > 100000 ? unknown("ResourceLimit") : SAME);
				o.organisation.push({ source_id: o.owner_source_id, title: "row", section_id: null, position: 0 });
				check("organisation counts", compareKnown(o, o), n + 1 > 100000 ? unknown("ResourceLimit") : SAME);
				const md = `<a id="cm-${lastSegment(a.source.id)}"></a>\n\n# Note\n\n${"x\n\n".repeat(n)}`;
				const projected = tryReason(() => projectLegacy(utf8(md), "activity", a.source.id, null));
				check(
					"legacy tokens",
					"ok" in projected ? SAME : unknown(projected.err),
					n > 100000 ? unknown("ResourceLimit") : SAME,
				);
			}
			for (const n of [9999, 10000, 10001]) {
				const r: Course = structuredClone(c);
				at(r.sections).activities.length = 0;
				for (let i = 1; i < n; i++) {
					const b: Activity = structuredClone(at(at(c.sections).activities));
					b.source.id = `${c.source.id}:cm:${i}`;
					at(r.sections).activities.push(b);
				}
				const o = observeNote({ root: r }, true);
				check("blocks", compare(o, o), n > 10000 ? unknown("ResourceLimit") : SAME);
				let md = `# Course\n\n<a id="section-1"></a>\n\n## Section\n\n`;
				for (let i = 1; i <= n; i++) md += `<a id="cm-${i}"></a>\n\n### [Read](https://external.example/A)\n\n`;
				const projected = tryReason(() => projectLegacy(utf8(md), "root", c.source.id, null));
				check("legacy blocks", "ok" in projected ? SAME : unknown(projected.err), n > 10000 ? unknown("ResourceLimit") : SAME);
			}
			for (const [bytes, owner, reason] of [
				[new Uint8Array(), a.source.id, "MissingHistory"],
				[new Uint8Array([0]), a.source.id, "CorruptHistory"],
				[new Uint8Array([255]), a.source.id, "CorruptHistory"],
				[utf8("# title\n"), a.source.id, "UnsupportedSyntax"],
				[utf8(rendered), "moodle:https://moodle.vut.cz:course:999:cm:999", "ForeignEvidence"],
				[Buffer.alloc(INPUT_LIMIT + 1, 0x20), a.source.id, "ResourceLimit"],
			] as [Uint8Array, string, UnknownReason][]) {
				expect(errOf(() => projectLegacy(bytes, "activity", owner, null))).toBe(reason);
			}
			const o = known(observe("<p>Read</p>"));
			const bytes = encodeObservation(o, "artifact-A", "version:1");
			for (const [artifactId, owner, publication] of [
				["artifact-B", o.owner_source_id, "version:1"],
				["artifact-A", o.owner_source_id, "version:2"],
				["artifact-A", o.owner_source_id, "candidate:candidate-1"],
				["artifact-A", "foreign", "version:1"],
			] as const) {
				expect(errOf(() => decodeObservation(bytes, artifactId, owner, o.kind, publication))).toBe("ForeignEvidence");
			}
			const text = bytesText(bytes);
			const decodeText = (t: string, publication = "version:1") =>
				decodeObservation(utf8(t), "artifact-A", o.owner_source_id, o.kind, publication);
			expect(errOf(() => decodeText(rep(text, FORMAT, "future-v9")))).toBe("UnsupportedFormat");
			expect(errOf(() => decodeText("corrupt"))).toBe("CorruptHistory");
			// Same block appended twice (the Rust test clones the first `[[blocks]]` element and pushes it).
			const start = text.indexOf("\n[[blocks]]\n");
			expect(start).toBeGreaterThanOrEqual(0);
			const next = text.indexOf("\n[[", start + 1);
			const duplicatedBlock = text.slice(start, next < 0 ? text.length : next);
			expect(errOf(() => decodeText(text + duplicatedBlock))).toBe("CorruptHistory");
			const candidate = encodeObservation(o, "artifact-A", "candidate:candidate-1");
			expect(errOf(() => decodeObservation(candidate, "artifact-A", o.owner_source_id, o.kind, "version:1"))).toBe("ForeignEvidence");
			expect(errOf(() => decodeObservation(candidate, "artifact-A", o.owner_source_id, o.kind, "candidate:candidate-1"))).toBeNull();
			for (const n of [SIDECAR_LIMIT - 1, SIDECAR_LIMIT, SIDECAR_LIMIT + 1]) {
				const padded = text + " ".repeat(n - Buffer.byteLength(text));
				expect(errOf(() => decodeText(padded))).toBe(n > SIDECAR_LIMIT ? "ResourceLimit" : null);
			}
			// Complete bound bridges use persisted old source, not incoming kind certificates.
			for (const [old, now, expected] of [
				[generatedOld, generatedNew, SAME],
				[authoredOld, authoredNew, CHANGED],
				[o, o, SAME],
				[o, known(observe("<p>Changed</p>")), CHANGED],
			] as const) {
				const dir = new FixtureDir();
				const d = doc();
				const i = input();
				i.owner_source_id = old.owner_source_id;
				if (old.kind === "activity") i.source_url = selected.source.url;
				publishArtifact(dir.path, d, i);
				dir.write(".fit-proof.bin", encodeObservation(old, i.id, "version:1"));
				const v = firstVersion(d, i.id);
				d.setValue(v, "semantic_baseline", ".fit-proof.bin");
				d.setValue(v, "semantic_format", FORMAT);
				d.setValue(v, "semantic_kind", old.kind);
				const projection: Projection = { known: now };
				const assessment = assessArtifact(dir.path, d, i, old.kind, projection, "ObservedBytes", COMPLETE);
				expect(assessment.upstream).toEqual(expected);
				const versionRow = firstVersion(d, i.id);
				expect(errOf(() => loadObservation(dir.path, versionRow, i.id, i.owner_source_id, old.kind, "version:2"))).toBe(
					"ForeignEvidence",
				);
			}
			for (const n of [SIDECAR_LIMIT - 1, SIDECAR_LIMIT, SIDECAR_LIMIT + 1]) {
				const observation = known(observe(""));
				observation.organisation.length = 0;
				const block = firstBlock(observation);
				const overhead =
					Buffer.byteLength(observation.owner_source_id) +
					Buffer.byteLength(block.source_id) +
					Buffer.byteLength(`${block.source_id}:detail`);
				let remaining = n - overhead;
				while (remaining > 0) {
					const len = Math.min(remaining, 1024 * 1024);
					block.payload.push({ type: "text", text: "x".repeat(len) });
					remaining -= len;
				}
				expect(validate(observation)).toBe(n > SIDECAR_LIMIT ? "ResourceLimit" : null);
			}
			for (const [x, y] of [
				["<a href='https://external.example/A'>Read</a>", "<a href='https://external.example/B'>Read</a>"],
				["<h3 id='one'>A</h3><h3 id='two'>B</h3>", "<h3 id='two'>A</h3><h3 id='one'>B</h3>"],
				["<table><tr><td colspan='2'>A</td></tr></table>", "<table><tr><td>A</td></tr></table>"],
			]) {
				expect(compare(observe(x), observe(y))).toEqual(CHANGED);
			}
			const duplicatedRoot = `${oldRoot}\n${(() => {
				const piece = oldRoot.split('<a id="cm-')[1];
				return `<a id="cm-${must(piece)}`;
			})()}`;
			expect(errOf(() => projectLegacy(utf8(duplicatedRoot), "root", c.source.id, null))).toBe("CorruptHistory");
			const unsafeCodec = rep(text, 'text = "Read"', 'text = "Read", href = "javascript:evil()"');
			expect(errOf(() => decodeText(unsafeCodec))).toBe("UnsupportedSyntax");
			expect(errOf(() => decodeText(rep(text, FORMAT, "study-v1")))).toBe("UnsupportedFormat");
			const candidateChanged = encodeObservation(known(observe("<p>Changed</p>")), "artifact-A", "candidate:candidate-2");
			expect(errOf(() => decodeObservation(candidateChanged, "artifact-A", o.owner_source_id, o.kind, "candidate:candidate-1"))).toBe(
				"ForeignEvidence",
			);
			const dir = new FixtureDir();
			const d = await phase04Publish(
				phase04Course("<pre><code class='language-rust'>a  b\n</code></pre><h3 id='one'>Read</h3>"),
				dir,
			);
			const v = at(aot(phase04Root(d), "versions"));
			expect(v.str("semantic_format")).toBe("study-source-v1");
			const sidecar = readText(dir.join(must(v.str("semantic_baseline"))));
			expect(sidecar).toContain('language = "rust"');
			expect(sidecar).toContain('publication_ref = "version:1"');
			expect(sidecar).toContain('id = "one"');
		},
		600_000,
	);

	it("should_phase04_content_matrix", async () => {
		for (const edited of [false, true]) {
			const dir = new FixtureDir();
			const a = phase04Course("<pre><code class='language-rust'>a</code></pre>");
			let d = await phase04Publish(a, dir);
			const old = must(phase04Root(d).str("path"));
			const baseline = snapshot(dir.path);
			if (edited) dir.write(old, "exact personal notes");
			const b = phase04Course("<pre><code class='language-python'>a</code></pre>");
			d = await phase04Publish(b, dir);
			const root = phase04Root(d);
			expect(aot(root, "versions").length, "equal-display attribute change must publish").toBe(2);
			const review = at(aot(root, "reviews"));
			expect(review.str("kind")).toBe(edited ? "conflict" : "update");
			expect(review.value("previous_version")).toBe(BigInt(1));
			expect(review.value("published_version")).toBe(BigInt(2));
			if (edited) expect(fs.readFileSync(dir.join(old)).toString()).toBe("exact personal notes");
			for (const [p, bytes] of baseline) {
				if (p.includes(".fit-")) expect(fs.readFileSync(dir.join(p)).equals(bytes)).toBe(true);
			}
			const after = snapshot(dir.path);
			await phase04Publish(b, dir);
			expect(snapshot(dir.path)).toEqual(after);
			d = await phase04Publish(a, dir);
			expect(aot(phase04Root(d), "versions").length).toBe(3);
			expect(aot(phase04Root(d), "reviews").length).toBe(2);
			const reviews = aot(phase04Root(d), "reviews");
			expect(at(reviews, 0).str("state")).toBe("pending");
			expect(at(reviews, 1).str("kind")).toBe("update");
			expect(at(reviews, 1).value("previous_version")).toBe(BigInt(2));
		}
		{
			const dir = new FixtureDir();
			const a = phase04Course("<p>Read <em>carefully</em> now</p>");
			await phase04Publish(a, dir);
			const before = snapshot(dir.path);
			await phase04Publish(phase04Course("<p>Read <strong>carefully</strong> now</p>"), dir);
			expect(snapshot(dir.path), "display decoration cannot create a source revision").toEqual(before);
		}
		{
			const dir = new FixtureDir();
			const large = input();
			large.preferred_path = "large.pdf";
			large.upstream = Buffer.alloc(SIDECAR_LIMIT + 1, "x");
			large.rendered = large.upstream;
			const d = doc();
			publishArtifact(dir.path, d, large);
			const a = assessArtifact(dir.path, d, large, "binary", null, "ObservedBytes", COMPLETE);
			expect(a.upstream, "note/codec limits are not a binary file cap").toEqual(SAME);
			expect(a.local_edited).toBe(false);
			(large.upstream as Buffer)[large.upstream.length - 1] = "y".charCodeAt(0);
			large.rendered = large.upstream;
			expect(assessArtifact(dir.path, d, large, "binary", null, "ObservedBytes", COMPLETE).upstream).toEqual(CHANGED);
		}
		// Binary and exact local separation, including loss of the rendered comparison.
		for (const local of ["clean", "edited", "missing"]) {
			for (const upstream of ["same", "changed", "unknown"]) {
				const dir = new FixtureDir();
				const d = doc();
				const i = input();
				i.preferred_path = "material.pdf";
				i.upstream = utf8("PDF A");
				i.rendered = i.upstream;
				const first = publishArtifact(dir.path, d, i);
				const path = must(first.path);
				if (local === "edited") dir.write(path, "personal bytes");
				else if (local === "missing") fs.rmSync(dir.join(path));
				if (upstream === "changed") {
					i.upstream = utf8("PDF B");
					i.rendered = i.upstream;
				}
				if (upstream === "unknown") {
					const v = firstVersion(d, i.id);
					fs.rmSync(dir.join(must(v.str("source_baseline"))));
				}
				const a = assessArtifact(dir.path, d, i, "binary", null, "ObservedBytes", COMPLETE);
				expect(a.local_edited).toBe(upstream === "unknown" ? null : local === "edited");
				const expectedVerdict = { same: "Same", changed: "Changed", unknown: "Unknown" }[upstream];
				expect(a.upstream.verdict).toBe(expectedVerdict);
				const oldVersions = dump(aot(must(artifact(d, i.id)), "versions"));
				const result = publishAssessedArtifact(dir.path, d, i, null, a);
				if (upstream === "changed") {
					expect(result.outcome).toBe(local === "edited" ? "Conflict" : "ContentUpdated");
					expect(result.path).not.toBe(path);
					expect(aot(must(artifact(d, i.id)), "versions").length).toBe(2);
				} else {
					expect(dump(aot(must(artifact(d, i.id)), "versions"))).toBe(oldVersions);
				}
				if (local === "edited") expect(fs.readFileSync(dir.join(path)).toString()).toBe("personal bytes");
			}
		}
		// A missing rendered baseline must not invent clean/conflict from current bytes.
		{
			const dir = new FixtureDir();
			const d = doc();
			const i = input();
			i.upstream = utf8("A");
			i.rendered = utf8("render A");
			publishArtifact(dir.path, d, i);
			const v = firstVersion(d, i.id);
			fs.rmSync(dir.join(must(v.str("rendered_baseline"))));
			i.upstream = utf8("B");
			i.rendered = utf8("render B");
			const a = assessArtifact(dir.path, d, i, "binary", null, "ObservedBytes", COMPLETE);
			expect(a.upstream).toEqual(CHANGED);
			expect(a.local_edited).toBeNull();
			const result = publishAssessedArtifact(dir.path, d, i, null, a);
			expect(result.outcome).toBe("ComparisonUnverified");
			expect(aot(must(artifact(d, i.id)), "versions").length).toBe(1);
			expect(must(artifact(d, i.id)).has("reviews")).toBe(false);
		}
		// Required semantic persistence failing AFTER display/source writes cannot advance success.
		{
			const dir = new FixtureDir();
			const c = phase04Course("<p>A</p>");
			const d = await phase04Publish(c, dir);
			const id = rootId(d);
			const i = input();
			i.id = id;
			i.upstream = utf8("B");
			i.rendered = utf8("B");
			const projection = observeNote({ root: phase04Course("<p>B</p>") }, true);
			const a = assessArtifact(dir.path, d, i, "root", projection, "ObservedBytes", COMPLETE);
			expect(a.upstream).toEqual(CHANGED);
			const invalid = projection;
			if ("known" in invalid) {
				const blocks = [...invalid.known.blocks.values()];
				must(blocks.find((b) => b.payload.length > 0)).payload.pop();
			}
			const versions = dump(aot(must(artifact(d, id)), "versions"));
			const path = must(artifact(d, id)).str("path");
			const result = publishAssessedArtifact(dir.path, d, i, invalid, a);
			expect(result.outcome).toBe("Failed");
			expect(dump(aot(must(artifact(d, id)), "versions"))).toBe(versions);
			expect(must(artifact(d, id)).str("path")).toBe(path);
			expect(must(artifact(d, id)).has("reviews")).toBe(false);
		}
		{
			const dir = new FixtureDir();
			const c = phase04Course("");
			at(c.sections).activities.length = 0;
			at(c.sections).summary_html = "<p>first summary</p>";
			let d = await phase04Publish(c, dir);
			const id = rootId(d);
			for (const v of aot(row(d, id), "versions")) {
				for (const k of ["semantic_kind", "semantic_format", "semantic_baseline"]) d.remove(v, k);
			}
			dir.write("IAL.toml", d.toString());
			at(c.sections).summary_html = "<p>changed summary</p>";
			d = await phase04Publish(c, dir);
			expect(aot(phase04Root(d), "versions").length, "unambiguous first root body change").toBe(2);
			expect(at(aot(phase04Root(d), "reviews")).str("kind")).toBe("update");
		}
	});

	it("should_phase04_unverified_baselines", async () => {
		const dir = new FixtureDir();
		const a = phase04Course("<h3 id='one'>Read</h3>");
		let d = await phase04Publish(a, dir);
		const id = rootId(d);
		for (const v of aot(row(d, id), "versions")) {
			for (const k of ["semantic_kind", "semantic_format", "semantic_baseline"]) d.remove(v, k);
		}
		dir.write("IAL.toml", d.toString());
		const old = dump(aot(phase04Root(d), "versions"));
		const path = must(phase04Root(d).str("path"));
		dir.write(path, "notes");
		const b = phase04Course("<h3 id='two'>Read</h3>");
		d = await phase04Publish(b, dir);
		expect(phase04Root(d).str("comparison_status")).toBe("unverified");
		expect(dump(aot(phase04Root(d), "versions"))).toBe(old);
		expect(phase04Root(d).str("path")).toBe(path);
		let before = snapshot(dir.path);
		await phase04Publish(b, dir);
		expect(snapshot(dir.path), "repeat cannot adopt candidate").toEqual(before);
		expect(fs.readFileSync(dir.join(path)).toString()).toBe("notes");
		// Changed fresh candidates never promote the successful legacy revision, even after ack.
		const changed = phase04Course("<h3 id='three'>Different</h3>");
		d = await phase04Publish(changed, dir);
		expect(dump(aot(phase04Root(d), "versions"))).toBe(old);
		expect(aot(phase04Root(d), "candidates").length).toBe(1);
		d.setValue(row(d, id), "personal_ack", true);
		dir.write("IAL.toml", d.toString());
		before = snapshot(dir.path);
		await phase04Publish(changed, dir);
		expect(snapshot(dir.path)).toEqual(before);
		// Restart with safe missing/corrupt/future/foreign payloads is Unknown, never fallback/adoption.
		for (const mode of ["missing", "corrupt", "future", "foreign", "candidate-ref", "unverified-authority"]) {
			const dir = new FixtureDir();
			const c = phase04Course("<p>Read</p>");
			const d = await phase04Publish(c, dir);
			const id = rootId(d);
			const v = firstVersion(d, id);
			const semantic = must(v.str("semantic_baseline"));
			const original = readText(dir.join(semantic));
			switch (mode) {
				case "missing":
					fs.rmSync(dir.join(semantic));
					break;
				case "corrupt":
					dir.write(semantic, "corrupt");
					break;
				case "future":
					dir.write(semantic, rep(original, FORMAT, "future-v9"));
					break;
				case "foreign":
					dir.write(semantic, rep(original, `artifact_id = "${id}"`, 'artifact_id = "foreign"'));
					break;
				case "candidate-ref":
					dir.write(semantic, rep(original, 'publication_ref = "version:1"', 'publication_ref = "candidate:candidate-1"'));
					break;
				default:
					d.setValue(v, "content_authority", "unverified");
					d.setValue(v, "content_reason", "incomplete-content");
			}
			dir.write("IAL.toml", d.toString());
			const versions = dump(aot(phase04Root(d), "versions"));
			const after = await phase04Publish(c, dir);
			expect(dump(aot(phase04Root(after), "versions")), mode).toBe(versions);
			expect(phase04Root(after).str("comparison_status")).toBe("unverified");
			const reconciled = snapshot(dir.path);
			await phase04Publish(c, dir);
			expect(snapshot(dir.path), `${mode}: repeat`).toEqual(reconciled);
		}
		// Malformed optional references refuse BEFORE any file publication or mutation.
		{
			const dir = new FixtureDir();
			const c = phase04Course("<p>Read</p>");
			const d = await phase04Publish(c, dir);
			const i = input();
			i.id = rootId(d);
			for (const [key, value] of [
				["semantic_baseline", "../escape"],
				["semantic_format", BigInt(7)],
				["content_authority", false],
				["content_authority", "guessed"],
			] as const) {
				const bad = d.clone();
				bad.setValue(firstVersion(bad, i.id), key, value);
				const snap = snapshot(dir.path);
				const serialized = bad.toString();
				expect(() =>
					assessArtifact(dir.path, bad, i, "root", observeNote({ root: c }, true), "ObservedBytes", COMPLETE),
				).toThrow();
				expect(bad.toString()).toBe(serialized);
				expect(snapshot(dir.path)).toEqual(snap);
			}
		}
	});

	it("publishes a first import visibly even when its study content cannot be observed", async () => {
		// Nothing local exists yet, so there is nothing for fail-closed comparison to protect.
		const dir = new FixtureDir();
		const d = await phase04Publish(phase04Course("<p>A</p><details><summary>S</summary>x</details>"), dir);
		const root = phase04Root(d);
		expect(root.has("candidates")).toBe(false);
		expect(aot(root, "versions").length).toBe(1);
		const path = must(root.str("path"));
		expect(fs.readFileSync(dir.join(path), "utf8")).toContain("A");
		// A refresh with the same unobservable content keeps the note and adds no candidate.
		const again = await phase04Publish(phase04Course("<p>A</p><details><summary>S</summary>x</details>"), dir);
		expect(phase04Root(again).has("candidates")).toBe(false);
		expect(aot(phase04Root(again), "versions").length).toBe(1);
	});

	it("refreshes notes rendered before the blank-line collapse: unedited ones in place, edited ones left alone", async () => {
		for (const edited of [false, true]) {
			const dir = new FixtureDir();
			const course = () => phase04Course("<p>A</p><p>B</p>");
			const first = phase04Root(await phase04Publish(course(), dir));
			const path = must(first.str("path"));
			const current = fs.readFileSync(dir.join(path), "utf8");
			// What an earlier version wrote: the same note with runs of empty lines.
			const old = current.replaceAll("\n\n", "\n\n\n");
			expect(old).not.toBe(current);
			const firstVersion = at(aot(first, "versions"));
			for (const key of ["rendered_baseline", "source_baseline"]) {
				const p = dir.join(must(firstVersion.str(key)));
				fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll("\n\n", "\n\n\n"));
			}
			fs.writeFileSync(dir.join(path), edited ? `${old}\nmy note\n` : old);
			const root = phase04Root(await phase04Publish(course(), dir));
			if (edited) {
				// Blank lines are not content: the user's file stays as it is, with no copy and no review.
				expect(fs.readFileSync(dir.join(path), "utf8")).toBe(`${old}\nmy note\n`);
				expect(root.str("path")).toBe(path);
				expect(root.has("reviews")).toBe(false);
				expect(aot(root, "versions").length).toBe(1);
				expect(fs.readdirSync(dir.path).filter((f) => f.endsWith(".md"))).toEqual([path]);
			} else {
				// Rewritten where it is: no second copy, no review.
				expect(root.str("path")).toBe(path);
				expect(fs.readFileSync(dir.join(path), "utf8")).toBe(current);
				expect(root.has("reviews")).toBe(false);
				expect(fs.readdirSync(dir.path).filter((f) => f.endsWith(".md"))).toEqual([path]);
				// A further import with nothing new changes nothing.
				const versions = aot(phase04Root(await phase04Publish(course(), dir)), "versions").length;
				expect(versions).toBe(aot(root, "versions").length);
			}
		}
	});

	it("metadata_should_keep_one_work_and_hand_edits_across_move", () => {
		let d = doc();
		const section: Section = {
			source: { id: "moodle:https://moodle.vut.cz:course:302503:section:141189", url: "https://moodle.vut.cz/course/section.php?id=141189" },
			title: "Domácí úlohy",
			summary_html: "",
			capture_dir: null,
			activities: [],
		};
		const sid = upsertSection(d, section, "Domácí úlohy");
		const id = upsertWork(d, source(), sid, "Zadání", "note", null);
		rateTarget(d, undefined, id, 7);
		toggleTarget(d, undefined, id);
		d = TomlDocument.parse(rep(d.toString(), "rating = 7", "rating = 7 # keep\nprivate = 'mine'"));
		const same = upsertWork(d, source(), sid, "New title", "note", null);
		expect(same).toBe(id);
		expect(entries(d, "items").length).toBe(1);
		expect(d.toString()).toContain("rating = 7 # keep");
		expect(d.toString()).toContain("private = 'mine'");
		expect(at(entries(d, "items")).str("title")).toBe("Zadání");
	});

	it("should_preserve_manual_collision_edits_versions_and_restore", () => {
		const dir = new FixtureDir();
		dir.write("IAL.md", "");
		const d = doc();
		const i = input();
		const a = publishArtifact(dir.path, d, i);
		expect(a.path).toBe("IAL-2.md");
		dir.write("IAL-2.md", "my notes");
		const before = d.toString();
		let tree = snapshot(dir.path);
		publishArtifact(dir.path, d, i);
		expect(d.toString()).toBe(before);
		expect(snapshot(dir.path)).toEqual(tree);
		i.rendered = utf8("# Changed link\n");
		const changed = publishArtifact(dir.path, d, i);
		expect(changed.path).toBe("IAL-3.md");
		expect(fs.readFileSync(dir.join("IAL-2.md")).toString()).toBe("my notes");
		fs.rmSync(dir.join("IAL-3.md"));
		publishArtifact(dir.path, d, i);
		expect(fs.readFileSync(dir.join("IAL-3.md")).equals(i.rendered)).toBe(true);
		expect(fs.readFileSync(dir.join("IAL.md")).length).toBe(0);
		validateMetadata(dir.path, d);
		expect(statuses(dir.path, d).untracked).toEqual(["IAL.md"]);
		tree = snapshot(dir.path);
		publishArtifact(dir.path, d, i);
		expect(snapshot(dir.path)).toEqual(tree);
	});

	it("metadata_should_reject_unsafe_version_paths", () => {
		const dir = new FixtureDir();
		const d = doc();
		publishArtifact(dir.path, d, input());
		const bad = TomlDocument.parse(rep(d.toString(), 'source_baseline = "', 'source_baseline = "../'));
		expect(() => validateMetadata(dir.path, bad)).toThrow();
		expect(() => selectArtifactPath(dir.path, d, "artifact-9", "../escape", false, new Set())).toThrow();
	});

	it("should_clear_failed_status_on_identical_success_without_replacing_annotations", () => {
		const dir = new FixtureDir();
		const d = doc();
		const i = input();
		const first = publishArtifact(dir.path, d, i);
		const firstPath = must(first.path);
		dir.write(firstPath, "my annotations");
		recordFailure(d, i, "failed", "transfer unavailable");
		const count = aot(at(aot(d.root, "artifacts")), "versions").length;
		publishArtifact(dir.path, d, i);
		const t = at(aot(d.root, "artifacts"));
		expect(t.str("status")).toBe("generated");
		expect(t.has("diagnostic")).toBe(false);
		expect(aot(t, "versions").length).toBe(count);
		expect(fs.readFileSync(dir.join(firstPath)).toString()).toBe("my annotations");
	});

	it("should_refuse_symlink_publication_and_preserve_manifest_conflict", () => {
		const dir = new FixtureDir();
		dir.write("outside", "mine");
		fs.symlinkSync(dir.join("outside"), dir.join("IAL.md"));
		expect(() => publishArtifact(dir.path, doc(), input())).toThrow();
		const path = dir.join("IAL.toml");
		publishNew(path, doc());
		const old = fs.readFileSync(path);
		dir.write("IAL.toml", "# editor\ncode='IAL'\n");
		expect(() => replaceChecked(path, old, doc())).toThrow();
		expect(fs.readFileSync(path).toString()).toBe("# editor\ncode='IAL'\n");
	});
});
