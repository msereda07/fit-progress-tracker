// Pure logic for the start view: event stream -> progress/outcome rows, adopt plan
// model, import result model. Must not import "obsidian": it is unit-tested in Node.

import { isAbsolute, join, relative, sep } from "path";
import type {
	AdoptNeed,
	AdoptResult,
	Attachment,
	CatalogSemester,
	ImportEvent,
	Item,
	ListItemsResult,
	NoteLinks,
	Progress,
	StartPageCatalog,
} from "../contract";
import { toNumber } from "../num";

// ---- semesters and counts ----

const SEMESTER = /^(\d{4})-(\d{4})\/(winter|summer)$/;

export function isSemester(value: string): boolean {
	const match = SEMESTER.exec(value);
	return match !== null && Number(match[1]) + 1 === Number(match[2]);
}

/** "2026-2027/winter" -> "2026–2027 / Winter" (en dash, as designed). */
export function semesterLabel(semester: string): string {
	const match = SEMESTER.exec(semester);
	if (!match) return semester;
	const term = match[3] === "winter" ? "Winter" : "Summer";
	return `${match[1]}\u2013${match[2]} / ${term}`;
}

/** Listed semesters plus the configured one, oldest first, without duplicates. */
export function semesterOptions(listed: string[], configured: string): string[] {
	const all = new Set(listed);
	if (configured && isSemester(configured)) all.add(configured);
	return [...all].sort();
}

/** The configured semester when selectable, else the latest one, else "". */
export function pickSemester(options: string[], configured: string): string {
	if (configured && options.includes(configured)) return configured;
	return options[options.length - 1] ?? "";
}

/** "54% done, 12 items not rated yet": all subjects together, weighted like the progress of one. null without items. */
export function semesterProgress(subjects: readonly { progress: Progress }[]): string | null {
	const sum = (key: "completed_weight" | "total_weight" | "unrated_items"): number =>
		subjects.reduce((total, { progress }) => total + toNumber(progress[key]), 0);
	const [total, unrated] = [sum("total_weight"), sum("unrated_items")];
	const parts = [
		total > 0 ? `${Math.floor((100 * sum("completed_weight")) / total)}% done` : null,
		unrated > 0 ? `${plural(unrated, "item", "items")} not rated yet` : null,
	];
	return parts.filter((part) => part !== null).join(", ") || null;
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

// ---- local folder selection ----

/** Vault folders worth offering: no vault root, no hidden folders such as .obsidian. */
export function vaultFolderChoices(paths: string[]): string[] {
	return paths
		.filter((path) => path !== "" && path !== "/" && !path.split("/").some((segment) => segment.startsWith(".")))
		.sort((a, b) => a.localeCompare(b));
}

export type FolderArg = { ok: true; folder: string } | { ok: false; message: string };

/** `--folder` is relative to the workspace root, the picker returns a vault-relative path. */
export function folderArg(workspaceRoot: string, vaultBase: string, vaultRelative: string): FolderArg {
	if (!workspaceRoot || !vaultBase) return { ok: false, message: "The vault has no folder on disk." };
	const rel = relative(workspaceRoot, join(vaultBase, vaultRelative));
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
		return { ok: false, message: "Choose a folder inside the workspace root." };
	}
	return { ok: true, folder: rel.split(sep).join("/") };
}

// ---- failure wording ----

/** Short human reason for a failed file, from a CLI code ("http-status") or a stored diagnostic. */
export function failureLabel(code?: string | null, message?: string | null): string {
	const text = `${code ?? ""} ${message ?? ""}`.toLowerCase();
	if (/expired/.test(text)) return "Session expired";
	if (/login-page/.test(text)) return "Separate login required";
	if (/denied|forbidden|protection|403|401/.test(text)) return "Access denied";
	if (/time-?out|timed out/.test(text)) return "Request timed out";
	if (/size-limit|too large/.test(text)) return "File too large";
	const detail = (code ?? "").trim() || (message ?? "").trim();
	if (!detail) return "Failed";
	const words = detail.replace(/[-_]/g, " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---- activity: events -> progress and outcome rows ----

export type ActivitySource = "local-folder" | "saved-import" | "moodle-import" | "links-import" | "crawl" | "nextcloud";
export type ActivityStatus = "running" | "cancelling" | "done" | "failed" | "cancelled";
export type RowState = "done" | "failed" | "muted";

export interface OutcomeRow {
	id: string;
	label: string;
	/** Right-aligned outcome text, e.g. "Downloaded" or "Access denied". */
	outcome: string;
	state: RowState;
	message: string | null;
}

export interface Activity {
	source: ActivitySource;
	/** "IAL–Algoritmy" once known. */
	subject: string | null;
	status: ActivityStatus;
	phase: string | null;
	done: number;
	total: number | null;
	rows: OutcomeRow[];
	failedFiles: number;
	error: string | null;
	summary: string | null;
}

const MAX_ROWS = 1000;

export function startActivity(source: ActivitySource, subject: string | null = null): Activity {
	return {
		source,
		subject,
		status: "running",
		phase: null,
		done: 0,
		total: null,
		rows: [],
		failedFiles: 0,
		error: null,
		summary: null,
	};
}

export function activitySubject(code: string | null, title: string | null): string | null {
	if (!code) return null;
	return title && title !== code ? `${code}\u2013${title}` : code;
}

function fileRow(event: Extract<ImportEvent, { event: "file" }>): OutcomeRow {
	switch (event.outcome) {
		case "downloaded":
			return { id: event.source_id, label: event.title, outcome: "Downloaded", state: "done", message: null };
		case "unchanged":
			return { id: event.source_id, label: event.title, outcome: "Up to date", state: "done", message: null };
		case "skipped":
			return {
				id: event.source_id,
				label: event.title,
				outcome: "Skipped",
				state: "muted",
				message: event.message ?? null,
			};
		default:
			return {
				id: event.source_id,
				label: event.title,
				outcome: failureLabel(event.code, event.message),
				state: "failed",
				message: event.message ?? null,
			};
	}
}

/** Fold one CLI event into the activity. Events after a terminal status are ignored. */
export function reduceEvent(activity: Activity, event: ImportEvent): Activity {
	if (activity.status === "done" || activity.status === "failed" || activity.status === "cancelled") return activity;
	switch (event.event) {
		case "phase":
			return { ...activity, phase: event.phase, done: 0, total: null };
		case "count":
			return { ...activity, phase: event.phase, done: event.done, total: event.total };
		case "file": {
			const row = fileRow(event);
			const rows = [...activity.rows, row].slice(-MAX_ROWS);
			return {
				...activity,
				phase: event.phase,
				done: event.done,
				total: event.total,
				rows,
				failedFiles: activity.failedFiles + (row.state === "failed" ? 1 : 0),
			};
		}
		default:
			return activity;
	}
}

export function markCancelling(activity: Activity): Activity {
	return activity.status === "running" ? { ...activity, status: "cancelling" } : activity;
}

export function finishActivity(
	activity: Activity,
	status: "done" | "failed" | "cancelled",
	detail: { error?: string; rows?: OutcomeRow[]; summary?: string } = {},
): Activity {
	return {
		...activity,
		status,
		error: detail.error ?? null,
		rows: detail.rows ?? activity.rows,
		summary: detail.summary ?? activity.summary,
		done: status === "done" && activity.total !== null ? activity.total : activity.done,
	};
}

export function phaseText(activity: Activity): string {
	switch (activity.status) {
		case "cancelling":
			return "Cancelling import\u2026";
		case "cancelled":
			return "Import cancelled";
		case "failed":
			return activity.error ?? "Import failed";
		case "done":
			return activity.source === "local-folder" ? "Folder indexed" : "Import complete";
		default:
			break;
	}
	switch (activity.phase) {
		case "scan":
			return "Scanning folder";
		case "index":
			return "Indexing existing files";
		case "commit":
			return "Saving progress";
		case "login":
			return "Waiting for sign-in";
		case "course":
			return "Reading course";
		case "crawl":
			return "Crawling pages and files";
		case "pages":
			return activity.source === "crawl" ? "Crawling pages" : "Reading course pages";
		case "files":
			return activity.source === "crawl" ? "Downloading files" : "Downloading course files";
		case "publish":
			return activity.source === "saved-import" ? "Importing saved page" : "Publishing notes and files";
		case "cleanup":
			return "Cleaning up";
		default:
			return "Starting";
	}
}

/** "42 of 64 files"; empty while nothing is countable yet. */
export function countLabel(activity: Activity): string {
	const unit =
		activity.phase === "publish" ? "items" : activity.phase === "pages" ? "pages" : "files";
	if (activity.phase === "commit") return "";
	if (activity.total !== null) return `${activity.done} of ${activity.total} ${unit}`;
	return activity.done > 0 ? `${activity.done} ${unit}` : "";
}

/** 0..1 for a determinate bar, null while the total is unknown. */
export function progressFraction(activity: Activity): number | null {
	if (activity.status === "done") return 1;
	if (activity.total === null || activity.total <= 0) return null;
	return Math.min(1, activity.done / activity.total);
}

/** The newest rows, oldest of those first (the card shows three). */
export function visibleRows(activity: Activity, limit = 3): OutcomeRow[] {
	return activity.rows.slice(-limit);
}

export function isActive(activity: Activity | null): boolean {
	return activity !== null && (activity.status === "running" || activity.status === "cancelling");
}

// ---- adopt: plan card and final rows ----

export interface PlanModel {
	/** "Add IAL–Algoritmy" */
	heading: string;
	lines: string[];
	needs: AdoptNeed[];
	code: string;
	title: string;
	/** Set when the folder is outside the selected semester; applying is blocked. */
	placementWarning: string | null;
	nothingToAdd: boolean;
	canApply: boolean;
}

export function planModel(plan: AdoptResult, semester: string): PlanModel {
	const newSections = plan.sections.filter((s) => s.new).length;
	const lines = [
		`${plural(plan.items.length, "new item", "new items")} in ${plural(newSections, "new section", "new sections")}`,
	];
	if (plan.skipped.length > 0) lines.push(`${plan.skipped.length} skipped (hidden or unsupported)`);
	if (plan.existing.items > 0) {
		lines.push(`${plural(plan.existing.items, "existing item", "existing items")} keep their ratings and completion`);
	}
	const outside = plan.placement === "outside-semester";
	const placementWarning = outside
		? `This folder is outside ${semesterLabel(semester)}. Move it to ${plan.suggested_path ?? "the semester folder"} so it appears in your subjects.`
		: null;
	const nothingToAdd = plan.manifest !== null && plan.items.length === 0 && newSections === 0;
	return {
		heading: plan.code ? `Add ${activitySubject(plan.code, plan.title)}` : "Add folder",
		lines,
		needs: plan.needs,
		code: plan.code ?? "",
		title: plan.title ?? "",
		placementWarning,
		nothingToAdd,
		canApply: !outside,
	};
}

export interface CodeTitleCheck {
	code: string;
	title: string;
	errors: { code?: string; title?: string };
	valid: boolean;
}

/** Validate the missing-code/title prompt. Codes are upper-cased like the CLI requires. */
export function checkCodeTitle(input: { code: string; title: string }, needs: AdoptNeed[]): CodeTitleCheck {
	const code = input.code.trim().toUpperCase();
	const title = input.title.trim();
	const errors: { code?: string; title?: string } = {};
	if (needs.includes("code") && !/^[A-Z0-9]+$/.test(code)) {
		errors.code = "Use capital letters and digits, e.g. IAL.";
	}
	if (needs.includes("title") && title === "") errors.title = "Enter a subject title.";
	return { code, title, errors, valid: Object.keys(errors).length === 0 };
}

/** Rows shown after a plan or apply: the manifest first, then one row per section. */
export function adoptRows(result: AdoptResult): OutcomeRow[] {
	const rows: OutcomeRow[] = [];
	if (result.manifest) {
		rows.push({
			id: "manifest",
			label: lastSegment(result.manifest),
			outcome: result.existing.items > 0 ? "Progress loaded" : "Subject created",
			state: "done",
			message: null,
		});
	}
	for (const section of result.sections) {
		rows.push({
			id: `section:${section.title}`,
			label: section.title,
			outcome: section.new ? "Section indexed" : "Section found",
			state: "done",
			message: null,
		});
	}
	return rows;
}

/** "4 sections found · Existing ratings and completion retained" */
export function adoptSummary(result: AdoptResult): string {
	const parts = [`${plural(result.sections.length, "section", "sections")} found`];
	if (result.existing.items > 0) parts.push("Existing ratings and completion retained");
	if (result.skipped.length > 0) parts.push(`${result.skipped.length} skipped`);
	return parts.join(" \u00b7 ");
}

// ---- import result and failure review ----

export interface FailureRow {
	id: string;
	name: string;
	reason: string;
	sourceUrl: string | null;
	itemTitle: string;
}

export interface ImportOutcome {
	headline: string;
	/** "2 files need attention"; null when everything is ready. */
	attention: string | null;
	body: string;
	readyFiles: number;
	failures: FailureRow[];
}

const OK_STATUSES = ["local", "generated"];
const ATTENTION_STATUSES = ["failed", "unavailable", "ambiguous"];

export function lastSegment(path: string): string {
	const trimmed = path.replace(/[?#].*$/, "").replace(/[\\/]+$/, "");
	const segment = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

function statusReason(attachment: Attachment): string {
	if (attachment.diagnostic) return failureLabel(null, attachment.diagnostic);
	switch (attachment.status) {
		case "unavailable":
			return "Not available";
		case "ambiguous":
			return "Needs review";
		default:
			return "Download failed";
	}
}

function collectAttachments(items: Item[], into: { item: Item; attachment: Attachment }[]): void {
	for (const item of items) {
		for (const attachment of item.attachments) into.push({ item, attachment });
		collectAttachments(item.subtasks, into);
	}
}

/** Summarise a finished import from the stored artifact states (`list-items`). */
export function importOutcome(snapshot: ListItemsResult | null): ImportOutcome {
	const attachments: { item: Item; attachment: Attachment }[] = [];
	if (snapshot) collectAttachments(snapshot.items, attachments);
	const ready = attachments.filter(({ attachment }) => attachment.status !== null && OK_STATUSES.includes(attachment.status)).length;
	const failures = attachments
		.filter(({ attachment }) => attachment.status !== null && ATTENTION_STATUSES.includes(attachment.status))
		.map(({ item, attachment }): FailureRow => ({
			id: attachment.id ?? attachment.path ?? attachment.source_url ?? item.title,
			name: attachment.path
				? lastSegment(attachment.path)
				: attachment.source_url
					? lastSegment(attachment.source_url) || item.title
					: item.title,
			reason: statusReason(attachment),
			sourceUrl: attachment.source_url,
			itemTitle: item.title,
		}));
	const readyText = ready > 0 ? `Notes and ${plural(ready, "file", "files")} are ready.` : "Notes are ready.";
	return {
		headline: "Course imported",
		attention:
			failures.length === 0
				? null
				: failures.length === 1
					? "1 file needs attention"
					: `${failures.length} files need attention`,
		body:
			failures.length === 0
				? readyText
				: `${readyText} Failed files keep their source links and can be reviewed individually.`,
		readyFiles: ready,
		failures,
	};
}

// ---- "More": unresolved links ----

/** Notes whose title, link label or URL matches `query`; empty query keeps all. */
export function filterLinks(notes: NoteLinks[], query: string): NoteLinks[] {
	const q = query.trim().toLowerCase();
	if (q === "") return notes;
	return notes
		.map((note) => {
			if (note.title.toLowerCase().includes(q) || note.path.toLowerCase().includes(q)) return note;
			return {
				...note,
				links: note.links.filter((l) => l.label.toLowerCase().includes(q) || l.url.toLowerCase().includes(q)),
			};
		})
		.filter((note) => note.links.length > 0);
}

export function linkCount(notes: NoteLinks[]): number {
	return new Set(notes.flatMap((n) => n.links.map((l) => l.url))).size;
}

/** True when a picked link is a Moodle link, which must be fetched with the Moodle session. */
export function linksNeedSession(notes: NoteLinks[], selected: ReadonlySet<string>): boolean {
	return notes.some((n) => n.links.some((l) => l.origin === "moodle" && selected.has(l.url)));
}

export function importMoreLabel(count: number): string {
	return count === 0 ? "Import more" : `Import more (${count})`;
}

/** Subject code from a manifest path such as ".../IAL.toml". */
export function manifestCode(manifest: string): string {
	return lastSegment(manifest).replace(/\.toml$/i, "");
}

export interface ImportedSubject {
	semester: string;
	code: string;
	manifest: string;
	source: "adopt" | "import";
}

/** Folder for a saved-page import: a plain name inside the semester folder. */
export function savedImportDestination(
	workspaceRoot: string,
	semester: string,
	folderName: string,
): { ok: true; destination: string } | { ok: false; message: string } {
	const name = folderName.trim();
	if (!isSemester(semester)) return { ok: false, message: "Choose a semester first." };
	if (name === "" || name === "." || name === ".." || /[\\/]/.test(name)) {
		return { ok: false, message: "Enter a folder name without slashes." };
	}
	return { ok: true, destination: join(workspaceRoot, ...semester.split("/"), name) };
}

/** Derive a fallback uppercase subject code from a URL when the user leaves the code blank. */
export function defaultCrawlCode(inputUrl: string): string {
	try {
		const url = new URL(inputUrl);
		const parts = url.pathname.split("/").filter(Boolean);
		for (let i = parts.length - 1; i >= 0; i--) {
			const cleaned = parts[i].replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
			if (cleaned.length >= 2 && cleaned.length <= 12 && !["INDEX", "VIEW", "COURSE", "PUBLIC", "LOCAL", "CUSTOMFRONTPAGE"].includes(cleaned)) {
				return cleaned;
			}
		}
		const hostPart = url.hostname.split(".").find((s) => s !== "www" && s.length >= 2) ?? "WEB";
		const cleanedHost = hostPart.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 10);
		return cleanedHost || "WEB";
	} catch {
		return "WEB";
	}
}

/** Validate and compute the destination folder for a generic crawl import. */
export function crawlDestination(
	workspaceRoot: string,
	semester: string,
	rawCode: string,
	rawTitle: string,
	url: string,
): { ok: true; code: string; title: string | null; destination: string } | { ok: false; message: string } {
	if (!workspaceRoot) return { ok: false, message: "No workspace root configured." };
	if (!isSemester(semester)) return { ok: false, message: "Choose or add a semester first." };
	const code = (rawCode.trim() || defaultCrawlCode(url)).toUpperCase();
	if (!/^[A-Z0-9]+$/.test(code)) {
		return { ok: false, message: "Subject code must use capital letters and digits (e.g. IAL or MOODLE)." };
	}
	const title = rawTitle.trim() || null;
	const slug = title
		? title
				.normalize("NFKD")
				.replace(/[\u0300-\u036f]/g, "")
				.replace(/[^a-zA-Z0-9]+/g, "-")
				.replace(/^-+|-+$/g, "")
		: "";
	const folder = slug ? `${code}-${slug}` : code;
	return { ok: true, code, title, destination: join(workspaceRoot, ...semester.split("/"), folder) };
}

// ---- start-page semester/subject catalog selection ----

export type SemesterCheckState = "none" | "some" | "all";

export interface CatalogCrawlTarget {
	/** Its `catalogSubjectKey`. */
	key: string;
	semester: string;
	code: string;
	title: string;
	url: string;
	destination: string;
}

/** Stable selection key for a subject inside a detected catalog semester. */
export function catalogSubjectKey(semesterId: string, subjectUrl: string): string {
	return `${semesterId}\0${subjectUrl}`;
}

/** The code a catalog subject gets in the workspace, unless another subject of its semester has it. */
export function catalogCode(subject: { code?: string | null; url: string }): string {
	const code = (subject.code?.replace(/[^A-Za-z0-9]/g, "").toUpperCase() || defaultCrawlCode(subject.url)).slice(0, 12);
	return /^[A-Z0-9]+$/.test(code) ? code : defaultCrawlCode(subject.url);
}

/** Returns whether none, some, or all subjects in `semester` are currently selected. */
export function semesterCheckState(semester: CatalogSemester, selected: ReadonlySet<string>): SemesterCheckState {
	if (semester.subjects.length === 0) return "none";
	let count = 0;
	for (const subject of semester.subjects) {
		if (selected.has(catalogSubjectKey(semester.id, subject.url))) count += 1;
	}
	if (count === 0) return "none";
	return count === semester.subjects.length ? "all" : "some";
}

/**
 * Toggles all subjects in a detected semester. Checking a semester selects all of its
 * subjects and expands its subject list so the user can review or fine-tune individual picks.
 */
export function toggleSemesterSelection(
	semester: CatalogSemester,
	selected: ReadonlySet<string>,
	expanded: ReadonlySet<string>,
	checked: boolean,
): { selected: Set<string>; expanded: Set<string> } {
	const nextSelected = new Set(selected);
	const nextExpanded = new Set(expanded);
	if (checked) {
		for (const subject of semester.subjects) {
			nextSelected.add(catalogSubjectKey(semester.id, subject.url));
		}
		nextExpanded.add(semester.id);
	} else {
		for (const subject of semester.subjects) {
			nextSelected.delete(catalogSubjectKey(semester.id, subject.url));
		}
	}
	return { selected: nextSelected, expanded: nextExpanded };
}

/** Resolves all selected catalog subjects into crawl destinations (using each semester's normalized key when valid). */
export function selectedCatalogTargets(
	catalog: StartPageCatalog,
	selected: ReadonlySet<string>,
	workspaceRoot: string,
	fallbackSemester: string,
): { ok: true; targets: CatalogCrawlTarget[] } | { ok: false; message: string } {
	if (!workspaceRoot) return { ok: false, message: "No workspace root configured." };
	const targets: CatalogCrawlTarget[] = [];
	const usedCodes = new Map<string, Set<string>>();

	for (const semester of catalog.semesters) {
		const semKey = semester.semester_key && isSemester(semester.semester_key) ? semester.semester_key : fallbackSemester;
		for (const subject of semester.subjects) {
			const key = catalogSubjectKey(semester.id, subject.url);
			if (!selected.has(key)) continue;
			if (!isSemester(semKey)) {
				return { ok: false, message: "Choose or add a semester first." };
			}
			let code = catalogCode(subject);
			const seen = usedCodes.get(semKey) ?? new Set<string>();
			if (seen.has(code)) {
				let n = 2;
				while (seen.has(`${code}${n}`)) n += 1;
				code = `${code}${n}`;
			}
			seen.add(code);
			usedCodes.set(semKey, seen);

			const dest = crawlDestination(workspaceRoot, semKey, code, subject.title, subject.url);
			if (!dest.ok) return dest;
			targets.push({
				key,
				semester: semKey,
				code: dest.code,
				title: subject.title,
				url: subject.url,
				destination: dest.destination,
			});
		}
	}

	if (targets.length === 0) {
		return { ok: false, message: "Select at least one subject to fetch." };
	}
	return { ok: true, targets };
}

// ---- errors ----

export interface ErrorModel {
	code: string;
	title: string;
	message: string;
}

export function describeError(error: unknown): ErrorModel {
	const message = error instanceof Error ? error.message : String(error);
	const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "failed";
	switch (code) {
		case "conflict":
			return { code, title: "The subject changed on disk", message };
		case "cancelled":
			return { code, title: "Cancelled", message };
		case "spawn":
			return { code, title: "Cannot run the FIT Tracker CLI", message };
		case "timeout":
			return { code, title: "The CLI took too long", message };
		case "usage":
			return { code, title: "Check the folder details", message };
		default:
			return { code, title: "Something went wrong", message };
	}
}
