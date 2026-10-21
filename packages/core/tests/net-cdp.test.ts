import { afterEach, describe, expect, it } from "vitest";
import { Cdp } from "../src/net/cdp";
import { LiveError } from "../src/net/errors";
import type WebSocket from "ws";
import { answer, CdpServer, type CdpMessage, runCleanups } from "./net-helpers";

afterEach(runCleanups);

async function code(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof LiveError) return error.code;
		throw error;
	}
	return "ok";
}

describe("CDP replies to abandoned calls", () => {
	it("drops the late reply of a timed-out call and answers the next call", async () => {
		let abandoned: unknown;
		const server = await CdpServer.start((request): CdpMessage[] => {
			if (request.method === "Slow.call") {
				abandoned = request;
				return [];
			}
			return [answer(abandoned, { late: true }), answer(request, { fresh: true })];
		});
		const cdp = await Cdp.connect(server.url(), 5_000, 50);
		expect(await code(cdp.call("Slow.call", {}))).toBe("cdp-timeout");
		cdp.timeout = 5_000;
		expect(await cdp.call("Fast.call", {})).toEqual({ fresh: true });
		cdp.close();
	});

	it("still rejects a reply whose id belongs to no abandoned call", async () => {
		const server = await CdpServer.start((request): CdpMessage[] => [answer({ id: request.id + 5 }, {})]);
		const cdp = await Cdp.connect(server.url(), 5_000, 5_000);
		expect(await code(cdp.call("Any.call", {}))).toBe("unexpected-cdp-response");
		cdp.close();
	});
});

/** Resolves once the client socket has received `count` more messages (its own queue listener ran first). */
function messagesSeen(cdp: Cdp, count: number): Promise<void> {
	const socket = (cdp as unknown as { socket: WebSocket }).socket;
	return new Promise((resolve) => {
		let seen = 0;
		const on = () => {
			seen += 1;
			if (seen === count) {
				socket.off("message", on);
				resolve();
			}
		};
		socket.on("message", on);
	});
}

describe("CDP strictness (browser.rs bounds before every read, &mut self calls)", () => {
	it("checks the deadline before handing out a reply that is already queued", async () => {
		// The reply to the next call's id arrives early, while no call is waiting.
		const server = await CdpServer.start((request): CdpMessage[] =>
			request.method === "First.call" ? [answer(request, {}), answer({ id: request.id + 1 }, { early: true })] : [],
		);
		const cdp = await Cdp.connect(server.url(), 5_000, 5_000);
		const arrived = messagesSeen(cdp, 2);
		await cdp.call("First.call", {});
		await arrived;
		cdp.timeout = 1e-9;
		expect(await code(cdp.call("Second.call", {}))).toBe("cdp-timeout");
		cdp.close();
	});

	it("serializes concurrent calls so each gets its own reply", async () => {
		const order: string[] = [];
		const server = await CdpServer.start((request): CdpMessage[] => {
			order.push(request.method);
			return [{ text: '{"method":"Fixture.event"}' }, answer(request, { method: request.method })];
		});
		const cdp = await Cdp.connect(server.url(), 5_000, 5_000);
		const results = await Promise.all([
			cdp.call("A.call", {}),
			cdp.call("B.call", {}),
			cdp.call("C.call", {}),
		]);
		expect(results).toEqual([{ method: "A.call" }, { method: "B.call" }, { method: "C.call" }]);
		expect(order).toEqual(["A.call", "B.call", "C.call"]);
		cdp.close();
	});

	it("bounds the abandoned-call set and clears it on close", async () => {
		const server = await CdpServer.start((): CdpMessage[] => []);
		const cdp = await Cdp.connect(server.url(), 5_000, 30);
		const abandoned = (cdp as unknown as { abandoned: Set<number> }).abandoned;
		expect(await code(cdp.call("Slow.call", {}))).toBe("cdp-timeout");
		expect(abandoned.size).toBe(1);
		cdp.close();
		expect(abandoned.size).toBe(0);
	});
});
