// Port of `src/import/live.rs`: the live Moodle collector (course page, linked pages, file downloads), its
// publication and the browser-driven `import-moodle --url` / `--live select` runs. Rust `Result<_, String>`
// errors are thrown `Error`s with the same text; `LiveError` keeps its `stage: code` message.

import * as fs from "node:fs";
import * as os from "node:os";
import type { CookieJar } from "tough-cookie";
import { BrowserSession } from "../net/browser";
import { LiveError, type Limits } from "../net/errors";
import { type CourseTarget, courseTarget, MoodleSession, type StagedFile, verifyCourseDocument } from "../net/http";
import { OwnedStage, sweepDeadSessions } from "../net/stage";
import { sortedKeys } from "../shared/text";
import { parseUrl, pathOf, queryPairs, sameOrigin } from "../shared/url";
import { activityAllowed, activityType, hostAllowed } from "../shared/whitelist";
import { relativeFile } from "../storage/discovery";
import { artifactForUrl, get, stemAndExt } from "../storage/import";
import { load } from "../storage/manifest";
import { checkCode, ioMessage, isCode, rustJoin, safePath } from "../storage/workspace";
import { attr, parseDocument, select } from "./dom";
import type { Course, Diagnostic, FileReference } from "./model";
import { applyActivityHtml, applySectionHtml, cleanUrl, type MoodleTerm, readCourseHtml, readFrontpage, reconcileDirectFiles, urlKey } from "./moodle";
import { type ImportReport, type MaterialResult, publishCourse } from "./saved";
import { countEvent, fileEvent, type LiveSink, phaseEvent } from "./sink";
import { resolveUrlActivities, refreshExtras as webRefreshExtras } from "./web";

export interface LiveCollection {
	course: Course;
	materials: MaterialResult[];
	protected_files: number;
	truncated: boolean;
	access_expired: boolean;
}

/** Course pages crawled and parsed; files are only referenced, never fetched. */
export interface PageCrawl {
	course: Course;
	references: FileReference[];
	pages: number;
	truncated: boolean;
	access_expired: boolean;
}

/** Re-reads Moodle cookies for the next request roots; `null` keeps the current jar. */
export type CookieRefresh = (urls: URL[]) => Promise<CookieJar | null>;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function asLive(error: unknown): LiveError {
	if (error instanceof LiveError) return error;
	throw error;
}

export function pageLinks(course: Course, html: string, base: string): string[] {
	const registry = new Map<string, string>();
	for (const s of course.sections) registry.set(urlKey(s.source.url), s.source.url);
	for (const a of course.sections.flatMap((s) => s.activities)) {
		if (a.kind === "page" || a.kind === "folder" || a.kind === "assignment") registry.set(urlKey(a.source.url), a.source.url);
	}
	const { doc } = parseDocument(html);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const a of select(doc, "a[href]")) {
		const href = attr(a, "href");
		if (href === undefined) continue;
		const url = cleanUrl(base, href);
		if (url === undefined) continue;
		const parsed = parseUrl(url);
		if (parsed === undefined) continue;
		if (queryPairs(parsed).some(([k]) => k === "action" || k === "edit" || k === "delete" || k === "submit")) continue;
		const key = urlKey(url);
		const known = registry.get(key);
		if (known === undefined) continue;
		if (!seen.has(key)) {
			seen.add(key);
			out.push(known);
		}
	}
	return out;
}

function expiry(error: LiveError): boolean {
	return error.stage === "session" && (error.code === "expired" || error.code === "login-or-error-page");
}

function diagnostic(source: string, code: string, text: string): Diagnostic {
	return { source_id: source, code, message: text };
}

/**
 * Awaits `work` in 200 ms slices so a stop request abandons it instead of waiting for the transfer. The abandoned
 * promise is left to settle on its own; its partial file sits in the stage, which the caller removes.
 */
export async function interruptible<T>(sink: { cancelled(): boolean }, work: Promise<T>): Promise<T> {
	const settled = work.then(
		(value) => ({ value }),
		(error: unknown) => ({ error }),
	);
	for (;;) {
		let timer: NodeJS.Timeout | undefined;
		const slice = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), 200);
		});
		const done = await Promise.race([settled, slice]);
		clearTimeout(timer);
		if (done !== null) {
			if ("error" in done) throw done.error;
			return done.value;
		}
		if (sink.cancelled()) throw LiveError.cancelled();
	}
}

/** What `MoodleSession.download` needs of a model reference. */
export function transportReference(reference: FileReference): { source: { id: string; url: string }; ownerId: string; label: string } {
	return { source: reference.source, ownerId: reference.owner_id, label: reference.label };
}

export function collectCourse(
	session: MoodleSession,
	browser: BrowserSession,
	target: CourseTarget,
	code: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<LiveCollection> {
	return collectWith(session, target, code, limits, stage, sink, (urls) => browser.cookiesFor(urls));
}

export async function collectWith(
	session: MoodleSession,
	target: CourseTarget,
	code: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
	refresh: CookieRefresh,
): Promise<LiveCollection> {
	const crawl = await crawlPages(session, target, code, limits, sink, refresh);
	const { course, references, truncated } = crawl;
	let accessExpired = crawl.access_expired;
	const total = references.length;
	const materials: MaterialResult[] = [];
	let protectedFiles = 0;
	sink.event(phaseEvent("files"));
	sink.event(countEvent("files", 0, total));
	for (const reference of references) {
		if (sink.cancelled()) throw LiveError.cancelled();
		const skipped = accessExpired;
		const url = parseUrl(reference.source.url);
		if (url === undefined) throw new LiveError("file", "invalid-url");
		url.hash = "";
		let result: StagedFile | LiveError;
		if (accessExpired) {
			result = new LiveError("session", "expired");
		} else {
			if (sameOrigin(url, target.url)) {
				let jar: CookieJar | null;
				try {
					jar = await refresh([target.url, url]);
				} catch (error) {
					const e = asLive(error);
					accessExpired = true;
					reportFile(sink, materials.length + 1, total, reference, e, false);
					materials.push({ reference, staged: e });
					continue;
				}
				if (jar !== null) session.replaceCookies(jar);
			}
			try {
				result = await interruptible(sink, session.download(transportReference(reference), stage, limits));
			} catch (error) {
				result = asLive(error);
			}
		}
		if (result instanceof LiveError && result.code === "cancelled") throw LiveError.cancelled();
		reportFile(sink, materials.length + 1, total, reference, result, skipped);
		if (result instanceof LiveError) {
			course.diagnostics.push(diagnostic(reference.source.id, "download-failed", result.message));
			if (expiry(result)) accessExpired = true;
		} else {
			if (result.protectedMoodle) protectedFiles += 1;
			if (result.protectionWarning !== null) {
				course.diagnostics.push(diagnostic(reference.source.id, "unverified-protection", result.protectionWarning.message));
			}
		}
		materials.push({ reference, staged: result });
	}
	return { course, materials, protected_files: protectedFiles, truncated, access_expired: accessExpired };
}

function courseError(error: unknown): LiveError {
	const text = message(error);
	return new LiveError(
		"course",
		text.includes("supply --code") ? "missing-course-code" : text.includes("conflicts") ? "course-code-conflict" : "invalid-course-content",
	);
}

/** The page half of `collectWith`: course page, linked pages up to `limits.depth`, de-duplicated file references. */
export async function crawlPages(
	session: MoodleSession,
	target: CourseTarget,
	code: string | null,
	limits: Limits,
	sink: LiveSink,
	refresh: CookieRefresh,
): Promise<PageCrawl> {
	sink.event(phaseEvent("course"));
	const first = await refresh([target.url]);
	if (first !== null) session.replaceCookies(first);
	const root = await interruptible(sink, session.page(target.url));
	verifyCourseDocument(root, target);
	let course: Course;
	try {
		course = readCourseHtml(root.html, root.sourceUrl, code);
	} catch (error) {
		throw courseError(error);
	}
	const queue: [string, number][] = pageLinks(course, root.html, root.sourceUrl).map((url) => [url, 1]);
	const visited = new Set([urlKey(root.sourceUrl)]);
	let accepted = 1;
	let truncated = false;
	let accessExpired = false;
	sink.event(phaseEvent("pages"));
	sink.event(countEvent("pages", accepted, null));
	for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
		const [url, depth] = next;
		if (sink.cancelled()) throw LiveError.cancelled();
		const key = urlKey(url);
		if (visited.has(key)) continue;
		visited.add(key);
		if (depth > limits.depth) {
			course.diagnostics.push(diagnostic(key, "depth-limit", "linked page left online by requested depth"));
			continue;
		}
		const parsed = parseUrl(url);
		if (parsed === undefined) throw new LiveError("page", "invalid-url");
		parsed.hash = "";
		const type = activityType(parsed);
		if (!hostAllowed(limits.hosts, parsed) || (type !== undefined && !activityAllowed(limits.activities, type))) {
			course.diagnostics.push(diagnostic(key, "not-whitelisted", "linked page left online by the fetch whitelist"));
			continue;
		}
		if (accepted >= 100) {
			truncated = true;
			course.diagnostics.push(diagnostic(key, "page-budget", "100-page budget reached"));
			break;
		}
		let jar: CookieJar | null;
		try {
			jar = await refresh([target.url, parsed]);
		} catch (error) {
			accessExpired = true;
			course.diagnostics.push(diagnostic(key, "session-expired", asLive(error).message));
			break;
		}
		if (jar !== null) session.replaceCookies(jar);
		let page: { sourceUrl: string; html: string };
		try {
			page = await interruptible(sink, session.page(parsed));
		} catch (error) {
			const e = asLive(error);
			if (e.code === "cancelled") throw e;
			course.diagnostics.push(diagnostic(key, "page-failed", e.message));
			if (expiry(e)) {
				accessExpired = true;
				break;
			}
			continue;
		}
		if (urlKey(page.sourceUrl) !== key) {
			course.diagnostics.push(diagnostic(key, "page-identity-mismatch", "redirect did not preserve selected page identity"));
			continue;
		}
		try {
			if (pathOf(parsed) === "/course/section.php") applySectionHtml(course, url, page.html);
			else applyActivityHtml(course, url, page.html);
		} catch {
			course.diagnostics.push(diagnostic(key, "page-context-rejected", "response does not match selected course/module context"));
			continue;
		}
		accepted += 1;
		sink.event(countEvent("pages", accepted, null));
		for (const link of pageLinks(course, page.html, page.sourceUrl)) queue.push([link, depth + 1]);
	}
	reconcileDirectFiles(course);
	const all = [
		...sortedKeys(course.direct_files).flatMap((k) => course.direct_files.get(k) ?? []),
		...course.sections.flatMap((s) => s.activities).flatMap((a) => a.files),
	].map((r) => structuredClone(r));
	const seen = new Set<string>();
	const references = all.filter((r) => {
		if (seen.has(r.source.id)) return false;
		seen.add(r.source.id);
		return true;
	});
	return { course, references, pages: accepted, truncated, access_expired: accessExpired };
}

/** One `file` event plus the matching `count`; `skipped` marks files never attempted. */
function reportFile(sink: LiveSink, done: number, total: number, reference: FileReference, result: StagedFile | LiveError, skipped: boolean): void {
	const failed = result instanceof LiveError;
	const outcome = !failed ? "downloaded" : skipped ? "skipped" : "failed";
	sink.event(fileEvent(done, total, reference.source.id, reference.label, outcome, failed ? [result.code, result.message] : null));
	sink.event(countEvent("files", done, total));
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

/** `read_dir` of a destination: paths of `<CODE>.toml` entries, in directory order. */
export function codeManifests(destination: string): string[] {
	let names: string[];
	try {
		names = fs.readdirSync(destination);
	} catch (error) {
		throw new Error(ioMessage(error));
	}
	const out: string[] = [];
	for (const name of names) {
		const [stem, ext] = stemAndExt(name);
		if (ext !== "toml" || !isCode(stem)) continue;
		out.push(rustJoin(destination, name));
	}
	return out;
}

export function moodleSourceIdOf(target: CourseTarget): string {
	return `moodle:${target.url.origin}:course:${target.courseId}`;
}

export function preflightDestination(destination: string, target: CourseTarget, code: string | null): void {
	safePath(destination);
	if (code !== null) checkCode(code);
	if (!exists(destination)) return;
	if (!isDir(destination)) throw new Error("destination is not a directory");
	for (const path of codeManifests(destination)) {
		const { doc } = load(path);
		if (code !== null && doc.root.str("code") !== code) throw new Error("destination subject code conflicts with --code");
		const source = doc.root.table("moodle")?.str("source_id");
		if (source !== undefined && source !== moodleSourceIdOf(target)) throw new Error("destination belongs to another Moodle course");
	}
}

function noticeOrFail(sink: LiveSink, code: string, text: string, prefix: string): void {
	try {
		sink.notice(code, text);
	} catch (error) {
		throw new Error(`${prefix}: output-failed: ${message(error)}`);
	}
}
export { noticeOrFail };

/**
 * Publishes the collected course. `afterPublish` runs once the course is on disk, also for a partial import, before the
 * summary: the live imports resolve the course's URL activities there.
 */
export async function finishCollection(
	collection: LiveCollection,
	destination: string,
	sink: LiveSink,
	afterPublish: (() => Promise<void>) | null = null,
): Promise<ImportReport> {
	// The last chance to stop: a started publish is never interrupted.
	if (sink.cancelled()) throw LiveError.cancelled();
	sink.event(phaseEvent("publish"));
	const report = await publishCourse(collection.course, destination, { kind: "live", results: collection.materials });
	sink.event(countEvent("publish", report.work_items, report.work_items));
	if (afterPublish !== null) await afterPublish();
	const { doc } = load(report.manifest);
	const published = new Set<string>();
	for (const material of collection.materials) {
		const file = material.staged;
		if (file instanceof LiveError || !file.protectedMoodle) continue;
		const artifact = artifactForUrl(doc, material.reference.owner_id, material.reference.source.url);
		if (artifact === undefined) continue;
		const status = get(artifact, "status");
		const path = get(artifact, "path");
		let onDisk = false;
		if (path !== undefined) {
			try {
				onDisk = fs.statSync(relativeFile(destination, path)).isFile();
			} catch {
				onDisk = false;
			}
		}
		const id = get(artifact, "id");
		if ((status === "local" || status === "generated") && onDisk && id !== undefined) published.add(id);
	}
	const failures =
		collection.materials.filter((m) => m.staged instanceof LiveError).length +
		report.diagnostics.filter((d) =>
			["publication-failed", "material-read-failed", "page-failed", "page-context-rejected", "page-identity-mismatch"].includes(d.code),
		).length;
	noticeOrFail(
		sink,
		"live-summary",
		`live: protected_published=${published.size} failures=${failures} truncated=${collection.truncated} expired=${collection.access_expired}`,
		"live",
	);
	for (const d of report.diagnostics) sink.echoDiagnostic(d);
	if (published.size === 0 || failures > 0 || collection.truncated || collection.access_expired) {
		throw new Error(`partial live import retained at ${report.manifest}; protected_published=${published.size} failures=${failures}`);
	}
	return report;
}

/**
 * Gives `session` the FIT website cookies obtained by `login` so login-only FIT files download. Only cancellation
 * fails; anything else is a `fit-login-skipped` warning and the import carries on with Moodle alone.
 */
export async function attachFit(session: MoodleSession, sink: LiveSink, login: (sink: LiveSink) => Promise<CookieJar>): Promise<void> {
	try {
		session.setFitCookies(await login(sink));
	} catch (error) {
		if (error instanceof LiveError && error.code === "cancelled") throw error;
		sink.warning("fit-login-skipped", `FIT website sign-in skipped (${message(error)}); its login-only files stay login-required`);
	}
}

async function refreshExtras(session: MoodleSession, destination: string, limits: Limits, stage: OwnedStage, sink: LiveSink, collection: LiveCollection): Promise<void> {
	try {
		await webRefreshExtras(session, destination, limits, stage, sink, !collection.access_expired);
	} catch (error) {
		sink.warning("extra-refresh-failed", `additional sources: ${message(error)}`);
	}
}

/** `afterPublish` of a live import: the course's new URL activities, unless the Moodle session expired. */
export function urlActivities(
	session: MoodleSession,
	collection: LiveCollection,
	destination: string,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): () => Promise<void> {
	return async () => {
		if (collection.access_expired) return;
		try {
			await resolveUrlActivities(session, collection.course, destination, limits, stage, sink);
		} catch (error) {
			sink.warning("url-activities-failed", `url activities: ${message(error)}`);
		}
	};
}

type Outcome = { ok: true; report: ImportReport } | { ok: false; error: unknown };

async function settle(work: () => Promise<ImportReport>): Promise<Outcome> {
	try {
		return { ok: true, report: await work() };
	} catch (error) {
		return { ok: false, error };
	}
}

export async function cleanupResult(result: Outcome, browser: BrowserSession, stage: OwnedStage): Promise<ImportReport> {
	const failures: string[] = [];
	try {
		stage.cleanup();
	} catch (error) {
		failures.push(`${message(error)}; recover ${stage.root}`);
	}
	try {
		await browser.cleanup();
	} catch (error) {
		failures.push(`${message(error)}; recover ${browser.profilePath}`);
	}
	browser.failuresReported();
	if (failures.length === 0) {
		if (result.ok) return result.report;
		throw result.error;
	}
	throw new Error(`${result.ok ? "live import completed" : message(result.error)}; ${failures.join("; ")}`);
}

/** Login with a stage already swept; on a failed login the stage is removed and the error returned. */
async function login(startUrl: URL, browserPath: string | null, stage: OwnedStage, sink: LiveSink): Promise<BrowserSession> {
	sink.event(phaseEvent("login"));
	try {
		return await BrowserSession.login(browserPath === null ? { startUrl } : { executable: browserPath, startUrl }, sink);
	} catch (error) {
		sink.event(phaseEvent("cleanup"));
		try {
			stage.cleanup();
		} catch (cleanup) {
			throw new Error(`${message(error)}; ${message(cleanup)}; recover ${stage.root}`);
		}
		throw error;
	}
}

function newStage(): OwnedStage {
	const stage = OwnedStage.create(os.tmpdir());
	sweepDeadSessions(os.tmpdir(), stage.root);
	return stage;
}

export async function runExplicit(
	url: string,
	destination: string,
	browserPath: string | null,
	limits: Limits,
	code: string | null,
	sink: LiveSink,
): Promise<ImportReport> {
	const target = courseTarget(url);
	preflightDestination(destination, target, code);
	const stage = newStage();
	const browser = await login(target.url, browserPath, stage, sink);
	const result = await settle(async () => {
		const jar = await browser.cookiesFor([target.url]);
		const session = new MoodleSession(jar);
		await attachFit(session, sink, (s) => browser.fitCookies(s));
		const collection = await collectCourse(session, browser, target, code, limits, stage, sink);
		await refreshExtras(session, destination, limits, stage, sink, collection);
		return finishCollection(collection, destination, sink, urlActivities(session, collection, destination, limits, stage, sink));
	});
	sink.event(phaseEvent("cleanup"));
	return cleanupResult(result, browser, stage);
}

export const FRONTPAGE = "https://moodle.vut.cz/local/customfrontpage/index.php";

export async function runSelection(
	browserPath: string | null,
	limits: Limits,
	sink: LiveSink,
	choose: (terms: MoodleTerm[]) => Promise<[string, string | null, string]>,
): Promise<ImportReport> {
	const front = new URL(FRONTPAGE);
	const stage = newStage();
	const browser = await login(front, browserPath, stage, sink);
	const result = await settle(async () => {
		const jar = await browser.cookiesFor([front]);
		const session = new MoodleSession(jar);
		const page = await session.page(front);
		const terms = readFrontpage(page.html, page.sourceUrl);
		const [url, code, destination] = await choose(terms);
		const target = courseTarget(url);
		preflightDestination(destination, target, code);
		await attachFit(session, sink, (s) => browser.fitCookies(s));
		const collection = await collectCourse(session, browser, target, code, limits, stage, sink);
		await refreshExtras(session, destination, limits, stage, sink, collection);
		return finishCollection(collection, destination, sink, urlActivities(session, collection, destination, limits, stage, sink));
	});
	sink.event(phaseEvent("cleanup"));
	return cleanupResult(result, browser, stage);
}
