import { parseValue, type TomlValue } from "./value";

/** One source statement: a `key = value` entry (possibly multi-line), a comment or a blank line. */
export interface Line {
	raw: string;
	/** Full key path of a `key = value` statement (`["meta", "x"]` for `meta.x = 1`); absent for comments and blanks. */
	path?: string[];
	/** Offsets of the value inside `raw`. */
	vStart: number;
	vEnd: number;
}

/**
 * toml_edit's record of a key as first written in a header (`[ a . b ]`): the token, the blanks kept while it
 * is a non-last path key, and, for the last key, the blanks of the whole path (`leaf`: first key's prefix and
 * last key's suffix). A key keeps this record for every later header that goes through it.
 */
export interface KeyInfo {
	repr: string;
	dotted: [string, string];
	leaf?: [string, string];
}

/** Header path text (between the brackets) for the keys of a table, ancestors first. */
export function formatPath(chain: readonly KeyInfo[]): string {
	const last = chain.at(-1);
	let out = last?.leaf?.[0] ?? "";
	chain.forEach((info, index) => {
		if (index > 0) out += `.${info.dotted[0]}`;
		out += info.repr;
		out += index < chain.length - 1 ? info.dotted[1] : (info.leaf?.[1] ?? "");
	});
	return out;
}

/** Key text of an item that replaces a sub-table: the key keeps its decor, else the default `key `. */
export function keyAsEntry(info: KeyInfo | undefined, fallback: string): string {
	if (info === undefined) return `${fallback} `;
	return info.leaf === undefined ? `${info.repr} ` : `${info.leaf[0]}${info.repr}${info.leaf[1]}`;
}

/**
 * A table instance (root, `[a.b]`, or one `[[a.b]]` element) with its own source text.
 * Everything not touched by an edit stays byte-identical because edits only splice `lines`.
 */
export class Table {
	readonly children = new Map<string, Table | Table[]>();
	header = "";
	lines: Line[] = [];
	/**
	 * Keys of this table in toml_edit's map order: plain values, dotted-key groups and sub-tables share one
	 * sequence. A replaced item keeps its slot, which decides where the replacement is printed.
	 */
	readonly order: string[] = [];
	/** Keys of this table's sub-tables as first written; later headers are printed with these. */
	readonly keys = new Map<string, KeyInfo>();
	/** Keys along this table's own header path (root excluded), used to print new headers below it. */
	chain: KeyInfo[] = [];

	constructor(
		readonly path: readonly string[],
		readonly isArray: boolean,
	) {}

	/** Registers `key` in the map order (a no-op when it already has a slot). */
	touch(key: string): void {
		if (!this.order.includes(key)) this.order.push(key);
	}

	private find(key: string): Line | undefined {
		return this.lines.find((line) => line.path?.length === 1 && line.path[0] === key);
	}

	/** Index just after the last key/value statement (dotted ones included), i.e. where new keys go. */
	get endOfEntries(): number {
		for (let i = this.lines.length - 1; i >= 0; i--) {
			if (this.lines[i]?.path !== undefined) return i + 1;
		}
		return 0;
	}

	value(key: string): TomlValue | undefined {
		const line = this.find(key);
		return line === undefined ? undefined : parseValue(line.raw, line.vStart).value;
	}

	/** Raw text after the value up to (not including) the line break: spaces and comment. */
	suffix(key: string): string | undefined {
		const line = this.find(key);
		return line === undefined ? undefined : line.raw.slice(line.vEnd).replace(/\r?\n$/, "");
	}

	/** True for any item stored under `key`, whatever its type: `get(key).is_some()` in toml_edit. */
	hasValue(key: string): boolean {
		return this.has(key);
	}

	/** True for any key: a value, a dotted-key table, a sub-table or an array of tables. */
	has(key: string): boolean {
		return this.lines.some((line) => line.path?.[0] === key) || this.children.has(key);
	}

	str(key: string): string | undefined {
		const v = this.value(key);
		return typeof v === "string" ? v : undefined;
	}

	bool(key: string): boolean | undefined {
		const v = this.value(key);
		return typeof v === "boolean" ? v : undefined;
	}

	/** Array-of-tables elements; `undefined` when `key` is not one. Empty for a pending empty collection. */
	aot(key: string): Table[] | undefined {
		const child = this.children.get(key);
		return Array.isArray(child) ? child : undefined;
	}

	table(key: string): Table | undefined {
		const child = this.children.get(key);
		return child instanceof Table ? child : undefined;
	}
}
