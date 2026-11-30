export function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `serde_json::Value::get(key)`: only objects have members. */
export function jget(v: unknown, key: string): unknown {
	return isObject(v) && Object.hasOwn(v, key) ? v[key] : undefined;
}

/** `Value::get(key).is_some()`: a JSON `null` member counts as present. */
export function jhas(v: unknown, key: string): boolean {
	return isObject(v) && Object.hasOwn(v, key);
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function now(): number {
	return performance.now();
}

/** Rust `str::to_ascii_lowercase`: JS `toLowerCase` would also fold non-ASCII letters. */
export function asciiLower(s: string): string {
	return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Unicode `White_Space`, which Rust's `trim*` use (JS `\s` differs: it has U+FEFF and lacks U+0085). */
const WS = "\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const TRIM_START = new RegExp(`^[${WS}]+`);
const TRIM_END = new RegExp(`[${WS}]+$`);

export function rustTrimStart(s: string): string {
	return s.replace(TRIM_START, "");
}

export function rustTrim(s: string): string {
	return s.replace(TRIM_START, "").replace(TRIM_END, "");
}

/** `char::is_control`: general category Cc. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LOSSY = new TextDecoder("utf-8", { ignoreBOM: true });

/** `String::from_utf8`: null when the bytes are not UTF-8; a BOM is kept. */
export function strictUtf8(bytes: Uint8Array): string | null {
	try {
		return STRICT.decode(bytes);
	} catch {
		return null;
	}
}

/** `String::from_utf8_lossy`. */
export function lossyUtf8(bytes: Uint8Array): string {
	return LOSSY.decode(bytes);
}
