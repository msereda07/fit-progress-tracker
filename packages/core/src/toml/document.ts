// Format-preserving TOML document (the `toml_edit` equivalent): the source is kept as
// header/statement text per table, and edits only splice the statements they touch.

import { parse, TomlError } from "smol-toml";
import { formatPath, type KeyInfo, keyAsEntry, type Line, Table } from "./table";
import { formatKey, formatValue, type ParsedKey, parseKey, parseValue, type TomlValue } from "./value";

/**
 * Rewrites a smol-toml error into the wording of toml_edit (`TOML parse error at line N, column M`,
 * a source snippet, then the reason); callers and black-box tests rely on the line and column words.
 */
function parseError(error: unknown, text: string): unknown {
	if (!(error instanceof TomlError)) return error;
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	let line = error.line;
	let column = error.column;
	const trimmed = (n: number): string => (lines[n - 1] ?? "").replace(/\r$/, "");
	if (line > lines.length) {
		// The error is at end of input: toml_edit points just past the last line.
		line = Math.max(lines.length, 1);
		column = trimmed(line).length + 1;
	}
	const gutter = " ".repeat(String(line).length);
	const reason = (error.message.split("\n")[0] ?? "").replace(/^Invalid TOML document: /, "");
	return new Error(
		`TOML parse error at line ${line}, column ${column}\n${gutter} |\n${line} | ${trimmed(line)}\n${gutter} | ${" ".repeat(Math.max(column - 1, 0))}^\n${reason}\n`,
	);
}

const validate = (text: string): Record<string, unknown> => {
	try {
		return parse(text, { integersAsBigInt: "asNeeded" });
	} catch (error) {
		throw parseError(error, text);
	}
};

/** Throws (with the toml_edit-style message) unless `text` is a valid TOML document. */
export function assertValidToml(text: string): void {
	validate(text);
}

export { Table } from "./table";
export type { TomlValue } from "./value";

/**
 * `keyRaw` is the key's source spelling including its blanks, kept when a table header key is replaced by a
 * value (toml_edit keeps the key and its decor); a fresh key is printed as `key = `.
 */
function entryLine(key: string, value: TomlValue, keyRaw?: string): Line {
	const head = `${keyRaw ?? `${formatKey(key)} `}= `;
	const body = formatValue(value);
	return { raw: `${head}${body}\n`, path: [key], vStart: head.length, vEnd: head.length + body.length };
}

function scanLine(text: string, start: number): { line: Line; next: number } {
	const eol = text.indexOf("\n", start);
	const lineEnd = eol < 0 ? text.length : eol + 1;
	let j = start;
	while (text.charAt(j) === " " || text.charAt(j) === "\t") j++;
	const ch = text.charAt(j);
	if (j >= lineEnd || ch === "\n" || ch === "\r" || ch === "#") {
		return { line: { raw: text.slice(start, lineEnd), vStart: 0, vEnd: 0 }, next: lineEnd };
	}
	const key = parseKey(text, j);
	const valueStart = key.end + 1;
	let vs = valueStart;
	while (text.charAt(vs) === " " || text.charAt(vs) === "\t") vs++;
	const value = parseValue(text, vs);
	const stmtEnd = text.indexOf("\n", value.end);
	const next = stmtEnd < 0 ? text.length : stmtEnd + 1;
	return {
		line: {
			// toml_edit terminates every entry line, even a last one without a line break.
			raw: text.slice(start, next) + (stmtEnd < 0 ? "\n" : ""),
			path: key.value,
			vStart: vs - start,
			vEnd: value.end - start,
		},
		next,
	};
}

/**
 * toml_edit prints the entries of a dotted-key table (`meta.x = 1`) together at the position of its first
 * key, in first-appearance order at every depth, so interleaved dotted keys are regrouped. A comment or blank
 * line travels with the entry that follows it (it is that entry's decor); trailing ones stay in place.
 */
function groupDotted(lines: Line[]): Line[] {
	if (!lines.some((line) => (line.path?.length ?? 0) > 1)) return lines;
	interface Chunk {
		lines: Line[];
		path: string[];
	}
	const chunks: Chunk[] = [];
	let pending: Line[] = [];
	for (const line of lines) {
		pending.push(line);
		if (line.path !== undefined) {
			chunks.push({ lines: pending, path: line.path });
			pending = [];
		}
	}
	const ordered: Chunk[] = [];
	const place = (group: Chunk[], depth: number): void => {
		const bySegment = new Map<string, Chunk[]>();
		for (const chunk of group) {
			const segment = chunk.path[depth] ?? "";
			const members = bySegment.get(segment);
			if (members === undefined) bySegment.set(segment, [chunk]);
			else members.push(chunk);
		}
		for (const members of bySegment.values()) {
			if (members.some((chunk) => chunk.path.length > depth + 1)) place(members, depth + 1);
			else ordered.push(...members);
		}
	};
	place(chunks, 0);
	return [...ordered.flatMap((chunk) => chunk.lines), ...pending];
}

/**
 * Mirrors toml_edit 0.25.15, which turns every CRLF into LF while parsing except inside multi-line
 * strings (their raw text is kept). Expects syntactically valid TOML.
 */
function normalizeNewlines(text: string): string {
	if (!text.includes("\r")) return text;
	let out = "";
	let i = 0;
	const copyTo = (end: number): void => {
		out += text.slice(i, end);
		i = end;
	};
	while (i < text.length) {
		const ch = text.charAt(i);
		if (ch === "\r" && text.charAt(i + 1) === "\n") {
			out += "\n";
			i += 2;
		} else if (ch === "#") {
			const eol = text.indexOf("\n", i);
			let end = eol < 0 ? text.length : eol;
			if (eol > 0 && text.charAt(eol - 1) === "\r") end = eol - 1;
			copyTo(end);
		} else if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
			const quote = ch;
			let j = i + 3;
			while (j < text.length) {
				if (quote === '"' && text.charAt(j) === "\\") j += 2;
				else if (text.startsWith(quote.repeat(3), j)) break;
				else j++;
			}
			j += 3;
			for (let extra = 0; extra < 2 && text.charAt(j) === quote; extra++) j++;
			copyTo(Math.min(j, text.length));
		} else if (ch === '"' || ch === "'") {
			let j = i + 1;
			while (j < text.length && text.charAt(j) !== ch) j += ch === '"' && text.charAt(j) === "\\" ? 2 : 1;
			copyTo(Math.min(j + 1, text.length));
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

export class TomlDocument {
	private rootTable: Table;
	private blocks: Table[];
	private blockSet: Set<Table>;
	private cached: { text: string; data: Record<string, unknown> } | undefined;

	private constructor(root: Table, blocks: Table[]) {
		this.rootTable = root;
		this.blocks = blocks;
		this.blockSet = new Set(blocks);
	}

	get root(): Table {
		return this.rootTable;
	}

	/**
	 * Independent deep copy with the same text, key order and table placement (toml_edit `DocumentMut::clone`),
	 * for provisional edits that are either kept with `assign` or dropped.
	 */
	clone(): TomlDocument {
		const copies = new Map<Table, Table>();
		const copy = (table: Table): Table => {
			const made = new Table(table.path, table.isArray);
			copies.set(table, made);
			made.header = table.header;
			made.lines = table.lines.map((line) => {
				const copied: Line = { raw: line.raw, vStart: line.vStart, vEnd: line.vEnd };
				if (line.path !== undefined) copied.path = [...line.path];
				return copied;
			});
			made.order.push(...table.order);
			// Key records are never mutated after creation, so both documents may share them.
			for (const [key, info] of table.keys) made.keys.set(key, info);
			made.chain = [...table.chain];
			for (const [key, child] of table.children) made.children.set(key, Array.isArray(child) ? child.map(copy) : copy(child));
			return made;
		};
		const root = copy(this.rootTable);
		return new TomlDocument(
			root,
			this.blocks.map((block) => copies.get(block) ?? copy(block)),
		);
	}

	/** Makes this document the given one (Rust `*doc = provisional`); `other` must not be used afterwards. */
	assign(other: TomlDocument): void {
		this.rootTable = other.rootTable;
		this.blocks = other.blocks;
		this.blockSet = other.blockSet;
		this.cached = undefined;
	}

	/** Throws on invalid TOML. */
	static parse(source: string): TomlDocument {
		validate(source);
		const text = normalizeNewlines(source);
		const root = new Table([], false);
		const blocks = [root];
		let current = root;
		let i = 0;
		while (i < text.length) {
			let j = i;
			while (text.charAt(j) === " " || text.charAt(j) === "\t") j++;
			if (text.charAt(j) !== "[") {
				const { line, next } = scanLine(text, i);
				current.lines.push(line);
				if (line.path !== undefined) current.touch(line.path[0] ?? "");
				i = next;
				continue;
			}
			const isArray = text.charAt(j + 1) === "[";
			const key = parseKey(text, j + (isArray ? 2 : 1));
			const eol = text.indexOf("\n", key.end);
			const next = eol < 0 ? text.length : eol + 1;
			const opened = j + (isArray ? 2 : 1);
			current = TomlDocument.attach(root, key.value, key.parts, isArray);
			// toml_edit prints a header's key path from the keys as first written, not from this header's spelling.
			current.header = text.slice(i, opened) + formatPath(current.chain) + text.slice(key.end, next) + (eol < 0 ? "\n" : "");
			blocks.push(current);
			i = next;
		}
		for (const block of blocks) block.lines = groupDotted(block.lines);
		return new TomlDocument(root, blocks);
	}

	/** Places a table under its parent following TOML header semantics (last array element wins). */
	private static attach(root: Table, path: readonly string[], parts: ParsedKey["parts"], isArray: boolean): Table {
		const lastIndex = path.length - 1;
		const info = (index: number): KeyInfo => {
			const part = parts[index] ?? { pre: "", repr: "", suf: "" };
			const made: KeyInfo = {
				repr: part.repr,
				dotted: [index === 0 ? "" : part.pre, index === lastIndex ? "" : part.suf],
			};
			if (index === lastIndex) made.leaf = [parts[0]?.pre ?? "", part.suf];
			return made;
		};
		let parent = root;
		const chain: KeyInfo[] = [];
		for (let depth = 0; depth < lastIndex; depth++) {
			const segment = path[depth] ?? "";
			const child = parent.children.get(segment);
			let next: Table | undefined;
			if (Array.isArray(child)) next = child.at(-1);
			else next = child;
			if (next === undefined) {
				next = new Table(path.slice(0, depth + 1), false);
				next.chain = [...chain, info(depth)];
				parent.children.set(segment, next);
				parent.touch(segment);
			}
			if (!parent.keys.has(segment)) parent.keys.set(segment, info(depth));
			chain.push(parent.keys.get(segment) as KeyInfo);
			parent = next;
		}
		const last = path[lastIndex] ?? "";
		const table = new Table(path, isArray);
		const existing = parent.children.get(last);
		if (!parent.keys.has(last)) parent.keys.set(last, info(lastIndex));
		table.chain = [...chain, parent.keys.get(last) as KeyInfo];
		parent.touch(last);
		if (isArray) {
			if (Array.isArray(existing)) existing.push(table);
			else parent.children.set(last, [table]);
		} else {
			if (existing instanceof Table) {
				for (const [k, v] of existing.children) table.children.set(k, v);
				for (const [k, v] of existing.keys) table.keys.set(k, v);
				for (const k of existing.order) table.touch(k);
			}
			parent.children.set(last, table);
		}
		return table;
	}

	toString(): string {
		return this.blocks.map((b) => b.header + b.lines.map((l) => l.raw).join("")).join("");
	}

	/** Plain-object view of the current text for read-only access outside the edited tables. */
	get data(): Record<string, unknown> {
		const text = this.toString();
		if (this.cached?.text !== text) this.cached = { text, data: validate(text) };
		return this.cached.data;
	}

	/**
	 * Removes one element of the array of tables `parent[key]` with everything below it (toml_edit
	 * `ArrayOfTables::retain`). An emptied collection stays as an empty array of tables.
	 */
	removeTable(parent: Table, key: string, element: Table): void {
		const list = parent.aot(key);
		if (list === undefined || !list.includes(element)) return;
		this.dropTables(element);
		parent.children.set(
			key,
			list.filter((table) => table !== element),
		);
	}

	/**
	 * Adds an empty `[parent.key]` table (toml_edit `parent[key] = Item::Table(Table::new())`) placed as
	 * `pushTable` places a new array element; `key` must not hold anything yet.
	 */
	setTable(parent: Table, key: string): Table {
		if (parent.has(key)) throw new Error(`${key} already exists`);
		parent.touch(key);
		const table = new Table([...parent.path, key], false);
		let info = parent.keys.get(key);
		if (info === undefined) {
			info = { repr: formatKey(key), dotted: ["", ""] };
			parent.keys.set(key, info);
		}
		table.chain = [...parent.chain, info];
		const separated = this.blocks.length > 1 || this.root.endOfEntries > 0;
		table.header = `${separated ? "\n" : ""}[${formatPath(table.chain)}]\n`;
		this.insertBlock(parent, key, table);
		parent.children.set(key, table);
		return table;
	}

	/** Declares an empty array of tables without any source text (an empty `[[key]]` collection). */
	ensureCollection(key: string): void {
		if (this.root.has(key)) return;
		this.root.children.set(key, []);
		this.root.touch(key);
	}

	private terminate(table: Table, beforeIndex: number): void {
		const prev = beforeIndex > 0 ? table.lines[beforeIndex - 1] : undefined;
		if (prev !== undefined) {
			if (!prev.raw.endsWith("\n")) prev.raw += "\n";
		} else if (table.header !== "" && !table.header.endsWith("\n")) {
			table.header += "\n";
		}
	}

	/**
	 * Where a value stored under `key` is printed among the table's own entries: right after the last entry
	 * whose slot comes earlier. Comments and blanks belong to the entry that follows them, so they stay after.
	 */
	private slotIndex(table: Table, key: string): number {
		const rank = table.order.indexOf(key);
		if (rank < 0) return table.endOfEntries;
		let at = 0;
		table.lines.forEach((line, index) => {
			const top = line.path?.[0];
			if (top !== undefined && table.order.indexOf(top) < rank) at = index + 1;
		});
		return at;
	}

	/**
	 * Detaches sub-tables (and everything below them) from the text. The comments and blanks in front of a
	 * header are that header's decor and go with it; those after its last entry belong to whatever follows.
	 */
	private dropTables(item: Table | Table[]): void {
		const doomed = new Set<Table>();
		const collect = (found: Table | Table[]): void => {
			for (const table of Array.isArray(found) ? found : [found]) {
				doomed.add(table);
				for (const child of table.children.values()) collect(child);
			}
		};
		collect(item);
		for (let i = 1; i < this.blocks.length; ) {
			const table = this.blocks[i] as Table;
			if (!doomed.has(table)) {
				i++;
				continue;
			}
			const prev = this.blocks[i - 1] as Table;
			prev.lines.splice(prev.endOfEntries);
			this.terminate(prev, prev.lines.length);
			prev.lines.push(...table.lines.slice(table.endOfEntries));
			this.blocks.splice(i, 1);
			this.blockSet.delete(table);
		}
	}

	/**
	 * Replaces the value in place (keeping spacing and comment) or appends a new entry. A key that currently
	 * holds a dotted-key table or a sub-table has that item replaced in the same slot, as toml_edit's
	 * `table[key] = value` does.
	 */
	setValue(table: Table, key: string, value: TomlValue): void {
		const line = table.lines.find((l) => l.path?.length === 1 && l.path[0] === key);
		if (line !== undefined) {
			const body = formatValue(value);
			line.raw = line.raw.slice(0, line.vStart) + body + line.raw.slice(line.vEnd);
			line.vEnd = line.vStart + body.length;
			return;
		}
		table.touch(key);
		let keyRaw: string | undefined;
		let at: number;
		const dotted = table.lines.findIndex((l) => l.path?.[0] === key);
		if (dotted >= 0) {
			table.lines = table.lines.filter((l) => l.path?.[0] !== key);
			at = dotted;
		} else {
			const child = table.children.get(key);
			if (child !== undefined) {
				keyRaw = keyAsEntry(table.keys.get(key), formatKey(key));
				this.dropTables(child);
				table.children.delete(key);
				table.keys.delete(key);
			}
			at = this.slotIndex(table, key);
		}
		this.terminate(table, at);
		table.lines.splice(at, 0, entryLine(key, value, keyRaw));
	}

	/**
	 * Removes whatever is stored under `key` (value, dotted-key table, sub-table or array of tables).
	 * `keepSlot` leaves the key's place in the table order for a replacement that follows.
	 */
	remove(table: Table, key: string, keepSlot = false): void {
		// A comment or blank line in front of an entry is that entry's decor and goes with it.
		const kept: Line[] = [];
		let pending: Line[] = [];
		for (const line of table.lines) {
			pending.push(line);
			if (line.path === undefined) continue;
			if (line.path[0] !== key) kept.push(...pending);
			pending = [];
		}
		table.lines = [...kept, ...pending];
		const child = table.children.get(key);
		if (child !== undefined) {
			this.dropTables(child);
			table.children.delete(key);
			table.keys.delete(key);
		}
		if (!keepSlot) {
			const slot = table.order.indexOf(key);
			if (slot >= 0) table.order.splice(slot, 1);
		}
	}

	/**
	 * Appends a `[[parent.key]]` element where toml_edit prints it: it takes the position of the table
	 * visited just before its slot in the tree walk, so it follows that table (and what the walk saw of its
	 * subtree) and precedes later tables. Comments and blank lines that trailed that table stay in front of
	 * whatever header followed it.
	 */
	pushTable(parent: Table, key: string, entries: readonly (readonly [string, TomlValue])[], headerSuffix = ""): Table {
		const existing = parent.children.get(key);
		if (existing !== undefined && !Array.isArray(existing)) throw new Error(`${key} is not an array of tables`);
		const siblings = existing ?? [];
		parent.touch(key);
		const table = new Table([...parent.path, key], true);
		let info = parent.keys.get(key);
		if (info === undefined) {
			info = { repr: formatKey(key), dotted: ["", ""] };
			parent.keys.set(key, info);
		}
		table.chain = [...parent.chain, info];
		// toml_edit separates a new header from what precedes it with a blank line, except for the first
		// header of a document without top-level entries.
		const separated = this.blocks.length > 1 || this.root.endOfEntries > 0;
		table.header = `${separated ? "\n" : ""}[[${formatPath(table.chain)}]]${headerSuffix}\n`;
		table.lines = entries.map(([k, v]) => entryLine(k, v));
		this.insertBlock(parent, key, table);
		parent.children.set(key, [...siblings, table]);
		return table;
	}

	/**
	 * Places a new table's text where toml_edit prints a table without a position: after the table visited just
	 * before the slot of `parent[key]` in the tree walk.
	 */
	private insertBlock(parent: Table, key: string, table: Table): void {
		let previous: Table = this.root;
		let found = false;
		const walk = (t: Table): void => {
			if (found) return;
			if (this.blockSet.has(t)) previous = t;
			const keys = [...t.order, ...[...t.children.keys()].filter((k) => !t.order.includes(k))];
			for (const k of keys) {
				const child = t.children.get(k);
				if (child !== undefined) for (const element of Array.isArray(child) ? child : [child]) walk(element);
				if (t === parent && k === key) {
					found = true;
					return;
				}
			}
		};
		walk(this.root);
		const anchor = this.blocks.indexOf(previous);
		const before = this.blocks[anchor] ?? this.root;
		const at = before.endOfEntries;
		this.terminate(before, at);
		table.lines.push(...before.lines.splice(at));
		this.blocks.splice(anchor + 1, 0, table);
		this.blockSet.add(table);
	}
}
