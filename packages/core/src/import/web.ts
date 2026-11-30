// Port of `src/import/web.rs`: public course pages outside Moodle (one entered URL starts a same-site crawl) and
// the links the user picks from imported notes ("Import more"), recorded as additional sources and re-fetched by
// later imports. Everything goes through the same artifact reconciliation as Moodle imports, so refresh never
// overwrites a locally edited note or file, its rating or completion.

import * as fs from "node:fs";
import * as os from "node:os";
import { CookieJar } from "tough-cookie";
import { LiveError, type Limits } from "../net/errors";
import { MoodleSession, type StagedFile } from "../net/http";
import { OwnedStage, sweepDeadSessions } from "../net/stage";
import { byteCompare, isWhitespace, lines, rsplitOnce, trim, trimEndMatches, trimStartMatches } from "../shared/text";
import { decodeSegment, hrefOf, parseUrl, pathOf, queryPairs, sameOrigin } from "../shared/url";
import { activityAllowed, hostAllowed } from "../shared/whitelist";
import { relativeFile } from "../storage/discovery";
import {
	addArtifactAlias,
	type ArtifactInput,
	artifactForUrl,
	assessArtifact,
	COMPLETE,
	get,
	type PublishedArtifact,
	publishAssessedArtifact,
	publishesLocalChange,
	readRegular,
	recordFailure,
	recordLocalUpdate,
	retireUnchanged,
	selectArtifactPath,
	set,
	stemAndExt,
	upsertSection,
	upsertWork,
	validateMetadata,
} from "../storage/import";
import { entries, field, load, newSubject, publishNew, replaceChecked } from "../storage/manifest";
import { refreshProgress } from "../storage/progress";
import { absolute } from "../storage/subjects";
import { checkCode, ensureDir, ioMessage, isCode, rustJoin, safePath } from "../storage/workspace";
import type { Table, TomlDocument } from "../toml/document";
import { attr, innerHtml, parseDocument, select, selectFirst, text as nodeText } from "./dom";
import { interruptible, noticeOrFail, transportReference } from "./live";
import { fileNameOfUrl, fragment } from "./markdown";
import type { Course, Diagnostic, FileReference, LinkMap, Section, Source } from "./model";
import { cleanUrl, urlKey } from "./moodle";
import { artifactLinks, type ImportReport, name, setWorkPath } from "./saved";
import { countEvent, fileEvent, type LiveSink, phaseEvent } from "./sink";

export { artifactLinks };

const PAGE_BUDGET = 100;
const PAGE_EXTENSIONS = ["php", "html", "htm", "shtml", "xhtml", "asp", "aspx", "jsp", "cgi"];
const NOTE_LIMIT = 4 * 1024 * 1024;
const EXTRA_SECTION = "Additional sources";
/** `source_id` infix of a picked page's own section: `extra:<CODE>::page-section:<page url>`. */
const PAGE_SECTION = "::page-section:";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

function asLive(error: unknown): LiveError {
	if (error instanceof LiveError) return error;
	throw error;
}
function isFile(path: string): boolean {
	try {
		return fs.statSync(path).isFile();
	} catch {
		return false;
	}
}
function isDir(path: string): boolean {
	try {
		return fs.statSync(path).isDirectory();
	} catch {
		return false;
	}
}
function exists(path: string): boolean {
	try {
		fs.statSync(path);
		return true;
	} catch {
		return false;
	}
}
/** `discovery::relative_file(..).is_ok_and(|f| f.is_file())`. */
function relativeIsFile(destination: string, path: string): boolean {
	try {
		return isFile(relativeFile(destination, path));
	} catch {
		return false;
	}
}
function diagnostic(source: string, code: string, text: string): Diagnostic {
	return { source_id: source, code, message: text };
}
/** `rsplit_once('/')` directory part, `""` without a slash. */
const dirOf = (p: string): string => rsplitOnce(p, "/")?.[0] ?? "";
const baseOf = (p: string): string => rsplitOnce(p, "/")?.[1] ?? p;
/** `url.set_fragment(None)`. */
function withoutFragment(url: URL): URL {
	url.hash = "";
	if (url.href.endsWith("#")) url.href = url.href.slice(0, -1);
	return url;
}

export class WebTarget {
	constructor(
		readonly url: URL,
		/** Path prefix that keeps the crawl on this course's site. */
		readonly scope: string,
	) {}

	contains(url: URL): boolean {
		return sameOrigin(url, this.url) && pathOf(url).startsWith(this.scope);
	}

	sourceId(): string {
		return `web:${hrefOf(this.url)}`;
	}
}

/**
 * Validates an entered public URL. FIT course pages (`/study/course/<CODE>/...`) are scoped to the whole course
 * directory; other sites to the entered directory.
 */
export function webTarget(input: string): WebTarget {
	const fail = () => new Error(`web: invalid-url: ${input}`);
	const cleaned = cleanUrl(input, input);
	if (cleaned === undefined) throw fail();
	const url = parseUrl(cleaned);
	if (url === undefined || url.hostname === "") throw fail();
	if (url.hostname === "moodle.vut.cz") throw new Error("web: moodle-url; use import-moodle for Moodle courses");
	withoutFragment(url);
	const path = pathOf(url);
	const segments = path.split("/");
	const scope =
		segments.length > 4 && segments[1] === "study" && segments[2] === "course" && segments[3] !== ""
			? `/study/course/${segments[3]}/`
			: path.slice(0, path.lastIndexOf("/") + 1);
	return new WebTarget(url, scope);
}

export function isPage(url: URL): boolean {
	const path = pathOf(url);
	const last = path.slice(path.lastIndexOf("/") + 1);
	const split = rsplitOnce(last, ".");
	return split === undefined || PAGE_EXTENSIONS.includes(asciiLower(split[1]));
}

export interface Page {
	/** Requested URL: the stable identity of the page. */
	url: string;
	/** Final URL after redirects: the base for relative links. */
	base: string;
	title: string;
	document_title: string | null;
	heading: string | null;
	content: string;
}

export interface Crawl {
	pages: Page[];
	files: string[];
	diagnostics: Diagnostic[];
	truncated: boolean;
}

/** Last path segment of a server directory listing titled `Index of /path/` (Apache, nginx); null otherwise. */
function listingName(title: string | null): string | null {
	const m = title === null ? null : /^Index of (\/\S*)$/.exec(title.trim());
	const last = m?.[1]?.split("/").filter((s) => s !== "").at(-1);
	return last === undefined ? null : (decodeSegment(last) ?? last);
}

/** A server directory listing: picking it keeps its files as links instead of downloading every one. */
export function isDirectoryListing(page: Page): boolean {
	return listingName(page.document_title ?? page.heading) !== null;
}

export function readPage(url: string, base: string, html: string): [Page, string[]] {
	const { doc } = parseDocument(html);
	const first = (css: string): string | null => {
		const el = selectFirst(doc, css);
		if (el === undefined) return null;
		const t = nodeText(el);
		return t === "" ? null : t;
	};
	const heading = first("h1");
	let main: ReturnType<typeof selectFirst>;
	for (const css of ["#content", "main", "[role='main']", "article", "#main", "body"]) {
		main = selectFirst(doc, css);
		if (main !== undefined) break;
	}
	// Shared site titles repeat on every page; the content's own heading tells pages apart.
	let contentHeading: string | null = null;
	if (main !== undefined) {
		const h = selectFirst(main, "h1, h2");
		if (h !== undefined && nodeText(h) !== "") contentHeading = nodeText(h);
	}
	const documentTitle = first("title");
	const title = listingName(documentTitle ?? heading) ?? contentHeading ?? documentTitle ?? heading ?? url;
	const links: string[] = [];
	for (const a of select(doc, "a[href]")) {
		const href = attr(a, "href");
		const cleaned = href === undefined ? undefined : cleanUrl(base, href);
		if (cleaned !== undefined) links.push(cleaned);
	}
	return [{ url, base, title, document_title: documentTitle, heading, content: main === undefined ? "" : innerHtml(main) }, links];
}

/** Breadth-first crawl of in-scope pages up to `limits.depth`; files are only referenced. */
export async function crawl(session: MoodleSession, target: WebTarget, limits: Limits, sink: LiveSink): Promise<Crawl> {
	sink.event(phaseEvent("pages"));
	const out: Crawl = { pages: [], files: [], diagnostics: [], truncated: false };
	const queue: [URL, number][] = [[new URL(target.url.href), 0]];
	const seen = new Set([urlKey(hrefOf(target.url))]);
	const fetched = new Set<string>();
	const files = new Set<string>();
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		const [url, depth] = next;
		if (sink.cancelled()) throw LiveError.cancelled();
		const key = urlKey(hrefOf(url));
		if (out.pages.length >= PAGE_BUDGET) {
			out.truncated = true;
			out.diagnostics.push(diagnostic(key, "page-budget", "100-page budget reached"));
			break;
		}
		let page: { sourceUrl: string; html: string };
		try {
			page = await interruptible(sink, session.publicPage(url));
		} catch (error) {
			const e = asLive(error);
			if (e.code === "cancelled" || depth === 0) throw e;
			out.diagnostics.push(diagnostic(key, e.code === "login-required" ? "login-required" : "page-failed", e.message));
			continue;
		}
		const finalUrl = parseUrl(page.sourceUrl);
		if (finalUrl === undefined) throw new LiveError("page", "invalid-url");
		if (depth > 0 && !target.contains(finalUrl)) {
			out.diagnostics.push(diagnostic(key, "page-out-of-scope", "redirect left the course site"));
			continue;
		}
		const finalKey = urlKey(page.sourceUrl);
		if (fetched.has(finalKey)) continue;
		fetched.add(finalKey);
		const [parsed, links] = readPage(hrefOf(url), page.sourceUrl, page.html);
		for (const link of links) {
			const candidate = parseUrl(link);
			if (candidate === undefined) continue;
			withoutFragment(candidate);
			if (!target.contains(candidate)) continue;
			const nextKey = urlKey(hrefOf(candidate));
			if (isPage(candidate)) {
				if (seen.has(nextKey)) continue;
				seen.add(nextKey);
				if (depth + 1 > limits.depth) {
					out.diagnostics.push(diagnostic(nextKey, "depth-limit", "linked page left online by requested depth"));
					continue;
				}
				queue.push([candidate, depth + 1]);
			} else if (!files.has(nextKey)) {
				files.add(nextKey);
				out.files.push(hrefOf(candidate));
			}
		}
		out.pages.push(parsed);
		sink.event(countEvent("pages", out.pages.length, null));
	}
	return out;
}

export interface Collected {
	target: WebTarget;
	crawl: Crawl;
	files: [FileReference, StagedFile | LiveError][];
}

/** Crawls every target and downloads its files into `stage`; nothing touches the subject yet. */
export async function collect(session: MoodleSession, targets: WebTarget[], limits: Limits, stage: OwnedStage, sink: LiveSink): Promise<Collected[]> {
	const collected: Collected[] = [];
	for (const target of targets) {
		let found: Crawl;
		try {
			found = await crawl(session, target, limits, sink);
		} catch (error) {
			throw new Error(`${hrefOf(target.url)}: ${message(error)}`);
		}
		const owner = target.sourceId();
		const total = found.files.length;
		sink.event(phaseEvent("files"));
		sink.event(countEvent("files", 0, total));
		const files: [FileReference, StagedFile | LiveError][] = [];
		for (const url of found.files) {
			if (sink.cancelled()) throw LiveError.cancelled();
			const reference: FileReference = {
				source: { id: `${owner}::file:${url}`, url },
				owner_id: owner,
				label: fileNameOfUrl(url) ?? "file",
			};
			let result: StagedFile | LiveError;
			try {
				result = await interruptible(sink, session.download(transportReference(reference), stage, limits));
			} catch (error) {
				result = asLive(error);
			}
			if (result instanceof LiveError && result.code === "cancelled") throw LiveError.cancelled();
			const failure: [string, string] | null = result instanceof LiveError ? [result.code, result.message] : null;
			sink.event(fileEvent(files.length + 1, total, reference.source.id, reference.label, failure === null ? "downloaded" : "failed", failure));
			sink.event(countEvent("files", files.length + 1, total));
			files.push([reference, result]);
		}
		collected.push({ target, crawl: found, files });
	}
	return collected;
}

/** The URL's path below the crawl scope, sanitised into subject-relative components. */
export function mirrored(target: WebTarget, url: string): string[] {
	const parsed = parseUrl(url);
	const path = parsed === undefined ? "" : pathOf(parsed);
	const relative = path.startsWith(target.scope) ? path.slice(target.scope.length) : path;
	return relative
		.split("/")
		.filter((s) => s !== "")
		.map((s) => name(decodeSegment(s) ?? s, "file"));
}

export function pagePath(target: WebTarget, url: string): string {
	const parts = mirrored(target, url);
	const parsed = parseUrl(url);
	const directory = parsed !== undefined && pathOf(parsed).endsWith("/");
	if (directory || parts.length === 0) {
		parts.push("index");
	} else {
		const last = parts[parts.length - 1] as string;
		const split = rsplitOnce(last, ".");
		if (split !== undefined && PAGE_EXTENSIONS.includes(asciiLower(split[1])) && split[0] !== "") parts[parts.length - 1] = split[0];
	}
	return `${parts.join("/")}.md`;
}

function renderPage(page: Page, notePath: string, links: LinkMap): Buffer {
	const title = page.title.replaceAll("[", "\\[").replaceAll("]", "\\]");
	const body = fragment(page.content, page.base, notePath, links);
	return Buffer.from(`# [${title}](${page.url})\n\n${trim(body)}\n`, "utf8");
}

function artifactId(doc: TomlDocument, owner: string, url: string, reserved: Set<string>): string {
	const existing = artifactForUrl(doc, owner, url);
	const id = existing === undefined ? undefined : get(existing, "id");
	if (id !== undefined) return id;
	for (let n = 1; ; n++) {
		const candidate = `artifact-${n}`;
		if (!reserved.has(candidate)) {
			reserved.add(candidate);
			return candidate;
		}
	}
}

function localPath(destination: string, doc: TomlDocument, owner: string, url: string): string | undefined {
	const t = artifactForUrl(doc, owner, url);
	const path = t === undefined ? undefined : get(t, "path");
	return path !== undefined && relativeIsFile(destination, path) ? path : undefined;
}

export function subjectManifest(destination: string, code: string | null, title: string): [string, TomlDocument, Buffer | null] {
	if (code !== null) checkCode(code);
	const found = findManifest(destination);
	if (found === null) {
		if (code === null) throw new Error("destination has no subject manifest; supply --code");
		return [rustJoin(destination, `${code}.toml`), newSubject(code, title), null];
	}
	const { doc, bytes } = load(found);
	if (code !== null && doc.root.str("code") !== code) throw new Error("destination subject code conflicts with --code");
	return [found, doc, bytes];
}

export function findManifest(destination: string): string | null {
	const found: string[] = [];
	if (isDir(destination)) {
		let names: string[];
		try {
			names = fs.readdirSync(destination);
		} catch (error) {
			throw new Error(ioMessage(error));
		}
		for (const entry of names) {
			const [stem, ext] = stemAndExt(entry);
			if (ext === "toml" && isCode(stem)) found.push(rustJoin(destination, entry));
		}
	} else if (exists(destination)) {
		throw new Error("destination is not a directory");
	}
	if (found.length === 0) return null;
	if (found.length === 1) return found[0] as string;
	throw new Error("destination contains several subject manifests");
}

export function recordedSources(destination: string): WebTarget[] {
	let original: Buffer | null;
	let doc: TomlDocument;
	try {
		[, doc, original] = subjectManifest(destination, null, "");
	} catch (error) {
		throw new Error(`${message(error)}; pass --url to import a web source`);
	}
	if (original === null) return [];
	return entries(doc, "sections")
		.filter((t) => (get(t, "source_id") ?? "").startsWith("web:"))
		.map((t) => webTarget(field(t, "source_url")));
}

interface Publication {
	report: ImportReport;
	pages: number;
	files: number;
	login_required: number;
	failures: number;
	truncated: boolean;
}

/** Publishes one assessed artifact; notes get a fresh version path when upstream changed. */
export function publishArtifact(destination: string, historical: TomlDocument, doc: TomlDocument, input: ArtifactInput, note: boolean): PublishedArtifact {
	const assessment = assessArtifact(destination, historical, input, "binary", null, "ObservedBytes", COMPLETE);
	if (note) {
		const verdict = assessment.upstream.verdict;
		input.preferred_path = selectArtifactPath(
			destination,
			doc,
			input.id,
			input.preferred_path,
			verdict === "Changed" || (verdict === "Same" && assessment.rendered_changed),
			new Set(),
		);
	}
	const full = relativeFile(destination, input.preferred_path);
	ensureDir(full.slice(0, full.lastIndexOf("/")) || "/");
	const result = publishAssessedArtifact(destination, doc, input, null, assessment);
	const path = result.path ?? input.preferred_path;
	if (result.outcome === "Conflict") {
		result.diagnostics.push(
			diagnostic(input.owner_source_id, "content-conflict", `${input.source_url}: upstream changed; local edits kept, new version at ${path}`),
		);
	} else if (result.outcome === "ContentUpdated") {
		result.diagnostics.push(diagnostic(input.owner_source_id, "content-updated", `${input.source_url}: upstream changed; updated ${path}`));
	}
	return result;
}

function stagedBytes(staged: StagedFile): Buffer | undefined {
	try {
		const b = readRegular(staged.path, Number(staged.maxBytes));
		return b.length === staged.bytes ? b : undefined;
	} catch {
		return undefined;
	}
}

function sectionPath(doc: TomlDocument, sid: string, missing: string): string {
	const path = entries(doc, "sections").find((t) => get(t, "id") === sid);
	const found = path === undefined ? undefined : get(path, "path");
	if (found === undefined) throw new Error(missing);
	return found;
}

function emptySection(id: string, url: string, title: string): Section {
	return { source: { id, url }, title, summary_html: "", capture_dir: null, activities: [] };
}

function artifactIds(doc: TomlDocument): Set<string> {
	const out = new Set<string>();
	for (const t of doc.root.aot("artifacts") ?? []) {
		const id = get(t, "id");
		if (id !== undefined) out.add(id);
	}
	return out;
}

function publish(destinationArg: string, code: string | null, title: string | null, collected: Collected[], sink: LiveSink): Publication {
	safePath(destinationArg);
	const destination = absolute(destinationArg);
	const root = collected[0]?.crawl.pages[0];
	const subjectTitle = title ?? (root === undefined ? undefined : (root.heading ?? root.title)) ?? code ?? "subject";
	const [manifestPath, doc, original] = subjectManifest(destination, code, subjectTitle);
	safePath(manifestPath);
	validateMetadata(destination, doc);
	const historical = doc.clone();
	const reserved = artifactIds(doc);
	const diagnostics: Diagnostic[] = [];
	let localChange = false;
	let rootNote: string | null = null;
	let pages = 0;
	let files = 0;
	let loginRequired = 0;
	let failures = 0;
	let truncated = false;
	sink.event(phaseEvent("publish"));
	for (const { target, crawl: found, files: downloads } of collected) {
		diagnostics.push(...structuredClone(found.diagnostics));
		truncated ||= found.truncated;
		const webId = target.sourceId();
		const first = found.pages[0];
		const sectionTitle = first === undefined ? hrefOf(target.url) : (first.document_title ?? first.title);
		const sid = upsertSection(doc, emptySection(webId, hrefOf(target.url), sectionTitle), `web/${name(sectionTitle, "web")}`);
		const folder = sectionPath(doc, sid, "web section has no path");
		ensureDir(relativeFile(destination, folder));
		const links = artifactLinks(destination, doc, null);
		for (const [reference, result] of downloads) {
			const url = reference.source.url;
			if (result instanceof LiveError) {
				let codeName: string;
				if (result.code === "login-page") {
					loginRequired += 1;
					codeName = "login-required";
				} else {
					failures += 1;
					codeName = "download-failed";
				}
				diagnostics.push(diagnostic(reference.source.id, codeName, `${url}: ${result.message}`));
				// A previous download stays linked; the manifest keeps its last good state.
				const kept = localPath(destination, doc, webId, url);
				if (kept !== undefined) links.set(urlKey(url), kept);
				continue;
			}
			const bytes = stagedBytes(result);
			if (bytes === undefined) {
				failures += 1;
				diagnostics.push(diagnostic(reference.source.id, "material-read-failed", `${url}: staged file unreadable`));
				continue;
			}
			const work = upsertWork(doc, reference.source, sid, reference.label, "file", null);
			const input: ArtifactInput = {
				id: artifactId(doc, webId, url, reserved),
				owner_source_id: webId,
				work_item_id: work,
				source_url: url,
				source_urls: [],
				preferred_path: `${folder}/${mirrored(target, url).join("/")}`,
				upstream: bytes,
				rendered: bytes,
				reuse_local: result.path,
			};
			const published = publishArtifact(destination, historical, doc, input, false);
			localChange ||= publishesLocalChange(published.outcome);
			if (published.outcome === "Failed") failures += 1;
			diagnostics.push(...published.diagnostics);
			if (published.path !== null) {
				setWorkPath(doc, work, published.path);
				links.set(urlKey(url), published.path);
				files += 1;
			}
		}
		// Predict every note's location first so pages can link to each other.
		const taken = new Set<string>();
		const notes: [Page, string, string, string, string][] = [];
		for (const page of found.pages) {
			const owner = `${webId}::page:${page.url}`;
			const source: Source = { id: owner, url: page.url };
			const work = upsertWork(doc, source, sid, page.title, "note", null);
			const id = artifactId(doc, owner, page.url, reserved);
			const preferred = `${folder}/${pagePath(target, page.url)}`;
			const predicted = localPath(destination, doc, owner, page.url) ?? selectArtifactPath(destination, doc, id, preferred, false, taken);
			taken.add(predicted);
			links.set(urlKey(page.url), predicted);
			links.set(urlKey(page.base), predicted);
			notes.push([page, owner, work, id, predicted]);
		}
		notes.forEach(([page, owner, work, id, predicted], index) => {
			const input: ArtifactInput = {
				id,
				owner_source_id: owner,
				work_item_id: work,
				source_url: page.url,
				source_urls: [],
				upstream: renderPage(page, predicted, new Map()),
				rendered: renderPage(page, predicted, links),
				preferred_path: predicted,
				reuse_local: null,
			};
			const published = publishArtifact(destination, historical, doc, input, true);
			localChange ||= publishesLocalChange(published.outcome);
			if (published.outcome === "Failed") failures += 1;
			diagnostics.push(...published.diagnostics);
			if (published.path !== null) {
				setWorkPath(doc, work, published.path);
				if (index === 0 && rootNote === null) rootNote = published.path;
				pages += 1;
			}
		});
	}
	const workItems = writeSubject(destination, manifestPath, historical, doc, original, localChange);
	sink.event(countEvent("publish", workItems, workItems));
	return {
		report: { manifest: manifestPath, root_note: rootNote, work_items: workItems, diagnostics, organisation: [] },
		pages,
		files,
		login_required: loginRequired,
		failures,
		truncated,
	};
}

/**
 * Collects and publishes, then reports: login-protected files are expected on public course pages and stay links;
 * any other failure makes the retained import partial.
 */
export async function importWith(
	session: MoodleSession,
	targets: WebTarget[],
	destination: string,
	code: string | null,
	title: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<ImportReport> {
	const collected = await collect(session, targets, limits, stage, sink);
	// The last chance to stop: a started publish is never interrupted.
	if (sink.cancelled()) throw LiveError.cancelled();
	const p = publish(destination, code, title, collected, sink);
	try {
		await refreshExtras(session, destination, limits, stage, sink, false);
	} catch (error) {
		sink.warning("extra-refresh-failed", `additional sources: ${message(error)}`);
	}
	noticeOrFail(
		sink,
		"web-summary",
		`web: pages=${p.pages} files=${p.files} login_required=${p.login_required} failures=${p.failures} truncated=${p.truncated}`,
		"web",
	);
	if (p.login_required > 0) {
		sink.warning("login-required", `${p.login_required} linked files need a FIT login and were left as links`);
	}
	for (const d of p.report.diagnostics.filter((d) => d.code !== "login-required")) sink.echoDiagnostic(d);
	if (p.failures > 0 || p.truncated) {
		throw new Error(`partial web import retained at ${p.report.manifest}; failures=${p.failures} truncated=${p.truncated}`);
	}
	return p.report;
}

/** Imports `urls` into the subject in `destination`; with no URLs, refreshes every web source recorded there. */
export async function run(urls: string[], destination: string, code: string | null, title: string | null, limits: Limits, sink: LiveSink): Promise<ImportReport> {
	safePath(destination);
	const targets = urls.length === 0 ? recordedSources(destination) : urls.map((u) => webTarget(u));
	if (targets.length === 0) throw new Error("destination has no recorded web sources; pass --url");
	const session = new MoodleSession(new CookieJar());
	return withStage(sink, (stage) => importWith(session, targets, destination, code, title, limits, stage, sink));
}

function writeSubject(
	destination: string,
	manifestPath: string,
	historical: TomlDocument,
	doc: TomlDocument,
	original: Buffer | null,
	localChangeArg: boolean,
): number {
	let localChange = localChangeArg;
	const known = new Set(entries(historical, "items").map((t) => get(t, "id")));
	localChange ||= entries(doc, "items").some((t) => {
		const id = get(t, "id");
		return id !== undefined && !known.has(id);
	});
	if (localChange) recordLocalUpdate(doc);
	validateMetadata(destination, doc);
	refreshProgress(doc);
	ensureDir(destination);
	const bytes = doc.toString();
	if (original === null) {
		publishNew(manifestPath, doc);
	} else if (!original.equals(Buffer.from(bytes, "utf8"))) {
		try {
			replaceChecked(manifestPath, original, doc);
		} catch (error) {
			throw new Error(`${message(error)}; published files preserved, retry import`);
		}
	}
	return entries(doc, "items").length;
}

// ---- Links picked by the user ("Import more") ----
//
// Picked links live in one `extra:<CODE>` section titled "Additional sources". Its items record every picked
// URL, so later Moodle and web imports re-fetch them through the same reconciliation.

/** Like `artifactLinks`, for the artifacts whose owner `keep` accepts. */
function linksWhere(destination: string, doc: TomlDocument, keep: (owner: string) => boolean): LinkMap {
	const links: LinkMap = new Map();
	for (const t of doc.root.aot("artifacts") ?? []) {
		if (!keep(get(t, "owner_source_id") ?? "")) continue;
		const path = get(t, "path");
		if (path === undefined || !relativeIsFile(destination, path)) continue;
		const aliases = t.value("source_urls");
		const urls = [get(t, "source_url"), ...(Array.isArray(aliases) ? aliases : [])].filter((u): u is string => typeof u === "string");
		for (const url of urls) links.set(urlKey(url), path);
	}
	return links;
}

/** Code points of `s` with their UTF-16 offsets. */
function codePoints(s: string): [number, string][] {
	const out: [number, string][] = [];
	for (let i = 0; i < s.length; ) {
		const ch = String.fromCodePoint(s.codePointAt(i) as number);
		out.push([i, ch]);
		i += ch.length;
	}
	return out;
}

/** `[label](url)`, `![alt](url)` and `<url>` links of a Markdown text, in order. */
export function markdownLinks(text: string): [string, string][] {
	const out: [string, string][] = [];
	let from = 0;
	for (let close = text.indexOf("](", from); close >= 0; close = text.indexOf("](", from)) {
		const urlStart = close + 2;
		from = urlStart;
		let depth = 0;
		let labelStart: number | undefined;
		let taken = 0;
		for (let i = close; i > 0 && taken < 2000; taken++) {
			// One code point backwards (a surrogate pair counts once).
			let start = i - 1;
			const low = text.charCodeAt(start);
			if (low >= 0xdc00 && low <= 0xdfff && start > 0) {
				const high = text.charCodeAt(start - 1);
				if (high >= 0xd800 && high <= 0xdbff) start -= 1;
			}
			const c = text.slice(start, i);
			i = start;
			if (c === "]") depth += 1;
			else if (c === "[" && depth === 0) {
				labelStart = start + 1;
				break;
			} else if (c === "[") depth -= 1;
		}
		let parens = 0;
		let urlEnd: number | undefined;
		for (const [i, c] of codePoints(text.slice(urlStart))) {
			if (c === "(") parens += 1;
			else if (c === ")" && parens === 0) {
				urlEnd = urlStart + i;
				break;
			} else if (c === ")") parens -= 1;
			else if (isWhitespace(c)) {
				urlEnd = urlStart + i;
				break;
			}
		}
		if (labelStart !== undefined && urlEnd !== undefined) {
			const url = trimEndMatches(trimStartMatches(text.slice(urlStart, urlEnd), "<"), ">");
			out.push([text.slice(labelStart, close), url]);
		}
	}
	from = 0;
	for (let at = text.indexOf("<http", from); at >= 0; at = text.indexOf("<http", from)) {
		const start = at + 1;
		from = start;
		const rest = text.slice(start);
		const end = codePoints(rest).find(([, c]) => c === ">" || isWhitespace(c));
		if (end !== undefined && rest.slice(end[0]).startsWith(">")) {
			const url = rest.slice(0, end[0]);
			out.push([url, url]);
		}
	}
	return out;
}

export interface LinkEntry {
	url: string;
	label: string;
	/** `page` (becomes a note) or `file` (downloaded); a guess from the URL. */
	kind: "page" | "file";
	/** `moodle` links need the Moodle session; `web` links are fetched anonymously. */
	origin: "moodle" | "web";
	/** Stored artifact status when an earlier download of this URL failed. */
	status: string | null;
	diagnostic: string | null;
}

export interface NoteLinks {
	path: string;
	title: string;
	links: LinkEntry[];
}

const moodleHost = (url: URL): boolean => url.hostname === "moodle.vut.cz";

/** Every link in the subject's imported notes that does not resolve to a local file or note yet, grouped by note. */
export function unresolvedLinks(manifestPath: string): NoteLinks[] {
	const { doc } = load(manifestPath);
	const destination = manifestPath.slice(0, manifestPath.lastIndexOf("/")) || "/";
	const resolved = artifactLinks(destination, doc, null);
	const artifacts = doc.root.aot("artifacts") ?? [];
	const failed = new Map<string, [string, string | null]>();
	// Page files behind a separate login are retried with their page, not offered again.
	const login = new Set<string>();
	for (const t of artifacts) {
		const url = get(t, "source_url");
		const status = get(t, "status");
		if (url === undefined || status === undefined) continue;
		if (status === "login-required") login.add(urlKey(url));
		if (status === "failed" || status === "unavailable" || status === "ambiguous") failed.set(urlKey(url), [status, get(t, "diagnostic") ?? null]);
	}
	const titles = new Map<string, string>();
	for (const t of entries(doc, "items")) {
		const id = get(t, "id");
		const title = get(t, "title");
		if (id !== undefined && title !== undefined && !titles.has(id)) titles.set(id, title);
	}
	const notes: NoteLinks[] = [];
	const seenPaths = new Set<string>();
	for (const t of artifacts) {
		const path = get(t, "path");
		if (path === undefined || !asciiLower(path).endsWith(".md")) continue;
		if (seenPaths.has(path)) continue;
		seenPaths.add(path);
		let bytes: Buffer;
		try {
			bytes = readRegular(relativeFile(destination, path), NOTE_LIMIT);
		} catch {
			continue;
		}
		const content = bytes.toString("utf8");
		const keys = new Set<string>();
		const links: LinkEntry[] = [];
		for (const [label, raw] of markdownLinks(content)) {
			const clean = cleanUrl(raw, raw);
			if (clean === undefined) continue;
			const url = parseUrl(clean);
			if (url === undefined) continue;
			withoutFragment(url);
			const href = hrefOf(url);
			const key = urlKey(href);
			if (resolved.has(key) || login.has(key) || keys.has(key)) continue;
			keys.add(key);
			const [status, diag] = failed.get(key) ?? [null, null];
			const moodle = moodleHost(url);
			const resource = moodle && pathOf(url) === "/mod/resource/view.php";
			const cleanLabel = trim(label.replaceAll("\\", ""));
			links.push({
				label: cleanLabel === "" ? (fileNameOfUrl(href) ?? href) : cleanLabel,
				kind: isPage(url) && !resource ? "page" : "file",
				origin: moodle ? "moodle" : "web",
				url: href,
				status,
				diagnostic: diag,
			});
		}
		if (links.length === 0) continue;
		const work = get(t, "work_item_id");
		const title = (work === undefined ? undefined : titles.get(work)) ?? stemAndExt(baseOf(path))[0];
		notes.push({ path, title, links });
	}
	notes.sort((a, b) => byteCompare(a.path, b.path));
	return notes;
}

export type Fetched =
	/** A page plus every file it links, downloaded like a Moodle activity's files. */
	| { kind: "page"; page: Page; files: [URL, StagedFile | LiveError][] }
	| { kind: "file"; staged: StagedFile }
	| { kind: "failed"; error: LiveError };

/** Progress of the files of a fetched page, reported while the page is still being fetched. */
export type Progress = { kind: "planned"; files: number } | { kind: "file"; url: URL; failure: [string, string] | null };

async function fetchPage(session: MoodleSession, url: URL): Promise<[Page, string[]]> {
	const page = session.isMoodle(url) ? await session.page(url) : await session.publicPage(url);
	return readPage(hrefOf(url), page.sourceUrl, page.html);
}

function fileReference(url: URL): FileReference {
	const href = hrefOf(url);
	return { source: { id: `link::file:${href}`, url: href }, owner_id: "link", label: fileNameOfUrl(href) ?? "file" };
}

async function pageWithFiles(
	session: MoodleSession,
	page: Page,
	links: string[],
	stage: OwnedStage,
	limits: Limits,
	progress: (p: Progress) => void,
): Promise<Fetched> {
	const urls = isDirectoryListing(page) ? [] : fileLinks(links);
	progress({ kind: "planned", files: urls.length });
	const files: [URL, StagedFile | LiveError][] = [];
	for (const url of urls) {
		let result: StagedFile | LiveError;
		try {
			result = await session.download(transportReference(fileReference(url)), stage, limits);
		} catch (error) {
			result = asLive(error);
		}
		progress({ kind: "file", url, failure: result instanceof LiveError ? [result.code, result.message] : null });
		files.push([url, result]);
	}
	return { kind: "page", page, files };
}

/** Distinct links of a page that are files rather than pages, on any host. */
export function fileLinks(links: readonly string[]): URL[] {
	const seen = new Set<string>();
	const out: URL[] = [];
	for (const link of links) {
		const url = parseUrl(link);
		if (url === undefined) continue;
		withoutFragment(url);
		if (isPage(url)) continue;
		const key = urlKey(hrefOf(url));
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(url);
	}
	return out;
}

async function fetchTarget(session: MoodleSession, url: URL, stage: OwnedStage, limits: Limits, progress: (p: Progress) => void): Promise<Fetched> {
	const resource = session.isMoodle(url) && pathOf(url) === "/mod/resource/view.php";
	const pageFirst = isPage(url) && !resource;
	if (pageFirst) {
		try {
			const [page, links] = await fetchPage(session, url);
			return await pageWithFiles(session, page, links, stage, limits, progress);
		} catch (error) {
			const e = asLive(error);
			if (e.code !== "expected-html") return { kind: "failed", error: e };
		}
	}
	try {
		return { kind: "file", staged: await session.download(transportReference(fileReference(url)), stage, limits) };
	} catch (error) {
		const e = asLive(error);
		if (e.code === "unexpected-html" && !pageFirst) {
			let fetchedPage: [Page, string[]];
			try {
				fetchedPage = await fetchPage(session, url);
			} catch (inner) {
				return { kind: "failed", error: asLive(inner) };
			}
			return pageWithFiles(session, fetchedPage[0], fetchedPage[1], stage, limits, progress);
		}
		return { kind: "failed", error: e };
	}
}

/**
 * A page becomes a note, anything else a file; the URL decides what to try first and the response type corrects a
 * wrong guess. Moodle URL activities are followed to the site they point at. Only cancellation throws.
 */
export async function fetchLink(session: MoodleSession, url: URL, stage: OwnedStage, limits: Limits, progress: (p: Progress) => void): Promise<Fetched> {
	let target = url;
	if (session.isMoodle(url) && pathOf(url) === "/mod/url/view.php") {
		try {
			const found = await session.moodleTarget(url);
			if (found !== null) target = found;
		} catch (error) {
			return { kind: "failed", error: asLive(error) };
		}
	}
	let fetched = await fetchTarget(session, target, stage, limits, progress);
	if (fetched.kind === "failed" && fetched.error.code === "foreign-page-origin" && session.isMoodle(target)) {
		let next: URL | null = null;
		try {
			next = await session.moodleTarget(target);
		} catch (error) {
			asLive(error);
		}
		if (next !== null) fetched = await fetchTarget(session, next, stage, limits, progress);
	}
	if (fetched.kind === "page") fetched.page.url = hrefOf(url);
	return fetched;
}

async function fetchLinks(session: MoodleSession, urls: URL[], limits: Limits, stage: OwnedStage, sink: LiveSink): Promise<[URL, Fetched][]> {
	// Every picked link is a step, and so is every file a picked page links.
	let total = urls.length;
	let done = 0;
	sink.event(phaseEvent("files"));
	sink.event(countEvent("files", 0, total));
	const out: [URL, Fetched][] = [];
	for (const url of urls) {
		if (sink.cancelled()) throw LiveError.cancelled();
		let live = true;
		const progress = (p: Progress): void => {
			if (!live) return;
			if (p.kind === "planned") {
				total += p.files;
				sink.event(countEvent("files", done, total));
			} else {
				done += 1;
				const href = hrefOf(p.url);
				sink.event(fileEvent(done, total, href, fileNameOfUrl(href) ?? href, p.failure === null ? "downloaded" : "failed", p.failure));
				sink.event(countEvent("files", done, total));
			}
		};
		let fetched: Fetched;
		try {
			fetched = await interruptible(sink, fetchLink(session, url, stage, limits, progress));
		} finally {
			live = false;
		}
		const href = hrefOf(url);
		const failure: [string, string] | null = fetched.kind === "failed" ? [fetched.error.code, fetched.error.message] : null;
		const signIn = fetched.kind === "failed" ? fetched.error.signIn : null;
		done += 1;
		sink.event(fileEvent(done, total, href, fileNameOfUrl(href) ?? href, failure === null ? "downloaded" : "failed", failure, signIn));
		sink.event(countEvent("files", done, total));
		out.push([url, fetched]);
	}
	return out;
}

const join = (folder: string, entry: string): string => (folder === "" ? entry : `${folder}/${entry}`);

function uniqueDir(destination: string, base: string, taken: ReadonlySet<string>): string {
	for (let n = 1; n < 10000; n++) {
		const candidate = n === 1 ? base : `${base}-${n}`;
		if (!taken.has(candidate) && !exists(relativeFile(destination, candidate))) return candidate;
	}
	throw new Error("too many folder name collisions");
}

/** Rewrites every item and artifact path at or below `from` to sit below `to`. */
function rebase(doc: TomlDocument, from: string, to: string): void {
	const walk = (table: Table): void => {
		const keys = table.lines.filter((l) => l.path?.length === 1).map((l) => l.path?.[0] as string);
		for (const key of keys) {
			const v = table.str(key);
			if (v !== undefined && (v === from || v.startsWith(`${from}/`))) set(doc, table, key, `${to}${v.slice(from.length)}`);
		}
		for (const child of table.children.values()) {
			if (Array.isArray(child)) child.forEach(walk);
			else walk(child);
		}
	};
	for (const key of ["items", "artifacts"]) for (const t of doc.root.aot(key) ?? []) walk(t);
}

function setItem(doc: TomlDocument, id: string, key: string, value: string): void {
	const t = (doc.root.aot("items") ?? []).find((t) => get(t, "id") === id);
	if (t !== undefined) set(doc, t, key, value);
}

interface Placement {
	folder: string;
	section: string | null;
	/** Course-page title of a Moodle activity; `null` keeps the fetched page title. */
	title: string | null;
	/** Subject-relative note that links the URL, and the `<a id>` anchor of the block linking it; null if unknown. */
	note: string | null;
	anchor: string | null;
}

class Places {
	constructor(
		readonly recorded: Map<string, Placement>,
		readonly noted: Map<string, Placement>,
		/** Moodle activities of the course root note by course-module id. */
		readonly activities: Map<string, Placement>,
		/** Other links of the course root note's section blocks by URL key. */
		readonly rootLinks: Map<string, Placement>,
		readonly extraSection: string | null,
	) {}

	/**
	 * A recorded link keeps its place, unless it sits in "Additional sources" and is a Moodle activity whose course
	 * section is known. A new Moodle activity goes to its course section; any other link next to the first note
	 * linking it.
	 */
	get(url: URL): Placement | null {
		const key = urlKey(hrefOf(url));
		const id = moodleActivity(url);
		const activity = id === null ? undefined : this.activities.get(id);
		const root = activity ?? this.rootLinks.get(key);
		const recordedRaw = this.recorded.get(key);
		const recorded = recordedRaw !== undefined && (root === undefined || recordedRaw.section !== this.extraSection) ? recordedRaw : undefined;
		const found = recorded ?? root ?? this.noted.get(key);
		if (found === undefined) return null;
		return { folder: found.folder, section: found.section, title: activity?.title ?? null, note: found.note, anchor: found.anchor };
	}
}

/** Course-module id of a Moodle activity link (`/mod/<type>/view.php?id=N`). */
function moodleActivity(url: URL): string | null {
	const path = pathOf(url);
	if (!moodleHost(url) || !path.startsWith("/mod/") || !path.endsWith("/view.php")) return null;
	return queryPairs(url).find(([k]) => k === "id")?.[1] ?? null;
}

/**
 * Moodle activities of the course root note by course-module id: each sits in the section whose
 * `<a id="section-N">` anchor precedes its `<a id="cm-N">` anchor and is titled by the heading that follows.
 */
function rootActivities(destination: string, doc: TomlDocument): [Map<string, Placement>, Map<string, Placement>] {
	const out = new Map<string, Placement>();
	const links = new Map<string, Placement>();
	const rootId = doc.root.table("moodle")?.str("root_artifact_id");
	const artifact = rootId === undefined ? undefined : (doc.root.aot("artifacts") ?? []).find((t) => get(t, "id") === rootId);
	const path = artifact === undefined ? undefined : get(artifact, "path");
	// A deleted root note leaves only the note-based placement.
	if (path === undefined) return [out, links];
	let bytes: Buffer;
	try {
		bytes = readRegular(relativeFile(destination, path), NOTE_LIMIT);
	} catch {
		return [out, links];
	}
	const sections: [string, string, string][] = [];
	for (const t of entries(doc, "sections")) {
		const number = rsplitOnce(get(t, "source_id") ?? "", ":section:")?.[1];
		const id = get(t, "id");
		const p = get(t, "path");
		if (get(t, "source_id") !== undefined && number !== undefined && id !== undefined && p !== undefined) sections.push([number, id, p]);
	}
	const anchor = (line: string, kind: string): string | null => {
		const prefix = `<a id="${kind}-`;
		return line.startsWith(prefix) ? (line.slice(prefix.length).split('"')[0] as string) : null;
	};
	let section: [string, string, string] | undefined;
	let activity: string | null = null;
	/** Anchor of the block a link sits in: the activity's `cm-N`, else its section's `section-N`. */
	let block: string | null = null;
	for (const raw of lines(bytes.toString("utf8"))) {
		const line = trim(raw);
		const number = anchor(line, "section");
		const cm = number === null ? anchor(line, "cm") : null;
		if (number !== null) {
			section = sections.find(([n]) => n === number);
			activity = null;
			block = `section-${number}`;
		} else if (cm !== null) {
			activity = cm;
			block = `cm-${cm}`;
		} else if (line.startsWith("#")) {
			const id = activity;
			activity = null;
			if (id !== null && section !== undefined) {
				const heading = trim(trimStartMatches(line, "#"));
				const title = markdownLinks(heading)[0]?.[0] ?? heading;
				out.set(id, { folder: section[2], section: section[1], title: trim(title.replaceAll("\\", "")), note: path, anchor: `cm-${id}` });
			}
		}
		// Any other link of a section block sits in that section too, the first one wins.
		if (section !== undefined) {
			for (const [, url] of markdownLinks(line)) {
				const key = urlKey(url);
				if (!links.has(key)) links.set(key, { folder: section[2], section: section[1], title: null, note: path, anchor: block });
			}
		}
	}
	return [out, links];
}

/**
 * Recorded links keep their stored `extra_folder`; Moodle activities go to their course section; other new links
 * go next to the first note linking them, preferring a section note over the course root note.
 */
function placements(manifestPath: string, doc: TomlDocument): Places {
	const destination = manifestPath.slice(0, manifestPath.lastIndexOf("/")) || "/";
	const recorded = new Map<string, Placement>();
	// A page's own item lives in its page-section; the page itself sits in that section's parent.
	const ownSection = new Map<string, [string, string | null]>();
	for (const t of entries(doc, "sections")) {
		const id = get(t, "id");
		const url = get(t, "source_url");
		if (id !== undefined && url !== undefined && (get(t, "source_id") ?? "").includes(PAGE_SECTION)) ownSection.set(id, [urlKey(url), get(t, "parent") ?? null]);
	}
	for (const t of entries(doc, "items")) {
		const url = get(t, "source_url");
		const folder = get(t, "extra_folder");
		if (url === undefined || folder === undefined) continue;
		let section = get(t, "section") ?? null;
		const own = section === null ? undefined : ownSection.get(section);
		if (own !== undefined && own[0] === urlKey(url)) section = own[1];
		recorded.set(urlKey(url), { folder, section, title: null, note: null, anchor: null });
	}
	const sections: [string, string][] = [];
	for (const t of entries(doc, "sections")) {
		const id = get(t, "id");
		const p = get(t, "path");
		if (id !== undefined && p !== undefined) sections.push([id, p]);
	}
	const noted = new Map<string, Placement>();
	for (const note of unresolvedLinks(manifestPath)) {
		const folder = dirOf(note.path);
		let best: [string, string] | undefined;
		for (const s of sections) {
			if (!(folder === s[1] || folder.startsWith(`${s[1]}/`))) continue;
			// `max_by_key` keeps the last of equal maxima.
			if (best === undefined || s[1].length >= best[1].length) best = s;
		}
		const section = best?.[0] ?? null;
		for (const link of note.links) {
			const key = urlKey(link.url);
			const existing = noted.get(key);
			if (existing === undefined || (existing.section === null && section !== null)) noted.set(key, { folder, section, title: null, note: note.path, anchor: null });
		}
	}
	const extra = entries(doc, "sections").find((t) => (get(t, "source_id") ?? "").startsWith("extra:"));
	const extraSection = extra === undefined ? null : (get(extra, "id") ?? null);
	const [activities, rootLinks] = rootActivities(destination, doc);
	return new Places(recorded, noted, activities, rootLinks, extraSection);
}

class LinkWriter {
	extraSectionCache: [string, string] | null = null;
	diagnostics: Diagnostic[] = [];
	localChange = false;
	imported = 0;
	failures = 0;

	constructor(
		readonly destination: string,
		public historical: TomlDocument,
		readonly doc: TomlDocument,
		readonly extra: string,
		readonly reserved: Set<string>,
		readonly links: LinkMap,
	) {}

	/** `(id, path)` of "Additional sources", created on first use. */
	extraSection(): [string, string] {
		if (this.extraSectionCache !== null) return this.extraSectionCache;
		const sid = upsertSection(this.doc, emptySection(this.extra, "", EXTRA_SECTION), EXTRA_SECTION);
		const path = sectionPath(this.doc, sid, "additional sources section has no path");
		ensureDir(relativeFile(this.destination, path));
		this.extraSectionCache = [sid, path];
		return this.extraSectionCache;
	}

	/** `(folder, section id)`; links outside any section folder go to "Additional sources". */
	place(place: Placement | null): [string, string] {
		if (place !== null && place.folder !== "" && place.section !== null) return [place.folder, place.section];
		if (place !== null && place.folder !== "" && place.section === null) return [place.folder, this.extraSection()[0]];
		const [sid, path] = this.extraSection();
		return [path, sid];
	}

	work(source: Source, sid: string, title: string, kind: string, folder: string, parent: string | null): string {
		const id = upsertWork(this.doc, source, sid, title, kind, null);
		setItem(this.doc, id, "extra_folder", folder);
		if (parent !== null) setItem(this.doc, id, "extra_parent", parent);
		return id;
	}

	/** Whether the item of `sourceId` still has its imported title (not renamed locally). */
	followsSource(sourceId: string): boolean {
		const t = entries(this.doc, "items").find((t) => get(t, "source_id") === sourceId);
		return t !== undefined && get(t, "title") === get(t, "source_title");
	}

	/** Gives an item its new imported title unless another item of the section has it. */
	retitle(id: string, sid: string, title: string): void {
		const clash = entries(this.doc, "items").some((t) => get(t, "id") !== id && get(t, "section") === sid && get(t, "title") === title);
		if (!clash) setItem(this.doc, id, "title", title);
	}

	extraPath(): string | null {
		const t = entries(this.doc, "sections").find((t) => get(t, "source_id") === this.extra);
		return t === undefined ? null : (get(t, "path") ?? null);
	}

	/**
	 * The current local path of a picked link. A copy in "Additional sources" moves once its link has a folder
	 * elsewhere: a page moves with its whole folder and page files to `<folder>/<Title>`, a file to
	 * `<folder>/<file name>`.
	 */
	relocate(owner: string, url: string, folder: string, pageTitle: string | null, taken: Set<string>): string | null {
		const old = localPath(this.destination, this.doc, owner, url);
		if (old === undefined) return null;
		const extra = this.extraPath();
		if (extra === null) return old;
		const inside = (p: string) => p === extra || p.startsWith(`${extra}/`);
		if (!old.startsWith(`${extra}/`) || inside(folder)) return old;
		const [from, base] = pageTitle !== null ? [dirOf(old), join(folder, name(pageTitle, "page"))] : [old, join(folder, baseOf(old))];
		if (from === extra) return old;
		const to = uniqueDir(this.destination, base, taken);
		taken.add(to);
		const target = relativeFile(this.destination, to);
		ensureDir(target.slice(0, target.lastIndexOf("/")) || "/");
		// A moved file takes its `.fit-*` baselines along; a page folder already holds them.
		let baselines: string[] = [];
		if (pageTitle === null) {
			const found = new Set<string>();
			for (const v of artifactForUrl(this.doc, owner, url)?.aot("versions") ?? []) {
				for (const key of ["source_baseline", "rendered_baseline"]) {
					const p = get(v, key);
					if (p !== undefined && !p.startsWith(`${from}/`)) found.add(p);
				}
			}
			baselines = [...found].sort(byteCompare);
		}
		try {
			fs.renameSync(relativeFile(this.destination, from), target);
		} catch (error) {
			throw new Error(`${from}: move to ${to} failed: ${ioMessage(error)}`);
		}
		rebase(this.doc, from, to);
		rebase(this.historical, from, to);
		const dir = dirOf(to);
		for (const baseline of baselines) {
			const moved = join(dir, baseOf(baseline));
			const source = relativeFile(this.destination, baseline);
			const dest = relativeFile(this.destination, moved);
			if (isFile(source) && !exists(dest)) {
				try {
					fs.renameSync(source, dest);
				} catch (error) {
					throw new Error(`${baseline}: move to ${moved} failed: ${ioMessage(error)}`);
				}
				rebase(this.doc, baseline, moved);
				rebase(this.historical, baseline, moved);
			}
		}
		return `${to}${old.slice(from.length)}`;
	}

	/** Records a page file behind a separate login, so the picker stops offering it; its page's next fetch retries it. */
	needsLogin(url: URL, text: string): void {
		const href = hrefOf(url);
		if (localPath(this.destination, this.doc, this.extra, href) !== undefined) return;
		recordFailure(
			this.doc,
			{
				id: artifactId(this.doc, this.extra, href, this.reserved),
				owner_source_id: this.extra,
				work_item_id: null,
				source_url: href,
				source_urls: [],
				preferred_path: "",
				upstream: new Uint8Array(),
				rendered: new Uint8Array(),
				reuse_local: null,
			},
			"login-required",
			text,
		);
	}

	/**
	 * Retires picked files the course import stores itself by now, unless the user worked on them. Returns the URL
	 * keys of all such duplicates; none is fetched again.
	 */
	retireDuplicates(): Set<string> {
		const keys = new Set<string>();
		for (const [id, url] of duplicatePicks(this.destination, this.doc)) {
			keys.add(urlKey(url));
			const found = artifactForUrl(this.doc, this.extra, url);
			const artifact = found !== undefined && get(found, "work_item_id") === id ? get(found, "id") : undefined;
			if (artifact !== undefined) retireUnchanged(this.destination, this.doc, artifact);
		}
		return keys;
	}

	/**
	 * The section of a picked page: `path` is the page's folder, `parent` the deepest other section whose folder holds
	 * it (`fallback` when none does: the section it was placed in), `found_in` and `found_anchor` the note and block that
	 * link it. Created on first use; a moved page takes its section along.
	 */
	pageSection(page: Page, title: string, dir: string, fallback: string, place: Placement | null): string {
		const sid = upsertSection(this.doc, emptySection(`${this.extra}${PAGE_SECTION}${page.url}`, page.url, title), dir);
		const t = entries(this.doc, "sections").find((t) => get(t, "id") === sid) as Table;
		if (get(t, "path") !== dir) set(this.doc, t, "path", dir);
		const holder = dirOf(dir);
		let parent: [string, string] | undefined;
		for (const s of entries(this.doc, "sections")) {
			const id = get(s, "id");
			const p = get(s, "path");
			if (id === undefined || p === undefined || id === sid || !(holder === p || holder.startsWith(`${p}/`))) continue;
			if (parent === undefined || p.length > parent[1].length) parent = [id, p];
		}
		const chosen = parent?.[0] ?? fallback;
		if (chosen !== sid) set(this.doc, t, "parent", chosen);
		if (place?.note != null) {
			set(this.doc, t, "found_in", place.note);
			if (place.anchor !== null) set(this.doc, t, "found_anchor", place.anchor);
			else this.doc.remove(t, "found_anchor");
		}
		return sid;
	}

	/** Drops "Additional sources" once no item or page-section is left in it, with its folder if empty. */
	dropEmptyExtra(): void {
		const t = entries(this.doc, "sections").find((t) => get(t, "source_id") === this.extra);
		const sid = t === undefined ? undefined : get(t, "id");
		const path = t === undefined ? undefined : get(t, "path");
		if (sid === undefined || path === undefined) return;
		if (entries(this.doc, "items").some((t) => get(t, "section") === sid)) return;
		if (entries(this.doc, "sections").some((t) => get(t, "parent") === sid)) return;
		for (const s of (this.doc.root.aot("sections") ?? []).filter((s) => get(s, "id") === sid)) this.doc.removeTable(this.doc.root, "sections", s);
		const dir = relativeFile(this.destination, path);
		let empty = false;
		try {
			empty = fs.readdirSync(dir).length === 0;
		} catch {
			empty = false;
		}
		if (empty) {
			try {
				fs.rmdirSync(dir);
			} catch (error) {
				throw new Error(`${path}: remove failed: ${ioMessage(error)}`);
			}
		}
	}

	file(url: URL, staged: StagedFile, sid: string, folder: string, parent: string | null): void {
		const href = hrefOf(url);
		const source: Source = { id: `${this.extra}::file:${href}`, url: href };
		const bytes = stagedBytes(staged);
		if (bytes === undefined) {
			this.failures += 1;
			this.diagnostics.push(diagnostic(source.id, "material-read-failed", `${href}: staged file unreadable`));
			return;
		}
		const named = parseUrl(staged.finalUrl) ?? url;
		const label = fileNameOfUrl(hrefOf(named)) ?? "file";
		const work = this.work(source, sid, label, "file", folder, parent);
		const input: ArtifactInput = {
			id: artifactId(this.doc, this.extra, href, this.reserved),
			owner_source_id: this.extra,
			work_item_id: work,
			source_url: href,
			source_urls: [],
			preferred_path: join(folder, name(label, "file")),
			upstream: bytes,
			rendered: bytes,
			reuse_local: staged.path,
		};
		const result = publishArtifact(this.destination, this.historical, this.doc, input, false);
		this.localChange ||= publishesLocalChange(result.outcome);
		if (result.outcome === "Failed") this.failures += 1;
		this.diagnostics.push(...result.diagnostics);
		if (result.path !== null) {
			setWorkPath(this.doc, work, result.path);
			this.links.set(urlKey(href), result.path);
			this.imported += 1;
		}
	}

	failed(url: URL, e: LiveError, sid: string, folder: string): void {
		this.failures += 1;
		const href = hrefOf(url);
		const page = isPage(url);
		const sourceId = page ? `${this.extra}::page:${href}` : `${this.extra}::file:${href}`;
		const owner = page ? sourceId : this.extra;
		const codeName = e.code === "login-page" || e.code === "login-required" ? "login-required" : "download-failed";
		this.diagnostics.push(diagnostic(sourceId, codeName, `${href}: ${e.message}`));
		const label = fileNameOfUrl(href) ?? href;
		const work = this.work({ id: sourceId, url: href }, sid, label, page ? "note" : "file", folder, null);
		// A copy from an earlier successful fetch stays the current version.
		if (localPath(this.destination, this.doc, owner, href) === undefined) {
			const preferred = page ? `${join(folder, name(label, "page"))}/index.md` : join(folder, name(label, "file"));
			recordFailure(
				this.doc,
				{
					id: artifactId(this.doc, owner, href, this.reserved),
					owner_source_id: owner,
					work_item_id: work,
					source_url: href,
					source_urls: [],
					preferred_path: preferred,
					upstream: new Uint8Array(),
					rendered: new Uint8Array(),
					reuse_local: null,
				},
				"failed",
				e.message,
			);
		}
	}
}

/** `(item id, url)` of the recorded top-level picked files that a non-picked artifact stores by now. */
function duplicatePicks(destination: string, doc: TomlDocument): [string, string][] {
	const stored = linksWhere(destination, doc, (owner) => !owner.startsWith("extra:"));
	const out: [string, string][] = [];
	for (const t of entries(doc, "items")) {
		if (!(get(t, "source_id") ?? "").startsWith("extra:")) continue;
		if (t.has("extra_parent") || get(t, "kind") !== "file") continue;
		const url = get(t, "source_url");
		if (url === undefined || !stored.has(urlKey(url))) continue;
		const id = get(t, "id");
		if (id !== undefined) out.push([id, url]);
	}
	return out;
}

interface LinkPublication {
	report: ImportReport;
	imported: number;
	failures: number;
}

export function publishLinks(destinationArg: string, fetched: readonly [URL, Fetched][], sink: LiveSink): LinkPublication {
	safePath(destinationArg);
	const destination = absolute(destinationArg);
	const manifestPath = findManifest(destination);
	if (manifestPath === null) throw new Error("destination has no subject manifest");
	const { doc, bytes: original } = load(manifestPath);
	const code = doc.root.str("code");
	if (code === undefined) throw new Error("manifest has no code");
	const places = placements(manifestPath, doc);
	const links = artifactLinks(destination, doc, null);
	const pickedBefore = artifactLinks(destination, doc, "extra:");
	// Files the course import already stored are not duplicated as page files.
	const foreign = new Set([...links.keys()].filter((k) => !pickedBefore.has(k)));
	const w = new LinkWriter(destination, doc.clone(), doc, `extra:${code}`, artifactIds(doc), links);
	const duplicates = w.retireDuplicates();
	const picked = new Set(fetched.map(([u]) => urlKey(hrefOf(u))));
	const pages: [Page, [URL, StagedFile | LiveError][], string, string, Placement | null][] = [];
	const taken = new Set<string>();
	sink.event(phaseEvent("publish"));
	for (const [url, item] of fetched) {
		if (duplicates.has(urlKey(hrefOf(url)))) continue;
		const place = places.get(url);
		const [folder, sid] = w.place(place);
		if (item.kind === "page") {
			pages.push([item.page, item.files, folder, sid, place]);
		} else if (item.kind === "file") {
			w.relocate(w.extra, hrefOf(url), folder, null, taken);
			w.file(url, item.staged, sid, folder, null);
		} else {
			w.failed(url, item.error, sid, folder);
		}
	}
	// A picked page becomes `<Title>/index.md` with its files beside it, like a Moodle activity.
	const notes: [Page, [URL, StagedFile | LiveError][], string, string, string, string, string][] = [];
	for (const [page, files, folder, sid, placed] of pages) {
		const owner = `${w.extra}::page:${page.url}`;
		// The same page under another address (a redirect, an old domain) is stored once; the address becomes an alias.
		const same = w.links.get(urlKey(page.base));
		if (same !== undefined && same !== localPath(w.destination, w.doc, owner, page.url)) {
			if (cleanUrl(page.url, page.url) === page.url) addArtifactAlias(w.doc, same, page.url);
			w.links.set(urlKey(page.url), same);
			w.diagnostics.push(diagnostic(owner, "duplicate-page", `${page.url}: same page as ${same}`));
			continue;
		}
		const title = placed?.title ?? page.title;
		const moved = w.relocate(owner, page.url, folder, title, taken);
		const follows = w.followsSource(owner);
		let predicted: string;
		if (moved !== null) {
			predicted = moved;
		} else {
			const dir = uniqueDir(w.destination, join(folder, name(title, "page")), taken);
			taken.add(dir);
			predicted = `${dir}/index.md`;
		}
		// The page is a section of its own, inside the section it was found in; its note and files are its items.
		const psid = w.pageSection(page, title, dirOf(predicted), sid, placed);
		const work = w.work({ id: owner, url: page.url }, psid, title, "note", folder, null);
		if (follows) w.retitle(work, psid, title);
		for (const t of (w.doc.root.aot("items") ?? []).filter((t) => get(t, "extra_parent") === page.url)) set(w.doc, t, "section", psid);
		const id = artifactId(w.doc, owner, page.url, w.reserved);
		w.links.set(urlKey(page.url), predicted);
		w.links.set(urlKey(page.base), predicted);
		notes.push([page, files, psid, owner, work, id, predicted]);
	}
	for (const [page, files, sid, , , , predicted] of notes) {
		const dir = dirOf(predicted);
		for (const [url, result] of files) {
			const href = hrefOf(url);
			const key = urlKey(href);
			if (picked.has(key) || foreign.has(key)) continue;
			if (!(result instanceof LiveError)) {
				w.file(url, result, sid, dir, page.url);
				continue;
			}
			const login = result.code === "login-page" || result.code === "login-required";
			if (login) w.needsLogin(url, result.message);
			else w.failures += 1;
			w.diagnostics.push(diagnostic(`${w.extra}::file:${href}`, login ? "login-required" : "download-failed", `${href}: ${result.message}`));
		}
	}
	for (const [page, , , owner, work, id, predicted] of notes) {
		const input: ArtifactInput = {
			id,
			owner_source_id: owner,
			work_item_id: work,
			source_url: page.url,
			// The final address after redirects, so the same page picked under it is recognised.
			source_urls: page.base !== page.url && cleanUrl(page.base, page.base) === page.base ? [page.base] : [],
			upstream: renderPage(page, predicted, new Map()),
			rendered: renderPage(page, predicted, w.links),
			preferred_path: predicted,
			reuse_local: null,
		};
		const result = publishArtifact(w.destination, w.historical, w.doc, input, true);
		w.localChange ||= publishesLocalChange(result.outcome);
		if (result.outcome === "Failed") w.failures += 1;
		w.diagnostics.push(...result.diagnostics);
		if (result.path !== null) {
			setWorkPath(w.doc, work, result.path);
			w.imported += 1;
		}
	}
	w.dropEmptyExtra();
	const workItems = writeSubject(w.destination, manifestPath, w.historical, w.doc, original, w.localChange);
	sink.event(countEvent("publish", workItems, workItems));
	return {
		report: { manifest: manifestPath, root_note: null, work_items: workItems, diagnostics: w.diagnostics, organisation: [] },
		imported: w.imported,
		failures: w.failures,
	};
}

function linkUrl(input: string): URL {
	const clean = cleanUrl(input, input);
	const url = clean === undefined ? undefined : parseUrl(clean);
	if (url === undefined) throw new Error(`links: invalid-url: ${input}`);
	return withoutFragment(url);
}

export async function linksWith(session: MoodleSession, urls: URL[], destination: string, limits: Limits, stage: OwnedStage, sink: LiveSink): Promise<ImportReport> {
	const fetched = await fetchLinks(session, urls, limits, stage, sink);
	if (sink.cancelled()) throw LiveError.cancelled();
	const p = publishLinks(destination, fetched, sink);
	noticeOrFail(sink, "links-summary", `links: imported=${p.imported} failures=${p.failures}`, "links");
	echoLinkDiagnostics(sink, p.report);
	return p.report;
}

/** Files behind a separate login are summarised once instead of one line each. */
function echoLinkDiagnostics(sink: LiveSink, report: ImportReport): void {
	const login = report.diagnostics.filter((d) => d.code === "login-required").length;
	if (login > 0) {
		sink.warning(
			"login-required",
			`${login} linked files need a separate login (FIT website) and were left as links; reconnect Moodle to sign in to the FIT website too, then import again`,
		);
	}
	for (const d of report.diagnostics.filter((d) => d.code !== "login-required")) sink.echoDiagnostic(d);
}

/**
 * Imports the picked links into the subject in `destination` and records them as additional sources. `jar` carries
 * Moodle cookies for Moodle links, `fit` the FIT website cookies for its login-only files, `sites` the cookies of
 * third-party sites the user signed in to (Google, ...).
 */
export async function importLinks(
	urls: string[],
	destination: string,
	jar: CookieJar | null,
	fit: CookieJar | null,
	sites: CookieJar | null,
	limits: Limits,
	sink: LiveSink,
): Promise<ImportReport> {
	if (urls.length === 0) throw new Error("missing --urls");
	const parsed = urls.map(linkUrl);
	const session = new MoodleSession(jar ?? new CookieJar());
	if (fit !== null) session.setFitCookies(fit);
	if (sites !== null) session.setSiteCookies(sites);
	return withStage(sink, (stage) => linksWith(session, parsed, destination, limits, stage, sink));
}

function recordedExtras(destination: string): URL[] {
	const path = findManifest(destination);
	if (path === null) return [];
	const { doc } = load(path);
	// Page files (`extra_parent`) are refreshed through their page; files the course import stores are not fetched.
	const duplicates = new Set(duplicatePicks(destination, doc).map(([, url]) => urlKey(url)));
	const out: URL[] = [];
	for (const t of entries(doc, "items")) {
		if (!(get(t, "source_id") ?? "").startsWith("extra:") || t.has("extra_parent")) continue;
		const source = get(t, "source_url");
		const url = source === undefined ? undefined : parseUrl(source);
		if (url !== undefined && !duplicates.has(urlKey(hrefOf(url)))) out.push(url);
	}
	return out;
}

function hasDuplicatePicks(destination: string): boolean {
	const path = findManifest(destination);
	if (path === null) return false;
	return duplicatePicks(destination, load(path).doc).length > 0;
}

/**
 * Follows the course's Moodle URL activities (`mod/url`, e.g. "ISS web") to the pages they point at, as a picked link
 * would: each lands in its activity's section, titled as on the course page, and later imports refresh it. Runs after
 * the course is published (placement reads its root note); activities already recorded are left to `refreshExtras`.
 * They are depth-1 pages, so depth 0 skips them, and so does the fetch whitelist without `url` or the target's host.
 */
export async function resolveUrlActivities(
	session: MoodleSession,
	course: Course,
	destination: string,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<void> {
	if (limits.depth < 1 || !activityAllowed(limits.activities, "url")) return;
	const recorded = new Set(recordedExtras(destination).map((u) => urlKey(hrefOf(u))));
	const urls: URL[] = [];
	for (const activity of course.sections.flatMap((s) => s.activities)) {
		if (activity.kind !== "link-only") continue;
		const url = parseUrl(activity.source.url);
		if (url === undefined || !session.isMoodle(url) || pathOf(url) !== "/mod/url/view.php") continue;
		if (!recorded.has(urlKey(hrefOf(url)))) urls.push(url);
	}
	const allowed = await whitelistedTargets(session, urls, limits, sink);
	if (allowed.length === 0) return;
	const fetched = await fetchLinks(session, allowed, limits, stage, sink);
	const p = publishLinks(destination, fetched, sink);
	noticeOrFail(sink, "url-activities", `url activities: imported=${p.imported} failures=${p.failures}`, "url activities");
	echoLinkDiagnostics(sink, p.report);
}

/** The URL activities whose target is on a whitelisted host; one whose target cannot be resolved is skipped too. */
async function whitelistedTargets(session: MoodleSession, urls: URL[], limits: Limits, sink: LiveSink): Promise<URL[]> {
	if (limits.hosts === undefined) return urls;
	const out: URL[] = [];
	for (const url of urls) {
		let target: URL;
		try {
			target = (await interruptible(sink, session.moodleTarget(url))) ?? url;
		} catch (error) {
			const e = asLive(error);
			if (e.code === "cancelled") throw e;
			sink.warning("url-activity-unresolved", `url activity ${hrefOf(url)}: ${e.message}`);
			continue;
		}
		if (hostAllowed(limits.hosts, target)) out.push(url);
		else noticeOrFail(sink, "not-whitelisted", `url activity ${hrefOf(url)} left as a link: ${target.hostname} is not a whitelisted host`, "url activities");
	}
	return out;
}

/** Re-fetches the subject's additional sources after a course import; Moodle links only when `includeMoodle`. */
export async function refreshExtras(
	session: MoodleSession,
	destination: string,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
	includeMoodle: boolean,
): Promise<void> {
	const urls = recordedExtras(destination).filter((u) => includeMoodle || !session.isMoodle(u));
	if (urls.length === 0) {
		// Nothing to fetch, but duplicates of the course import may still be retired.
		if (hasDuplicatePicks(destination)) publishLinks(destination, [], sink);
		return;
	}
	const fetched = await fetchLinks(session, urls, limits, stage, sink);
	const p = publishLinks(destination, fetched, sink);
	noticeOrFail(sink, "extra-summary", `additional sources: refreshed=${p.imported} failures=${p.failures}`, "additional sources");
	echoLinkDiagnostics(sink, p.report);
}

async function withStage(sink: LiveSink, work: (stage: OwnedStage) => Promise<ImportReport>): Promise<ImportReport> {
	const stage = OwnedStage.create(os.tmpdir());
	sweepDeadSessions(os.tmpdir(), stage.root);
	let result: { ok: true; report: ImportReport } | { ok: false; error: unknown };
	try {
		result = { ok: true, report: await work(stage) };
	} catch (error) {
		result = { ok: false, error };
	}
	sink.event(phaseEvent("cleanup"));
	try {
		stage.cleanup();
	} catch (error) {
		throw new Error(`${result.ok ? "import completed" : message(result.error)}; ${message(error)}; recover ${stage.root}`);
	}
	if (result.ok) return result.report;
	throw result.error;
}
