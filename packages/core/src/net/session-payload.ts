import type { Readable } from "node:stream";
import type { CookieJar } from "tough-cookie";
import { cookieJar, fitCookieJar, otherSiteCookieJar } from "./cookies";
import { LiveError } from "./errors";
import { isObject } from "./util";
import { strictUtf8 } from "./util";

/** Upper bound for the payload line, newline included. */
export const MAX_PAYLOAD_BYTES = 256 * 1024;
const ORIGIN = "https://moodle.vut.cz";

/**
 * Validated `--session-stdin` envelope. Cookie values live only inside; they are never formatted
 * (no `toJSON`, no useful `toString`) and no error message quotes them.
 */
export class SessionPayload {
	readonly #cookies: unknown;

	constructor(cookies: unknown) {
		this.#cookies = cookies;
	}

	/** Builds the jar through the browser path's validator; `urls` are the request roots for path matching. */
	jar(urls: readonly URL[]): CookieJar {
		try {
			return cookieJar(this.#cookies, urls, Date.now() / 1000);
		} catch (error) {
			if (error instanceof LiveError && error.code === "missing-moodle-cookies") throw new Error(error.message);
			throw new Error(`--session-stdin: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** FIT website cookies of the same payload; empty when the plugin sent none. */
	fitJar(): CookieJar {
		try {
			return fitCookieJar(this.#cookies, Date.now() / 1000);
		} catch (error) {
			throw new Error(`--session-stdin: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Cookies of third-party sites signed in to through the plugin's sign-in tab; empty when there are none. */
	siteJar(): CookieJar {
		try {
			return otherSiteCookieJar(this.#cookies, Date.now() / 1000);
		} catch (error) {
			throw new Error(`--session-stdin: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	toJSON(): string {
		return "[SessionPayload]";
	}
}

/** The JSON object of one payload line (newline included), with `v` 1 and no keys but `keys`. */
export function payloadObject(line: Uint8Array, keys: readonly string[]): Record<string, unknown> {
	if (line.length === 0) throw new Error("--session-stdin: missing payload line");
	if (line.length > MAX_PAYLOAD_BYTES) throw new Error("--session-stdin: payload exceeds 256 KiB");
	let value: unknown;
	const text = strictUtf8(line);
	try {
		if (text === null) throw new Error("not utf-8");
		value = JSON.parse(text);
	} catch {
		throw new Error("--session-stdin: payload is not JSON");
	}
	if (!isObject(value)) throw new Error("--session-stdin: payload must be an object");
	if (Object.keys(value).some((k) => k !== "v" && !keys.includes(k))) {
		throw new Error("--session-stdin: unknown payload key");
	}
	if (value.v !== 1) throw new Error("--session-stdin: v must be 1");
	return value;
}

/** Validates one payload line (newline included): `v` 1, origin `https://moodle.vut.cz`, only the keys v/origin/cookies. */
export function parsePayloadLine(line: Uint8Array): SessionPayload {
	const value = payloadObject(line, ["origin", "cookies"]);
	if (value.origin !== ORIGIN) throw new Error(`--session-stdin: origin must be ${ORIGIN}`);
	if (!Array.isArray(value.cookies)) throw new Error("--session-stdin: cookies must be an array");
	return new SessionPayload(value.cookies);
}

/**
 * Reads exactly one line (or up to EOF, at most 256 KiB + 1 byte) from `input` and pushes everything after it
 * back, so later lines (the `--events` cancel protocol) stay readable.
 */
export function readPayload(input: Readable): Promise<SessionPayload> {
	return readPayloadLine(input, parsePayloadLine);
}

export function readPayloadLine<T>(input: Readable, parse: (line: Uint8Array) => T): Promise<T> {
	return new Promise((resolve, reject) => {
		let buffered: Buffer = Buffer.alloc(0);
		const detach = () => {
			input.removeListener("data", onData);
			input.removeListener("end", onEnd);
			input.removeListener("error", onError);
			input.pause();
		};
		const finish = (consumed: number) => {
			const rest = buffered.subarray(consumed);
			detach();
			if (rest.length > 0) input.unshift(rest);
			try {
				resolve(parse(buffered.subarray(0, consumed)));
			} catch (error) {
				reject(error);
			}
		};
		function onData(chunk: Buffer | string) {
			buffered = Buffer.concat([buffered, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
			const newline = buffered.indexOf(0x0a);
			if (newline >= 0 || buffered.length > MAX_PAYLOAD_BYTES) {
				finish(Math.min(newline >= 0 ? newline + 1 : buffered.length, MAX_PAYLOAD_BYTES + 1));
			}
		}
		function onEnd() {
			finish(buffered.length);
		}
		function onError() {
			detach();
			reject(new Error("--session-stdin: payload read failed"));
		}
		input.on("data", onData);
		input.on("end", onEnd);
		input.on("error", onError);
	});
}
