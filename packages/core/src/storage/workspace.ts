import * as fs from "node:fs";
import * as nodePath from "node:path";
import { TomlDocument } from "../toml/document";
import { publishNew, replaceChecked } from "./manifest";

const PREFERENCE = ".fpt.toml";

/** Writes every byte (`write_all`): `writeSync` may accept fewer bytes than requested. */
export function writeAll(fd: number, bytes: Uint8Array): void {
	let offset = 0;
	while (offset < bytes.length) {
		const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
		if (written === 0) throw new Error("failed to write whole buffer");
		offset += written;
	}
}

/** Rust orders `String` by UTF-8 bytes, which is not JavaScript's UTF-16 code unit order. */
export function byteCompare(a: string, b: string): number {
	return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function components(path: string): string[] {
	const parts = path.split(nodePath.sep === "\\" ? /[\\/]/ : "/").filter((part) => part !== "" && part !== ".");
	return path.startsWith(nodePath.sep) ? [nodePath.sep, ...parts] : parts;
}

/** Rust's `PathBuf` order: component by component, each compared as bytes ("A/x" < "A-b/x"). */
export function comparePaths(a: string, b: string): number {
	const x = components(a);
	const y = components(b);
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const order = byteCompare(x[i] as string, y[i] as string);
		if (order !== 0) return order;
	}
	return x.length - y.length;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Rust's `io::ErrorKind::InvalidData` text for `read_to_string` / `read_line` on non-UTF-8 input. */
export const INVALID_UTF8 = "stream did not contain valid UTF-8";
const LOSSY_UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** One directory entry with its raw bytes; `name` is null unless the file name is valid UTF-8. */
export interface RawEntry {
	raw: Buffer;
	name: string | null;
	/** Name with invalid bytes replaced by U+FFFD, like `OsStr::to_string_lossy`. */
	lossy: string;
}

export function rawEntry(raw: Buffer): RawEntry {
	let name: string | null = null;
	try {
		name = STRICT_UTF8.decode(raw);
	} catch {
		// not UTF-8
	}
	return { raw, name, lossy: name ?? LOSSY_UTF8.decode(raw) };
}

/** Directory entries as bytes, so names that are not UTF-8 stay distinguishable and addressable. */
export function readEntries(dir: string | Buffer): RawEntry[] {
	return fs.readdirSync(dir, { encoding: "buffer" }).map(rawEntry);
}

/** `dir/name` as bytes for entries whose name may not be UTF-8. */
export function joinRaw(dir: string | Buffer, raw: Buffer): Buffer {
	return Buffer.concat([Buffer.isBuffer(dir) ? dir : Buffer.from(dir, "utf8"), Buffer.from(nodePath.sep), raw]);
}

/** glibc `strerror` text and errno for the codes the CLI can meet; Rust's `io::Error` Display prints them. */
const OS_ERRORS: Readonly<Record<string, readonly [number, string]>> = {
	EPERM: [1, "Operation not permitted"],
	ENOENT: [2, "No such file or directory"],
	EACCES: [13, "Permission denied"],
	EEXIST: [17, "File exists"],
	EXDEV: [18, "Invalid cross-device link"],
	ENOTDIR: [20, "Not a directory"],
	EISDIR: [21, "Is a directory"],
	ENOSPC: [28, "No space left on device"],
	ENOTEMPTY: [39, "Directory not empty"],
	ELOOP: [40, "Too many levels of symbolic links"],
};

/** An fs error as Rust's `std::io::Error` Display (`No such file or directory (os error 2)`); other errors keep their message. */
export function ioMessage(error: unknown): string {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	const known = typeof code === "string" && Object.hasOwn(OS_ERRORS, code) ? OS_ERRORS[code] : undefined;
	if (known !== undefined) return `${known[1]} (os error ${known[0]})`;
	return error instanceof Error ? error.message : String(error);
}

/** `path: message` like the Rust CLI's I/O errors. */
export function ioError(path: string, error: unknown): Error {
	return new Error(`${path}: ${ioMessage(error)}`);
}

/**
 * Rust `Path::join`: appends `/` only when the left side does not already end with one, and never
 * normalises, so printed paths keep the spelling of `--root` (`./w`, `w//`). An absolute right side replaces the left.
 */
export function rustJoin(base: string, ...parts: string[]): string {
	let result = base;
	for (const part of parts) {
		if (nodePath.isAbsolute(part)) result = part;
		else if (result === "" || result.endsWith("/") || result.endsWith(nodePath.sep)) result += part;
		else result += `${nodePath.sep}${part}`;
	}
	return result;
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
	const path = rustJoin(root, PREFERENCE);
	safePath(path);
	let text: string;
	try {
		text = STRICT_UTF8.decode(fs.readFileSync(path));
	} catch (error) {
		if (isNotFound(error)) return null;
		if (error instanceof TypeError) throw new Error(`${path}: ${INVALID_UTF8}`);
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
	const path = rustJoin(root, PREFERENCE);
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
