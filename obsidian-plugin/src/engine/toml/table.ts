import { parseValue, type TomlValue } from "./value";

/** One source statement: a `key = value` entry (possibly multi-line), a comment or a blank line. */
export interface Line {
	raw: string;
	/** Single-segment key of a `key = value` statement; dotted keys are kept as opaque text. */
	key?: string;
	/** Offsets of the value inside `raw`. */
	vStart: number;
	vEnd: number;
}

/**
 * A table instance (root, `[a.b]`, or one `[[a.b]]` element) with its own source text.
 * Everything not touched by an edit stays byte-identical because edits only splice `lines`.
 */
export class Table {
	readonly children = new Map<string, Table | Table[]>();
	header = "";
	lines: Line[] = [];

	constructor(
		readonly path: readonly string[],
		readonly isArray: boolean,
	) {}

	private find(key: string): Line | undefined {
		return this.lines.find((line) => line.key === key);
	}

	/** Index just after the last key/value statement, i.e. where new keys go. */
	get endOfEntries(): number {
		for (let i = this.lines.length - 1; i >= 0; i--) {
			if (this.lines[i]?.key !== undefined) return i + 1;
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

	hasValue(key: string): boolean {
		return this.find(key) !== undefined;
	}

	/** True for any key: a value, a sub-table or an array of tables. */
	has(key: string): boolean {
		return this.hasValue(key) || this.children.has(key);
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
