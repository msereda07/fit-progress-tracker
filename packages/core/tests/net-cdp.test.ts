import { afterEach, describe, expect, it } from "vitest";
import { Cdp } from "../src/net/cdp";
import { LiveError } from "../src/net/errors";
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
