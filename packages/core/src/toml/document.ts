// Format-preserving TOML document (the `toml_edit` equivalent): the source is kept as
// header/statement text per table, and edits only splice the statements they touch.

import { parse, TomlError } from "smol-toml";
import { type Line, Table } from "./table";
import { formatKey, formatValue, parseKey, parseValue, type TomlValue } from "./value";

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

export { Table } from "./table";
export type { TomlValue } from "./value";

function entryLine(key: string, value: TomlValue): Line {
	const head = `${formatKey(key)} = `;
	const body = formatValue(value);
	return { raw: `${head}${body}\n`, key, vStart: head.length, vEnd: head.length + body.length };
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
			key: key.value.length === 1 ? key.value[0] : undefined,
			vStart: vs - start,
			vEnd: value.end - start,
		},
		next,
	};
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
	private readonly blocks: Table[];
	private cached: { text: string; data: Record<string, unknown> } | undefined;

	private constructor(readonly root: Table, blocks: Table[]) {
		this.blocks = blocks;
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
				i = next;
				continue;
			}
			const isArray = text.charAt(j + 1) === "[";
			const key = parseKey(text, j + (isArray ? 2 : 1));
			const eol = text.indexOf("\n", key.end);
			const next = eol < 0 ? text.length : eol + 1;
			current = TomlDocument.attach(root, key.value, isArray);
			current.header = text.slice(i, next) + (eol < 0 ? "\n" : "");
			blocks.push(current);
			i = next;
		}
		return new TomlDocument(root, blocks);
	}

	/** Places a table under its parent following TOML header semantics (last array element wins). */
	private static attach(root: Table, path: readonly string[], isArray: boolean): Table {
		let parent = root;
		for (let depth = 0; depth < path.length - 1; depth++) {
			const segment = path[depth] ?? "";
			const child = parent.children.get(segment);
			let next: Table | undefined;
			if (Array.isArray(child)) next = child.at(-1);
			else next = child;
			if (next === undefined) {
				next = new Table(path.slice(0, depth + 1), false);
				parent.children.set(segment, next);
			}
			parent = next;
		}
		const last = path.at(-1) ?? "";
		const table = new Table(path, isArray);
		if (isArray) {
			const existing = parent.children.get(last);
			if (Array.isArray(existing)) existing.push(table);
			else parent.children.set(last, [table]);
		} else {
			const existing = parent.children.get(last);
			if (existing instanceof Table) for (const [k, v] of existing.children) table.children.set(k, v);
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

	/** Declares an empty array of tables without any source text (an empty `[[key]]` collection). */
	ensureCollection(key: string): void {
		if (!this.root.has(key)) this.root.children.set(key, []);
	}

	private terminate(table: Table, beforeIndex: number): void {
		const prev = beforeIndex > 0 ? table.lines[beforeIndex - 1] : undefined;
		if (prev !== undefined) {
			if (!prev.raw.endsWith("\n")) prev.raw += "\n";
		} else if (table.header !== "" && !table.header.endsWith("\n")) {
			table.header += "\n";
		}
	}

	/** Replaces the value in place (keeping spacing and comment) or appends a new entry. */
	setValue(table: Table, key: string, value: TomlValue): void {
		const line = table.lines.find((l) => l.key === key);
		if (line === undefined) {
			const at = table.endOfEntries;
			this.terminate(table, at);
			table.lines.splice(at, 0, entryLine(key, value));
			return;
		}
		const body = formatValue(value);
		line.raw = line.raw.slice(0, line.vStart) + body + line.raw.slice(line.vEnd);
		line.vEnd = line.vStart + body.length;
	}

	remove(table: Table, key: string): void {
		table.lines = table.lines.filter((l) => l.key !== key);
	}

	private lastIndex(table: Table): number {
		let max = this.blocks.indexOf(table);
		for (const child of table.children.values()) {
			for (const t of Array.isArray(child) ? child : [child]) max = Math.max(max, this.lastIndex(t));
		}
		return max;
	}

	/**
	 * Appends a `[[parent.key]]` element after the previous element's subtree (or after the
	 * parent's subtree when it is the first). Comments and blank lines that trailed the previous
	 * table stay in front of whatever header followed it.
	 */
	pushTable(parent: Table, key: string, entries: readonly (readonly [string, TomlValue])[], headerSuffix = ""): Table {
		const existing = parent.children.get(key);
		if (existing !== undefined && !Array.isArray(existing)) throw new Error(`${key} is not an array of tables`);
		const siblings = existing ?? [];
		const path = [...parent.path, key];
		const table = new Table(path, true);
		// toml_edit separates a new header from what precedes it with a blank line, except for the first
		// header of a document without top-level entries.
		const separated = this.blocks.length > 1 || this.root.endOfEntries > 0;
		table.header = `${separated ? "\n" : ""}[[${path.map(formatKey).join(".")}]]${headerSuffix}\n`;
		table.lines = entries.map(([k, v]) => entryLine(k, v));
		const last = siblings.at(-1);
		const anchor = last !== undefined ? this.lastIndex(last) : parent === this.root ? this.blocks.length - 1 : this.lastIndex(parent);
		const before = this.blocks[anchor] ?? this.root;
		const at = before.endOfEntries;
		this.terminate(before, at);
		table.lines.push(...before.lines.splice(at));
		this.blocks.splice(anchor + 1, 0, table);
		parent.children.set(key, [...siblings, table]);
		return table;
	}
}
