import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CookieJar } from "tough-cookie";
import { WebSocketServer } from "ws";
import { type MoodleSession, OwnedStage } from "../src/net";
import { testSession, type TestSessionConfig } from "../src/net/testing";

const cleanups: (() => Promise<void> | void)[] = [];

/** Registers teardown work; `runCleanups` (an `afterEach`) runs it in reverse order. */
export function onCleanup(fn: () => Promise<void> | void): void {
	cleanups.push(fn);
}

export async function runCleanups(): Promise<void> {
	let first: unknown;
	for (const fn of cleanups.splice(0).reverse()) {
		try {
			await fn();
		} catch (error) {
			first ??= error;
		}
	}
	if (first !== undefined) throw first;
}

export function timer(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const FAKE_BROWSER = path.join(REPO, "packages/harness/fixtures/fake-browser.mjs");

export function fixture(name: string): string {
	return fs.readFileSync(path.join(REPO, "tests/fixtures/moodle", name), "utf8");
}

export function stage(parent: string = os.tmpdir()): OwnedStage {
	const s = OwnedStage.create(parent);
	onCleanup(() => s.dispose());
	return s;
}

export interface Reply {
	bytes: Buffer;
	/** Pause between the header block and the body. */
	delay: number;
	/** Pause before anything is written. */
	beforeHeaders: number;
}

/** A raw HTTP/1.1 reply; an empty `bytes` closes the connection without answering. */
export function reply(status: number, headers: string, body: Buffer | string, length: boolean): Reply {
	const data = Buffer.from(body);
	const size = length ? `Content-Length: ${data.length}\r\n` : "";
	const head = Buffer.from(`HTTP/1.1 ${status} test\r\nConnection: close\r\n${headers}${size}\r\n`);
	return { bytes: Buffer.concat([head, data]), delay: 0, beforeHeaders: 0 };
}

export const silent = (): Reply => ({ bytes: Buffer.alloc(0), delay: 0, beforeHeaders: 0 });

/** Scripted raw TCP server: the n-th connection gets the n-th reply; later connections are dropped. */
export class Server {
	readonly requests: string[] = [];
	readonly port: number;
	private readonly server: net.Server;
	private readonly sockets = new Set<net.Socket>();

	private constructor(server: net.Server, port: number) {
		this.server = server;
		this.port = port;
	}

	static async start(replies: Reply[] | ((origin: string) => Reply[])): Promise<Server> {
		const queue: Reply[] = [];
		const server = net.createServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as net.AddressInfo).port;
		const self = new Server(server, port);
		queue.push(...(typeof replies === "function" ? replies(`http://127.0.0.1:${port}`) : replies));
		server.on("connection", (socket) => {
			self.sockets.add(socket);
			socket.on("close", () => self.sockets.delete(socket));
			socket.on("error", () => {});
			const next = queue.shift();
			if (next === undefined) {
				socket.destroy();
				return;
			}
			let input = Buffer.alloc(0);
			let handled = false;
			socket.on("data", (data) => {
				if (handled) return;
				input = Buffer.concat([input, data]);
				if (input.includes("\r\n\r\n")) {
					handled = true;
					self.requests.push(input.toString("latin1").toLowerCase());
					void self.respond(socket, next);
				} else if (input.length > 16384) {
					socket.destroy();
				}
			});
		});
		onCleanup(() => self.close());
		return self;
	}

	private async respond(socket: net.Socket, r: Reply): Promise<void> {
		if (r.beforeHeaders > 0) await timer(r.beforeHeaders);
		if (socket.destroyed) return;
		if (r.bytes.length === 0) {
			socket.end();
			return;
		}
		if (r.delay > 0) {
			const split = r.bytes.indexOf("\r\n\r\n") + 4;
			socket.write(r.bytes.subarray(0, split));
			await timer(r.delay);
			if (socket.destroyed) return;
			socket.end(r.bytes.subarray(split));
		} else {
			socket.end(r.bytes);
		}
	}

	url(p: string): URL {
		return new URL(`http://127.0.0.1:${this.port}${p}`);
	}

	async close(): Promise<void> {
		for (const s of this.sockets) s.destroy();
		await new Promise<void>((resolve) => this.server.close(() => resolve()));
	}
}

/**
 * A session whose Moodle origin is `server` and which holds the fixture cookie `session=fixture-only`. `pub` is the
 * one 127.0.0.1 port that skips the public-IP guard. Tests of idle timeouts pass their own short `idle`.
 */
export function session(server: Server, pub?: Server, extra: Partial<Omit<TestSessionConfig, "origin">> = {}): MoodleSession {
	const jar = new CookieJar();
	jar.setCookieSync("session=fixture-only; Path=/", server.url("/").href);
	return testSession(jar, {
		origin: server.url("/").href,
		fixturePublicPort: pub?.port,
		...extra,
		deadlines: { headers: 500, idle: 1000, total: 2000, ...extra.deadlines },
	});
}

export function file(url: URL): { source: { id: string; url: string }; ownerId: string; label: string } {
	return { source: { id: "fixture:file:1", url: url.href }, ownerId: "fixture:course:1", label: "fixture" };
}

export type CdpMessage = { text: string } | { ping: Buffer };

/** Fake CDP endpoint: serves `/json/version` and answers each request with the handler's messages. */
export class CdpServer {
	readonly port: number;
	readonly errors: unknown[] = [];
	private readonly http: http.Server;
	private readonly wss: WebSocketServer;

	private constructor(server: http.Server, wss: WebSocketServer, port: number) {
		this.http = server;
		this.wss = wss;
		this.port = port;
	}

	static async start(handler: (request: any) => CdpMessage[]): Promise<CdpServer> {
		const server = http.createServer((req, res) => {
			if (req.url !== "/json/version" || req.method !== "GET") {
				res.writeHead(404).end();
				return;
			}
			const body = JSON.stringify({
				webSocketDebuggerUrl: `ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/devtools/browser/fixture`,
			});
			res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }).end(body);
		});
		const wss = new WebSocketServer({ server });
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const self = new CdpServer(server, wss, (server.address() as net.AddressInfo).port);
		wss.on("connection", (socket) => {
			socket.on("error", () => {});
			socket.on("message", (data) => {
				let messages: CdpMessage[];
				try {
					messages = handler(JSON.parse(data.toString("utf8")));
				} catch (error) {
					self.errors.push(error);
					socket.close();
					return;
				}
				for (const m of messages) {
					try {
						if ("text" in m) socket.send(m.text);
						else socket.ping(m.ping);
					} catch {
						return;
					}
				}
			});
		});
		onCleanup(() => self.close());
		return self;
	}

	url(): URL {
		return new URL(`ws://127.0.0.1:${this.port}/devtools/browser/fixture`);
	}

	async close(): Promise<void> {
		for (const c of this.wss.clients) c.terminate();
		await new Promise<void>((resolve) => this.wss.close(() => resolve()));
		this.http.closeAllConnections();
		await new Promise<void>((resolve) => this.http.close(() => resolve()));
		if (this.errors.length > 0) throw this.errors.splice(0)[0];
	}
}

export function answer(request: any, result: unknown): CdpMessage {
	const response: Record<string, unknown> = { id: request.id, result };
	if (request.sessionId !== undefined) response.sessionId = request.sessionId;
	return { text: JSON.stringify(response) };
}

export function cookie(name: string, domain: string, p: string): Record<string, unknown> {
	return {
		name,
		value: "fixture-only",
		domain,
		path: p,
		session: true,
		expires: -1,
		secure: true,
		httpOnly: true,
		sameSite: "Lax",
	};
}
