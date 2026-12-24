// Port of the `run`/`dispatch`/`execute` surface of src/cli.rs. Text-mode lines, error texts
// and the order of validation steps follow the Rust handlers; result objects come from the
// shared core builders so the --json contract stays identical.

import * as fs from "node:fs";
import * as nodePath from "node:path";
import { errorCode } from "@fpt/core/src/errors";
import { runCrawl, runImportNode, runScanNode, sessionFromPayload } from "@fpt/core/src/import/crawl";
import { probeStartPage } from "@fpt/core/src/import/start-page";
import { runExplicit, runSelection } from "@fpt/core/src/import/live";
import { endpointId } from "@fpt/core/src/import/moodle";
import { countEvent, type ImportReport, type ImportSink, importSaved } from "@fpt/core/src/import/saved";
import { checkShare, checkSubject, listShared, syncShared } from "@fpt/core/src/import/nextcloud";
import { checkCourse, importCourse, listCourses, sessionCheck } from "@fpt/core/src/import/session";
import { importLinks, run as webRun, unresolvedLinks } from "@fpt/core/src/import/web";
import { NextcloudShare } from "@fpt/core/src/net/nextcloud";
import { splitWhitespace } from "@fpt/core/src/shared/text";
import { itemJson, linksJson, moodleSourceId, sectionsJson, subjectJson } from "@fpt/core/src/json";
import { adopt } from "@fpt/core/src/storage/adopt";
import { relativeFile, statuses } from "@fpt/core/src/storage/discovery";
import { addItem, addSection, addSubtask, rateTarget, setDoneTarget, toggleTarget } from "@fpt/core/src/storage/edit";
import { entries, field, newSubject, publishNew, rating } from "@fpt/core/src/storage/manifest";
import { createNote, discardNote } from "@fpt/core/src/storage/notes";
import { project } from "@fpt/core/src/storage/projection";
import { deleteNodeToLink, removeItemWithChildrenAsLinks } from "@fpt/core/src/storage/remove";
import { toJson } from "@fpt/core/src/serialize";
import { completionState as completion, refreshProgress } from "@fpt/core/src/storage/progress";
import { sharedJson } from "@fpt/core/src/storage/shared";
import {
	absolute,
	listSemesters,
	loadSubject,
	saveProgress,
	selectedManifest,
	semesterDir,
	subjectManifests,
} from "@fpt/core/src/storage/subjects";
import { checkCode, comparePaths, ensureDir, ioError, lastSemester, rustJoin, safePath, saveSemester, slug } from "@fpt/core/src/storage/workspace";
import type { Table } from "@fpt/core/src/toml/document";
import {
	allowed,
	expandSwitch,
	expandSwitches,
	flags,
	isHelp,
	jsonCommandError,
	liveLimits,
	type Options,
	parseGlobals,
	rustTrim,
	shellWords,
} from "./args";
import { HELP } from "./help";
import { drain, Out, StdinLines, watchStdin, writeErr, writeOut } from "./io";
import { chooseIndex, selectionDestination } from "./select";

export { Out };

/** Fetch whitelist options of the live Moodle commands. */
const WHITELIST = ["--allow-hosts", "--allow-activities"];

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function need(options: Options, key: string): string {
	const value = options.get(key);
	if (value === undefined) throw new Error(`missing ${key}`);
	return value;
}

/** Rust `selected_manifest`: `--semester` is required and validated before `--subject` is required. */
function selected(root: string, options: Options): string {
	const semester = need(options, "--semester");
	semesterDir(root, semester);
	return selectedManifest(root, semester, need(options, "--subject"));
}

const RATING_MESSAGE = "--rating must be an integer from 1 to 10";

function parseRatingInput(input: string): number {
	if (!/^[0-9]+$/.test(input)) throw new Error(RATING_MESSAGE);
	const value = BigInt(input);
	if (value < 1n || value > 10n) throw new Error(RATING_MESSAGE);
	return Number(value);
}

let stdinLines: StdinLines | undefined;

async function prompt(label: string): Promise<string | null> {
	writeOut(`${label}: `);
	stdinLines ??= new StdinLines();
	const line = await stdinLines.next();
	return line === null ? null : rustTrim(line);
}

async function fillShellOptions(args: string[]): Promise<boolean> {
	const required: readonly string[] | undefined = {
		add: ["--subject", "--section", "--kind", "--title"],
		"add-subtask": ["--subject", "--section", "--item", "--title"],
		rate: ["--subject", "--item", "--rating"],
		done: ["--subject", "--item"],
	}[args[0] ?? ""];
	if (required === undefined) return true;
	const given = flags(args.slice(1));
	for (const name of required.filter((n) => !given.has(n))) {
		const input = await prompt(name);
		if (input === null) return false;
		args.push(name, input);
	}
	return true;
}

async function shell(root: string): Promise<void> {
	writeOut("Available semesters:\n");
	await dispatch(root, ["list-semesters"], null, new Out(false));
	const saved = lastSemester(root);
	let active: string;
	for (;;) {
		const label = saved === null ? "Semester YEAR/TERM" : `Semester [${saved}] (Enter to confirm)`;
		const input = await prompt(label);
		if (input === null) return;
		const selected = input === "" ? (saved ?? "") : input;
		try {
			saveSemester(root, selected);
			active = selected;
			break;
		} catch (error) {
			writeErr(`${message(error)}\n`);
		}
	}
	writeOut(`Active semester: ${active}. Type --help for commands.\n`);
	for (let line = await prompt("fit"); line !== null; line = await prompt("fit")) {
		line = rustTrim(line);
		if (line === "") continue;
		if (line === "exit") break;
		if (line.startsWith("semester ")) {
			const input = rustTrim(line.slice("semester ".length));
			try {
				saveSemester(root, input);
				active = input;
				writeOut(`Active semester: ${active}\n`);
			} catch (error) {
				writeErr(`${message(error)}\n`);
			}
			continue;
		}
		let args: string[];
		try {
			args = shellWords(line);
			if (!(await fillShellOptions(args))) break;
		} catch (error) {
			writeErr(`${message(error)}\n`);
			continue;
		}
		try {
			await dispatch(root, args, active, new Out(false));
		} catch (error) {
			writeErr(`${message(error)}\n`);
		}
	}
}

const NO_SEMESTER_FALLBACK = new Set([
	"list-semesters",
	"import-moodle",
	"import-web",
	"crawl",
	"probe-start-page",
	"session-check",
	"check-moodle",
	"nextcloud-list",
]);

export async function dispatch(root: string, args: readonly string[], active: string | null, out: Out): Promise<void> {
	const command = args[0] ?? "--help";
	if (isHelp(args)) {
		writeOut(`${HELP}\n`);
		return;
	}
	let resolved = [...args];
	if (command === "adopt") resolved = expandSwitches(resolved);
	if (command === "crawl" || command === "import-node" || command === "scan-node") {
		resolved = expandSwitch(resolved, "--clean-names");
	}
	if (command === "nextcloud-sync") resolved = expandSwitch(resolved, "--separate");
	let options = flags(resolved.slice(1));
	const wantsFallback = !NO_SEMESTER_FALLBACK.has(command) || (command === "import-moodle" && options.get("--live") === "select");
	if (wantsFallback && !options.has("--semester")) {
		// Explicit flags bypass a malformed saved preference; defaults use only validated state.
		const fallback = active ?? lastSemester(root);
		if (fallback !== null) resolved.push("--semester", fallback);
	}
	options = flags(resolved.slice(1));
	await execute(root, command, options, out);
}

function sortedChildren(entry: Table): Table[] | undefined {
	return entry.aot("subtasks");
}

function progressSuffix(entry: Table): string {
	const bar = entry.str("progress");
	return bar === undefined ? "" : ` progress=${bar}`;
}

const ratingText = (entry: Table): string => rating(entry)?.toString() ?? "unrated";

function listChildren(out: Out, children: readonly Table[], path: string, number: string): void {
	children.forEach((child, index) => {
		const fullPath = `${path}/${field(child, "title")}`;
		const childNumber = `${number}.${index + 1}`;
		out.line(
			`  ${childNumber} ${fullPath} FILELESS rating=${ratingText(child)} done=${child.bool("done") ?? false} state=${completion(child)}${progressSuffix(child)}`,
		);
		const nested = sortedChildren(child);
		if (nested !== undefined) listChildren(out, nested, fullPath, childNumber);
	});
}

export async function execute(root: string, command: string, options: Options, out: Out): Promise<void> {
	switch (command) {
		case "import-moodle":
			return importMoodle(root, options, out);
		case "import-web": {
			allowed(options, ["--url", "--destination", "--code", "--title", "--depth", "--max-file-mib"]);
			const limits = liveLimits(options);
			const destination = need(options, "--destination");
			const url = options.get("--url");
			const report = await webRun(
				url === undefined ? [] : [url],
				destination,
				options.get("--code") ?? null,
				options.get("--title") ?? null,
				limits,
				out,
			);
			return reportImport(out, report, "web");
		}
		case "crawl": {
			allowed(options, ["--url", "--destination", "--code", "--title", "--depth", "--max-file-mib", "--allow-urls", "--allow-types", "--clean-names"]);
			const limits = liveLimits(options);
			const destination = need(options, "--destination");
			const url = options.get("--url") ?? null;
			const session = out.sessionStdin ? sessionFromPayload(await out.sessionPayload(command), url) : null;
			const report = await runCrawl(session, url, destination, options.get("--code") ?? null, options.get("--title") ?? null, limits, out);
			return reportImport(out, report, "crawl");
		}
		case "import-node": {
			allowed(options, ["--semester", "--subject", "--url", "--parent", "--max-file-mib", "--allow-urls", "--allow-types", "--clean-names"]);
			const path = selected(root, options);
			const url = need(options, "--url");
			const parentId = options.get("--parent") ?? null;
			const limits = liveLimits(options);
			const session = out.sessionStdin ? sessionFromPayload(await out.sessionPayload(command), url) : null;
			const report = await runImportNode(session, url, parentId, nodePath.dirname(path), limits, out);
			return reportImport(out, report, "crawl");
		}
		case "scan-node": {
			allowed(options, ["--semester", "--subject", "--url", "--max-file-mib", "--allow-urls", "--allow-types", "--clean-names"]);
			const path = selected(root, options);
			const url = need(options, "--url");
			const limits = liveLimits(options);
			const session = out.sessionStdin ? sessionFromPayload(await out.sessionPayload(command), url) : null;
			const result = await runScanNode(session, url, nodePath.dirname(path), limits, out);
			out.line(`Scanned ${result.title} (${result.children.length} links, ${result.children.filter((c) => c.is_new).length} new)`);
			out.result = result;
			return;
		}
		case "probe-start-page": {
			allowed(options, ["--url"]);
			const url = need(options, "--url");
			let session = null;
			if (out.sessionStdin) {
				const payload = await out.sessionPayload(command);
				try {
					session = sessionFromPayload(payload, url);
				} catch {
					// No Moodle cookies in payload yet; probe anonymously so requires_auth can be detected cleanly.
					session = null;
				}
			}
			const result = await probeStartPage(session, url);
			out.line(
				result.structured
					? `Structured start page (${result.kind}): ${result.semesters.length} semester(s)`
					: result.requires_auth
						? `Start page requires sign-in: ${result.url}`
						: `Plain start page: ${result.url}`,
			);
			out.result = result;
			return;
		}
		case "links": {
			allowed(options, ["--semester", "--subject"]);
			const path = selected(root, options);
			const notes = unresolvedLinks(path);
			for (const note of notes) {
				out.line(`${note.title} (${note.path})`);
				for (const link of note.links) {
					const status = link.status === null ? "" : `, ${link.status}`;
					out.line(`  [${link.kind}${status}] ${link.label} ${link.url}`);
				}
			}
			out.result = {
				manifest: absolute(path),
				notes: notes.map((n) => ({
					path: n.path,
					title: n.title,
					links: n.links.map((l) => ({ url: l.url, label: l.label, kind: l.kind, origin: l.origin, status: l.status, diagnostic: l.diagnostic })),
				})),
			};
			return;
		}
		case "import-links": {
			allowed(options, ["--semester", "--subject", "--urls", "--max-file-mib"]);
			const path = selected(root, options);
			const urls = splitWhitespace(need(options, "--urls"));
			const limits = liveLimits(options);
			let jar = null;
			let fit = null;
			let sites = null;
			if (out.sessionStdin) {
				const payload = await out.sessionPayload(command);
				const roots = [new URL("https://moodle.vut.cz/")];
				for (const u of urls) {
					try {
						const parsed = new URL(u);
						if (parsed.hostname === "moodle.vut.cz") roots.push(parsed);
					} catch {
						// not a URL; import_links reports it
					}
				}
				// Moodle cookies are required only for Moodle links; a retry after a third-party sign-in may carry none.
				if (roots.length > 1) jar = payload.jar(roots);
				fit = payload.fitJar();
				sites = payload.siteJar();
			}
			const report = await importLinks(urls, nodePath.dirname(path), jar, fit, sites, limits, out);
			return reportImport(out, report, "links");
		}
		case "session-check": {
			allowed(options, ["--url", "--file"]);
			const limits = liveLimits(options);
			const payload = await out.sessionPayload(command);
			out.result = await sessionCheck(payload, options.get("--url") ?? null, options.get("--file") ?? null, limits);
			return;
		}
		case "moodle-courses": {
			allowed(options, ["--semester"]);
			const semester = options.get("--semester");
			const dir = semester === undefined ? null : semesterDir(root, semester);
			const payload = await out.sessionPayload(command);
			const terms = await listCourses(payload);
			const result = [];
			for (const term of terms) {
				const courses = [];
				for (const course of term.courses) {
					let destination: string | null = null;
					let manifest: string | null = null;
					if (dir !== null && course.code !== null) {
						try {
							const found = selectionDestination(dir, course.code, course.title);
							const toml = rustJoin(found, `${course.code}.toml`);
							let file = false;
							try {
								file = fs.statSync(toml).isFile();
							} catch {
								file = false;
							}
							if (file) manifest = absolute(toml);
							destination = absolute(found);
						} catch (error) {
							out.pushWarning("destination-unresolved", `${course.url}: ${message(error)}`);
						}
					}
					courses.push({
						url: course.url,
						course_id: endpointId(course.url, "/course/view.php") ?? null,
						title: course.title,
						code: course.code,
						destination,
						manifest,
					});
				}
				result.push({ title: term.title, courses });
			}
			out.result = { semester: semester ?? null, terms: result };
			return;
		}
		case "check-moodle": {
			allowed(options, ["--url", "--destination", "--code", "--depth", ...WHITELIST]);
			const url = need(options, "--url");
			const limits = liveLimits(options);
			const payload = await out.sessionPayload(command);
			const check = await checkCourse(payload, url, options.get("--destination") ?? null, options.get("--code") ?? null, limits, out);
			out.diagnostics(check.diagnostics, false);
			out.result = check.result;
			return;
		}
		case "nextcloud-check":
		case "nextcloud-sync": {
			const sync = command === "nextcloud-sync";
			allowed(options, ["--semester", "--subject", ...(sync ? ["--allow-types", "--max-file-mib", "--separate"] : [])]);
			const separate = options.get("--separate") ?? "false";
			if (separate !== "true" && separate !== "false") throw new Error("--separate must be true or false");
			// A link can be checked before the workspace has a semester.
			const semester = sync || options.has("--subject") ? need(options, "--semester") : options.get("--semester");
			const dir = semester === undefined ? null : semesterDir(root, semester);
			const code = sync ? need(options, "--subject") : options.get("--subject");
			if (code !== undefined) checkCode(code);
			const limits = liveLimits(options);
			const payload = await out.sharePayload(command);
			const share = new NextcloudShare(payload.token, out.abort.signal);
			try {
				if (code === undefined || semester === undefined) out.result = await checkShare(share, dir);
				else if (sync) out.result = await syncShared(share, root, semester, code, { ...payload, separate: separate === "true" }, limits, out);
				else out.result = await checkSubject(share, code, root);
			} finally {
				await share.close();
			}
			return;
		}
		case "nextcloud-list": {
			allowed(options, ["--subject"]);
			const code = need(options, "--subject");
			checkCode(code);
			const payload = await out.sharePayload(command);
			const share = new NextcloudShare(payload.token, out.abort.signal);
			try {
				out.result = await listShared(share, code);
			} finally {
				await share.close();
			}
			return;
		}
		case "create-subject":
			return createSubject(root, options, out);
		case "list-semesters": {
			allowed(options, []);
			const semesters = listSemesters(root);
			for (const semester of semesters) out.line(semester);
			out.result = { semesters };
			return;
		}
		case "list-subjects":
			return listSubjects(root, options, out);
		case "add-section":
		case "add":
		case "add-subtask":
		case "register":
		case "list-items":
		case "list-sections":
		case "rate":
		case "done":
		case "delete-node":
		case "remove-item":
			return studyCommand(root, command, options, out);
		case "adopt":
			return adoptCommand(root, options, out);
		case "project-notes":
			return projectNotes(root, options, out);
		default:
			throw new Error(`unknown command: ${command}\n${HELP}`);
	}
}

async function importMoodle(root: string, options: Options, out: Out): Promise<void> {
	const command = "import-moodle";
	if (out.sessionStdin) {
		if (["--html", "--live", "--browser"].some((k) => options.has(k)) || !options.has("--url")) {
			throw new Error("--session-stdin requires import-moodle --url without --browser");
		}
		allowed(options, ["--url", "--destination", "--depth", "--max-file-mib", "--code", ...WHITELIST]);
		const limits = liveLimits(options);
		const destination = need(options, "--destination");
		const payload = await out.sessionPayload(command);
		const report = await importCourse(payload, need(options, "--url"), destination, options.get("--code") ?? null, limits, out);
		return reportImport(out, report, "live");
	}
	if (options.has("--live")) {
		allowed(options, ["--live", "--semester", "--browser", "--depth", "--max-file-mib", "--code", ...WHITELIST]);
		if (options.get("--live") !== "select") throw new Error("--live must be select");
		const dir = semesterDir(root, need(options, "--semester"));
		let isDir = false;
		try {
			isDir = fs.statSync(dir).isDirectory();
		} catch {
			isDir = false;
		}
		if (!isDir) throw new Error("selected semester directory does not exist");
		const limits = liveLimits(options);
		const wanted = options.get("--code");
		if (wanted !== undefined) checkCode(wanted);
		const report = await runSelection(options.get("--browser") ?? null, limits, out, async (terms) => {
			terms.forEach((term, i) => writeOut(`${i + 1}. ${term.title}\n`));
			const warn = (text: string) => writeErr(`${text}\n`);
			const term = terms[await chooseIndex("Choose Moodle term", terms.length, prompt, warn)] as (typeof terms)[number];
			term.courses.forEach((course, i) => writeOut(`${i + 1}. ${course.title} [${course.code ?? "?"}]\n`));
			const course = term.courses[await chooseIndex("Choose one course", term.courses.length, prompt, warn)] as (typeof term.courses)[number];
			let code: string;
			if (wanted !== undefined && course.code !== null && wanted !== course.code) throw new Error("--code conflicts with selected course");
			if (wanted !== undefined) code = wanted;
			else if (course.code !== null) code = course.code;
			else {
				const input = await prompt("Course code");
				if (input === null) throw new Error("selection cancelled");
				checkCode(input);
				code = input;
			}
			return [course.url, code, selectionDestination(dir, code, course.title)];
		});
		return reportImport(out, report, "live");
	}
	if (options.has("--html") && options.has("--url")) throw new Error("--html and --url are mutually exclusive");
	if (options.has("--url")) {
		allowed(options, ["--url", "--destination", "--browser", "--depth", "--max-file-mib", "--code", ...WHITELIST]);
		const limits = liveLimits(options);
		const destination = need(options, "--destination");
		const report = await runExplicit(need(options, "--url"), destination, options.get("--browser") ?? null, limits, options.get("--code") ?? null, out);
		return reportImport(out, report, "live");
	}
	allowed(options, ["--html", "--destination", "--code"]);
	const sink: ImportSink = { event: (event) => out.event(event), cancelled: () => out.abort.signal.aborted };
	const report = await importSaved(need(options, "--html"), need(options, "--destination"), options.get("--code") ?? null, sink);
	out.event(countEvent("publish", report.work_items, report.work_items));
	for (const change of report.organisation) out.line(`organisation: ${change.title} (${change.reason})`);
	reportImport(out, report, "offline");
}

function reportImport(out: Out, report: ImportReport, mode: string): void {
	out.line(`${report.manifest} (${mode}; ${report.work_items} work items)`);
	if (report.root_note !== null) out.line(`Markdown: ${report.root_note}`);
	out.result = {
		manifest: absolute(report.manifest),
		root_note: report.root_note,
		work_items: report.work_items,
		mode,
		organisation: report.organisation.map((c) => ({ source_id: c.source_id, work_item_id: c.work_item_id, title: c.title, reason: c.reason })),
	};
	out.diagnostics(report.diagnostics, mode === "offline");
}

function createSubject(root: string, options: Options, out: Out): void {
	allowed(options, ["--semester", "--code", "--title"]);
	const dir = semesterDir(root, need(options, "--semester"));
	const code = need(options, "--code");
	checkCode(code);
	const title = need(options, "--title");
	const folderSlug = slug(title);
	for (const path of subjectManifests(dir)) {
		if (loadSubject(path).doc.root.str("code") === code || nodePath.basename(path) === `${code}.toml`) {
			throw new Error(`subject code already exists: ${code}`);
		}
	}
	const subject = rustJoin(dir, `${code}-${folderSlug}`);
	safePath(subject);
	if (fs.existsSync(subject)) throw new Error(`subject path already exists: ${subject}`);
	ensureDir(subject);
	const path = rustJoin(subject, `${code}.toml`);
	publishNew(path, newSubject(code, title));
	out.line(path);
	out.result = { manifest: absolute(path), folder: absolute(subject) };
}

function listSubjects(root: string, options: Options, out: Out): void {
	allowed(options, ["--semester"]);
	const dir = semesterDir(root, need(options, "--semester"));
	const subjects = [];
	for (const path of subjectManifests(dir)) {
		const { doc } = loadSubject(path);
		const stats = refreshProgress(doc);
		const code = doc.root.str("code");
		if (code === undefined) throw new Error(`${path}: missing code`);
		const title = doc.root.str("title");
		if (title === undefined) throw new Error(`${path}: missing title`);
		out.line(`${code} ${title} ${stats}`);
		subjects.push({ ...subjectJson(path, doc), moodle_source_id: moodleSourceId(doc), progress: stats.toJSON() });
	}
	out.result = { subjects };
}

const STUDY_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	"add-section": ["--semester", "--subject", "--title"],
	add: ["--semester", "--subject", "--title", "--section", "--kind"],
	"add-subtask": ["--semester", "--subject", "--section", "--item", "--title", "--rating"],
	register: ["--semester", "--subject", "--title", "--section", "--path"],
	rate: ["--semester", "--subject", "--section", "--item", "--rating"],
	done: ["--semester", "--subject", "--section", "--item", "--set"],
	"list-items": ["--semester", "--subject"],
	"list-sections": ["--semester", "--subject"],
	"delete-node": ["--semester", "--subject", "--id"],
	"remove-item": ["--semester", "--subject", "--id"],
};

function studyCommand(root: string, command: string, options: Options, out: Out): void {
	allowed(options, STUDY_OPTIONS[command] ?? []);
	const path = selected(root, options);
	const { doc, bytes } = loadSubject(path);
	const subject = options.get("--subject") ?? "";
	switch (command) {
		case "add-section": {
			const id = addSection(doc, need(options, "--title"));
			saveProgress(path, doc, bytes);
			out.line(id);
			out.result = { id, manifest: absolute(path) };
			return;
		}
		case "list-sections": {
			const stats = saveProgress(path, doc, bytes);
			for (const entry of entries(doc, "sections")) out.line(`${field(entry, "id")} ${field(entry, "title")}`);
			out.line(`${subject} ${stats}`);
			out.result = { sections: sectionsJson(doc), progress: stats.toJSON() };
			return;
		}
		case "add": {
			const section = need(options, "--section");
			const kind = need(options, "--kind");
			if (kind !== "note" && kind !== "task") throw new Error("--kind must be note or task");
			const title = need(options, "--title");
			const filename = kind === "note" ? `${slug(title).toLowerCase()}.md` : undefined;
			const id = addItem(doc, section, kind, title, filename);
			const note = filename === undefined ? undefined : rustJoin(nodePath.dirname(path), filename);
			const initial = Buffer.from(`# ${title}\n`, "utf8");
			if (note !== undefined) createNote(note, initial);
			try {
				saveProgress(path, doc, bytes);
			} catch (error) {
				if (note !== undefined) discardNote(note, initial, error);
				throw error;
			}
			out.line(id);
			out.result = { id, note: note === undefined ? null : absolute(note), manifest: absolute(path) };
			return;
		}
		case "add-subtask": {
			const section = need(options, "--section");
			const item = need(options, "--item");
			const title = need(options, "--title");
			const given = options.get("--rating");
			const weight = given === undefined ? undefined : parseRatingInput(given);
			addSubtask(doc, section, item, title, weight);
			const stats = saveProgress(path, doc, bytes);
			out.line(`${item}/${title}`);
			out.line(`${subject} ${stats}`);
			out.result = { address: `${item}/${title}`, progress: stats.toJSON(), manifest: absolute(path) };
			return;
		}
		case "register": {
			const relative = need(options, "--path");
			const file = relativeFile(nodePath.dirname(path), relative);
			let isFile: boolean;
			try {
				isFile = fs.statSync(file).isFile();
			} catch (error) {
				throw ioError(file, error);
			}
			if (!isFile) throw new Error(`not a regular file: ${file}`);
			if (comparePaths(file, path) === 0) throw new Error("cannot register subject manifest");
			const section = need(options, "--section");
			const title = need(options, "--title");
			const id = addItem(doc, section, "note", title, relative);
			saveProgress(path, doc, bytes);
			out.line(id);
			out.result = { id, manifest: absolute(path) };
			return;
		}
		case "list-items": {
			const found = statuses(nodePath.dirname(path), doc);
			const roots = entries(doc, "items");
			for (const entry of roots) for (const key of ["section", "kind", "title"]) field(entry, key);
			const stats = saveProgress(path, doc, bytes);
			const numbers = new Map<string, number>();
			const items: ReturnType<typeof itemJson>[] = [];
			roots.forEach((entry, index) => {
				const status = found.statuses[index] ?? "";
				const section = field(entry, "section");
				const number = (numbers.get(section) ?? 0) + 1;
				numbers.set(section, number);
				out.line(
					`${field(entry, "id")} ${section} ${field(entry, "kind")} ${field(entry, "title")} ${status} rating=${ratingText(entry)} done=${entry.bool("done") ?? false} state=${completion(entry)} number=${number}${progressSuffix(entry)}`,
				);
				const children = sortedChildren(entry);
				if (children !== undefined) listChildren(out, children, field(entry, "title"), String(number));
				if (out.json) items.push(itemJson(doc, entry, section, status, field(entry, "id"), String(number), false));
			});
			for (const relative of found.untracked) out.line(`UNTRACKED ${relative}`);
			out.line(`${subject} ${stats}`);
			const shared = sharedJson(nodePath.dirname(path), doc);
			out.result = {
				subject: subjectJson(path, doc),
				sections: sectionsJson(doc),
				items,
				links: linksJson(doc),
				...(shared === undefined ? {} : { shared }),
				untracked: found.untracked,
				progress: stats.toJSON(),
			};
			return;
		}
		case "rate": {
			const item = need(options, "--item");
			const weight = parseRatingInput(need(options, "--rating"));
			rateTarget(doc, options.get("--section"), item, weight);
			const stats = saveProgress(path, doc, bytes);
			out.line(`${item} rating=${weight}`);
			out.line(`${subject} ${stats}`);
			out.result = { item, rating: weight, progress: stats.toJSON(), manifest: absolute(path) };
			return;
		}
		case "done": {
			const item = need(options, "--item");
			const section = options.get("--section");
			const wanted = options.get("--set");
			let done: boolean;
			if (wanted === undefined) done = toggleTarget(doc, section, item);
			else if (wanted === "true" || wanted === "false") done = setDoneTarget(doc, section, item, wanted === "true");
			else throw new Error("--set must be true or false");
			const stats = saveProgress(path, doc, bytes);
			out.line(`${item} done=${done}`);
			out.line(`${subject} ${stats}`);
			out.result = { item, done, progress: stats.toJSON(), manifest: absolute(path) };
			return;
		}
		case "delete-node": {
			const targetId = need(options, "--id");
			const outcome = deleteNodeToLink(nodePath.dirname(path), doc, targetId);
			saveProgress(path, doc, bytes);
			out.line(`${targetId} -> ${outcome.linkId ?? "removed"}`);
			out.result = {
				link_id: outcome.linkId,
				removed_items: outcome.removedItems,
				removed_links: outcome.removedLinks,
				manifest: absolute(path),
			};
			return;
		}
		case "remove-item": {
			const targetId = need(options, "--id");
			const outcome = removeItemWithChildrenAsLinks(nodePath.dirname(path), doc, targetId);
			saveProgress(path, doc, bytes);
			out.line(`removed ${targetId}`);
			out.result = {
				removed_items: outcome.removedItems,
				removed_links: outcome.removedLinks,
				created_links: outcome.createdLinks,
				manifest: absolute(path),
			};
			return;
		}
		default:
			throw new Error(`unknown command: ${command}`);
	}
}

async function adoptCommand(root: string, options: Options, out: Out): Promise<void> {
	allowed(options, ["--semester", "--folder", "--apply", "--base-sha256", "--code", "--title"]);
	const request: Parameters<typeof adopt>[1] = {
		semester: need(options, "--semester"),
		folder: need(options, "--folder"),
		apply: options.get("--apply") === "true",
	};
	const base = options.get("--base-sha256");
	if (base !== undefined) request.baseSha256 = base;
	const code = options.get("--code");
	if (code !== undefined) request.code = code;
	const title = options.get("--title");
	if (title !== undefined) request.title = title;
	const result = await adopt(root, request, { onEvent: (event) => out.event(event), signal: out.abort.signal });
	out.line(`${result.mode}: ${result.sections.length} sections, ${result.items.length} items, ${result.skipped.length} skipped`);
	out.result = result;
}

function projectNotes(root: string, options: Options, out: Out): void {
	allowed(options, ["--semester", "--subject"]);
	const path = selected(root, options);
	const { doc } = loadSubject(path);
	const report = project(nodePath.dirname(path), doc);
	for (const written of report.written) out.line(`written ${written}`);
	out.diagnostics(
		report.skipped.map(([p, reason]) => ({ source_id: p, code: "projection-skipped", message: `${p}: ${reason}` })),
		true,
	);
	out.line(`${report.written.length} written, ${report.unchanged} unchanged, ${report.skipped.length} skipped`);
	out.result = {
		written: report.written,
		unchanged: report.unchanged,
		skipped: report.skipped.map(([p, reason]) => ({ path: p, reason })),
	};
}

/** Runs the CLI and resolves to its exit code (0 or 1). */
export async function run(argv: readonly string[]): Promise<number> {
	const { globals, error } = parseGlobals(argv);
	const { json, events, sessionStdin, args } = globals;
	// JSON mode promises an empty stderr: Node runtime warnings are dropped, not printed.
	if (json) {
		process.removeAllListeners("warning");
		process.on("warning", () => {});
	}
	process.stdout.on("error", () => {});
	process.stderr.on("error", () => {});
	const out = new Out(json);
	out.sessionStdin = sessionStdin;
	if (events && error === undefined) {
		out.events = true;
		// Session commands start the watcher after reading their payload line.
		if (!sessionStdin) watchStdin(out);
	}
	let failure: string | undefined = error;
	if (failure === undefined) {
		try {
			const root = globals.root ?? process.cwd();
			safePath(root);
			if (json) {
				const interactive = jsonCommandError(args);
				if (interactive !== undefined) throw new Error(interactive);
				await dispatch(root, args, null, out);
			} else if (args.length === 0) {
				await shell(root);
			} else {
				await dispatch(root, args, null, out);
			}
		} catch (caught) {
			failure = message(caught);
		}
	}
	if (json) {
		const command = args[0] ?? "";
		const envelope =
			failure === undefined
				? { v: 1, ok: true, command, result: out.result, warnings: out.warnings }
				: { v: 1, ok: false, command, error: { code: errorCode(failure), message: failure }, warnings: out.warnings };
		writeOut(`${toJson(envelope)}\n`);
	} else if (failure !== undefined) {
		writeErr(`${failure}\n`);
	}
	await Promise.all([drain(process.stdout), drain(process.stderr)]);
	// An open stdin (events watcher, shell) would keep the process alive.
	try {
		process.stdin.destroy();
	} catch {
		// stdin may not exist when the process was started with a closed descriptor
	}
	return failure === undefined ? 0 : 1;
}
