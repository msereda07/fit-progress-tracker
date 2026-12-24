// Shared materials of a subject: files from the FIT Nextcloud share with their own `<CODE>.toml`. They are in
// `<subject>/Nextcloud/`, or with those of all other subjects in `Nextcloud/<CODE>/` at the top of the workspace. The
// list is addressed as `<CODE>/Nextcloud` in both places. Everything here is local; the network half is
// import/nextcloud.ts.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { SharedDeleted, SharedInfo } from "../contract";
import type { Table, TomlDocument } from "../toml/document";
import { ioError, rustJoin, safePath } from "./workspace";

/** Folder of shared materials: inside a subject folder, or at the top of the workspace with one folder per subject. */
export const SHARED_DIR = "Nextcloud";
/** Sync state next to the shared list. It never holds the share link. */
export const STATE_FILE = ".fit-nextcloud.json";
/** `[[links]]` address of a deleted shared file: this plus its path below `Nextcloud/`. */
export const DELETED_SCHEME = "nextcloud:";

const isFile = (path: string): boolean => fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

export const sharedAddress = (code: string): string => `${code}/${SHARED_DIR}`;

/** The subject code of a shared-list address (`ISS/Nextcloud` -> `ISS`); null for an ordinary subject. */
export function sharedCode(subject: string): string | null {
	return subject.endsWith(`/${SHARED_DIR}`) ? subject.slice(0, -SHARED_DIR.length - 1) : null;
}

/** Whether the shared folder `dir` was made by a sync, and not by the user: it holds the shared list or the sync state. */
export function ownsSharedDir(dir: string, manifestName: string | undefined): boolean {
	return isFile(rustJoin(dir, STATE_FILE)) || (manifestName !== undefined && isFile(rustJoin(dir, manifestName)));
}

/** Where the shared materials of `code` are when they are not in the subject's folder. */
export const separateDir = (root: string, code: string): string => rustJoin(root, SHARED_DIR, code);

/**
 * The folder of the shared materials of `code`: the one a sync made, else the one the next sync makes. `separate` is
 * only about a new folder. `subjectDir` is null for a subject that is not in the semester.
 */
export function sharedHome(root: string, subjectDir: string | null, code: string, separate: boolean): string {
	const apart = separateDir(root, code);
	if (subjectDir === null) return apart;
	const inside = rustJoin(subjectDir, SHARED_DIR);
	if (ownsSharedDir(inside, `${code}.toml`)) return inside;
	return separate || ownsSharedDir(apart, `${code}.toml`) ? apart : inside;
}

/** The shared list of `code`, or null when there is none yet. */
export function sharedList(root: string, subjectDir: string | null, code: string): string | null {
	const path = rustJoin(sharedHome(root, subjectDir, code, false), `${code}.toml`);
	if (!isFile(path)) return null;
	safePath(path);
	return path;
}

/** The workspace of a subject manifest: `<root>/<year>/<term>/<folder>/<CODE>.toml`. */
export const rootOf = (manifest: string): string => nodePath.join(nodePath.dirname(manifest), "..", "..", "..");

/** The shared list of the subject whose manifest is `manifest`, or null. */
export const sharedManifest = (manifest: string): string | null =>
	sharedList(rootOf(manifest), nodePath.dirname(manifest), nodePath.basename(manifest, ".toml"));

/** Whether `dir`, the folder of `doc`, is a shared list: `Nextcloud` in the subject of the same code, or `Nextcloud/<CODE>`. */
export function isSharedList(dir: string, doc: TomlDocument): boolean {
	const full = nodePath.resolve(dir);
	const parent = nodePath.dirname(full);
	const code = doc.root.str("code") ?? "";
	if (nodePath.basename(full) === SHARED_DIR) return isFile(nodePath.join(parent, `${code}.toml`));
	return nodePath.basename(parent) === SHARED_DIR && nodePath.basename(full) === code;
}

export interface SharedFile {
	etag: string;
	size: number;
	/** SHA-256 of the downloaded bytes; empty when the file was already there, so its original content is unknown. */
	sha256: string;
}

export interface SharedState {
	/** Files that came from the server, by path below `Nextcloud/`. */
	files: Map<string, SharedFile>;
	/** ETags of folders below which everything is up to date, by the same paths ("" is the subject's folder). */
	folders: Map<string, string>;
	/** The choices `folders` was saved with; other choices make the ETags useless. */
	filter: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The saved state, or null when it is missing or damaged: the sync then compares files by size. */
export function readState(dir: string): SharedState | null {
	const path = rustJoin(dir, STATE_FILE);
	safePath(path);
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(path, "utf8"));
	} catch {
		return null;
	}
	if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.files) || !isRecord(raw.folders) || typeof raw.filter !== "string") return null;
	const files = new Map<string, SharedFile>();
	for (const [name, file] of Object.entries(raw.files)) {
		if (!isRecord(file)) return null;
		const { etag, size, sha256 } = file;
		if (typeof etag !== "string" || typeof size !== "number" || typeof sha256 !== "string") return null;
		files.set(name, { etag, size, sha256 });
	}
	const folders = new Map(Object.entries(raw.folders).filter((e): e is [string, string] => typeof e[1] === "string"));
	return { files, folders, filter: raw.filter };
}

export function writeState(dir: string, state: SharedState): void {
	const path = rustJoin(dir, STATE_FILE);
	safePath(path);
	const temp = `${path}.tmp`;
	const text = JSON.stringify({ v: 1, filter: state.filter, folders: Object.fromEntries(state.folders), files: Object.fromEntries(state.files) });
	try {
		fs.writeFileSync(temp, text);
		fs.renameSync(temp, path);
	} catch (error) {
		throw ioError(path, error);
	}
}

/** An item's own file and its companions. */
export function itemPaths(item: Table): string[] {
	const path = item.str("path");
	const companions = item.value("companions");
	return [
		...(path === undefined ? [] : [path]),
		...(Array.isArray(companions) ? companions.filter((c): c is string => typeof c === "string") : []),
	];
}

/** The `[[links]]` rows of deleted shared files, with their paths. */
export function deletedRows(doc: TomlDocument): { row: Table; path: string }[] {
	return (doc.root.aot("links") ?? []).flatMap((row) => {
		const url = row.str("url");
		return url?.startsWith(DELETED_SCHEME) ? [{ row, path: url.slice(DELETED_SCHEME.length) }] : [];
	});
}

export async function fileSha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of fs.createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

/** Whether every file of a shared item is exactly what the server sent, so deleting it loses nothing. */
export async function canDownloadAgain(dir: string, item: Table): Promise<boolean> {
	const known = readState(dir)?.files;
	for (const path of itemPaths(item)) {
		const file = known?.get(path);
		if (file === undefined) return false;
		const full = rustJoin(dir, path);
		safePath(full);
		if (isFile(full) && (await fileSha256(full)) !== file.sha256) return false;
	}
	return true;
}

/** What only a shared list has: its deleted files. */
export function sharedJson(dir: string, doc: TomlDocument): SharedInfo | undefined {
	if (!isSharedList(dir, doc)) return undefined;
	return {
		deleted: deletedRows(doc).map(({ row, path }): SharedDeleted => {
			const size = row.value("size");
			return { id: row.str("id") ?? "", path, section: row.str("section") ?? null, size: typeof size === "bigint" ? Number(size) : null };
		}),
	};
}
