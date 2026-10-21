import { CONTROL, strictUtf8 } from "./util";

const SENSITIVE_QUERY_KEYS = new Set([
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

/**
 * Port of `moodle::clean_url` (the transport's copy; the import pipeline ports its own in Phase 3).
 * Null for control characters, non-http(s), credentials or secret-looking query keys.
 */
export function cleanUrl(base: string, href: string): string | null {
	if (CONTROL.test(href)) return null;
	let url: URL;
	try {
		url = new URL(href, base);
	} catch {
		return null;
	}
	if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "") return null;
	for (const key of url.searchParams.keys()) {
		if (SENSITIVE_QUERY_KEYS.has(key.replace(/[A-Z]/g, (c) => c.toLowerCase()))) return null;
	}
	return url.href;
}

/** True when the URL text carries a fragment (`#` alone counts, like `Url::fragment().is_some()`). */
export function hasFragment(url: URL): boolean {
	return url.href.includes("#");
}

/** Port of `moodle::endpoint_id`: the single numeric `id` query value of an exact endpoint path. */
export function endpointId(input: string, path: string): string | null {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return null;
	}
	if (cleanUrl(input, input) !== input || url.pathname !== path || hasFragment(url)) return null;
	const ids = url.searchParams.getAll("id");
	const id = ids[0];
	if (ids.length !== 1 || id === undefined || !/^[0-9]+$/.test(id)) return null;
	return id;
}

function hex(byte: number | undefined): number | undefined {
	if (byte === undefined) return undefined;
	if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
	if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
	if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
	return undefined;
}

/** Port of `markdown::decode`: strict percent-decoding that must yield UTF-8. */
export function percentDecode(s: string): string | null {
	const bytes = Buffer.from(s, "utf8");
	const out: number[] = [];
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i] as number;
		if (b === 0x25) {
			const hi = hex(bytes[i + 1]);
			const lo = hex(bytes[i + 2]);
			if (hi === undefined || lo === undefined) return null;
			out.push(hi * 16 + lo);
			i += 2;
		} else {
			out.push(b);
		}
	}
	return strictUtf8(Uint8Array.from(out));
}

/** Port of `markdown::file_name`: the decoded last path segment, when it is a safe file name. */
export function fileName(url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const segments = parsed.pathname.split("/");
	const name = percentDecode(segments[segments.length - 1] as string);
	if (name === null) return null;
	if (name === "" || name === "." || name === ".." || /[/\\]/.test(name) || CONTROL.test(name)) return null;
	return name;
}
