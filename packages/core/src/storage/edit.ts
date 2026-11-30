// Study edits on a loaded manifest: item resolution, rating, completion, adding entries.

import type { Table, TomlDocument } from "../toml/document";
import { entries, rating } from "./manifest";
import { completionState, setField } from "./progress";
import { slug } from "./workspace";

type Path = readonly number[];

const USIZE_MAX = (BigInt(1) << BigInt(64)) - BigInt(1);

/** Rust: every dot-separated part parses as a positive `usize` (digits only, up to 2^64 - 1). */
function numericPath(target: string): boolean {
	return target.split(".").every((part) => /^[0-9]+$/.test(part) && BigInt(part) > BigInt(0) && BigInt(part) <= USIZE_MAX);
}

/** The 1-based `number`th element, or undefined when it is beyond the end. */
function nth<T>(list: readonly T[], number: bigint): T | undefined {
	return number >= BigInt(1) && number <= BigInt(list.length) ? list[Number(number) - 1] : undefined;
}

function tableAt(doc: TomlDocument, path: Path): Table {
	const root = entries(doc, "items")[path[0] ?? 0];
	if (root === undefined) throw new Error("item not found");
	let table: Table = root;
	for (const index of path.slice(1)) {
		const child = table.aot("subtasks")?.[index];
		if (child === undefined) throw new Error("subtask not found");
		table = child;
	}
	return table;
}

function samePath(a: Path, b: Path): boolean {
	return a.length === b.length && a.every((n, i) => n === b[i]);
}

/** Path of a displayed `1.2.3` number within a section (item number, then subtask numbers). */
function numbered(doc: TomlDocument, section: string, target: string): Path {
	const indices = target.split(".").map((part) => BigInt(part));
	const roots = entries(doc, "items");
	const root = nth(
		roots.map((t, i) => [t, i] as const).filter(([t]) => t.str("section") === section),
		indices[0] ?? BigInt(1),
	)?.[1];
	if (root === undefined) throw new Error("item number not found in section");
	const path = [root];
	for (const number of indices.slice(1)) {
		const children = tableAt(doc, path).aot("subtasks");
		if (children === undefined || nth(children, number) === undefined) throw new Error("subtask number not found");
		path.push(Number(number) - 1);
	}
	return path;
}

/** Resolves an id, title path or displayed numeric path to a table path. */
export function resolve(doc: TomlDocument, section: string | undefined, target: string): Path {
	if (target === "") throw new Error("missing --item");
	const roots = entries(doc, "items");
	const numeric = numericPath(target);
	let byNumber: { path: Path } | { error: Error } | undefined;
	if (numeric && section !== undefined) {
		try {
			byNumber = { path: numbered(doc, section, target) };
		} catch (error) {
			byNumber = { error: error instanceof Error ? error : new Error(String(error)) };
		}
	}
	const parts = target.split("/");
	if (parts.some((p) => p === "")) {
		throw new Error("invalid title path; use a displayed numeric path for titles containing '/'");
	}
	// Consider both names: an ID script remains valid unless it conflicts with a title.
	let candidates: Path[] = roots
		.map((t, i) => [t, i] as const)
		.filter(([t]) => (t.str("id") === parts[0] || t.str("title") === parts[0]) && (section === undefined || t.str("section") === section))
		.map(([, i]) => [i]);
	for (const part of parts.slice(1)) {
		candidates = candidates.flatMap((path) => {
			const index = tableAt(doc, path).aot("subtasks")?.findIndex((t) => t.str("title") === part) ?? -1;
			return index < 0 ? [] : [[...path, index]];
		});
	}
	if (byNumber !== undefined) {
		if ("path" in byNumber) {
			const found = byNumber.path;
			if (!candidates.some((c) => samePath(c, found))) candidates.push(found);
		} else if (candidates.length === 0) {
			throw byNumber.error;
		}
	} else if (numeric && section === undefined) {
		throw new Error("numeric --item requires --section");
	}
	if (candidates.length !== 1) {
		const guidance =
			numeric && candidates.length > 1
				? "numeric path conflicts with a title; use an unambiguous stable ID or rename the title"
				: "specify --section or use a displayed numeric path";
		throw new Error(`item ${target} ${candidates.length === 0 ? "not found" : "ambiguous"}: ${guidance}`);
	}
	return candidates[0] ?? [];
}

export function rateTarget(doc: TomlDocument, section: string | undefined, target: string, weight: number): void {
	if (weight < 0) throw new Error("rating must be nonnegative");
	setField(doc, tableAt(doc, resolve(doc, section, target)), "rating", BigInt(weight));
}

export function toggleTarget(doc: TomlDocument, section: string | undefined, target: string): boolean {
	const entry = tableAt(doc, resolve(doc, section, target));
	const parent = (entry.aot("subtasks")?.length ?? 0) > 0;
	const next = completionState(entry) !== "done";
	if (parent) {
		if (!next && entry.bool("done_override") !== true && entry.bool("done") !== true) {
			throw new Error(`item ${target} is done because all children are done; reopen a child instead`);
		}
		if (next) {
			setField(doc, entry, "done_override", true);
		} else {
			if (entry.hasValue("done_override")) setField(doc, entry, "done_override", false);
			if (entry.hasValue("done")) setField(doc, entry, "done", false);
		}
	} else {
		if (!entry.hasValue("done")) throw new Error(`item ${target}: missing done`);
		setField(doc, entry, "done", next);
	}
	return next;
}

/** Sets completion to `wanted`; a no-op when already in that state so stale requests cannot flip it back. */
export function setDoneTarget(doc: TomlDocument, section: string | undefined, target: string, wanted: boolean): boolean {
	const entry = tableAt(doc, resolve(doc, section, target));
	if ((completionState(entry) === "done") === wanted) return wanted;
	return toggleTarget(doc, section, target);
}

export function addSection(doc: TomlDocument, title: string): string {
	const id = slug(title).toLowerCase();
	if (entries(doc, "sections").some((s) => s.str("id") === id)) throw new Error(`section already exists: ${id}`);
	doc.pushTable(doc.root, "sections", [
		["id", id],
		["title", title],
	]);
	return id;
}

/**
 * Lookup tables over a manifest's root items, so a batch of `addItem` calls (adopt) does not rescan every item
 * for each one. Pass the same index to every call of a batch; it is updated as items are added, and it is only
 * valid while `doc`'s items change through `addItem`.
 */
export class ItemIndex {
	private readonly ids = new Set<string>();
	private readonly paths = new Set<string>();
	private readonly bySection = new Map<string, Set<string>>();
	private sectionIds = new Set<string>();
	private sectionCount = -1;
	private nextManual = 1;

	constructor(private readonly doc: TomlDocument) {
		for (const item of entries(doc, "items")) {
			const id = item.str("id");
			if (id !== undefined) this.ids.add(id);
			const path = item.str("path");
			if (path !== undefined) this.paths.add(path);
			const section = item.str("section");
			const title = item.str("title");
			if (section !== undefined && title !== undefined) this.titles(section).add(title);
		}
	}

	/** The titles of the root items in `section`; the live set, which `addItem` keeps current. */
	titles(section: string): Set<string> {
		let found = this.bySection.get(section);
		if (found === undefined) {
			found = new Set();
			this.bySection.set(section, found);
		}
		return found;
	}

	hasSection(id: string): boolean {
		const sections = entries(this.doc, "sections");
		if (sections.length !== this.sectionCount) {
			this.sectionIds = new Set(sections.map((s) => s.str("id")).filter((s): s is string => s !== undefined));
			this.sectionCount = sections.length;
		}
		return this.sectionIds.has(id);
	}

	hasPath(path: string): boolean {
		return this.paths.has(path);
	}

	/** Smallest `manual-N` (N >= 1) that no item uses; ids only ever get added, so the search resumes where it stopped. */
	freeManualId(): string {
		while (this.ids.has(`manual-${this.nextManual}`)) this.nextManual++;
		return `manual-${this.nextManual}`;
	}

	added(id: string, section: string, title: string, path: string | undefined): void {
		this.ids.add(id);
		this.titles(section).add(title);
		if (path !== undefined) this.paths.add(path);
	}
}

export function addItem(
	doc: TomlDocument,
	section: string,
	kind: string,
	title: string,
	path?: string,
	index: ItemIndex = new ItemIndex(doc),
): string {
	if (!index.hasSection(section)) throw new Error(`unknown section: ${section}`);
	if (index.titles(section).has(title)) throw new Error(`item title already exists in section ${section}: ${title}`);
	const id = index.freeManualId();
	if (path !== undefined && index.hasPath(path)) throw new Error(`path already tracked: ${path}`);
	doc.pushTable(doc.root, "items", [
		["id", id],
		["section", section],
		["kind", kind],
		["title", title],
		...(path === undefined ? [] : ([["path", path]] as const)),
		["done", false],
	]);
	index.added(id, section, title, path);
	return id;
}

export function addSubtask(doc: TomlDocument, section: string, target: string, title: string, weight?: number): void {
	if (title.trim() === "" || title.includes("/")) throw new Error("subtask title must be nonempty and cannot contain '/'");
	if (weight !== undefined && weight < 0) throw new Error("rating must be nonnegative");
	const parent = tableAt(doc, resolve(doc, section, target));
	const inline = parent.value("subtasks");
	const emptyInline = Array.isArray(inline) && inline.length === 0;
	const children = parent.aot("subtasks");
	if (parent.has("subtasks") && children === undefined && !emptyInline) throw new Error("subtasks must be an array of tables");
	const first = children === undefined || children.length === 0;
	if (children?.some((child) => child.str("title") === title)) throw new Error(`subtask title already exists: ${title}`);
	const inherited = first ? rating(parent) : null;
	const given = weight === undefined ? null : BigInt(weight);
	const chosen = given ?? inherited;
	if (first && parent.bool("done") === true) setField(doc, parent, "done", false);
	if (first && parent.hasValue("done_override")) setField(doc, parent, "done_override", false);
	// An inline empty array is replaced by the table array; its inline comment moves to the header.
	const suffix = emptyInline ? (parent.suffix("subtasks") ?? "") : "";
	if (emptyInline) doc.remove(parent, "subtasks", true);
	doc.pushTable(
		parent,
		"subtasks",
		[["title", title], ["done", false], ...(chosen === null ? [] : ([["rating", chosen]] as const))],
		suffix,
	);
}
