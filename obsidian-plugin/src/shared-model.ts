// Pure model of a subject's shared materials (files from the FIT Nextcloud share): saved choices, texts and row states.
// Must not import "obsidian": it is unit-tested directly in Node.

import { classifyPath } from "../../packages/core/src/shared/whitelist";
import { matchFolders, RECORDINGS_DIR } from "../../packages/core/src/shared/nextcloud";
import { sectionId } from "../../packages/core/src/storage/adopt-scan";
import { DELETED_SCHEME, sharedAddress, sharedManifest } from "../../packages/core/src/storage/shared";
import type { GraphLink, ImportEvent, ListItemsResult, NextcloudCheckResult, NextcloudListResult, NextcloudSyncResult, SharedDeleted, Subject } from "./contract";

/** The stdin line of the `nextcloud-*` commands. `share` is the link and must not reach a log or a message. */
export interface SharePayload {
	v: 1;
	share: string;
	skip?: string[];
	recordings?: boolean;
	only?: string[];
	full?: boolean;
}

/** What the user chose for one subject. New folders on the server are not in `skip`, so they are downloaded. */
export interface SharedChoice {
	enabled: boolean;
	/** The folder choice was confirmed once; turning the subject on again does not ask again. */
	chosen: boolean;
	skip: string[];
	recordings: boolean;
}

export interface SharedSettings {
	enabled: boolean;
	/** Name of the secret that holds the share link, never the link itself. */
	secret: string;
	/** Keep the files of all subjects in one `Nextcloud` folder instead of inside each subject. */
	separate: boolean;
	/** Choices by `sharedKey`. */
	subjects: Record<string, SharedChoice>;
}

export const sharedKey = (semester: string, code: string): string => `${semester}/${code}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Saved settings, cleaned entry by entry; anything unusable is off. */
export function parseSharedSettings(raw: unknown): SharedSettings {
	const saved = isRecord(raw) ? raw : {};
	const subjects: Record<string, SharedChoice> = {};
	for (const [key, value] of Object.entries(isRecord(saved.subjects) ? saved.subjects : {})) {
		if (!isRecord(value)) continue;
		subjects[key] = {
			enabled: value.enabled === true,
			chosen: value.chosen === true,
			skip: Array.isArray(value.skip) ? value.skip.filter((v): v is string => typeof v === "string") : [],
			recordings: value.recordings === true,
		};
	}
	return {
		enabled: saved.enabled === true,
		secret: typeof saved.secret === "string" && /^[a-z0-9-]+$/.test(saved.secret) ? saved.secret : "",
		separate: saved.separate === true,
		subjects,
	};
}

/** Whether the subject has a shared list on disk. */
export function hasSharedList(subject: Pick<Subject, "manifest">): boolean {
	try {
		return sharedManifest(subject.manifest) !== null;
	} catch {
		return false;
	}
}

/** The subjects of a menu, each followed by its shared list when it has one. */
export function withSharedLists(subjects: readonly Pick<Subject, "code" | "title" | "manifest">[]): { code: string; label: string }[] {
	return subjects.flatMap((subject) => [
		{ code: subject.code, label: `${subject.code} - ${subject.title}` },
		...(hasSharedList(subject) ? [{ code: sharedAddress(subject.code), label: `${subject.code} - Shared materials` }] : []),
	]);
}

export type RemoteFile = NextcloudListResult["files"][number];

/** Address of a file that is only on the server, as a link of its list. */
export const remoteUrl = (path: string): string => `${DELETED_SCHEME}${path}`;
export const remotePath = (url: string): string | null => (url.startsWith(DELETED_SCHEME) ? url.slice(DELETED_SCHEME.length) : null);

/** The files of a list from `withRemote` that are only on the server. */
export const remoteLinks = (data: Pick<ListItemsResult, "links">): GraphLink[] => (data.links ?? []).filter((link) => link.reason === "remote");

/**
 * The shared list of `code` with `files`, which are on the server and not on disk, as links. `local` is null before the
 * first download. A file the user deleted is left out: its folder lists it.
 */
export function withRemote(local: ListItemsResult | null, code: string, folder: string, files: readonly RemoteFile[]): ListItemsResult {
	const data: ListItemsResult = local ?? {
		subject: { code, title: "Shared materials", manifest: "", folder },
		sections: [],
		items: [],
		shared: { deleted: [] },
		untracked: [],
		progress: { rated_items: 0, unrated_items: 0, completed_weight: 0, total_weight: 0, percent: null, bar: "" },
	};
	const known = new Set([
		...(data.shared?.deleted ?? []).map((file) => file.path),
		...data.items.flatMap((item) => [item.path, ...item.attachments.map((a) => a.path)]),
	]);
	const sections = [...data.sections];
	const links = files.filter(({ path }) => !known.has(path)).map(({ path, size }): GraphLink => {
		const names = path.split("/");
		let parent: string | null = null;
		if (names.length > 1) {
			const title = names[0]!;
			let section = sections.find((s) => s.title === title);
			if (section === undefined) {
				// The id a download will give it, so its node stays the same one.
				section = { id: sectionId(title, new Set(sections.map((s) => s.id))), title, path: null, source_url: null };
				sections.push(section);
			}
			parent = section.id;
		}
		return { id: remoteUrl(path), url: remoteUrl(path), title: names.at(-1)!, parent, type: classifyPath(path), reason: "remote", size };
	});
	return { ...data, sections, links: [...(data.links ?? []), ...links] };
}

/** A subject's folder at the top of the share. */
export interface ShareFolder {
	code: string;
	name: string;
	size: number;
}

/** The folders of the share that can be a subject, one per code. */
export function shareSubjects(folders: NextcloudCheckResult["folders"]): ShareFolder[] {
	const found = new Map<string, ShareFolder>();
	for (const { name, size } of folders) {
		const code = name.toUpperCase().replace(/[^A-Z0-9]/g, "");
		if (name !== RECORDINGS_DIR && !name.startsWith(".") && matchFolders(code, [name]).length > 0 && code !== "" && !found.has(code)) found.set(code, { code, name, size });
	}
	return [...found.values()].sort((a, b) => (a.code < b.code ? -1 : 1));
}

/** "225 MB", "1.6 GB": decimal units, as file managers show them. */
export function formatBytes(bytes: number): string {
	const units = ["B", "kB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 999.5 && unit < units.length - 1) {
		value /= 1000;
		unit++;
	}
	return `${unit === 0 || value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit]}`;
}

/** Progress of a running sync. */
export function progressText(event: ImportEvent): string | null {
	if (event.event === "file") return `Downloading ${event.done} of ${event.total}`;
	if (event.event === "count" && event.phase === "scan") return `Checking folders (${event.done})`;
	if (event.event === "phase" && event.phase === "scan") return "Checking folders";
	return null;
}

export interface SharedError {
	message: string;
	/** What helps: opening the settings, or trying again. */
	action: "settings" | "retry" | null;
}

const KEPT = "Finished files are kept, and the next sync continues from there.";

/** `sync` is false for a check, which downloads nothing. */
export function describeSharedError(error: unknown, sync: boolean): SharedError {
	const message = error instanceof Error ? error.message : String(error);
	if ((error as { code?: unknown } | null)?.code === "cancelled") return { message: sync ? `Stopped. ${KEPT}` : "Stopped.", action: null };
	const [, code, detail] = /^nextcloud: ([a-z0-9-]+)(?:: (.*))?$/s.exec(message) ?? [];
	switch (code) {
		case undefined:
			return { message, action: "retry" };
		case "link-invalid":
		case "link-refused":
			return { message: "The shared link does not work.", action: "settings" };
		case "busy":
			return { message: "The Nextcloud server is busy. Try again in a few minutes.", action: "retry" };
		case "connect-failed":
		case "timeout":
		case "redirect-refused":
			return { message: `The Nextcloud server cannot be reached.${sync ? ` ${KEPT}` : ""}`, action: "retry" };
		case "no-folder":
			return { message: "The share has no folder for this subject.", action: null };
		case "ambiguous-folder":
			return { message: `Several folders match this subject: ${detail ?? ""}. Nothing was downloaded.`, action: null };
		default:
			return { message: `Nextcloud: unexpected answer (${code}${detail ? `: ${detail}` : ""}).`, action: "retry" };
	}
}

const REASONS: Readonly<Record<string, string>> = {
	"unsafe-name": "unsafe file name",
	"reserved-name": "FIT Tracker uses this name",
	"unusable-name": "name not allowed on Windows",
	"too-deep": "too many nested folders",
	"too-large": "file is too large",
	"size-mismatch": "changed during the download",
	"not-a-file": "a folder with this name is in the way",
	"not-found": "no longer on the server",
};

export const reasonText = (reason: string): string => REASONS[reason] ?? reason;

const files = (count: number): string => `${count} ${count === 1 ? "file" : "files"}`;

export interface SyncSummary {
	/** One line, also when nothing changed. */
	text: string;
	/** What the user should look at; empty when all went well. */
	details: { heading: string; rows: { name: string; note: string }[] }[];
}

/** What two downloads of one subject did together; `again` got the files that `first` left out. */
export function joinResults(first: NextcloudSyncResult, again: NextcloudSyncResult, asked: readonly string[]): NextcloudSyncResult {
	const left = (issues: NextcloudSyncResult["failed"]) => issues.filter(({ path }) => !asked.includes(path));
	return {
		...first,
		added: [...first.added, ...again.added],
		copied: [...first.copied, ...again.copied],
		skipped: left(first.skipped),
		failed: [...left(first.failed), ...again.failed],
	};
}

export function syncSummary(code: string, result: NextcloudSyncResult): SyncSummary {
	const parts = [
		...(result.added.length > 0 ? [`${result.added.length} new`] : []),
		...(result.updated.length > 0 ? [`${result.updated.length} updated`] : []),
		...(result.copied.length > 0 ? [`${result.copied.length} saved as a copy`] : []),
		...(result.failed.length > 0 ? [`${result.failed.length} failed`] : []),
	];
	const issues = (rows: NextcloudSyncResult["failed"]) => rows.map(({ path, reason }) => ({ name: path, note: reasonText(reason) }));
	return {
		text: `${code} shared materials: ${parts.length > 0 ? parts.join(", ") : "nothing new"}`,
		details: [
			{ heading: `${files(result.failed.length)} failed. The next sync tries again.`, rows: issues(result.failed) },
			{
				heading: "Files you edited were kept. The server version was saved next to them.",
				rows: result.copied.map(({ path, copy }) => ({ name: path, note: copy.slice(copy.lastIndexOf("/") + 1) })),
			},
			{ heading: "No longer on the server. Your files were kept.", rows: result.removed_on_server.map((name) => ({ name, note: "" })) },
			{ heading: `${files(result.skipped.length)} skipped`, rows: issues(result.skipped) },
		].filter(({ rows }) => rows.length > 0),
	};
}

export interface SharedRow {
	/** Whether the subject can be turned on or off. */
	toggle: boolean;
	sync: boolean;
	status: string;
}

/** What a subject's row offers, or null when there is nothing to show. `found` is null while the share is not checked. */
export function sharedRow(found: NextcloudCheckResult["subjects"][number] | null, enabled: boolean, listed: boolean): SharedRow | null {
	if (found === null) return listed || enabled ? { toggle: true, sync: enabled, status: "" } : null;
	if (found.folders.length === 0) return { toggle: false, sync: false, status: "No shared folder" };
	if (found.folders.length > 1) return { toggle: false, sync: false, status: `Several folders match: ${found.folders.join(", ")}` };
	if (!enabled) return { toggle: true, sync: false, status: "" };
	return { toggle: true, sync: true, status: !found.synced ? "Not downloaded yet" : found.changed ? "Changes available" : "Up to date" };
}

/** Deleted files a folder node lists: those of its section, or for the subject node (null) those in no folder. */
export function deletedIn(deleted: readonly SharedDeleted[], section: string | null): SharedDeleted[] {
	return deleted.filter((file) => (section === null ? file.section === null || !file.path.includes("/") : file.section === section));
}
