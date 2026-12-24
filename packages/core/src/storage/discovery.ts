import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { TomlDocument } from "../toml/document";
import { artifacts, entries } from "./manifest";
import { ownsSharedDir, SHARED_DIR } from "./shared";
import { byteCompare, ioError, isNotFound, joinRaw, readEntries, rustJoin, safePath } from "./workspace";

/** Resolves a subject-relative path; absolute, `.`-leading and `..` components are refused. */
export function relativeFile(subject: string, relative: string): string {
	const windows = nodePath.sep === "\\";
	const parts = relative.split(windows ? /[\\/]/ : /\//);
	const unsafe =
		relative === "" ||
		nodePath.isAbsolute(relative) ||
		(windows && /^[A-Za-z]:/.test(relative)) ||
		parts[0] === "." ||
		parts.includes("..");
	if (unsafe) throw new Error(`unsafe relative path: ${relative}`);
	const full = rustJoin(subject, relative);
	safePath(full);
	return full;
}

/**
 * Files below `dir` that the manifest does not account for. Paths are handled as bytes and reported with
 * invalid UTF-8 replaced by U+FFFD (`to_string_lossy`); `prefix` is the lossy path of `dir` below the subject.
 */
function scan(dir: string | Buffer, prefix: string, manifestName: string, tracked: ReadonlySet<string>, found: string[]): void {
	let entries: ReturnType<typeof readEntries>;
	try {
		entries = readEntries(dir);
	} catch (error) {
		throw ioError(dir.toString(), error);
	}
	for (const entry of entries) {
		const path = joinRaw(dir, entry.raw);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(path);
		} catch (error) {
			throw ioError(path.toString(), error);
		}
		if (stat.isSymbolicLink()) continue;
		const relative = prefix === "" ? entry.lossy : `${prefix}/${entry.lossy}`;
		if (stat.isDirectory()) {
			// Shared materials have their own list.
			if (prefix === "" && entry.lossy === SHARED_DIR && ownsSharedDir(path.toString(), manifestName)) continue;
			scan(path, relative, manifestName, tracked, found);
		} else if (stat.isFile()) {
			const reported = relative.replaceAll("\\", "/");
			if (
				!tracked.has(reported) &&
				!(prefix === "" && entry.lossy === manifestName) &&
				!entry.lossy.startsWith(".fit-") &&
				entry.lossy !== ".fit-progress-tracker.toml"
			) {
				found.push(reported);
			}
		}
	}
}

/** Every subject-relative path the manifest accounts for: item paths, companions, artifact paths and baselines. */
export function trackedPaths(doc: TomlDocument): Set<string> {
	const tracked = new Set<string>();
	for (const item of entries(doc, "items")) {
		const path = item.str("path");
		if (path !== undefined) tracked.add(path);
		const companions = item.value("companions");
		if (Array.isArray(companions)) for (const c of companions) if (typeof c === "string") tracked.add(c);
	}
	for (const artifact of artifacts(doc)) {
		if (typeof artifact.path === "string") tracked.add(artifact.path);
		const versions = artifact.versions;
		if (!Array.isArray(versions)) continue;
		for (const version of versions as Record<string, unknown>[]) {
			for (const key of ["path", "source_baseline", "rendered_baseline"]) {
				const value = version[key];
				if (typeof value === "string") tracked.add(value);
			}
		}
	}
	return tracked;
}

const ARTIFACT_STATUS: Readonly<Record<string, string>> = {
	failed: "FAILED",
	ambiguous: "AMBIGUOUS",
	unavailable: "UNAVAILABLE",
};

export function statuses(subject: string, doc: TomlDocument): { statuses: string[]; untracked: string[] } {
	const all = artifacts(doc);
	const result: string[] = [];
	for (const item of entries(doc, "items")) {
		if (!item.hasValue("path")) {
			const id = item.str("id");
			const artifact = all.find((a) => a.work_item_id === id);
			const status = typeof artifact?.status === "string" ? artifact.status : undefined;
			result.push((status === undefined ? undefined : ARTIFACT_STATUS[status]) ?? "FILELESS");
			continue;
		}
		const relative = item.str("path");
		if (relative === undefined) throw new Error("invalid item path");
		const full = relativeFile(subject, relative);
		try {
			result.push(fs.statSync(full).isFile() ? "TRACKED" : "MISSING");
		} catch (error) {
			if (!isNotFound(error)) throw ioError(full, error);
			result.push("MISSING");
		}
	}
	const code = doc.root.str("code");
	if (code === undefined) throw new Error("missing code");
	const untracked: string[] = [];
	scan(subject, "", `${code}.toml`, trackedPaths(doc), untracked);
	untracked.sort(byteCompare);
	return { statuses: result, untracked };
}
