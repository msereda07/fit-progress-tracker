// Read-only client for the public FIT Nextcloud share. The share's link also allows writing and deleting, so this
// client can only list (PROPFIND) and download (GET); do not add a general request function.
//
// The token is part of every URL. Errors are therefore fixed codes, and nothing here puts a URL into a message.

import { setTimeout as sleep } from "node:timers/promises";
import * as cheerio from "cheerio";
import { Agent, type Dispatcher, request } from "undici";
import { NEXTCLOUD_ORIGIN } from "../shared/nextcloud";
import { LiveError } from "./errors";

const MAX_LISTING_BYTES = 16 * 1024 * 1024;
/** Longest `Retry-After` that is waited for; a busier server is reported instead. */
const MAX_RETRY_AFTER_MS = 120_000;

const PROPFIND_BODY =
	'<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/>' +
	"<d:getetag/><d:getcontentlength/><d:getlastmodified/><oc:size/></d:prop></d:propfind>";

export interface RemoteEntry {
	name: string;
	folder: boolean;
	etag: string;
	/** Bytes; for a folder, of everything below it. */
	size: number;
	/** `YYYY-MM-DD` of the last change, or null when the server did not say. */
	modified: string | null;
}

export interface Listing {
	etag: string;
	size: number;
	entries: RemoteEntry[];
	/** Entries that must not be used, with a printable form of their name. */
	rejected: string[];
}

const fail = (code: string): LiveError => new LiveError("nextcloud", code);

/** Codes after which other requests would fail too, so a sync stops instead of trying every file. */
const FATAL: ReadonlySet<string> = new Set(["link-refused", "busy", "connect-failed", "timeout", "redirect-refused"]);

export function isFatal(error: unknown): boolean {
	return error instanceof LiveError && (error.code === "cancelled" || (error.stage === "nextcloud" && FATAL.has(error.code)));
}

/** A name that is one path component on every platform and cannot leave its folder. */
export function safeName(name: string): boolean {
	return name !== "" && name !== "." && name !== ".." && !/[/\\\u0000-\u001f\u007f-\u009f\ufffd]/.test(name);
}

const printable = (name: string): string => name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 200);

function decode(segment: string): string | null {
	try {
		return decodeURIComponent(segment);
	} catch {
		return null;
	}
}

function isoDay(text: string): string | null {
	const at = new Date(text);
	return text === "" || Number.isNaN(at.getTime()) ? null : at.toISOString().slice(0, 10);
}

/** Entries of a `multistatus` answer. `base` is the DAV root; `folder` the listed folder's path components. */
export function parseListing(xml: string, base: string, folder: readonly string[]): Listing {
	const $ = cheerio.load(xml, { xml: true });
	const named = (scope: Parameters<typeof $>[0], name: string) => $(scope).find("*").filter((_, el) => el.name.split(":").pop() === name);
	const listing: Listing = { etag: "", size: 0, entries: [], rejected: [] };
	let self = false;
	for (const response of named($.root() as never, "response").toArray()) {
		const href = named(response, "href").first().text().trim();
		const text = (name: string): string => named(response, name).first().text().trim();
		// The raw path is split before it is decoded, so an encoded `..` or `/` stays inside one component and is seen.
		const path = href.replace(/^https?:\/\/[^/]*/i, "");
		const parts = path.startsWith(base) ? path.slice(base.length).split("/") : null;
		if (parts?.at(-1) === "") parts.pop();
		const decoded = parts?.map(decode);
		const inside = decoded !== undefined && folder.every((part, i) => decoded[i] === part);
		const size = Number(text("getcontentlength") || text("size") || "0");
		const etag = text("getetag");
		if (inside && decoded.length === folder.length) {
			self = true;
			listing.etag = etag;
			listing.size = Number.isSafeInteger(size) ? size : 0;
			continue;
		}
		const name = inside && decoded.length === folder.length + 1 ? decoded.at(-1) : null;
		if (typeof name !== "string" || !safeName(name) || !Number.isSafeInteger(size) || size < 0) {
			listing.rejected.push(printable(name ?? decode(parts?.at(-1) ?? "") ?? "?"));
			continue;
		}
		listing.entries.push({ name, folder: named(response, "collection").length > 0, etag, size, modified: isoDay(text("getlastmodified")) });
	}
	if (!self) throw fail("bad-listing");
	return listing;
}

/** One share, addressed by its token. Paths are relative to the share, with `/` between components. */
export class NextcloudShare {
	/** Not an option: only `testShare` (a subclass in `./testing`) replaces it. */
	protected origin: string = NEXTCLOUD_ORIGIN;
	readonly #token: string;
	private readonly signal: AbortSignal | undefined;
	private readonly agent = new Agent({ connections: 6, connect: { timeout: 10_000 }, headersTimeout: 60_000, bodyTimeout: 60_000 });

	constructor(token: string, signal?: AbortSignal) {
		this.#token = token;
		this.signal = signal;
	}

	/** Lists one folder ("" is the share itself). */
	async list(path: string): Promise<Listing> {
		const folder = path === "" ? [] : path.split("/");
		const body = await this.fetch("PROPFIND", folder, 207);
		const chunks: Buffer[] = [];
		let size = 0;
		await this.read(body, (chunk) => {
			size += chunk.length;
			if (size > MAX_LISTING_BYTES) throw fail("listing-too-large");
			chunks.push(chunk);
		});
		return parseListing(Buffer.concat(chunks).toString("utf8"), this.base(), folder);
	}

	/** Streams one file into `write`; an error from `write` stops the download and is passed on. */
	async download(path: string, write: (chunk: Buffer) => void): Promise<void> {
		await this.read(await this.fetch("GET", path.split("/"), 200), write);
	}

	async close(): Promise<void> {
		await this.agent.destroy().catch(() => {});
	}

	private base(): string {
		return `/public.php/dav/files/${this.#token}/`;
	}

	private async fetch(method: "PROPFIND" | "GET", path: readonly string[], expected: number): Promise<Dispatcher.ResponseData["body"]> {
		if (!path.every(safeName)) throw fail("unsafe-path");
		const url = `${this.origin}${this.base()}${path.map(encodeURIComponent).join("/")}`;
		const options =
			method === "GET"
				? { method: "GET" as const }
				: { method: "PROPFIND" as Dispatcher.HttpMethod, headers: { depth: "1", "content-type": "application/xml; charset=utf-8" }, body: PROPFIND_BODY };
		for (let attempt = 0; ; attempt++) {
			let response: Dispatcher.ResponseData;
			try {
				response = await request(url, { ...options, dispatcher: this.agent, signal: this.signal });
			} catch (error) {
				const failure = this.transportError(error, "connect-failed");
				// The server may drop an idle connection just as it is used again.
				if (failure.code !== "connect-failed" || attempt > 0) throw failure;
				await this.pause(500);
				continue;
			}
			const { statusCode: status, headers, body } = response;
			if (status === expected) return body;
			await body.dump().catch(() => {});
			if ((status === 429 || status === 503) && attempt === 0) {
				const wait = retryAfter(headers["retry-after"]);
				if (wait <= MAX_RETRY_AFTER_MS) {
					await this.pause(wait);
					continue;
				}
			}
			throw statusError(status, path.length === 0);
		}
	}

	private async pause(ms: number): Promise<void> {
		await sleep(ms, undefined, { signal: this.signal }).catch(() => {
			throw LiveError.cancelled();
		});
	}

	private async read(body: Dispatcher.ResponseData["body"], write: (chunk: Buffer) => void): Promise<void> {
		let own: unknown;
		try {
			for await (const chunk of body) {
				try {
					write(chunk as Buffer);
				} catch (error) {
					own = error;
					throw error;
				}
			}
		} catch (error) {
			throw own ?? this.transportError(error, "body-failed");
		}
	}

	private transportError(error: unknown, otherwise: string): LiveError {
		if (this.signal?.aborted === true) return LiveError.cancelled();
		const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";
		return fail(code.endsWith("_TIMEOUT") && code !== "UND_ERR_CONNECT_TIMEOUT" ? "timeout" : otherwise);
	}
}

function retryAfter(header: string | string[] | undefined): number {
	const text = String(header ?? "");
	if (/^\d+$/.test(text)) return Number(text) * 1000;
	const at = Date.parse(text);
	return Number.isNaN(at) ? 2000 : Math.max(0, at - Date.now());
}

function statusError(status: number, root: boolean): LiveError {
	if (status === 429 || status === 503) return fail("busy");
	if (status === 401 || status === 403 || (status === 404 && root)) return fail("link-refused");
	if (status === 404) return fail("not-found");
	return fail(status >= 300 && status < 400 ? "redirect-refused" : `http-${status}`);
}
