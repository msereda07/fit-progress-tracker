import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
	activePort,
	BrowserSession,
	type BrowserTimings,
	Cdp,
	cookieJar,
	debugUrl,
	FIT_LOGIN_URL,
	LiveError,
	OwnedStage,
	type Sink,
	spawnBrowser,
} from "../src/net";
import { answer, cookie, CdpServer, FAKE_BROWSER, onCleanup, runCleanups, stage } from "./net-helpers";

afterEach(runCleanups);

/** Short injected real-time limits; the logic under test is unchanged. */
const FAST: Partial<BrowserTimings> = { poll: 20, contextRetry: 10, startupPoll: 10, gracefulExit: 100, browserClose: 500 };
const COURSE = new URL("https://moodle.vut.cz/course/view.php?id=302503");
const silent: Sink = { notice() {}, warning() {}, cancelled: () => false };

async function codeOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(LiveError);
		return (error as LiveError).code;
	}
	throw new Error("expected a LiveError");
}

describe("src/import/browser.rs tests", () => {
	it("should_match_cdp_id_and_session_while_tolerating_events_and_ping", async () => {
		const server = await CdpServer.start((request) => {
			expect(request.sessionId).toBe("owned-session");
			return [
				{ ping: Buffer.from([1]) },
				{ text: JSON.stringify({ method: "Runtime.fixture", sessionId: "other" }) },
				answer(request, { ok: true }),
			];
		});
		const cdp = await Cdp.connect(server.url(), 1000);
		const result = await cdp.call("Network.getCookies", {}, "owned-session");
		expect(result.ok).toBe(true);
		cdp.close();
	});

	it("should_refuse_wrong_ids_sessions_malformed_and_remote_errors_without_leaks", async () => {
		const expected = {
			id: "unexpected-cdp-response",
			session: "wrong-cdp-session",
			json: "invalid-cdp-json",
			error: "cdp-error",
		} as const;
		for (const kind of ["id", "session", "json", "error"] as const) {
			const server = await CdpServer.start((request) => {
				const text =
					kind === "id"
						? JSON.stringify({ id: 999, result: {} })
						: kind === "session"
							? JSON.stringify({ id: request.id, sessionId: "wrong", result: {} })
							: kind === "error"
								? JSON.stringify({ id: request.id, sessionId: "owned", error: { message: "secret-cookie-data", code: -1 } })
								: "not JSON secret-cookie-data";
				return [{ text }];
			});
			const cdp = await Cdp.connect(server.url(), 1000);
			let failure: unknown;
			try {
				await cdp.call("test", {}, "owned");
			} catch (error) {
				failure = error;
			}
			expect(failure, kind).toBeInstanceOf(LiveError);
			expect((failure as LiveError).code, kind).toBe(expected[kind]);
			expect((failure as LiveError).message, kind).toBe(`browser: ${expected[kind]}`);
			expect((failure as LiveError).message).not.toContain("secret");
			cdp.close();
		}
	});

	it("should_bound_unrelated_event_flood_and_empty_response_wait", async () => {
		for (const flood of [false, true]) {
			const server = await CdpServer.start(() =>
				flood ? Array.from({ length: 257 }, () => ({ text: '{"method":"Runtime.fixture"}' })) : [],
			);
			const cdp = await Cdp.connect(server.url(), 1000);
			// The flood must be read in full to hit the event limit, so only the silent case gets a short timeout.
			cdp.timeout = flood ? 10_000 : 80;
			expect(await codeOf(cdp.call("test", {}))).toBe(flood ? "cdp-event-limit" : "cdp-timeout");
			cdp.close();
		}
	});

	it("should_reject_debug_endpoint_host_port_path_and_query_mismatches", () => {
		const path = "/devtools/browser/owned";
		debugUrl("ws://127.0.0.1:9234/devtools/browser/owned", 9234, path);
		for (const url of [
			"ws://localhost:9234/devtools/browser/owned",
			"ws://127.0.0.1:9235/devtools/browser/owned",
			"ws://127.0.0.1:9234/devtools/browser/other",
			"ws://127.0.0.1:9234/devtools/browser/owned?token=secret",
			"ws://user@127.0.0.1:9234/devtools/browser/owned",
		]) {
			expect(() => debugUrl(url, 9234, path), url).toThrow();
		}
		const profile = stage();
		fs.writeFileSync(`${profile.root}/DevToolsActivePort`, "9234\n/devtools/browser/owned\n");
		expect(activePort(profile.root)).toEqual({ port: 9234, path });
		fs.writeFileSync(`${profile.root}/DevToolsActivePort`, "0\n/devtools/browser/owned\n");
		expect(() => activePort(profile.root)).toThrow();
		profile.cleanup();
	});

	it("should_filter_cookie_domains_paths_expiry_partition_and_attributes", () => {
		const url = new URL("https://moodle.vut.cz/course/view.php?id=302503");
		const expired = cookie("expired", "moodle.vut.cz", "/");
		expired.session = false;
		expired.expires = 999;
		const partition = cookie("partition", "moodle.vut.cz", "/");
		partition.partitionKey = { topLevelSite: "https://moodle.vut.cz" };
		const cookies = [
			cookie("session", "moodle.vut.cz", "/"),
			cookie("sso", ".vut.cz", "/"),
			cookie("scope", "moodle.vut.cz", "/mod/"),
			expired,
			partition,
		];
		const jar = cookieJar(cookies, [url], 1000);
		expect(jar.getCookieStringSync(url.href)).toBe("session=fixture-only");
		expect(jar.getCookieStringSync("https://id.vut.cz/")).toBe("");
		expect(jar.getCookieStringSync("http://moodle.vut.cz/")).toBe("");
		for (const key of ["name", "value", "path"]) {
			const bad = cookie("session", "moodle.vut.cz", "/");
			bad[key] = "evil\r\nCookie: bad";
			let error: LiveError | undefined;
			try {
				cookieJar([bad], [url], 1000);
			} catch (e) {
				error = e as LiveError;
			}
			expect(error?.code, key).toBe("invalid-cookie");
			expect(error?.message).not.toContain("evil");
		}
		expect(() => cookieJar([cookie("sso", ".vut.cz", "/")], [url], 1000)).toThrow();
	});

	it("should_route_owned_child_session_and_cleanup_on_success_timeout_or_close", async () => {
		const utility = stage();
		for (const behavior of ["ready", "timeout", "closed"]) {
			const server = await CdpServer.start((request) => {
				let result: unknown;
				switch (request.method) {
					case "Target.createTarget":
						expect(request.params.url).toBe("https://moodle.vut.cz/course/view.php?id=302503");
						expect(request.sessionId).toBeUndefined();
						result = { targetId: "target" };
						break;
					case "Target.attachToTarget":
						expect(request.params.targetId).toBe("target");
						expect(request.params.flatten).toBe(true);
						result = { sessionId: "owned-session" };
						break;
					case "Runtime.evaluate": {
						expect(request.sessionId).toBe("owned-session");
						const expression: string = request.params.expression;
						expect(expression).toContain("location.origin");
						expect(expression).not.toContain("outerHTML");
						expect(expression).not.toContain("password");
						result = { result: { value: { ready: behavior === "ready", denied: false } } };
						break;
					}
					case "Network.getCookies":
						expect(request.sessionId).toBe("owned-session");
						expect(request.params.urls.length).toBe(1);
						result = { cookies: [cookie("session", "moodle.vut.cz", "/")] };
						break;
					case "Browser.close":
						result = {};
						break;
					default:
						throw new Error(`unexpected fixture method ${request.method}`);
				}
				return [answer(request, result)];
			});
			const profile = OwnedStage.create(utility.root);
			const root = profile.root;
			expect(fs.statSync(root).mode & 0o777).toBe(0o700);
			const options = { executable: FAKE_BROWSER, startUrl: COURSE };
			const child = spawnBrowser(FAKE_BROWSER, root, {
				FPT_FAKE_PORT: String(server.port),
				...(behavior === "closed" ? { FPT_FAKE_EXIT: "1" } : {}),
			});
			const login = BrowserSession.fromChild(options, profile, child, behavior === "timeout" ? 1500 : 5000, silent, FAST);
			if (behavior === "ready") {
				const browser = await login;
				const jar = await browser.cookiesFor([COURSE]);
				expect(jar.getCookieStringSync("https://moodle.vut.cz/")).not.toBe("");
				await browser.cleanup();
				await browser.cleanup();
			} else {
				expect(await codeOf(login)).toBe(behavior === "closed" ? "browser-closed" : "login-timeout");
			}
			expect(fs.existsSync(root)).toBe(false);
		}
	});

	/** Runs `check` against a logged-in fake browser whose FIT sign-in page reports `fitDone`; returns every CDP call seen. */
	async function withFitBrowser(
		fitDone: boolean,
		check: (browser: BrowserSession) => Promise<void>,
	): Promise<{ method: string; params: any }[]> {
		const utility = stage();
		const seen: { method: string; params: any }[] = [];
		const server = await CdpServer.start((request) => {
			const fitExpression = typeof request.params?.expression === "string" && request.params.expression.includes("fit.vut.cz");
			seen.push({ method: request.method, params: request.params });
			let result: unknown;
			switch (request.method) {
				case "Target.createTarget":
					result = { targetId: "target" };
					break;
				case "Target.attachToTarget":
					result = { sessionId: "owned-session" };
					break;
				case "Runtime.evaluate":
					result = fitExpression
						? { result: { value: fitDone } }
						: { result: { value: { ready: true, denied: false } } };
					break;
				case "Page.navigate":
					expect(request.sessionId).toBe("owned-session");
					result = { frameId: "frame" };
					break;
				case "Network.getCookies":
					expect(request.sessionId).toBe("owned-session");
					result = {
						cookies: [
							cookie("fit-sid", "www.fit.vut.cz", "/"),
							cookie("fit-scoped", "www.fit.vut.cz", "/private/"),
							cookie("moodle-sid", "moodle.vut.cz", "/"),
						],
					};
					break;
				case "Browser.close":
					result = {};
					break;
				default:
					throw new Error(`unexpected fixture method ${request.method}`);
			}
			return [answer(request, result)];
		});
		const profile = OwnedStage.create(utility.root);
		const root = profile.root;
		const child = spawnBrowser(FAKE_BROWSER, root, { FPT_FAKE_PORT: String(server.port) });
		const browser = await BrowserSession.fromChild({ executable: FAKE_BROWSER, startUrl: COURSE }, profile, child, 5000, silent, FAST);
		await check(browser);
		await browser.cleanup();
		expect(fs.existsSync(root)).toBe(false);
		return seen;
	}

	it("should_read_fit_cookies_after_the_tab_signs_in_to_the_fit_website", async () => {
		const seen = await withFitBrowser(true, async (browser) => {
			const jar = await browser.fitCookiesWithin(5000, silent);
			// Only the `/`-scoped FIT cookie is kept; Moodle and sub-path cookies are not.
			expect(jar.getCookieStringSync("https://www.fit.vut.cz/")).toBe("fit-sid=fixture-only");
			expect(jar.getCookieStringSync("https://moodle.vut.cz/")).toBe("");
		});
		const navigations = seen.filter((s) => s.method === "Page.navigate");
		expect(navigations.length).toBe(1);
		expect(navigations[0]?.params.url).toBe(FIT_LOGIN_URL);
		const reads = seen.filter((s) => s.method === "Network.getCookies" && s.params.urls[0] === "https://www.fit.vut.cz/");
		expect(reads.length).toBe(1);
		expect(reads[0]?.params.urls.length).toBe(1);
	});

	it("should_time_out_the_fit_sign_in_without_reading_cookies", async () => {
		const seen = await withFitBrowser(false, async (browser) => {
			expect(await codeOf(browser.fitCookiesWithin(300, silent))).toBe("fit-login-timeout");
			// The Moodle cookie path still works on the same session afterwards.
			await browser.cookiesFor([COURSE]);
		});
		expect(seen.some((s) => s.method === "Page.navigate")).toBe(true);
		expect(seen.some((s) => s.method === "Network.getCookies" && s.params.urls[0] === "https://www.fit.vut.cz/")).toBe(false);
	});

	it("should_bound_trickled_continuation_frames_by_absolute_deadline", async () => {
		const server = http.createServer();
		const wss = new WebSocketServer({ server });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as net.AddressInfo).port;
		onCleanup(async () => {
			for (const c of wss.clients) c.terminate();
			await new Promise<void>((resolve) => wss.close(() => resolve()));
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		});
		wss.on("connection", (socket, req) => {
			socket.once("message", () => {
				const tcp = req.socket;
				// A text frame without FIN, then one-byte continuation frames, then the final one.
				tcp.write(Buffer.from([0x01, 1, 0x7b]));
				let sent = 0;
				const pace = setInterval(() => {
					if (tcp.destroyed || sent === 20) {
						clearInterval(pace);
						if (!tcp.destroyed) tcp.write(Buffer.from([0x80, 1, 0x7d]));
						return;
					}
					sent++;
					tcp.write(Buffer.from([0x00, 1, 0x20]));
				}, 15);
				tcp.once("close", () => clearInterval(pace));
			});
		});
		const cdp = await Cdp.connect(new URL(`ws://127.0.0.1:${port}/devtools/browser/fixture`), 1000);
		cdp.timeout = 80;
		// Had the trickle been read to the end it would complete a frame without id or method: a different code.
		const code = await codeOf(cdp.call("test", {}));
		cdp.close();
		expect(code).toBe("cdp-timeout");
	});

	it("should_stop_owned_child_before_profile_removal_when_waiting_output_fails", async () => {
		const utility = stage();
		const profile = OwnedStage.create(utility.root);
		const root = profile.root;
		const child = spawnBrowser(FAKE_BROWSER, root, { FPT_FAKE_PORT: "1" });
		const pid = child.pid as number;
		const broken: Sink = {
			notice() {
				throw new Error("broken pipe");
			},
			warning() {},
			cancelled: () => false,
		};
		const code = await codeOf(
			BrowserSession.withNotice({ executable: FAKE_BROWSER, startUrl: COURSE }, profile, child, 1000, broken, FAST),
		);
		expect(code).toBe("waiting-output-failed");
		expect(fs.existsSync(root)).toBe(false);
		if (process.platform === "linux") expect(fs.existsSync(`/proc/${pid}`)).toBe(false);
	});

	it("should_retain_owned_profile_on_field_drop_while_shutdown_is_unconfirmed", async () => {
		const utility = stage();
		const profile = OwnedStage.create(utility.root);
		const root = profile.root;
		profile.retain();
		const child = spawnBrowser(FAKE_BROWSER, root, { FPT_FAKE_PORT: "1" });
		expect(child.running).toBe(true);
		// This is the field-destruction path after shutdown cannot be confirmed.
		profile.dispose();
		expect(fs.statSync(root).isDirectory()).toBe(true);
		child.kill();
		expect(await child.waitExit(5000)).toBe(true);
		fs.rmSync(root, { recursive: true });
		expect(os.tmpdir()).toBeTruthy();
	});
});
