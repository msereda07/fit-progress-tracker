// Locating and saving subject manifests inside a workspace.

import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { TomlDocument } from "../toml/document";
import { load, replaceChecked } from "./manifest";
import { type Progress, refreshProgress } from "./progress";
import { SHARED_DIR, sharedCode, sharedList } from "./shared";
import { checkCode, comparePaths, ioError, isCode, isNotFound, readEntries, rustJoin, safePath, semesterParts } from "./workspace";

export function absolute(path: string): string {
	return nodePath.resolve(path);
}

export function semesterDir(root: string, semester: string): string {
	const { year, term } = semesterParts(semester);
	const dir = rustJoin(root, year, term);
	safePath(dir);
	return dir;
}

/** Every `<CODE>.toml` one level below the semester folder, one per subject folder. */
export function subjectManifests(dir: string): string[] {
	safePath(dir);
	let folders: ReturnType<typeof readEntries>;
	try {
		folders = readEntries(dir);
	} catch (error) {
		if (isNotFound(error)) return [];
		throw ioError(dir, error);
	}
	const found: string[] = [];
	for (const folder of folders) {
		// A folder whose name is not valid UTF-8 cannot be addressed by a string path here; it is ignored.
		if (folder.name === null) continue;
		if (fs.lstatSync(rustJoin(dir, folder.name), { throwIfNoEntry: false })?.isDirectory() !== true) continue;
		const folderPath = rustJoin(dir, folder.name);
		safePath(folderPath);
		const candidates: string[] = [];
		for (const file of fs.readdirSync(folderPath)) {
			if (nodePath.extname(file) !== ".toml" || !isCode(nodePath.basename(file, ".toml"))) continue;
			const path = rustJoin(folderPath, file);
			safePath(path);
			candidates.push(path);
		}
		candidates.sort(comparePaths);
		if (candidates.length > 1) {
			throw new Error(`multiple subject manifests in ${folderPath}: ${candidates[0]} and ${candidates[1]}`);
		}
		found.push(...candidates);
	}
	return found.sort(comparePaths);
}

export function loadSubject(path: string): { doc: TomlDocument; bytes: Buffer } {
	const loaded = load(path);
	const folder = nodePath.basename(nodePath.dirname(path));
	const code = nodePath.basename(path, nodePath.extname(path));
	const dash = folder.indexOf("-");
	const prefix = dash >= 0 ? folder.slice(0, dash) : undefined;
	if (prefix !== undefined && isCode(prefix) && prefix !== code) {
		throw new Error(`${path}: folder code ${prefix} must match manifest ${code}`);
	}
	if (loaded.doc.root.str("code") !== code) throw new Error(`${path}: code must match ${code}`);
	return loaded;
}

/** Recomputes derived progress and writes the manifest only when its bytes changed. */
export function saveProgress(path: string, doc: TomlDocument, original: Uint8Array): Progress {
	const stats = refreshProgress(doc);
	if (!Buffer.from(doc.toString(), "utf8").equals(original)) replaceChecked(path, original, doc);
	return stats;
}

/** The shared lists that are not in a subject's folder: `Nextcloud/<CODE>/<CODE>.toml`. */
export const separateLists = (root: string): string[] => subjectManifests(rustJoin(root, SHARED_DIR));

/** The manifest of `subject`: a code (`ISS`), or `ISS/Nextcloud` for its shared materials, also without the subject itself. */
export function selectedManifest(root: string, semester: string, subject: string): string {
	const shared = sharedCode(subject);
	if (shared !== null) {
		const own = findManifest(root, semester, shared);
		const path = sharedList(root, own === undefined ? null : nodePath.dirname(own), shared);
		if (path === null) throw new Error(`subject has no shared materials yet: ${shared}`);
		return path;
	}
	const selected = findManifest(root, semester, subject);
	if (selected === undefined) throw new Error(`subject not found: ${subject}`);
	return selected;
}

/** The manifest of the subject with this code, or undefined when the semester does not have it. */
export function findManifest(root: string, semester: string, subject: string): string | undefined {
	const dir = semesterDir(root, semester);
	checkCode(subject);
	let selected: string | undefined;
	for (const path of subjectManifests(dir)) {
		if (loadSubject(path).doc.root.str("code") !== subject) continue;
		if (selected !== undefined) throw new Error(`duplicate subject code: ${subject}`);
		selected = path;
	}
	return selected;
}

/** `YYYY-YYYY/term` folders below the workspace root. */
export function listSemesters(root: string): string[] {
		safePath(root);
		if (!fs.existsSync(root)) return [];
		const found: string[] = [];
		const years = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
		for (const year of years.sort((a, b) => (a.name < b.name ? -1 : 1))) {
			try {
				semesterParts(`${year.name}/winter`);
			} catch {
				continue;
			}
			safePath(nodePath.join(root, year.name));
			for (const term of ["winter", "summer"]) {
				const path = nodePath.join(root, year.name, term);
				if (fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true) {
					safePath(path);
					found.push(`${year.name}/${term}`);
				}
			}
		}
		return found;
}
