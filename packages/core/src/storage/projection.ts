// Projects manifest study state into `fpt_*` frontmatter keys of subject Markdown notes.
// The splicer is line based: only top-level `fpt_*` entries are rewritten; every other
// frontmatter line and the note body are kept byte-identical.

import * as fs from "node:fs";
import type { Table, TomlDocument } from "../toml/document";
import { relativeFile } from "./discovery";
import { entries, field, rating } from "./manifest";
import { apply, type Desired, scalar } from "./frontmatter";
import { completionState, totalProgress } from "./progress";
import { isSharedList } from "./shared";
import { writeAll } from "./workspace";

export interface ProjectionReport {
	written: string[];
	unchanged: number;
	/** `[subject-relative path, reason]` */
	skipped: [string, string][];
}

function itemKeys(code: string, entry: Table): [string, string][] {
	const state = completionState(entry);
	const weight = rating(entry);
	const keys: [string, string][] = [
		["fpt_id", scalar(field(entry, "id"))],
		["fpt_subject", scalar(code)],
		["fpt_kind", "item"],
	];
	if (weight !== null) keys.push(["fpt_rating", weight.toString()]);
	keys.push(["fpt_rated", String(weight !== null)], ["fpt_done", String(state === "done")], ["fpt_state", scalar(state)]);
	return keys;
}

/** Rust `Path::extension`: the part after the last dot of the final component, none for `.md` itself. */
function isMarkdown(path: string): boolean {
	const name = path.split(/[\\/]/).filter((part) => part !== "" && part !== ".").at(-1) ?? "";
	const dot = name.lastIndexOf(".");
	return name !== ".." && dot > 0 && name.slice(dot + 1).toLowerCase() === "md";
}

/** Course root note: the Markdown artifact owned by the imported course itself. */
function rootNote(doc: TomlDocument): string | undefined {
	const moodle = doc.data.moodle as Record<string, unknown> | undefined;
	const course = moodle?.source_id;
	const artifacts = doc.data.artifacts;
	if (typeof course !== "string" || !Array.isArray(artifacts)) return undefined;
	const found = (artifacts as Record<string, unknown>[]).find(
		(a) => a.owner_source_id === course && a.work_item_id === undefined && typeof a.path === "string" && isMarkdown(a.path),
	);
	return found?.path as string | undefined;
}

/** Replaces `path` only while it still holds `original`; a concurrent edit wins. */
function replaceGuarded(path: string, original: Buffer, bytes: Buffer): void {
	const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	const dir = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	let temp: string | undefined;
	let fd = -1;
	for (let n = 0; n < 1000 && temp === undefined; n++) {
		const candidate = `${dir}.${name}.fpt-${process.pid}-${n}.tmp`;
		try {
			fd = fs.openSync(candidate, "wx");
			temp = candidate;
		} catch {
			// try the next suffix
		}
	}
	if (temp === undefined) throw new Error("write-failed");
	try {
		try {
			writeAll(fd, bytes);
			fs.fsyncSync(fd);
		} catch {
			throw new Error("write-failed");
		} finally {
			fs.closeSync(fd);
		}
		let current: Buffer;
		try {
			current = fs.readFileSync(path);
		} catch {
			throw new Error("read-failed");
		}
		if (!current.equals(original)) throw new Error("changed-during-projection");
		try {
			fs.renameSync(temp, path);
		} catch {
			throw new Error("write-failed");
		}
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
}

function projectOne(subject: string, path: string, keys: Desired): boolean {
	let full: string;
	try {
		full = relativeFile(subject, path);
	} catch {
		throw new Error("unsafe-path");
	}
	let isFile = false;
	try {
		isFile = fs.lstatSync(full).isFile();
	} catch {
		// reported as missing below
	}
	if (!isFile) throw new Error("missing");
	let original: Buffer;
	try {
		original = fs.readFileSync(full);
	} catch {
		throw new Error("read-failed");
	}
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(original);
	} catch {
		throw new Error("not-utf8");
	}
	let updated: string;
	try {
		updated = apply(text, keys);
	} catch (error) {
		throw new Error(`malformed-frontmatter: ${error instanceof Error ? error.message : String(error)}`);
	}
	const bytes = Buffer.from(updated, "utf8");
	if (bytes.equals(original)) return false;
	replaceGuarded(full, original, bytes);
	return true;
}

/** Writes `fpt_*` projections into every Markdown note of the subject at `subject`. */
export function project(subject: string, doc: TomlDocument): ProjectionReport {
	const code = doc.root.str("code");
	if (code === undefined) throw new Error("missing code");
	// Writing into a downloaded note would make it look edited by the user.
	if (isSharedList(subject, doc)) return { written: [], unchanged: 0, skipped: [] };
	const targets: [string, Desired][] = [];
	const root = rootNote(doc);
	if (root !== undefined) {
		const percent = totalProgress(doc).percent;
		const keys: [string, string][] = [
			["fpt_subject", scalar(code)],
			["fpt_kind", "course"],
		];
		if (percent !== null) keys.push(["fpt_progress", percent.toString()]);
		targets.push([root, keys]);
	}
	for (const entry of entries(doc, "items")) {
		const path = entry.str("path");
		if (path !== undefined && isMarkdown(path)) targets.push([path, itemKeys(code, entry)]);
	}
	const report: ProjectionReport = { written: [], unchanged: 0, skipped: [] };
	const seen = new Set<string>();
	for (const [path, keys] of targets) {
		if (seen.has(path)) {
			report.skipped.push([path, "duplicate-path"]);
			continue;
		}
		seen.add(path);
		try {
			if (projectOne(subject, path, keys)) report.written.push(path);
			else report.unchanged += 1;
		} catch (error) {
			report.skipped.push([path, error instanceof Error ? error.message : String(error)]);
		}
	}
	return report;
}
