// Subject manifest core: loading with validation, collection/field access, atomic writes.
// Study editing lives in ./edit.ts and progress math in ./progress.ts.

import * as fs from "node:fs";
import * as nodePath from "node:path";
import { assertValidToml, type Table, TomlDocument } from "../toml/document";
import { relativeFile } from "./discovery";
import { validateArtifacts } from "./validate";
import { ioError, rustJoin, safePath, writeAll } from "./workspace";

let nextTemp = 0;

export function newSubject(code: string, title: string): TomlDocument {
	const doc = TomlDocument.parse("");
	doc.setValue(doc.root, "code", code);
	doc.setValue(doc.root, "title", title);
	doc.ensureCollection("sections");
	doc.ensureCollection("items");
	return doc;
}

export function entries(doc: TomlDocument, key: string): Table[] {
	const found = doc.root.aot(key);
	if (found === undefined) throw new Error(`invalid or missing [[${key}]] collection`);
	return found;
}

export function field(table: Table, key: string): string {
	const value = table.str(key);
	if (value === undefined) throw new Error(`invalid or missing ${key}`);
	return value;
}

/** Nonnegative rating, `null` when unrated. */
export function rating(entry: Table): bigint | null {
	if (!entry.hasValue("rating")) return null;
	const value = entry.value("rating");
	if (typeof value === "bigint" && value >= BigInt(0)) return value;
	throw new Error("rating must be a nonnegative integer");
}

export function subtasksOf(entry: Table): Table[] | undefined {
	const children = entry.aot("subtasks");
	return children !== undefined && children.length > 0 ? children : undefined;
}

function validateTree(entry: Table, subject: string, context: string): void {
	const wrap = (error: unknown): Error =>
		new Error(`${context}: ${error instanceof Error ? error.message : String(error)}`);
	try {
		rating(entry);
	} catch (error) {
		throw wrap(error);
	}
	if (entry.hasValue("path")) {
		const relative = entry.str("path");
		if (relative === undefined) throw new Error(`${context}: invalid item path`);
		try {
			relativeFile(subject, relative);
		} catch (error) {
			throw wrap(error);
		}
	}
	for (const key of ["done", "done_override"]) {
		if (entry.hasValue(key) && entry.bool(key) === undefined) throw new Error(`${context}: ${key} must be a Boolean`);
	}
	if (!entry.has("subtasks")) return;
	const raw = entry.value("subtasks");
	if (Array.isArray(raw) && raw.length === 0) return;
	const children = entry.aot("subtasks");
	if (children === undefined) throw new Error(`${context}: subtasks must be an array of tables`);
	const titles = new Set<string>();
	for (const child of children) {
		let title: string;
		try {
			title = field(child, "title");
		} catch (error) {
			throw new Error(`${context}: subtask: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (title === "" || titles.has(title)) throw new Error(`${context}: empty or duplicate subtask title: ${title}`);
		titles.add(title);
		if (child.bool("done") === undefined) throw new Error(`${context}/${title}: done must be a Boolean`);
		validateTree(child, subject, `${context}/${title}`);
	}
}

/** A section's `parent` names another existing section, and following parents never comes back to it. */
function validateSectionParents(doc: TomlDocument): void {
	const parents = new Map<string, string | undefined>();
	for (const t of entries(doc, "sections")) parents.set(field(t, "id"), t.str("parent"));
	for (const [id, parent] of parents) {
		if (parent === undefined) continue;
		if (!parents.has(parent)) throw new Error(`section ${id}: unknown parent ${parent}`);
		const seen = new Set([id]);
		for (let at: string | undefined = parent; at !== undefined; at = parents.get(at)) {
			if (seen.has(at)) throw new Error(`section ${id}: parent cycle`);
			seen.add(at);
		}
	}
}

/** Identity and imported-artifact checks (Rust `storage::import::validate_metadata`). */
export function validateMetadata(subject: string, doc: TomlDocument): void {
	const ids = new Set<string>();
	const sources = new Set<string>();
	for (const key of ["sections", "items"]) {
		for (const t of entries(doc, key)) {
			const id = field(t, "id");
			if (ids.has(`${key}:${id}`)) throw new Error("duplicate manifest ID");
			ids.add(`${key}:${id}`);
			const source = t.str("source_id");
			if (source !== undefined) {
				if (sources.has(source)) throw new Error("duplicate imported source");
				sources.add(source);
			}
			if (key === "sections") {
				if (source !== undefined && t.str("path") === undefined) throw new Error(`imported section ${id} requires a string path`);
				const p = t.str("path");
				if (p !== undefined) relativeFile(subject, p);
				for (const k of ["parent", "found_in", "found_anchor"]) {
					if (t.hasValue(k) && t.str(k) === undefined) throw new Error(`section ${id}: ${k} must be a string`);
				}
				const found = t.str("found_in");
				if (found !== undefined) relativeFile(subject, found);
			}
		}
	}
	validateSectionParents(doc);
	validateArtifacts(subject, doc);
}

export function load(path: string): { doc: TomlDocument; bytes: Buffer } {
	safePath(path);
	let bytes: Buffer;
	try {
		bytes = fs.readFileSync(path);
	} catch (error) {
		throw ioError(path, error);
	}
	let doc: TomlDocument;
	try {
		doc = TomlDocument.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch (error) {
		throw ioError(path, error);
	}
	for (const key of ["sections", "items"]) doc.ensureCollection(key);
	for (const section of entries(doc, "sections")) {
		field(section, "id");
		field(section, "title");
	}
	const subject = nodePath.dirname(path);
	const rootTitles = new Set<string>();
	for (const entry of entries(doc, "items")) {
		const id = field(entry, "id");
		validateTree(entry, subject, `${path}: item ${id}`);
		const section = entry.str("section");
		const title = entry.str("title");
		if (section !== undefined && title !== undefined) {
			const key = JSON.stringify([section, title]);
			if (rootTitles.has(key)) throw new Error(`${path}: duplicate item title in section ${section}: ${title}`);
			rootTitles.add(key);
		}
	}
	validateMetadata(subject, doc);
	return { doc, bytes };
}

/** Syncs the directory after publishing `path`; failures name `path`, like the Rust CLI. */
function syncDirectory(path: string): void {
	let fd: number | undefined;
	try {
		fd = fs.openSync(nodePath.dirname(path), "r");
		fs.fsyncSync(fd);
	} catch (error) {
		// Directories cannot be opened for sync on Windows.
		if (process.platform !== "win32") throw ioError(path, error);
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

function writeTemp(path: string, bytes: Uint8Array): string {
	const dir = nodePath.dirname(path);
	for (let attempt = 0; attempt < 32; attempt++) {
		const temp = rustJoin(dir, `.fit-${process.pid}-${process.hrtime.bigint()}-${nextTemp++}-${nodePath.basename(path)}.tmp`);
		let fd: number;
		try {
			fd = fs.openSync(temp, "wx");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw ioError(temp, error);
		}
		try {
			writeAll(fd, bytes);
			fs.fsyncSync(fd);
		} catch (error) {
			fs.closeSync(fd);
			fs.rmSync(temp, { force: true });
			throw ioError(temp, error);
		}
		fs.closeSync(fd);
		return temp;
	}
	throw new Error("could not allocate unique temporary manifest");
}

export function publishNew(path: string, doc: TomlDocument): void {
	publishBytes(path, Buffer.from(doc.toString(), "utf8"));
}

/** Atomic no-clobber publish: a hard link fails when the target already exists. */
export function publishBytes(path: string, bytes: Uint8Array): void {
	safePath(path);
	assertValidToml(Buffer.from(bytes).toString("utf8"));
	publishFile(path, bytes);
}

/** Rust `manifest::publish_bytes` for any file (artifacts, baselines): atomic no-clobber publish, no TOML check. */
export function publishFile(path: string, bytes: Uint8Array): void {
	safePath(path);
	const temp = writeTemp(path, bytes);
	try {
		fs.linkSync(temp, path);
	} catch (error) {
		throw ioError(path, error);
	} finally {
		fs.rmSync(temp, { force: true });
	}
	syncDirectory(path);
}

/** Atomically replaces an existing file (temp file + rename): for a note whose unedited copy is re-rendered in place. */
export function replaceFile(path: string, bytes: Uint8Array): void {
	safePath(path);
	const temp = writeTemp(path, bytes);
	try {
		fs.renameSync(temp, path);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw ioError(path, error);
	}
	syncDirectory(path);
}

function readSnapshot(path: string): Buffer {
	try {
		return fs.readFileSync(path);
	} catch (error) {
		throw ioError(path, error);
	}
}

/**
 * Single-writer checked replacement: compares the original snapshot before the atomic rename.
 * Another process can still write between compare and rename; this is not an interprocess lock.
 */
export function replaceChecked(path: string, original: Uint8Array, doc: TomlDocument): void {
	safePath(path);
	const text = doc.toString();
	// Never write a manifest that no longer parses, whatever edit produced it.
	assertValidToml(text);
	const changed = (): Error => new Error(`${path} changed since read; retry`);
	if (!readSnapshot(path).equals(original)) throw changed();
	const temp = writeTemp(path, Buffer.from(text, "utf8"));
	try {
		safePath(path);
		if (!readSnapshot(path).equals(original)) throw changed();
		fs.renameSync(temp, path);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
	syncDirectory(path);
}

/** Imported artifacts as plain data (read-only view of `[[artifacts]]`). */
export function artifacts(doc: TomlDocument): readonly Record<string, unknown>[] {
	const found = doc.data.artifacts;
	return Array.isArray(found) ? (found as Record<string, unknown>[]) : [];
}
