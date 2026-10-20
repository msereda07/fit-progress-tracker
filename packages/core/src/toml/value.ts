// Minimal TOML value reader/writer for the format-preserving document layer.
// Input is assumed to be valid TOML: `TomlDocument.parse` validates it with smol-toml first.

export class TomlDateTime {
	constructor(readonly text: string) {}
}

export type TomlValue =
	| string
	| bigint
	| number
	| boolean
	| TomlDateTime
	| readonly TomlValue[]
	| { readonly [key: string]: TomlValue };

export interface Parsed<T> {
	value: T;
	end: number;
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const ESCAPES: Readonly<Record<string, string>> = {
	b: "\b",
	t: "\t",
	n: "\n",
	f: "\f",
	r: "\r",
	'"': '"',
	"\\": "\\",
};

function unescapeBasic(body: string, multiline: boolean): string {
	let out = "";
	for (let i = 0; i < body.length; i++) {
		const ch = body.charAt(i);
		if (ch !== "\\") {
			out += ch;
			continue;
		}
		const next = body.charAt(i + 1);
		const mapped = ESCAPES[next];
		if (mapped !== undefined) {
			out += mapped;
			i += 1;
		} else if (next === "u" || next === "U") {
			const width = next === "u" ? 4 : 8;
			out += String.fromCodePoint(Number.parseInt(body.slice(i + 2, i + 2 + width), 16));
			i += 1 + width;
		} else if (multiline) {
			// Line-ending backslash: trim the newline and all following whitespace.
			let j = i + 1;
			while (j < body.length && /\s/.test(body.charAt(j))) j++;
			i = j - 1;
		}
	}
	return out;
}

function parseString(text: string, start: number): Parsed<string> {
	const quote = text.charAt(start);
	const literal = quote === "'";
	if (text.startsWith(quote.repeat(3), start)) {
		let i = start + 3;
		for (;;) {
			if (!literal && text.charAt(i) === "\\") {
				i += 2;
				continue;
			}
			if (text.startsWith(quote.repeat(3), i)) {
				let close = i;
				while (text.charAt(close + 3) === quote) close++;
				let body = text.slice(start + 3, close);
				if (body.startsWith("\r\n")) body = body.slice(2);
				else if (body.startsWith("\n")) body = body.slice(1);
				return { value: literal ? body : unescapeBasic(body, true), end: close + 3 };
			}
			i++;
		}
	}
	let i = start + 1;
	while (text.charAt(i) !== quote) i += !literal && text.charAt(i) === "\\" ? 2 : 1;
	const body = text.slice(start + 1, i);
	return { value: literal ? body : unescapeBasic(body, false), end: i + 1 };
}

export interface ParsedKey extends Parsed<string[]> {
	/** Each segment as written: the blanks before it, its own token (quotes included) and the blanks after it. */
	parts: { pre: string; repr: string; suf: string }[];
}

/** Dotted key starting at `start` (bare or quoted segments); `end` is past trailing blanks. */
export function parseKey(text: string, start: number): ParsedKey {
	const segments: string[] = [];
	const parts: ParsedKey["parts"] = [];
	let i = start;
	for (;;) {
		const from = i;
		while (text.charAt(i) === " " || text.charAt(i) === "\t") i++;
		const reprStart = i;
		const ch = text.charAt(i);
		if (ch === '"' || ch === "'") {
			const parsed = parseString(text, i);
			segments.push(parsed.value);
			i = parsed.end;
		} else {
			while (/[A-Za-z0-9_-]/.test(text.charAt(i))) i++;
			segments.push(text.slice(reprStart, i));
		}
		const reprEnd = i;
		while (text.charAt(i) === " " || text.charAt(i) === "\t") i++;
		parts.push({ pre: text.slice(from, reprStart), repr: text.slice(reprStart, reprEnd), suf: text.slice(reprEnd, i) });
		if (text.charAt(i) !== ".") return { value: segments, end: i, parts };
		i++;
	}
}

function skipSpaceAndComments(text: string, start: number): number {
	let i = start;
	for (;;) {
		const ch = text.charAt(i);
		if (ch === "#") {
			while (i < text.length && text.charAt(i) !== "\n") i++;
		} else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i++;
		} else {
			return i;
		}
	}
}

function parseBare(text: string, start: number): Parsed<TomlValue> {
	let end = start;
	while (end < text.length && !/[\s,\]}#]/.test(text.charAt(end))) end++;
	// A datetime may separate date and time with one space.
	if (/^\d{4}-\d\d-\d\d$/.test(text.slice(start, end)) && /^ \d\d:/.test(text.slice(end, end + 4))) {
		end += 1;
		while (end < text.length && !/[\s,\]}#]/.test(text.charAt(end))) end++;
	}
	const token = text.slice(start, end);
	const clean = token.replace(/_/g, "");
	let value: TomlValue;
	if (token === "true" || token === "false") value = token === "true";
	else if (/^[+-]?\d+$/.test(clean)) value = BigInt(clean.startsWith("+") ? clean.slice(1) : clean);
	else if (/^0[xob][0-9a-fA-F]+$/.test(clean)) value = BigInt(clean);
	else if (/^\d{4}-\d\d-\d\d|^\d\d:\d\d/.test(token)) value = new TomlDateTime(token);
	else value = Number(clean.replace(/^([+-]?)inf$/, "$1Infinity"));
	return { value, end };
}

export function parseValue(text: string, start: number): Parsed<TomlValue> {
	const ch = text.charAt(start);
	if (ch === '"' || ch === "'") return parseString(text, start);
	if (ch === "[") {
		const items: TomlValue[] = [];
		let i = skipSpaceAndComments(text, start + 1);
		while (text.charAt(i) !== "]") {
			const parsed = parseValue(text, i);
			items.push(parsed.value);
			i = skipSpaceAndComments(text, parsed.end);
			if (text.charAt(i) === ",") i = skipSpaceAndComments(text, i + 1);
		}
		return { value: items, end: i + 1 };
	}
	if (ch === "{") {
		const table: Record<string, TomlValue> = {};
		let i = skipSpaceAndComments(text, start + 1);
		while (text.charAt(i) !== "}") {
			const key = parseKey(text, i);
			const parsed = parseValue(text, skipSpaceAndComments(text, key.end + 1));
			let target = table;
			for (const segment of key.value.slice(0, -1)) {
				const child = target[segment];
				target = typeof child === "object" && !Array.isArray(child) ? (child as Record<string, TomlValue>) : (target[segment] = {});
			}
			target[key.value.at(-1) ?? ""] = parsed.value;
			i = skipSpaceAndComments(text, parsed.end);
			if (text.charAt(i) === ",") i = skipSpaceAndComments(text, i + 1);
		}
		return { value: table, end: i + 1 };
	}
	return parseBare(text, start);
}

export function formatKey(key: string): string {
	return BARE_KEY.test(key) ? key : formatString(key);
}

/** Basic string, or a literal one when that avoids escapes (toml_edit's choice). */
export function formatString(value: string): string {
	// eslint-disable-next-line no-control-regex
	const plain = !/[\u0000-\u0008\u000a-\u001f\u007f']/.test(value);
	if (plain && /["\\]/.test(value)) return `'${value}'`;
	let out = '"';
	for (const ch of value) {
		const code = ch.codePointAt(0) ?? 0;
		if (ch === '"') out += '\\"';
		else if (ch === "\\") out += "\\\\";
		else if (ch === "\n") out += "\\n";
		else if (ch === "\t") out += "\\t";
		else if (ch === "\r") out += "\\r";
		else if (ch === "\b") out += "\\b";
		else if (ch === "\f") out += "\\f";
		else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
		else out += ch;
	}
	return `${out}"`;
}

export function formatValue(value: TomlValue): string {
	if (typeof value === "string") return formatString(value);
	if (typeof value === "bigint" || typeof value === "number" || typeof value === "boolean") return String(value);
	if (value instanceof TomlDateTime) return value.text;
	if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
	throw new Error("cannot format inline table");
}
