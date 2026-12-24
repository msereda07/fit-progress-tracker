// Folder scanning helpers for `adopt`: ordering, subject-manifest lookup, name inference.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import type { AdoptResult, CountEvent, ImportEvent, PhaseEvent } from "../contract";
import type { TomlDocument } from "../toml/document";
import { entries, field, rating } from "./manifest";
import { completionState } from "./progress";
import { ownsSharedDir, SHARED_DIR } from "./shared";
import { byteCompare, comparePaths, ioError, isCode, joinRaw, rawEntry, readEntries, rustJoin, safePath, slug } from "./workspace";

export const GENERAL = "General";

/** Progress callback and cancellation for long-running folder operations. */
export interface AdoptHooks {
	onEvent?: (event: ImportEvent) => void;
	signal?: AbortSignal;
}

export function phaseEvent(phase: string): PhaseEvent {
	return { v: 1, event: "phase", phase };
}

export function countEvent(phase: string, done: number, total: number | null): CountEvent {
	return { v: 1, event: "count", phase, done, total };
}

export function sha256Hex(data: Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

export interface Found {
	section: string;
	path: string;
}

export interface Walk {
	/** Top-level subfolders in natural order. */
	top: string[];
	files: Found[];
	rootFiles: boolean;
	skipped: [string, string][];
}

export function cancelledError(stage: string): Error {
	return new Error(`adopt: cancelled; stage: ${stage}`);
}

/** Case-insensitive order where digit runs compare by value ("2" < "10"). */
export function natural(a: string, b: string): number {
	const x = [...a];
	const y = [...b];
	let i = 0;
	let j = 0;
	const isDigit = (c: string | undefined): c is string => c !== undefined && c >= "0" && c <= "9";
	for (;;) {
		const c = x[i];
		const d = y[j];
		if (c === undefined && d === undefined) return byteCompare(a, b);
		if (c === undefined) return -1;
		if (d === undefined) return 1;
		if (isDigit(c) && isDigit(d)) {
			const run = (chars: string[], from: number): [string, number] => {
				let end = from;
				while (isDigit(chars[end])) end++;
				return [chars.slice(from, end).join("").replace(/^0+/, ""), end];
			};
			const [n, nextI] = run(x, i);
			const [m, nextJ] = run(y, j);
			i = nextI;
			j = nextJ;
			if (n.length !== m.length) return n.length < m.length ? -1 : 1;
			if (n !== m) return n < m ? -1 : 1;
			continue;
		}
		const lc = c.toLowerCase();
		const ld = d.toLowerCase();
		if (lc !== ld) return byteCompare(lc, ld);
		i++;
		j++;
	}
}

/** Code and title from `IAL` or `IAL-Some-title`; both are unknown for other names. */
export function infer(name: string): { code?: string; title?: string } {
	if (isCode(name)) return { code: name, title: name };
	const dash = name.indexOf("-");
	if (dash >= 0 && isCode(name.slice(0, dash))) {
		const prefix = name.slice(0, dash);
		const title = name.slice(dash + 1).replace(/[-_]/g, " ").trim();
		return { code: prefix, title: title === "" ? prefix : title };
	}
	return {};
}

/** The folder's own manifest: exactly one `<CODE>.toml` directly inside it. */
export function findManifest(folder: string): string | undefined {
	let names: string[];
	try {
		names = fs.readdirSync(folder);
	} catch (error) {
		throw ioError(folder, error);
	}
	const found: string[] = [];
	for (const name of names) {
		if (nodePath.extname(name) !== ".toml" || !isCode(nodePath.basename(name, ".toml"))) continue;
		const path = rustJoin(folder, name);
		safePath(path);
		found.push(path);
	}
	found.sort(comparePaths);
	if (found.length > 1) throw new Error(`multiple subject manifests in ${folder}: ${found[0]} and ${found[1]}`);
	return found[0];
}

export async function walkDir(
	dir: string,
	relative: string,
	top: string | undefined,
	manifestName: string | undefined,
	walk: Walk,
	hooks: AdoptHooks,
): Promise<void> {
	const join = (name: string): string => (relative === "" ? name : `${relative}/${name}`);
	const names: string[] = [];
	try {
		for (const raw of await fsp.readdir(dir, { encoding: "buffer" })) {
			const entry = rawEntry(raw);
			if (entry.name === null) walk.skipped.push([join(entry.lossy), "non-utf8-name"]);
			else names.push(entry.name);
		}
	} catch (error) {
		throw ioError(dir, error);
	}
	names.sort(natural);
	for (const name of names) {
		if (hooks.signal?.aborted === true) throw cancelledError("scan");
		const path = rustJoin(dir, name);
		const rel = join(name);
		if (name.startsWith(".")) {
			walk.skipped.push([rel, "hidden"]);
			continue;
		}
		let stat: fs.Stats;
		try {
			stat = await fsp.lstat(path);
		} catch (error) {
			throw ioError(path, error);
		}
		if (stat.isSymbolicLink()) {
			walk.skipped.push([rel, "symlink"]);
		} else if (stat.isDirectory()) {
			// Shared materials have their own list.
			if (top === undefined && name === SHARED_DIR && ownsSharedDir(path, manifestName)) continue;
			if (top === undefined) walk.top.push(name);
			await walkDir(path, rel, top ?? name, manifestName, walk, hooks);
		} else if (stat.isFile()) {
			if (top === undefined && manifestName === name) continue;
			walk.rootFiles ||= top === undefined;
			walk.files.push({ section: top ?? GENERAL, path: rel });
			if (walk.files.length % 100 === 0) hooks.onEvent?.(countEvent("scan", walk.files.length, null));
		} else {
			walk.skipped.push([rel, "not-regular-file"]);
		}
	}
}

/** Reuses a section with this title, else appends one with a unique ASCII id. */
export function ensureSection(doc: TomlDocument, title: string): { id: string; isNew: boolean } {
	const sections = entries(doc, "sections");
	const existing = sections.find((s) => s.str("title") === title);
	if (existing !== undefined) return { id: field(existing, "id"), isNew: false };
	const id = sectionId(title, new Set(sections.map((s) => s.str("id"))));
	doc.pushTable(doc.root, "sections", [
		["id", id],
		["title", title],
	]);
	return { id, isNew: true };
}

/** The ASCII id a new section with this title gets; `taken` are the ids of the others. */
export function sectionId(title: string, taken: ReadonlySet<string | undefined>): string {
	let base: string;
	try {
		base = slug(title).toLowerCase();
	} catch {
		try {
			base = slug(title.replace(/[^A-Za-z0-9 _-]/g, "")).toLowerCase();
		} catch {
			base = "section";
		}
	}
	let id = base;
	for (let number = 2; taken.has(id); number++) id = `${base}-${number}`;
	return id;
}

export function splitName(path: string): [string, string] {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? ["", path] : [path.slice(0, slash), path.slice(slash + 1)];
}

export function stemExt(name: string): [string, string] {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ""];
}

export function existingCounts(doc: TomlDocument): AdoptResult["existing"] {
	let items = 0;
	let rated = 0;
	let done = 0;
	for (const entry of entries(doc, "items")) {
		items += 1;
		rated += rating(entry) === null ? 0 : 1;
		done += completionState(entry) === "done" ? 1 : 0;
	}
	return { items, rated, done };
}

export function refuseDuplicateCode(semesterDir: string, folder: string, code: string): void {
	let entries: ReturnType<typeof readEntries>;
	try {
		entries = readEntries(semesterDir);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry.name !== null && comparePaths(rustJoin(semesterDir, entry.name), folder) === 0) continue;
		const manifest = joinRaw(joinRaw(semesterDir, entry.raw), Buffer.from(`${code}.toml`));
		if (fs.statSync(manifest, { throwIfNoEntry: false })?.isFile() === true) {
			throw new Error(`subject code already exists: ${code}`);
		}
	}
}
