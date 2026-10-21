// Port of the pure readers of `src/import/moodle.rs`. Errors are thrown as `Error(code)` like Rust's
// `Err(String)`. `readSavedCourse` reads (never writes) the saved collection on disk.

import * as fs from "node:fs";
import { ioMessage, isCode, rustJoin, safePath } from "../storage/workspace";
import { attr, classes, type DNode, innerHtml, parseDocument, parseHtmlFragment, select, selectFirst, text } from "./dom";
import type { Activity, ActivityKind, Course, Diagnostic, FileReference, Section, Source } from "./model";
import { byteCompare, byteLen, fromUtf8, hasControl, isAsciiDigits, lastSegment, rsplitOnce, splitWhitespace, trimMatches } from "../shared/text";
import { cleanUrl, endpointId, hrefOf, originOf, parseUrl, pathOf, sameOrigin, urlKey } from "../shared/url";

export { cleanUrl, endpointId, urlKey } from "../shared/url";

const PAGE_LIMIT = 10 * 1024 * 1024;

function body(doc: DNode): DNode | undefined {
	return selectFirst(doc, "body");
}

function marker(doc: DNode, prefix: string): string | undefined {
	const b = body(doc);
	if (b === undefined) return undefined;
	for (const c of classes(b)) {
		if (!c.startsWith(prefix)) continue;
		const n = c.slice(prefix.length);
		if (n !== "" && isAsciiDigits(n)) return n;
	}
	return undefined;
}

function invalid(doc: DNode): boolean {
	return selectFirst(doc, ".loginform, form[action*='/login/'], .errorbox, #page-error") !== undefined;
}

/** `moodle::resource_download_url`. */
export function resourceDownloadUrl(html: string, sourceUrl: string): string {
	const { doc } = parseDocument(html);
	if (invalid(doc)) throw new Error("login-or-error-page");
	const source = parseUrl(sourceUrl);
	const module = endpointId(sourceUrl, "/mod/resource/view.php");
	if (source === undefined || module === undefined) throw new Error("unexpected-html");
	if (marker(doc, "cmid-") !== module || attr(body(doc) as DNode, "id") !== "page-mod-resource-view") throw new Error("unexpected-html");
	const links = new Set<string>();
	for (const a of select(doc, "#region-main .resourceworkaround a[href]")) {
		const u = cleanUrl(sourceUrl, attr(a, "href") as string);
		if (u !== undefined) links.add(u);
	}
	if (links.size !== 1) throw new Error("unexpected-html");
	const url = parseUrl([...links][0] as string);
	if (url === undefined) throw new Error("unexpected-html");
	if (!sameOrigin(url, source) || (url.pathname !== "/pluginfile.php" && !url.pathname.startsWith("/pluginfile.php/"))) throw new Error("unexpected-html");
	return hrefOf(url);
}

/** Moodle 4.5 subsections: a section owns only activities directly under it. */
function directActivity(activity: DNode, section: DNode): boolean {
	if (classes(activity).includes("modtype_subsection")) return false;
	for (let p = activity.parent; p !== null; p = p.parent) {
		if (p.kind === "element" && attr(p, "data-for") === "section") return p === section;
	}
	return false;
}

function numeric(el: DNode, name: string): string {
	const n = attr(el, name);
	if (n === undefined) throw new Error("missing Moodle source ID");
	if (!isAsciiDigits(n)) throw new Error("invalid Moodle source ID");
	return n;
}

const FILE_EXTENSIONS = new Set(
	"pdf webm ogg wav mpg mkv ppt pptx zip tar gz txt c h png jpg jpeg svg mp4 mp3 doc docx xls xlsx".split(" "),
);

function filesFrom(owner: Source, base: string, html: string): FileReference[] {
	const { doc } = parseHtmlFragment(html);
	const seen = new Set<string>();
	const out: FileReference[] = [];
	for (const a of select(doc, "a[href], img[src], video[src], audio[src], source[src], object[data]")) {
		const href = attr(a, "href") ?? attr(a, "src") ?? attr(a, "data");
		if (href === undefined) continue;
		const url = cleanUrl(base, href);
		if (url === undefined) continue;
		const parsed = parseUrl(url);
		if (parsed === undefined) continue;
		const path = pathOf(parsed);
		const last = path.slice(path.lastIndexOf("/") + 1);
		const ext = rsplitOnce(last, ".")?.[1].replace(/[A-Z]/g, (c) => c.toLowerCase());
		if (path.includes("/theme/image.php")) continue;
		if (
			!path.includes("pluginfile.php") &&
			!path.startsWith("/mod/resource/view.php") &&
			attr(a, "download") === undefined &&
			!["video", "audio", "source", "object"].includes(a.name) &&
			!(ext !== undefined && FILE_EXTENSIONS.has(ext))
		)
			continue;
		const key = urlKey(url);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ source: { id: `${owner.id}:file:${key}`, url }, owner_id: owner.id, label: text(a) });
	}
	return out;
}

function files(activity: Activity, html: string): FileReference[] {
	return filesFrom(activity.source, activity.source.url, html);
}

function diagnostic(source: string, code: string): Diagnostic {
	return { source_id: source, code, message: code.replaceAll("-", " ") };
}

export function reconcileDirectFiles(course: Course): void {
	const seen = new Set<string>();
	const direct = new Map<string, FileReference[]>();
	const owners = new Map<string, Set<string>>();
	for (const a of course.sections.flatMap((s) => s.activities)) {
		for (const f of a.files) {
			const key = urlKey(f.source.url);
			let set = owners.get(key);
			if (set === undefined) {
				set = new Set();
				owners.set(key, set);
			}
			set.add(a.source.id);
		}
	}
	course.diagnostics = course.diagnostics.filter((d) => d.code !== "ambiguous-summary-owner");
	for (const s of course.sections) {
		const list: FileReference[] = [];
		for (const f of filesFrom(course.source, s.source.url, s.summary_html)) {
			const key = urlKey(f.source.url);
			if (seen.has(key)) continue;
			seen.add(key);
			const o = owners.get(key);
			if (o !== undefined) {
				if (o.size > 1) course.diagnostics.push(diagnostic(f.source.id, "ambiguous-summary-owner"));
				continue;
			}
			list.push(f);
		}
		if (list.length > 0) direct.set(s.source.id, list);
	}
	course.direct_files = direct;
}

function typeMatches(kind: ActivityKind, path: string): boolean {
	switch (kind) {
		case "folder":
			return path === "/mod/folder/view.php";
		case "assignment":
			return path === "/mod/folder/view.php" || path === "/mod/assign/view.php";
		case "page":
			return path === "/mod/page/view.php";
		case "resource":
			return path === "/mod/resource/view.php";
		default:
			return false;
	}
}

function titleCode(title: string): string | undefined {
	const split = rsplitOnce(title, "(");
	if (split === undefined || !split[1].endsWith(")")) return undefined;
	const first = splitWhitespace(split[1].slice(0, -1))[0];
	return first !== undefined && isCode(first) ? first : undefined;
}

/** `read_course_html`. */
export function readCourseHtml(html: string, sourceUrl: string, code: string | null): Course {
	if (byteLen(html) > PAGE_LIMIT) throw new Error("page-limit");
	return readCourseDoc(parseDocument(html).doc, sourceUrl, code);
}

function readCourseDoc(doc: DNode, base: string, codeOverride: string | null): Course {
	if (invalid(doc)) throw new Error("login-or-error-page");
	const id = marker(doc, "course-");
	if (id === undefined) throw new Error("missing-course-context");
	if (endpointId(base, "/course/view.php") !== id) throw new Error("foreign-course");
	const heading = selectFirst(doc, ".page-header-headings h1");
	if (heading === undefined) throw new Error("missing course heading");
	const title = text(heading);
	if (selectFirst(doc, ".course-content [data-for='section']") === undefined) throw new Error("saved page has no course sections");
	const found = titleCode(title);
	let code: string;
	if (found !== undefined && codeOverride !== null && found !== codeOverride) throw new Error("--code conflicts with course title");
	else if (found !== undefined) code = found;
	else if (codeOverride !== null) code = codeOverride;
	else throw new Error("unrecognized course code; supply --code");
	if (!isCode(code)) throw new Error("code must be uppercase ASCII letters and digits");
	const baseUrl = parseUrl(base);
	if (baseUrl === undefined) throw new Error("relative URL without a base");
	const origin = originOf(baseUrl) ?? "null";
	const course: Course = {
		source: { id: `moodle:${origin}:course:${id}`, url: `${origin}/course/view.php?id=${id}` },
		code,
		title,
		input_dir: null,
		direct_files: new Map(),
		sections: [],
		diagnostics: [],
	};
	const sectionIds = new Set<string>();
	const activityIds = new Set<string>();
	for (const s of select(doc, ".course-content [data-for='section']")) {
		const sid = numeric(s, "data-id");
		if (sectionIds.has(sid)) continue;
		sectionIds.add(sid);
		let sectionTitle = attr(s, "data-sectionname");
		if (sectionTitle === undefined) {
			const named = selectFirst(s, ".sectionname");
			if (named !== undefined) sectionTitle = text(named);
		}
		if (sectionTitle === undefined) throw new Error("missing section title");
		const summary = selectFirst(s, ".summarytext");
		const section: Section = {
			source: { id: `${course.source.id}:section:${sid}`, url: `${origin}/course/section.php?id=${sid}` },
			title: sectionTitle,
			summary_html: summary === undefined ? "" : innerHtml(summary),
			capture_dir: null,
			activities: [],
		};
		for (const a of select(s, "li.activity[data-id]")) {
			if (!directActivity(a, s)) continue;
			const aid = numeric(a, "data-id");
			if (activityIds.has(aid)) continue;
			activityIds.add(aid);
			const cls = attr(a, "class") ?? "";
			const named = selectFirst(a, "[data-activityname]");
			const activityTitle = named === undefined ? undefined : attr(named, "data-activityname");
			if (activityTitle === undefined) throw new Error("missing activity title");
			const alt = selectFirst(a, ".activity-altcontent");
			const inline = alt === undefined ? "" : innerHtml(alt);
			const anchor = selectFirst(a, ".activityname a[href]");
			const href = anchor === undefined ? undefined : attr(anchor, "href");
			const url = (href === undefined ? undefined : cleanUrl(base, href)) ?? `${course.source.url}#module-${aid}`;
			const parsed = parseUrl(url);
			if (parsed === undefined) throw new Error("invalid activity URL");
			const sameSite = originOf(parsed) === origin && originOf(parsed) !== null;
			if (sameSite && parsed.pathname.startsWith("/mod/") && parsed.pathname.endsWith("/view.php") && endpointId(url, parsed.pathname) !== aid) {
				throw new Error("module-id-mismatch");
			}
			let kind: ActivityKind;
			if (cls.includes("modtype_label")) kind = "label";
			else if (!sameSite || !parsed.pathname.startsWith("/mod/")) kind = "link-only";
			else if (cls.includes("modtype_assign") || (cls.includes("modtype_folder") && activityTitle.toLowerCase().includes("zadání"))) kind = "assignment";
			else if (cls.includes("modtype_folder")) kind = "folder";
			else if (cls.includes("modtype_page")) kind = "page";
			else if (cls.includes("modtype_resource")) kind = "resource";
			else kind = "link-only";
			const activity: Activity = {
				source: { id: `${course.source.id}:cm:${aid}`, url },
				title: activityTitle,
				kind,
				inline_html: inline,
				detail_html: null,
				capture: null,
				files: [],
			};
			if (kind !== "label" && kind !== "link-only" && !typeMatches(kind, parsed.pathname)) throw new Error("invalid-activity-type");
			activity.files = files(activity, activity.inline_html);
			if (kind === "link-only") {
				const frag = `<a href="${activity.source.url.replaceAll("&", "&amp;")}"></a>`;
				for (const f of filesFrom(activity.source, activity.source.url, frag)) {
					f.label = activity.title;
					if (!activity.files.some((old) => old.source.id === f.source.id)) activity.files.push(f);
				}
			}
			if (kind === "resource") {
				activity.files.push({ source: { ...activity.source }, owner_id: activity.source.id, label: activity.title });
			}
			section.activities.push(activity);
		}
		course.sections.push(section);
	}
	reconcileDirectFiles(course);
	return course;
}

/** `apply_activity_html`: merges an activity page into its course (atomically). */
export function applyActivityHtml(course: Course, sourceUrl: string, html: string): void {
	if (byteLen(html) > PAGE_LIMIT) throw new Error("page-limit");
	applyActivityDoc(course, sourceUrl, parseDocument(html).doc);
}

function applyActivityDoc(course: Course, sourceUrl: string, doc: DNode): void {
	if (invalid(doc)) throw new Error("login-or-error-page");
	const courseId = lastSegment(course.source.id);
	const cid = marker(doc, "course-");
	if (cid === undefined) throw new Error("missing-course-context");
	if (cid !== courseId) throw new Error("foreign-course");
	const key = urlKey(sourceUrl);
	const activity = course.sections.flatMap((s) => s.activities).find((a) => urlKey(a.source.url) === key);
	if (activity === undefined) throw new Error("unknown-module");
	const parsed = parseUrl(sourceUrl);
	if (parsed === undefined) throw new Error("unknown-module");
	if (!typeMatches(activity.kind, parsed.pathname)) throw new Error("invalid-activity-type");
	const module = endpointId(sourceUrl, parsed.pathname);
	if (module === undefined) throw new Error("unknown-module");
	if (lastSegment(activity.source.id) !== module || marker(doc, "cmid-") !== module) throw new Error("module-id-mismatch");
	const expected = `page-${trimEndMatchesStr(trimMatches(pathOf(parsed), "/").replaceAll("/", "-"), ".php")}`;
	const b = body(doc);
	const bodyId = (b === undefined ? undefined : attr(b, "id")) ?? "";
	if (bodyId !== expected) throw new Error("invalid-activity-type");
	const intro = selectFirst(doc, "#region-main #intro.activity-description, #region-main .assignintro");
	let detail = intro === undefined ? "" : innerHtml(intro);
	if (parsed.pathname !== "/mod/assign/view.php") {
		for (const main of select(doc, "#region-main [role='main']")) detail += innerHtml(main);
	}
	for (const f of files(activity, detail)) {
		if (!activity.files.some((old) => old.source.id === f.source.id)) activity.files.push(f);
	}
	activity.detail_html = detail;
	reconcileDirectFiles(course);
}

/** `str::trim_end_matches(pattern)` for a string pattern (repeated suffix removal). */
function trimEndMatchesStr(s: string, suffix: string): string {
	let out = s;
	while (suffix !== "" && out.endsWith(suffix)) out = out.slice(0, -suffix.length);
	return out;
}

/** `apply_section_html`: replaces a section's summary and inline activity content (atomically). */
export function applySectionHtml(course: Course, sourceUrl: string, html: string): void {
	if (byteLen(html) > PAGE_LIMIT) throw new Error("page-limit");
	const { doc } = parseDocument(html);
	if (invalid(doc)) throw new Error("login-or-error-page");
	const id = endpointId(sourceUrl, "/course/section.php");
	if (id === undefined) throw new Error("unknown-section");
	const root = parseUrl(course.source.url);
	if (root === undefined) throw new Error("foreign-course");
	const url = parseUrl(sourceUrl);
	if (url === undefined) throw new Error("unknown-section");
	if (!sameOrigin(url, root) || marker(doc, "course-") !== lastSegment(course.source.id)) throw new Error("foreign-course");
	const index = course.sections.findIndex((s) => s.source.id.endsWith(`:section:${id}`));
	if (index < 0) throw new Error("unknown-section");
	const section = structuredClone(course.sections[index] as Section);
	const el = select(doc, ".course-content [data-for='section']").find((s) => attr(s, "data-id") === id);
	if (el === undefined) throw new Error("unknown-section");
	const summary = selectFirst(el, ".summarytext");
	if (summary !== undefined) section.summary_html = innerHtml(summary);
	for (const n of select(el, "li.activity[data-id]")) {
		if (!directActivity(n, el)) continue;
		const aid = numeric(n, "data-id");
		const a = section.activities.find((x) => x.source.id.endsWith(`:cm:${aid}`));
		if (a === undefined) throw new Error("unknown-module");
		if (a.kind !== "label") {
			const anchor = selectFirst(n, ".activityname a[href]");
			if (anchor === undefined) throw new Error("module-id-mismatch");
			const href = cleanUrl(sourceUrl, attr(anchor, "href") as string);
			if (href === undefined) throw new Error("module-id-mismatch");
			const parsed = parseUrl(href);
			if (parsed === undefined) throw new Error("module-id-mismatch");
			if (
				urlKey(href) !== urlKey(a.source.url) ||
				(a.kind !== "link-only" && (!sameOrigin(parsed, root) || endpointId(href, parsed.pathname) !== aid || !typeMatches(a.kind, parsed.pathname)))
			) {
				throw new Error("module-id-mismatch");
			}
		}
		const content = selectFirst(n, ".activity-altcontent");
		if (content !== undefined) {
			a.inline_html = innerHtml(content);
			for (const f of files(a, a.inline_html)) {
				if (!a.files.some((old) => old.source.id === f.source.id)) a.files.push(f);
			}
		}
	}
	course.sections[index] = section;
	reconcileDirectFiles(course);
}

export interface EnrolledCourse {
	url: string;
	title: string;
	code: string | null;
}
export interface MoodleTerm {
	title: string;
	courses: EnrolledCourse[];
}

const dropControls = (s: string) => [...s].filter((c) => !hasControl(c)).join("");

/** `read_frontpage`: enrolled courses grouped by term. */
export function readFrontpage(html: string, sourceUrl: string): MoodleTerm[] {
	if (byteLen(html) > PAGE_LIMIT) throw new Error("page-limit");
	const base = parseUrl(sourceUrl);
	if (base === undefined) throw new Error("invalid-frontpage-source");
	if (base.pathname !== "/local/customfrontpage/index.php" || cleanUrl(sourceUrl, sourceUrl) === undefined) throw new Error("invalid-frontpage-source");
	const { doc } = parseDocument(html);
	if (invalid(doc)) throw new Error("login-or-error-page");
	const root = selectFirst(doc, "#customfrontpage");
	if (root === undefined) throw new Error("missing-customfrontpage");
	const terms: MoodleTerm[] = [];
	for (const group of select(root, "div.collapse[id^='collapse-']")) {
		const id = attr(group, "id") as string;
		const controller = select(root, "a[aria-controls], a[href]").find((a) => attr(a, "aria-controls") === id || attr(a, "href") === `#${id}`);
		const h4 = controller === undefined ? undefined : selectFirst(controller, "h4");
		const title = dropControls(h4 === undefined ? id : text(h4));
		const seen = new Set<string>();
		const courses: EnrolledCourse[] = [];
		for (const card of select(group, ".course-card .course-title a[href]")) {
			const url = cleanUrl(sourceUrl, attr(card, "href") as string);
			if (url === undefined) continue;
			const parsed = parseUrl(url);
			if (parsed === undefined) throw new Error("invalid-course-url");
			if (!sameOrigin(parsed, base) || endpointId(url, "/course/view.php") === undefined) continue;
			const key = urlKey(url);
			if (seen.has(key)) continue;
			seen.add(key);
			const courseTitle = dropControls(text(card));
			courses.push({ url, title: courseTitle, code: titleCode(courseTitle) ?? null });
		}
		if (courses.length > 0) terms.push({ title, courses });
	}
	if (terms.length === 0) throw new Error("no-enrolled-courses");
	return terms;
}

// ---------- saved collection (reads only) ----------

function readHtml(path: string): DNode {
	safePath(path);
	let bytes: Buffer;
	try {
		const fd = fs.openSync(path, "r");
		try {
			const buf = Buffer.alloc(PAGE_LIMIT + 1);
			let total = 0;
			for (;;) {
				const n = fs.readSync(fd, buf, total, buf.length - total, null);
				if (n === 0 || total + n >= buf.length) {
					total += n;
					break;
				}
				total += n;
			}
			bytes = buf.subarray(0, total);
		} finally {
			fs.closeSync(fd);
		}
	} catch (error) {
		throw new Error(`${path}: ${ioMessage(error)}`);
	}
	if (bytes.length > PAGE_LIMIT) throw new Error("saved HTML exceeds 10 MiB");
	const text = fromUtf8(bytes);
	if (text === undefined) throw new Error("saved HTML must be UTF-8");
	return parseDocument(text).doc;
}

function extension(name: string): string | undefined {
	if (name === "..") return undefined;
	const i = name.lastIndexOf(".");
	if (i <= 0) return undefined;
	return name.slice(i + 1);
}

function scan(dir: string, paths: string[], entries: { n: number }): void {
	let names: string[];
	try {
		names = fs.readdirSync(dir).sort(byteCompare);
	} catch (error) {
		throw new Error(ioMessage(error));
	}
	for (const name of names) {
		entries.n += 1;
		if (entries.n > 10000) throw new Error("saved collection exceeds 10000 entries");
		const path = rustJoin(dir, name);
		let meta: fs.Stats;
		try {
			meta = fs.lstatSync(path);
		} catch (error) {
			throw new Error(ioMessage(error));
		}
		const ext = extension(name)?.toLowerCase();
		if (meta.isDirectory()) scan(path, paths, entries);
		else if (meta.isFile() && (ext === "html" || ext === "htm")) {
			paths.push(path);
			if (paths.length > 100) throw new Error("saved collection exceeds 100 HTML captures");
		}
	}
}

function parentDir(p: string): string {
	const i = p.lastIndexOf("/");
	return i <= 0 ? "/" : p.slice(0, i);
}

/** `read_saved_course`: the saved course page and its sibling captures. */
export function readSavedCourse(htmlPath: string, codeOverride: string | null): Course {
	safePath(htmlPath);
	let html: string;
	try {
		html = fs.realpathSync.native(htmlPath);
	} catch (error) {
		throw new Error(ioMessage(error));
	}
	const doc = readHtml(html);
	if (invalid(doc)) throw new Error("saved page is a Moodle login/error page");
	const id = marker(doc, "course-");
	if (id === undefined) throw new Error("missing Moodle course context");
	let base: string | undefined;
	for (const a of select(doc, "a[href]")) {
		const u = cleanUrl("https://moodle.vut.cz/", attr(a, "href") as string);
		if (u === undefined) continue;
		const p = parseUrl(u);
		if (p !== undefined && p.pathname === "/course/view.php" && [...p.searchParams].some(([k, v]) => k === "id" && v === id)) {
			base = u;
			break;
		}
	}
	if (base === undefined) throw new Error("missing selected course URL");
	const course = readCourseDoc(doc, base, codeOverride);
	const inputDir = parentDir(html);
	course.input_dir = inputDir;
	const activityIds = new Set(course.sections.flatMap((s) => s.activities).map((a) => lastSegment(a.source.id)));
	const paths: string[] = [];
	scan(inputDir, paths, { n: 0 });
	const captures = new Map<string, [string, DNode][]>();
	for (const path of paths) {
		if (path === html) continue;
		let d: DNode | undefined;
		try {
			d = readHtml(path);
		} catch {
			d = undefined;
		}
		if (d === undefined || invalid(d)) {
			course.diagnostics.push(diagnostic(course.source.id, "invalid-capture"));
			continue;
		}
		const cmid = marker(d, "cmid-");
		if (cmid !== undefined) {
			const c = marker(d, "course-");
			const code =
				c === undefined ? "missing-course-context" : c !== id ? "foreign-course" : !activityIds.has(cmid) ? "unknown-module" : undefined;
			if (code !== undefined) {
				course.diagnostics.push(diagnostic(course.source.id, code));
				continue;
			}
			const list = captures.get(cmid) ?? [];
			list.push([path, d]);
			captures.set(cmid, list);
		} else if (marker(d, "course-") === id) {
			for (const s of select(d, ".course-content [data-for='section'][data-id]")) {
				const section = course.sections.find((x) => x.source.id.endsWith(`:section:${attr(s, "data-id")}`));
				if (section !== undefined) section.capture_dir = parentDir(path);
			}
		}
	}
	const modules = course.sections
		.flatMap((s) => s.activities)
		.filter((a) => a.kind !== "link-only" && a.kind !== "label")
		.map((a) => [lastSegment(a.source.id), a.source.url] as const);
	for (const [cmid, url] of modules) {
		const matching = captures.get(cmid);
		if (matching === undefined) continue;
		captures.delete(cmid);
		if (matching.length !== 1) {
			course.diagnostics.push(diagnostic(`${course.source.id}:cm:${cmid}`, "ambiguous-capture"));
			continue;
		}
		const [path, d] = matching[0] as [string, DNode];
		try {
			applyActivityDoc(course, url, d);
		} catch (error) {
			const message = (error as Error).message;
			const code = message === "foreign-course" || message === "module-id-mismatch" ? message : "invalid-activity-type";
			course.diagnostics.push(diagnostic(url, code));
			continue;
		}
		for (const a of course.sections.flatMap((s) => s.activities)) if (a.source.url === url) a.capture = path;
	}
	reconcileDirectFiles(course);
	return course;
}
