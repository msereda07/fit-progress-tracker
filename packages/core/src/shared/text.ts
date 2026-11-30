// Rust `str`/`char` semantics the import layer depends on. JS `\s`, `trim()` and `.length` differ:
// Rust whitespace is Unicode White_Space (includes U+0085, excludes U+FEFF), lengths are UTF-8 bytes.

const WS = "\t\n\u000b\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
const WS_SET = new Set(WS);

/** `char::is_whitespace`. */
export function isWhitespace(ch: string): boolean {
	return WS_SET.has(ch);
}

/** `char::is_control` (general category Cc). */
export function hasControl(s: string): boolean {
	return /\p{Cc}/u.test(s);
}

export function trimStart(s: string): string {
	let i = 0;
	while (i < s.length && WS_SET.has(s.charAt(i))) i++;
	return s.slice(i);
}

export function trimEnd(s: string): string {
	let i = s.length;
	while (i > 0 && WS_SET.has(s.charAt(i - 1))) i--;
	return s.slice(0, i);
}

export function trim(s: string): string {
	return trimEnd(trimStart(s));
}

export function startsWithWhitespace(s: string): boolean {
	return s.length > 0 && WS_SET.has(s.charAt(0));
}

export function endsWithWhitespace(s: string): boolean {
	return s.length > 0 && WS_SET.has(s.charAt(s.length - 1));
}

/** `str::split_whitespace`. */
export function splitWhitespace(s: string): string[] {
	const out: string[] = [];
	let cur = "";
	for (const ch of s) {
		if (WS_SET.has(ch)) {
			if (cur !== "") out.push(cur);
			cur = "";
		} else cur += ch;
	}
	if (cur !== "") out.push(cur);
	return out;
}

/** `str::split_ascii_whitespace` (space, tab, LF, FF, CR). */
export function splitAsciiWhitespace(s: string): string[] {
	return s.split(/[ \t\n\f\r]+/).filter((p) => p !== "");
}

/** `str::lines` (Rust 1.96): splits on `\n` and drops one `\r` before it; a final line without `\n` keeps its `\r`. */
export function lines(s: string): string[] {
	const parts = s.split("\n");
	const tail = parts.pop() ?? "";
	const out = parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
	if (tail !== "") out.push(tail);
	return out;
}

export function trimStartMatches(s: string, chars: string): string {
	let i = 0;
	while (i < s.length && chars.includes(s.charAt(i))) i++;
	return s.slice(i);
}

export function trimEndMatches(s: string, chars: string): string {
	let i = s.length;
	while (i > 0 && chars.includes(s.charAt(i - 1))) i--;
	return s.slice(0, i);
}

export function trimMatches(s: string, chars: string): string {
	return trimEndMatches(trimStartMatches(s, chars), chars);
}

const encoder = new TextEncoder();

/** UTF-8 byte length (`str::len`). */
export function byteLen(s: string): number {
	let n = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x80) n += 1;
		else if (c < 0x800) n += 2;
		else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
			n += 4;
			i++;
		} else n += 3;
	}
	return n;
}

export function utf8(s: string): Uint8Array {
	return encoder.encode(s);
}

/** Strict UTF-8 decode (`str::from_utf8`), `undefined` when invalid. */
export function fromUtf8(bytes: Uint8Array): string | undefined {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return undefined;
	}
}

/** Number of Unicode scalar values (`chars().count()`). */
export function charCount(s: string): number {
	let n = 0;
	for (const _ of s) n++;
	return n;
}

/** Compares strings by UTF-8 byte order (Rust `str`/`BTreeMap` order). */
export function byteCompare(a: string, b: string): number {
	if (a === b) return 0;
	const x = encoder.encode(a);
	const y = encoder.encode(b);
	const n = Math.min(x.length, y.length);
	for (let i = 0; i < n; i++) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d !== 0) return d;
	}
	return x.length - y.length;
}

export function sortedKeys<V>(map: ReadonlyMap<string, V>): string[] {
	return [...map.keys()].sort(byteCompare);
}

/** `s.parse::<u32>()`: optional `+`, ASCII digits, no overflow. */
export function parseU32(s: string): number | undefined {
	if (!/^\+?[0-9]+$/.test(s)) return undefined;
	const n = BigInt(s);
	return n <= 0xffffffffn ? Number(n) : undefined;
}

/** `s.parse::<usize>()` on a 64-bit target, as bigint. */
export function parseUsize(s: string): bigint | undefined {
	if (!/^\+?[0-9]+$/.test(s)) return undefined;
	const n = BigInt(s);
	return n <= 0xffffffffffffffffn ? n : undefined;
}

/** `s.parse::<i32>()`. */
export function parseI32(s: string): number | undefined {
	if (!/^[+-]?[0-9]+$/.test(s)) return undefined;
	const n = BigInt(s);
	return n >= -0x80000000n && n <= 0x7fffffffn ? Number(n) : undefined;
}

export function isAsciiDigits(s: string): boolean {
	return /^[0-9]+$/.test(s);
}

/** `str::rsplit_once(c)`. */
export function rsplitOnce(s: string, sep: string): [string, string] | undefined {
	const i = s.lastIndexOf(sep);
	return i < 0 ? undefined : [s.slice(0, i), s.slice(i + sep.length)];
}

/** `str::split_once(c)`. */
export function splitOnce(s: string, sep: string): [string, string] | undefined {
	const i = s.indexOf(sep);
	return i < 0 ? undefined : [s.slice(0, i), s.slice(i + sep.length)];
}

/** Last `:`-separated segment (`rsplit(':').next().unwrap()`). */
export function lastSegment(id: string): string {
	return id.slice(id.lastIndexOf(":") + 1);
}
