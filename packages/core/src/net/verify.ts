import { LiveError } from "./errors";
import { loginHtml, rejectedHtml } from "./html";
import { fileName } from "./urls";
import { asciiLower, isObject, lossyUtf8, rustTrimStart, strictUtf8 } from "./util";

const HTML_PREFIXES = ["<!doctype html", "<html", "<head", "<body", "<form", "<script"];

function startsWith(prefix: Uint8Array, bytes: readonly number[], at = 0): boolean {
	return prefix.length >= at + bytes.length && bytes.every((b, i) => prefix[at + i] === b);
}

const ascii = (s: string): number[] => [...Buffer.from(s, "latin1")];

function jsonError(prefix: Uint8Array): boolean {
	const text = strictUtf8(prefix);
	if (text === null) return false;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return false;
	}
	return isObject(value) && ["exception", "errorcode", "error"].some((k) => Object.hasOwn(value, k));
}

/**
 * Port of `verify_file`: sniffs the first 4 KiB of a download. Throws `file: login-page`, `unexpected-html`,
 * `error-response`, `invalid-pdf`, `invalid-zip` or `unknown-file-content`.
 */
export function verifyFile(url: URL, mime: string, attachment: boolean, prefix: Uint8Array): void {
	const text = lossyUtf8(prefix);
	const lower = asciiLower(rustTrimStart(text.replace(/^\uFEFF+/, "")));
	const filename = asciiLower(fileName(url.href) ?? "");
	const plaintext =
		mime === "text/plain" ||
		mime === "text/csv" ||
		filename.endsWith(".txt") ||
		filename.endsWith(".c") ||
		filename.endsWith(".h") ||
		filename === "makefile";
	let xmlBody = lower;
	if (lower.startsWith("<?xml")) {
		const end = lower.indexOf("?>", 5);
		if (end >= 0) xmlBody = rustTrimStart(lower.slice(end + 2));
	}
	const svg = (filename.endsWith(".svg") || mime === "image/svg+xml") && xmlBody.startsWith("<svg");
	if (
		mime === "text/html" ||
		mime === "application/xhtml+xml" ||
		HTML_PREFIXES.some((p) => xmlBody.startsWith(p)) ||
		(!plaintext && !svg && rejectedHtml(text))
	) {
		throw new LiveError("file", loginHtml(text) ? "login-page" : "unexpected-html");
	}
	if (jsonError(prefix)) throw new LiveError("file", "error-response");
	if (filename.endsWith(".pdf") || mime === "application/pdf") {
		if (startsWith(prefix, ascii("%PDF-"))) return;
		throw new LiveError("file", "invalid-pdf");
	}
	if (filename.endsWith(".zip") || mime === "application/zip") {
		if (
			startsWith(prefix, [0x50, 0x4b, 0x03, 0x04]) ||
			startsWith(prefix, [0x50, 0x4b, 0x05, 0x06]) ||
			startsWith(prefix, [0x50, 0x4b, 0x07, 0x08])
		) {
			return;
		}
		throw new LiveError("file", "invalid-zip");
	}
	if (svg) return;
	const signature =
		startsWith(prefix, ascii("%PDF-")) ||
		startsWith(prefix, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
		startsWith(prefix, [0xff, 0xd8, 0xff]) ||
		startsWith(prefix, ascii("GIF87a")) ||
		startsWith(prefix, ascii("GIF89a")) ||
		startsWith(prefix, [0x1f, 0x8b]) ||
		startsWith(prefix, ascii("OggS")) ||
		startsWith(prefix, ascii("ID3")) ||
		startsWith(prefix, [0x50, 0x4b, 0x03, 0x04]) ||
		(prefix.length > 8 && startsWith(prefix, ascii("ftyp"), 4));
	if (
		signature ||
		attachment ||
		(mime !== "" &&
			(mime.startsWith("application/") ||
				mime.startsWith("image/") ||
				mime.startsWith("audio/") ||
				mime.startsWith("video/") ||
				mime === "text/plain" ||
				mime === "text/csv")) ||
		(plaintext && strictUtf8(prefix) !== null)
	) {
		return;
	}
	throw new LiveError("file", "unknown-file-content");
}
