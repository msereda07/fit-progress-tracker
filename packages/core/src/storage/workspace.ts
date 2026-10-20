import * as fs from "node:fs";
import * as nodePath from "node:path";
import { TomlDocument } from "../toml/document";
import { publishNew, replaceChecked } from "./manifest";

const PREFERENCE = ".fpt.toml";

/** `path: message` like the Rust CLI's I/O errors. */
export function ioError(path: string, error: unknown): Error {
	const message = error instanceof Error ? error.message : String(error);
	return new Error(`${path}: ${message}`);
}

export function isNotFound(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export function semesterParts(semester: string): { year: string; term: string } {
	const slash = semester.indexOf("/");
	if (slash < 0) throw new Error("semester must be YYYY-YYYY/winter or YYYY-YYYY/summer");
	const year = semester.slice(0, slash);
	const term = semester.slice(slash + 1);
	const dash = year.indexOf("-");
	if (dash < 0) throw new Error("academic year must be YYYY-YYYY");
	const start = year.slice(0, dash);
	const end = year.slice(dash + 1);
	if (
		!/^\d{4}$/.test(start) ||
		!/^\d{4}$/.test(end) ||
		Number(start) + 1 !== Number(end) ||
		(term !== "winter" && term !== "summer")
	) {
		throw new Error("semester must have consecutive years and winter or summer term");
	}
	return { year, term };
}

export function checkCode(code: string): void {
	if (!/^[A-Z0-9]+$/.test(code)) throw new Error("code must be uppercase ASCII letters and digits");
}

export function isCode(code: string): boolean {
	return /^[A-Z0-9]+$/.test(code);
}

export function slug(title: string): string {
	let result = "";
	for (const ch of title) {
		if (/^[A-Za-z0-9]$/.test(ch)) {
			result += ch;
		} else if (ch === " " || ch === "-" || ch === "_") {
			if (result !== "" && !result.endsWith("-")) result += "-";
		} else {
			throw new Error("title contains unsafe characters");
		}
	}
	result = result.replace(/-+$/, "");
	if (result === "") throw new Error("title must contain letters or digits");
	return result;
}

/**
 * Checks each existing path component without following symlinks. A single-writer safety
 * check, not protection against a concurrent directory replacement.
 */
export function safePath(path: string): void {
	const parts = path.split(nodePath.sep === "\\" ? /[\\/]/ : /\//);
	let current = path.startsWith(nodePath.sep) ? nodePath.sep : "";
	for (const part of parts) {
		if (part === "..") throw new Error(`parent traversal refused: ${path}`);
		if (part === "." || part === "") continue;
		current = current === "" ? part : nodePath.join(current, part);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(current);
		} catch (error) {
			if (isNotFound(error)) continue;
			throw ioError(current, error);
		}
		if (stat.isSymbolicLink()) throw new Error(`symlink refused: ${current}`);
	}
}

export function ensureDir(path: string): void {
	safePath(path);
	try {
		fs.mkdirSync(path, { recursive: true });
	} catch (error) {
		throw ioError(path, error);
	}
	safePath(path);
}

export function lastSemester(root: string): string | null {
	const path = nodePath.join(root, PREFERENCE);
	safePath(path);
	let text: string;
	try {
		text = fs.readFileSync(path, "utf8");
	} catch (error) {
		if (isNotFound(error)) return null;
		throw ioError(path, error);
	}
	let selected: string | undefined;
	try {
		selected = TomlDocument.parse(text).root.str("last_semester");
	} catch (error) {
		throw ioError(path, error);
	}
	if (selected === undefined) throw new Error(`${path}: last_semester must be YEAR/TERM`);
	try {
		semesterParts(selected);
	} catch (error) {
		throw new Error(`${path}: last_semester: ${error instanceof Error ? error.message : String(error)}`);
	}
	return selected;
}

export function saveSemester(root: string, selected: string): void {
	semesterParts(selected);
	safePath(root);
	const path = nodePath.join(root, PREFERENCE);
	let old: Buffer | undefined;
	try {
		old = fs.readFileSync(path);
	} catch (error) {
		if (!isNotFound(error)) throw ioError(path, error);
	}
	// Validate the previous preference before updating it; never overwrite malformed state.
	if (old !== undefined) lastSemester(root);
	const doc = old === undefined ? TomlDocument.parse("") : TomlDocument.parse(old.toString("utf8"));
	doc.setValue(doc.root, "last_semester", selected);
	if (old === undefined) publishNew(path, doc);
	else replaceChecked(path, old, doc);
}
