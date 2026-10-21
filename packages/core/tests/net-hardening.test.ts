import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { CookieJar } from "tough-cookie";
import { afterEach, describe, expect, it } from "vitest";
import * as net from "../src/net";
import { discover, LiveError, MoodleSession, publicIp, validatePublicAddresses } from "../src/net";
import { fixture, onCleanup, reply, runCleanups, Server, session } from "./net-helpers";

afterEach(runCleanups);

async function codeOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(LiveError);
		return (error as LiveError).code;
	}
	return "ok";
}

describe("publicIp (stricter than the Rust guard on translation and legacy ranges)", () => {
	const cases: [string, boolean][] = [
		// public
		["8.8.8.8", true],
		["1.1.1.1", true],
		["2606:4700:4700::1111", true],
		["64:ff9b::808:808", true],
		["2002:808:808::1", true],
		["::ffff:8.8.8.8", true],
		// private IPv4 and the forms that embed them
		["127.0.0.1", false],
		["10.0.0.1", false],
		["169.254.169.254", false],
		["100.64.0.1", false],
		["::1", false],
		["fc00::1", false],
		["fe80::1", false],
		["2001:db8::1", false],
		["::ffff:127.0.0.1", false],
		["::127.0.0.1", false],
		// NAT64 (64:ff9b::/96) with a non-public embedded address
		["64:ff9b::7f00:1", false],
		["64:ff9b::a9fe:a9fe", false],
		["64:ff9b::a00:1", false],
		["64:ff9b::127.0.0.1", false],
		// 6to4 (2002::/16) with a non-public embedded address
		["2002:a00:1::1", false],
		["2002:7f00:1::1", false],
		["2002:a9fe:a9fe::1", false],
		// deprecated site-local and discard-only
		["fec0::1", false],
		["feff::1", false],
		["100::1", false],
		["100::ffff", false],
	];

	it.each(cases)("%s -> %s", (ip, expected) => {
		expect(publicIp(ip)).toBe(expected);
	});

	it("refuses a whole address set when any member is non-public", () => {
		expect(() => validatePublicAddresses(["8.8.8.8", "64:ff9b::7f00:1"])).toThrow(/^http: non-public-address$/);
		expect(() => validatePublicAddresses(["8.8.8.8", "2606:4700:4700::1111"])).not.toThrow();
	});
});

describe("duplicate Location headers", () => {
	it("follows the first Location value like the Rust HeaderMap::get", async () => {
		const server = await Server.start([
			reply(302, "Location: /ok\r\nLocation: /bad\r\n", "", true),
			reply(200, "Content-Type: text/html\r\n", fixture("ial-course.html"), true),
		]);
		const page = await session(server).page(server.url("/start"));
		expect(page.sourceUrl).toBe(server.url("/ok").href);
		expect(server.requests.length).toBe(2);
		expect(server.requests[1]).toMatch(/^get \/ok /);
	});
});

describe("discovery body", () => {
	/** Serves `/json/version` with `tail` embedded in a JSON string and reports how `discover` ends. */
	async function discovery(tail: Buffer): Promise<string> {
		let port = 0;
		const server = http.createServer((_request, response) => {
			const payload = Buffer.concat([
				Buffer.from(`{"webSocketDebuggerUrl":"ws://127.0.0.1:${port}/devtools/browser/fixture","x":"`),
				tail,
				Buffer.from('"}'),
			]);
			response.writeHead(200, { "Content-Type": "application/json", "Content-Length": payload.length }).end(payload);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		onCleanup(async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		});
		port = (server.address() as AddressInfo).port;
		return codeOf(discover(port, "/devtools/browser/fixture", 5000));
	}

	it("accepts valid UTF-8", async () => {
		expect(await discovery(Buffer.from("caf\u00e9", "utf8"))).toBe("ok");
	});

	it("rejects invalid UTF-8 with discovery-json like serde_json::from_slice", async () => {
		expect(await discovery(Buffer.from([0xff, 0xfe]))).toBe("discovery-json");
	});
});

describe("test hooks stay out of production", () => {
	it("does not export the internal session factory from the package surface", () => {
		expect(Object.keys(net)).not.toContain("testSession");
		expect(Object.keys(net)).toContain("MoodleSession");
	});

	it("ignores origin, lookup and fixture overrides smuggled into the public constructor", async () => {
		const server = await Server.start([reply(200, "Content-Type: text/html\r\n", "<html></html>", true)]);
		let looked = 0;
		const smuggled = {
			origin: server.url("/").href,
			fitOrigin: server.url("/").href,
			lookup: async () => {
				looked += 1;
				return ["8.8.8.8"];
			},
			fixturePublic: () => true,
			fixturePublicPort: server.port,
		};
		const s = new MoodleSession(new CookieJar(), smuggled as never);
		expect(s.isMoodle(server.url("/"))).toBe(false);
		expect(await codeOf(s.page(server.url("/")))).toBe("foreign-page-origin");
		expect(await codeOf(s.publicPage(server.url("/")))).toBe("non-public-address");
		expect(looked).toBe(0);
		expect(server.requests.length).toBe(0);
	});

	it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rejects the deadline %s", (value) => {
		for (const key of ["connect", "dns", "headers", "idle", "total"] as const) {
			expect(() => new MoodleSession(new CookieJar(), { deadlines: { [key]: value } })).toThrow(
				/^options: invalid-deadline$/,
			);
		}
	});

	it("keeps injectable positive deadlines", () => {
		const s = new MoodleSession(new CookieJar(), { deadlines: { total: 1, idle: 0.5 } });
		expect(s.deadlines.total).toBe(1);
		expect(s.deadlines.idle).toBe(0.5);
		expect(s.deadlines.headers).toBe(net.DEFAULT_DEADLINES.headers);
	});
});

describe("DNS pinning without the fixture exemption", () => {
	it("refuses a host that resolves to a loopback address before any request is made", async () => {
		const moodle = await Server.start([]);
		const target = await Server.start([reply(200, "Content-Type: text/html\r\n", "<html></html>", true)]);
		const asked: string[] = [];
		const s = session(moodle, undefined, {
			lookup: async (host) => {
				asked.push(host);
				return ["127.0.0.1"];
			},
		});
		const url = new URL(`http://rebind.example.test:${target.port}/`);
		expect(await codeOf(s.publicPage(url))).toBe("non-public-address");
		expect(asked).toEqual(["rebind.example.test"]);
		expect(target.requests.length).toBe(0);
		expect(moodle.requests.length).toBe(0);
	});

	it("refuses one non-public address among public ones", async () => {
		const moodle = await Server.start([]);
		const target = await Server.start([]);
		const s = session(moodle, undefined, { lookup: async () => ["8.8.8.8", "64:ff9b::7f00:1"] });
		const error = await s.publicPage(new URL(`http://mixed.example.test:${target.port}/`)).then(
			() => undefined,
			(e: LiveError) => e,
		);
		expect(error?.message).toBe("http: non-public-address");
		expect(target.requests.length).toBe(0);
	});

	it("reports a failing resolver as dns-failed and an empty answer as non-public-address", async () => {
		const moodle = await Server.start([]);
		const target = await Server.start([]);
		const url = new URL(`http://nowhere.example.test:${target.port}/`);
		const failing = session(moodle, undefined, {
			lookup: async () => {
				throw new Error("resolver down");
			},
		});
		const error = await failing.publicPage(url).then(
			() => undefined,
			(e: LiveError) => e,
		);
		expect(error?.message).toBe("http: dns-failed");
		expect(error?.message).not.toContain("resolver down");
		const empty = session(moodle, undefined, { lookup: async () => [] });
		expect(await codeOf(empty.publicPage(url))).toBe("non-public-address");
		expect(target.requests.length).toBe(0);
	});

	it("exempts exactly 127.0.0.1 on the one fixture port and nothing else", async () => {
		const moodle = await Server.start([]);
		const fixturePort = await Server.start([reply(200, "Content-Type: text/html\r\n", "<html>ok</html>", true)]);
		const other = await Server.start([]);
		const resolvedLoopback = async () => ["127.0.0.1"];
		const s = session(moodle, fixturePort, { lookup: resolvedLoopback });
		// A different port on 127.0.0.1 and the same port under another name both go through the guard.
		expect(await codeOf(s.publicPage(other.url("/")))).toBe("non-public-address");
		expect(await codeOf(s.publicPage(new URL(`http://localhost:${fixturePort.port}/`)))).toBe("non-public-address");
		expect(other.requests.length).toBe(0);
		expect(fixturePort.requests.length).toBe(0);
		expect((await s.publicPage(fixturePort.url("/"))).html).toContain("ok");
		expect(fixturePort.requests.length).toBe(1);
	});
});
