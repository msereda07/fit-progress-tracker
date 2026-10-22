// URL utilities of `import/moodle.rs` (clean_url, url_key, endpoint_id) and `import/markdown.rs`
// (relative_link, encode, decode) on the WHATWG `URL`, which the Rust `url` crate also implements.
// `URL.hash`/`URL.search` cannot tell an empty fragment/query from a missing one, so presence is
// read from the serialization.

import { hasControl, isAsciiDigits } from "./text";

const SECRET_KEYS = new Set([
	"sesskey",
	"token",
	"wstoken",
	"access_token",
	"client_secret",
	"client_token",
	"password",
	"signature",
	"sig",
]);

// rust-url 2.5 leaves `^` unencoded in paths; WHATWG URL (Node) now percent-encodes it. When the path part of
// the input holds a literal `^`, `parseUrl` swaps it for a private-use code point that occurs nowhere in the
// input (neither decoded nor percent-encoded) and records, per URL, the encoded sentinel. `hrefOf`/`pathOf`
// restore `^` for those URLs only, so a genuine `U+E000`/`%EE%80%80` stays encoded as in rust-url.
const markedUrls = new WeakMap<URL, string>();

const pathPart = (s: string) => {
	const end = s.search(/[?#]/);
	return end < 0 ? s : s.slice(0, end);
};

function freeSentinel(text: string): string | undefined {
	const lower = text.toLowerCase();
	for (let cp = 0xe000; cp <= 0xf8ff; cp++) {
		const ch = String.fromCodePoint(cp);
		if (!text.includes(ch) && !lower.includes(encodeURIComponent(ch).toLowerCase())) return ch;
	}
	return undefined;
}

const markCarets = (s: string, sentinel: string) => pathPart(s).replaceAll("^", sentinel) + s.slice(pathPart(s).length);

export function parseUrl(input: string, base?: string): URL | undefined {
	const hasCaret = pathPart(input).includes("^") || (base !== undefined && pathPart(base).includes("^"));
	const sentinel = hasCaret ? freeSentinel(`${input}${base ?? ""}`) : undefined;
	const i = sentinel === undefined ? input : markCarets(input, sentinel);
	const b = sentinel === undefined || base === undefined ? base : markCarets(base, sentinel);
	let url: URL;
	try {
		url = b === undefined ? new URL(i) : new URL(i, b);
	} catch {
		return undefined;
	}
	if (sentinel !== undefined) markedUrls.set(url, encodeURIComponent(sentinel));
	return url;
}

const unmark = (url: URL, s: string) => {
	const encoded = markedUrls.get(url);
	return encoded === undefined ? s : s.replaceAll(encoded, "^");
};

/** `Url::as_str()`: the serialization with rust-url's path encoding. */
export function hrefOf(url: URL): string {
	const s = url.href;
	const head = pathPart(s);
	return unmark(url, head) + s.slice(head.length);
}

/** `Url::path()`. */
export function pathOf(url: URL): string {
	return unmark(url, url.pathname);
}

/** `Url::fragment()`: `null` when absent, `""` for a bare `#`. */
export function fragmentOf(url: URL): string | null {
	const i = url.href.indexOf("#");
	return i < 0 ? null : url.href.slice(i + 1);
}

/** `Url::query_pairs()` (application/x-www-form-urlencoded, lossy UTF-8). */
export function queryPairs(url: URL): [string, string][] {
	return [...url.searchParams];
}

/** `url.set_query(None)` then `query_pairs_mut().extend_pairs(pairs)` for a non-empty `pairs`. */
export function setPairs(url: URL, pairs: readonly (readonly [string, string])[]): void {
	url.search = "";
	url.search = new URLSearchParams(pairs as [string, string][]).toString();
}

/** `origin().ascii_serialization()`; `null` for opaque origins. */
export function originOf(url: URL): string | null {
	const o = url.origin;
	return o === "null" ? null : o;
}

/** `Url::origin() ==`: opaque origins never compare equal. */
export function sameOrigin(a: URL, b: URL): boolean {
	const x = originOf(a);
	return x !== null && x === originOf(b);
}

/** `import::moodle::clean_url`: an http(s) URL without credentials or secret query keys. */
export function cleanUrl(base: string, href: string): string | undefined {
	if (hasControl(href)) return undefined;
	const b = parseUrl(base);
	if (b === undefined) return undefined;
	// rust-url parses a scheme-relative href's host right after a literal `//`; a further `/` or `\` is an
	// empty host (EmptyHost), where WHATWG URL skips it (`///a` -> `https://a/`). Other slash/backslash
	// mixes (`/\/a`, `\//a`, `\\\a`) are no scheme-relative form in rust-url and resolve like WHATWG.
	if ((b.protocol === "http:" || b.protocol === "https:") && /^\/\/[\\/]/.test(href.replace(/^[\u0000-\u0020]+/, ""))) return undefined;
	const url = parseUrl(href, hrefOf(b));
	if (url === undefined) return undefined;
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	if (url.username !== "" || url.password !== "") return undefined;
	for (const [key] of queryPairs(url)) {
		if (SECRET_KEYS.has(key.replace(/[A-Z]/g, (c) => c.toLowerCase()))) return undefined;
	}
	return hrefOf(url);
}

/** `import::moodle::url_key`: the canonical identity of a source URL. */
export function urlKey(input: string): string {
	const url = parseUrl(input);
	if (url === undefined) return input;
	url.hash = "";
	const path = pathOf(url);
	if (path === "/course/view.php" || path === "/course/section.php" || (path.startsWith("/mod/") && path.endsWith("/view.php"))) {
		const id = queryPairs(url).find(([k, v]) => k === "id" && isAsciiDigits(v))?.[1];
		if (id !== undefined) {
			url.search = "";
			url.search = new URLSearchParams([["id", id]]).toString();
			return hrefOf(url);
		}
	}
	const pairs = queryPairs(url).filter(([k]) => !(path.includes("pluginfile.php") && (k === "forcedownload" || k === "time")));
	url.search = "";
	if (pairs.length > 0) url.search = new URLSearchParams(pairs).toString();
	return hrefOf(url);
}

/** `import::moodle::endpoint_id`: the single numeric `id` of an exact, clean endpoint URL. */
export function endpointId(input: string, path: string): string | undefined {
	const url = parseUrl(input);
	if (url === undefined) return undefined;
	if (cleanUrl(input, input) !== input || pathOf(url) !== path || fragmentOf(url) !== null) return undefined;
	const ids = queryPairs(url)
		.filter(([k]) => k === "id")
		.map(([, v]) => v);
	const id = ids[0];
	return ids.length === 1 && id !== undefined && isAsciiDigits(id) ? id : undefined;
}

const UNRESERVED = /[A-Za-z0-9\-_.~]/;

/** `markdown::encode`: percent-encodes every UTF-8 byte outside `[A-Za-z0-9-_.~]`. */
export function encodeSegment(s: string): string {
	let out = "";
	for (const b of new TextEncoder().encode(s)) {
		const ch = String.fromCharCode(b);
		out += b < 0x80 && UNRESERVED.test(ch) ? ch : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
	}
	return out;
}

/** `markdown::decode`: `%XX` to bytes, strict UTF-8; `undefined` on a bad escape or bytes. */
export function decodeSegment(s: string): string | undefined {
	const bytes: number[] = [];
	const src = new TextEncoder().encode(s);
	for (let i = 0; i < src.length; i++) {
		const b = src[i] ?? 0;
		if (b !== 0x25) {
			bytes.push(b);
			continue;
		}
		const hex = (n: number | undefined) => {
			if (n === undefined) return undefined;
			const v = parseInt(String.fromCharCode(n), 16);
			return Number.isNaN(v) ? undefined : v;
		};
		const a = hex(src[i + 1]);
		if (a === undefined) return undefined;
		const c = hex(src[i + 2]);
		if (c === undefined) return undefined;
		bytes.push(a * 16 + c);
		i += 2;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(new Uint8Array(bytes));
	} catch {
		return undefined;
	}
}

/** Unix `Path::components` reduced to normal component names; `undefined` when a root, `.` prefix or `..` occurs. */
function normalComponents(p: string): string[] | undefined {
	if (p.startsWith("/")) return undefined;
	const parts = p.split("/");
	if (parts[0] === ".") return undefined;
	const out: string[] = [];
	for (const part of parts) {
		if (part === "..") return undefined;
		if (part === "" || part === ".") continue;
		out.push(part);
	}
	return out;
}

/** `markdown::relative_link`: a percent-encoded link from one subject-relative note to another path. */
export function relativeLink(notePath: string, targetPath: string, fragment: string | null): string {
	for (const p of [notePath, targetPath]) {
		if (p === "" || normalComponents(p) === undefined) throw new Error("unsafe note/link path");
	}
	const note = notePath.split("/");
	const target = targetPath.split("/");
	const parent = note.slice(0, -1);
	let common = 0;
	while (common < parent.length && common < target.length && parent[common] === target[common]) common++;
	const parts: string[] = Array.from({ length: parent.length - common }, () => "..");
	for (const s of target.slice(common)) parts.push(encodeSegment(s));
	let out = parts.join("/");
	if (fragment !== null) out += `#${encodeSegment(fragment)}`;
	return out;
}

/** `Path::file_name` for a `/`-separated path. */
export function pathFileName(p: string): string | undefined {
	const parts = p.split("/").filter((x, i) => x !== "" && !(x === "." && i > 0));
	const last = parts[parts.length - 1];
	if (last === undefined || last === ".." || last === ".") return undefined;
	return last;
}
