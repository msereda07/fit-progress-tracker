import { PassThrough } from "node:stream";
import { readPayload } from "@fpt/core/src/net/session-payload";
import { expect, it } from "vitest";
import { watchStdin } from "../src/io";

const PAYLOAD = `${JSON.stringify({ v: 1, origin: "https://moodle.vut.cz", cookies: [] })}\n`;

function aborted(signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("cancel was not seen")), 5_000);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

it("sees a cancel line sent after the session payload line", async () => {
	const stdin = new PassThrough();
	stdin.write(PAYLOAD);
	await readPayload(stdin);
	const out = { abort: new AbortController() };
	const seen = aborted(out.abort.signal);
	watchStdin(out, stdin);
	stdin.write("cancel\n");
	await seen;
});

it("sees EOF after the session payload line", async () => {
	const stdin = new PassThrough();
	stdin.write(PAYLOAD);
	await readPayload(stdin);
	const out = { abort: new AbortController() };
	const seen = aborted(out.abort.signal);
	watchStdin(out, stdin);
	stdin.end();
	await seen;
});
