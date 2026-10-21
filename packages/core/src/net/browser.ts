import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { Agent, request } from "undici";
import type { CookieJar } from "tough-cookie";
import { safePath } from "../storage/workspace";
import { Cdp } from "./cdp";
import { cookieJar, fitCookieJar, validateCookieUrls } from "./cookies";
import { LiveError } from "./errors";
import { courseTarget, FIT, MOODLE } from "./http";
import { type Sink, consoleSink } from "./sink";
import { OwnedStage } from "./stage";
import { cleanUrl, hasFragment } from "./urls";
import { jget, now, sleep, strictUtf8 } from "./util";

/** Sign-in page of the FIT website; with a live VUT SSO session it redirects straight back. */
export const FIT_LOGIN_URL = "https://www.fit.vut.cz/login/?referer=https%3A%2F%2Fwww.fit.vut.cz%2F";

export interface BrowserOptions {
	executable?: string;
	startUrl: URL;
}

/** Real-time limits in milliseconds; production uses the defaults, tests inject short ones. */
export interface BrowserTimings {
	/** Upper bound for the browser to publish its debug port (also capped by the login wait). */
	startup: number;
	login: number;
	/** Per CDP call. */
	operation: number;
	fitLogin: number;
	/** Readiness polling interval. */
	poll: number;
	/** Pause before retrying a call that hit a navigating page. */
	contextRetry: number;
	/** Pause between looks for `DevToolsActivePort`. */
	startupPoll: number;
	/** `Browser.close` call limit. */
	browserClose: number;
	/** How long the child may take to exit after `Browser.close`. */
	gracefulExit: number;
	/** How long to wait for the child after SIGKILL. */
	killWait: number;
}

export const DEFAULT_TIMINGS: Readonly<BrowserTimings> = {
	startup: 30_000,
	login: 10 * 60_000,
	operation: 30_000,
	fitLogin: 45_000,
	poll: 250,
	contextRetry: 100,
	startupPoll: 50,
	browserClose: 1_000,
	gracefulExit: 1_000,
	killWait: 3_000,
};

function validStart(url: URL): void {
	const bad = () => new LiveError("browser", "invalid-start-url");
	if (url.origin !== MOODLE || hasFragment(url) || cleanUrl(MOODLE, url.href) !== url.href) throw bad();
	if (url.pathname === "/local/customfrontpage/index.php" && !url.href.includes("?")) return;
	try {
		courseTarget(url.href);
	} catch {
		throw bad();
	}
}

/** Valid CDP target/session ids: 1 to 200 of `[A-Za-z0-9_-]`. */
export function opaque(s: string): boolean {
	return s.length > 0 && s.length <= 200 && /^[A-Za-z0-9_-]+$/.test(s);
}

/** Port of `active_port`: the validated `DevToolsActivePort` of a profile. */
export function activePort(profile: string): { port: number; path: string } {
	const path = nodePath.join(profile, "DevToolsActivePort");
	try {
		safePath(path);
	} catch {
		throw new LiveError("browser", "unsafe-active-port");
	}
	let fd: number;
	try {
		fd = fs.openSync(path, "r");
	} catch {
		throw new LiveError("browser", "debug-not-ready");
	}
	let data: Buffer;
	try {
		const buffer = Buffer.alloc(4097);
		let filled = 0;
		for (;;) {
			const n = fs.readSync(fd, buffer, filled, buffer.length - filled, null);
			if (n === 0 || filled + n === buffer.length) {
				filled += n;
				break;
			}
			filled += n;
		}
		data = buffer.subarray(0, filled);
	} catch {
		throw new LiveError("browser", "invalid-active-port");
	} finally {
		fs.closeSync(fd);
	}
	if (data.length > 4096) throw new LiveError("browser", "invalid-active-port");
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
	} catch {
		throw new LiveError("browser", "invalid-active-port");
	}
	// str::lines: split on \n, drop one trailing \r per line and the empty tail.
	const lines = text.split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	const clean = lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
	const first = clean[0];
	if (first === undefined) throw new LiveError("browser", "debug-not-ready");
	if (!/^\+?[0-9]+$/.test(first) || Number(first) > 65535) throw new LiveError("browser", "invalid-active-port");
	const port = Number(first);
	const second = clean[1];
	if (second === undefined) throw new LiveError("browser", "debug-not-ready");
	if (
		port === 0 ||
		clean.slice(2).some((s) => s !== "") ||
		!second.startsWith("/devtools/browser/") ||
		!opaque(second.slice("/devtools/browser/".length))
	) {
		throw new LiveError("browser", "invalid-active-port");
	}
	return { port, path: second };
}

/** Port of `debug_url`: the exact `ws://127.0.0.1:<port><path>` endpoint of the owned browser. */
export function debugUrl(value: string, port: number, path: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new LiveError("browser", "invalid-debug-endpoint");
	}
	if (
		url.protocol !== "ws:" ||
		url.hostname !== "127.0.0.1" ||
		url.port !== String(port) ||
		url.pathname !== path ||
		url.href.includes("?") ||
		url.href.includes("#") ||
		url.username !== "" ||
		url.password !== ""
	) {
		throw new LiveError("browser", "invalid-debug-endpoint");
	}
	return url;
}

/** `/json/version` of the owned browser: no redirects, no proxy, 64 KiB cap. */
export async function discover(port: number, path: string, waitMs: number): Promise<URL> {
	const agent = new Agent();
	try {
		let bytes: Buffer;
		try {
			const response = await request(`http://127.0.0.1:${port}/json/version`, {
				method: "GET",
				dispatcher: agent,
				signal: AbortSignal.timeout(Math.max(1, Math.ceil(waitMs))),
			});
			if (response.statusCode !== 200) {
				response.body.destroy();
				throw new LiveError("browser", "discovery-status");
			}
			const parts: Buffer[] = [];
			let size = 0;
			for await (const chunk of response.body) {
				const part = Buffer.from(chunk as Uint8Array);
				if (size + part.length > 65536) {
					response.body.destroy();
					throw new LiveError("browser", "discovery-limit");
				}
				size += part.length;
				parts.push(part);
			}
			bytes = Buffer.concat(parts);
		} catch (error) {
			if (error instanceof LiveError) throw error;
			throw new LiveError("browser", "discovery-failed");
		}
		// serde_json::from_slice: invalid UTF-8 is a parse failure, not replacement characters.
		let value: unknown;
		try {
			const body = strictUtf8(bytes);
			if (body === null) throw new Error("invalid utf-8");
			value = JSON.parse(body);
		} catch {
			throw new LiveError("browser", "discovery-json");
		}
		const ws = jget(value, "webSocketDebuggerUrl");
		if (typeof ws !== "string") throw new LiveError("browser", "discovery-json");
		return debugUrl(ws, port, path);
	} finally {
		await agent.destroy().catch(() => {});
	}
}

/** Port of `executable`: an explicit path, else the first of the usual names found on `pathVar`. */
export function findBrowserExecutable(options: BrowserOptions, pathVar: string | undefined = process.env.PATH): string {
	if (options.executable !== undefined) return options.executable;
	if (pathVar === undefined) throw new LiveError("browser", "browser-not-found");
	for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
		for (const directory of pathVar.split(nodePath.delimiter)) {
			const candidate = nodePath.join(directory, name);
			try {
				if (fs.statSync(candidate).isFile()) return candidate;
			} catch {
				// not here
			}
		}
	}
	throw new LiveError("browser", "browser-not-found");
}

/** The launch contract: `TMPDIR` is the profile, flags are exactly these. */
export function launchSpec(
	executable: string,
	profile: string,
	extraEnv: NodeJS.ProcessEnv = {},
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
	return {
		command: executable,
		args: [
			`--user-data-dir=${profile}`,
			"--remote-debugging-address=127.0.0.1",
			"--remote-debugging-port=0",
			"--no-first-run",
			"--no-default-browser-check",
			"about:blank",
		],
		env: { ...process.env, TMPDIR: profile, ...extraEnv },
	};
}

/** The browser child. Liveness comes from the `exit` event, so waits never poll. */
export class BrowserChild {
	private readonly process: ChildProcess;
	private exited: boolean;
	private waiters: (() => void)[] = [];

	constructor(child: ChildProcess) {
		this.process = child;
		this.exited = child.exitCode !== null || child.signalCode !== null;
		child.on("error", () => {});
		child.once("exit", () => {
			this.exited = true;
			for (const w of this.waiters.splice(0)) w();
		});
	}

	get pid(): number | undefined {
		return this.process.pid;
	}

	get running(): boolean {
		return !this.exited && this.process.exitCode === null && this.process.signalCode === null;
	}

	/** True when the child exited within `ms`. */
	async waitExit(ms: number): Promise<boolean> {
		if (!this.running) return true;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, ms);
			this.waiters.push(() => {
				clearTimeout(timer);
				resolve();
			});
		});
		return !this.running;
	}

	kill(): boolean {
		return this.process.kill("SIGKILL");
	}
}

/** Spawns the browser as Rust does: stdio closed, profile as `TMPDIR`. `browser-start-failed` when it cannot start. */
export function spawnBrowser(executable: string, profile: string, extraEnv: NodeJS.ProcessEnv = {}): BrowserChild {
	const spec = launchSpec(executable, profile, extraEnv);
	let child: ChildProcess;
	try {
		child = spawn(spec.command, spec.args, { env: spec.env, stdio: "ignore" });
	} catch {
		throw new LiveError("browser", "browser-start-failed");
	}
	child.on("error", () => {});
	if (child.pid === undefined) throw new LiveError("browser", "browser-start-failed");
	return new BrowserChild(child);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Port of `BrowserSession`: a dedicated Chrome the user signs in with, read through CDP. There is no `Drop`;
 * callers run `cleanup()` (or `dispose()`) in `try/finally`. A session that cannot confirm shutdown keeps its profile.
 */
export class BrowserSession {
	private child: BrowserChild | null;
	private readonly profile: OwnedStage;
	private cdp: Cdp | null = null;
	private session: string | null = null;
	private dropNotice = true;
	private readonly timings: BrowserTimings;

	private constructor(profile: OwnedStage, child: BrowserChild, timings: BrowserTimings) {
		profile.retain();
		this.profile = profile;
		this.child = child;
		this.timings = timings;
	}

	/** Starts Chrome and waits for the user to sign in (10 minutes). */
	static async login(
		options: BrowserOptions,
		sink: Sink = consoleSink,
		timings: Partial<BrowserTimings> = {},
		pathVar?: string,
	): Promise<BrowserSession> {
		validStart(options.startUrl);
		const all = { ...DEFAULT_TIMINGS, ...timings };
		const executable = pathVar === undefined ? findBrowserExecutable(options) : findBrowserExecutable(options, pathVar);
		const profile = OwnedStage.create(os.tmpdir());
		let child: BrowserChild;
		try {
			child = spawnBrowser(executable, profile.root);
		} catch (error) {
			profile.dispose();
			throw error;
		}
		return BrowserSession.withNotice(options, profile, child, all.login, sink, all);
	}

	/** Test hook (`from_child`): adopts an already spawned child, no notice. */
	static fromChild(
		options: BrowserOptions,
		profile: OwnedStage,
		child: BrowserChild,
		loginWait: number,
		sink: Sink = consoleSink,
		timings: Partial<BrowserTimings> = {},
	): Promise<BrowserSession> {
		return new BrowserSession(profile, child, { ...DEFAULT_TIMINGS, ...timings }).finishLogin(options, loginWait, sink);
	}

	static async withNotice(
		options: BrowserOptions,
		profile: OwnedStage,
		child: BrowserChild,
		loginWait: number,
		sink: Sink,
		timings: Partial<BrowserTimings> = {},
	): Promise<BrowserSession> {
		const browser = new BrowserSession(profile, child, { ...DEFAULT_TIMINGS, ...timings });
		try {
			sink.notice("login-notice", "Complete VUT SSO/MFA in the dedicated Chrome window. Close the window to cancel.");
		} catch {
			await browser.dispose();
			throw new LiveError("browser", "waiting-output-failed");
		}
		return browser.finishLogin(options, loginWait, sink);
	}

	/** The caller surfaced cleanup failures itself; `dispose` must not print them again. */
	failuresReported(): void {
		this.dropNotice = false;
	}

	private async finishLogin(options: BrowserOptions, loginWait: number, sink: Sink): Promise<BrowserSession> {
		try {
			await this.initialize(options, loginWait, sink);
		} catch (error) {
			try {
				await this.cleanup();
			} catch (cleanup) {
				sink.warning(
					"browser-cleanup-failed",
					`${errorText(cleanup)}; recover owned browser profile at ${this.profile.root}`,
				);
			}
			throw error;
		}
		return this;
	}

	private ensureRunning(): BrowserChild {
		if (this.child === null || !this.child.running) throw new LiveError("browser", "browser-closed");
		return this.child;
	}

	private async initialize(options: BrowserOptions, loginWait: number, sink: Sink): Promise<void> {
		const t = this.timings;
		const startup = now() + Math.min(t.startup, loginWait);
		let endpoint: { port: number; path: string };
		for (;;) {
			this.ensureRunning();
			if (sink.cancelled()) throw LiveError.cancelled();
			if (now() >= startup) throw new LiveError("browser", "startup-timeout");
			try {
				endpoint = activePort(this.profile.root);
				break;
			} catch (error) {
				if (error instanceof LiveError && error.code === "debug-not-ready") await sleep(t.startupPoll);
				else throw error;
			}
		}
		const left = () => {
			const r = startup - now();
			if (r <= 0) throw new LiveError("browser", "startup-timeout");
			return r;
		};
		const ws = await discover(endpoint.port, endpoint.path, left());
		const cdp = await Cdp.connect(ws, left(), t.operation);
		let session: string;
		try {
			const target = await cdp.call("Target.createTarget", { url: options.startUrl.href });
			const targetId = target.targetId;
			if (typeof targetId !== "string" || !opaque(targetId)) throw new LiveError("browser", "invalid-target-id");
			const attached = await cdp.call("Target.attachToTarget", { targetId, flatten: true });
			const sessionId = attached.sessionId;
			if (typeof sessionId !== "string" || !opaque(sessionId)) throw new LiveError("browser", "invalid-session-id");
			session = sessionId;
		} catch (error) {
			cdp.close();
			throw error;
		}
		this.cdp = cdp;
		this.session = session;
		let expected = "#customfrontpage";
		try {
			expected = `body.course-${courseTarget(options.startUrl.href).courseId} .course-content [data-for=section]`;
		} catch {
			// the front page
		}
		const expression = `location.origin === '${MOODLE}' ? ({ready: !!document.querySelector('${expected}'), denied: !!document.querySelector('.errorbox, body#page-error')}) : ({ready:false,denied:false})`;
		const deadline = now() + loginWait;
		for (;;) {
			this.ensureRunning();
			if (sink.cancelled()) throw LiveError.cancelled();
			const remaining = deadline - now();
			if (remaining <= 0) throw new LiveError("browser", "login-timeout");
			cdp.timeout = Math.min(t.operation, remaining);
			let response: Record<string, unknown>;
			try {
				response = await cdp.call("Runtime.evaluate", { expression, returnByValue: true }, session);
			} catch (error) {
				if (error instanceof LiveError && error.code === "context-changing") {
					await sleep(t.contextRetry);
					continue;
				}
				// The call's deadline is capped at the login deadline; Node replies slowly enough to lose that race,
				// which Rust's sub-millisecond replies never do, so report the login timeout Rust users see.
				if (error instanceof LiveError && error.code === "cdp-timeout" && deadline - now() <= 0) {
					throw new LiveError("browser", "login-timeout");
				}
				throw error;
			}
			const values = jget(jget(response, "result"), "value");
			const ready = jget(values, "ready");
			const denied = jget(values, "denied");
			if (typeof ready !== "boolean" || typeof denied !== "boolean") {
				throw new LiveError("browser", "invalid-readiness-result");
			}
			if (denied) throw new LiveError("browser", "course-denied");
			if (ready) {
				cdp.timeout = t.operation;
				return;
			}
			await sleep(Math.min(t.poll, remaining));
		}
	}

	get profilePath(): string {
		return this.profile.root;
	}

	/** Moodle cookies of the owned tab, validated and filtered to `urls`. */
	async cookiesFor(urls: readonly URL[]): Promise<CookieJar> {
		validateCookieUrls(urls, MOODLE);
		this.ensureRunning();
		if (this.session === null) throw new LiveError("browser", "missing-session");
		if (this.cdp === null) throw new LiveError("browser", "browser-closed");
		const response = await this.cdp.call("Network.getCookies", { urls: urls.map((u) => u.href) }, this.session);
		if (!Object.hasOwn(response, "cookies")) throw new LiveError("cookies", "invalid-response");
		return cookieJar(response.cookies, urls, Date.now() / 1000);
	}

	/**
	 * Signs the owned tab in to the FIT website (reusing the VUT SSO session) and returns its cookies.
	 * Callers treat any error as "no FIT files", never as an import failure.
	 */
	fitCookies(sink: Sink = consoleSink): Promise<CookieJar> {
		return this.fitCookiesWithin(this.timings.fitLogin, sink);
	}

	async fitCookiesWithin(wait: number, sink: Sink = consoleSink): Promise<CookieJar> {
		try {
			return await this.fitLogin(wait, sink);
		} finally {
			if (this.cdp !== null) this.cdp.timeout = this.timings.operation;
		}
	}

	private async fitLogin(wait: number, sink: Sink): Promise<CookieJar> {
		const t = this.timings;
		this.ensureRunning();
		const session = this.session;
		if (session === null) throw new LiveError("browser", "missing-session");
		const cdp = this.cdp;
		if (cdp === null) throw new LiveError("browser", "browser-closed");
		const deadline = now() + wait;
		await cdp.call("Page.navigate", { url: FIT_LOGIN_URL }, session);
		const expression = `location.origin === '${FIT}' && !location.pathname.startsWith('/login/')`;
		for (;;) {
			this.ensureRunning();
			if (sink.cancelled()) throw LiveError.cancelled();
			const remaining = deadline - now();
			if (remaining <= 0) throw new LiveError("browser", "fit-login-timeout");
			cdp.timeout = Math.min(t.operation, remaining);
			let response: Record<string, unknown>;
			try {
				response = await cdp.call("Runtime.evaluate", { expression, returnByValue: true }, session);
			} catch (error) {
				if (error instanceof LiveError && error.code === "context-changing") {
					await sleep(Math.min(t.contextRetry, remaining));
					continue;
				}
				if (error instanceof LiveError && error.code === "cdp-timeout" && deadline - now() <= 0) {
					throw new LiveError("browser", "fit-login-timeout");
				}
				throw error;
			}
			const done = jget(jget(response, "result"), "value");
			if (typeof done !== "boolean") throw new LiveError("browser", "invalid-readiness-result");
			if (done) break;
			await sleep(Math.min(t.poll, remaining));
		}
		const root = new URL(`${FIT}/`);
		cdp.timeout = t.operation;
		const response = await cdp.call("Network.getCookies", { urls: [root.href] }, session);
		if (!Object.hasOwn(response, "cookies")) throw new LiveError("cookies", "invalid-response");
		const jar = fitCookieJar(response.cookies, Date.now() / 1000);
		if (jar.getCookieStringSync(root.href) === "") throw new LiveError("cookies", "missing-fit-cookies");
		return jar;
	}

	/**
	 * Browser.close (1 s), wait for exit (1 s), kill, wait (3 s), remove the profile. Idempotent. When shutdown
	 * cannot be confirmed the error is thrown and the profile stays for recovery.
	 */
	async cleanup(): Promise<void> {
		const t = this.timings;
		if (this.cdp !== null) {
			const cdp = this.cdp;
			this.cdp = null;
			cdp.timeout = t.browserClose;
			await cdp.call("Browser.close", {}).catch(() => {});
			cdp.close();
		}
		const child = this.child;
		if (child !== null && !(await child.waitExit(t.gracefulExit))) {
			if (!child.kill() && child.running) throw new LiveError("cleanup", "browser-kill-failed");
			if (!(await child.waitExit(t.killWait))) throw new LiveError("cleanup", "browser-wait-failed");
		}
		this.child = null;
		this.session = null;
		this.profile.cleanup();
	}

	/** What `Drop` does: clean up, and warn on the console when that fails (unless `failuresReported`). */
	async dispose(sink: Sink = consoleSink): Promise<void> {
		try {
			await this.cleanup();
		} catch (error) {
			if (this.dropNotice) {
				sink.warning(
					"browser-cleanup-failed",
					`${errorText(error)}; recover owned browser profile at ${this.profile.root}`,
				);
			}
		}
	}
}
