import * as dns from "node:dns";
import type { IncomingHttpHeaders } from "node:http";
import type { LookupFunction } from "node:net";
import { TextDecoder } from "node:util";
import * as cheerio from "cheerio";
import type { CookieJar } from "tough-cookie";
import { Agent, request } from "undici";
import { LiveError, type Limits } from "./errors";
import { loginHtml, rejectedHtml, resourceDownloadUrl, ResourceViewerError, urlWorkaroundLinks } from "./html";
import { validatePublicAddresses } from "./ip";
import type { OwnedStage } from "./stage";
import { isSignInUrl } from "../shared/sign-in";
import { classifyUrl, type FetchType, typeAllowed } from "../shared/whitelist";
import { cleanUrl, endpointId, hasFragment } from "./urls";
import { asciiLower, lossyUtf8, now, rustTrim, strictUtf8 } from "./util";
import { verifyFile } from "./verify";

export const MOODLE = "https://moodle.vut.cz";
/** FIT website; its course files under `/private/` need its own VUT SSO session. */
export const FIT = "https://www.fit.vut.cz";
const PAGE_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export interface CourseTarget {
	url: URL;
	courseId: string;
}

/** Port of `course_target`. */
export function courseTarget(input: string): CourseTarget {
	const fail = () => new LiveError("options", "invalid-course-url");
	const safe = cleanUrl(MOODLE, input);
	if (safe === null) throw fail();
	let url: URL;
	try {
		url = new URL(safe);
	} catch {
		throw fail();
	}
	if (!input.startsWith("https://") || url.origin !== MOODLE || url.pathname !== "/course/view.php" || hasFragment(url)) {
		throw fail();
	}
	const ids = url.searchParams.getAll("id");
	const id = ids[0];
	if (ids.length !== 1 || id === undefined || !/^[0-9]+$/.test(id) || /^0+$/.test(id)) throw fail();
	return { url, courseId: id };
}

export interface VerifiedPage {
	sourceUrl: string;
	html: string;
}

/** Port of `verify_course_document`: the selected course's content, not a login or foreign page. */
export function verifyCourseDocument(page: VerifiedPage, target: CourseTarget): void {
	const fail = () => new LiveError("course", "invalid-course-content");
	let url: URL;
	try {
		url = new URL(page.sourceUrl);
	} catch {
		throw fail();
	}
	if (
		url.origin !== target.url.origin ||
		endpointId(page.sourceUrl, "/course/view.php") !== target.courseId ||
		rejectedHtml(page.html)
	) {
		throw fail();
	}
	const $ = cheerio.load(page.html);
	const marker = `course-${target.courseId}`;
	const hasMarker = $("body")
		.toArray()
		.some((b) => ($(b).attr("class") ?? "").split(/[ \t\n\f\r]+/).includes(marker));
	if (!hasMarker || $(".course-content [data-for='section']").length === 0 || $(".page-header-headings h1").length === 0) {
		throw fail();
	}
}

/** What `download` needs of a Moodle file reference (the import model's `FileReference` fits structurally). */
export interface FileReference {
	source: { id: string; url: string };
	ownerId: string;
	label?: string;
}

export class StagedFile {
	readonly source: { id: string; url: string };
	readonly ownerId: string;
	readonly originalUrl: string;
	readonly finalUrl: string;
	readonly path: string;
	readonly bytes: number;
	readonly protectedMoodle: boolean;
	readonly stageRoot: string;
	readonly maxBytes: bigint;
	readonly protectionWarning: LiveError | null;

	constructor(fields: {
		source: { id: string; url: string };
		ownerId: string;
		originalUrl: string;
		finalUrl: string;
		path: string;
		bytes: number;
		protectedMoodle: boolean;
		stageRoot: string;
		maxBytes: bigint;
		protectionWarning: LiveError | null;
	}) {
		this.source = fields.source;
		this.ownerId = fields.ownerId;
		this.originalUrl = fields.originalUrl;
		this.finalUrl = fields.finalUrl;
		this.path = fields.path;
		this.bytes = fields.bytes;
		this.protectedMoodle = fields.protectedMoodle;
		this.stageRoot = fields.stageRoot;
		this.maxBytes = fields.maxBytes;
		this.protectionWarning = fields.protectionWarning;
	}
}

/** Real-time limits in milliseconds; tests inject short ones. */
export interface Deadlines {
	connect: number;
	dns: number;
	headers: number;
	idle: number;
	total: number;
}

export const DEFAULT_DEADLINES: Readonly<Deadlines> = {
	connect: 10_000,
	dns: 10_000,
	headers: 30_000,
	idle: 60_000,
	total: 30 * 60_000,
};

/**
 * Origins, the resolver and the fixture exemption are deliberately not options: they exist only for tests, through
 * `testSession` in `./testing`, which `index.ts` does not export.
 */
export interface MoodleSessionOptions {
	deadlines?: Partial<Deadlines>;
}

function validDeadlines(deadlines: Deadlines): Deadlines {
	for (const value of Object.values(deadlines)) {
		if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
			throw new LiveError("options", "invalid-deadline");
		}
	}
	return deadlines;
}

interface Operation {
	/** `performance.now()` value of the 30 minute (injectable) total deadline. */
	deadline: number;
	signal: AbortSignal;
}

function startOperation(total: number): Operation {
	return { deadline: now() + total, signal: AbortSignal.timeout(total) };
}

function remaining(deadline: number): number {
	const left = deadline - now();
	if (left <= 0) throw new LiveError("http", "total-timeout");
	return left;
}

function safeUrl(url: URL): void {
	if (cleanUrl(url.href, url.href) !== url.href || hasFragment(url)) throw new LiveError("http", "unsafe-url");
}

function ssoUrl(url: URL): boolean {
	return url.hostname === "id.vut.cz" || url.pathname.startsWith("/login/") || url.pathname.startsWith("/auth/");
}

function headerText(value: string | string[] | undefined): string {
	const first = Array.isArray(value) ? value[0] : value;
	return first !== undefined && /^[\t\x20-\x7e]*$/.test(first) ? first : "";
}

/** A connection that only ever dials the addresses that passed the public-IP guard. */
function pinnedLookup(addresses: readonly string[]): LookupFunction {
	const entries = addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
	return (_host, options, callback) => {
		const usable =
			options.family === 4 || options.family === 6 ? entries.filter((e) => e.family === options.family) : entries;
		const first = usable[0];
		if (first === undefined) {
			callback(Object.assign(new Error("no pinned address"), { code: "ENOTFOUND" }) as NodeJS.ErrnoException, "");
		} else if (options.all) {
			callback(null, usable);
		} else {
			callback(null, first.address, first.family);
		}
	};
}

function systemLookup(host: string): Promise<string[]> {
	return dns.promises.lookup(host, { all: true, verbatim: true }).then((found) => found.map((a) => a.address));
}

/** One response of a hop. Closing it destroys the body and the hop's own agent. */
class Fetched {
	readonly status: number;
	readonly headers: IncomingHttpHeaders;
	readonly url: URL;
	private readonly body: { destroy(): unknown; [Symbol.asyncIterator](): AsyncIterator<Uint8Array> };
	private readonly iterator: AsyncIterator<Uint8Array>;
	private readonly agent: Agent;
	private readonly idle: number;
	private readonly op: Operation;
	private readonly pooled: boolean;

	constructor(
		status: number,
		headers: IncomingHttpHeaders,
		url: URL,
		body: Fetched["body"],
		agent: Agent,
		idle: number,
		op: Operation,
		pooled = false,
	) {
		this.status = status;
		this.headers = headers;
		this.url = url;
		this.body = body;
		this.agent = agent;
		this.idle = idle;
		this.op = op;
		this.pooled = pooled;
		// An unread body that errors must not become an uncaught exception.
		(body as unknown as NodeJS.EventEmitter).on("error", () => {});
		this.iterator = body[Symbol.asyncIterator]();
	}

	get ok(): boolean {
		return this.status >= 200 && this.status < 300;
	}

	get mime(): string {
		return asciiLower(rustTrim(headerText(this.headers["content-type"]).split(";")[0] as string));
	}

	/** The `charset` parameter of Content-Type, if any. */
	get charset(): string | undefined {
		return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(headerText(this.headers["content-type"]))?.[1];
	}

	get attachment(): boolean {
		return asciiLower(headerText(this.headers["content-disposition"])).startsWith("attachment");
	}

	/** Filename declared in Content-Disposition (`filename*=` or `filename=`), sanitized to a basename. */
	get filename(): string | null {
		const raw = headerText(this.headers["content-disposition"]);
		if (raw === "") return null;
		const star = /;\s*filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(raw)?.[1];
		let value: string | undefined;
		if (star !== undefined) {
			try {
				value = decodeURIComponent(star.trim().replace(/^"(.*)"$/, "$1"));
			} catch {
				value = undefined;
			}
		}
		if (value === undefined) {
			const quoted = /;\s*filename\s*=\s*"([^"]+)"/i.exec(raw)?.[1];
			const bare = /;\s*filename\s*=\s*([^;\s]+)/i.exec(raw)?.[1];
			value = quoted ?? bare;
		}
		if (!value) return null;
		const base = value.replaceAll("\\", "/").split("/").pop()?.trim() ?? "";
		return base === "" || base === "." || base === ".." ? null : base;
	}

	get contentLength(): number | undefined {
		const text = headerText(this.headers["content-length"]);
		return /^[0-9]+$/.test(text) ? Number(text) : undefined;
	}

	/** The next body chunk, or null at the end. `deadline` may narrow the operation's total deadline. */
	async chunk(deadline: number = this.op.deadline): Promise<Buffer | null> {
		const wait = Math.min(remaining(deadline), this.idle);
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), wait);
		});
		const next = this.iterator.next();
		next.catch(() => {});
		try {
			const result = await Promise.race([next, timeout]);
			if (result === "timeout") {
				this.body.destroy();
				throw new LiveError("http", "body-timeout");
			}
			return result.done ? null : Buffer.from(result.value);
		} catch (error) {
			if (error instanceof LiveError) throw error;
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (code === "UND_ERR_BODY_TIMEOUT" || this.op.signal.aborted) throw new LiveError("http", "body-timeout");
			throw new LiveError("http", "body-failed");
		} finally {
			clearTimeout(timer);
		}
	}

	/** Reads the whole body, refusing more than `limit` bytes with `onLimit`. */
	async collect(limit: number, onLimit: LiveError): Promise<Buffer> {
		const parts: Buffer[] = [];
		let size = 0;
		for (let part = await this.chunk(); part !== null; part = await this.chunk()) {
			if (size + part.length > limit) throw onLimit;
			size += part.length;
			parts.push(part);
		}
		return Buffer.concat(parts);
	}

	async close(): Promise<void> {
		this.body.destroy();
		if (!this.pooled) await this.agent.destroy().catch(() => {});
	}
}

const HTML_MIMES = ["text/html", "application/xhtml+xml"];

/** A decoder for `label` when it names an encoding the runtime knows. */
function knownDecoder(label: string | undefined): TextDecoder | undefined {
	if (label === undefined) return undefined;
	try {
		return new TextDecoder(label, { fatal: true, ignoreBOM: true });
	} catch {
		return undefined;
	}
}

/** The charset a `<meta>` tag declares within the first 1024 bytes, like a browser's prescan. */
function metaCharset(bytes: Uint8Array): string | undefined {
	const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024)).toString("latin1");
	return /<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]+)/i.exec(head)?.[1];
}

/**
 * Text of a page outside Moodle, decoded in the charset its Content-Type or else its `<meta>` declares (older
 * course pages such as ISS are ISO-8859-2); UTF-8 when neither names a known encoding.
 */
function decodePublicPage(bytes: Uint8Array, headerCharset: string | undefined): string {
	const decoder = knownDecoder(headerCharset) ?? knownDecoder(metaCharset(bytes));
	if (decoder === undefined || decoder.encoding === "utf-8") {
		const html = strictUtf8(bytes);
		if (html === null) throw new LiveError("page", "invalid-utf8");
		return html;
	}
	try {
		return decoder.decode(bytes);
	} catch {
		throw new LiveError("page", "invalid-encoding");
	}
}

/**
 * Port of `MoodleSession`: an authenticated Moodle transport with manual redirects. Cookies of the Moodle jar
 * go only to the Moodle origin, FIT cookies only to the FIT origin; every other hop carries only the matching
 * cookies of the third-party site jar (empty unless the user signed in to that site) and is resolved by this code
 * and pinned to addresses that passed the public-IP guard.
 */
export class MoodleSession {
	/** Not options: only `testSession` (a subclass in `./testing`) replaces these. */
	protected origin: string = MOODLE;
	protected fitOrigin: string = FIT;
	protected lookup: (host: string) => Promise<string[]> = systemLookup;
	/** Mirrors Rust's `#[cfg(test)] fixture_public`: exactly `127.0.0.1` plus this one port skips the DNS guard. */
	protected fixturePort: number | null = null;
	private cookies: CookieJar;
	private fit: CookieJar | null = null;
	private sites: CookieJar | null = null;
	private pooling = false;
	private sharedPlainAgent: Agent | null = null;
	private readonly publicAgents = new Map<string, Agent>();
	private readonly dnsCache = new Map<string, string[]>();
	readonly deadlines: Deadlines;

	constructor(jar: CookieJar, options: MoodleSessionOptions = {}) {
		this.cookies = jar;
		this.deadlines = validDeadlines({ ...DEFAULT_DEADLINES, ...options.deadlines });
	}

	/** Enables keep-alive HTTP connection pooling and per-session DNS caching for fast concurrent crawls. Call `close()` when done. */
	enablePooling(): void {
		this.pooling = true;
	}

	/** Closes all pooled HTTP keep-alive agents and clears cached DNS entries. */
	async close(): Promise<void> {
		const agents: Agent[] = [];
		if (this.sharedPlainAgent !== null) {
			agents.push(this.sharedPlainAgent);
			this.sharedPlainAgent = null;
		}
		for (const agent of this.publicAgents.values()) agents.push(agent);
		this.publicAgents.clear();
		this.dnsCache.clear();
		this.pooling = false;
		await Promise.all(agents.map((a) => a.destroy().catch(() => {})));
	}

	get jar(): CookieJar {
		return this.cookies;
	}

	replaceCookies(jar: CookieJar): void {
		this.cookies = jar;
	}

	/** Sends `jar` with every request to the FIT website, so its login-only files download. */
	setFitCookies(jar: CookieJar): void {
		this.fit = jar;
	}

	/** Sends each cookie of `jar` to its own third-party site, so files behind that site's sign-in download. */
	setSiteCookies(jar: CookieJar): void {
		this.sites = jar;
	}

	isMoodle(url: URL): boolean {
		return url.origin === this.origin;
	}

	private fitJar(url: URL): CookieJar | null {
		return this.fit !== null && url.origin === this.fitOrigin ? this.fit : null;
	}

	private plainAgent(): Agent {
		if (this.pooling) {
			if (this.sharedPlainAgent === null) {
				this.sharedPlainAgent = new Agent({
					connections: 16,
					keepAliveTimeout: 5_000,
					connect: { timeout: this.deadlines.connect },
				});
			}
			return this.sharedPlainAgent;
		}
		return new Agent({ connect: { timeout: this.deadlines.connect } });
	}

	private async publicAgent(url: URL, deadline: number): Promise<Agent> {
		remaining(deadline);
		if (this.isMoodle(url)) return this.plainAgent();
		const host = url.hostname;
		if (host === "") throw new LiveError("http", "missing-host");
		if (this.fixturePort !== null && host === "127.0.0.1" && url.port === String(this.fixturePort)) {
			return this.plainAgent();
		}
		if (this.pooling) {
			const cachedAgent = this.publicAgents.get(host);
			if (cachedAgent !== undefined) return cachedAgent;
		}
		let found: string[] | "timeout";
		const cachedDns = this.pooling ? this.dnsCache.get(host) : undefined;
		if (cachedDns !== undefined) {
			found = cachedDns;
		} else {
			let timer: NodeJS.Timeout | undefined;
			const limit = new Promise<"timeout">((resolve) => {
				timer = setTimeout(() => resolve("timeout"), Math.min(remaining(deadline), this.deadlines.dns));
			});
			try {
				found = await Promise.race([this.lookup(host), limit]);
			} catch {
				throw new LiveError("http", "dns-failed");
			} finally {
				clearTimeout(timer);
			}
			if (found === "timeout") throw new LiveError("http", "dns-timeout");
			validatePublicAddresses(found);
			if (this.pooling) this.dnsCache.set(host, found);
		}
		if (this.pooling) {
			const existing = this.publicAgents.get(host);
			if (existing !== undefined) return existing;
			const agent = new Agent({
				connections: 16,
				keepAliveTimeout: 5_000,
				connect: { timeout: this.deadlines.connect, lookup: pinnedLookup(found) },
			});
			this.publicAgents.set(host, agent);
			return agent;
		}
		return new Agent({ connect: { timeout: this.deadlines.connect, lookup: pinnedLookup(found) } });
	}

	private async hop(url: URL, authenticated: boolean, op: Operation): Promise<Fetched> {
		let jar: CookieJar | null = null;
		let agent: Agent;
		const pooled = this.pooling;
		if (authenticated && this.isMoodle(url)) {
			remaining(op.deadline);
			jar = this.cookies;
			agent = this.plainAgent();
		} else if (this.fitJar(url) !== null) {
			remaining(op.deadline);
			jar = this.fitJar(url);
			agent = this.plainAgent();
		} else {
			agent = await this.publicAgent(url, op.deadline);
			if (!this.isMoodle(url)) jar = this.sites;
		}
		let headersMs: number;
		try {
			headersMs = Math.min(remaining(op.deadline), this.deadlines.headers);
		} catch (error) {
			if (!pooled) await agent.destroy().catch(() => {});
			throw error;
		}
		const headers: Record<string, string> = {};
		if (jar !== null) {
			const cookie = jar.getCookieStringSync(url.href);
			if (cookie !== "") headers.cookie = cookie;
		}
		const headerTimer = new AbortController();
		const timer = setTimeout(() => headerTimer.abort(), headersMs);
		let response: Awaited<ReturnType<typeof request>>;
		try {
			response = await request(url, {
				method: "GET",
				headers,
				dispatcher: agent,
				signal: AbortSignal.any([op.signal, headerTimer.signal]),
				headersTimeout: headersMs,
				bodyTimeout: this.deadlines.idle,
			});
		} catch (error) {
			if (!pooled) await agent.destroy().catch(() => {});
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if (headerTimer.signal.aborted || op.signal.aborted || code === "UND_ERR_HEADERS_TIMEOUT") {
				throw new LiveError("http", "headers-timeout");
			}
			throw new LiveError("http", "request-failed");
		} finally {
			clearTimeout(timer);
		}
		if (jar !== null) {
			const set = response.headers["set-cookie"];
			for (const cookie of Array.isArray(set) ? set : set === undefined ? [] : [set]) {
				try {
					jar.setCookieSync(cookie, url.href);
				} catch {
					// a rejected Set-Cookie is dropped, like the Rust cookie store
				}
			}
		}
		return new Fetched(response.statusCode, response.headers, url, response.body, agent, this.deadlines.idle, op, pooled);
	}

	/** Manual redirects: at most 5 hops, every hop re-checked and sent through its own trust zone. */
	private async fetch(start: URL, authenticated: boolean, page: boolean, op: Operation): Promise<Fetched> {
		let url = new URL(start.href);
		const visited = new Set<string>();
		let previousMoodle = this.isMoodle(start);
		for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
			remaining(op.deadline);
			// A third-party sign-in page is never requested; checked before safeUrl, whose rules its query may break.
			if (isSignInUrl(url)) throw new LiveError("file", "login-page", url.href);
			safeUrl(url);
			if (ssoUrl(url)) {
				throw this.isMoodle(url) || (previousMoodle && url.hostname === "id.vut.cz")
					? new LiveError("session", "expired")
					: new LiveError("file", "login-page");
			}
			if (page && !this.isMoodle(url)) throw new LiveError("http", "foreign-page-origin");
			if (visited.has(url.href)) throw new LiveError("http", "redirect-loop");
			visited.add(url.href);
			const response = await this.hop(url, authenticated, op);
			if (response.status < 300 || response.status > 399) return response;
			try {
				if (hops === MAX_REDIRECTS) throw new LiveError("http", "redirect-limit");
				// Duplicate Location headers arrive as an array; like reqwest's HeaderMap::get, the first one wins.
				const rawLocation: string | string[] | undefined = response.headers.location;
				const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
				if (typeof location !== "string" || !/^[\t\x20-\x7e]*$/.test(location)) {
					throw new LiveError("http", "invalid-redirect");
				}
				previousMoodle = this.isMoodle(url);
				try {
					url = new URL(location, url);
				} catch {
					throw new LiveError("http", "invalid-redirect");
				}
			} finally {
				await response.close();
			}
		}
		throw new LiveError("http", "redirect-limit");
	}

	/** An HTML page of the Moodle origin, fetched with the session cookies and checked for login or error pages. */
	async page(url: URL): Promise<VerifiedPage> {
		if (!this.isMoodle(url)) throw new LiveError("http", "foreign-page-origin");
		const op = startOperation(this.deadlines.total);
		const response = await this.fetch(url, true, true, op);
		try {
			if (response.status === 401 || response.status === 403) throw new LiveError("session", "denied");
			if (!response.ok) throw new LiveError("page", "http-status");
			if (!HTML_MIMES.includes(response.mime)) throw new LiveError("page", "expected-html");
			const bytes = await response.collect(PAGE_BYTES, new LiveError("page", "page-limit"));
			const html = strictUtf8(bytes);
			if (html === null) throw new LiveError("page", "invalid-utf8");
			if (loginHtml(html)) throw new LiveError("session", "login-or-error-page");
			if (rejectedHtml(html)) throw new LiveError("page", "error-page");
			return { sourceUrl: response.url.href, html };
		} finally {
			await response.close();
		}
	}

	/**
	 * Where a Moodle link leads off Moodle: its redirect target, or the link Moodle shows for a URL activity
	 * it does not redirect. Null when it stays on Moodle.
	 */
	async moodleTarget(url: URL): Promise<URL | null> {
		const op = startOperation(this.deadlines.total);
		const response = await this.fetch(url, true, false, op);
		try {
			if (!this.isMoodle(response.url)) return response.url;
			if (!response.ok || !HTML_MIMES.includes(response.mime)) return null;
			const bytes = await response.collect(PAGE_BYTES, new LiveError("page", "page-limit"));
			const html = lossyUtf8(bytes);
			if (loginHtml(html)) throw new LiveError("session", "login-or-error-page");
			return urlWorkaroundLinks(html, response.url.href).find((u) => !this.isMoodle(u)) ?? null;
		} finally {
			await response.close();
		}
	}

	/**
	 * A page outside Moodle, fetched without Moodle cookies. Redirects may change origin (http to https, www);
	 * crawls enforce their own scope on the final URL.
	 */
	async publicPage(url: URL): Promise<VerifiedPage> {
		if (this.isMoodle(url)) throw new LiveError("http", "moodle-origin");
		const op = startOperation(this.deadlines.total);
		let response: Fetched;
		try {
			response = await this.fetch(url, false, false, op);
		} catch (error) {
			if (error instanceof LiveError && error.code === "login-page") throw new LiveError("page", "login-required", error.signIn);
			throw error;
		}
		try {
			if (response.status === 401 || response.status === 403) throw new LiveError("page", "denied");
			if (!response.ok) throw new LiveError("page", "http-status");
			if (!HTML_MIMES.includes(response.mime)) throw new LiveError("page", "expected-html");
			const bytes = await response.collect(PAGE_BYTES, new LiveError("page", "page-limit"));
			return { sourceUrl: response.url.href, html: decodePublicPage(bytes, response.charset) };
		} finally {
			await response.close();
		}
	}

	/** Downloads one file into `stage`, verifying its content and probing whether Moodle protects it. */
	async download(file: FileReference, stage: OwnedStage, limits: Limits): Promise<StagedFile> {
		let start: URL;
		try {
			start = new URL(file.source.url);
		} catch {
			throw new LiveError("file", "invalid-url");
		}
		start.hash = "";
		const op = startOperation(this.deadlines.total);
		const maxBytes = Number(limits.maxFileBytes);
		let response = await this.fetch(start, true, false, op);
		try {
			if (
				response.ok &&
				this.isMoodle(response.url) &&
				response.url.pathname === "/mod/resource/view.php" &&
				HTML_MIMES.includes(response.mime)
			) {
				const bytes = await response.collect(PAGE_BYTES, new LiveError("file", "page-limit"));
				const html = strictUtf8(bytes);
				if (html === null) throw new LiveError("file", "unexpected-html");
				let target: URL;
				try {
					target = resourceDownloadUrl(html, response.url);
				} catch (error) {
					if (error instanceof ResourceViewerError && error.reason === "login-or-error-page") {
						throw new LiveError("session", "login-or-error-page");
					}
					throw new LiveError("file", "unexpected-html");
				}
				const next = await this.fetch(target, true, false, op);
				await response.close();
				response = next;
			}
			if (response.status === 401 || response.status === 403) {
				throw new LiveError(this.isMoodle(response.url) ? "session" : "file", "denied");
			}
			if (!response.ok) throw new LiveError("file", "http-status");
			const declared = response.contentLength;
			if (declared !== undefined && declared > maxBytes) throw new LiveError("file", "size-limit");
			const contentType = response.mime;
			const attachment = response.attachment;
			const partial = stage.allocate();
			let received = 0;
			try {
				let prefix = Buffer.alloc(0);
				for (let part = await response.chunk(); part !== null; part = await response.chunk()) {
					received += part.length;
					if (received > maxBytes) throw new LiveError("file", "size-limit");
					if (prefix.length < 4096) prefix = Buffer.concat([prefix, part.subarray(0, 4096 - prefix.length)]);
					partial.write(part);
				}
				if (received === 0) throw new LiveError("file", "empty-file");
				try {
					verifyFile(start, contentType, attachment, prefix);
				} catch (error) {
					if (error instanceof LiveError && error.code === "login-page" && this.isMoodle(response.url)) {
						throw new LiveError("session", "login-or-error-page");
					}
					throw error;
				}
				partial.sync();
				const finalUrl = response.url;
				await response.close();
				const control =
					this.isMoodle(start) && this.isMoodle(finalUrl)
						? await this.protectionControl(start, op)
						: { protectedMoodle: false, warning: null };
				partial.keep();
				return new StagedFile({
					source: file.source,
					ownerId: file.ownerId,
					originalUrl: start.href,
					finalUrl: finalUrl.href,
					path: partial.path,
					bytes: received,
					protectedMoodle: control.protectedMoodle,
					stageRoot: stage.root,
					maxBytes: limits.maxFileBytes,
					protectionWarning: control.warning,
				});
			} catch (error) {
				partial.discard();
				throw error;
			}
		} finally {
			await response.close();
		}
	}

	/** Refetches `start` anonymously: a denial or login page proves the file is protected by Moodle. */
	private async protectionControl(
		start: URL,
		op: Operation,
	): Promise<{ protectedMoodle: boolean; warning: LiveError | null }> {
		const unverified = { protectedMoodle: false, warning: new LiveError("protection", "unverified") };
		let response: Fetched;
		try {
			response = await this.fetch(start, false, false, op);
		} catch (error) {
			if (error instanceof LiveError && error.stage === "session") return { protectedMoodle: true, warning: null };
			return unverified;
		}
		try {
			if (response.status === 401 || response.status === 403) return { protectedMoodle: true, warning: null };
			if (!response.ok) return unverified;
			const contentType = response.mime;
			const attachment = response.attachment;
			let prefix = Buffer.alloc(0);
			const deadline = Math.min(op.deadline, now() + this.deadlines.headers);
			try {
				while (prefix.length < 4096) {
					const part = await response.chunk(deadline);
					if (part === null) break;
					prefix = Buffer.concat([prefix, part.subarray(0, 4096 - prefix.length)]);
				}
			} catch {
				return unverified;
			}
			let verified = true;
			try {
				verifyFile(start, contentType, attachment, prefix);
			} catch {
				verified = false;
			}
			if (verified && prefix.length > 0) return { protectedMoodle: false, warning: null };
			const text = strictUtf8(prefix);
			if (text !== null && rejectedHtml(text)) return { protectedMoodle: true, warning: null };
			return unverified;
		} finally {
			await response.close();
		}
	}

	/**
	 * Fetches any URL generically in a single request: HTML pages decode to text (`kind: "web"`), binary/document
	 * resources stream into `stage` (`kind: "file"`), and responses whose resolved type is disallowed by
	 * `limits.allowTypes` (when `checkType` is true) abort before downloading the body (`kind: "skipped"`).
	 */
	async fetchResource(
		inputUrl: URL,
		stage: OwnedStage,
		limits: Limits,
		options: { checkType?: boolean } = {},
	): Promise<FetchedResource> {
		const start = new URL(inputUrl.href);
		start.hash = "";
		const op = startOperation(this.deadlines.total);
		const maxBytes = Number(limits.maxFileBytes);
		const checkType = options.checkType ?? false;
		const response = await this.fetch(start, true, false, op);
		try {
			if (response.status === 401 || response.status === 403) {
				throw new LiveError(this.isMoodle(response.url) ? "session" : "file", "denied");
			}
			if (!response.ok) throw new LiveError("file", "http-status");
			const mime = response.mime;
			const filename = response.filename;
			const isHtmlPage = HTML_MIMES.includes(mime) && !response.attachment;
			if (isHtmlPage) {
				if (checkType && !typeAllowed(limits.allowTypes, "web")) {
					return { kind: "skipped", url: start.href, finalUrl: response.url.href, type: "web", mime, reason: "type-filtered" };
				}
				const bytes = await response.collect(PAGE_BYTES, new LiveError("page", "page-limit"));
				const html = decodePublicPage(bytes, response.charset);
				if (this.isMoodle(response.url) && loginHtml(html)) {
					throw new LiveError("session", "login-or-error-page");
				}
				return { kind: "web", url: start.href, finalUrl: response.url.href, html, mime };
			}
			const detectedType = classifyUrl(response.url, mime, filename ?? undefined);
			if (checkType && !typeAllowed(limits.allowTypes, detectedType)) {
				return { kind: "skipped", url: start.href, finalUrl: response.url.href, type: detectedType, mime, reason: "type-filtered" };
			}
			const declared = response.contentLength;
			if (declared !== undefined && declared > maxBytes) throw new LiveError("file", "size-limit");
			const partial = stage.allocate();
			let received = 0;
			try {
				for (let part = await response.chunk(); part !== null; part = await response.chunk()) {
					received += part.length;
					if (received > maxBytes) throw new LiveError("file", "size-limit");
					partial.write(part);
				}
				if (received === 0) throw new LiveError("file", "empty-file");
				partial.sync();
				partial.keep();
				return {
					kind: "file",
					url: start.href,
					finalUrl: response.url.href,
					type: detectedType,
					mime,
					filename,
					path: partial.path,
					bytes: received,
					maxBytes: limits.maxFileBytes,
				};
			} catch (error) {
				partial.discard();
				throw error;
			}
		} finally {
			await response.close();
		}
	}

	/**
	 * Lightweight HTML probe for start-page structure detection.
	 * Uses available session cookies (Moodle/FIT/site) without failing hard on login redirects or 401/403.
	 */
	async probeHtml(inputUrl: URL): Promise<ProbeHtmlResult> {
		const start = new URL(inputUrl.href);
		start.hash = "";
		const op = startOperation(Math.min(this.deadlines.total, 20_000));
		let response: Fetched;
		try {
			response = await this.fetch(start, true, false, op);
		} catch (error) {
			if (error instanceof LiveError && (error.stage === "session" || error.code === "login-page")) {
				return { kind: "auth_required", finalUrl: start.href };
			}
			throw error;
		}
		try {
			if (response.status === 401 || response.status === 403) {
				return { kind: "auth_required", finalUrl: response.url.href };
			}
			if (!response.ok) throw new LiveError("page", "http-status");
			const isHtmlPage = HTML_MIMES.includes(response.mime) && !response.attachment;
			if (!isHtmlPage) {
				return { kind: "non_html", finalUrl: response.url.href };
			}
			const bytes = await response.collect(PAGE_BYTES, new LiveError("page", "page-limit"));
			const html = decodePublicPage(bytes, response.charset);
			if (isSignInUrl(response.url) || loginHtml(html)) {
				return { kind: "auth_required", finalUrl: response.url.href };
			}
			return { kind: "html", finalUrl: response.url.href, html };
		} finally {
			await response.close();
		}
	}
}

export type ProbeHtmlResult =
	| { kind: "html"; finalUrl: string; html: string }
	| { kind: "auth_required"; finalUrl: string }
	| { kind: "non_html"; finalUrl: string };

export type FetchedResource =
	| { kind: "web"; url: string; finalUrl: string; html: string; mime: string }
	| {
			kind: "file";
			url: string;
			finalUrl: string;
			type: FetchType;
			mime: string;
			filename: string | null;
			path: string;
			bytes: number;
			maxBytes: bigint;
	  }
	| {
			kind: "skipped";
			url: string;
			finalUrl: string;
			type: FetchType;
			mime: string;
			reason: "type-filtered";
	  };
