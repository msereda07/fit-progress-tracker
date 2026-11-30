// Ports of the 18 in-source tests of src/import/web.rs.
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCourseHtml } from "../src/import/moodle";
import type { Course } from "../src/import/model";
import { publishCourse, type ImportReport } from "../src/import/saved";
import {
	type Fetched,
	fetchLink,
	fileLinks,
	findManifest,
	importWith,
	isPage,
	linksWith,
	markdownLinks,
	mirrored,
	type Page,
	pagePath,
	publishArtifact,
	publishLinks,
	refreshExtras,
	resolveUrlActivities,
	run,
	subjectManifest,
	unresolvedLinks,
	webTarget,
} from "../src/import/web";
import { LiveError, newLimits } from "../src/net/errors";
import { toggleTarget, rateTarget } from "../src/storage/edit";
import { artifactForUrl, get } from "../src/storage/import";
import { entries, load, rating, replaceChecked } from "../src/storage/manifest";
import type { Table, TomlDocument } from "../src/toml/document";
import { RecordingSink } from "./live-helpers";
import { fixture, type Reply, reply, runCleanups, Server, session, stage } from "./net-helpers";

afterEach(runCleanups);

/** `[parent, path, found_in, found_anchor]` of a section row. */
function sectionRow(doc: TomlDocument, id: string): (string | undefined)[] {
	const t = entries(doc, "sections").find((s) => get(s, "id") === id);
	return t === undefined ? [] : ["parent", "path", "found_in", "found_anchor"].map((k) => get(t, k));
}

const HTML = "Content-Type: text/html; charset=UTF-8\r\n";
const LIMITS = newLimits(1, 1n);
const LECTURES = "/study/course/IAL/public/lectures.php";

function rootHtml(variant: string): string {
	return (
		"<html><head><title>Course site</title></head><body>" +
		"<div id='head'><h1>Formal Languages</h1></div>" +
		"<ul><li><a href='other.php'>Other</a></li></ul>" +
		`<div id='content'><h2>Lectures</h2><p>${variant}</p><ul>` +
		"<li><a href='../files/l1.pdf'>Lecture 1</a></li>" +
		"<li><a href='../private/secret.pdf'>Private</a></li>" +
		"<li><a href='https://example.org/book'>Book</a></li>" +
		"</ul></div></body></html>"
	);
}
const OTHER =
	"<html><head><title>Course site</title></head><body>" +
	"<div id='content'><h2>Other</h2><p><a href='deeper.php'>Deeper</a> " +
	"<a href='/elsewhere/notes.pdf'>Notes</a></p></div></body></html>";
function deeper(variant: string): string {
	return (
		"<html><head><title>Course site</title></head><body>" +
		`<div id='content'><h2>Deeper</h2><p>${variant} ` +
		"<a href='../files/extra.pdf'>Extra</a></p></div></body></html>"
	);
}
const pdf = (body: string): Reply => reply(200, "Content-Type: application/pdf\r\n", body, true);
const login = (origin: string): Reply => reply(302, `Location: ${origin}/login/?referer=x\r\n`, "", true);

/** Replies for one import of the fixture site, in request order. */
function site(origin: string, variant: string, file: string): Reply[] {
	return [reply(200, HTML, rootHtml(variant), true), reply(200, HTML, OTHER, true), pdf(file), login(origin)];
}

/** A picked page linking the given files, one level above its folder. */
function lectures(text: string, files: readonly string[]): Reply {
	const links = files.map((f) => `<a href='../files/${f}'>${f}</a> `).join("");
	return reply(
		200,
		HTML,
		`<html><head><title>Course site</title></head><body><div id='content'><h2>Lectures</h2><p>${text} ${links}</p></div></body></html>`,
		true,
	);
}

async function importSite(server: Server, destination: string, code: string | null): Promise<ImportReport> {
	const unused = await Server.start([]);
	const s = stage();
	const report = await importWith(session(unused, server), [webTarget(server.url("/study/course/IAL/public/").href)], destination, code, null, LIMITS, s, new RecordingSink());
	s.cleanup();
	return report;
}

async function pickEvents(server: Server, destination: string, urls: URL[]): Promise<{ report: ImportReport; events: any[] }> {
	const unused = await Server.start([]);
	const s = stage();
	const sink = new RecordingSink();
	const report = await linksWith(session(unused, server), urls, destination, LIMITS, s, sink);
	s.cleanup();
	return { report, events: sink.events };
}
const pick = async (server: Server, destination: string, urls: URL[]): Promise<ImportReport> => (await pickEvents(server, destination, urls)).report;

/** What a course import does afterwards: re-fetch the recorded picked links. */
async function refresh(server: Server, destination: string): Promise<void> {
	const unused = await Server.start([]);
	const s = stage();
	await refreshExtras(session(unused, server), destination, LIMITS, s, new RecordingSink(), true);
	s.cleanup();
}

function manifestPath(subject: string): string {
	const found = findManifest(subject);
	if (found === null) throw new Error("no manifest");
	return found;
}
const manifestDoc = (subject: string): TomlDocument => load(manifestPath(subject)).doc;
function field(doc: TomlDocument, id: string, key: string): string | undefined {
	const t = entries(doc, "items").find((t) => get(t, "id") === id);
	return t === undefined ? undefined : get(t, key);
}
const ialCourse = () => readCourseHtml(fixture("ial-course.html"), "https://moodle.vut.cz/course/view.php?id=302503", null);

async function courseSubject(): Promise<string> {
	const subject = path.join(stage().root, "IAL");
	await publishCourse(ialCourse(), subject, { kind: "live", results: [] });
	return subject;
}

/** What the course import does when it stores a file of its own. */
function storeInCourse(subject: string, url: URL, preferred: string, bytes: string): string {
	const file = manifestPath(subject);
	const { doc, bytes: original } = load(file);
	const historical = doc.clone();
	const owner = doc.root.table("moodle")?.str("source_id") as string;
	const data = Buffer.from(bytes);
	publishArtifact(subject, historical, doc, {
		id: "course-file-1",
		owner_source_id: owner,
		work_item_id: null,
		source_url: url.href,
		source_urls: [],
		preferred_path: preferred,
		upstream: data,
		rendered: data,
		reuse_local: null,
	}, false);
	replaceChecked(file, original, doc);
	return owner;
}

function hasAdditionalSources(subject: string): boolean {
	return entries(manifestDoc(subject), "sections").some((t) => get(t, "title") === "Additional sources") || fs.existsSync(path.join(subject, "Additional sources"));
}

const contentCodes = (report: ImportReport): string[] => report.diagnostics.filter((d) => d.code.startsWith("content-")).map((d) => d.code);

/** A published-course model with one Moodle URL activity, "ISS web" (`/mod/url/view.php?id=5`). */
function urlActivityCourse(origin: string): Course {
	const courseId = `moodle:${origin}:course:1`;
	return {
		source: { id: courseId, url: `${origin}/course/view.php?id=1` },
		code: "ISS",
		title: "Signals",
		input_dir: null,
		direct_files: new Map(),
		diagnostics: [],
		sections: [
			{
				source: { id: `${courseId}:section:7`, url: `${origin}/course/section.php?id=7` },
				title: "Materials",
				summary_html: "",
				capture_dir: null,
				activities: [
					{
						source: { id: `${courseId}:cm:5`, url: `${origin}/mod/url/view.php?id=5` },
						title: "ISS web",
						kind: "link-only",
						inline_html: "",
						detail_html: null,
						capture: null,
						files: [],
					},
				],
			},
		],
	};
}

describe("web", () => {
	it("should_scope_fit_course_pages_to_the_course_directory", () => {
		const t = webTarget("https://www.fit.vut.cz/study/course/IFJ/public/materials/");
		expect(t.scope).toBe("/study/course/IFJ/");
		expect(t.contains(new URL("https://www.fit.vut.cz/study/course/IFJ/private/prednesy/Ifj01-en.pdf"))).toBe(true);
		expect(t.contains(new URL("https://www.fit.vut.cz/person/meduna/"))).toBe(false);
		expect(t.contains(new URL("http://www.fit.vut.cz/study/course/IFJ/"))).toBe(false);
		expect(webTarget("https://example.org/a/b/page.html").scope).toBe("/a/b/");
		expect(() => webTarget("https://moodle.vut.cz/course/view.php?id=1")).toThrow();
		expect(() => webTarget("ftp://example.org/")).toThrow();
		expect(() => webTarget("relative/path")).toThrow();
	});

	it("should_map_pages_and_files_below_the_scope", () => {
		const t = webTarget("https://www.fit.vut.cz/study/course/IFJ/public/materials/");
		expect(pagePath(t, t.url.href)).toBe("public/materials/index.md");
		expect(pagePath(t, "https://www.fit.vut.cz/study/course/IFJ/public/materials/q&a.php")).toBe("public/materials/q&a.md");
		expect(mirrored(t, "https://www.fit.vut.cz/study/course/IFJ/private/x/A%20b.pdf").join("/")).toBe("private/x/A b.pdf");
		expect(isPage(new URL("https://x.org/a/"))).toBe(true);
		expect(isPage(new URL("https://x.org/a/b.PHP"))).toBe(true);
		expect(isPage(new URL("https://x.org/a/b.pdf"))).toBe(false);
	});

	it("should_find_markdown_and_angle_links", () => {
		const links = markdownLinks('# [T](https://a.org/x)\n| [a [b]](https://a.org/p_(1)) | ![i](https://a.org/i.png "t") <https://a.org/z>');
		expect(links.map(([, u]) => u)).toEqual(["https://a.org/x", "https://a.org/p_(1)", "https://a.org/i.png", "https://a.org/z"]);
		expect(links[1]?.[0]).toBe("a [b]");
	});

	it("should_pick_every_distinct_file_link_of_a_page_on_any_host", () => {
		const files = fileLinks([
			"https://www.fit.vut.cz/a/slides.pdf",
			"https://other.example/book.pdf#page=3",
			"https://other.example/book.pdf",
			"https://other.example/lab.zip",
			"https://www.fit.vut.cz/a/next.php",
			"https://other.example/dir/",
		]).map((u) => u.href);
		expect(files).toEqual(["https://www.fit.vut.cz/a/slides.pdf", "https://other.example/book.pdf", "https://other.example/lab.zip"]);
	});

	it("should_follow_a_moodle_url_activity_to_its_external_page", async () => {
		const external = "<html><head><title>External</title></head><body><main><p>hi</p></main></body></html>";
		const pub = await Server.start([reply(200, HTML, external, true), reply(200, HTML, external, true)]);
		const target = pub.url("/ext/page.html");
		const moodle = await Server.start([reply(303, `Location: ${target.href}\r\n`, "", true)]);
		const picked = moodle.url("/mod/url/view.php?id=5");
		const s = stage();
		const fetched: Fetched = await fetchLink(session(moodle, pub), picked, s, LIMITS, () => {});
		if (fetched.kind !== "page") throw new Error(`expected the external page, got ${fetched.kind}`);
		expect(fetched.page.url).toBe(picked.href);
		expect(fetched.page.base).toBe(target.href);
		expect(fetched.page.title).toBe("External");
		expect(fetched.files).toEqual([]);
		s.cleanup();
	});

	it("keeps the files of a picked directory listing as links and names it by its folder", async () => {
		const listing =
			"<html><head><title>Index of /study/course/ISS/public/opora</title></head><body><h1>Index of /study/course/ISS/public/opora</h1>" +
			'<ul><li><a href="/study/course/ISS/public/"> Parent Directory</a></li><li><a href="a.pdf"> a.pdf</a></li><li><a href="b.pdf"> b.pdf</a></li></ul></body></html>';
		const pub = await Server.start([reply(200, HTML, listing, true)]);
		const s = stage();
		const fetched: Fetched = await fetchLink(session(await Server.start([]), pub), pub.url("/study/course/ISS/public/opora/"), s, LIMITS, () => {});
		if (fetched.kind !== "page") throw new Error(`expected the listing page, got ${fetched.kind}`);
		expect(fetched.page.title).toBe("opora");
		expect(fetched.files).toEqual([]);
		expect(pub.requests.length).toBe(1);
		s.cleanup();
	});

	it("stores a picked page once when two addresses redirect to it", async () => {
		// Like the ISS page: picked once through Moodle's URL activity and once through the old FIT domain.
		const moved = (origin: string) => reply(301, `Location: ${origin}/study/course/IAL/public/deeper.php\r\n`, "", true);
		const server = await Server.start((origin) => [
			...site(origin, "first", "%PDF-1.4\nx"),
			moved(origin),
			reply(200, HTML, deeper("one"), true),
			pdf("%PDF-1.4\nextra"),
			moved(origin),
			reply(200, HTML, deeper("one"), true),
			pdf("%PDF-1.4\nextra"),
		]);
		const subject = path.join(stage().root, "IAL");
		const first = await importSite(server, subject, "IAL");
		const via = server.url("/via/deeper");
		await pick(server, subject, [via]);
		const old = server.url("/old/deeper");
		const second = await pick(server, subject, [old]);
		expect(second.diagnostics.map((d) => d.code)).toContain("duplicate-page");
		const doc = load(first.manifest).doc;
		const pages = entries(doc, "items").filter((t) => (get(t, "id") ?? "").startsWith("extra-page-"));
		expect(pages.map((t) => get(t, "path"))).toEqual(["Additional sources/Deeper/index.md"]);
		// The other address now resolves to the stored page, so the picker stops offering it.
		const stored = artifactForUrl(doc, `extra:IAL::page:${via.href}`, old.href);
		expect(stored?.str("path")).toBe("Additional sources/Deeper/index.md");
	});

	it("follows a course's Moodle URL activities to their pages during a course import", async () => {
		const external = "<html><head><title>ISS</title></head><body><main><h1>Course web</h1><p>slides</p></main></body></html>";
		// Resolving the activity follows its redirect once, then the page itself is fetched.
		const pub = await Server.start([reply(200, HTML, external, true), reply(200, HTML, external, true)]);
		const moodle = await Server.start([reply(303, `Location: ${pub.url("/study/course/ISS/public/").href}\r\n`, "", true)]);
		const origin = moodle.url("/").origin;
		const activityUrl = `${origin}/mod/url/view.php?id=5`;
		const course = urlActivityCourse(origin);
		const subject = path.join(stage().root, "ISS");
		await publishCourse(course, subject, { kind: "live", results: [] });
		const s = session(moodle, pub);
		const staged = stage();
		// Depth 0 keeps the course page only.
		await resolveUrlActivities(s, course, subject, newLimits(0, 1n), staged, new RecordingSink());
		expect(moodle.requests.length).toBe(0);
		await resolveUrlActivities(s, course, subject, LIMITS, staged, new RecordingSink());
		const doc = load(path.join(subject, "ISS.toml")).doc;
		const page = entries(doc, "items").find((t) => get(t, "source_url") === activityUrl && (get(t, "id") ?? "").startsWith("extra-page-"));
		// A section of its own inside the activity's course section, found at the activity in the course note (the
		// course-page title needs the real Moodle host, see moodleActivity).
		expect(page === undefined ? undefined : [get(page, "section"), get(page, "path")]).toEqual(["page-section-1", "Materials/Course web/index.md"]);
		expect(sectionRow(doc, "page-section-1")).toEqual(["moodle-section-7", "Materials/Course web", "ISS.md", "cm-5"]);
		expect(fs.readFileSync(path.join(subject, "Materials/Course web/index.md"), "utf8")).toContain("slides");
		// A later import leaves the recorded page to the additional-sources refresh instead of fetching it again.
		await resolveUrlActivities(s, course, subject, LIMITS, staged, new RecordingSink());
		expect(moodle.requests.length).toBe(1);
		staged.cleanup();
	});

	it("reports a picked link blocked by a third-party sign-in with the page to open", async () => {
		const signIn = "https://accounts.google.com/ServiceLogin?continue=https://drive.google.com/file/d/1/view";
		const server = await Server.start((origin) => [...site(origin, "first", "%PDF-1.4\nx"), reply(302, `Location: ${signIn}\r\n`, "", true)]);
		const subject = path.join(stage().root, "IAL");
		await importSite(server, subject, "IAL");
		const link = server.url("/drive/file");
		const { events } = await pickEvents(server, subject, [link]);
		const file = events.find((e) => e.event === "file" && e.source_id === link.href);
		expect(file).toMatchObject({ outcome: "failed", code: "login-required", sign_in: signIn });
	});

	it("follows a URL activity only to a whitelisted host and only while url activities are allowed", async () => {
		const external = "<html><head><title>ISS</title></head><body><main><h1>Course web</h1><p>slides</p></main></body></html>";
		const pub = await Server.start(Array.from({ length: 4 }, () => reply(200, HTML, external, true)));
		const redirect = () => reply(303, `Location: ${pub.url("/study/course/ISS/public/").href}\r\n`, "", true);
		const moodle = await Server.start([redirect(), redirect(), redirect()]);
		const origin = moodle.url("/").origin;
		const course = urlActivityCourse(origin);
		const subject = path.join(stage().root, "ISS");
		await publishCourse(course, subject, { kind: "live", results: [] });
		const s = session(moodle, pub);
		const staged = stage();
		const extraPages = () => entries(load(path.join(subject, "ISS.toml")).doc, "items").filter((t) => (get(t, "id") ?? "").startsWith("extra-page-"));
		await resolveUrlActivities(s, course, subject, { ...LIMITS, activities: ["page"] }, staged, new RecordingSink());
		expect(moodle.requests.length).toBe(0);
		// The target is resolved to check its host; a host off the list leaves the activity a link.
		const sink = new RecordingSink();
		await resolveUrlActivities(s, course, subject, { ...LIMITS, hosts: ["fit.vut.cz"] }, staged, sink);
		expect([moodle.requests.length, pub.requests.length]).toEqual([1, 1]);
		expect(sink.notices.map(([code]) => code)).toEqual(["not-whitelisted"]);
		expect(extraPages()).toEqual([]);
		await resolveUrlActivities(s, course, subject, { ...LIMITS, hosts: ["127.0.0.1"] }, staged, new RecordingSink());
		expect(extraPages().length).toBe(1);
		staged.cleanup();
	});

	it("should_list_import_and_refresh_picked_links", async () => {
		const server = await Server.start((origin) => [
			...site(origin, "first", "%PDF-1.4\nx"),
			reply(200, HTML, deeper("one"), true),
			pdf("%PDF-1.4\nextra"),
			pdf("%PDF-1.4\nnotes"),
			...site(origin, "first", "%PDF-1.4\nx"),
			// Refresh fetches picked links in manifest order (file, then page); page files follow their page.
			pdf("%PDF-1.4\nnotes"),
			reply(200, HTML, deeper("two"), true),
			pdf("%PDF-1.4\nextra"),
		]);
		const subject = path.join(stage().root, "IAL");
		const first = await importSite(server, subject, "IAL");

		const notes = unresolvedLinks(first.manifest);
		const other = notes.find((n) => n.path.endsWith("public/other.md"));
		if (other === undefined) throw new Error("no other.md");
		const deeperUrl = server.url("/study/course/IAL/public/deeper.php");
		const notesUrl = server.url("/elsewhere/notes.pdf");
		expect(other.links.map((l) => [l.url, l.kind])).toEqual([
			[deeperUrl.href, "page"],
			[notesUrl.href, "file"],
		]);
		expect(other.title).toBe("Other");
		const root = notes.find((n) => n.path.endsWith("public/index.md"));
		if (root === undefined) throw new Error("no index.md");
		expect(root.links.some((l) => l.url === "https://example.org/book")).toBe(true);
		expect(root.links.some((l) => l.url.endsWith("/files/l1.pdf"))).toBe(false);

		await pick(server, subject, [deeperUrl, notesUrl]);
		let doc = load(first.manifest).doc;
		// Picked links sit next to the note that links them, in that note's section.
		expect(entries(doc, "sections").some((t) => get(t, "title") === "Additional sources")).toBe(false);
		const extras = entries(doc, "items")
			.filter((t) => (get(t, "id") ?? "").startsWith("extra-"))
			.map((t) => [get(t, "id"), get(t, "section"), get(t, "path")]);
		// A picked page is a section of its own (folder = page folder) holding its note and files.
		expect(extras).toEqual([
			["extra-file-1", "web-section-1", "web/Course site/public/notes.pdf"],
			["extra-page-1", "page-section-1", "web/Course site/public/Deeper/index.md"],
			["extra-file-2", "page-section-1", "web/Course site/public/Deeper/extra.pdf"],
		]);
		expect(sectionRow(doc, "page-section-1")).toEqual(["web-section-1", "web/Course site/public/Deeper", "web/Course site/public/other.md", undefined]);
		const deeperNote = fs.readFileSync(path.join(subject, extras[1]?.[2] as string), "utf8");
		expect(deeperNote.includes("one") && deeperNote.includes("](extra.pdf)"), deeperNote).toBe(true);
		const after = unresolvedLinks(first.manifest);
		expect(after.flatMap((n) => n.links).every((l) => l.url !== deeperUrl.href && l.url !== notesUrl.href)).toBe(true);

		// A later web import re-fetches the recorded links and relinks its notes.
		const second = await importSite(server, subject, null);
		doc = load(second.manifest).doc;
		const itemPath = (id: string): string => field(doc, id, "path") as string;
		expect(fs.readFileSync(path.join(subject, itemPath("extra-page-1")), "utf8")).toContain("two");
		const otherNote = fs.readFileSync(path.join(subject, itemPath("web-page-2")), "utf8");
		expect(otherNote, otherNote).toContain("](notes.pdf)");
		expect(otherNote, otherNote).not.toContain(notesUrl.href);
	});

	it("nests a page picked from inside another picked page, and refreshes a pre-2.3 manifest into page-sections", async () => {
		const subject = await courseSubject();
		const page = (url: string, title: string, content: string): [URL, Fetched] => [
			new URL(url),
			{ kind: "page", page: { url, base: url, title, document_title: null, heading: null, content }, files: [] },
		];
		const a = page("https://example.org/a.html", "A", '<p><a href="https://example.org/b.html">B</a></p>');
		const b = page("https://example.org/b.html", "B", "<p>b</p>");
		const file = publishLinks(subject, [a], new RecordingSink()).report.manifest;
		publishLinks(subject, [b], new RecordingSink());
		let doc = load(file).doc;
		const row = (id: string) => [field(doc, id, "section"), field(doc, id, "path")];
		expect(row("extra-page-1")).toEqual(["page-section-1", "Additional sources/A/index.md"]);
		expect(row("extra-page-2")).toEqual(["page-section-2", "Additional sources/A/B/index.md"]);
		const extra = (entries(doc, "sections").find((t) => get(t, "title") === "Additional sources") as Table).str("id");
		expect(sectionRow(doc, "page-section-1")).toEqual([extra, "Additional sources/A", undefined, undefined]);
		expect(sectionRow(doc, "page-section-2")).toEqual(["page-section-1", "Additional sources/A/B", "Additional sources/A/index.md", undefined]);

		// What 2.2 wrote: the same files, both pages as items of "Additional sources", no page-sections; a rating.
		let text = fs.readFileSync(file, "utf8");
		text = text.replace(/\[\[sections\]\]\nid = "page-section-\d"\n[\s\S]*?(?=\n\[\[)/g, "").replaceAll(/section = "page-section-\d"/g, `section = "${extra}"`);
		text = text.replace('id = "extra-page-1"\n', 'id = "extra-page-1"\nrating = 7\n');
		fs.writeFileSync(file, text);
		expect(entries(load(file).doc, "sections").some((t) => (get(t, "id") ?? "").startsWith("page-section-"))).toBe(false);
		const before = fs.readdirSync(path.join(subject, "Additional sources"), { recursive: true }).map(String).sort();

		// The refresh re-homes them into page-sections without moving or dropping a file; ids and progress stay.
		// (A's note now links B locally, so A also gets a new version beside the old one, as in 2.2.)
		publishLinks(subject, [a, b], new RecordingSink());
		doc = load(file).doc;
		expect(row("extra-page-1")[1]?.startsWith("Additional sources/A/")).toBe(true);
		expect(row("extra-page-2")[1]).toBe("Additional sources/A/B/index.md");
		const own = (id: string) => entries(doc, "sections").find((t) => get(t, "id") === field(doc, id, "section")) as Table;
		expect([own("extra-page-1").str("path"), own("extra-page-1").str("parent")]).toEqual(["Additional sources/A", extra]);
		expect([own("extra-page-2").str("path"), own("extra-page-2").str("parent")]).toEqual(["Additional sources/A/B", own("extra-page-1").str("id")]);
		expect(entries(doc, "items").find((t) => get(t, "id") === "extra-page-1")?.value("rating")).toBe(7n);
		const after = new Set(fs.readdirSync(path.join(subject, "Additional sources"), { recursive: true }).map(String));
		expect(before.filter((f) => !after.has(f))).toEqual([]);
	});

	it("rewrites a picked page written before the blank-line collapse where it is", async () => {
		const subject = await courseSubject();
		const url = "https://example.org/p.html";
		const fetched = (): [URL, Fetched][] => [
			[new URL(url), { kind: "page", page: { url, base: url, title: "P", document_title: null, heading: null, content: "<p>one</p><p>two</p>" }, files: [] }],
		];
		const file = publishLinks(subject, fetched(), new RecordingSink()).report.manifest;
		const note = path.join(subject, "Additional sources/P/index.md");
		const current = fs.readFileSync(note, "utf8");
		const stretch = (p: string) => fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll("\n\n", "\n\n\n"));
		stretch(note);
		for (const name of fs.readdirSync(path.dirname(note))) if (name.startsWith(".fit-")) stretch(path.join(path.dirname(note), name));
		expect(fs.readFileSync(note, "utf8")).not.toBe(current);

		publishLinks(subject, fetched(), new RecordingSink());
		expect(field(load(file).doc, "extra-page-1", "path")).toBe("Additional sources/P/index.md");
		expect(fs.readFileSync(note, "utf8")).toBe(current);
		expect(fs.existsSync(path.join(subject, "Additional sources/P/index-2.md"))).toBe(false);
		const artifact = artifactForUrl(load(file).doc, `extra:IAL::page:${url}`, url);
		expect(artifact?.has("reviews")).toBe(false);
	});

	it("should_place_a_moodle_activity_in_its_course_section_and_move_an_earlier_copy", async () => {
		const subject = await courseSubject();
		const forum = new URL("https://moodle.vut.cz/mod/forum/view.php?id=712820");
		const slides = new URL("https://www.fit.vut.cz/study/course/IAL/private/l1.pdf");
		const fetched = (): [URL, Fetched][] => {
			const page: Page = {
				url: forum.href,
				base: "https://www.fit.vut.cz/study/course/IAL/",
				title: "Lectures",
				document_title: null,
				heading: null,
				content: `<p><a href="${slides.href}">Lecture 1</a></p>`,
			};
			return [[forum, { kind: "page", page, files: [[slides, new LiveError("file", "login-page")]] }]];
		};
		const publish = (): string => publishLinks(subject, fetched(), new RecordingSink()).report.manifest;
		const item = (doc: TomlDocument, key: string): string => field(doc, "extra-page-1", key) as string;

		// Without the course root note the activity's section is unknown: "Additional sources".
		const root = path.join(subject, "IAL.md");
		fs.renameSync(root, path.join(subject, "IAL.md.bak"));
		const file = publish();
		let doc = load(file).doc;
		expect(item(doc, "path")).toBe("Additional sources/Lectures/index.md");
		fs.renameSync(path.join(subject, "IAL.md.bak"), root);

		// With it, the activity sits in its course section under its course-page title, moved once.
		publish();
		doc = load(file).doc;
		expect(["section", "title", "path"].map((f) => item(doc, f))).toEqual(["page-section-1", "Oznámení", "Úvod/Oznámení/index.md"]);
		// Its section moved along and now sits in the course section, found at the activity in the course note.
		expect(sectionRow(doc, "page-section-1")).toEqual(["moodle-section-136698", "Úvod/Oznámení", "IAL.md", "cm-712820"]);
		expect(fs.statSync(path.join(subject, "Úvod/Oznámení/index.md")).isFile()).toBe(true);
		expect(fs.existsSync(path.join(subject, "Additional sources"))).toBe(false);
		expect(entries(doc, "sections").some((t) => get(t, "title") === "Additional sources")).toBe(false);

		// The slide behind the FIT login is recorded and no longer offered for picking.
		const slide = artifactForUrl(doc, "extra:IAL", slides.href);
		expect(slide === undefined ? undefined : get(slide, "status")).toBe("login-required");
		expect(
			unresolvedLinks(file)
				.flatMap((n) => n.links)
				.every((l) => l.url !== slides.href && l.url !== forum.href),
		).toBe(true);

		// A repeat leaves the page where it is.
		publish();
		expect(item(load(file).doc, "path")).toBe("Úvod/Oznámení/index.md");
	});

	it("should_import_public_pages_and_files_then_refresh_without_overwriting_local_work", async () => {
		const server = await Server.start((origin) => [...site(origin, "first", "%PDF-1.4\nfirst"), ...site(origin, "second", "%PDF-1.4\nfirst")]);
		const subject = path.join(stage().root, "IAL");

		const first = await importSite(server, subject, "IAL");
		let doc = load(first.manifest).doc;
		expect(doc.root.str("title")).toBe("Formal Languages");
		const sections = entries(doc, "sections");
		expect(sections.length).toBe(1);
		expect(get(sections[0] as never, "id")).toBe("web-section-1");
		expect(get(sections[0] as never, "path")).toBe("web/Course site");
		expect(entries(doc, "items").map((t) => [get(t, "id"), get(t, "kind"), get(t, "path")])).toEqual([
			["web-file-1", "file", "web/Course site/files/l1.pdf"],
			["web-page-1", "note", "web/Course site/public/index.md"],
			["web-page-2", "note", "web/Course site/public/other.md"],
		]);
		expect(first.root_note).toBe("web/Course site/public/index.md");
		const index = path.join(subject, "web/Course site/public/index.md");
		const note = fs.readFileSync(index, "utf8");
		expect(note.startsWith(`# [Lectures](${server.url("/study/course/IAL/public/").href})`)).toBe(true);
		expect(note).toContain("first");
		expect(note, note).toContain("](../files/l1.pdf)");
		expect(note).toContain("](https://example.org/book)");
		expect(note).toContain(`](${server.url("/study/course/IAL/private/secret.pdf").href})`);
		expect(fs.readFileSync(path.join(subject, "web/Course site/files/l1.pdf"), "utf8")).toBe("%PDF-1.4\nfirst");
		expect(first.diagnostics.some((d) => d.code === "login-required")).toBe(true);
		expect(first.diagnostics.some((d) => d.code === "depth-limit")).toBe(true);

		fs.writeFileSync(index, "my notes");
		const loaded = load(first.manifest);
		rateTarget(loaded.doc, undefined, "web-page-1", 7);
		toggleTarget(loaded.doc, undefined, "web-page-1");
		replaceChecked(first.manifest, loaded.bytes, loaded.doc);

		const second = await importSite(server, subject, null);
		expect(fs.readFileSync(index, "utf8")).toBe("my notes");
		doc = load(second.manifest).doc;
		const page = entries(doc, "items").find((t) => get(t, "id") === "web-page-1");
		if (page === undefined) throw new Error("no web-page-1");
		expect(rating(page)).toBe(7n);
		expect(page.bool("done")).toBe(true);
		expect(contentCodes(second)).toEqual(["content-conflict"]);
		const updated = new Set(fs.readdirSync(path.join(subject, "web/Course site/public")).filter((n) => !n.startsWith(".")));
		expect(updated.has("index-2.md"), [...updated].join(",")).toBe(true);
		expect(fs.readFileSync(path.join(subject, "web/Course site/public/index-2.md"), "utf8")).toContain("second");
	});

	it("should_share_a_subject_with_a_moodle_import", async () => {
		const server = await Server.start((origin) => site(origin, "first", "%PDF-1.4\nx"));
		const subject = path.join(stage().root, "IAL");
		const course = ialCourse();
		await publishCourse(course, subject, { kind: "live", results: [] });
		const web = await importSite(server, subject, null);
		let doc = load(web.manifest).doc;
		expect(doc.root.table("moodle")?.str("source_id")).toBeDefined();
		expect(entries(doc, "items").some((t) => get(t, "id") === "web-page-1")).toBe(true);
		// A later Moodle refresh accepts the web-owned artifacts beside its own.
		await publishCourse(course, subject, { kind: "live", results: [] });
		doc = load(web.manifest).doc;
		expect(
			artifactForUrl(doc, `web:${server.url("/study/course/IAL/public/").href}`, server.url("/study/course/IAL/files/l1.pdf").href),
		).toBeDefined();
	});

	it("should_update_a_changed_page_file_on_refresh_and_keep_a_locally_edited_one", async () => {
		const server = await Server.start([
			lectures("one", ["a.pdf", "b.pdf"]),
			pdf("%PDF-1.4\na1"),
			pdf("%PDF-1.4\nb1"),
			lectures("one", ["a.pdf", "b.pdf"]),
			pdf("%PDF-1.4\na2"),
			pdf("%PDF-1.4\nb2"),
		]);
		const subject = await courseSubject();
		const page = server.url(LECTURES);
		await pick(server, subject, [page]);
		let doc = manifestDoc(subject);
		const a = field(doc, "extra-file-1", "path") as string;
		const b = field(doc, "extra-file-2", "path") as string;
		expect(a.endsWith("Lectures/a.pdf") && b.endsWith("Lectures/b.pdf"), `${a} ${b}`).toBe(true);
		expect(field(doc, "extra-file-1", "extra_parent")).toBe(page.href);
		fs.writeFileSync(path.join(subject, b), "%PDF-1.4\nmine");

		// Changed upstream bytes become a new version beside the old copy; a locally edited copy stays untouched.
		const report = await pick(server, subject, [page]);
		doc = manifestDoc(subject);
		const a2 = field(doc, "extra-file-1", "path") as string;
		const b2 = field(doc, "extra-file-2", "path") as string;
		expect([a2, b2]).toEqual([a.replace("a.pdf", "a-2.pdf"), b.replace("b.pdf", "b-2.pdf")]);
		const read = (p: string) => fs.readFileSync(path.join(subject, p), "utf8");
		expect(read(a2)).toBe("%PDF-1.4\na2");
		expect(read(a)).toBe("%PDF-1.4\na1");
		expect(read(b2)).toBe("%PDF-1.4\nb2");
		expect(read(b)).toBe("%PDF-1.4\nmine");
		expect(contentCodes(report)).toEqual(["content-updated", "content-conflict"]);
	});

	it("should_download_a_file_link_that_newly_appears_on_a_refreshed_page", async () => {
		const server = await Server.start([
			lectures("one", ["a.pdf"]),
			pdf("%PDF-1.4\na"),
			lectures("two", ["a.pdf", "c.pdf"]),
			pdf("%PDF-1.4\na"),
			pdf("%PDF-1.4\nc"),
		]);
		const subject = await courseSubject();
		const page = server.url(LECTURES);
		await pick(server, subject, [page]);
		expect(field(manifestDoc(subject), "extra-file-2", "path")).toBeUndefined();

		await refresh(server, subject);
		const doc = manifestDoc(subject);
		const p = field(doc, "extra-file-2", "path") as string;
		expect(p.endsWith("Lectures/c.pdf"), p).toBe(true);
		expect(fs.readFileSync(path.join(subject, p), "utf8")).toBe("%PDF-1.4\nc");
		expect(field(doc, "extra-file-2", "extra_parent")).toBe(page.href);
		expect(field(doc, "extra-file-2", "extra_folder")).toBe(p.slice(0, p.lastIndexOf("/")));
	});

	it("should_download_a_page_file_that_was_login_required_once_it_succeeds", async () => {
		const server = await Server.start((origin) => [
			lectures("one", ["a.pdf", "b.pdf"]),
			pdf("%PDF-1.4\na"),
			login(origin),
			lectures("one", ["a.pdf", "b.pdf"]),
			pdf("%PDF-1.4\na"),
			pdf("%PDF-1.4\nb"),
		]);
		const subject = await courseSubject();
		const bUrl = server.url("/study/course/IAL/files/b.pdf");
		await pick(server, subject, [server.url(LECTURES)]);
		let doc = manifestDoc(subject);
		let b = artifactForUrl(doc, "extra:IAL", bUrl.href);
		expect(b === undefined ? undefined : get(b, "status")).toBe("login-required");
		expect(field(doc, "extra-file-2", "path")).toBeUndefined();

		await refresh(server, subject);
		doc = manifestDoc(subject);
		// A downloaded file is `local` (its staged bytes are reused), like the page's other file.
		const a = artifactForUrl(doc, "extra:IAL", server.url("/study/course/IAL/files/a.pdf").href);
		b = artifactForUrl(doc, "extra:IAL", bUrl.href);
		if (a === undefined || b === undefined) throw new Error("missing artifacts");
		expect(get(a, "status")).toBe("local");
		expect(get(b, "status")).toBe("local");
		expect(get(b, "diagnostic")).toBeUndefined();
		const p = get(b, "path") as string;
		expect(fs.readFileSync(path.join(subject, p), "utf8")).toBe("%PDF-1.4\nb");
		expect(field(doc, "extra-file-2", "path")).toBe(p);
		expect(field(doc, "extra-file-2", "extra_parent")).toBeDefined();
		expect(
			unresolvedLinks(manifestPath(subject))
				.flatMap((n) => n.links)
				.every((l) => l.url !== bUrl.href),
		).toBe(true);
	});

	it("should_update_the_page_note_on_refresh_with_local_links_to_its_files", async () => {
		const server = await Server.start([lectures("first text", ["a.pdf"]), pdf("%PDF-1.4\na"), lectures("second text", ["a.pdf"]), pdf("%PDF-1.4\na")]);
		const subject = await courseSubject();
		await pick(server, subject, [server.url(LECTURES)]);
		await refresh(server, subject);
		const note = fs.readFileSync(path.join(subject, field(manifestDoc(subject), "extra-page-1", "path") as string), "utf8");
		expect(note.includes("second text") && !note.includes("first text"), note).toBe(true);
		expect(note, note).toContain("](a.pdf)");
		expect(note, note).not.toContain("/study/course/IAL/files/a.pdf");
	});

	it("should_report_every_page_file_as_a_progress_step", async () => {
		const FILES = 50;
		const names = Array.from({ length: FILES }, (_, n) => `f${String(n).padStart(2, "0")}.pdf`);
		const server = await Server.start((origin) => [
			lectures("one", names),
			...Array.from({ length: FILES - 1 }, (_, n) => pdf(`%PDF-1.4\n${n}`)),
			login(origin),
		]);
		const subject = await courseSubject();
		const { events } = await pickEvents(server, subject, [server.url(LECTURES)]);

		const files = events.filter((e) => e.event === "file");
		expect(files.length).toBe(FILES + 1);
		expect(files.slice(0, FILES).map((e) => e.title)).toEqual(names);
		expect(files.every((e) => e.phase === "files" && e.v === 1)).toBe(true);
		// The page itself is the last step; every step counts once.
		expect(files.map((e) => e.done)).toEqual(Array.from({ length: FILES + 1 }, (_, i) => i + 1));
		expect(files.every((e) => e.total === FILES + 1)).toBe(true);
		expect(files[FILES].source_id).toBe(server.url(LECTURES).href);
		expect(files[0].outcome).toBe("downloaded");
		expect(files[FILES - 1].outcome).toBe("failed");
		expect(files[FILES - 1].code).toBe("login-page");
		const counts = events.filter((e) => e.event === "count" && e.phase === "files");
		const last = counts.at(-1);
		expect([last.done, last.total]).toEqual([51, 51]);
		expect(counts.every((c) => c.done <= c.total)).toBe(true);
	});

	it("should_retire_a_picked_file_the_course_import_now_stores_unless_it_was_edited", async () => {
		const server = await Server.start([pdf("%PDF-1.4\nx")]);
		const subject = await courseSubject();
		const file = server.url("/study/course/IAL/files/slides.pdf");
		await pick(server, subject, [file]);
		const extra = field(manifestDoc(subject), "extra-file-1", "path") as string;
		expect(extra).toBe("Additional sources/slides.pdf");
		const owner = storeInCourse(subject, file, "Úvod/slides.pdf", "%PDF-1.4\nx");

		// A locally changed copy is kept as it is, and not fetched again (the server is out of replies).
		const none = await Server.start([]);
		fs.writeFileSync(path.join(subject, extra), "mine");
		await refresh(none, subject);
		let doc = manifestDoc(subject);
		expect(field(doc, "extra-file-1", "path")).toBe(extra);
		expect(fs.readFileSync(path.join(subject, extra), "utf8")).toBe("mine");
		expect(hasAdditionalSources(subject)).toBe(true);

		// Back at its baseline it duplicates the course item: both extra records and the file go.
		fs.writeFileSync(path.join(subject, extra), "%PDF-1.4\nx");
		await refresh(none, subject);
		doc = manifestDoc(subject);
		expect(field(doc, "extra-file-1", "id")).toBeUndefined();
		expect(artifactForUrl(doc, "extra:IAL", file.href)).toBeUndefined();
		expect(artifactForUrl(doc, owner, file.href)).toBeDefined();
		expect(fs.readFileSync(path.join(subject, "Úvod/slides.pdf"), "utf8")).toBe("%PDF-1.4\nx");
		expect(hasAdditionalSources(subject)).toBe(false);
	});

	it("should_keep_a_duplicate_pick_that_has_progress", async () => {
		const server = await Server.start([pdf("%PDF-1.4\nx")]);
		const subject = await courseSubject();
		const file = server.url("/study/course/IAL/files/slides.pdf");
		await pick(server, subject, [file]);
		storeInCourse(subject, file, "Úvod/slides.pdf", "%PDF-1.4\nx");
		const mp = manifestPath(subject);
		const { doc: edited, bytes } = load(mp);
		toggleTarget(edited, undefined, "extra-file-1");
		replaceChecked(mp, bytes, edited);

		await refresh(await Server.start([]), subject);
		const doc = manifestDoc(subject);
		expect(fs.statSync(path.join(subject, field(doc, "extra-file-1", "path") as string)).isFile()).toBe(true);
		expect(artifactForUrl(doc, "extra:IAL", file.href)).toBeDefined();
		expect(hasAdditionalSources(subject)).toBe(true);
	});

	it("should_place_a_plain_root_note_link_in_its_section", async () => {
		const server = await Server.start([pdf("%PDF-1.4\nx"), pdf("%PDF-1.4\nx")]);
		const subject = await courseSubject();
		const file = server.url("/study/course/IAL/files/direct.pdf");
		await pick(server, subject, [file]);
		expect(field(manifestDoc(subject), "extra-file-1", "path")).toBe("Additional sources/direct.pdf");

		// The root note now links the file inside the block of the section "Úvod".
		const root = path.join(subject, "IAL.md");
		let text = "";
		for (const line of fs.readFileSync(root, "utf8").split(/\r?\n/).slice(0, -1)) {
			text += `${line}\n`;
			if (line.trim().startsWith('<a id="section-136698"')) text += `[Direct](${file.href})\n`;
		}
		expect(text).toContain(`[Direct](${file.href})`);
		fs.writeFileSync(root, text);

		await pick(server, subject, [file]);
		const doc = manifestDoc(subject);
		expect(field(doc, "extra-file-1", "section")).toBe("moodle-section-136698");
		expect(field(doc, "extra-file-1", "path")).toBe("Úvod/direct.pdf");
		expect(fs.statSync(path.join(subject, "Úvod/direct.pdf")).isFile()).toBe(true);
		expect(entries(doc, "sections").some((t) => get(t, "title") === "Additional sources")).toBe(false);
		// The moved file takes its baselines along, so the old folder is gone.
		expect(fs.existsSync(path.join(subject, "Additional sources"))).toBe(false);
		const baselines = (doc.root.aot("artifacts") ?? [])
			.filter((a) => get(a, "path") === "Úvod/direct.pdf")
			.flatMap((a) => a.aot("versions") ?? [])
			.flatMap((v) => ["source_baseline", "rendered_baseline"].map((k) => get(v, k) as string));
		expect(baselines.length).not.toBe(0);
		for (const b of baselines) expect(b.startsWith("Úvod/") && fs.statSync(path.join(subject, b)).isFile(), b).toBe(true);
	});

	it("should_require_a_code_for_a_new_subject_and_refuse_moodle_urls", async () => {
		const out = stage();
		expect(() => subjectManifest(path.join(out.root, "new"), null, "t")).toThrow("--code");
		const error = await run(["https://moodle.vut.cz/course/view.php?id=1"], path.join(out.root, "new"), "IAL", null, LIMITS, new RecordingSink()).then(
			() => "",
			(e: unknown) => (e as Error).message,
		);
		expect(error).toContain("import-moodle");
	});
});
