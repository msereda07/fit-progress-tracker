// Port of `src/import/session.rs` (all but `read_payload`, which is `net/session-payload.ts`): the commands that
// run over Moodle cookies piped in by the Obsidian plugin. Nothing here logs, echoes or stores a cookie value.

import * as fs from "node:fs";
import * as os from "node:os";
import { LiveError, type Limits } from "../net/errors";
import { type CourseTarget, courseTarget, MoodleSession, verifyCourseDocument } from "../net/http";
import type { SessionPayload } from "../net/session-payload";
import { OwnedStage, sweepDeadSessions } from "../net/stage";
import { parseUrl, fragmentOf, hrefOf, originOf } from "../shared/url";
import { artifactForUrl, get } from "../storage/import";
import { load } from "../storage/manifest";
import { absolute } from "../storage/subjects";
import { type Table, TomlDocument } from "../toml/document";
import {
	codeManifests,
	collectWith,
	crawlPages,
	finishCollection,
	moodleSourceIdOf,
	type PageCrawl,
	preflightDestination,
	transportReference,
	urlActivities,
} from "./live";
import type { Diagnostic, FileReference } from "./model";
import { cleanUrl, type MoodleTerm, readFrontpage, urlKey } from "./moodle";
import type { ImportReport } from "./saved";
import { type LiveSink, phaseEvent } from "./sink";
import { refreshExtras } from "./web";

const ORIGIN = "https://moodle.vut.cz";
const DASHBOARD = "https://moodle.vut.cz/my/";
export const FRONTPAGE = "https://moodle.vut.cz/local/customfrontpage/index.php";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `SessionPayload::session`: the Moodle jar for the origin root plus `extra`, and the payload's FIT and site cookies. */
function payloadSession(payload: SessionPayload, extra: readonly URL[]): MoodleSession {
	const session = new MoodleSession(payload.jar([new URL(`${ORIGIN}/`), ...extra]));
	session.setFitCookies(payload.fitJar());
	session.setSiteCookies(payload.siteJar());
	return session;
}

function moodleFileUrl(input: string): URL {
	const fail = () => new Error("--file must be an https://moodle.vut.cz URL");
	const url = parseUrl(input);
	if (url === undefined) throw fail();
	if (originOf(url) !== ORIGIN || fragmentOf(url) !== null || cleanUrl(ORIGIN, input) !== hrefOf(url)) throw fail();
	return url;
}

export interface SessionCheck {
	authenticated: true;
	checked: string[];
	protected_file: boolean | null;
}

/** `session-check`: dashboard, then optionally a course page and a protected file. */
export function sessionCheck(payload: SessionPayload, course: string | null, file: string | null, limits: Limits): Promise<SessionCheck> {
	const dashboard = new URL(DASHBOARD);
	const target = course === null ? null : courseTarget(course);
	const fileUrl = file === null ? null : moodleFileUrl(file);
	const extra = [dashboard];
	if (target !== null) extra.push(target.url);
	if (fileUrl !== null) extra.push(fileUrl);
	return checkSessionWith(payloadSession(payload, extra), dashboard, target, fileUrl, limits);
}

export async function checkSessionWith(
	session: MoodleSession,
	dashboard: URL,
	target: CourseTarget | null,
	file: URL | null,
	limits: Limits,
): Promise<SessionCheck> {
	await session.page(dashboard);
	const checked = ["dashboard"];
	if (target !== null) {
		const page = await session.page(target.url);
		verifyCourseDocument(page, target);
		checked.push("course");
	}
	let protectedFile: boolean | null = null;
	if (file !== null) {
		const stage = OwnedStage.create(os.tmpdir());
		const reference: FileReference = {
			source: { id: "session-check:file", url: hrefOf(file) },
			owner_id: "session-check",
			label: "session-check",
		};
		let outcome: { ok: boolean; value?: boolean; error?: unknown };
		try {
			outcome = { ok: true, value: (await session.download(transportReference(reference), stage, limits)).protectedMoodle };
		} catch (error) {
			outcome = { ok: false, error };
		}
		let cleanupError: unknown;
		try {
			stage.cleanup();
		} catch (error) {
			cleanupError = error;
		}
		if (!outcome.ok) throw outcome.error;
		if (cleanupError !== undefined) throw new Error(`${message(cleanupError)}; recover ${stage.root}`);
		protectedFile = outcome.value as boolean;
		checked.push("file");
	}
	return { authenticated: true, checked, protected_file: protectedFile };
}

/** `moodle-courses`: the enrolled-course front page, read without any prompt. */
export function listCourses(payload: SessionPayload): Promise<MoodleTerm[]> {
	const front = new URL(FRONTPAGE);
	return coursesWith(payloadSession(payload, [front]), front);
}

export async function coursesWith(session: MoodleSession, front: URL): Promise<MoodleTerm[]> {
	const page = await session.page(front);
	try {
		return readFrontpage(page.html, page.sourceUrl);
	} catch (error) {
		throw new Error(`courses: ${message(error)}`);
	}
}

/** `import-moodle --url` over the piped session: no browser, expiry stops the run. */
export async function importCourse(
	payload: SessionPayload,
	url: string,
	destination: string,
	code: string | null,
	limits: Limits,
	sink: LiveSink,
): Promise<ImportReport> {
	const target = courseTarget(url);
	preflightDestination(destination, target, code);
	const session = payloadSession(payload, [target.url]);
	const stage = OwnedStage.create(os.tmpdir());
	sweepDeadSessions(os.tmpdir(), stage.root);
	let result: { ok: true; report: ImportReport } | { ok: false; error: unknown };
	try {
		result = { ok: true, report: await importWith(session, target, destination, code, limits, stage, sink) };
	} catch (error) {
		result = { ok: false, error };
	}
	sink.event(phaseEvent("cleanup"));
	try {
		stage.cleanup();
	} catch (error) {
		throw new Error(`${result.ok ? "live import completed" : message(result.error)}; ${message(error)}; recover ${stage.root}`);
	}
	if (result.ok) return result.report;
	throw result.error;
}

export async function importWith(
	session: MoodleSession,
	target: CourseTarget,
	destination: string,
	code: string | null,
	limits: Limits,
	stage: OwnedStage,
	sink: LiveSink,
): Promise<ImportReport> {
	const collection = await collectWith(session, target, code, limits, stage, sink, async () => null);
	if (collection.access_expired) {
		sink.warning("auth_expired", "Moodle session expired during the import; reconnect, then import again");
	}
	try {
		await refreshExtras(session, destination, limits, stage, sink, !collection.access_expired);
	} catch (error) {
		sink.warning("extra-refresh-failed", `additional sources: ${message(error)}`);
	}
	return finishCollection(collection, destination, sink, urlActivities(session, collection, destination, limits, stage, sink));
}

export interface CourseCheck {
	result: Record<string, unknown>;
	diagnostics: Diagnostic[];
}

export interface LocalManifest {
	path: string;
	doc: TomlDocument;
}

/** `check-moodle`: crawls course pages (no file downloads) and compares them with the local manifest. Writes nothing. */
export async function checkCourse(
	payload: SessionPayload,
	url: string,
	destination: string | null,
	code: string | null,
	limits: Limits,
	sink: LiveSink,
): Promise<CourseCheck> {
	const target = courseTarget(url);
	let local: LocalManifest | null = null;
	if (destination !== null) {
		preflightDestination(destination, target, code);
		local = localManifest(destination, target);
	}
	const effective = code ?? local?.doc.root.str("code") ?? null;
	const session = payloadSession(payload, [target.url]);
	const crawl = await crawlPages(session, target, effective, limits, sink, async () => null);
	return compare(target, crawl, local);
}

/** The manifest in `destination` that belongs to `target`, if it was imported there. */
export function localManifest(destination: string, target: CourseTarget): LocalManifest | null {
	let dir = false;
	try {
		dir = fs.statSync(destination).isDirectory();
	} catch {
		dir = false;
	}
	if (!dir) return null;
	const expected = moodleSourceIdOf(target);
	for (const path of codeManifests(destination)) {
		const { doc } = load(path);
		if (doc.root.table("moodle")?.str("source_id") === expected) return { path, doc };
	}
	return null;
}

const tables = (doc: TomlDocument, key: string): Table[] => doc.root.aot(key) ?? [];
const bySource = (doc: TomlDocument, key: string, sourceId: string): Table | undefined =>
	tables(doc, key).find((t) => get(t, "source_id") === sourceId);
const pair = (owner: string, key: string): string => `${owner}\u0000${key}`;

/**
 * Mirrors publication: sections and Page/Assignment activities become entries keyed by `source_id`; files become
 * artifacts keyed by owner plus URL (aliases included).
 */
export function compare(target: CourseTarget, crawl: PageCrawl, local: LocalManifest | null): CourseCheck {
	if (crawl.access_expired) throw new LiveError("session", "expired");
	const doc = local?.doc ?? TomlDocument.parse("");
	const course = crawl.course;
	const newSections: unknown[] = [];
	const newItems: unknown[] = [];
	const newFiles: unknown[] = [];
	const retitled: unknown[] = [];
	const sections = new Set<string>();
	const items = new Set<string>();
	// Course and activity pages are generated artifacts owned by themselves.
	const artifacts = new Set<string>(
		[course.source, ...course.sections.map((s) => s.source), ...course.sections.flatMap((s) => s.activities).map((a) => a.source)].map((s) =>
			pair(s.id, urlKey(s.url)),
		),
	);
	// Section hub notes: same owner format as `saved::publish_course_with_sink`.
	for (const s of course.sections) {
		artifacts.add(pair(`${course.source.id}:cm:hub-${s.source.id.slice(s.source.id.lastIndexOf(":") + 1)}`, urlKey(s.source.url)));
	}
	const renamed = (table: Table, sourceId: string, title: string): void => {
		const old = get(table, "source_title");
		if (old !== undefined && old !== title) retitled.push({ source_id: sourceId, id: get(table, "id") ?? null, old, new: title });
	};
	const file = (owner: string, f: FileReference): void => {
		const key = pair(owner, urlKey(f.source.url));
		if (artifacts.has(key)) return;
		artifacts.add(key);
		if (artifactForUrl(doc, owner, f.source.url) === undefined) {
			newFiles.push({ source_id: f.source.id, owner_source_id: owner, title: f.label, url: f.source.url });
		}
	};
	for (const s of course.sections) {
		sections.add(s.source.id);
		const found = bySource(doc, "sections", s.source.id);
		if (found !== undefined) renamed(found, s.source.id, s.title);
		else newSections.push({ source_id: s.source.id, title: s.title });
		for (const a of s.activities) {
			if (a.kind === "page" || a.kind === "assignment") {
				items.add(a.source.id);
				const item = bySource(doc, "items", a.source.id);
				if (item !== undefined) renamed(item, a.source.id, a.title);
				else newItems.push({ source_id: a.source.id, title: a.title });
			}
			for (const f of a.files) file(a.source.id, f);
		}
		for (const f of course.direct_files.get(s.source.id) ?? []) file(course.source.id, f);
	}
	const complete = !crawl.truncated;
	const removed: { sections: unknown[]; items: unknown[]; files: unknown[] } = { sections: [], items: [], files: [] };
	if (local !== null && complete) {
		const prefix = `${course.source.id}:`;
		const ours = (t: Table): boolean => (get(t, "source_id") ?? "").startsWith(prefix) && get(t, "source_id") !== undefined;
		const entry = (t: Table) => ({ id: get(t, "id") ?? null, source_id: get(t, "source_id") ?? null, title: get(t, "title") ?? null });
		removed.sections = tables(doc, "sections")
			.filter(ours)
			.filter((t) => !sections.has(get(t, "source_id") as string))
			.map(entry);
		removed.items = tables(doc, "items")
			.filter(ours)
			.filter((t) => {
				const source = get(t, "source_id") as string;
				return !source.includes(":file:") && !items.has(source);
			})
			.map(entry);
		removed.files = tables(doc, "artifacts")
			.filter((t) => {
				const owner = get(t, "owner_source_id");
				if (owner === undefined) return false;
				if (owner !== course.source.id && !owner.startsWith(prefix)) return false;
				const aliases = t.value("source_urls");
				const urls = [get(t, "source_url"), ...(Array.isArray(aliases) ? aliases : [])].filter((u): u is string => typeof u === "string");
				return !urls.some((u) => artifacts.has(pair(owner, urlKey(u))));
			})
			.map((t) => ({
				id: get(t, "id") ?? null,
				owner_source_id: get(t, "owner_source_id") ?? null,
				source_url: get(t, "source_url") ?? null,
				path: get(t, "path") ?? null,
			}));
	}
	const changed = local === null || !(newSections.length === 0 && newItems.length === 0 && newFiles.length === 0 && retitled.length === 0);
	return {
		result: {
			course: { url: hrefOf(target.url), course_id: target.courseId, title: course.title, code: course.code },
			manifest: local === null ? null : absolute(local.path),
			status: local === null ? "not_local" : changed ? "changed" : "unchanged",
			changed,
			complete,
			pages: crawl.pages,
			new: { sections: newSections, items: newItems, files: newFiles },
			retitled,
			removed,
		},
		diagnostics: structuredClone(course.diagnostics),
	};
}
